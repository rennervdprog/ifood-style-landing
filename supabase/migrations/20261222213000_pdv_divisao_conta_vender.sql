-- Divisão de conta, pagamento misto e fechamento da mesa pela aba
-- Vender (22/12/2026, decisão do Renner). Venda normal de balcão não
-- muda: o modo comanda só entra vindo de Mesas > Finalizar no caixa.
--
-- Servidor:
--   1. pdv_tabs.checkout_discount: desconto da comanda persistido,
--      para o saldo ser o mesmo ao sair e voltar do Vender.
--   2. pdv_tab_payments: cada pagamento parcial registrado com forma,
--      valor aplicado, recebido/troco, alocação por item, operador,
--      horário e chave de idempotência. O movimento de caixa nasce no
--      recebimento (dinheiro já está na gaveta) e é vinculado à venda
--      única no fechamento final — sem duplicar.
--   3. pdv_close_tab_core_v2: cópia da definição viva do core com
--      _prepaid_payments (parcelas entram na soma/venda, movimento só
--      das parcelas finais) e lock na linha da comanda. O core antigo
--      vira delegação sem parcelas: caminho atual idêntico.
--   4. RPCs: pdv_tab_set_discount, pdv_tab_register_payment,
--      pdv_tab_void_payment (gerente + motivo + auditoria) e
--      pdv_close_tab_split (idempotente: comanda já fechada devolve a
--      venda existente).
--   5. Guardas: fechamento antigo e cancelamento recusam comanda com
--      parcial ativo; snapshot do garçom traz pago/saldo.

ALTER TABLE public.pdv_tabs
  ADD COLUMN IF NOT EXISTS checkout_discount numeric NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.pdv_tab_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tab_id uuid NOT NULL REFERENCES public.pdv_tabs(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES public.pdv_sessions(id) ON DELETE CASCADE,
  method text NOT NULL,
  amount numeric NOT NULL CHECK (amount > 0),
  cash_received numeric,
  change_amount numeric NOT NULL DEFAULT 0,
  allocations jsonb NOT NULL DEFAULT '[]'::jsonb,
  operator_id uuid,
  operator_name text,
  idempotency_key text NOT NULL UNIQUE,
  movement_id uuid REFERENCES public.pdv_movements(id) ON DELETE SET NULL,
  order_id uuid,
  voided_at timestamptz,
  voided_by_operator_id uuid,
  voided_by_name text,
  void_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid
);
CREATE INDEX IF NOT EXISTS pdv_tab_payments_tab_idx
  ON public.pdv_tab_payments (tab_id, created_at);
CREATE INDEX IF NOT EXISTS pdv_tab_payments_store_idx
  ON public.pdv_tab_payments (store_id, created_at);

ALTER TABLE public.pdv_tab_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pdv_tab_payments_owner_read ON public.pdv_tab_payments;
CREATE POLICY pdv_tab_payments_owner_read ON public.pdv_tab_payments
  FOR SELECT USING (EXISTS (
    SELECT 1 FROM public.stores s
     WHERE s.id = pdv_tab_payments.store_id AND s.owner_id = auth.uid()));
REVOKE ALL ON public.pdv_tab_payments FROM anon, authenticated;
GRANT SELECT ON public.pdv_tab_payments TO authenticated;

-- Auditoria: novos tipos de evento da divisão.
ALTER TABLE public.pdv_audit_events
  DROP CONSTRAINT IF EXISTS pdv_audit_events_event_type_check;
ALTER TABLE public.pdv_audit_events
  ADD CONSTRAINT pdv_audit_events_event_type_check CHECK (event_type = ANY (ARRAY[
    'sangria','suprimento','desconto_acima_limite','remover_item','limpar_venda',
    'cancelar_venda','abrir_caixa','fechar_caixa','alterar_preco','ajustar_estoque',
    'produto_criado','produto_editado','produto_excluido','operador_criado',
    'operador_editado','operador_desativado','operador_ativado','pin_recusado',
    'backoffice_liberado','barcode_link','barcode_change','limite_desconto_alterado',
    'teto_gaveta_alterado','recebido_acima_limite','segmento_alterado',
    'troca_boutique','devolucao_boutique','vale_credito_gerado','vale_credito_resgatado',
    'vale_credito_estornado','vale_credito_cancelado','vale_credito_expirado',
    'reembolso_boutique','reembolso_cancelado','reembolso_itens',
    'item_comanda_cancelado','taxa_servico_alterada',
    'pagamento_parcial_comanda','estorno_pagamento_parcial','desconto_comanda']));

-- Conta única da comanda no servidor: subtotal - desconto + taxa,
-- pago (parciais ativos) e saldo. Mesma fórmula de pdvTabTotals.
CREATE OR REPLACE FUNCTION public.pdv_tab_account(_tab_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _tab record; _subtotal numeric; _discount numeric;
  _cfg jsonb; _fee numeric := 0; _total numeric; _paid numeric;
BEGIN
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _tab_id;
  IF _tab IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  SELECT COALESCE(SUM(quantity * unit_price), 0) INTO _subtotal
    FROM public.pdv_tab_items WHERE tab_id = _tab_id;
  _subtotal := ROUND(_subtotal, 2);
  _discount := LEAST(_subtotal, GREATEST(0, COALESCE(_tab.checkout_discount, 0)));
  _cfg := public.pdv_service_fee_config(_tab.store_id);
  IF COALESCE((_cfg->>'enabled')::boolean, false) THEN
    _fee := ROUND(GREATEST(_subtotal - _discount, 0)
      * COALESCE((_cfg->>'percent')::numeric, 0) / 100, 2);
  END IF;
  _total := GREATEST(_subtotal - _discount, 0) + _fee;
  SELECT COALESCE(SUM(amount), 0) INTO _paid
    FROM public.pdv_tab_payments
   WHERE tab_id = _tab_id AND voided_at IS NULL;
  RETURN jsonb_build_object(
    'store_id', _tab.store_id, 'status', _tab.status,
    'subtotal', _subtotal, 'discount', _discount,
    'service_fee', _fee,
    'service_fee_percent', CASE WHEN _fee > 0 THEN (_cfg->>'percent')::numeric END,
    'total', _total, 'paid', ROUND(_paid, 2),
    'balance', ROUND(_total - _paid, 2));
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_tab_account(uuid) FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.pdv_close_tab_core_v2(_tab_id uuid, _session_id uuid, _payments jsonb, _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL::text, _cash_received numeric DEFAULT NULL::numeric, _cash_manager_pin text DEFAULT NULL::text, _prepaid_payments jsonb DEFAULT '[]'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _store uuid; _table uuid; _table_label text;
  _subtotal numeric := 0; _total numeric; _discount numeric := COALESCE(_pdv_discount,0);
  _order_id uuid; _primary_method text; _payment jsonb; _item RECORD;
  _session_open boolean;
  _payments_sum numeric := 0;
  _order_item_id uuid;
  _ok boolean;
  -- Bloco 6 M6: nome da comanda identifica o cliente do fiado.
  _customer_name text;
  _payments_norm jsonb := '[]'::jsonb;
  _primary_amount numeric := -1;
  _method text;
  -- Item 1 (residuos 23h): recebido absurdo na comanda.
  _cash_assert jsonb;
  _service_fee_cfg jsonb;
  _service_fee numeric := 0;
  -- P0 reteste garçom (22/12/2026): atribuição da venda.
  _tab_code text;
  _opened_by_id uuid;
  _opened_by_name text;
  _waiter_breakdown jsonb := '[]'::jsonb;
  _waiter_id uuid;
  _waiter_name text;
  _final_norm jsonb := '[]'::jsonb;
  _final_sum numeric := 0;
BEGIN
  SELECT t.store_id, t.table_id, NULLIF(btrim(t.customer_name), ''),
         t.code, t.opened_by_operator_id, t.opened_by_operator_name
    INTO _store, _table, _customer_name,
         _tab_code, _opened_by_id, _opened_by_name
    FROM public.pdv_tabs t WHERE t.id=_tab_id AND t.status='open' FOR UPDATE;
  IF _store IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_store);
  -- F2 (E2E 18/12): trial expirado sem plano pago não fecha venda.
  PERFORM public.pdv_assert_store_can_sell(_store);

  -- Bloco 4 M3 (E2E 18/12): a sessão precisa ser DA LOJA da comanda.
  -- Antes só conferia estar aberta: comanda fechava com a sessão de
  -- outra loja do mesmo dono e o movimento caia no caixa alheio
  -- (finalize e sangria ja conferiam a loja).
  SELECT (status='open') INTO _session_open FROM public.pdv_sessions
    WHERE id=_session_id AND store_id=_store;
  IF _session_open IS NOT TRUE THEN
    IF EXISTS (SELECT 1 FROM public.pdv_sessions WHERE id=_session_id) THEN
      RAISE EXCEPTION 'session_store_mismatch: a sessão não pertence à loja da comanda';
    END IF;
    RAISE EXCEPTION 'session_not_open';
  END IF;

  IF _table IS NOT NULL THEN
    SELECT label INTO _table_label FROM public.pdv_tables WHERE id=_table;
  END IF;

  -- Bloco 4 M4: defesa no fechamento — linha gravada antes da trava
  -- (ou por caminho futuro) com quantidade/preço inválido não fecha.
  IF EXISTS (SELECT 1 FROM public.pdv_tab_items
             WHERE tab_id=_tab_id
               AND (COALESCE(quantity,0) <= 0 OR COALESCE(unit_price,0) <= 0)) THEN
    RAISE EXCEPTION 'invalid_tab_item: a comanda tem item com quantidade ou preço inválido; remova o item e tente de novo';
  END IF;
  SELECT COALESCE(SUM(quantity * unit_price),0) INTO _subtotal FROM public.pdv_tab_items WHERE tab_id=_tab_id;
  IF _subtotal <= 0 THEN RAISE EXCEPTION 'empty_tab'; END IF;

  -- Quanto cada garçom lançou nesta comanda (autor do item). Só
  -- operador com cargo garçom entra no rateio da produtividade;
  -- item lançado no caixa não inventa garçom.
  SELECT COALESCE(jsonb_agg(x ORDER BY x.amount DESC), '[]'::jsonb)
    INTO _waiter_breakdown
    FROM (
      SELECT i.operator_id,
             MAX(i.operator_name) AS operator_name,
             ROUND(SUM(i.quantity * i.unit_price), 2) AS amount
        FROM public.pdv_tab_items i
        JOIN public.pdv_operators o
          ON o.id = i.operator_id AND o.store_id = _store
         AND o.role = 'garcom'
       WHERE i.tab_id = _tab_id AND i.operator_id IS NOT NULL
       GROUP BY i.operator_id
    ) x;
  -- Garçom principal do movimento: quem abriu, se lançou; senão quem
  -- mais lançou; senão quem abriu (comanda aberta pelo garçom e
  -- fechada sem item dele continua atribuída a ele).
  SELECT (e->>'operator_id')::uuid, e->>'operator_name'
    INTO _waiter_id, _waiter_name
    FROM jsonb_array_elements(_waiter_breakdown) e
   ORDER BY CASE WHEN (e->>'operator_id')::uuid = _opened_by_id
                 THEN 0 ELSE 1 END,
            (e->>'amount')::numeric DESC
   LIMIT 1;
  IF _waiter_id IS NULL AND _opened_by_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.pdv_operators o
                  WHERE o.id = _opened_by_id AND o.store_id = _store
                    AND o.role = 'garcom') THEN
    _waiter_id := _opened_by_id;
    _waiter_name := _opened_by_name;
  END IF;
  IF _discount < 0 OR _discount > _subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', _discount;
  END IF;
  -- Bloco 2 (E2E 18/12): desconto acima de 10% exige PIN de gerente.
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_discount_manager_pin(_store, _subtotal, _discount, _manager_pin);
  END IF;
  _service_fee_cfg := public.pdv_service_fee_config(_store);
  IF COALESCE((_service_fee_cfg->>'enabled')::boolean, false) THEN
    _service_fee := ROUND(
      GREATEST(_subtotal - _discount, 0)
      * COALESCE((_service_fee_cfg->>'percent')::numeric, 0) / 100, 2);
  END IF;
  _total := GREATEST(_subtotal - _discount, 0) + _service_fee;

  -- Bloco 3 A4: cortesia (desconto 100%, PIN de gerente já exigido acima)
  -- fecha sem pagamentos; parcela negativa/sem método é recusada (antes
  -- só a soma era conferida e o movimento zero quebrava na constraint).
  IF (_payments IS NULL OR jsonb_array_length(_payments) = 0) AND _total > 0 AND COALESCE(jsonb_array_length(_prepaid_payments),0) = 0 THEN
    RAISE EXCEPTION 'no_payments';
  END IF;

  -- Divisão de conta: parcelas já recebidas entram na soma e na
  -- venda gravada, mas NÃO geram movimento de novo (o movimento
  -- nasceu no recebimento parcial e é vinculado à venda no fim).
  FOR _payment IN SELECT * FROM jsonb_array_elements(COALESCE(_prepaid_payments, '[]'::jsonb)) LOOP
    _method := public.pdv_normalize_payment_method(_payment->>'method', 'pdv');
    IF _method IS NULL OR (_payment->>'amount')::numeric IS NULL
       OR (_payment->>'amount')::numeric < 0 THEN
      RAISE EXCEPTION 'invalid_payment: parcela já recebida inválida';
    END IF;
    _payments_sum := _payments_sum + (_payment->>'amount')::numeric;
    _payments_norm := _payments_norm || jsonb_build_object(
      'method', _method, 'amount', ROUND((_payment->>'amount')::numeric, 2));
    IF (_payment->>'amount')::numeric > _primary_amount THEN
      _primary_amount := (_payment->>'amount')::numeric;
      _primary_method := _method;
    END IF;
  END LOOP;

  FOR _payment IN SELECT * FROM jsonb_array_elements(COALESCE(_payments, '[]'::jsonb)) LOOP
    IF (_payment->>'amount')::numeric IS NULL
       OR (_payment->>'amount')::numeric < 0
       OR (_payment->>'amount')::numeric > 1000000 THEN
      RAISE EXCEPTION 'invalid_payment: pagamento sem valor ou método';
    END IF;
    -- Bloco 6 M6: lista fechada normalizada; fiado exige nome na comanda.
    _method := public.pdv_normalize_payment_method(_payment->>'method', 'pdv');
    IF _method IS NULL THEN
      RAISE EXCEPTION 'invalid_payment_method: forma de pagamento não aceita no PDV (%)', _payment->>'method';
    END IF;
    IF _method = 'fiado' AND (_payment->>'amount')::numeric > 0
       AND COALESCE(length(_customer_name), 0) < 2 THEN
      RAISE EXCEPTION 'fiado_requires_customer: comanda fiado precisa do nome do cliente na comanda';
    END IF;
    _payments_sum := _payments_sum + (_payment->>'amount')::numeric;
    _payments_norm := _payments_norm || jsonb_build_object(
      'method', _method, 'amount', ROUND((_payment->>'amount')::numeric, 2));
    _final_norm := _final_norm || jsonb_build_object(
      'method', _method, 'amount', ROUND((_payment->>'amount')::numeric, 2));
    _final_sum := _final_sum + (_payment->>'amount')::numeric;
    IF (_payment->>'amount')::numeric > _primary_amount THEN
      _primary_amount := (_payment->>'amount')::numeric;
      _primary_method := _method;
    END IF;
  END LOOP;
  IF ROUND(_payments_sum, 2) <> ROUND(_total, 2) THEN
    RAISE EXCEPTION 'payments_mismatch: soma dos pagamentos (%) difere do total da comanda (%)', _payments_sum, _total;
  END IF;
  IF _primary_amount < 0 THEN
    _primary_method := 'cortesia';
  END IF;

  -- Item 1 (residuos 23h): mesma reverificacao do balcao.
  _cash_assert := public.pdv_assert_cash_received(
    _store, _final_sum - public.pdv_voucher_amount_in_payments(_payments), _cash_received, _cash_manager_pin);

  INSERT INTO public.orders (
    store_id, client_id, order_source, pdv_session_id, pdv_tab_id, table_identifier,
    subtotal, delivery_fee, pdv_discount, commission_rate, total_price,
    app_fee, payment_method, payments, neighborhood, address_details, status, metadata
  ) VALUES (
    _store, NULL, 'pdv', _session_id, _tab_id, _table_label,
    _subtotal, 0, _discount, COALESCE(_commission_rate,0), _total,
    0, _primary_method, _payments_norm, 'Balcão',
    COALESCE(_table_label || ' — Comanda', 'Comanda PDV'),
    'finalizado',
    jsonb_strip_nulls(jsonb_build_object(
       'customer_name',
         CASE WHEN _customer_name IS NOT NULL
              THEN left(_customer_name, 120) END,
       'service_fee',
         CASE WHEN _service_fee > 0 THEN _service_fee END,
       'service_fee_percent',
         CASE WHEN _service_fee > 0
              THEN (_service_fee_cfg->>'percent')::numeric END,
       'tab_id', _tab_id,
       'table_id', _table,
       'table_label', _table_label,
       'tab_code', _tab_code,
       'opened_by_operator_id', _opened_by_id,
       'opened_by_operator_name', _opened_by_name,
       'waiter_operator_id', _waiter_id,
       'waiter_operator_name', _waiter_name,
       'waiter_breakdown',
         CASE WHEN jsonb_array_length(_waiter_breakdown) > 0
              THEN _waiter_breakdown END,
       'partial_payments',
         CASE WHEN COALESCE(jsonb_array_length(_prepaid_payments),0) > 0
              THEN _prepaid_payments END))
  ) RETURNING id INTO _order_id;

  FOR _item IN SELECT * FROM public.pdv_tab_items WHERE tab_id=_tab_id LOOP
    INSERT INTO public.order_items (order_id, product_id, quantity, unit_price, addons, observations, metadata)
      VALUES (_order_id, _item.product_id, _item.quantity, _item.unit_price,
        _item.addons, _item.observations,
        -- Bloco 3 A3: item avulso preserva o nome (order_items não tem
        -- coluna de nome; sem isto o histórico perde o que foi vendido).
        COALESCE(_item.metadata, '{}'::jsonb)
          || CASE WHEN _item.product_id IS NULL
                  THEN jsonb_build_object('avulso_name', _item.name)
                  ELSE '{}'::jsonb END
          || jsonb_strip_nulls(jsonb_build_object(
               'operator_id', _item.operator_id,
               'operator_name', _item.operator_name,
               'sent_to_kitchen_at', _item.sent_to_kitchen_at)))
      RETURNING id INTO _order_item_id;
    BEGIN
      -- Fase 1 (L-06): chamada interna — pdv_close_tab já verificou o dono
      -- via pdv_assert_store_owner acima; o wrapper recusaria service_role/
      -- contextos sem dono.
      -- Bloco 3 A3: item avulso (sem produto) não tem estoque pra baixar.
      IF _item.product_id IS NULL THEN
        NULL;
      ELSIF _item.metadata->>'apparel_variant_id' IS NOT NULL THEN
        -- Fase 2 (L-23): variante boutique baixa em product_variants
        -- (nunca em product_stock). insufficient_stock vira alerta
        -- (sub-bloco abaixo), não trava o fechamento.
        PERFORM public.apparel_adjust_stock(
          (_item.metadata->>'apparel_variant_id')::uuid,
          -_item.quantity, 'sale', _order_id,
          'Fechamento de comanda pdv_sale:' || _order_item_id);
      ELSE
        SELECT public.stock_decrement_sale_internal(
          _item.product_id,
          public.stock_effective_sale_qty(_item.product_id, _item.quantity, (_item.metadata->>'weight_grams')::numeric),
          _order_id, _order_item_id) INTO _ok;
        -- _ok=false (sem saldo, caminho direto): a interna já registrou o
        -- alerta insufficient_stock; o fechamento prossegue (L-23).
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Fase 2 (L-23): falha de baixa NUNCA trava o fechamento — mas fica
      -- registrada (antes: EXCEPTION WHEN OTHERS THEN NULL, silêncio total).
      IF NOT EXISTS (
        SELECT 1 FROM public.order_stock_alerts a
        WHERE a.order_id = _order_id
          AND a.order_item_id = _order_item_id
          AND a.product_id = _item.product_id
          AND a.kind = 'decrement_error'
      ) THEN
        INSERT INTO public.order_stock_alerts
          (order_id, store_id, product_id, order_item_id, ingredient_product_id,
           kind, requested_qty, available_qty, shortfall_qty, unit, detail)
        VALUES
          (_order_id, _store, _item.product_id, _order_item_id, NULL,
           'decrement_error', GREATEST(_item.quantity, 0.001), 0, GREATEST(_item.quantity, 0.001), 'un',
           jsonb_build_object(
             'error', SQLERRM,
             'phase', 'close_tab',
             'apparel_variant_id', _item.metadata->>'apparel_variant_id',
             'note', 'available_qty=0 é placeholder: a quantidade disponível era desconhecida quando a baixa falhou.'));
      END IF;
    END;
  END LOOP;

  FOR _payment IN SELECT * FROM jsonb_array_elements(_final_norm) LOOP
    -- Bloco 3 A4: parcela zero/cortesia não gera movimento no caixa.
    IF (_payment->>'amount')::numeric = 0 THEN CONTINUE; END IF;
    INSERT INTO public.pdv_movements (session_id, store_id, type, amount, payment_method, description, order_id, created_by, operator_id)
    VALUES (_session_id, _store, 'sale', (_payment->>'amount')::numeric, _payment->>'method',
            COALESCE(_table_label,
                     CASE WHEN _tab_code IS NOT NULL
                          THEN 'Comanda #' || _tab_code ELSE 'Comanda' END)
              || CASE WHEN _customer_name IS NOT NULL
                      THEN ' · ' || left(_customer_name, 60) ELSE '' END
              || CASE WHEN _waiter_name IS NOT NULL
                      THEN ' · garçom ' || left(_waiter_name, 60) ELSE '' END
              || ' - Fechamento',
            _order_id, auth.uid(), _waiter_id);
  END LOOP;

  -- Item 1 (residuos 23h): faixa B na Auditoria, mesma transacao.
  IF COALESCE((_cash_assert->>'needs_audit')::boolean, false) THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name, amount, detail,
      reference_id, session_id, metadata, created_by
    ) VALUES (
      _store,
      'recebido_acima_limite',
      NULL, NULL,
      NULLIF(_cash_assert->>'authorizer_id', '')::uuid,
      _cash_assert->>'authorizer_name',
      _cash_received,
      format(
        '%s · fechamento de comanda · total R$ %s · recebido R$ %s · troco R$ %s · limite R$ %s',
        CASE WHEN NULLIF(_cash_assert->>'authorizer_id', '') IS NULL
          THEN 'Valor recebido acima do limite confirmado sem gerente cadastrado'
          ELSE 'Valor recebido acima do limite autorizado pelo gerente' END,
        replace(to_char(_total, 'FM999999990.00'), '.', ','),
        replace(to_char(_cash_received, 'FM999999990.00'), '.', ','),
        replace(to_char(_cash_received - (_final_sum - public.pdv_voucher_amount_in_payments(_payments)), 'FM999999990.00'), '.', ','),
        replace(to_char((_cash_assert->>'limit')::numeric, 'FM999999990.00'), '.', ',')),
      _order_id, _session_id,
      jsonb_build_object(
        'unit', 'brl',
        'total', _total,
        'cash_received', _cash_received,
        'troco', _cash_received - (_final_sum - public.pdv_voucher_amount_in_payments(_payments)),
        'limit', (_cash_assert->>'limit')::numeric,
        'tab_id', _tab_id),
      auth.uid()
    );
  END IF;

  UPDATE public.pdv_tabs SET status='closed', closed_at=now(), order_id=_order_id, updated_at=now() WHERE id=_tab_id;
  IF _table IS NOT NULL THEN
    UPDATE public.pdv_tables SET status='free', opened_at=NULL, opened_by=NULL, updated_at=now() WHERE id=_table;
  END IF;

  RETURN _order_id;
END;
$function$;


-- Core antigo: delegação idêntica, sem parcelas.
CREATE OR REPLACE FUNCTION public.pdv_close_tab_core_boutique(_tab_id uuid, _session_id uuid, _payments jsonb, _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL::text, _cash_received numeric DEFAULT NULL::numeric, _cash_manager_pin text DEFAULT NULL::text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  RETURN public.pdv_close_tab_core_v2(_tab_id, _session_id, _payments,
    _pdv_discount, _commission_rate, _manager_pin, _cash_received,
    _cash_manager_pin, '[]'::jsonb);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_close_tab_core_v2(uuid,uuid,jsonb,numeric,numeric,text,numeric,text,jsonb) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.pdv_close_tab_core_boutique(uuid,uuid,jsonb,numeric,numeric,text,numeric,text) FROM anon, authenticated;

-- Desconto da comanda: persiste, reverifica PIN acima do limite e
-- nunca deixa o já pago passar do novo total (bloqueia, sem saldo
-- negativo silencioso).
CREATE OR REPLACE FUNCTION public.pdv_tab_set_discount(
  _tab_id uuid, _discount numeric, _manager_pin text DEFAULT NULL,
  _operator_id uuid DEFAULT NULL, _operator_name text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _tab record; _account jsonb; _subtotal numeric; _new_total numeric;
BEGIN
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _tab_id AND status = 'open' FOR UPDATE;
  IF _tab IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_tab.store_id);
  SELECT COALESCE(SUM(quantity * unit_price), 0) INTO _subtotal
    FROM public.pdv_tab_items WHERE tab_id = _tab_id;
  IF COALESCE(_discount, -1) < 0 OR _discount > _subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', _discount;
  END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_discount_manager_pin(_tab.store_id, _subtotal, _discount, _manager_pin);
  END IF;
  UPDATE public.pdv_tabs SET checkout_discount = ROUND(_discount, 2), updated_at = now()
   WHERE id = _tab_id;
  _account := public.pdv_tab_account(_tab_id);
  IF (_account->>'paid')::numeric > (_account->>'total')::numeric + 0.004 THEN
    RAISE EXCEPTION 'discount_below_paid: já foi pago R$ % nesta comanda; o desconto novo deixaria o total abaixo do pago. Estorne um pagamento parcial com o gerente antes.',
      replace(to_char((_account->>'paid')::numeric, 'FM999999990.00'), '.', ',');
  END IF;
  IF ROUND(_discount, 2) <> COALESCE(_tab.checkout_discount, 0) THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name, amount, detail,
      reference_id, metadata, created_by)
    VALUES (_tab.store_id, 'desconto_comanda', _operator_id, _operator_name,
      ROUND(_discount, 2),
      format('Desconto da comanda definido em R$ %s (total R$ %s, já pago R$ %s)',
        replace(to_char(_discount, 'FM999999990.00'), '.', ','),
        replace(to_char((_account->>'total')::numeric, 'FM999999990.00'), '.', ','),
        replace(to_char((_account->>'paid')::numeric, 'FM999999990.00'), '.', ',')),
      _tab_id, jsonb_build_object('tab_id', _tab_id, 'account', _account), auth.uid());
  END IF;
  RETURN _account;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_tab_set_discount(uuid,numeric,text,uuid,text) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_tab_set_discount(uuid,numeric,text,uuid,text) TO authenticated;

-- Pagamento parcial: registra, gera movimento de caixa na hora e
-- devolve a conta. Valor aplicado precisa ser menor que o saldo
-- (igual/maior fecha pelo pdv_close_tab_split, venda única).
CREATE OR REPLACE FUNCTION public.pdv_tab_register_payment(
  _tab_id uuid, _session_id uuid, _method text, _amount numeric,
  _cash_received numeric DEFAULT NULL, _allocations jsonb DEFAULT '[]'::jsonb,
  _operator_id uuid DEFAULT NULL, _operator_name text DEFAULT NULL,
  _idempotency_key text DEFAULT NULL, _cash_manager_pin text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _tab record; _account jsonb; _method_norm text; _existing record;
  _payment_id uuid; _movement_id uuid; _label text; _alloc jsonb;
  _alloc_sum numeric := 0; _item record; _item_share numeric; _item_paid numeric;
  _cash_assert jsonb;
BEGIN
  IF NULLIF(btrim(COALESCE(_idempotency_key, '')), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key_required: pagamento parcial precisa de chave de idempotência';
  END IF;
  SELECT * INTO _existing FROM public.pdv_tab_payments
   WHERE idempotency_key = _idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('payment_id', _existing.id,
      'account', public.pdv_tab_account(_existing.tab_id), 'replayed', true);
  END IF;
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _tab_id AND status = 'open' FOR UPDATE;
  IF _tab IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_tab.store_id);
  PERFORM public.pdv_assert_store_can_sell(_tab.store_id);
  IF NOT EXISTS (SELECT 1 FROM public.pdv_sessions
                  WHERE id = _session_id AND store_id = _tab.store_id AND status = 'open') THEN
    RAISE EXCEPTION 'session_not_open';
  END IF;
  _method_norm := public.pdv_normalize_payment_method(_method, 'pdv');
  IF _method_norm IS NULL OR _method_norm IN ('vale_credito', 'fiado') THEN
    RAISE EXCEPTION 'invalid_partial_method: pagamento parcial aceita dinheiro, Pix manual e cartão manual; vale e fiado fecham no pagamento final';
  END IF;
  IF COALESCE(_amount, 0) <= 0 OR _amount > 1000000
     OR ROUND(_amount * 100) <> _amount * 100 THEN
    RAISE EXCEPTION 'invalid_payment: valor do pagamento parcial inválido';
  END IF;
  _account := public.pdv_tab_account(_tab_id);
  IF _amount >= (_account->>'balance')::numeric - 0.004 THEN
    RAISE EXCEPTION 'partial_covers_balance: este valor zera a comanda; finalize a venda para gravar uma venda única';
  END IF;
  IF _method_norm = 'dinheiro' THEN
    IF _cash_received IS NOT NULL AND _cash_received < _amount THEN
      RAISE EXCEPTION 'cash_received_below_amount: recebido menor que o valor aplicado';
    END IF;
    _cash_assert := public.pdv_assert_cash_received(
      _tab.store_id, _amount, _cash_received, _cash_manager_pin);
  END IF;
  -- Alocação por item: soma fecha com o valor e nenhum item é
  -- cobrado duas vezes (teto = parte do item no total, com taxa e
  -- desconto proporcionais).
  FOR _alloc IN SELECT * FROM jsonb_array_elements(COALESCE(_allocations, '[]'::jsonb)) LOOP
    SELECT * INTO _item FROM public.pdv_tab_items
     WHERE id = (_alloc->>'tab_item_id')::uuid AND tab_id = _tab_id;
    IF _item IS NULL THEN
      RAISE EXCEPTION 'invalid_allocation: item não pertence a esta comanda';
    END IF;
    IF COALESCE((_alloc->>'amount')::numeric, 0) <= 0 THEN
      RAISE EXCEPTION 'invalid_allocation: alocação sem valor';
    END IF;
    _alloc_sum := _alloc_sum + (_alloc->>'amount')::numeric;
    _item_share := CASE WHEN (_account->>'subtotal')::numeric > 0
      THEN ROUND((_item.quantity * _item.unit_price)
        / (_account->>'subtotal')::numeric * (_account->>'total')::numeric, 2)
      ELSE 0 END;
    SELECT COALESCE(SUM((a->>'amount')::numeric), 0) INTO _item_paid
      FROM public.pdv_tab_payments p,
           jsonb_array_elements(p.allocations) a
     WHERE p.tab_id = _tab_id AND p.voided_at IS NULL
       AND (a->>'tab_item_id')::uuid = _item.id;
    IF _item_paid + (_alloc->>'amount')::numeric > _item_share + 0.01 THEN
      RAISE EXCEPTION 'item_already_paid: "%" já foi pago nesta comanda', _item.name;
    END IF;
  END LOOP;
  IF jsonb_array_length(COALESCE(_allocations, '[]'::jsonb)) > 0
     AND ROUND(_alloc_sum, 2) <> ROUND(_amount, 2) THEN
    RAISE EXCEPTION 'allocation_mismatch: a soma dos itens selecionados difere do valor pago';
  END IF;

  SELECT COALESCE(
    (SELECT label FROM public.pdv_tables WHERE id = _tab.table_id),
    CASE WHEN _tab.code IS NOT NULL THEN 'Comanda #' || _tab.code ELSE 'Comanda' END)
    INTO _label;
  INSERT INTO public.pdv_movements (
    session_id, store_id, type, amount, payment_method, description,
    order_id, created_by, operator_id)
  VALUES (_session_id, _tab.store_id, 'sale', ROUND(_amount, 2), _method_norm,
    _label
      || CASE WHEN NULLIF(btrim(COALESCE(_tab.customer_name, '')), '') IS NOT NULL
              THEN ' · ' || left(btrim(_tab.customer_name), 60) ELSE '' END
      || ' - Pagamento parcial',
    NULL, auth.uid(), _operator_id)
  RETURNING id INTO _movement_id;

  INSERT INTO public.pdv_tab_payments (
    tab_id, store_id, session_id, method, amount, cash_received,
    change_amount, allocations, operator_id, operator_name,
    idempotency_key, movement_id, created_by)
  VALUES (_tab_id, _tab.store_id, _session_id, _method_norm, ROUND(_amount, 2),
    CASE WHEN _method_norm = 'dinheiro' THEN _cash_received END,
    CASE WHEN _method_norm = 'dinheiro' AND _cash_received IS NOT NULL
         THEN ROUND(_cash_received - _amount, 2) ELSE 0 END,
    COALESCE(_allocations, '[]'::jsonb), _operator_id, _operator_name,
    _idempotency_key, _movement_id, auth.uid())
  RETURNING id INTO _payment_id;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name, amount, detail,
    reference_id, session_id, metadata, created_by)
  VALUES (_tab.store_id, 'pagamento_parcial_comanda', _operator_id, _operator_name,
    ROUND(_amount, 2),
    format('%s · pagamento parcial de R$ %s em %s · saldo restante R$ %s',
      _label,
      replace(to_char(_amount, 'FM999999990.00'), '.', ','),
      _method_norm,
      replace(to_char((_account->>'balance')::numeric - _amount, 'FM999999990.00'), '.', ',')),
    _payment_id, _session_id,
    jsonb_build_object('tab_id', _tab_id, 'method', _method_norm,
      'allocations', COALESCE(_allocations, '[]'::jsonb)), auth.uid());

  RETURN jsonb_build_object('payment_id', _payment_id,
    'account', public.pdv_tab_account(_tab_id), 'replayed', false);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_tab_register_payment(uuid,uuid,text,numeric,numeric,jsonb,uuid,text,text,text) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_tab_register_payment(uuid,uuid,text,numeric,numeric,jsonb,uuid,text,text,text) TO authenticated;

-- Estorno de parcial: só gerente, com motivo, auditado. O movimento
-- de caixa do parcial sai (o dinheiro voltou); a linha do pagamento
-- fica marcada como estornada, nunca apagada.
CREATE OR REPLACE FUNCTION public.pdv_tab_void_payment(
  _payment_id uuid, _reason text, _manager_pin text,
  _operator_id uuid DEFAULT NULL, _operator_name text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _pay record; _tab record; _verify jsonb;
BEGIN
  SELECT * INTO _pay FROM public.pdv_tab_payments WHERE id = _payment_id FOR UPDATE;
  IF _pay IS NULL THEN RAISE EXCEPTION 'payment_not_found'; END IF;
  IF _pay.voided_at IS NOT NULL THEN RAISE EXCEPTION 'payment_already_voided'; END IF;
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _pay.tab_id FOR UPDATE;
  IF _tab.status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open: comanda já fechada; estorno é pelo cancelamento da venda';
  END IF;
  PERFORM public.pdv_assert_store_owner(_pay.store_id);
  IF NULLIF(btrim(COALESCE(_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'void_reason_required: informe o motivo do estorno';
  END IF;
  _verify := public.pdv_verify_manager_pin(_pay.store_id, _manager_pin);
  IF COALESCE((_verify->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'manager_pin_required: estornar pagamento parcial pede PIN do gerente';
  END IF;
  UPDATE public.pdv_tab_payments
     SET voided_at = now(),
         voided_by_operator_id = NULLIF(_verify->>'operator_id', '')::uuid,
         voided_by_name = _verify->>'operator_name',
         void_reason = btrim(_reason)
   WHERE id = _payment_id;
  IF _pay.movement_id IS NOT NULL THEN
    DELETE FROM public.pdv_movements WHERE id = _pay.movement_id AND order_id IS NULL;
  END IF;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, reason, detail,
    reference_id, session_id, metadata, created_by)
  VALUES (_pay.store_id, 'estorno_pagamento_parcial', _operator_id, _operator_name,
    NULLIF(_verify->>'operator_id', '')::uuid, _verify->>'operator_name',
    _pay.amount, btrim(_reason),
    format('Pagamento parcial de R$ %s em %s estornado: %s',
      replace(to_char(_pay.amount, 'FM999999990.00'), '.', ','),
      _pay.method, btrim(_reason)),
    _payment_id, _pay.session_id,
    jsonb_build_object('tab_id', _pay.tab_id, 'method', _pay.method), auth.uid());
  RETURN jsonb_build_object('payment_id', _payment_id,
    'account', public.pdv_tab_account(_pay.tab_id));
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_tab_void_payment(uuid,text,text,uuid,text) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_tab_void_payment(uuid,text,text,uuid,text) TO authenticated;

-- Fechamento final da divisão: parcelas finais + parciais ativos
-- fecham o total; venda única; movimentos parciais vinculados à
-- venda; repetir a chamada devolve a mesma venda (idempotência).
CREATE OR REPLACE FUNCTION public.pdv_close_tab_split(
  _tab_id uuid, _session_id uuid, _payments jsonb,
  _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL,
  _cash_received numeric DEFAULT NULL, _cash_manager_pin text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _tab record; _prepaid jsonb; _order_id uuid;
  _voucher_payments jsonb; _payment jsonb; _code text; _key text;
  _lock jsonb; _existing record; _amount_cents bigint;
BEGIN
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _tab_id FOR UPDATE;
  IF _tab IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_tab.store_id);
  IF _tab.status = 'closed' AND _tab.order_id IS NOT NULL THEN
    RETURN _tab.order_id;
  END IF;
  IF _tab.status <> 'open' THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'method', method, 'amount', amount,
           'operator_id', operator_id, 'operator_name', operator_name,
           'paid_at', created_at) ORDER BY created_at), '[]'::jsonb)
    INTO _prepaid
    FROM public.pdv_tab_payments
   WHERE tab_id = _tab_id AND voided_at IS NULL;

  SELECT COALESCE(jsonb_agg(p), '[]'::jsonb) INTO _voucher_payments
    FROM jsonb_array_elements(COALESCE(_payments, '[]'::jsonb)) p
   WHERE public.pdv_normalize_payment_method(p->>'method', 'pdv') = 'vale_credito';
  IF jsonb_array_length(_voucher_payments) > 1 THEN
    RAISE EXCEPTION 'voucher_multiple: use um vale por venda';
  END IF;
  IF jsonb_array_length(_voucher_payments) = 1 THEN
    _payment := _voucher_payments->0;
    _code := NULLIF(_payment->>'voucher_code', '');
    _key := NULLIF(btrim(COALESCE(_payment->>'voucher_idempotency_key', '')), '');
    IF _code IS NULL OR _key IS NULL THEN
      RAISE EXCEPTION 'voucher_code_required: informe código e chave do vale';
    END IF;
    IF _key NOT LIKE 'redeem:%' THEN _key := 'redeem:' || _key; END IF;
    SELECT * INTO _existing FROM public.voucher_movements
     WHERE idempotency_key = _key AND type = 'redeem';
    IF FOUND AND _existing.sale_id IS NOT NULL AND _existing.store_id = _tab.store_id THEN
      RETURN _existing.sale_id;
    END IF;
    _amount_cents := ROUND((_payment->>'amount')::numeric * 100)::bigint;
    _lock := public.pdv_voucher_lock_validate(
      _tab.store_id, _code, _amount_cents,
      NULLIF(_payment->>'voucher_manager_pin', ''));
  END IF;

  _order_id := public.pdv_close_tab_core_v2(
    _tab_id, _session_id, _payments, COALESCE(_tab.checkout_discount, 0),
    _commission_rate, _manager_pin, _cash_received, _cash_manager_pin, _prepaid);

  UPDATE public.pdv_tab_payments SET order_id = _order_id
   WHERE tab_id = _tab_id AND voided_at IS NULL;
  UPDATE public.pdv_movements m SET order_id = _order_id
    FROM public.pdv_tab_payments p
   WHERE p.tab_id = _tab_id AND p.voided_at IS NULL
     AND p.movement_id = m.id AND m.order_id IS NULL;

  IF jsonb_array_length(_voucher_payments) = 1 THEN
    PERFORM public.pdv_voucher_redeem_internal(
      _tab.store_id, (_lock->>'voucher_id')::uuid, _amount_cents,
      _order_id, _session_id,
      NULLIF(_payment->>'operator_id', '')::uuid,
      NULLIF(_lock->>'manager_id', '')::uuid, _lock->>'manager_name', _key);
  END IF;
  RETURN _order_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_close_tab_split(uuid,uuid,jsonb,numeric,text,numeric,text) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_tab_split(uuid,uuid,jsonb,numeric,text,numeric,text) TO authenticated;

-- Guardas nos caminhos antigos: com parcial ativo, fechar pelo
-- caminho antigo duplicaria o dinheiro e cancelar sumiria com ele.
CREATE OR REPLACE FUNCTION public.pdv_close_tab(_tab_id uuid, _session_id uuid, _payments jsonb, _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL::text, _cash_received numeric DEFAULT NULL::numeric, _cash_manager_pin text DEFAULT NULL::text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id uuid; v_voucher_payments jsonb; v_payment jsonb;
  v_amount_cents bigint; v_code text; v_key text; v_lock jsonb;
  v_order_id uuid; v_existing record;
BEGIN
  IF EXISTS (SELECT 1 FROM public.pdv_tab_payments
              WHERE tab_id = _tab_id AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'tab_has_partial_payments: esta comanda tem pagamento parcial; finalize pelo Vender (divisão de conta)';
  END IF;
  SELECT COALESCE(jsonb_agg(p), '[]'::jsonb) INTO v_voucher_payments
    FROM jsonb_array_elements(COALESCE(_payments, '[]'::jsonb)) p
   WHERE public.pdv_normalize_payment_method(p->>'method', 'pdv') = 'vale_credito';
  IF jsonb_array_length(v_voucher_payments) = 0 THEN
    RETURN public.pdv_close_tab_core_boutique(
      _tab_id, _session_id, _payments, _pdv_discount,
      _commission_rate, _manager_pin, _cash_received, _cash_manager_pin);
  END IF;
  IF jsonb_array_length(v_voucher_payments) > 1 THEN
    RAISE EXCEPTION 'voucher_multiple: use um vale por venda';
  END IF;
  v_payment := v_voucher_payments->0;
  v_code := NULLIF(v_payment->>'voucher_code', '');
  v_key := NULLIF(btrim(COALESCE(v_payment->>'voucher_idempotency_key', '')), '');
  IF v_code IS NULL OR v_key IS NULL THEN
    RAISE EXCEPTION 'voucher_code_required: informe código e chave do vale';
  END IF;
  IF v_key NOT LIKE 'redeem:%' THEN v_key := 'redeem:' || v_key; END IF;
  SELECT store_id INTO v_store_id FROM public.pdv_tabs WHERE id = _tab_id;
  IF v_store_id IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_store_id);
  END IF;
  SELECT * INTO v_existing FROM public.voucher_movements
   WHERE idempotency_key = v_key AND type = 'redeem';
  IF FOUND AND v_existing.sale_id IS NOT NULL AND v_existing.store_id = v_store_id THEN
    RETURN v_existing.sale_id;
  END IF;
  IF (v_payment->>'amount')::numeric IS NULL
     OR ROUND((v_payment->>'amount')::numeric * 100)
        <> (v_payment->>'amount')::numeric * 100 THEN
    RAISE EXCEPTION 'voucher_invalid_amount: valor do vale precisa fechar em centavos';
  END IF;
  v_amount_cents := ROUND((v_payment->>'amount')::numeric * 100)::bigint;
  v_lock := public.pdv_voucher_lock_validate(
    v_store_id, v_code, v_amount_cents,
    NULLIF(v_payment->>'voucher_manager_pin', ''));
  v_order_id := public.pdv_close_tab_core_boutique(
    _tab_id, _session_id, _payments, _pdv_discount,
    _commission_rate, _manager_pin, _cash_received, _cash_manager_pin);
  PERFORM public.pdv_voucher_redeem_internal(
    v_store_id, (v_lock->>'voucher_id')::uuid, v_amount_cents,
    v_order_id, _session_id,
    NULLIF(v_payment->>'operator_id', '')::uuid,
    NULLIF(v_lock->>'manager_id', '')::uuid, v_lock->>'manager_name', v_key);
  RETURN v_order_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_cancel_tab(_tab_id uuid, _reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _store uuid; _table uuid;
BEGIN
  SELECT store_id, table_id INTO _store, _table FROM public.pdv_tabs WHERE id=_tab_id AND status='open' FOR UPDATE;
  IF _store IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_store);
  IF EXISTS (SELECT 1 FROM public.pdv_tab_payments
              WHERE tab_id = _tab_id AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'tab_has_partial_payments: estorne os pagamentos parciais com o gerente antes de cancelar a comanda';
  END IF;
  UPDATE public.pdv_tabs SET status='canceled', closed_at=now(), cancel_reason=NULLIF(_reason,''), updated_at=now()
   WHERE id=_tab_id;
  IF _table IS NOT NULL THEN
    UPDATE public.pdv_tables SET status='free', opened_at=NULL, opened_by=NULL, updated_at=now() WHERE id=_table;
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION public.pdv_waiter_snapshot(_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _session record;
  _store record;
BEGIN
  SELECT * INTO _session FROM public.pdv_waiter_session(_token);
  SELECT id, name INTO _store FROM public.stores WHERE id = _session.store_id;

  RETURN jsonb_build_object(
    'store', jsonb_build_object('id', _store.id, 'name', _store.name),
    'operator', jsonb_build_object(
      'id', _session.operator_id, 'name', _session.operator_name),
    'expires_at', _session.expires_at,
    'service_fee', public.pdv_service_fee_config(_session.store_id),
    'tables', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', t.id, 'label', t.label, 'seats', t.seats,
        'status', t.status, 'sort_order', t.sort_order
      ) ORDER BY t.sort_order, t.label)
      FROM public.pdv_tables t
      WHERE t.store_id = _session.store_id
    ), '[]'::jsonb),
    'tabs', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', tab.id, 'table_id', tab.table_id, 'code', tab.code,
        'customer_name', tab.customer_name, 'opened_at', tab.opened_at,
        'opened_by_operator_id', tab.opened_by_operator_id,
        'opened_by_operator_name', tab.opened_by_operator_name,
        'checkout_discount', COALESCE(tab.checkout_discount, 0),
        'paid_amount', (public.pdv_tab_account(tab.id)->>'paid')::numeric,
        'balance', (public.pdv_tab_account(tab.id)->>'balance')::numeric,
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', i.id, 'product_id', i.product_id, 'name', i.name,
            'quantity', i.quantity, 'unit_price', i.unit_price,
            'addons', COALESCE(i.addons, '[]'::jsonb),
            'observations', i.observations,
            'operator_id', i.operator_id,
            'operator_name', i.operator_name,
            'sent_to_kitchen_at', i.sent_to_kitchen_at,
            'created_at', i.created_at
          ) ORDER BY i.created_at)
          FROM public.pdv_tab_items i
          WHERE i.tab_id = tab.id
        ), '[]'::jsonb)
      ) ORDER BY tab.opened_at)
      FROM public.pdv_tabs tab
      WHERE tab.store_id = _session.store_id AND tab.status = 'open'
    ), '[]'::jsonb),
    'products', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name,
        'price', CASE
          WHEN COALESCE(p.promo_active, false)
               AND p.promo_price IS NOT NULL AND p.promo_price > 0
               AND (p.promo_starts_at IS NULL OR p.promo_starts_at <= now())
               AND (p.promo_ends_at IS NULL OR p.promo_ends_at >= now())
          THEN LEAST(p.price, p.promo_price)
          ELSE p.price END,
        'printer_target', p.printer_target,
        'sort_order', COALESCE(p.pdv_sort_order, p.sort_order, 0)
      ) ORDER BY COALESCE(p.pdv_sort_order, p.sort_order, 0), p.name)
      FROM public.products p
      WHERE p.store_id = _session.store_id
        AND COALESCE(p.is_available, true) = true
        AND COALESCE(p.metadata->>'out_of_stock', '') <> 'true'
        AND COALESCE(p.sold_by_weight, false) = false
        AND COALESCE(p.pdv_product_type, '') NOT IN ('combo', 'apparel')
        AND NOT EXISTS (
          SELECT 1 FROM public.product_variants v
           WHERE v.product_id = p.id AND v.active
        )
    ), '[]'::jsonb),
    'addon_groups', COALESCE((
      SELECT jsonb_agg(DISTINCT jsonb_build_object(
        'id', g.id, 'product_id', link.product_id, 'name', g.name,
        'min_select', g.min_select, 'max_select', g.max_select,
        'sort_order', g.sort_order,
        'price_replaces_base', COALESCE(g.price_replaces_base, false),
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', ai.id, 'group_id', ai.group_id, 'name', ai.name,
            'price', ai.price, 'sort_order', ai.sort_order
          ) ORDER BY ai.sort_order, ai.name)
          FROM public.addon_items ai
          WHERE ai.group_id = g.id
        ), '[]'::jsonb)
      ))
      FROM (
        SELECT product_id, id AS group_id
          FROM public.addon_groups
         WHERE product_id IS NOT NULL
        UNION
        SELECT product_id, addon_group_id AS group_id
          FROM public.product_addon_groups
      ) link
      JOIN public.addon_groups g ON g.id = link.group_id
      JOIN public.products p ON p.id = link.product_id
      WHERE p.store_id = _session.store_id
    ), '[]'::jsonb)
  );
END;
$function$
;

