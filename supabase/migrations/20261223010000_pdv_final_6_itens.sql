-- Correções finais do reteste 22/12/2026 à noite (6 itens, 23/12/2026).
-- 1) Remover item depois de parcial funciona ou recusa com valores,
--    nunca em silêncio; desconto/taxa recalculam; Auditoria completa.
-- 2) Autorização do desconto persiste na comanda (sem PIN repetido,
--    sem auditoria duplicada no fechamento).
-- Delivery intacto e desligado: nada aqui toca pedido/taxa/repasse.

ALTER TABLE public.pdv_tabs
  ADD COLUMN IF NOT EXISTS checkout_discount_pct numeric,
  ADD COLUMN IF NOT EXISTS checkout_discount_authorized_by_operator_id uuid,
  ADD COLUMN IF NOT EXISTS checkout_discount_authorized_by_name text,
  ADD COLUMN IF NOT EXISTS checkout_discount_authorized_subtotal numeric,
  ADD COLUMN IF NOT EXISTS checkout_discount_authorized_discount numeric,
  ADD COLUMN IF NOT EXISTS checkout_discount_authorized_at timestamptz;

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
    'troca_boutique','devolucao_boutique','vale_credito_gerado',
    'vale_credito_resgatado','vale_credito_estornado','vale_credito_cancelado',
    'vale_credito_expirado','reembolso_boutique','reembolso_cancelado',
    'reembolso_itens','item_comanda_cancelado','item_comanda_remocao_recusada',
    'taxa_servico_alterada','pagamento_parcial_comanda',
    'estorno_pagamento_parcial','desconto_comanda']));

-- Desconto autorizado e inalterado? Percentual igual, base não maior
-- que a autorizada e valor não maior que o autorizado.
CREATE OR REPLACE FUNCTION public.pdv_tab_discount_authorized(
  _tab_id uuid, _subtotal numeric, _discount numeric
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT COALESCE(_discount, 0) > 0
     AND t.checkout_discount_authorized_by_operator_id IS NOT NULL
     AND t.checkout_discount_pct IS NOT NULL
     AND ABS(COALESCE(_discount, 0)
             - ROUND(COALESCE(_subtotal, 0) * t.checkout_discount_pct / 100, 2)) <= 0.01
     AND COALESCE(_subtotal, 0)
           <= COALESCE(t.checkout_discount_authorized_subtotal, 0) + 0.01
     AND COALESCE(_discount, 0)
           <= COALESCE(t.checkout_discount_authorized_discount, 0) + 0.01
    FROM public.pdv_tabs t WHERE t.id = _tab_id;
$function$;
REVOKE ALL ON FUNCTION public.pdv_tab_discount_authorized(uuid,numeric,numeric)
  FROM PUBLIC, anon, authenticated;

-- Conta da comanda expõe a autorização (tela não pede PIN de novo).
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
    'discount_pct', _tab.checkout_discount_pct,
    'discount_authorized',
      public.pdv_tab_discount_authorized(_tab_id, _subtotal, _discount),
    'discount_authorized_by_name',
      _tab.checkout_discount_authorized_by_name,
    'service_fee', _fee,
    'service_fee_percent', CASE WHEN _fee > 0 THEN (_cfg->>'percent')::numeric END,
    'total', _total, 'paid', ROUND(_paid, 2),
    'balance', ROUND(_total - _paid, 2));
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_tab_account(uuid) FROM anon, authenticated;

-- Definir desconto grava percentual + autorizador uma única vez.
CREATE OR REPLACE FUNCTION public.pdv_tab_set_discount(_tab_id uuid, _discount numeric, _manager_pin text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _tab record; _account jsonb; _subtotal numeric; _op jsonb; _verify jsonb;
  _pct numeric; _changed boolean; _new_authorization boolean := false;
BEGIN
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _tab_id AND status = 'open' FOR UPDATE;
  IF _tab IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_tab.store_id);
  _op := public.pdv_resolve_cashier_operator(_tab.store_id, NULL, _operator_id, _operator_name);
  _operator_id := NULLIF(_op->>'operator_id', '')::uuid;
  _operator_name := _op->>'operator_name';
  SELECT COALESCE(SUM(quantity * unit_price), 0) INTO _subtotal
    FROM public.pdv_tab_items WHERE tab_id = _tab_id;
  _subtotal := ROUND(_subtotal, 2);
  IF COALESCE(_discount, -1) < 0 OR _discount > _subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', _discount;
  END IF;
  _pct := CASE WHEN _subtotal > 0
    THEN ROUND(ROUND(_discount, 2) / _subtotal * 100, 4) ELSE 0 END;
  _changed := ROUND(_discount, 2) <> COALESCE(_tab.checkout_discount, 0)
    OR COALESCE(_tab.checkout_discount_pct, -1) <> _pct;
  -- Mesmo desconto já autorizado: não pede PIN nem audita de novo.
  IF NOT _changed
     AND public.pdv_tab_discount_authorized(_tab_id, _subtotal, ROUND(_discount, 2)) THEN
    RETURN public.pdv_tab_account(_tab_id);
  END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_discount_manager_pin(_tab.store_id, _subtotal, _discount, _manager_pin);
  END IF;
  IF NULLIF(btrim(COALESCE(_manager_pin, '')), '') IS NOT NULL
     AND COALESCE(auth.role(), '') = 'authenticated' THEN
    _verify := public.pdv_verify_manager_pin(_tab.store_id, btrim(_manager_pin));
    _new_authorization := COALESCE((_verify->>'ok')::boolean, false);
  END IF;
  UPDATE public.pdv_tabs SET
      checkout_discount = ROUND(_discount, 2),
      checkout_discount_pct = _pct,
      checkout_discount_authorized_by_operator_id =
        CASE WHEN _new_authorization
             THEN NULLIF(_verify->>'operator_id', '')::uuid
             WHEN ROUND(_discount, 2) = 0 THEN NULL
             ELSE checkout_discount_authorized_by_operator_id END,
      checkout_discount_authorized_by_name =
        CASE WHEN _new_authorization THEN _verify->>'operator_name'
             WHEN ROUND(_discount, 2) = 0 THEN NULL
             ELSE checkout_discount_authorized_by_name END,
      checkout_discount_authorized_subtotal =
        CASE WHEN _new_authorization THEN _subtotal
             WHEN ROUND(_discount, 2) = 0 THEN NULL
             ELSE checkout_discount_authorized_subtotal END,
      checkout_discount_authorized_discount =
        CASE WHEN _new_authorization THEN ROUND(_discount, 2)
             WHEN ROUND(_discount, 2) = 0 THEN NULL
             ELSE checkout_discount_authorized_discount END,
      checkout_discount_authorized_at =
        CASE WHEN _new_authorization THEN now()
             WHEN ROUND(_discount, 2) = 0 THEN NULL
             ELSE checkout_discount_authorized_at END,
      updated_at = now()
   WHERE id = _tab_id;
  _account := public.pdv_tab_account(_tab_id);
  IF (_account->>'paid')::numeric > (_account->>'total')::numeric + 0.004 THEN
    RAISE EXCEPTION 'discount_below_paid: já foi pago R$ % nesta comanda; o desconto novo deixaria o total abaixo do pago. Estorne um pagamento parcial com o gerente antes.',
      replace(to_char((_account->>'paid')::numeric, 'FM999999990.00'), '.', ',');
  END IF;
  IF _changed OR _new_authorization THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name, amount, detail,
      reference_id, metadata, created_by)
    VALUES (_tab.store_id, 'desconto_comanda', _operator_id, _operator_name,
      NULLIF(_verify->>'operator_id', '')::uuid, _verify->>'operator_name',
      ROUND(_discount, 2),
      format('Desconto da comanda definido em R$ %s (total R$ %s, já pago R$ %s)',
        replace(to_char(_discount, 'FM999999990.00'), '.', ','),
        replace(to_char((_account->>'total')::numeric, 'FM999999990.00'), '.', ','),
        replace(to_char((_account->>'paid')::numeric, 'FM999999990.00'), '.', ',')),
      _tab_id, jsonb_build_object('tab_id', _tab_id, 'account', _account,
        'discount_pct', _pct), auth.uid());
  END IF;
  RETURN _account;
END;
$function$;

-- Remover item pelo caixa, inclusive depois de parcial.
DROP FUNCTION IF EXISTS public.pdv_remove_tab_item_cashier(uuid,text,text,uuid,text);
CREATE OR REPLACE FUNCTION public.pdv_remove_tab_item_cashier(
  _item_id uuid, _manager_pin text, _reason text,
  _operator_id uuid DEFAULT NULL, _operator_name text DEFAULT NULL,
  _idempotency_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _row record; _verify jsonb; _op jsonb; _table_label text;
  _key text := NULLIF(btrim(COALESCE(_idempotency_key, '')), '');
  _existing record; _old_subtotal numeric; _new_subtotal numeric;
  _pct numeric; _new_discount numeric; _cfg jsonb; _fee numeric := 0;
  _new_total numeric; _paid numeric; _allocated numeric;
  _account jsonb;
BEGIN
  IF _key IS NOT NULL THEN
    SELECT * INTO _existing FROM public.pdv_audit_events
     WHERE metadata->>'removal_key' = _key
       AND event_type = 'item_comanda_cancelado'
     ORDER BY created_at DESC LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'replayed', true,
        'account', public.pdv_tab_account(_existing.reference_id));
    END IF;
  END IF;
  IF NULLIF(btrim(COALESCE(_manager_pin, '')), '') IS NULL THEN
    RAISE EXCEPTION 'manager_pin_required: remover item da comanda pelo caixa pede PIN do gerente';
  END IF;
  IF length(btrim(COALESCE(_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'reason_required: informe o motivo da remoção do item';
  END IF;
  SELECT i.*, t.store_id, t.status AS tab_status, t.customer_name,
         t.table_id, t.code, t.checkout_discount, t.checkout_discount_pct
    INTO _row FROM public.pdv_tab_items i
    JOIN public.pdv_tabs t ON t.id = i.tab_id WHERE i.id = _item_id FOR UPDATE OF i, t;
  IF _row.id IS NULL THEN
    RAISE EXCEPTION 'item_not_found: este item já não está na comanda; atualize a tela';
  END IF;
  PERFORM public.pdv_assert_store_owner(_row.store_id);
  IF _row.tab_status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open: a comanda já foi fechada; o item faz parte do histórico da venda';
  END IF;
  _verify := public.pdv_verify_manager_pin(_row.store_id, btrim(_manager_pin));
  IF NOT COALESCE((_verify->>'ok')::boolean, false) THEN
    RAISE EXCEPTION 'manager_pin_invalid: PIN do gerente incorreto';
  END IF;
  _op := public.pdv_resolve_cashier_operator(_row.store_id, NULL, _operator_id, _operator_name);
  SELECT label INTO _table_label FROM public.pdv_tables WHERE id = _row.table_id;

  SELECT COALESCE(SUM(quantity * unit_price), 0) INTO _old_subtotal
    FROM public.pdv_tab_items WHERE tab_id = _row.tab_id;
  _old_subtotal := ROUND(_old_subtotal, 2);
  _new_subtotal := ROUND(_old_subtotal - _row.quantity * _row.unit_price, 2);
  _pct := COALESCE(_row.checkout_discount_pct,
    CASE WHEN _old_subtotal > 0
      THEN COALESCE(_row.checkout_discount, 0) / _old_subtotal * 100 ELSE 0 END);
  _new_discount := ROUND(_new_subtotal * _pct / 100, 2);
  _cfg := public.pdv_service_fee_config(_row.store_id);
  IF COALESCE((_cfg->>'enabled')::boolean, false) THEN
    _fee := ROUND(GREATEST(_new_subtotal - _new_discount, 0)
      * COALESCE((_cfg->>'percent')::numeric, 0) / 100, 2);
  END IF;
  _new_total := GREATEST(_new_subtotal - _new_discount, 0) + _fee;
  SELECT COALESCE(SUM(amount), 0) INTO _paid
    FROM public.pdv_tab_payments
   WHERE tab_id = _row.tab_id AND voided_at IS NULL;
  _paid := ROUND(_paid, 2);
  SELECT COALESCE(SUM((a->>'amount')::numeric), 0) INTO _allocated
    FROM public.pdv_tab_payments p,
         jsonb_array_elements(COALESCE(p.allocations, '[]'::jsonb)) a
   WHERE p.tab_id = _row.tab_id AND p.voided_at IS NULL
     AND (a->>'tab_item_id')::uuid = _row.id;

  -- Recusa visível e auditada (nunca silêncio, nunca saldo negativo).
  IF _paid > _new_total + 0.004 OR _allocated > 0 THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name, amount, reason, detail,
      reference_id, metadata, created_by)
    VALUES (_row.store_id, 'item_comanda_remocao_recusada',
      NULLIF(_op->>'operator_id', '')::uuid, _op->>'operator_name',
      NULLIF(_verify->>'operator_id', '')::uuid, _verify->>'operator_name',
      _row.quantity * _row.unit_price, left(btrim(_reason), 200),
      left(format('%s · %s · remoção recusada: já pago R$ %s, novo total R$ %s, diferença R$ %s%s',
        COALESCE(_table_label, 'Comanda no nome'), _row.name,
        replace(to_char(_paid, 'FM999999990.00'), '.', ','),
        replace(to_char(_new_total, 'FM999999990.00'), '.', ','),
        replace(to_char(GREATEST(_paid - _new_total, 0), 'FM999999990.00'), '.', ','),
        CASE WHEN _allocated > 0
          THEN ' · item já pago por seleção (R$ '
            || replace(to_char(_allocated, 'FM999999990.00'), '.', ',') || ')'
          ELSE '' END), 500),
      _row.tab_id,
      jsonb_build_object('tab_id', _row.tab_id, 'item_id', _row.id,
        'result', 'refused', 'paid', _paid, 'new_total', _new_total,
        'allocated', _allocated,
        'waiter_operator_id', _row.operator_id,
        'waiter_operator_name', _row.operator_name),
      auth.uid());
    RETURN jsonb_build_object('ok', false,
      'error', CASE WHEN _allocated > 0 AND _paid <= _new_total + 0.004
        THEN 'item_already_paid' ELSE 'paid_above_new_total' END,
      'message', CASE WHEN _allocated > 0 AND _paid <= _new_total + 0.004
        THEN format('Não removido: "%s" já foi pago por seleção nesta comanda. Estorne esse pagamento parcial com o gerente antes de remover.', _row.name)
        ELSE format('Não removido: já foi pago R$ %s e o novo total seria R$ %s (diferença de R$ %s). Estorne um pagamento parcial com o gerente antes de remover.',
          replace(to_char(_paid, 'FM999999990.00'), '.', ','),
          replace(to_char(_new_total, 'FM999999990.00'), '.', ','),
          replace(to_char(_paid - _new_total, 'FM999999990.00'), '.', ',')) END,
      'paid', _paid, 'new_total', _new_total,
      'difference', ROUND(GREATEST(_paid - _new_total, 0), 2),
      'account', public.pdv_tab_account(_row.tab_id));
  END IF;

  DELETE FROM public.pdv_tab_items WHERE id = _item_id;
  -- Desconto percentual recalcula na nova base; autorização segue
  -- válida (base menor, mesmo percentual, gerente da remoção auditado).
  UPDATE public.pdv_tabs SET
      checkout_discount = _new_discount,
      checkout_discount_pct = CASE WHEN _new_discount > 0 THEN _pct ELSE checkout_discount_pct END,
      checkout_discount_authorized_subtotal =
        CASE WHEN checkout_discount_authorized_by_operator_id IS NOT NULL
             THEN _new_subtotal ELSE checkout_discount_authorized_subtotal END,
      checkout_discount_authorized_discount =
        CASE WHEN checkout_discount_authorized_by_operator_id IS NOT NULL
             THEN _new_discount ELSE checkout_discount_authorized_discount END,
      updated_at = now()
   WHERE id = _row.tab_id;
  IF _row.sent_to_kitchen_at IS NOT NULL THEN
    INSERT INTO public.pdv_kitchen_print_jobs (store_id, tab_id, payload, idempotency_key)
    VALUES (_row.store_id, _row.tab_id, jsonb_build_object(
      'kind', 'waiter_cancel', 'table_label', _table_label, 'tab_code', _row.code,
      'tab_kind', CASE WHEN _row.table_id IS NULL THEN 'nome' ELSE 'mesa' END,
      'customer_name', _row.customer_name, 'operator_name', _row.operator_name,
      'items', jsonb_build_array(jsonb_build_object('id', _row.id, 'name', _row.name,
        'quantity', _row.quantity, 'addons', COALESCE(_row.addons, '[]'::jsonb),
        'observations', _row.observations))),
      'cancel:' || _item_id::text)
    ON CONFLICT (store_id, idempotency_key) DO NOTHING;
  END IF;
  _account := public.pdv_tab_account(_row.tab_id);
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, reason, detail,
    reference_id, metadata, created_by)
  VALUES (_row.store_id, 'item_comanda_cancelado',
    NULLIF(_op->>'operator_id', '')::uuid, _op->>'operator_name',
    NULLIF(_verify->>'operator_id', '')::uuid, _verify->>'operator_name',
    _row.quantity * _row.unit_price, left(btrim(_reason), 200),
    left(format('%s · %s · item removido pelo caixa%s · novo total R$ %s, já pago R$ %s, saldo R$ %s',
      COALESCE(_table_label, 'Comanda no nome'), _row.name,
      CASE WHEN _row.operator_name IS NOT NULL THEN ' · lançado por ' || _row.operator_name ELSE '' END,
      replace(to_char((_account->>'total')::numeric, 'FM999999990.00'), '.', ','),
      replace(to_char((_account->>'paid')::numeric, 'FM999999990.00'), '.', ','),
      replace(to_char((_account->>'balance')::numeric, 'FM999999990.00'), '.', ',')), 500),
    _row.tab_id,
    jsonb_build_object('tab_id', _row.tab_id, 'item_id', _row.id,
      'result', 'removed', 'removal_key', _key, 'account', _account,
      'waiter_operator_id', _row.operator_id,
      'waiter_operator_name', _row.operator_name,
      'sent_to_kitchen', _row.sent_to_kitchen_at IS NOT NULL),
    auth.uid());
  RETURN jsonb_build_object('ok', true, 'replayed', false, 'account', _account);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_remove_tab_item_cashier(uuid,text,text,uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_remove_tab_item_cashier(uuid,text,text,uuid,text,text) TO authenticated;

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
  -- Final 6 itens (23/12/2026): desconto já autorizado nesta comanda,
  -- sem aumento de percentual/base, não pede PIN de novo no fechamento.
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT public.pdv_tab_discount_authorized(_tab_id, _subtotal, _discount) THEN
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
       'discount_authorized_by_operator_id',
         (SELECT checkout_discount_authorized_by_operator_id
            FROM public.pdv_tabs WHERE id = _tab_id),
       'discount_authorized_by_name',
         (SELECT checkout_discount_authorized_by_name
            FROM public.pdv_tabs WHERE id = _tab_id),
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

-- Autorizador da venda: PIN do fechamento ou, sem PIN repetido, o
-- gerente que autorizou o desconto da comanda. Campos separados:
-- caixa que fechou, garçom (metadata do core) e autorizador.
CREATE OR REPLACE FUNCTION public.pdv_stamp_sale_operator(
  _order_id uuid, _store_id uuid, _session_id uuid,
  _operator_id uuid, _operator_name text,
  _manager_pin text DEFAULT NULL, _cash_manager_pin text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE _op jsonb; _verify jsonb; _auth_id uuid; _auth_name text; _pin text;
BEGIN
  IF _order_id IS NULL THEN RETURN NULL; END IF;
  _op := public.pdv_resolve_cashier_operator(_store_id, _session_id, _operator_id, _operator_name);
  FOREACH _pin IN ARRAY ARRAY[_manager_pin, _cash_manager_pin] LOOP
    IF _auth_id IS NULL AND NULLIF(btrim(COALESCE(_pin, '')), '') IS NOT NULL
       AND COALESCE(auth.role(), '') = 'authenticated' THEN
      _verify := public.pdv_verify_manager_pin(_store_id, btrim(_pin));
      IF COALESCE((_verify->>'ok')::boolean, false) THEN
        _auth_id := NULLIF(_verify->>'operator_id', '')::uuid;
        _auth_name := _verify->>'operator_name';
      END IF;
    END IF;
  END LOOP;
  IF _auth_id IS NULL THEN
    SELECT checkout_discount_authorized_by_operator_id,
           checkout_discount_authorized_by_name
      INTO _auth_id, _auth_name
      FROM public.pdv_tabs WHERE order_id = _order_id AND store_id = _store_id;
  END IF;
  UPDATE public.orders SET metadata = COALESCE(metadata, '{}'::jsonb)
      || jsonb_strip_nulls(jsonb_build_object(
        'cashier_operator_id', NULLIF(_op->>'operator_id', '')::uuid,
        'cashier_operator_name', _op->>'operator_name',
        'authorized_by_operator_id', _auth_id,
        'authorized_by_name', _auth_name))
   WHERE id = _order_id AND store_id = _store_id;
  UPDATE public.pdv_movements
     SET operator_id = COALESCE(operator_id, NULLIF(_op->>'operator_id', '')::uuid)
   WHERE order_id = _order_id AND store_id = _store_id;
  UPDATE public.pdv_audit_events SET
      operator_id = COALESCE(operator_id, NULLIF(_op->>'operator_id', '')::uuid),
      operator_name = COALESCE(operator_name, _op->>'operator_name'),
      authorized_by_operator_id = COALESCE(authorized_by_operator_id, _auth_id),
      authorized_by_name = COALESCE(authorized_by_name, _auth_name)
   WHERE store_id = _store_id AND reference_id = _order_id;
  RETURN _op || jsonb_build_object('authorized_by_operator_id', _auth_id,
    'authorized_by_name', _auth_name);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_stamp_sale_operator(uuid,uuid,uuid,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
