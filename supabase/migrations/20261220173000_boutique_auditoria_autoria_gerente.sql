-- =====================================================================
-- Limpeza boutique 20/12/2026 — itens 1/3: autoria na Auditoria
-- (operador + gerente autorizador em devolução/troca, vale gerado,
-- ajuste de variante e vale cancelado).
--
-- Sintoma: Auditoria mostrava "Operador não informado" mesmo com
-- sessão de operador ativa. Causa por caminho:
--   * apparel_return_items (devolução/troca + vale_credito_gerado):
--     o front não enviava operador/gerente selecionado e a RPC
--     gravava só o autorizador derivado do PIN — operator_id/
--     operator_name nem entravam no INSERT.
--   * apparel_adjust_variant_stock (ajuste): operator_id já ia,
--     mas operator_name ficava NULL (a leitura resolvia pela lista
--     de operadores; snapshot é o registro certo).
--   * pdv_voucher_cancel (vale cancelado): idem, sem operator_name.
--   * Vale RESGATADO já gravava operador+nome+autorizador
--     (pdv_voucher_redeem_internal, 20261220140000) — sem mudança.
--
-- O que muda: SÓ autoria. Nenhum cálculo, estoque, saldo de vale,
-- idempotência ou regra de PIN muda:
--   * return_items passa a ler operator_id/manager_id do payload
--     (front novo; front antigo sem as chaves segue como antes,
--     autorizador derivado do PIN). Com manager_id, o PIN é
--     conferido contra o gerente SELECIONADO
--     (apparel_assert_selected_manager, da 20261220160000) — PIN
--     de outro gerente não autoriza em nome do selecionado.
--   * Operador só é gravado se pertencer à loja; nome sempre
--     buscado no servidor, nunca confiado do cliente. Operador
--     inválido/de outra loja vira NULL em vez de travar a ação.
--   * Os três INSERTs em pdv_audit_events ganham operator_name
--     (e operator_id onde faltava).
--
-- Corpos copiados VERBATIM das migrations aplicadas
-- 20261220130000 (return_items), 20261220140000 (voucher_cancel) e
-- 20261220160000 (adjust_variant_stock), com os trechos de autoria
-- marcados. ANTES de aplicar: conferir o corpo vivo
-- (pg_get_functiondef) contra estes arquivos — se o vivo divergir,
-- reaplicar só os trechos de autoria sobre o vivo. Ensaio com
-- rollback + provas (devolução com operador/gerente, PIN de outro
-- gerente recusado, ajuste e cancelamento com nome) antes da
-- palavra de aplicar. NÃO aplicada pelo merge.
--
-- Rollback: recriar as três funções a partir das migrations
-- 20261220130000/140000/160000 (sem os trechos de autoria).
-- =====================================================================

-- ── 1) Devolução/troca + vale gerado: operador e gerente ──────────
CREATE OR REPLACE FUNCTION public.apparel_return_items(_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_order_id uuid := NULLIF(_payload->>'order_id', '')::uuid;
  v_mode text := _payload->>'mode';
  v_key text := NULLIF(btrim(COALESCE(_payload->>'idempotency_key', '')), '');
  v_items jsonb := COALESCE(_payload->'items', '[]'::jsonb);
  v_replacement_id uuid := NULLIF(_payload->>'replacement_variant_id', '')::uuid;
  v_replacement_qty numeric := NULLIF(_payload->>'replacement_quantity', '')::numeric;
  v_order record;
  v_manager jsonb;
  v_existing jsonb;
  v_item jsonb;
  v_line record;
  v_qty numeric;
  v_already numeric;
  v_variant_id uuid;
  v_paid_unit numeric;
  v_return_total numeric := 0;
  v_returned_qty numeric := 0;
  v_replacement record;
  v_replacement_total numeric := 0;
  v_difference numeric := 0;
  v_credit_amount numeric := 0;
  v_credit_id uuid;
  v_credit_code text;
  v_credit_expires timestamptz;
  v_result jsonb;
  v_detail text := '';
  -- Autoria (limpeza 20/12 item 3): operador da sessão + gerente
  -- selecionado, vindos do payload. Nome é buscado no servidor,
  -- nunca confiado do cliente.
  v_operator_id uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_manager_id uuid := NULLIF(_payload->>'manager_id', '')::uuid;
  v_operator_name text;
BEGIN
  IF v_order_id IS NULL OR v_key IS NULL THEN
    RAISE EXCEPTION 'invalid_return: pedido e chave de idempotência são obrigatórios';
  END IF;
  IF v_mode NOT IN ('credit', 'refund', 'exchange') THEN
    RAISE EXCEPTION 'invalid_return_mode: %', v_mode;
  END IF;
  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'invalid_return: selecione ao menos 1 item';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = v_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found'; END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_order.store_id);
  END IF;
  IF v_order.status::text = 'cancelado' THEN
    RAISE EXCEPTION 'order_cancelled: venda cancelada não troca nem devolve (estoque já reposto)';
  END IF;

  -- Replay do mesmo gesto: mesmo resultado, nada mexe de novo.
  SELECT result INTO v_existing FROM public.apparel_return_batches
   WHERE idempotency_key = v_key AND store_id = v_order.store_id;
  IF v_existing IS NOT NULL THEN
    RETURN v_existing || jsonb_build_object('idempotent', true);
  END IF;

  -- Operador autor: só vale se for desta loja; sessão velha de
  -- outra loja vira NULL em vez de travar a devolução.
  IF v_operator_id IS NOT NULL THEN
    SELECT name INTO v_operator_name FROM public.pdv_operators
     WHERE id = v_operator_id AND store_id = v_order.store_id;
    IF NOT FOUND THEN
      v_operator_id := NULL;
      v_operator_name := NULL;
    END IF;
  END IF;

  -- Gerente selecionado: o PIN precisa ser DELE (mesma trava do
  -- ajuste). Front antigo sem manager_id: deriva do PIN, como antes.
  v_manager := CASE
    WHEN COALESCE(auth.role(), '') = 'service_role'
      THEN jsonb_build_object('operator_id', NULL, 'name', NULL)
    WHEN v_manager_id IS NOT NULL
      THEN public.apparel_assert_selected_manager(
        v_order.store_id, v_manager_id,
        NULLIF(_payload->>'manager_pin', ''))
    ELSE public.apparel_assert_manager(
      v_order.store_id, NULLIF(_payload->>'manager_pin', ''))
  END;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    v_qty := NULLIF(v_item->>'quantity', '')::numeric;
    SELECT oi.id, oi.product_id, oi.quantity, oi.unit_price,
           COALESCE(oi.variant_id,
             NULLIF(oi.metadata->>'apparel_variant_id', '')::uuid) AS variant_id
      INTO v_line
      FROM public.order_items oi
     WHERE oi.id = NULLIF(v_item->>'order_item_id', '')::uuid
       AND oi.order_id = v_order_id;
    IF NOT FOUND OR v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_return_item: item não pertence a esta venda';
    END IF;
    SELECT COALESCE(SUM(quantity), 0) INTO v_already
      FROM public.apparel_returns WHERE order_item_id = v_line.id;
    IF v_qty > v_line.quantity - v_already THEN
      RAISE EXCEPTION 'return_exceeds_sold: já devolveu % de % nesta linha',
        v_already, v_line.quantity;
    END IF;
    v_variant_id := v_line.variant_id;
    -- Valor PAGO: desconto da venda rateado pelo subtotal.
    -- Peça de R$ 100 com desconto de R$ 15 devolve R$ 85.
    v_paid_unit := ROUND(
      v_line.unit_price *
      CASE WHEN COALESCE(v_order.subtotal, 0) > 0
        THEN 1 - LEAST(GREATEST(COALESCE(v_order.pdv_discount, 0), 0),
                       v_order.subtotal) / v_order.subtotal
        ELSE 1 END, 2);
    v_return_total := v_return_total + ROUND(v_paid_unit * v_qty, 2);
    v_returned_qty := v_returned_qty + v_qty;
    v_detail := v_detail || CASE WHEN v_detail = '' THEN '' ELSE '; ' END
      || format('%s × %s (pago %s)',
           v_qty,
           CASE WHEN v_variant_id IS NOT NULL
             THEN public.apparel_variant_label(v_variant_id)
             ELSE 'item sem variante' END,
           v_paid_unit);

    IF v_variant_id IS NOT NULL THEN
      PERFORM public.apparel_adjust_stock(
        v_variant_id, v_qty, 'return', v_order_id,
        'return:' || v_key || ':' || v_line.id::text);
    END IF;
    INSERT INTO public.apparel_returns (
      store_id, order_id, order_item_id, variant_id, quantity,
      paid_unit_price, amount, mode, replacement_variant_id,
      idempotency_key, authorized_by_operator_id, authorized_by_name)
    VALUES (
      v_order.store_id, v_order_id, v_line.id, v_variant_id, v_qty,
      v_paid_unit, ROUND(v_paid_unit * v_qty, 2), v_mode,
      CASE WHEN v_mode = 'exchange' THEN v_replacement_id ELSE NULL END,
      v_key,
      NULLIF(v_manager->>'operator_id', '')::uuid,
      v_manager->>'name');
  END LOOP;

  IF v_mode = 'exchange' THEN
    IF v_replacement_id IS NULL THEN
      RAISE EXCEPTION 'invalid_exchange: escolha a variante da troca';
    END IF;
    v_replacement_qty := COALESCE(v_replacement_qty, v_returned_qty);
    SELECT v.id, v.stock_qty, v.price_override, p.price, p.store_id
      INTO v_replacement
      FROM public.product_variants v
      JOIN public.products p ON p.id = v.product_id
     WHERE v.id = v_replacement_id AND v.active
     FOR UPDATE OF v;
    IF NOT FOUND OR v_replacement.store_id <> v_order.store_id THEN
      RAISE EXCEPTION 'invalid_exchange: variante da troca não é desta loja';
    END IF;
    IF v_replacement.stock_qty < v_replacement_qty THEN
      RAISE EXCEPTION 'insufficient_stock: variante da troca sem estoque suficiente';
    END IF;
    v_replacement_total := ROUND(
      COALESCE(v_replacement.price_override, v_replacement.price)
      * v_replacement_qty, 2);
    v_difference := ROUND(v_replacement_total - v_return_total, 2);
    PERFORM public.apparel_adjust_stock(
      v_replacement_id, -v_replacement_qty, 'sale', v_order_id,
      'exchange:' || v_key);
    v_credit_amount := GREATEST(-v_difference, 0);
  ELSIF v_mode = 'credit' THEN
    v_credit_amount := v_return_total;
  END IF;

  IF v_credit_amount > 0 THEN
    LOOP
      v_credit_code := 'VALE-' || upper(substr(
        md5(random()::text || clock_timestamp()::text), 1, 8));
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM public.customer_credits WHERE code = v_credit_code);
    END LOOP;
    v_credit_expires := now() + interval '90 days';
    INSERT INTO public.customer_credits (
      store_id, customer_id, customer_phone, customer_name,
      amount, balance, source_order_id, note, code, expires_at)
    VALUES (
      v_order.store_id, v_order.client_id,
      NULLIF(v_order.metadata->>'customer_phone', ''),
      NULLIF(v_order.metadata->>'customer_name', ''),
      v_credit_amount, v_credit_amount,
      v_order_id, 'Vale-troca devolução', v_credit_code, v_credit_expires)
    RETURNING id INTO v_credit_id;
    UPDATE public.apparel_returns SET credit_id = v_credit_id
     WHERE idempotency_key = v_key;
  END IF;

  v_result := jsonb_build_object(
    'ok', true,
    'mode', v_mode,
    'return_total', v_return_total,
    'replacement_total', CASE WHEN v_mode = 'exchange'
      THEN v_replacement_total ELSE NULL END,
    'difference_due', CASE WHEN v_mode = 'exchange'
      THEN GREATEST(v_difference, 0) ELSE 0 END,
    'refund_amount', CASE WHEN v_mode = 'refund'
      THEN v_return_total ELSE 0 END,
    'credit_id', v_credit_id,
    'credit_code', v_credit_code,
    'credit_balance', CASE WHEN v_credit_id IS NOT NULL
      THEN v_credit_amount ELSE NULL END,
    'credit_expires_at', v_credit_expires);

  INSERT INTO public.apparel_return_batches
    (idempotency_key, store_id, order_id, result)
  VALUES (v_key, v_order.store_id, v_order_id, v_result);

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name,
    amount, detail, reference_id, metadata, created_by
  ) VALUES (
    v_order.store_id,
    CASE WHEN v_mode = 'exchange' THEN 'troca_boutique'
         ELSE 'devolucao_boutique' END,
    v_operator_id, v_operator_name,
    NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
    v_return_total,
    left(format('%s: %s · crédito %s%s%s',
      CASE WHEN v_mode = 'exchange' THEN 'Troca' ELSE 'Devolução' END,
      v_detail, v_return_total,
      CASE WHEN v_mode = 'exchange'
        THEN format(' · levou %s × %s (%s) · diferença %s',
               v_replacement_qty,
               public.apparel_variant_label(v_replacement_id),
               v_replacement_total, v_difference)
        ELSE '' END,
      CASE WHEN v_credit_code IS NOT NULL
        THEN format(' · vale %s de %s até %s',
               v_credit_code, v_credit_amount,
               to_char(v_credit_expires, 'DD/MM/YYYY'))
        ELSE '' END), 500),
    v_order_id,
    jsonb_build_object(
      'mode', v_mode, 'return_total', v_return_total,
      'replacement_variant_id', v_replacement_id,
      'replacement_total', v_replacement_total,
      'difference', v_difference,
      'credit_code', v_credit_code, 'credit_amount', v_credit_amount,
      'operator_id', v_operator_id,
      'manager_id', NULLIF(v_manager->>'operator_id', '')),
    auth.uid()
  );
  IF v_credit_id IS NOT NULL THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name,
      amount, detail, reference_id, metadata, created_by
    ) VALUES (
      v_order.store_id, 'vale_credito_gerado',
      v_operator_id, v_operator_name,
      NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
      v_credit_amount,
      format('Vale %s de %s gerado (validade %s)',
        v_credit_code, v_credit_amount,
        to_char(v_credit_expires, 'DD/MM/YYYY')),
      v_order_id,
      jsonb_build_object('credit_id', v_credit_id, 'code', v_credit_code,
          'operator_id', v_operator_id,
          'manager_id', NULLIF(v_manager->>'operator_id', '')),
      auth.uid()
    );
  END IF;
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.apparel_return_items(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_return_items(jsonb)
  TO authenticated, service_role;

-- ── 2) Ajuste de variante: operator_name na Auditoria ─────────────
CREATE OR REPLACE FUNCTION public.apparel_adjust_variant_stock(
  _variant_id uuid, _delta numeric, _reason text,
  _manager_pin text DEFAULT NULL, _min_stock_qty numeric DEFAULT NULL,
  _manager_id uuid DEFAULT NULL, _operator_id uuid DEFAULT NULL,
  _idempotency_key text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_store uuid;
  v_before numeric;
  v_after numeric;
  v_manager jsonb;
  v_reason text := left(NULLIF(btrim(COALESCE(_reason, '')), ''), 200);
  v_existing record;
  v_operator_name text;
BEGIN
  SELECT p.store_id, v.stock_qty INTO v_store, v_before
    FROM public.product_variants v
    JOIN public.products p ON p.id = v.product_id
   WHERE v.id = _variant_id
   FOR UPDATE OF v;
  IF v_store IS NULL THEN RAISE EXCEPTION 'variant_not_found'; END IF;
  PERFORM public.pdv_assert_store_owner(v_store);

  -- Replay idempotente: mesma chave = mesmo gesto já gravado.
  -- Devolve antes/depois originais sem mexer no saldo de novo.
  IF _idempotency_key IS NOT NULL AND btrim(_idempotency_key) <> '' THEN
    SELECT before_qty, after_qty, delta INTO v_existing
      FROM public.stock_movements
     WHERE idempotency_key = _idempotency_key
       AND variant_id = _variant_id
       AND store_id = v_store;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true, 'variant_id', _variant_id,
        'before_qty', v_existing.before_qty,
        'stock_qty', v_existing.after_qty,
        'delta', v_existing.delta,
        'idempotent_replay', true);
    END IF;
  END IF;

  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'stock_adjust_reason_required: informe o motivo do ajuste';
  END IF;
  IF _delta IS NULL OR _delta = 0 OR _delta <> trunc(_delta) THEN
    RAISE EXCEPTION 'invalid_delta: informe quanto entra ou sai, em peças inteiras';
  END IF;
  IF _min_stock_qty IS NOT NULL AND _min_stock_qty < 0 THEN
    RAISE EXCEPTION 'invalid_min_stock';
  END IF;
  -- Operador autor, quando informado, precisa ser da loja.
  IF _operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
     WHERE id = _operator_id AND store_id = v_store
  ) THEN
    RAISE EXCEPTION 'operator_not_in_store';
  END IF;

  -- Nome do operador autor buscado no servidor (snapshot na
  -- Auditoria: não depende da lista de operadores na leitura).
  IF _operator_id IS NOT NULL THEN
    SELECT name INTO v_operator_name FROM public.pdv_operators
     WHERE id = _operator_id AND store_id = v_store;
  END IF;

  v_manager := public.apparel_assert_selected_manager(
    v_store, _manager_id, _manager_pin);

  v_after := v_before + _delta;
  IF v_after < 0 THEN
    RAISE EXCEPTION 'insufficient_stock: saldo ficaria negativo (% → %)',
      v_before, v_after;
  END IF;

  UPDATE public.product_variants
     SET stock_qty = v_after,
         min_stock_qty = COALESCE(_min_stock_qty, min_stock_qty),
         updated_at = now()
   WHERE id = _variant_id;

  INSERT INTO public.stock_movements
    (store_id, variant_id, delta, reason, operator_id, pdv_operator_id,
     manager_operator_id, manager_name, note, reason_text,
     before_qty, after_qty, idempotency_key)
  VALUES
    (v_store, _variant_id, _delta, 'adjust', auth.uid(), _operator_id,
     NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
     'adjust:' || left(v_reason, 190), v_reason,
     v_before, v_after,
     NULLIF(btrim(COALESCE(_idempotency_key, '')), ''));

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id,
    authorized_by_name, amount, reason, detail, metadata, created_by
  ) VALUES (
    v_store, 'ajustar_estoque', _operator_id, v_operator_name,
    NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
    ABS(_delta), v_reason,
    format('%s: ajuste %s%s un (%s → %s)',
      public.apparel_variant_label(_variant_id),
      CASE WHEN _delta > 0 THEN '+' ELSE '' END, _delta,
      v_before, v_after),
    jsonb_build_object(
      'variant_id', _variant_id, 'delta', _delta,
      'before_qty', v_before, 'after_qty', v_after,
      'min_stock_qty', _min_stock_qty,
      'operator_id', _operator_id,
      'manager_id', NULLIF(v_manager->>'operator_id', ''),
      'idempotency_key', NULLIF(btrim(COALESCE(_idempotency_key, '')), '')),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true, 'variant_id', _variant_id,
    'before_qty', v_before, 'stock_qty', v_after, 'delta', _delta,
    'manager_id', NULLIF(v_manager->>'operator_id', ''),
    'operator_id', _operator_id,
    'idempotent_replay', false);
END;
$function$;

REVOKE ALL ON FUNCTION public.apparel_adjust_variant_stock(uuid, numeric, text, text, numeric, uuid, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_adjust_variant_stock(uuid, numeric, text, text, numeric, uuid, uuid, text)
  TO authenticated, service_role;

-- ── 3) Vale cancelado: operator_name na Auditoria ─────────────────
CREATE OR REPLACE FUNCTION public.pdv_voucher_cancel(
  _store_id uuid, _code text, _manager_pin text DEFAULT NULL,
  _reason text DEFAULT NULL, _operator_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_code text := public.pdv_voucher_normalize_code(_code);
  v record;
  v_manager jsonb;
  v_operator_id uuid := _operator_id;
  v_operator_name text;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(_store_id);
  END IF;
  SELECT * INTO v FROM public.customer_credits
   WHERE store_id = _store_id AND upper(code) = v_code FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'voucher_not_found: vale não encontrado nesta loja';
  END IF;
  IF v.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', true, 'idempotent', true,
                              'code', v.code, 'status', v.status);
  END IF;
  -- Operador autor: só vale se for desta loja (nome do servidor).
  IF v_operator_id IS NOT NULL THEN
    SELECT name INTO v_operator_name FROM public.pdv_operators
     WHERE id = v_operator_id AND store_id = _store_id;
    IF NOT FOUND THEN
      v_operator_id := NULL;
      v_operator_name := NULL;
    END IF;
  END IF;
  v_manager := CASE
    WHEN COALESCE(auth.role(), '') = 'service_role'
      THEN jsonb_build_object('operator_id', NULL, 'name', NULL)
    ELSE public.apparel_assert_manager(_store_id, _manager_pin) END;
  UPDATE public.customer_credits
     SET cancelled_at = now(), status = 'cancelled'
   WHERE id = v.id;
  INSERT INTO public.voucher_movements (
    voucher_id, store_id, type, amount_cents,
    balance_before_cents, balance_after_cents,
    operator_id, manager_id, reason, idempotency_key)
  VALUES (v.id, _store_id, 'cancel', v.balance_cents,
          v.balance_cents, v.balance_cents,
          v_operator_id,
          NULLIF(v_manager->>'operator_id', '')::uuid,
          left(NULLIF(btrim(COALESCE(_reason, '')), ''), 200),
          'cancel:' || v.id::text)
  ON CONFLICT (idempotency_key) DO NOTHING;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id,
    authorized_by_name, amount, reason, detail, reference_id,
    metadata, created_by)
  VALUES (_store_id, 'vale_credito_cancelado', v_operator_id,
          v_operator_name,
          NULLIF(v_manager->>'operator_id', '')::uuid,
          v_manager->>'name', v.balance_cents / 100.0,
          left(NULLIF(btrim(COALESCE(_reason, '')), ''), 200),
          format('Vale %s cancelado (saldo %s)', v.code,
                 v.balance_cents / 100.0),
          v.id,
          jsonb_build_object('code', v.code,
                             'balance_cents', v.balance_cents),
          auth.uid());
  RETURN jsonb_build_object('ok', true, 'code', v.code,
                            'status', 'cancelled',
                            'balance_cents', v.balance_cents);
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_voucher_cancel(uuid, text, text, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_voucher_cancel(uuid, text, text, text, uuid)
  TO authenticated, service_role;
