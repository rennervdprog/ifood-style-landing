-- F7 (item 7 do pacote 18/12/2026): trava de tentativas de PIN do PDV no servidor.
-- O front ja bloqueava 5 falhas/15 min via localStorage (contornavel); agora o
-- servidor conta por loja+escopo (operador|gerente): 5 PINs errados bem-formados
-- bloqueiam o escopo por 15 minutos. Durante o bloqueio ate o PIN certo e
-- recusado (error=pin_locked + retry_after_seconds) — aceitar o certo devolveria
-- ao atacante o sinal de acerto durante a janela. Sucesso zera o contador.
-- Escopos separados: errar PIN de operador nao trava o gerente e vice-versa.
-- PIN malformado nao conta (a UI ja exige 4-8 digitos).
-- pdv_cancel_sale passa a usar pdv_verify_manager_pin (antes conferia inline,
-- fora da trava). pdv_close_session e pdv_record_movement ja chamavam a RPC.
-- Extra (ressalva do item 4): em pdv_record_movement a checagem de dono agora
-- roda ANTES do lookup de idempotencia (replay de nao-dono nao confirma mais a
-- existencia do movimento) e o erro de PIN bloqueado propaga como
-- manager_pin_locked.
-- Login Supabase Auth: GoTrue ja limita (rate_limit_verify=30) — sem duplicar.
-- MFA TOTP esta habilitado na plataforma (enroll/verify), mas nao ha tela;
-- desenho fica para decisao do Renner, sem fingir feito.

CREATE TABLE IF NOT EXISTS public.pdv_pin_lockouts (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('operator', 'manager')),
  fail_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_fail_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, scope)
);

ALTER TABLE public.pdv_pin_lockouts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.pdv_pin_lockouts FROM anon;
REVOKE ALL ON TABLE public.pdv_pin_lockouts FROM authenticated;
REVOKE ALL ON TABLE public.pdv_pin_lockouts FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.pdv_pin_lock_seconds(_store_id uuid, _scope text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN locked_until IS NOT NULL AND locked_until > now()
      THEN CEIL(EXTRACT(EPOCH FROM (locked_until - now())))::integer
    ELSE 0
  END
  FROM public.pdv_pin_lockouts
  WHERE store_id = _store_id AND scope = _scope;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_pin_register_fail(_store_id uuid, _scope text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _count integer;
  _locked_until timestamptz;
BEGIN
  INSERT INTO public.pdv_pin_lockouts (store_id, scope, fail_count, last_fail_at, updated_at)
  VALUES (_store_id, _scope, 1, now(), now())
  ON CONFLICT (store_id, scope) DO UPDATE
    SET fail_count = public.pdv_pin_lockouts.fail_count + 1,
        last_fail_at = now(),
        updated_at = now()
  RETURNING fail_count INTO _count;

  IF _count >= 5 THEN
    _locked_until := now() + interval '15 minutes';
    UPDATE public.pdv_pin_lockouts
      SET fail_count = 0, locked_until = _locked_until, updated_at = now()
      WHERE store_id = _store_id AND scope = _scope;
    RETURN jsonb_build_object('locked', true, 'retry_after_seconds', 900, 'attempts_remaining', 0);
  END IF;

  RETURN jsonb_build_object('locked', false, 'retry_after_seconds', 0,
                            'attempts_remaining', 5 - _count);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_pin_register_success(_store_id uuid, _scope text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  DELETE FROM public.pdv_pin_lockouts WHERE store_id = _store_id AND scope = _scope;
$function$;

REVOKE EXECUTE ON FUNCTION public.pdv_pin_lock_seconds(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_pin_lock_seconds(uuid, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.pdv_pin_lock_seconds(uuid, text) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.pdv_pin_register_fail(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_pin_register_fail(uuid, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.pdv_pin_register_fail(uuid, text) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.pdv_pin_register_success(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_pin_register_success(uuid, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.pdv_pin_register_success(uuid, text) FROM authenticated;

CREATE OR REPLACE FUNCTION public.pdv_verify_operator_pin(_store_id uuid, _pin text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _row record;
  _lock integer;
  _fail jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _store_id AND s.owner_id = auth.uid()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  _lock := COALESCE(public.pdv_pin_lock_seconds(_store_id, 'operator'), 0);
  IF _lock > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pin_locked', 'retry_after_seconds', _lock);
  END IF;
  IF _pin IS NULL OR _pin !~ '^[0-9]{4,8}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_pin');
  END IF;
  SELECT id, name, role INTO _row
    FROM public.pdv_operators
    WHERE store_id = _store_id AND active = true
      AND pin_hash = extensions.crypt(_pin, pin_hash)
    LIMIT 1;
  IF _row.id IS NULL THEN
    _fail := public.pdv_pin_register_fail(_store_id, 'operator');
    IF COALESCE((_fail->>'locked')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_locked',
                                'retry_after_seconds', (_fail->>'retry_after_seconds')::integer);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch',
                              'attempts_remaining', (_fail->>'attempts_remaining')::integer);
  END IF;
  PERFORM public.pdv_pin_register_success(_store_id, 'operator');
  RETURN jsonb_build_object('ok', true, 'operator_id', _row.id,
                            'operator_name', _row.name, 'role', _row.role);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_verify_manager_pin(_store_id uuid, _pin text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _row record;
  _lock integer;
  _fail jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _store_id AND s.owner_id = auth.uid()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  _lock := COALESCE(public.pdv_pin_lock_seconds(_store_id, 'manager'), 0);
  IF _lock > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pin_locked', 'retry_after_seconds', _lock);
  END IF;
  IF _pin IS NULL OR _pin !~ '^[0-9]{4,8}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_pin');
  END IF;
  SELECT id, name, role INTO _row
    FROM public.pdv_operators
    WHERE store_id = _store_id AND active = true AND role = 'gerente'
      AND pin_hash = extensions.crypt(_pin, pin_hash)
    LIMIT 1;
  IF _row.id IS NULL THEN
    _fail := public.pdv_pin_register_fail(_store_id, 'manager');
    IF COALESCE((_fail->>'locked')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_locked',
                                'retry_after_seconds', (_fail->>'retry_after_seconds')::integer);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'not_manager',
                              'attempts_remaining', (_fail->>'attempts_remaining')::integer);
  END IF;
  PERFORM public.pdv_pin_register_success(_store_id, 'manager');
  RETURN jsonb_build_object('ok', true, 'operator_id', _row.id, 'operator_name', _row.name);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.pdv_verify_operator_pin(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_verify_operator_pin(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_verify_operator_pin(uuid, text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.pdv_verify_manager_pin(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_verify_manager_pin(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_verify_manager_pin(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdv_cancel_sale(_order_id uuid, _pin text, _reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _order RECORD;
  _verify jsonb;
  _op_id uuid;
  _op_name text;
BEGIN
  SELECT o.id, o.store_id, o.pdv_session_id, o.total_price, o.status
    INTO _order FROM public.orders o WHERE o.id = _order_id;
  IF _order.id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','order_not_found'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _order.store_id AND s.owner_id = auth.uid()) THEN
    RETURN jsonb_build_object('ok',false,'error','forbidden'); END IF;
  IF _order.status = 'cancelado' THEN RETURN jsonb_build_object('ok',false,'error','already_canceled'); END IF;
  IF _reason IS NULL OR length(trim(_reason)) < 3 THEN RETURN jsonb_build_object('ok',false,'error','reason_required'); END IF;

  -- PIN de GERENTE pela RPC central (conta na trava F7).
  _verify := public.pdv_verify_manager_pin(_order.store_id, _pin);
  IF NOT COALESCE((_verify->>'ok')::boolean, false) THEN
    IF _verify->>'error' = 'pin_locked' THEN
      RETURN jsonb_build_object('ok',false,'error','pin_locked',
                                'retry_after_seconds', (_verify->>'retry_after_seconds')::integer);
    END IF;
    RETURN jsonb_build_object('ok',false,'error','pin_mismatch');
  END IF;
  _op_id := (_verify->>'operator_id')::uuid;
  _op_name := _verify->>'operator_name';

  UPDATE public.orders
    SET status = 'cancelado',
        metadata = COALESCE(metadata,'{}'::jsonb) || jsonb_build_object(
          'canceled_at', NOW(),
          'canceled_reason', _reason,
          'canceled_by_operator', _op_name,
          'canceled_by_user', auth.uid()
        )
    WHERE id = _order_id;

  IF _order.pdv_session_id IS NOT NULL THEN
    INSERT INTO public.pdv_movements(session_id, store_id, type, amount, payment_method, description, order_id, created_by)
      VALUES (_order.pdv_session_id, _order.store_id, 'cancellation',
              -1 * COALESCE(_order.total_price,0), NULL,
              'Cancelamento: ' || _reason || ' (gerente: ' || _op_name || ')',
              _order_id, auth.uid());
  END IF;

  INSERT INTO public.pdv_sale_cancellations(store_id, order_id, session_id, operator_id, operator_name, reason, amount, canceled_by)
    VALUES (_order.store_id, _order_id, _order.pdv_session_id, _op_id, _op_name, _reason, COALESCE(_order.total_price,0), auth.uid());

  RETURN jsonb_build_object('ok',true,'operator_name',_op_name);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.pdv_cancel_sale(uuid, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_cancel_sale(uuid, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_cancel_sale(uuid, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdv_record_movement(_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id      uuid := (_payload->>'store_id')::uuid;
  v_session_id    uuid := (_payload->>'session_id')::uuid;
  v_client_uuid   uuid := NULLIF(_payload->>'client_uuid', '')::uuid;
  v_type          text := _payload->>'type';
  v_amount        numeric := (_payload->>'amount')::numeric;
  v_description   text := NULLIF(_payload->>'description', '');
  v_reason        text := NULLIF(_payload->>'reason_category', '');
  v_operator_id   uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_manager_pin   text := NULLIF(_payload->>'manager_pin', '');
  v_limit         numeric := 200;
  v_session_open  boolean;
  v_session_store uuid;
  v_existing_id   uuid;
  v_movement_id   uuid;
  v_manager       jsonb;
  v_manager_id    uuid;
BEGIN
  IF v_store_id IS NULL OR v_session_id IS NULL THEN
    RAISE EXCEPTION 'store_id e session_id são obrigatórios';
  END IF;

  -- Dono ANTES da idempotência: replay de não-dono não confirma existência.
  PERFORM public.pdv_assert_store_owner(v_store_id);

  -- Idempotência: replay do mesmo client_uuid devolve o movimento existente.
  IF v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_existing_id
      FROM public.pdv_movements
      WHERE client_uuid = v_client_uuid AND store_id = v_store_id
      LIMIT 1;
    IF v_existing_id IS NOT NULL THEN
      RETURN jsonb_build_object('movement_id', v_existing_id, 'idempotent', true);
    END IF;
  END IF;

  IF v_type NOT IN ('sangria', 'suprimento') THEN
    RAISE EXCEPTION 'type inválido: %', v_type;
  END IF;
  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'amount deve ser maior que zero';
  END IF;

  -- Sessão aberta E da mesma loja.
  SELECT (status = 'open'), store_id INTO v_session_open, v_session_store
    FROM public.pdv_sessions WHERE id = v_session_id;
  IF v_session_open IS NOT TRUE THEN
    RAISE EXCEPTION 'Sessão de PDV não está aberta';
  END IF;
  IF v_session_store IS DISTINCT FROM v_store_id THEN
    RAISE EXCEPTION 'Sessão não pertence à loja';
  END IF;

  -- Sangria acima do limite exige PIN de gerente verificado NO SERVIDOR.
  IF v_type = 'sangria' THEN
    BEGIN
      SELECT (settings->>'pdv_sangria_manager_limit')::numeric
        INTO v_limit FROM public.stores WHERE id = v_store_id;
    EXCEPTION WHEN OTHERS THEN
      v_limit := NULL;
    END;
    IF v_limit IS NULL THEN
      BEGIN
        SELECT NULLIF(btrim((value)::text, '"'), '')::numeric INTO v_limit
          FROM public.admin_settings
         WHERE key = 'pdv_sangria_manager_limit'
         LIMIT 1;
      EXCEPTION WHEN OTHERS THEN
        v_limit := NULL;
      END;
    END IF;
    IF v_limit IS NULL OR v_limit < 0 THEN
      v_limit := 200;
    END IF;

    IF v_limit > 0 AND v_amount > v_limit THEN
      IF v_manager_pin IS NULL THEN
        RAISE EXCEPTION 'manager_pin_required: sangria acima de R$ % exige PIN de gerente', v_limit;
      END IF;
      SELECT to_jsonb(public.pdv_verify_manager_pin(v_store_id, v_manager_pin)) INTO v_manager;
      IF NOT COALESCE((v_manager->>'ok')::boolean, false) THEN
        IF v_manager->>'error' = 'pin_locked' THEN
          RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos',
            COALESCE(v_manager->>'retry_after_seconds', '900');
        END IF;
        RAISE EXCEPTION 'manager_pin_invalid';
      END IF;
      v_manager_id := (v_manager->>'operator_id')::uuid;
    END IF;
  END IF;

  INSERT INTO public.pdv_movements (
    session_id, store_id, type, amount, description,
    reason_category, operator_id, authorized_by_operator_id,
    created_by, client_uuid
  ) VALUES (
    v_session_id, v_store_id, v_type, v_amount, v_description,
    v_reason, v_operator_id, v_manager_id,
    auth.uid(), v_client_uuid
  )
  ON CONFLICT (client_uuid) WHERE client_uuid IS NOT NULL DO NOTHING
  RETURNING id INTO v_movement_id;

  IF v_movement_id IS NULL AND v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_movement_id
      FROM public.pdv_movements
      WHERE client_uuid = v_client_uuid AND store_id = v_store_id
      LIMIT 1;
    RETURN jsonb_build_object('movement_id', v_movement_id, 'idempotent', true);
  END IF;

  RETURN jsonb_build_object('movement_id', v_movement_id, 'idempotent', false);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.pdv_record_movement(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_record_movement(jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_record_movement(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdv_close_session(_session_id uuid, _store_id uuid, _pin text, _counted_amount numeric, _expected_amount numeric, _closing_method text DEFAULT 'open'::text, _denomination_count jsonb DEFAULT NULL::jsonb)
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

  PERFORM public.pdv_assert_store_owner(_store_id);

  SELECT public.pdv_verify_manager_pin(_store_id, _pin) INTO v_verify;
  IF v_verify IS NULL OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false,
      'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
      'retry_after_seconds', NULLIF(v_verify->>'retry_after_seconds', '')::integer);
  END IF;
  v_operator_id := NULLIF(v_verify->>'operator_id', '')::uuid;

  SELECT status INTO v_status FROM public.pdv_sessions
    WHERE id = _session_id AND store_id = _store_id;
  IF v_status IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;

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

REVOKE EXECUTE ON FUNCTION public.pdv_close_session(uuid, uuid, text, numeric, numeric, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_close_session(uuid, uuid, text, numeric, numeric, text, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_session(uuid, uuid, text, numeric, numeric, text, jsonb) TO authenticated;
