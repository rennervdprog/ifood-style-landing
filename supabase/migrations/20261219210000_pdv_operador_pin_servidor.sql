-- =====================================================================
-- PDV — item 2 (19/12/2026): escrita em operador exige PIN de
-- gerente NO SERVIDOR, não só na tela.
--
-- NÃO APLICADA pelo merge. Aplicar DEPOIS do front em produção
-- (palavra separada do Renner): o front novo chama as RPCs *_secure
-- e, enquanto elas não existem, cai no caminho antigo com auditoria
-- pelo cliente. Se esta migration entrar antes do front, criar/
-- editar operador quebra até o front subir (o REVOKE no fim fecha o
-- caminho antigo para o papel authenticated).
--
-- Problema: pdv_upsert_operator / pdv_set_operator_active só
-- conferiam o dono da conta (auth.uid()). No terminal logado na
-- conta da loja, qualquer pessoa na frente da tela — ou qualquer
-- chamada direta à API com a sessão da loja — criava operador,
-- trocava função (inclusive se promover a gerente), trocava PIN e
-- desativava gerente, sem PIN e sem auditoria com autorizador. A
-- tela de abertura ainda abria a edição pelo lápis sem PIN.
--
-- Conteúdo:
--   1) pdv_upsert_operator_secure: mesma regra da RPC antiga
--      (nome, PIN 4-8 único na loja, último gerente protegido) +
--      PIN de gerente reverificado (pdv_verify_manager_pin, com a
--      trava de tentativas), barreira de autopromoção e auditoria
--      (operador_criado/operador_editado) com operador + autorizador
--      na mesma transação.
--   2) pdv_set_operator_active_secure: idem para ativar/desativar
--      (operador_ativado/operador_desativado).
--   3) REVOKE das RPCs antigas para authenticated/anon/public —
--      sem isso o PIN continuaria sendo só barreira de tela.
--      service_role mantém acesso (rotinas internas/edge).
--
-- Bootstrap: loja sem nenhum gerente ativo criando o primeiro
-- gerente (ou recuperando um cadastro para gerente) não tem PIN de
-- gerente para pedir — é a única escrita sem PIN, e a auditoria
-- registra sem autorizador. Qualquer outra escrita sem PIN válido
-- de gerente é recusada.
--
-- Rollback: GRANT EXECUTE nas RPCs antigas para authenticated;
-- DROP FUNCTION das duas *_secure. O front volta sozinho ao caminho
-- antigo (fallback por função inexistente).
-- =====================================================================

CREATE OR REPLACE FUNCTION public.pdv_upsert_operator_secure(
  _store_id uuid,
  _id uuid,
  _name text,
  _pin text,
  _role text DEFAULT NULL::text,
  _manager_pin text DEFAULT NULL::text,
  _operator_id uuid DEFAULT NULL::uuid,
  _detail text DEFAULT NULL::text
)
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
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _store_id AND s.owner_id = auth.uid()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _name IS NULL OR length(trim(_name)) < 2 OR length(trim(_name)) > 80 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_name');
  END IF;
  IF _role IS NOT NULL AND _role NOT IN ('gerente', 'operador') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_role');
  END IF;
  IF _pin IS NOT NULL AND (length(_pin) < 4 OR length(_pin) > 8 OR _pin !~ '^[0-9]+$') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_pin');
  END IF;
  PERFORM public.pdv_assert_operator_pin_unique(_store_id, _pin, _id);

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

  -- PIN de gerente ao salvar. Única exceção: bootstrap/recuperação
  -- sem nenhum gerente ativo, resultando em gerente.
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

  -- Autopromoção: ninguém sobe para gerente pela própria mão.
  IF _id IS NOT NULL AND COALESCE(_old_role, 'operador') <> 'gerente'
     AND _final_role = 'gerente' AND _authorizer_id = _id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'self_promotion');
  END IF;

  -- Não permite remover o último gerente ativo.
  IF _id IS NOT NULL AND _final_role = 'operador' AND _old_role = 'gerente'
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

  -- Auditoria na mesma transação: um evento, com quem estava no
  -- caixa e quem autorizou com PIN. Operador declarado que não é
  -- desta loja não vira autoria inventada.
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

REVOKE ALL ON FUNCTION public.pdv_upsert_operator_secure(uuid, uuid, text, text, text, text, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_upsert_operator_secure(uuid, uuid, text, text, text, text, uuid, text)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pdv_set_operator_active_secure(
  _store_id uuid,
  _id uuid,
  _active boolean,
  _manager_pin text DEFAULT NULL::text,
  _operator_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _role text;
  _name text;
  _was_active boolean;
  _verify jsonb;
  _authorizer_id uuid;
  _authorizer_name text;
  _operator_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _store_id AND s.owner_id = auth.uid()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  SELECT role, name, active INTO _role, _name, _was_active
    FROM public.pdv_operators
   WHERE id = _id AND store_id = _store_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'operator_not_found');
  END IF;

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

  IF _active = false AND _was_active = true AND _role = 'gerente'
     AND NOT EXISTS (SELECT 1 FROM public.pdv_operators
                      WHERE store_id = _store_id AND role = 'gerente'
                        AND active = true AND id <> _id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'last_manager');
  END IF;

  UPDATE public.pdv_operators
     SET active = _active, updated_at = now()
   WHERE id = _id AND store_id = _store_id;

  SELECT name INTO _operator_name FROM public.pdv_operators
   WHERE id = _operator_id AND store_id = _store_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, detail,
    reference_id, created_by
  ) VALUES (
    _store_id,
    CASE WHEN _active THEN 'operador_ativado' ELSE 'operador_desativado' END,
    CASE WHEN _operator_name IS NULL THEN NULL ELSE _operator_id END,
    _operator_name,
    _authorizer_id, _authorizer_name,
    left(_name || ' (' || _role || ')', 500),
    _id, auth.uid()
  );

  RETURN jsonb_build_object('ok', true, 'id', _id);
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_set_operator_active_secure(uuid, uuid, boolean, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_set_operator_active_secure(uuid, uuid, boolean, text, uuid)
  TO authenticated, service_role;

-- Fecha o caminho sem PIN para a sessão da loja. Sem este REVOKE,
-- quem está no terminal logado chamaria a RPC antiga direto e o PIN
-- voltaria a ser só barreira de tela.
REVOKE ALL ON FUNCTION public.pdv_upsert_operator(uuid, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pdv_set_operator_active(uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated;
