-- Correções da divisão/Vender (reteste 22/12/2026).
-- P0: remover item da comanda pelo caixa exige gerente+motivo+auditoria;
-- venda nova grava operador do caixa, garçom e autorizador;
-- abrir comanda no PDV aceita garçom opcional. Balcão não muda de fluxo.

CREATE OR REPLACE FUNCTION public.pdv_resolve_cashier_operator(
  _store_id uuid, _session_id uuid, _operator_id uuid, _operator_name text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _id uuid; _name text;
BEGIN
  IF _operator_id IS NOT NULL THEN
    SELECT id, name INTO _id, _name FROM public.pdv_operators
     WHERE id = _operator_id AND store_id = _store_id AND active IS NOT FALSE;
    IF _id IS NULL THEN
      RAISE EXCEPTION 'invalid_operator: operador não pertence a esta loja ou está inativo';
    END IF;
    RETURN jsonb_build_object('operator_id', _id, 'operator_name', _name, 'source', 'pin');
  END IF;
  IF _session_id IS NOT NULL THEN
    SELECT o.id, o.name INTO _id, _name
      FROM public.pdv_sessions s
      JOIN public.pdv_operators o ON o.id = s.opened_by_operator_id
     WHERE s.id = _session_id AND s.store_id = _store_id AND o.active IS NOT FALSE;
    IF _id IS NOT NULL THEN
      RETURN jsonb_build_object('operator_id', _id, 'operator_name', _name, 'source', 'session');
    END IF;
  END IF;
  _name := NULLIF(left(btrim(COALESCE(_operator_name, '')), 120), '');
  IF _name IS NULL AND auth.uid() IS NOT NULL THEN
    SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''))
      INTO _name FROM public.profiles WHERE user_id = auth.uid() LIMIT 1;
  END IF;
  RETURN jsonb_build_object('operator_id', NULL,
    'operator_name', COALESCE(_name, 'Dono da loja'), 'source', 'owner');
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_resolve_cashier_operator(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated;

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
  UPDATE public.orders SET metadata = COALESCE(metadata, '{}'::jsonb)
      || jsonb_strip_nulls(jsonb_build_object(
        'cashier_operator_id', NULLIF(_op->>'operator_id', '')::uuid,
        'cashier_operator_name', _op->>'operator_name',
        'authorized_by_operator_id', _auth_id,
        'authorized_by_name', _auth_name))
   WHERE id = _order_id AND store_id = _store_id;
  -- Balcão: movimento nasce do operador do caixa. Mesa: movimento já
  -- traz o garçom principal (rateio) e não é sobrescrito.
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

CREATE OR REPLACE FUNCTION public.pdv_remove_tab_item_cashier(
  _item_id uuid, _manager_pin text, _reason text,
  _operator_id uuid DEFAULT NULL, _operator_name text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE _row record; _verify jsonb; _op jsonb; _table_label text;
BEGIN
  IF NULLIF(btrim(COALESCE(_manager_pin, '')), '') IS NULL THEN
    RAISE EXCEPTION 'manager_pin_required: remover item da comanda pelo caixa pede PIN do gerente';
  END IF;
  IF length(btrim(COALESCE(_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'reason_required: informe o motivo da remoção do item';
  END IF;
  SELECT i.*, t.store_id, t.status AS tab_status, t.customer_name, t.table_id, t.code
    INTO _row FROM public.pdv_tab_items i
    JOIN public.pdv_tabs t ON t.id = i.tab_id WHERE i.id = _item_id FOR UPDATE OF i;
  IF _row.id IS NULL THEN RAISE EXCEPTION 'item_not_found'; END IF;
  PERFORM public.pdv_assert_store_owner(_row.store_id);
  IF _row.tab_status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open: a comanda já foi fechada; o item faz parte do histórico da venda';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pdv_tab_payments
              WHERE tab_id = _row.tab_id AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'tab_has_partial_payments: comanda com pagamento parcial não remove item; estorne o parcial com o gerente antes';
  END IF;
  _verify := public.pdv_verify_manager_pin(_row.store_id, btrim(_manager_pin));
  IF NOT COALESCE((_verify->>'ok')::boolean, false) THEN
    RAISE EXCEPTION 'manager_pin_invalid: PIN do gerente incorreto';
  END IF;
  _op := public.pdv_resolve_cashier_operator(_row.store_id, NULL, _operator_id, _operator_name);
  DELETE FROM public.pdv_tab_items WHERE id = _item_id;
  SELECT label INTO _table_label FROM public.pdv_tables WHERE id = _row.table_id;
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
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, reason, detail,
    reference_id, metadata, created_by)
  VALUES (_row.store_id, 'item_comanda_cancelado',
    NULLIF(_op->>'operator_id', '')::uuid, _op->>'operator_name',
    NULLIF(_verify->>'operator_id', '')::uuid, _verify->>'operator_name',
    _row.quantity * _row.unit_price, left(btrim(_reason), 200),
    left(format('%s · %s · item removido pelo caixa%s',
      COALESCE(_table_label, 'Comanda no nome'), _row.name,
      CASE WHEN _row.operator_name IS NOT NULL THEN ' · lançado por ' || _row.operator_name ELSE '' END), 500),
    _row.tab_id,
    jsonb_build_object('tab_id', _row.tab_id, 'item_id', _row.id,
      'waiter_operator_id', _row.operator_id, 'waiter_operator_name', _row.operator_name,
      'sent_to_kitchen', _row.sent_to_kitchen_at IS NOT NULL),
    auth.uid());
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_remove_tab_item_cashier(uuid,text,text,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_remove_tab_item_cashier(uuid,text,text,uuid,text) TO authenticated;


DROP FUNCTION IF EXISTS public.pdv_open_tab(uuid,uuid,text,text);
CREATE OR REPLACE FUNCTION public.pdv_open_tab(_store_id uuid, _table_id uuid DEFAULT NULL::uuid, _code text DEFAULT NULL::text, _customer_name text DEFAULT NULL::text, _waiter_operator_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _tab_id uuid;
  _tstatus text;
  _name text := NULLIF(left(btrim(COALESCE(_customer_name, '')), 120), '');
  _typed_code text := NULLIF(left(btrim(COALESCE(_code, '')), 40), '');
  _final_code text;
  _try integer;
  _waiter_name text;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  IF _waiter_operator_id IS NOT NULL THEN
    SELECT name INTO _waiter_name FROM public.pdv_operators
     WHERE id = _waiter_operator_id AND store_id = _store_id
       AND role = 'garcom' AND active IS NOT FALSE;
    IF _waiter_name IS NULL THEN
      RAISE EXCEPTION 'invalid_waiter: garçom não pertence a esta loja ou está inativo';
    END IF;
  END IF;
  IF _table_id IS NOT NULL THEN
    SELECT status INTO _tstatus
      FROM public.pdv_tables
     WHERE id = _table_id AND store_id = _store_id
     FOR UPDATE;
    IF _tstatus IS NULL THEN RAISE EXCEPTION 'table_not_found'; END IF;
    IF _tstatus <> 'free' THEN RAISE EXCEPTION 'table_not_free'; END IF;
    UPDATE public.pdv_tables
       SET status = 'occupied', opened_at = now(),
           opened_by = auth.uid(), updated_at = now()
     WHERE id = _table_id;
    INSERT INTO public.pdv_tabs (store_id, table_id, code, customer_name, opened_by, opened_by_operator_id, opened_by_operator_name)
    VALUES (_store_id, _table_id, _typed_code, _name, auth.uid(), _waiter_operator_id, _waiter_name)
    RETURNING id INTO _tab_id;
    RETURN _tab_id;
  END IF;

  IF _name IS NULL OR length(_name) < 2 THEN
    RAISE EXCEPTION 'customer_name_required: informe o nome do cliente';
  END IF;
  IF _typed_code IS NOT NULL THEN
    BEGIN
      INSERT INTO public.pdv_tabs (store_id, table_id, code, customer_name, opened_by, opened_by_operator_id, opened_by_operator_name)
      VALUES (_store_id, NULL, _typed_code, _name, auth.uid(), _waiter_operator_id, _waiter_name)
      RETURNING id INTO _tab_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'tab_code_in_use: já tem comanda aberta com esse código';
    END;
    RETURN _tab_id;
  END IF;
  FOR _try IN 1..20 LOOP
    _final_code := public.pdv_next_tab_code(_store_id);
    BEGIN
      INSERT INTO public.pdv_tabs (store_id, table_id, code, customer_name, opened_by, opened_by_operator_id, opened_by_operator_name)
      VALUES (_store_id, NULL, _final_code, _name, auth.uid(), _waiter_operator_id, _waiter_name)
      RETURNING id INTO _tab_id;
      RETURN _tab_id;
    EXCEPTION WHEN unique_violation THEN
      NULL; -- código tomado na corrida: tenta outro
    END;
  END LOOP;
  RAISE EXCEPTION 'tab_code_exhausted: sem código curto livre entre as comandas abertas';
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_open_tab(uuid,uuid,text,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_open_tab(uuid,uuid,text,text,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdv_finalize_sale(_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id uuid := NULLIF(_payload->>'store_id', '')::uuid;
  v_session_id uuid := NULLIF(_payload->>'session_id', '')::uuid;
  v_operator_id uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_payments jsonb := COALESCE(_payload->'payments', '[]'::jsonb);
  v_voucher_payments jsonb;
  v_payment jsonb;
  v_amount_cents bigint;
  v_code text;
  v_key text;
  v_lock jsonb;
  v_result jsonb;
  v_order_id uuid;
  v_redeem jsonb;
  v_existing record;
  v_op jsonb;
BEGIN
  IF v_store_id IS NOT NULL THEN
    v_op := public.pdv_resolve_cashier_operator(
      v_store_id, v_session_id, v_operator_id, _payload->>'operator_name');
    v_operator_id := NULLIF(v_op->>'operator_id', '')::uuid;
    _payload := _payload || jsonb_build_object(
      'operator_id', v_operator_id, 'operator_name', v_op->>'operator_name');
  END IF;
  SELECT COALESCE(jsonb_agg(p), '[]'::jsonb) INTO v_voucher_payments
    FROM jsonb_array_elements(v_payments) p
   WHERE public.pdv_normalize_payment_method(p->>'method', 'pdv')
         = 'vale_credito';
  IF jsonb_array_length(v_voucher_payments) = 0 THEN
    v_result := public.pdv_finalize_sale_core_boutique(_payload);
    PERFORM public.pdv_stamp_sale_operator(
      NULLIF(v_result->>'order_id', '')::uuid, v_store_id, v_session_id,
      v_operator_id, v_op->>'operator_name',
      NULLIF(_payload->>'manager_pin', ''), NULLIF(_payload->>'cash_manager_pin', ''));
    RETURN v_result;
  END IF;
  IF jsonb_array_length(v_voucher_payments) > 1 THEN
    RAISE EXCEPTION 'voucher_multiple: use um vale por venda';
  END IF;
  v_payment := v_voucher_payments->0;
  v_code := COALESCE(NULLIF(v_payment->>'voucher_code', ''),
                     NULLIF(_payload->>'voucher_code', ''));
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'voucher_code_required: informe o código do vale';
  END IF;
  IF (v_payment->>'amount')::numeric IS NULL
     OR ROUND((v_payment->>'amount')::numeric * 100)
        <> (v_payment->>'amount')::numeric * 100 THEN
    RAISE EXCEPTION 'voucher_invalid_amount: valor do vale precisa fechar em centavos';
  END IF;
  v_amount_cents := ROUND((v_payment->>'amount')::numeric * 100)::bigint;
  v_key := COALESCE(
    NULLIF(btrim(COALESCE(_payload->>'voucher_idempotency_key', '')), ''),
    NULLIF(btrim(COALESCE(v_payment->>'voucher_idempotency_key', '')), ''),
    CASE WHEN NULLIF(_payload->>'client_uuid', '') IS NOT NULL
         THEN 'redeem:client:' || (_payload->>'client_uuid')
         END);
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'voucher_idempotency_required: resgate precisa de chave de idempotência';
  END IF;
  IF v_key NOT LIKE 'redeem:%' THEN
    v_key := 'redeem:' || v_key;
  END IF;
  -- Dono conferido antes do replay: conhecer a chave não revela
  -- venda de outra loja.
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_store_id);
  END IF;
  -- Replay do mesmo gesto: devolve a venda já criada, sem resgatar
  -- de novo (o front mantém a chave até o sucesso).
  SELECT * INTO v_existing FROM public.voucher_movements
   WHERE idempotency_key = v_key AND type = 'redeem';
  IF FOUND AND v_existing.sale_id IS NOT NULL
     AND v_existing.store_id = v_store_id THEN
    PERFORM public.pdv_stamp_sale_operator(
      v_existing.sale_id, v_store_id, v_session_id,
      v_operator_id, v_op->>'operator_name',
      NULLIF(_payload->>'manager_pin', ''), NULLIF(_payload->>'cash_manager_pin', ''));
    RETURN jsonb_build_object(
      'order_id', v_existing.sale_id, 'idempotent', true,
      'stock_decremented', true,
      'voucher', jsonb_build_object(
        'code', v_code, 'amount_cents', v_existing.amount_cents,
        'balance_after_cents', v_existing.balance_after_cents));
  END IF;
  v_lock := public.pdv_voucher_lock_validate(
    v_store_id, v_code, v_amount_cents,
    NULLIF(_payload->>'voucher_manager_pin', ''));
  v_result := public.pdv_finalize_sale_core_boutique(_payload);
  v_order_id := NULLIF(v_result->>'order_id', '')::uuid;
  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'voucher_sale_failed: venda não foi criada, vale não foi usado';
  END IF;
  v_redeem := public.pdv_voucher_redeem_internal(
    v_store_id, (v_lock->>'voucher_id')::uuid, v_amount_cents,
    v_order_id, v_session_id, v_operator_id,
    NULLIF(v_lock->>'manager_id', '')::uuid, v_lock->>'manager_name',
    v_key);
  PERFORM public.pdv_stamp_sale_operator(
    v_order_id, v_store_id, v_session_id,
    v_operator_id, v_op->>'operator_name',
    NULLIF(_payload->>'manager_pin', ''), NULLIF(_payload->>'cash_manager_pin', ''));
  RETURN v_result || jsonb_build_object('voucher', v_redeem);
END;
$function$;

DROP FUNCTION IF EXISTS public.pdv_close_tab(uuid,uuid,jsonb,numeric,numeric,text,numeric,text);
CREATE OR REPLACE FUNCTION public.pdv_close_tab(_tab_id uuid, _session_id uuid, _payments jsonb, _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL::text, _cash_received numeric DEFAULT NULL::numeric, _cash_manager_pin text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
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
  SELECT store_id INTO v_store_id FROM public.pdv_tabs WHERE id = _tab_id;
  IF jsonb_array_length(v_voucher_payments) = 0 THEN
    v_order_id := public.pdv_close_tab_core_boutique(
      _tab_id, _session_id, _payments, _pdv_discount,
      _commission_rate, _manager_pin, _cash_received, _cash_manager_pin);
    PERFORM public.pdv_stamp_sale_operator(v_order_id, v_store_id, _session_id,
      _operator_id, _operator_name, _manager_pin, _cash_manager_pin);
    RETURN v_order_id;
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
  IF v_store_id IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_store_id);
  END IF;
  SELECT * INTO v_existing FROM public.voucher_movements
   WHERE idempotency_key = v_key AND type = 'redeem';
  IF FOUND AND v_existing.sale_id IS NOT NULL AND v_existing.store_id = v_store_id THEN
    PERFORM public.pdv_stamp_sale_operator(v_existing.sale_id, v_store_id, _session_id,
      _operator_id, _operator_name, _manager_pin, _cash_manager_pin);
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
  PERFORM public.pdv_stamp_sale_operator(v_order_id, v_store_id, _session_id,
    _operator_id, _operator_name, _manager_pin, _cash_manager_pin);
  RETURN v_order_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_close_tab(uuid,uuid,jsonb,numeric,numeric,text,numeric,text,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_tab(uuid,uuid,jsonb,numeric,numeric,text,numeric,text,uuid,text) TO authenticated;

DROP FUNCTION IF EXISTS public.pdv_close_tab_split(uuid,uuid,jsonb,numeric,text,numeric,text);
CREATE OR REPLACE FUNCTION public.pdv_close_tab_split(_tab_id uuid, _session_id uuid, _payments jsonb, _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL::text, _cash_received numeric DEFAULT NULL::numeric, _cash_manager_pin text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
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
    PERFORM public.pdv_stamp_sale_operator(_tab.order_id, _tab.store_id, _session_id,
      _operator_id, _operator_name, _manager_pin, _cash_manager_pin);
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
      PERFORM public.pdv_stamp_sale_operator(_existing.sale_id, _tab.store_id, _session_id,
        _operator_id, _operator_name, _manager_pin, _cash_manager_pin);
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
  PERFORM public.pdv_stamp_sale_operator(_order_id, _tab.store_id, _session_id,
    _operator_id, _operator_name, _manager_pin, _cash_manager_pin);
  RETURN _order_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_close_tab_split(uuid,uuid,jsonb,numeric,text,numeric,text,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_tab_split(uuid,uuid,jsonb,numeric,text,numeric,text,uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdv_tab_register_payment(_tab_id uuid, _session_id uuid, _method text, _amount numeric, _cash_received numeric DEFAULT NULL::numeric, _allocations jsonb DEFAULT '[]'::jsonb, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text, _idempotency_key text DEFAULT NULL::text, _cash_manager_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _tab record; _account jsonb; _method_norm text; _existing record;
  _payment_id uuid; _movement_id uuid; _label text; _alloc jsonb;
  _alloc_sum numeric := 0; _item record; _item_share numeric; _item_paid numeric;
  _cash_assert jsonb; _op jsonb;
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
  _op := public.pdv_resolve_cashier_operator(_tab.store_id, _session_id, _operator_id, _operator_name);
  _operator_id := NULLIF(_op->>'operator_id', '')::uuid;
  _operator_name := _op->>'operator_name';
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
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, detail,
    reference_id, session_id, metadata, created_by)
  VALUES (_tab.store_id, 'pagamento_parcial_comanda', _operator_id, _operator_name,
    NULLIF(_cash_assert->>'authorizer_id', '')::uuid, _cash_assert->>'authorizer_name',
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

CREATE OR REPLACE FUNCTION public.pdv_tab_set_discount(_tab_id uuid, _discount numeric, _manager_pin text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _tab record; _account jsonb; _subtotal numeric; _new_total numeric; _op jsonb; _verify jsonb;
BEGIN
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _tab_id AND status = 'open' FOR UPDATE;
  IF _tab IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_tab.store_id);
  _op := public.pdv_resolve_cashier_operator(_tab.store_id, NULL, _operator_id, _operator_name);
  _operator_id := NULLIF(_op->>'operator_id', '')::uuid;
  _operator_name := _op->>'operator_name';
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
    IF NULLIF(btrim(COALESCE(_manager_pin, '')), '') IS NOT NULL
       AND COALESCE(auth.role(), '') = 'authenticated' THEN
      _verify := public.pdv_verify_manager_pin(_tab.store_id, btrim(_manager_pin));
    END IF;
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
      _tab_id, jsonb_build_object('tab_id', _tab_id, 'account', _account), auth.uid());
  END IF;
  RETURN _account;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_log_audit_event(_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id uuid := (_payload->>'store_id')::uuid;
  v_event_type text := _payload->>'event_type';
  v_operator_id uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_authorized_by uuid := NULLIF(_payload->>'authorized_by_operator_id', '')::uuid;
  v_amount numeric := NULLIF(_payload->>'amount', '')::numeric;
  v_reference_id uuid := NULLIF(_payload->>'reference_id', '')::uuid;
  v_detail text := left(NULLIF(_payload->>'detail', ''), 500);
  v_id uuid; v_op jsonb; v_operator_name text := left(NULLIF(_payload->>'operator_name', ''), 120);
BEGIN
  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'store_id é obrigatório';
  END IF;
  PERFORM public.pdv_assert_store_owner(v_store_id);
  v_op := public.pdv_resolve_cashier_operator(
    v_store_id, NULLIF(_payload->>'session_id', '')::uuid, v_operator_id, v_operator_name);
  v_operator_id := NULLIF(v_op->>'operator_id', '')::uuid;
  v_operator_name := v_op->>'operator_name';

  IF v_event_type NOT IN (
    'sangria', 'suprimento', 'desconto_acima_limite', 'remover_item',
    'limpar_venda', 'cancelar_venda', 'abrir_caixa', 'fechar_caixa',
    'alterar_preco', 'ajustar_estoque', 'produto_criado',
    'produto_editado', 'produto_excluido', 'operador_criado',
    'operador_editado', 'operador_desativado', 'operador_ativado',
    'pin_recusado', 'backoffice_liberado',
    'barcode_link', 'barcode_change',
    'limite_desconto_alterado', 'teto_gaveta_alterado',
    'recebido_acima_limite', 'segmento_alterado'
  ) THEN
    RAISE EXCEPTION 'invalid_event_type: %', v_event_type;
  END IF;
  IF v_amount IS NOT NULL AND (v_amount < 0 OR v_amount > 1000000) THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  -- Autoria não pode ser inventada: operador/autorizador precisam
  -- existir nesta loja, e autorizador precisa ser gerente.
  IF v_operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
    WHERE id = v_operator_id AND store_id = v_store_id
  ) THEN
    RAISE EXCEPTION 'invalid_operator';
  END IF;
  IF v_authorized_by IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
    WHERE id = v_authorized_by AND store_id = v_store_id
      AND role = 'gerente'
  ) THEN
    RAISE EXCEPTION 'invalid_authorizer';
  END IF;

  -- Mesmo fato já gravado por outra fonte (trigger × front, RPC ×
  -- front): enriquece a linha existente em vez de duplicar.
  IF v_reference_id IS NOT NULL THEN
    SELECT id INTO v_id
      FROM public.pdv_audit_events
     WHERE store_id = v_store_id
       AND event_type = v_event_type
       AND reference_id = v_reference_id
       AND created_at > now() - interval '5 minutes'
     ORDER BY created_at DESC
     LIMIT 1;
    IF v_id IS NOT NULL THEN
      UPDATE public.pdv_audit_events SET
        operator_id = COALESCE(operator_id, v_operator_id),
        operator_name = COALESCE(
          operator_name, v_operator_name),
        authorized_by_operator_id =
          COALESCE(authorized_by_operator_id, v_authorized_by),
        authorized_by_name = COALESCE(
          authorized_by_name,
          left(NULLIF(_payload->>'authorized_by_name', ''), 120)),
        amount = COALESCE(amount, v_amount),
        reason = COALESCE(
          reason, left(NULLIF(_payload->>'reason', ''), 200)),
        detail = CASE
          WHEN length(COALESCE(detail, '')) < length(COALESCE(v_detail, ''))
            THEN v_detail
          ELSE detail
        END,
        metadata = metadata || COALESCE(_payload->'metadata', '{}'::jsonb)
      WHERE id = v_id;
      RETURN jsonb_build_object('ok', true, 'id', v_id, 'deduped', true);
    END IF;
  ELSIF v_event_type NOT IN (
    'pin_recusado', 'remover_item', 'limpar_venda', 'backoffice_liberado'
  ) THEN
    -- Retry/sync do mesmo gesto sem referência: devolve o já gravado.
    SELECT id INTO v_id
      FROM public.pdv_audit_events
     WHERE store_id = v_store_id
       AND event_type = v_event_type
       AND reference_id IS NULL
       AND detail IS NOT DISTINCT FROM v_detail
       AND amount IS NOT DISTINCT FROM v_amount
       AND operator_id IS NOT DISTINCT FROM v_operator_id
       AND created_at > now() - interval '10 seconds'
     ORDER BY created_at DESC
     LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'id', v_id, 'deduped', true);
    END IF;
  END IF;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, reason,
    detail, reference_id, session_id, metadata, created_by
  ) VALUES (
    v_store_id, v_event_type, v_operator_id,
    v_operator_name,
    v_authorized_by,
    left(NULLIF(_payload->>'authorized_by_name', ''), 120),
    v_amount,
    left(NULLIF(_payload->>'reason', ''), 200),
    v_detail,
    v_reference_id,
    NULLIF(_payload->>'session_id', '')::uuid,
    COALESCE(_payload->'metadata', '{}'::jsonb),
    auth.uid()
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$function$;
