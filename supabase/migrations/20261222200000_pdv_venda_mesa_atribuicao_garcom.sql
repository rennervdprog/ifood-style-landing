-- P0 reteste do novo modelo de garçom/mesas (22/12/2026).
--
-- Venda de mesa/comanda caía em "Sem operador" na Produtividade por
-- Operador e o Histórico não mostrava mesa/cliente/garçom: o
-- fechamento gravava o movimento sem operator_id e a venda sem a
-- atribuição. Recria pdv_close_tab_core_boutique a partir da
-- definição viva de 22/12/2026 (pós taxa de serviço), mudando só:
--   1. waiter_breakdown: quanto cada garçom lançou na comanda;
--   2. orders.metadata com mesa/código/cliente/garçom(s);
--   3. order_items.metadata com autor do item;
--   4. pdv_movements.operator_id = garçom principal e descrição
--      com mesa/comanda, cliente e garçom.
-- Taxa de serviço, desconto, vale, estoque e travas: idênticos ao vivo.
-- A Produtividade rateia pelo breakdown quando há 2+ garçons.

CREATE OR REPLACE FUNCTION public.pdv_close_tab_core_boutique(_tab_id uuid, _session_id uuid, _payments jsonb, _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL::text, _cash_received numeric DEFAULT NULL::numeric, _cash_manager_pin text DEFAULT NULL::text)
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
BEGIN
  SELECT t.store_id, t.table_id, NULLIF(btrim(t.customer_name), ''),
         t.code, t.opened_by_operator_id, t.opened_by_operator_name
    INTO _store, _table, _customer_name,
         _tab_code, _opened_by_id, _opened_by_name
    FROM public.pdv_tabs t WHERE t.id=_tab_id AND t.status='open';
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
  IF (_payments IS NULL OR jsonb_array_length(_payments) = 0) AND _total > 0 THEN
    RAISE EXCEPTION 'no_payments';
  END IF;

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
    _store, _total - public.pdv_voucher_amount_in_payments(_payments), _cash_received, _cash_manager_pin);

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
              THEN _waiter_breakdown END))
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

  FOR _payment IN SELECT * FROM jsonb_array_elements(_payments_norm) LOOP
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
        replace(to_char(_cash_received - (_total - public.pdv_voucher_amount_in_payments(_payments)), 'FM999999990.00'), '.', ','),
        replace(to_char((_cash_assert->>'limit')::numeric, 'FM999999990.00'), '.', ',')),
      _order_id, _session_id,
      jsonb_build_object(
        'unit', 'brl',
        'total', _total,
        'cash_received', _cash_received,
        'troco', _cash_received - (_total - public.pdv_voucher_amount_in_payments(_payments)),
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
