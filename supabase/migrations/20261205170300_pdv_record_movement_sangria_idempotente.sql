-- ============================================================================
-- Fase 2 item 2.2 (A2, F9) — sangria/suprimento idempotente com PIN de
-- gerente verificado no servidor.
--
-- DRAFT — NAO APLICAR sem o banco voltar (Supabase pausado desde 03/12).
-- Prova ao vivo fica para a Fase 5.
--
-- O que muda:
--   1) `pdv_movements.client_uuid` (novo) + UNIQUE INDEX parcial — duplo
--      clique / retry do mesmo gesto cria 1 movimento só.
--   2) RPC `pdv_record_movement(_payload jsonb)` (SECURITY DEFINER):
--      - `pdv_assert_store_owner` (só o dono da loja);
--      - a sessão precisa estar aberta E pertencer à loja (antes, o insert
--        direto aceitava sessão fechada);
--      - `type` só 'sangria' | 'suprimento'; `amount` > 0 (reforça o CHECK
--        `pdv_movements_amount_positive`);
--      - sangria acima do limite exige PIN de gerente verificado NO SERVIDOR,
--        via a RPC `pdv_verify_manager_pin` (a mesma do diálogo de login; o
--        `operator_id` devolvido vira `authorized_by_operator_id` — nunca o
--        id que o front declara);
--      - limite lido no servidor com a mesma cascata do front:
--        `stores.settings.pdv_sangria_manager_limit` > global
--        (`admin_settings.pdv_sangria_manager_limit`) > R$ 200;
--      - replay do mesmo `client_uuid` devolve o movimento existente
--        (`idempotent: true`) sem inserir de novo; corrida simultânea é
--        absorvida pelo `ON CONFLICT ... DO NOTHING` do índice único.
--   3) Colunas que o front já insere hoje (`operator_id`,
--      `reason_category`, `authorized_by_operator_id`) passam a ser
--      garantidas com `ADD COLUMN IF NOT EXISTS` (a RPC insere nelas).
--
-- Dependência: `pdv_verify_manager_pin(_store_id uuid, _pin text)` precisa
-- existir (RPC viva, usada pelo diálogo de login; corpo fora do repo — P1
-- da auditoria). O retorno é lido via `to_jsonb`, que cobre jsonb ou
-- registro ({ok, operator_id, operator_name, error}).
--
-- Grants: só `authenticated` + `service_role` (sem `anon` — ver F8).
-- ============================================================================

ALTER TABLE public.pdv_movements
  ADD COLUMN IF NOT EXISTS client_uuid uuid,
  ADD COLUMN IF NOT EXISTS operator_id uuid,
  ADD COLUMN IF NOT EXISTS reason_category text,
  ADD COLUMN IF NOT EXISTS authorized_by_operator_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS pdv_movements_client_uuid_unique
  ON public.pdv_movements (client_uuid)
  WHERE client_uuid IS NOT NULL;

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
  -- Idempotência: replay do mesmo client_uuid devolve o movimento existente.
  IF v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_existing_id
      FROM public.pdv_movements WHERE client_uuid = v_client_uuid LIMIT 1;
    IF v_existing_id IS NOT NULL THEN
      RETURN jsonb_build_object('movement_id', v_existing_id, 'idempotent', true);
    END IF;
  END IF;

  IF v_store_id IS NULL OR v_session_id IS NULL THEN
    RAISE EXCEPTION 'store_id e session_id são obrigatórios';
  END IF;
  IF v_type NOT IN ('sangria', 'suprimento') THEN
    RAISE EXCEPTION 'type inválido: %', v_type;
  END IF;
  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'amount deve ser maior que zero';
  END IF;

  -- Só o dono da loja (padrão pdv_assert_store_owner, usado por pdv_close_tab).
  PERFORM public.pdv_assert_store_owner(v_store_id);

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
    -- Limite: loja (stores.settings) > global (admin_settings) > R$ 200.
    -- Leitura defensiva: valor inválido em settings cai para o default.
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
      -- PIN verificado NO SERVIDOR pela mesma RPC do diálogo de login.
      SELECT to_jsonb(public.pdv_verify_manager_pin(v_store_id, v_manager_pin)) INTO v_manager;
      IF NOT COALESCE((v_manager->>'ok')::boolean, false) THEN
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

  -- Corrida: o CONFLICT absorveu o insert — busca o movimento existente.
  IF v_movement_id IS NULL AND v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_movement_id
      FROM public.pdv_movements WHERE client_uuid = v_client_uuid LIMIT 1;
    RETURN jsonb_build_object('movement_id', v_movement_id, 'idempotent', true);
  END IF;

  RETURN jsonb_build_object('movement_id', v_movement_id, 'idempotent', false);
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_record_movement(jsonb) FROM PUBLIC;
-- Item 4 (18/12): os default privileges do Supabase concedem EXECUTE a
-- anon na criacao; REVOKE FROM PUBLIC nao remove esse grant explicito.
REVOKE EXECUTE ON FUNCTION public.pdv_record_movement(jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_record_movement(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_record_movement(jsonb) TO service_role;
