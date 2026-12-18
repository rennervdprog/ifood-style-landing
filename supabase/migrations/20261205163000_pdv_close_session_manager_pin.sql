-- ============================================================================
-- A3 (Fase 2, item 2.3) — fechamento de caixa por RPC com PIN de gerente
-- verificado NO SERVIDOR + guarda de estado.
--
-- Antes: usePdvSession.closeSession fazia update direto em pdv_sessions
-- (sem .eq("status","open")) e o PIN de gerente só existia no diálogo
-- (PdvFechamentoScreen) — qualquer chamada autenticada ao update
-- reescrevia closing_amount/closing_difference sem PIN nenhum.
--
-- A RPC reusa o contrato já vivo do diálogo: pdv_verify_manager_pin
-- (_store_id, _pin) -> jsonb {ok, error, operator_id, operator_name}.
-- O corpo dessa função NÃO está no repo (auditoria §7.3 P1) — a Fase 5
-- confirma via pg_get_functiondef. Se ela faltar, a chamada levanta
-- exceção e o fechamento é recusado (fail-closed), nunca sem PIN.
--
-- NÃO APLICADA: Supabase pausado desde 03/12. Prova ao vivo na Fase 5:
-- fechar 2x — o 2º é recusado (error session_already_closed) e os
-- valores do 1º fechamento ficam intactos.
-- ============================================================================

-- Trilha de auditoria: quem (gerente) autorizou o fechamento.
ALTER TABLE public.pdv_sessions
  ADD COLUMN IF NOT EXISTS closed_by_operator_id uuid;

CREATE OR REPLACE FUNCTION public.pdv_close_session(
  _session_id uuid,
  _store_id uuid,
  _pin text,
  _counted_amount numeric,
  _expected_amount numeric,
  _closing_method text DEFAULT 'open',
  _denomination_count jsonb DEFAULT NULL
)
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
BEGIN
  IF _session_id IS NULL OR _store_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;
  IF _pin IS NULL OR _pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch');
  END IF;
  IF _counted_amount IS NULL OR _counted_amount < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;

  -- Dono da loja (mesmo portão das demais RPCs do PDV).
  PERFORM public.pdv_assert_store_owner(_store_id);

  -- PIN de gerente verificado NO SERVIDOR, na mesma transação do
  -- fechamento: a verificação do diálogo não autoriza nada sozinha.
  SELECT public.pdv_verify_manager_pin(_store_id, _pin) INTO v_verify;
  IF v_verify IS NULL OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false, 'error', COALESCE(v_verify->>'error', 'pin_mismatch'));
  END IF;
  v_operator_id := NULLIF(v_verify->>'operator_id', '')::uuid;

  -- A sessão existe e pertence a esta loja?
  SELECT status INTO v_status FROM public.pdv_sessions
    WHERE id = _session_id AND store_id = _store_id;
  IF v_status IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;

  -- Guarda de estado: só fecha sessão aberta. O UPDATE é atômico —
  -- duas chamadas concorrentes: só a 1ª fecha; a 2ª não acha linha
  -- 'open' e é recusada sem tocar nos valores do 1º fechamento.
  UPDATE public.pdv_sessions SET
    status = 'closed',
    closed_at = now(),
    closing_amount = _counted_amount,
    closing_difference = _counted_amount - COALESCE(_expected_amount, 0),
    closing_method = _closing_method,
    denomination_count = _denomination_count,
    closed_by_operator_id = v_operator_id
  WHERE id = _session_id AND store_id = _store_id AND status = 'open'
  RETURNING closing_amount, closing_difference
    INTO v_closing_amount, v_closing_difference;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_closed');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'session_id', _session_id,
    'closing_amount', v_closing_amount,
    'closing_difference', v_closing_difference,
    'closed_by_operator_id', v_operator_id
  );
END;
$function$;

-- Sem anon: o fechamento exige sessão autenticada (direção do item F8).
REVOKE ALL ON FUNCTION public.pdv_close_session(uuid, uuid, text, numeric, numeric, text, jsonb) FROM PUBLIC;
-- Item 4 (18/12): os default privileges do Supabase concedem EXECUTE a
-- anon na criacao; REVOKE FROM PUBLIC nao remove esse grant explicito.
REVOKE EXECUTE ON FUNCTION public.pdv_close_session(uuid, uuid, text, numeric, numeric, text, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_session(uuid, uuid, text, numeric, numeric, text, jsonb) TO authenticated, service_role;
