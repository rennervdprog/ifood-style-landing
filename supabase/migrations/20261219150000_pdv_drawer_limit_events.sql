-- ============================================================================
-- Item 7 (19/12/2026) — teto de gaveta: registro de alertas, bloqueios e
-- liberações do gerente para a Auditoria do PDV.
--
-- DRAFT — NAO APLICAR sem a palavra do Renner (banco free throttled).
-- O front ja e tolerante: sem esta migration, o alerta e o bloqueio de
-- venda em dinheiro funcionam (derivados do saldo esperado da gaveta) e
-- a liberacao do gerente vale na pagina; so o REGISTRO na Auditoria e a
-- liberacao sobreviver a reload dependem desta migration.
--
-- A CONFIG do teto nao precisa de migration: mora em
-- stores.settings.pdv_drawer_limit (jsonb existente, mesmo padrao de
-- pdv_sangria_manager_limit). null/ausente = desligado.
--
-- O que cria:
--   1) pdv_drawer_events — um registro por episodio: alerta_teto
--      (gaveta passou do teto), bloqueio_dinheiro (passou de 2x o teto)
--      e liberacao_gerente (gerente liberou venda em dinheiro com PIN).
--      Sangria em si continua em pdv_movements (com authorized_by quando
--      o PIN foi exigido) — sem duplicar o mecanismo existente.
--   2) RPC pdv_record_drawer_event(_payload jsonb) SECURITY DEFINER:
--      - pdv_assert_store_owner (so a conta da loja);
--      - sessao precisa pertencer a loja;
--      - liberacao_gerente exige PIN de gerente verificado NO SERVIDOR
--        (pdv_verify_manager_pin; o operator_id devolvido vira
--        authorized_by_operator_id — nunca o id que o front declara);
--      - saldo da gaveta e teto sao lidos NO SERVIDOR
--        (pdv_drawer_balance + stores.settings), nao do payload;
--      - alerta/bloqueio deduplicados por episodio: um registro por
--        tipo desde a ultima sangria do turno (dois terminais cruzando
--        o teto ao mesmo tempo nao duplicam o evento).
--   3) RLS: leitura so do dono da loja (padrao pdv_movements pos-bloco
--      1/2); escrita direta revogada — so pela RPC.
--
-- Dependencias (ja vivas): pdv_assert_store_owner,
-- pdv_verify_manager_pin, pdv_drawer_balance (bloco 6, 18/12).
-- Grants: so authenticated + service_role (sem anon — ver F8).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.pdv_drawer_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  session_id uuid NOT NULL REFERENCES public.pdv_sessions(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('alerta_teto', 'bloqueio_dinheiro', 'liberacao_gerente')),
  drawer_balance numeric NOT NULL,
  drawer_limit numeric NOT NULL,
  operator_id uuid,
  authorized_by_operator_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid
);

CREATE INDEX IF NOT EXISTS pdv_drawer_events_store_idx
  ON public.pdv_drawer_events (store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS pdv_drawer_events_session_idx
  ON public.pdv_drawer_events (session_id, kind, created_at DESC);

ALTER TABLE public.pdv_drawer_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Store owners can read own pdv_drawer_events"
  ON public.pdv_drawer_events;
CREATE POLICY "Store owners can read own pdv_drawer_events"
  ON public.pdv_drawer_events FOR SELECT TO authenticated
  USING ((store_id IN (SELECT stores.id FROM public.stores
                        WHERE stores.owner_id = (SELECT auth.uid())))
         OR has_role((SELECT auth.uid()), 'admin'::app_role));

-- Sem escrita direta (padrao pos-bloco 1/2): so a RPC abaixo insere.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.pdv_drawer_events FROM authenticated, anon, PUBLIC;
REVOKE SELECT ON public.pdv_drawer_events FROM anon, PUBLIC;
GRANT SELECT ON public.pdv_drawer_events TO authenticated;

CREATE OR REPLACE FUNCTION public.pdv_record_drawer_event(_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id    uuid := (_payload->>'store_id')::uuid;
  v_session_id  uuid := (_payload->>'session_id')::uuid;
  v_kind        text := _payload->>'kind';
  v_operator_id uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_manager_pin text := NULLIF(_payload->>'manager_pin', '');
  v_session_store uuid;
  v_balance     numeric;
  v_limit       numeric;
  v_manager     jsonb;
  v_manager_id  uuid;
  v_existing_id uuid;
  v_event_id    uuid;
  v_last_sangria timestamptz;
BEGIN
  IF v_store_id IS NULL OR v_session_id IS NULL THEN
    RAISE EXCEPTION 'store_id e session_id sao obrigatorios';
  END IF;
  IF v_kind NOT IN ('alerta_teto', 'bloqueio_dinheiro', 'liberacao_gerente') THEN
    RAISE EXCEPTION 'kind invalido: %', v_kind;
  END IF;

  PERFORM public.pdv_assert_store_owner(v_store_id);

  SELECT store_id INTO v_session_store
    FROM public.pdv_sessions WHERE id = v_session_id;
  IF v_session_store IS DISTINCT FROM v_store_id THEN
    RAISE EXCEPTION 'Sessao nao pertence a loja';
  END IF;

  -- Saldo e teto do servidor (payload e so referencia do front).
  v_balance := public.pdv_drawer_balance(v_session_id, v_store_id);
  BEGIN
    SELECT (settings->>'pdv_drawer_limit')::numeric
      INTO v_limit FROM public.stores WHERE id = v_store_id;
  EXCEPTION WHEN OTHERS THEN
    v_limit := NULL;
  END;
  IF v_limit IS NULL OR v_limit <= 0 THEN
    v_limit := NULLIF((_payload->>'drawer_limit')::numeric, 0);
  END IF;
  IF v_limit IS NULL THEN
    RAISE EXCEPTION 'drawer_limit nao configurado';
  END IF;

  -- Liberacao exige PIN de gerente verificado no servidor.
  IF v_kind = 'liberacao_gerente' THEN
    IF v_manager_pin IS NULL THEN
      RAISE EXCEPTION 'manager_pin_required: liberacao exige PIN de gerente';
    END IF;
    SELECT to_jsonb(public.pdv_verify_manager_pin(v_store_id, v_manager_pin))
      INTO v_manager;
    IF NOT COALESCE((v_manager->>'ok')::boolean, false) THEN
      RAISE EXCEPTION 'manager_pin_invalid';
    END IF;
    v_manager_id := (v_manager->>'operator_id')::uuid;
  END IF;

  -- Dedupe de alerta/bloqueio por episodio (desde a ultima sangria).
  IF v_kind IN ('alerta_teto', 'bloqueio_dinheiro') THEN
    SELECT MAX(created_at) INTO v_last_sangria
      FROM public.pdv_movements
     WHERE session_id = v_session_id AND type = 'sangria';
    SELECT id INTO v_existing_id
      FROM public.pdv_drawer_events
     WHERE session_id = v_session_id
       AND kind = v_kind
       AND (v_last_sangria IS NULL OR created_at > v_last_sangria)
     ORDER BY created_at DESC
     LIMIT 1;
    IF v_existing_id IS NOT NULL THEN
      RETURN jsonb_build_object('event_id', v_existing_id, 'idempotent', true);
    END IF;
  END IF;

  INSERT INTO public.pdv_drawer_events (
    store_id, session_id, kind, drawer_balance, drawer_limit,
    operator_id, authorized_by_operator_id, created_by
  ) VALUES (
    v_store_id, v_session_id, v_kind, v_balance, v_limit,
    v_operator_id, v_manager_id, auth.uid()
  )
  RETURNING id INTO v_event_id;

  RETURN jsonb_build_object('event_id', v_event_id, 'idempotent', false);
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_record_drawer_event(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_record_drawer_event(jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_record_drawer_event(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_record_drawer_event(jsonb) TO service_role;
