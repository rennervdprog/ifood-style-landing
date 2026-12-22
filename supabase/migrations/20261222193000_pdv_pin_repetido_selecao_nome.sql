-- PIN repetido com seleção de nome (22/12/2026).
-- No caixa o operador é escolhido antes do PIN e no garçom o nome é
-- escolhido antes do PIN: PIN repetido entre operadores/garçons não
-- gera ambiguidade e passa a ser permitido. A única unicidade que
-- fica é entre gerentes (inclusive inativos), porque a autorização
-- de gerente nas ações do caixa é só pelo PIN, sem escolher nome —
-- dois gerentes com o mesmo PIN tornariam o autorizador ambíguo na
-- Auditoria. Mensagem nunca revela dono do PIN.

DROP FUNCTION IF EXISTS public.pdv_assert_operator_pin_unique(uuid, text, uuid);
CREATE OR REPLACE FUNCTION public.pdv_assert_operator_pin_unique(
  _store_id uuid, _pin text, _exclude_id uuid DEFAULT NULL, _role text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF _pin IS NULL OR COALESCE(_role, '') <> 'gerente' THEN RETURN; END IF;
  IF EXISTS (
    SELECT 1 FROM public.pdv_operators
     WHERE store_id = _store_id
       AND role = 'gerente'
       AND (_exclude_id IS NULL OR id <> _exclude_id)
       AND pin_hash = extensions.crypt(_pin, pin_hash)
  ) THEN
    RAISE EXCEPTION 'pin_already_in_use: PIN de gerente precisa ser diferente do de outro gerente, porque a autorização é só pelo PIN; escolha outro';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_assert_operator_pin_unique(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.pdv_upsert_operator(_store_id uuid, _id uuid, _name text, _pin text, _role text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
    DECLARE _new_id UUID; _hash TEXT; _final_role TEXT;
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _store_id AND s.owner_id = auth.uid()) THEN
        RAISE EXCEPTION 'forbidden';
      END IF;
      IF _name IS NULL OR length(trim(_name)) < 2 OR length(trim(_name)) > 80 THEN RAISE EXCEPTION 'invalid_name'; END IF;
      IF _pin IS NOT NULL AND (length(_pin) < 4 OR length(_pin) > 8 OR _pin !~ '^[0-9]+$') THEN
        RAISE EXCEPTION 'invalid_pin';
      END IF;
      -- Valida role
      IF _role IS NOT NULL AND _role NOT IN ('gerente', 'operador', 'garcom') THEN
        RAISE EXCEPTION 'invalid_role';
      END IF;
      IF _id IS NULL THEN
        IF _pin IS NULL THEN RAISE EXCEPTION 'pin_required'; END IF;
        -- Se não informou role e não existe gerente, o primeiro é gerente
        IF _role IS NULL THEN
          IF NOT EXISTS (SELECT 1 FROM public.pdv_operators WHERE store_id = _store_id AND role = 'gerente' AND active = true) THEN
            _final_role := 'gerente';
          ELSE
            _final_role := 'operador';
          END IF;
        ELSE
          _final_role := _role;
        END IF;
        PERFORM public.pdv_assert_operator_pin_unique(_store_id, _pin, _id, _final_role);
        _hash := extensions.crypt(_pin, extensions.gen_salt('bf'));
        INSERT INTO public.pdv_operators(store_id, name, pin_hash, role, created_by)
          VALUES (_store_id, trim(_name), _hash, _final_role, auth.uid())
          RETURNING id INTO _new_id;
        RETURN _new_id;
      ELSE
        -- Bloco 6 M10: id inexistente/de outra loja nao e sucesso silencioso.
        IF NOT EXISTS (SELECT 1 FROM public.pdv_operators WHERE id = _id AND store_id = _store_id) THEN
          RAISE EXCEPTION 'operator_not_found: operador não encontrado nesta loja';
        END IF;
        -- Não permite remover o último gerente ativo
        IF _role IS NOT NULL AND _role <> 'gerente' THEN
          IF EXISTS (SELECT 1 FROM public.pdv_operators WHERE id = _id AND store_id = _store_id AND role = 'gerente' AND active = true)
             AND NOT EXISTS (SELECT 1 FROM public.pdv_operators WHERE store_id = _store_id AND role = 'gerente' AND active = true AND id != _id) THEN
            RAISE EXCEPTION 'last_manager';
          END IF;
        END IF;
        IF _pin IS NOT NULL THEN
          PERFORM public.pdv_assert_operator_pin_unique(_store_id, _pin, _id,
            COALESCE(_role, (SELECT role FROM public.pdv_operators WHERE id=_id AND store_id=_store_id)));
          _hash := extensions.crypt(_pin, extensions.gen_salt('bf'));
          UPDATE public.pdv_operators 
            SET name=trim(_name), pin_hash=_hash, 
                role=COALESCE(_role, role), updated_at=NOW()
            WHERE id=_id AND store_id=_store_id;
        ELSE
          UPDATE public.pdv_operators 
            SET name=trim(_name), 
                role=COALESCE(_role, role), updated_at=NOW()
            WHERE id=_id AND store_id=_store_id;
        END IF;
        RETURN _id;
      END IF;
    END; $function$;

CREATE OR REPLACE FUNCTION public.pdv_upsert_operator_secure(_store_id uuid, _id uuid, _name text, _pin text, _role text DEFAULT NULL::text, _manager_pin text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _detail text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _new_id uuid;
  _hash text;
  _final_role text;
  _old_role text;
  _has_manager boolean;
  _verify jsonb;
  _authorizer_id uuid;
  _authorizer_name text;
  _operator_name text;
  _pin_in_use boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _store_id AND s.owner_id = auth.uid()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _name IS NULL OR length(trim(_name)) < 2 OR length(trim(_name)) > 80 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_name');
  END IF;
  IF _role IS NOT NULL AND _role NOT IN ('gerente', 'operador', 'garcom') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_role');
  END IF;
  IF _pin IS NOT NULL AND (length(_pin) < 4 OR length(_pin) > 8 OR _pin !~ '^[0-9]+$') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_pin');
  END IF;

  IF _id IS NOT NULL THEN
    SELECT role INTO _old_role FROM public.pdv_operators
     WHERE id = _id AND store_id = _store_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'operator_not_found');
    END IF;
  END IF;

  _final_role := COALESCE(_role, _old_role, 'operador');
  IF _id IS NULL AND _role IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.pdv_operators
                    WHERE store_id = _store_id AND role = 'gerente' AND active = true) THEN
      _final_role := 'gerente';
    END IF;
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.pdv_operators
                  WHERE store_id = _store_id AND role = 'gerente' AND active = true)
    INTO _has_manager;

  -- PIN de gerente ao salvar, ANTES de conferir o PIN novo.
  -- Unica excecao: bootstrap/recuperacao sem nenhum gerente ativo,
  -- resultando em gerente.
  IF _has_manager OR _final_role <> 'gerente' THEN
    IF _manager_pin IS NULL OR _manager_pin = '' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'manager_pin_required');
    END IF;
    _verify := public.pdv_verify_manager_pin(_store_id, _manager_pin);
    IF _verify IS NULL OR NOT COALESCE((_verify->>'ok')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false,
        'error', COALESCE(_verify->>'error', 'pin_mismatch'),
        'retry_after_seconds', NULLIF(_verify->>'retry_after_seconds', '')::integer);
    END IF;
    _authorizer_id := NULLIF(_verify->>'operator_id', '')::uuid;
    _authorizer_name := _verify->>'operator_name';
  END IF;

  -- PIN repetido é permitido entre operadores e garçons: nos dois
  -- logins o nome é escolhido antes do PIN. Só gerente x gerente
  -- continua único, porque a autorização de gerente é só pelo PIN.
  -- Promover a gerente sem redigitar o PIN não dá para conferir
  -- contra os outros gerentes (só há o hash): exige PIN novo.
  IF _final_role = 'gerente' AND _id IS NOT NULL
     AND COALESCE(_old_role, 'operador') <> 'gerente' AND _pin IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pin_required_for_manager');
  END IF;
  IF _pin IS NOT NULL AND _final_role = 'gerente' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.pdv_operators
       WHERE store_id = _store_id
         AND role = 'gerente'
         AND (_id IS NULL OR id <> _id)
         AND pin_hash = extensions.crypt(_pin, pin_hash)
    ) INTO _pin_in_use;
    IF _pin_in_use THEN
      SELECT name INTO _operator_name FROM public.pdv_operators
       WHERE id = _operator_id AND store_id = _store_id;
      INSERT INTO public.pdv_audit_events (
        store_id, event_type, operator_id, operator_name,
        authorized_by_operator_id, authorized_by_name, detail,
        reference_id, created_by
      ) VALUES (
        _store_id,
        'pin_recusado',
        CASE WHEN _operator_name IS NULL THEN NULL ELSE _operator_id END,
        _operator_name,
        _authorizer_id, _authorizer_name,
        left(
          'PIN de gerente repetido na tentativa de ' ||
          CASE WHEN _id IS NULL THEN 'cadastrar ' ELSE 'editar ' END ||
          trim(_name) || ' (' || _final_role || ')' ||
          ' — nenhum operador criado ou alterado, PIN não registrado',
          500),
        _id, auth.uid()
      );
      RETURN jsonb_build_object(
        'ok', false, 'error', 'pin_already_in_use', 'audited', true);
    END IF;
  END IF;

  -- Autopromocao: ninguem sobe para gerente pela propria mao.
  IF _id IS NOT NULL AND COALESCE(_old_role, 'operador') <> 'gerente'
     AND _final_role = 'gerente' AND _authorizer_id = _id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'self_promotion');
  END IF;

  -- Nao permite remover o ultimo gerente ativo.
  IF _id IS NOT NULL AND _final_role <> 'gerente' AND _old_role = 'gerente'
     AND EXISTS (SELECT 1 FROM public.pdv_operators
                  WHERE id = _id AND store_id = _store_id AND active = true)
     AND NOT EXISTS (SELECT 1 FROM public.pdv_operators
                      WHERE store_id = _store_id AND role = 'gerente'
                        AND active = true AND id <> _id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'last_manager');
  END IF;

  IF _id IS NULL THEN
    IF _pin IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_required');
    END IF;
    _hash := extensions.crypt(_pin, extensions.gen_salt('bf'));
    INSERT INTO public.pdv_operators (store_id, name, pin_hash, role, created_by)
      VALUES (_store_id, trim(_name), _hash, _final_role, auth.uid())
      RETURNING id INTO _new_id;
  ELSE
    _new_id := _id;
    IF _pin IS NOT NULL THEN
      _hash := extensions.crypt(_pin, extensions.gen_salt('bf'));
      UPDATE public.pdv_operators
         SET name = trim(_name), pin_hash = _hash,
             role = _final_role, updated_at = now()
       WHERE id = _id AND store_id = _store_id;
    ELSE
      UPDATE public.pdv_operators
         SET name = trim(_name), role = _final_role, updated_at = now()
       WHERE id = _id AND store_id = _store_id;
    END IF;
  END IF;

  SELECT name INTO _operator_name FROM public.pdv_operators
   WHERE id = _operator_id AND store_id = _store_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, detail,
    reference_id, created_by
  ) VALUES (
    _store_id,
    CASE WHEN _id IS NULL THEN 'operador_criado' ELSE 'operador_editado' END,
    CASE WHEN _operator_name IS NULL THEN NULL ELSE _operator_id END,
    _operator_name,
    _authorizer_id, _authorizer_name,
    left(COALESCE(NULLIF(_detail, ''), trim(_name) || ' (' || _final_role || ')'), 500),
    _new_id, auth.uid()
  );

  RETURN jsonb_build_object('ok', true, 'id', _new_id);
END;
$function$;

DROP FUNCTION IF EXISTS public.pdv_verify_operator_pin(uuid, text);
CREATE OR REPLACE FUNCTION public.pdv_verify_operator_pin(_store_id uuid, _pin text, _operator_id uuid DEFAULT NULL::uuid)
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
      AND (_operator_id IS NULL OR id = _operator_id)
      AND pin_hash = extensions.crypt(_pin, pin_hash)
    -- Bloco 6 M10: PIN novo e unico; duplicado legado resolve sempre
    -- p/ o operador mais antigo (deterministico, nao LIMIT 1 solto).
    ORDER BY created_at ASC, id ASC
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
  IF _row.role = 'garcom' THEN
       RETURN jsonb_build_object('ok', false, 'error', 'waiter_role');
     END IF;
     PERFORM public.pdv_pin_register_success(_store_id, 'operator');
  RETURN jsonb_build_object('ok', true, 'operator_id', _row.id,
                            'operator_name', _row.name, 'role', _row.role);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_verify_operator_pin(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_verify_operator_pin(uuid, text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdv_waiter_list(_store_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _store record;
BEGIN
  SELECT id, name INTO _store
    FROM public.stores
   WHERE status = 'ativo'
     AND (slug = lower(btrim(COALESCE(_store_key, '')))
          OR id::text = btrim(COALESCE(_store_key, '')))
   LIMIT 1;
  IF _store.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'store_not_found');
  END IF;
  RETURN jsonb_build_object(
    'ok', true,
    'store_name', _store.name,
    'waiters', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name)
                       ORDER BY o.name ASC, o.created_at ASC)
        FROM public.pdv_operators o
       WHERE o.store_id = _store.id AND o.active = true AND o.role = 'garcom'
    ), '[]'::jsonb)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_waiter_list(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdv_waiter_list(text) TO anon, authenticated;

DROP FUNCTION IF EXISTS public.pdv_waiter_login(text, text);
CREATE OR REPLACE FUNCTION public.pdv_waiter_login(_store_key text, _pin text, _operator_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _store record;
  _operator record;
  _lock integer;
  _fail jsonb;
  _token text;
  _expires timestamptz := now() + interval '8 hours';
BEGIN
  SELECT id, name, slug INTO _store
    FROM public.stores
   WHERE status = 'ativo'
     AND (slug = lower(btrim(COALESCE(_store_key, '')))
          OR id::text = btrim(COALESCE(_store_key, '')))
   LIMIT 1;
  IF _store.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'store_not_found');
  END IF;

  _lock := COALESCE(public.pdv_pin_lock_seconds(_store.id, 'waiter'), 0);
  IF _lock > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pin_locked',
                              'retry_after_seconds', _lock);
  END IF;
  IF _pin IS NULL OR _pin !~ '^[0-9]{4,8}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_pin');
  END IF;

  -- Nome escolhido antes do PIN: confere só o garçom selecionado.
  -- Sem seleção (cliente antigo em cache), só entra se o PIN for de
  -- um único garçom ativo; repetido pede a seleção, sem revelar quem.
  IF _operator_id IS NOT NULL THEN
    SELECT id, name INTO _operator
      FROM public.pdv_operators
     WHERE store_id = _store.id AND id = _operator_id
       AND active = true AND role = 'garcom'
       AND pin_hash = extensions.crypt(_pin, pin_hash);
  ELSIF (SELECT count(*) FROM public.pdv_operators
          WHERE store_id = _store.id AND active = true AND role = 'garcom'
            AND pin_hash = extensions.crypt(_pin, pin_hash)) > 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'select_waiter');
  ELSE
    SELECT id, name INTO _operator
      FROM public.pdv_operators
     WHERE store_id = _store.id
       AND active = true
       AND role = 'garcom'
       AND pin_hash = extensions.crypt(_pin, pin_hash)
     ORDER BY created_at ASC, id ASC
     LIMIT 1;
  END IF;

  IF _operator.id IS NULL THEN
    _fail := public.pdv_pin_register_fail(_store.id, 'waiter');
    IF COALESCE((_fail->>'locked')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_locked',
                                'retry_after_seconds',
                                (_fail->>'retry_after_seconds')::integer);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch',
                              'attempts_remaining',
                              (_fail->>'attempts_remaining')::integer);
  END IF;

  PERFORM public.pdv_pin_register_success(_store.id, 'waiter');
  _token := encode(extensions.gen_random_bytes(32), 'hex');
  INSERT INTO public.pdv_waiter_sessions
    (store_id, operator_id, token_hash, expires_at)
  VALUES
    (_store.id, _operator.id, public.pdv_waiter_token_hash(_token), _expires);

  RETURN jsonb_build_object(
    'ok', true,
    'token', _token,
    'expires_at', _expires,
    'store_id', _store.id,
    'store_name', _store.name,
    'operator_id', _operator.id,
    'operator_name', _operator.name
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_waiter_login(text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdv_waiter_login(text, text, uuid) TO anon, authenticated;
