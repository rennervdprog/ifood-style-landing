-- Correcoes pos-teste PR 3 (30/12/2026) — fechamento com diferenca.
-- PIN vazio com interruptor ligado volta pin_required (distinto de
-- pin_mismatch): a tela mostra o campo de PIN ali mesmo em vez de
-- fechar o modal em silencio. Detalhe da Auditoria nao embute mais
-- justificativa/motivo (a coluna reason ja carrega; a tela duplicava).
-- Definicoes copiadas da migration 20261230150000 aplicada, com
-- troca cirurgica so nesses pontos.

CREATE OR REPLACE FUNCTION public.pdv_resolve_closing_pendency(
  _session_id uuid,
  _store_id uuid,
  _pin text DEFAULT NULL,
  _reason text DEFAULT NULL,
  _operator_id uuid DEFAULT NULL,
  _operator_name text DEFAULT NULL,
  _current_session_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_session public.pdv_sessions%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(_reason, '')), '');
  v_verify jsonb := jsonb_build_object(
    'ok', true, 'operator_id', NULL, 'operator_name', NULL);
  v_authorizer_id uuid;
  v_executor_id uuid;
  v_executor_name text;
  v_op jsonb;
  v_effective_cents bigint;
BEGIN
  IF _session_id IS NULL OR _store_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pendency_not_found');
  END IF;
  PERFORM public.pdv_assert_store_owner(_store_id);

  SELECT * INTO v_session FROM public.pdv_sessions
   WHERE id = _session_id AND store_id = _store_id
   FOR UPDATE;
  IF NOT FOUND OR v_session.status <> 'closed' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pendency_not_found');
  END IF;
  IF v_session.closing_disposition_resolved_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', false, 'error', 'pendency_already_resolved');
  END IF;
  v_effective_cents :=
    COALESCE(v_session.closing_disposition_amount_cents,
             round(COALESCE(v_session.closing_difference, 0) * 100)::bigint)
    + COALESCE(v_session.closing_adjustment_cents, 0);
  IF NOT (v_session.closing_disposition = 'proximo_turno'
          OR (v_session.closing_disposition IS NULL
              AND COALESCE(v_session.closing_adjustment_cents, 0) <> 0))
     OR v_effective_cents = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pendency_not_found');
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;

  IF _operator_id IS NULL
     AND NULLIF(btrim(COALESCE(_operator_name, '')), '') IS NULL THEN
    v_executor_id := NULL;
    v_executor_name := 'Dono da loja';
  ELSE
    BEGIN
      v_op := public.pdv_resolve_cashier_operator(
        _store_id, _current_session_id, _operator_id, _operator_name);
    EXCEPTION WHEN OTHERS THEN
      RETURN jsonb_build_object('ok', false, 'error', 'operator_required');
    END;
    v_executor_id := NULLIF(v_op->>'operator_id', '')::uuid;
    v_executor_name := COALESCE(v_op->>'operator_name', 'Dono da loja');
  END IF;

  IF public.pdv_manager_pin_required(_store_id, 'fechar_com_diferenca') THEN
    IF _pin IS NULL OR _pin = '' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_required');
    END IF;
    v_verify := public.pdv_verify_manager_pin(_store_id, _pin);
    IF v_verify IS NULL
       OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false,
        'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
        'retry_after_seconds',
          NULLIF(v_verify->>'retry_after_seconds', '')::integer);
    END IF;
  END IF;
  v_authorizer_id := NULLIF(v_verify->>'operator_id', '')::uuid;

  UPDATE public.pdv_sessions SET
    closing_disposition_resolved_at = now(),
    closing_disposition_resolved_by_session_id = _current_session_id,
    closing_disposition_resolved_by_operator_id = v_executor_id,
    closing_disposition_resolved_by_name = v_executor_name,
    closing_disposition_resolution_reason = v_reason
  WHERE id = _session_id AND store_id = _store_id
    AND closing_disposition_resolved_at IS NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false, 'error', 'pendency_already_resolved');
  END IF;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name,
    amount, reason, detail, reference_id, session_id,
    metadata, created_by
  ) VALUES (
    _store_id, 'pendencia_caixa_resolvida',
    v_executor_id, v_executor_name,
    v_authorizer_id, v_verify->>'operator_name',
    abs(v_effective_cents) / 100.0, v_reason,
    format('Pendência de fechamento resolvida: %sR$ %s do turno fechado em %s',
      CASE WHEN v_effective_cents < 0 THEN '−' ELSE '+' END,
      replace(to_char(abs(v_effective_cents) / 100.0,
                      'FM999999990.00'), '.', ','),
      to_char(v_session.closed_at AT TIME ZONE 'America/Sao_Paulo',
              'DD/MM/YYYY HH24:MI')),
    _session_id,
    COALESCE(_current_session_id, _session_id),
    jsonb_build_object(
      'unit', 'brl',
      'difference_cents', v_effective_cents,
      'disposition', v_session.closing_disposition),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'session_id', _session_id,
    'difference_cents', v_effective_cents,
    'resolved_by_name', v_executor_name,
    'authorized_by_name', v_verify->>'operator_name'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_resolve_closing_pendency(
  uuid, uuid, text, text, uuid, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_resolve_closing_pendency(
  uuid, uuid, text, text, uuid, text, uuid)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pdv_close_session(_session_id uuid, _store_id uuid, _pin text, _counted_amount numeric, _expected_amount numeric DEFAULT NULL::numeric, _closing_method text DEFAULT 'blind'::text, _denomination_count jsonb DEFAULT NULL::jsonb, _justification text DEFAULT NULL::text, _disposition text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_verify jsonb;
  v_operator_id uuid;
  v_status text;
  v_closing_amount numeric;
  v_closing_difference numeric;
  v_opening_amount numeric;
  v_expected_amount numeric;
  v_justification text := NULLIF(btrim(COALESCE(_justification, '')), '');
  v_disposition text := NULLIF(btrim(COALESCE(_disposition, '')), '');
  v_executor_id uuid;
  v_executor_name text;
  v_op jsonb;
BEGIN
  IF _session_id IS NULL OR _store_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;
  IF _counted_amount IS NULL OR _counted_amount < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;

  PERFORM public.pdv_assert_store_owner(_store_id);

  v_verify := jsonb_build_object('ok', true, 'operator_id', NULL, 'operator_name', NULL);

  -- PR3 P0: quem executou o fechamento e o operador do terminal
  -- (ou "Dono da loja" sem operador selecionado); o gerente do PIN
  -- e so o autorizador, campo separado que nunca sobrescreve.
  IF _operator_id IS NULL
     AND NULLIF(btrim(COALESCE(_operator_name, '')), '') IS NULL THEN
    v_executor_id := NULL;
    v_executor_name := 'Dono da loja';
  ELSE
    BEGIN
      v_op := public.pdv_resolve_cashier_operator(
        _store_id, _session_id, _operator_id, _operator_name);
    EXCEPTION WHEN OTHERS THEN
      RETURN jsonb_build_object('ok', false, 'error', 'operator_required');
    END;
    v_executor_id := NULLIF(v_op->>'operator_id', '')::uuid;
    v_executor_name := COALESCE(v_op->>'operator_name', 'Dono da loja');
  END IF;

  SELECT status, opening_amount INTO v_status, v_opening_amount
    FROM public.pdv_sessions
    WHERE id = _session_id AND store_id = _store_id;
  IF v_status IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;
  IF v_status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_closed');
  END IF;

  -- Esperado recalculado no servidor (bloco 4 M2): abertura + vendas
  -- em dinheiro sem canceladas + suprimentos − sangrias − reembolsos
  -- em dinheiro (+ cancelamentos de reembolso). O
  -- _expected_amount declarado pelo cliente segue ignorado.
  SELECT COALESCE(v_opening_amount, 0)
       + COALESCE(SUM(amount) FILTER (
           WHERE type = 'sale' AND payment_method = 'dinheiro'
             AND NOT EXISTS (
               SELECT 1 FROM public.orders o
               WHERE o.id = m.order_id AND o.status = 'cancelado')
             AND NOT EXISTS (
               SELECT 1 FROM public.pdv_movements c
               WHERE c.session_id = _session_id
                 AND c.type = 'cancellation'
                 AND c.order_id = m.order_id)), 0)
       + COALESCE(SUM(amount) FILTER (WHERE type = 'suprimento'), 0)
       - COALESCE(SUM(amount) FILTER (WHERE type = 'sangria'), 0)
       - COALESCE(SUM(amount) FILTER (
           WHERE type = 'refund' AND payment_method = 'dinheiro'), 0)
       + COALESCE(SUM(amount) FILTER (
           WHERE type = 'refund_cancel' AND payment_method = 'dinheiro'), 0)
    INTO v_expected_amount
    FROM public.pdv_movements m
    WHERE m.session_id = _session_id AND m.store_id = _store_id;

  -- Item 3: sem tolerância. Diferença exata no centavo; qualquer
  -- valor ≠ R$ 0,00 exige justificativa escrita (mínimo 3 caracteres,
  -- mesma regra da tela) autorizada pelo PIN do gerente acima.
  v_closing_difference := round(_counted_amount - v_expected_amount, 2);
  -- PR3 P0: destino obrigatorio em toda divergencia (falta ou
  -- sobra). Zero nao pede destino e grava NULL.
  IF v_closing_difference = 0 THEN
    v_disposition := NULL;
  ELSIF v_disposition IS NULL
        OR v_disposition NOT IN ('quebra_caixa', 'proximo_turno') THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'disposition_required',
      'closing_difference', v_closing_difference,
      'expected_amount', v_expected_amount
    );
  END IF;
  -- Aba do gerente: PIN só com diferença E interruptor ligado.
  -- Fechamento que bate fecha direto; diferença sem PIN continua
  -- exigindo justificativa escrita abaixo.
  IF v_closing_difference <> 0
     AND public.pdv_manager_pin_required(_store_id, 'fechar_com_diferenca') THEN
    IF _pin IS NULL OR _pin = '' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_required');
    END IF;
    SELECT public.pdv_verify_manager_pin(_store_id, _pin) INTO v_verify;
    IF v_verify IS NULL OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false,
        'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
        'retry_after_seconds', NULLIF(v_verify->>'retry_after_seconds', '')::integer);
    END IF;
  END IF;
  v_operator_id := NULLIF(v_verify->>'operator_id', '')::uuid;
  IF v_closing_difference <> 0
     AND (v_justification IS NULL OR length(v_justification) < 3) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'justification_required',
      'closing_difference', v_closing_difference,
      'expected_amount', v_expected_amount
    );
  END IF;

  UPDATE public.pdv_sessions SET
    status = 'closed',
    closed_at = now(),
    closing_amount = _counted_amount,
    closing_difference = v_closing_difference,
    closing_method = _closing_method,
    closing_justification =
      CASE WHEN v_closing_difference <> 0 THEN v_justification ELSE NULL END,
    denomination_count = _denomination_count,
    closing_disposition = v_disposition,
    closing_disposition_amount_cents =
      CASE WHEN v_disposition IS NULL THEN NULL
           ELSE round(v_closing_difference * 100)::bigint END,
    closed_by_operator_id = v_executor_id,
    closed_by_name = v_executor_name
  WHERE id = _session_id AND store_id = _store_id AND status = 'open'
  RETURNING closing_amount, closing_difference
    INTO v_closing_amount, v_closing_difference;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_closed');
  END IF;

  -- Auditoria do fechamento na mesma transação: autorizador é o
  -- gerente do PIN; divergência leva valor exato e justificativa.
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id,
    authorized_by_name, amount, reason, detail, reference_id,
    session_id, metadata, created_by
  ) VALUES (
    _store_id,
    'fechar_caixa',
    v_executor_id,
    v_executor_name,
    v_operator_id,
    v_verify->>'operator_name',
    abs(v_closing_difference),
    CASE WHEN v_closing_difference <> 0 THEN v_justification ELSE NULL END,
    CASE
      WHEN v_closing_difference = 0 THEN
        format('Fechamento de caixa conferido · diferença R$ 0,00 · contado R$ %s',
          replace(to_char(_counted_amount, 'FM999999990.00'), '.', ','))
      ELSE
        format('Fechamento com divergência de %sR$ %s · contado R$ %s · esperado R$ %s · destino: %s',
          CASE WHEN v_closing_difference < 0 THEN '−' ELSE '+' END,
          replace(to_char(abs(v_closing_difference), 'FM999999990.00'), '.', ','),
          replace(to_char(_counted_amount, 'FM999999990.00'), '.', ','),
          replace(to_char(v_expected_amount, 'FM999999990.00'), '.', ','),
          CASE v_disposition WHEN 'quebra_caixa' THEN 'quebra de caixa'
               ELSE 'deixar para o próximo turno' END)
    END,
    _session_id,
    _session_id,
    jsonb_build_object(
      'unit', 'brl',
      'difference', v_closing_difference,
      'counted_amount', _counted_amount,
      'expected_amount', v_expected_amount,
      'disposition', v_disposition,
      'disposition_amount_cents',
        CASE WHEN v_disposition IS NULL THEN NULL
             ELSE round(v_closing_difference * 100)::bigint END
    ),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'session_id', _session_id,
    'closing_amount', v_closing_amount,
    'closing_difference', v_closing_difference,
    'expected_amount', v_expected_amount,
    'closing_disposition', v_disposition,
    'closed_by_operator_id', v_executor_id,
    'closed_by_name', v_executor_name,
    'authorized_by_operator_id', v_operator_id,
    'authorized_by_name', v_verify->>'operator_name'
  );
END;
$function$;


REVOKE ALL ON FUNCTION public.pdv_close_session(
  uuid, uuid, text, numeric, numeric, text, jsonb, text, text, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_session(
  uuid, uuid, text, numeric, numeric, text, jsonb, text, text, uuid, text)
  TO authenticated, service_role;
