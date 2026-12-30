-- Pacote P0 do PDV, PR 2: motivo auditável de desconto e cancelamento.
-- Decisões aprovadas pelo Renner (30/12/2026): motivo obrigatório sempre
-- que desconto > 0 (mesmo dentro do limite e sem PIN); desconto por item
-- fora do P0; lista de cancelar venda continua própria; remover/limpar
-- segue pedindo PIN sempre, só ganha motivo.
-- O evento de desconto passa a ser gravado pelo SERVIDOR na mesma
-- transação da venda (desconto_venda dentro do limite,
-- desconto_acima_limite acima dele), com executou x autorizou separados.
-- A overload antiga de pdv_cancel_sale (3 args, identidade conflada, sem
-- evento) e a RPC morta pdv_remove_tab_item são aposentadas.
-- Nenhuma Edge Function nova. Delivery, cobrança, trial e preços intactos.

-- 1) Colunas de motivo (Histórico/relatório sem depender do evento) ------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pdv_discount_reason_category text,
  ADD COLUMN IF NOT EXISTS pdv_discount_reason_text text;
ALTER TABLE public.pdv_tabs
  ADD COLUMN IF NOT EXISTS checkout_discount_reason_category text,
  ADD COLUMN IF NOT EXISTS checkout_discount_reason_text text;

-- 2) Tipo novo de evento atravessa o CHECK da Auditoria ------------------
ALTER TABLE public.pdv_audit_events
  DROP CONSTRAINT IF EXISTS pdv_audit_events_event_type_check;
ALTER TABLE public.pdv_audit_events
  ADD CONSTRAINT pdv_audit_events_event_type_check CHECK (event_type = ANY (ARRAY[
    'sangria','suprimento','desconto_venda','desconto_acima_limite',
    'remover_item','limpar_venda','cancelar_venda','abrir_caixa',
    'fechar_caixa','alterar_preco','ajustar_estoque','produto_criado',
    'produto_editado','produto_excluido','operador_criado',
    'operador_editado','operador_desativado','operador_ativado',
    'pin_recusado','backoffice_liberado','barcode_link','barcode_change',
    'limite_desconto_alterado','teto_gaveta_alterado',
    'recebido_acima_limite','segmento_alterado','troca_boutique',
    'devolucao_boutique','vale_credito_gerado','vale_credito_resgatado',
    'vale_credito_estornado','vale_credito_cancelado',
    'vale_credito_expirado','reembolso_boutique','reembolso_cancelado',
    'reembolso_itens','item_comanda_cancelado',
    'item_comanda_remocao_recusada','taxa_servico_alterada',
    'pagamento_parcial_comanda','estorno_pagamento_parcial',
    'desconto_comanda','gerente_pin_config_alterada',
    'venda_comanda_fechada']));

-- 3) Helpers internos ------------------------------------------------------
-- Rótulo em português da categoria (a tela exibe reason sem slug cru).
CREATE OR REPLACE FUNCTION public.pdv_discount_reason_label(_category text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE _category
    WHEN 'negociacao' THEN 'Negociação'
    WHEN 'promocao' THEN 'Promoção'
    WHEN 'erro_preco' THEN 'Erro de preço'
    WHEN 'cliente_fiel' THEN 'Cliente fiel'
    WHEN 'outro' THEN 'Outro'
    ELSE NULL END;
$$;

-- Valida/normaliza o motivo: lista fechada + texto livre obrigatório
-- quando 'outro'. Devolve {category, text, label, reason} onde reason é
-- o texto gravado em pdv_audit_events.reason.
CREATE OR REPLACE FUNCTION public.pdv_validate_discount_reason(
  _category text, _text text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public' AS $$
DECLARE
  v_category text := NULLIF(btrim(COALESCE(_category, '')), '');
  v_text text := left(NULLIF(btrim(COALESCE(_text, '')), ''), 200);
  v_label text;
BEGIN
  IF v_category IS NULL THEN
    RAISE EXCEPTION 'discount_reason_required: informe o motivo do desconto';
  END IF;
  v_label := public.pdv_discount_reason_label(v_category);
  IF v_label IS NULL THEN
    RAISE EXCEPTION 'discount_reason_invalid: motivo de desconto inválido';
  END IF;
  IF v_category = 'outro' AND COALESCE(length(v_text), 0) < 3 THEN
    RAISE EXCEPTION 'discount_reason_required: descreva o motivo do desconto';
  END IF;
  RETURN jsonb_build_object(
    'category', v_category, 'text', v_text, 'label', v_label,
    'reason', CASE WHEN v_text IS NOT NULL
                   THEN v_label || ': ' || v_text ELSE v_label END);
END;
$$;

-- Limite de desconto sem PIN da loja (mesma leitura do assert antigo).
CREATE OR REPLACE FUNCTION public.pdv_discount_limit_pct(_store_id uuid)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public' AS $$
DECLARE v_limit_pct numeric;
BEGIN
  BEGIN
    SELECT (settings->>'pdv_discount_manager_limit_pct')::numeric
      INTO v_limit_pct FROM public.stores WHERE id = _store_id;
  EXCEPTION WHEN OTHERS THEN
    v_limit_pct := NULL;
  END;
  IF v_limit_pct IS NULL OR v_limit_pct < 0 OR v_limit_pct > 100 THEN
    v_limit_pct := 10;
  END IF;
  RETURN v_limit_pct;
END;
$$;

-- Assert de desconto devolvendo quem autorizou (o antigo retorna void e
-- nenhum caminho gravava o autorizador no servidor). Mesmas regras e
-- mensagens do assert antigo; PIN apresentado acima do limite é sempre
-- reverificado (mesmo com o interruptor desligado) para nomear o
-- autorizador; dentro do limite o PIN nem é olhado.
CREATE OR REPLACE FUNCTION public.pdv_assert_discount_manager_pin_v2(
  _store_id uuid, _subtotal numeric, _discount numeric, _manager_pin text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_manager jsonb;
  v_limit_pct numeric := public.pdv_discount_limit_pct(_store_id);
  v_above boolean;
  v_limit_label text;
BEGIN
  -- Tolerância de 1 centavo para arredondamento do percentual na tela.
  v_above := COALESCE(_discount, 0)
    > COALESCE(_subtotal, 0) * (v_limit_pct / 100) + 0.01;
  IF NOT v_above THEN
    RETURN jsonb_build_object('above_limit', false,
      'limit_pct', v_limit_pct,
      'authorized_by_operator_id', NULL, 'authorized_by_name', NULL);
  END IF;
  IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
    -- Aba do gerente: interruptor desligado libera sem PIN.
    IF NOT public.pdv_manager_pin_required(_store_id, 'desconto_acima_limite') THEN
      RETURN jsonb_build_object('above_limit', true,
        'limit_pct', v_limit_pct,
        'authorized_by_operator_id', NULL, 'authorized_by_name', NULL);
    END IF;
    v_limit_label := CASE
      WHEN v_limit_pct = trunc(v_limit_pct)
        THEN trunc(v_limit_pct)::bigint::text
      ELSE replace(v_limit_pct::text, '.', ',') END;
    RAISE EXCEPTION 'manager_pin_required: desconto acima de %%% exige PIN de gerente',
      v_limit_label;
  END IF;
  SELECT to_jsonb(public.pdv_verify_manager_pin(_store_id, _manager_pin))
    INTO v_manager;
  IF NOT COALESCE((v_manager->>'ok')::boolean, false) THEN
    IF v_manager->>'error' = 'pin_locked' THEN
      RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos',
        COALESCE(v_manager->>'retry_after_seconds', '900');
    END IF;
    RAISE EXCEPTION 'manager_pin_invalid';
  END IF;
  RETURN jsonb_build_object('above_limit', true,
    'limit_pct', v_limit_pct,
    'authorized_by_operator_id', NULLIF(v_manager->>'operator_id', '')::uuid,
    'authorized_by_name', v_manager->>'operator_name');
END;
$$;

-- Grava motivo nas colunas da venda + evento de Auditoria, idempotente
-- por venda (replay offline/retry não duplica). Lê desconto/subtotal da
-- linha gravada (autoridade), não do payload. Venda sem desconto: nada.
CREATE OR REPLACE FUNCTION public.pdv_record_discount_audit(
  _order_id uuid, _store_id uuid, _session_id uuid,
  _operator_id uuid, _operator_name text, _authorizer jsonb,
  _reason_category text, _reason_text text, _source text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_order record;
  v_reason jsonb;
  v_limit_pct numeric;
  v_above boolean;
  v_event_type text;
BEGIN
  SELECT id, store_id, subtotal, pdv_discount, pdv_session_id
    INTO v_order FROM public.orders WHERE id = _order_id;
  IF v_order.id IS NULL OR COALESCE(v_order.pdv_discount, 0) <= 0 THEN
    RETURN;
  END IF;
  IF _store_id IS NOT NULL AND v_order.store_id IS DISTINCT FROM _store_id THEN
    RAISE EXCEPTION 'forbidden: venda de outra loja';
  END IF;
  v_reason := public.pdv_validate_discount_reason(_reason_category, _reason_text);
  UPDATE public.orders SET
    pdv_discount_reason_category = v_reason->>'category',
    pdv_discount_reason_text = v_reason->>'text'
   WHERE id = _order_id;
  v_limit_pct := public.pdv_discount_limit_pct(v_order.store_id);
  v_above := v_order.pdv_discount
    > COALESCE(v_order.subtotal, 0) * (v_limit_pct / 100) + 0.01;
  v_event_type := CASE WHEN v_above
    THEN 'desconto_acima_limite' ELSE 'desconto_venda' END;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, reason,
    detail, reference_id, session_id, metadata, created_by)
  SELECT v_order.store_id, v_event_type, _operator_id, _operator_name,
    NULLIF(_authorizer->>'authorized_by_operator_id', '')::uuid,
    _authorizer->>'authorized_by_name',
    ROUND(v_order.pdv_discount, 2), v_reason->>'reason',
    format('Desconto de R$ %s em venda de R$ %s (limite sem PIN: %s%%)',
      replace(to_char(v_order.pdv_discount, 'FM999999990.00'), '.', ','),
      replace(to_char(COALESCE(v_order.subtotal, 0), 'FM999999990.00'), '.', ','),
      CASE WHEN v_limit_pct = trunc(v_limit_pct)
        THEN trunc(v_limit_pct)::bigint::text
        ELSE replace(v_limit_pct::text, '.', ',') END),
    _order_id, COALESCE(_session_id, v_order.pdv_session_id),
    jsonb_build_object(
      'reason_category', v_reason->>'category',
      'reason_text', v_reason->>'text',
      'discount_pct', CASE WHEN COALESCE(v_order.subtotal, 0) > 0
        THEN ROUND(v_order.pdv_discount / v_order.subtotal * 100, 4) END,
      'limit_pct', v_limit_pct, 'above_limit', v_above,
      'source', _source),
    auth.uid()
  WHERE NOT EXISTS (
    SELECT 1 FROM public.pdv_audit_events e
     WHERE e.reference_id = _order_id
       AND e.event_type IN ('desconto_venda', 'desconto_acima_limite'));
END;
$$;

REVOKE ALL ON FUNCTION public.pdv_discount_reason_label(text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pdv_validate_discount_reason(text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pdv_discount_limit_pct(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pdv_assert_discount_manager_pin_v2(uuid, numeric, numeric, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pdv_record_discount_audit(uuid, uuid, uuid, uuid, text, jsonb, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_discount_reason_label(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pdv_validate_discount_reason(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pdv_discount_limit_pct(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.pdv_assert_discount_manager_pin_v2(uuid, numeric, numeric, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pdv_record_discount_audit(uuid, uuid, uuid, uuid, text, jsonb, text, text, text) TO service_role;


-- 4) Balcão: pdv_finalize_sale valida motivo e grava o evento --------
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
  v_discount numeric := COALESCE((_payload->>'pdv_discount')::numeric, 0);
  v_discount_authorizer jsonb;
BEGIN
  IF v_store_id IS NOT NULL THEN
    v_op := public.pdv_resolve_cashier_operator(
      v_store_id, v_session_id, v_operator_id, _payload->>'operator_name');
    v_operator_id := NULLIF(v_op->>'operator_id', '')::uuid;
    _payload := _payload || jsonb_build_object(
      'operator_id', v_operator_id, 'operator_name', v_op->>'operator_name');
  END IF;
  -- P0 PR2: desconto > 0 exige motivo (lista fechada) e o autorizador
  -- é resolvido aqui; o core reverifica o PIN na transação e o evento
  -- é gravado pelo servidor depois da venda, idempotente por venda.
  IF v_discount > 0 THEN
    PERFORM public.pdv_validate_discount_reason(
      _payload->>'discount_reason_category',
      _payload->>'discount_reason_text');
    v_discount_authorizer := public.pdv_assert_discount_manager_pin_v2(
      v_store_id, COALESCE((_payload->>'subtotal')::numeric, 0),
      v_discount, NULLIF(_payload->>'manager_pin', ''));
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
    PERFORM public.pdv_record_discount_audit(
      NULLIF(v_result->>'order_id', '')::uuid, v_store_id, v_session_id,
      v_operator_id, v_op->>'operator_name', v_discount_authorizer,
      _payload->>'discount_reason_category',
      _payload->>'discount_reason_text', 'balcao');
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
    PERFORM public.pdv_record_discount_audit(
      v_existing.sale_id, v_store_id, v_session_id,
      v_operator_id, v_op->>'operator_name', v_discount_authorizer,
      _payload->>'discount_reason_category',
      _payload->>'discount_reason_text', 'balcao');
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
  PERFORM public.pdv_record_discount_audit(
    v_order_id, v_store_id, v_session_id,
    v_operator_id, v_op->>'operator_name', v_discount_authorizer,
    _payload->>'discount_reason_category',
    _payload->>'discount_reason_text', 'balcao');
  RETURN v_result || jsonb_build_object('voucher', v_redeem);
END;
$function$;

-- 5) Comanda: desconto com motivo gravado na comanda e no evento ------
DROP FUNCTION IF EXISTS public.pdv_tab_set_discount(uuid, numeric, text, uuid, text);
CREATE OR REPLACE FUNCTION public.pdv_tab_set_discount(_tab_id uuid, _discount numeric, _manager_pin text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text, _reason_category text DEFAULT NULL::text, _reason_text text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _tab record; _account jsonb; _subtotal numeric; _op jsonb; _verify jsonb;
  _pct numeric; _changed boolean; _new_authorization boolean := false;
  _reason jsonb; _reason_changed boolean := false;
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
  -- P0 PR2: desconto > 0 exige motivo; reaplicar o mesmo desconto com
  -- motivo novo atualiza o motivo e audita (não é o caminho silencioso).
  IF ROUND(_discount, 2) > 0 THEN
    _reason := public.pdv_validate_discount_reason(_reason_category, _reason_text);
    _reason_changed :=
      COALESCE(_tab.checkout_discount_reason_category, '') <> (_reason->>'category')
      OR COALESCE(_tab.checkout_discount_reason_text, '')
         <> COALESCE(_reason->>'text', '');
  END IF;
  -- Mesmo desconto já autorizado: não pede PIN nem audita de novo.
  IF NOT _changed AND NOT _reason_changed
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
      checkout_discount_reason_category =
        CASE WHEN ROUND(_discount, 2) > 0 THEN _reason->>'category' ELSE NULL END,
      checkout_discount_reason_text =
        CASE WHEN ROUND(_discount, 2) > 0 THEN _reason->>'text' ELSE NULL END,
      updated_at = now()
   WHERE id = _tab_id;
  _account := public.pdv_tab_account(_tab_id);
  IF (_account->>'paid')::numeric > (_account->>'total')::numeric + 0.004 THEN
    RAISE EXCEPTION 'discount_below_paid: já foi pago R$ % nesta comanda; o desconto novo deixaria o total abaixo do pago. Estorne um pagamento parcial com o gerente antes.',
      replace(to_char((_account->>'paid')::numeric, 'FM999999990.00'), '.', ',');
  END IF;
  IF _changed OR _new_authorization OR _reason_changed THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name, amount, reason, detail,
      reference_id, metadata, created_by)
    VALUES (_tab.store_id, 'desconto_comanda', _operator_id, _operator_name,
      NULLIF(_verify->>'operator_id', '')::uuid, _verify->>'operator_name',
      ROUND(_discount, 2), _reason->>'reason',
      format('Desconto da comanda definido em R$ %s (total R$ %s, já pago R$ %s)',
        replace(to_char(_discount, 'FM999999990.00'), '.', ','),
        replace(to_char((_account->>'total')::numeric, 'FM999999990.00'), '.', ','),
        replace(to_char((_account->>'paid')::numeric, 'FM999999990.00'), '.', ',')),
      _tab_id, jsonb_build_object('tab_id', _tab_id, 'account', _account,
        'discount_pct', _pct,
        'reason_category', _reason->>'category',
        'reason_text', _reason->>'text',
        'waiter_operator_id', NULLIF(public.pdv_tab_waiter(_tab.id)->>'operator_id', '')::uuid,
        'waiter_operator_name', public.pdv_tab_waiter(_tab.id)->>'operator_name'), auth.uid());
  END IF;
  RETURN _account;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_tab_set_discount(uuid, numeric, text, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_tab_set_discount(uuid, numeric, text, uuid, text, text, text) TO authenticated, service_role;

-- 6) Fechamento de comanda pelo Vender (desconto do carrinho) ----------
DROP FUNCTION IF EXISTS public.pdv_close_tab(uuid, uuid, jsonb, numeric, numeric, text, numeric, text, uuid, text);
CREATE OR REPLACE FUNCTION public.pdv_close_tab(_tab_id uuid, _session_id uuid, _payments jsonb, _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL::text, _cash_received numeric DEFAULT NULL::numeric, _cash_manager_pin text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text, _discount_reason_category text DEFAULT NULL::text, _discount_reason_text text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id uuid; v_voucher_payments jsonb; v_payment jsonb;
  v_amount_cents bigint; v_code text; v_key text; v_lock jsonb;
  v_order_id uuid; v_existing record;
  v_subtotal numeric; v_discount_authorizer jsonb; v_tab record;
BEGIN
  IF EXISTS (SELECT 1 FROM public.pdv_tab_payments
              WHERE tab_id = _tab_id AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'tab_has_partial_payments: esta comanda tem pagamento parcial; finalize pelo Vender (divisão de conta)';
  END IF;
  SELECT COALESCE(jsonb_agg(p), '[]'::jsonb) INTO v_voucher_payments
    FROM jsonb_array_elements(COALESCE(_payments, '[]'::jsonb)) p
   WHERE public.pdv_normalize_payment_method(p->>'method', 'pdv') = 'vale_credito';
  SELECT store_id INTO v_store_id FROM public.pdv_tabs WHERE id = _tab_id;
  -- P0 PR2: desconto do fechamento exige motivo; autorizador resolvido
  -- aqui (desconto já autorizado na comanda não pede PIN de novo).
  IF COALESCE(_pdv_discount, 0) > 0 THEN
    PERFORM public.pdv_validate_discount_reason(
      _discount_reason_category, _discount_reason_text);
    SELECT COALESCE(SUM(quantity * unit_price), 0) INTO v_subtotal
      FROM public.pdv_tab_items WHERE tab_id = _tab_id;
    IF public.pdv_tab_discount_authorized(
         _tab_id, ROUND(v_subtotal, 2), ROUND(_pdv_discount, 2)) THEN
      SELECT checkout_discount_authorized_by_operator_id AS aid,
             checkout_discount_authorized_by_name AS aname
        INTO v_tab FROM public.pdv_tabs WHERE id = _tab_id;
      v_discount_authorizer := jsonb_build_object(
        'authorized_by_operator_id', v_tab.aid,
        'authorized_by_name', v_tab.aname);
    ELSIF COALESCE(auth.role(), '') <> 'service_role' THEN
      v_discount_authorizer := public.pdv_assert_discount_manager_pin_v2(
        v_store_id, ROUND(v_subtotal, 2), _pdv_discount, _manager_pin);
    END IF;
  END IF;
  IF jsonb_array_length(v_voucher_payments) = 0 THEN
    v_order_id := public.pdv_close_tab_core_boutique(
      _tab_id, _session_id, _payments, _pdv_discount,
      _commission_rate, _manager_pin, _cash_received, _cash_manager_pin);
    PERFORM public.pdv_stamp_sale_operator(v_order_id, v_store_id, _session_id,
      _operator_id, _operator_name, _manager_pin, _cash_manager_pin);
    PERFORM public.pdv_record_discount_audit(v_order_id, v_store_id,
      _session_id, _operator_id, _operator_name, v_discount_authorizer,
      _discount_reason_category, _discount_reason_text, 'comanda');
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
    PERFORM public.pdv_record_discount_audit(v_existing.sale_id, v_store_id,
      _session_id, _operator_id, _operator_name, v_discount_authorizer,
      _discount_reason_category, _discount_reason_text, 'comanda');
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
  PERFORM public.pdv_record_discount_audit(v_order_id, v_store_id,
    _session_id, _operator_id, _operator_name, v_discount_authorizer,
    _discount_reason_category, _discount_reason_text, 'comanda');
  RETURN v_order_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_close_tab(uuid, uuid, jsonb, numeric, numeric, text, numeric, text, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_tab(uuid, uuid, jsonb, numeric, numeric, text, numeric, text, uuid, text, text, text) TO authenticated, service_role;

-- 7) Divisão de conta: motivo vem da comanda --------------------------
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
  _subtotal numeric; _discount_authorizer jsonb;
BEGIN
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _tab_id FOR UPDATE;
  IF _tab IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_tab.store_id);
  IF _tab.status = 'closed' AND _tab.order_id IS NOT NULL THEN
    PERFORM public.pdv_stamp_sale_operator(_tab.order_id, _tab.store_id, _session_id,
      _operator_id, _operator_name, _manager_pin, _cash_manager_pin);
    PERFORM public.pdv_record_discount_audit(_tab.order_id, _tab.store_id,
      _session_id, _operator_id, _operator_name, _discount_authorizer,
      _tab.checkout_discount_reason_category,
      _tab.checkout_discount_reason_text, 'comanda_divisao');
    RETURN _tab.order_id;
  END IF;
  IF _tab.status <> 'open' THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  -- P0 PR2: o desconto da divisão é o da comanda; o motivo gravado nela
  -- é obrigatório para fechar (comanda antiga sem motivo: reaplicar o
  -- desconto escolhendo o motivo). Autorizador idem ao fechamento.
  IF COALESCE(_tab.checkout_discount, 0) > 0 THEN
    PERFORM public.pdv_validate_discount_reason(
      _tab.checkout_discount_reason_category,
      _tab.checkout_discount_reason_text);
    SELECT COALESCE(SUM(quantity * unit_price), 0) INTO _subtotal
      FROM public.pdv_tab_items WHERE tab_id = _tab_id;
    IF public.pdv_tab_discount_authorized(
         _tab_id, ROUND(_subtotal, 2), ROUND(_tab.checkout_discount, 2)) THEN
      _discount_authorizer := jsonb_build_object(
        'authorized_by_operator_id',
          _tab.checkout_discount_authorized_by_operator_id,
        'authorized_by_name', _tab.checkout_discount_authorized_by_name);
    ELSE
      _discount_authorizer := public.pdv_assert_discount_manager_pin_v2(
        _tab.store_id, ROUND(_subtotal, 2), _tab.checkout_discount,
        _manager_pin);
    END IF;
  END IF;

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
      PERFORM public.pdv_record_discount_audit(_existing.sale_id, _tab.store_id,
        _session_id, _operator_id, _operator_name, _discount_authorizer,
        _tab.checkout_discount_reason_category,
        _tab.checkout_discount_reason_text, 'comanda_divisao');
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
  PERFORM public.pdv_record_discount_audit(_order_id, _tab.store_id,
    _session_id, _operator_id, _operator_name, _discount_authorizer,
    _tab.checkout_discount_reason_category,
    _tab.checkout_discount_reason_text, 'comanda_divisao');
  RETURN _order_id;
END;
$function$;

-- 8) Pedido manual (delivery desligado: só ganha o campo) -------------
CREATE OR REPLACE FUNCTION public.pdv_create_manual_order(_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id    uuid := (_payload->>'store_id')::uuid;
  v_session_id  uuid := NULLIF(_payload->>'session_id', '')::uuid;
  v_items       jsonb := COALESCE(_payload->'items', '[]'::jsonb);
  v_subtotal    numeric := (_payload->>'subtotal')::numeric;
  v_discount    numeric := COALESCE((_payload->>'pdv_discount')::numeric, 0);
  v_delivery_fee numeric := COALESCE((_payload->>'delivery_fee')::numeric, 0);
  v_absorbed    numeric := COALESCE((_payload->>'delivery_fee_absorbed_by_store')::numeric, 0);
  v_total       numeric := (_payload->>'total_price')::numeric;
  v_manager_pin text := NULLIF(_payload->>'manager_pin', '');
  v_item        jsonb;
  v_expected_subtotal numeric := 0;
  v_expected_total numeric;
  v_session_store uuid;
  v_session_open boolean;
  v_order_id    uuid;
  v_method      text;
  v_customer_name text;
  v_sold_by_weight boolean;
  v_discount_authorizer jsonb;
  v_reason jsonb;
BEGIN
  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'store_id é obrigatório';
  END IF;
  PERFORM public.pdv_assert_store_owner(v_store_id);
  PERFORM public.pdv_assert_store_can_sell(v_store_id);

  IF v_session_id IS NOT NULL THEN
    SELECT store_id, (status = 'open') INTO v_session_store, v_session_open
      FROM public.pdv_sessions WHERE id = v_session_id;
    IF v_session_open IS NOT TRUE THEN
      RAISE EXCEPTION 'Sessão de PDV não está aberta';
    END IF;
    IF v_session_store IS DISTINCT FROM v_store_id THEN
      RAISE EXCEPTION 'session_store_mismatch: a sessão não pertence à loja';
    END IF;
  END IF;

  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'empty_items: o pedido precisa de ao menos 1 item';
  END IF;
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    IF NULLIF(v_item->>'product_id', '') IS NULL
       OR COALESCE((v_item->>'quantity')::numeric, 0) <= 0
       OR (v_item->>'quantity')::numeric > 10000
       OR (v_item->>'unit_price')::numeric IS NULL
       OR (v_item->>'unit_price')::numeric < 0
       OR (v_item->>'unit_price')::numeric > 1000000 THEN
      RAISE EXCEPTION 'invalid_item: item sem produto, quantidade ou preço válido';
    END IF;
    SELECT sold_by_weight INTO v_sold_by_weight FROM public.products
     WHERE id = (v_item->>'product_id')::uuid AND store_id = v_store_id;
    IF FOUND AND (v_item->>'quantity')::numeric <> trunc((v_item->>'quantity')::numeric)
       AND NOT COALESCE(v_sold_by_weight, false) THEN
      RAISE EXCEPTION 'invalid_quantity: quantidade fracionada só em produto vendido por peso';
    END IF;
    PERFORM public.pdv_validate_sale_item(
      v_store_id, (v_item->>'product_id')::uuid,
      (v_item->>'unit_price')::numeric, v_item->'addons', v_item->'metadata');
    v_expected_subtotal := v_expected_subtotal
      + ROUND((v_item->>'quantity')::numeric * (v_item->>'unit_price')::numeric, 2);
  END LOOP;

  IF v_subtotal IS NULL OR ABS(v_subtotal - v_expected_subtotal) > 0.01 THEN
    RAISE EXCEPTION 'subtotal_mismatch: subtotal declarado (%) difere do recalculado (%)',
      v_subtotal, v_expected_subtotal;
  END IF;
  IF v_discount < 0 OR v_discount > v_expected_subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', v_discount;
  END IF;
  -- P0 PR2: motivo obrigatório com desconto; autorizador do servidor.
  IF v_discount > 0 THEN
    v_reason := public.pdv_validate_discount_reason(
      _payload->>'discount_reason_category',
      _payload->>'discount_reason_text');
    v_discount_authorizer := public.pdv_assert_discount_manager_pin_v2(
      v_store_id, v_expected_subtotal, v_discount, v_manager_pin);
  END IF;
  IF v_delivery_fee < 0 OR v_absorbed < 0 THEN
    RAISE EXCEPTION 'invalid_delivery_fee: taxa de entrega inválida';
  END IF;
  v_expected_total := GREATEST(v_expected_subtotal + v_delivery_fee - v_discount, 0);
  IF v_total IS NULL OR ABS(v_total - v_expected_total) > 0.01 THEN
    RAISE EXCEPTION 'total_mismatch: total declarado (%) difere do recalculado (%)',
      v_total, v_expected_total;
  END IF;
  -- Bloco 6 M6: lista fechada do manual, normalizada; fiado exige
  -- cliente identificado (nome do pedido manual).
  v_method := public.pdv_normalize_payment_method(_payload->>'payment_method', 'manual');
  IF v_method IS NULL THEN
    RAISE EXCEPTION 'invalid_payment_method: forma de pagamento não aceita (%)', _payload->>'payment_method';
  END IF;
  v_customer_name := NULLIF(btrim(COALESCE(
    _payload->'metadata'->'manual_customer'->>'name',
    _payload->>'customer_name', '')), '');
  IF v_method = 'fiado' AND COALESCE(length(v_customer_name), 0) < 2 THEN
    RAISE EXCEPTION 'fiado_requires_customer: pedido fiado precisa do nome do cliente';
  END IF;
  IF COALESCE(_payload->>'delivery_pin', '') !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'invalid_delivery_pin: PIN de entrega de 4 dígitos';
  END IF;

  INSERT INTO public.orders (
    store_id, client_id, order_source, pdv_session_id, subtotal,
    delivery_fee, delivery_fee_absorbed_by_store, pdv_discount,
    pdv_discount_reason_category, pdv_discount_reason_text,
    commission_rate, total_price, app_fee, payment_method, neighborhood,
    address_details, delivery_cep, delivery_city, delivery_state,
    client_lat, client_lng, needs_change, change_for, status,
    delivery_pin, metadata
  ) VALUES (
    v_store_id, NULL, 'manual', v_session_id, v_subtotal,
    v_delivery_fee, v_absorbed, v_discount,
    v_reason->>'category', v_reason->>'text',
    0, v_total, 0, v_method,
    _payload->>'neighborhood', _payload->>'address_details',
    NULLIF(_payload->>'delivery_cep', ''), _payload->>'delivery_city',
    _payload->>'delivery_state',
    NULLIF(_payload->>'client_lat', '')::double precision,
    NULLIF(_payload->>'client_lng', '')::double precision,
    COALESCE((_payload->>'needs_change')::boolean, false),
    COALESCE((_payload->>'change_for')::numeric, 0),
    'preparando', _payload->>'delivery_pin',
    COALESCE(_payload->'metadata', '{}'::jsonb)
  ) RETURNING id INTO v_order_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    INSERT INTO public.order_items
      (order_id, product_id, quantity, unit_price, addons, observations, metadata)
    VALUES (
      v_order_id, (v_item->>'product_id')::uuid,
      (v_item->>'quantity')::numeric, (v_item->>'unit_price')::numeric,
      CASE WHEN v_item ? 'addons' AND v_item->'addons' <> 'null'::jsonb
           THEN v_item->'addons' ELSE NULL END,
      left(NULLIF(v_item->>'observations', ''), 500),
      CASE WHEN v_item ? 'metadata' AND v_item->'metadata' <> 'null'::jsonb
           THEN v_item->'metadata' ELSE NULL END);
  END LOOP;

  -- Movimento no turno (mesmo formato do checkout do balcão). Total
  -- zero não gera movimento: pdv_movements exige amount > 0.
  IF v_session_id IS NOT NULL AND v_total > 0 THEN
    INSERT INTO public.pdv_movements
      (session_id, store_id, type, amount, payment_method, description,
       order_id, created_by)
    VALUES (v_session_id, v_store_id, 'sale', v_total,
            v_method, 'Venda delivery manual',
            v_order_id, auth.uid());
  END IF;

  PERFORM public.pdv_record_discount_audit(
    v_order_id, v_store_id, v_session_id,
    NULLIF(_payload->>'operator_id', '')::uuid,
    NULLIF(_payload->>'operator_name', ''), v_discount_authorizer,
    _payload->>'discount_reason_category',
    _payload->>'discount_reason_text', 'manual');
  RETURN jsonb_build_object('ok', true, 'order_id', v_order_id);
END;
$function$;

-- 9) Garçom: cancelar item enviado pede motivo + PIN -------------------
DROP FUNCTION IF EXISTS public.pdv_waiter_remove_item(text, uuid, text);
CREATE OR REPLACE FUNCTION public.pdv_waiter_remove_item(_token text, _item_id uuid, _manager_pin text DEFAULT NULL::text, _reason_category text DEFAULT NULL::text, _reason_text text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _session record;
  _row record;
  _verify jsonb;
  _table_label text;
  _manager record;
  _lock integer;
  _fail jsonb;
  _reason jsonb;
BEGIN
  SELECT * INTO _session FROM public.pdv_waiter_session(_token);
  SELECT i.*, t.store_id, t.status AS tab_status, t.customer_name,
         t.table_id, t.code
    INTO _row
    FROM public.pdv_tab_items i
    JOIN public.pdv_tabs t ON t.id = i.tab_id
   WHERE i.id = _item_id AND t.store_id = _session.store_id
   FOR UPDATE OF i;
  IF _row.id IS NULL THEN RAISE EXCEPTION 'item_not_found'; END IF;
  IF _row.tab_status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open: comanda fechada no caixa';
  END IF;

  IF _row.sent_to_kitchen_at IS NULL THEN
    IF _row.operator_id IS DISTINCT FROM _session.operator_id THEN
      RAISE EXCEPTION 'forbidden: só quem lançou remove antes do envio';
    END IF;
  ELSE
    -- P0 PR2: item enviado só cancela com motivo (lista curta) + PIN.
    _reason := public.pdv_validate_discount_reason(_reason_category, _reason_text);
    IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
      RAISE EXCEPTION 'manager_pin_required: item já enviado à cozinha pede PIN do gerente';
    END IF;
    -- Conferência direta: pdv_verify_manager_pin exige login do dono
    -- e o garçom não tem esse login. Mesma trava de tentativas.
    _lock := COALESCE(public.pdv_pin_lock_seconds(_session.store_id, 'manager'), 0);
    IF _lock > 0 THEN
      RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos', _lock;
    END IF;
    SELECT id, name INTO _manager
      FROM public.pdv_operators
     WHERE store_id = _session.store_id AND active = true
       AND role = 'gerente'
       AND pin_hash = extensions.crypt(btrim(_manager_pin), pin_hash)
     LIMIT 1;
    IF _manager.id IS NULL THEN
      _fail := public.pdv_pin_register_fail(_session.store_id, 'manager');
      IF COALESCE((_fail->>'locked')::boolean, false) THEN
        RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos',
          (_fail->>'retry_after_seconds')::integer;
      END IF;
      RAISE EXCEPTION 'manager_pin_invalid: PIN do gerente incorreto';
    END IF;
    PERFORM public.pdv_pin_register_success(_session.store_id, 'manager');
    _verify := jsonb_build_object('ok', true,
      'operator_id', _manager.id, 'operator_name', _manager.name);
  END IF;

  SELECT label INTO _table_label
    FROM public.pdv_tables WHERE id = _row.table_id;
  DELETE FROM public.pdv_tab_items WHERE id = _item_id;

  IF _row.sent_to_kitchen_at IS NOT NULL THEN
    INSERT INTO public.pdv_kitchen_print_jobs (
      store_id, tab_id, payload, created_by_operator_id,
      created_by_operator_name, idempotency_key
    ) VALUES (
      _session.store_id, _row.tab_id,
      jsonb_build_object(
        'kind', 'waiter_cancel',
        'table_label', _table_label,
        'tab_code', _row.code,
        'tab_kind', CASE WHEN _row.table_id IS NULL THEN 'nome' ELSE 'mesa' END,
        'customer_name', _row.customer_name,
        'operator_name', _session.operator_name,
        'items', jsonb_build_array(jsonb_build_object(
          'id', _row.id, 'name', _row.name,
          'quantity', _row.quantity,
          'addons', COALESCE(_row.addons, '[]'::jsonb),
          'observations', _row.observations))
      ),
      _session.operator_id, _session.operator_name,
      'cancel:' || _item_id::text
    ) ON CONFLICT (store_id, idempotency_key) DO NOTHING;

    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name, amount, reason,
      detail, reference_id, metadata, created_by
    ) VALUES (
      _session.store_id, 'item_comanda_cancelado',
      _session.operator_id, _session.operator_name,
      NULLIF(_verify->>'operator_id', '')::uuid,
      _verify->>'operator_name',
      _row.quantity * _row.unit_price, _reason->>'reason',
      left(format('%s · %s · item já enviado à cozinha cancelado pelo garçom',
                  COALESCE(_table_label, 'Comanda'), _row.name), 500),
      _row.tab_id,
      jsonb_build_object('tab_id', _row.tab_id, 'item_id', _row.id,
        'waiter_operator_id', NULLIF(public.pdv_tab_waiter(_row.tab_id)->>'operator_id', '')::uuid,
        'waiter_operator_name', public.pdv_tab_waiter(_row.tab_id)->>'operator_name',
        'reason_category', _reason->>'category',
        'reason_text', _reason->>'text',
        'launched_by_operator_id', _row.operator_id,
        'launched_by_operator_name', _row.operator_name),
      NULL
    );
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_waiter_remove_item(text, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdv_waiter_remove_item(text, uuid, text, text, text) TO anon, authenticated, service_role;

-- 10) Whitelist da RPC de log ganha desconto_venda ---------------------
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
    'sangria', 'suprimento', 'desconto_venda', 'desconto_acima_limite', 'remover_item',
    'limpar_venda', 'cancelar_venda', 'abrir_caixa', 'fechar_caixa',
    'alterar_preco', 'ajustar_estoque', 'produto_criado',
    'produto_editado', 'produto_excluido', 'operador_criado',
    'operador_editado', 'operador_desativado', 'operador_ativado',
    'pin_recusado', 'backoffice_liberado',
    'barcode_link', 'barcode_change',
    'limite_desconto_alterado', 'teto_gaveta_alterado',
    'recebido_acima_limite', 'segmento_alterado',
    'gerente_pin_config_alterada'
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

-- 11) Aposentadorias -----------------------------------------------------
-- Overload antiga de cancelar venda (identidade conflada, sem evento):
-- o front novo só chama a assinatura de 4 args.
DROP FUNCTION IF EXISTS public.pdv_cancel_sale(uuid, text, text);
-- RPC antiga de remover item da comanda, sem chamador no front (o vivo é
-- pdv_remove_tab_item_cashier, com motivo + PIN + Auditoria no servidor).
DROP FUNCTION IF EXISTS public.pdv_remove_tab_item(uuid, text);
