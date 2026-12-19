-- =====================================================================
-- PDV — Itens 1 e 2 do teste como operador comum (19/12/2026)
-- Permissão do operador comum + auditoria de eventos sensíveis.
--
-- NÃO APLICADA por este PR (banco free, aplicação é decisão do Renner).
-- O front já funciona sem ela (portões de PIN + auditoria das fontes
-- legadas). O que só vale DEPOIS de aplicar:
--   1. pdv_audit_events passa a gravar desconto acima do limite,
--      remover/limpar venda, PIN recusado, liberação de backoffice,
--      produto/preço/estoque/operador (triggers abaixo) — com
--      operador, autorizador, valor, motivo e referência;
--   2. sangria/suprimento passam a exigir PIN de gerente TAMBÉM no
--      servidor (qualquer valor) e a gravar o autorizador no
--      movimento. Aplicar só depois do front novo em produção, senão
--      cliente antigo sem PIN é recusado no movimento.
--
-- Rollback: DROP TABLE public.pdv_audit_events CASCADE; (leva RPC de
-- log e triggers) + restaurar pdv_record_movement da migration
-- 20261218180000 (bloco 6).
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.pdv_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN (
    'sangria', 'suprimento', 'desconto_acima_limite', 'remover_item',
    'limpar_venda', 'cancelar_venda', 'abrir_caixa', 'fechar_caixa',
    'alterar_preco', 'ajustar_estoque', 'produto_criado',
    'produto_editado', 'produto_excluido', 'operador_criado',
    'operador_editado', 'operador_desativado', 'operador_ativado',
    'pin_recusado', 'backoffice_liberado'
  )),
  operator_id uuid REFERENCES public.pdv_operators(id) ON DELETE SET NULL,
  operator_name text,
  authorized_by_operator_id uuid REFERENCES public.pdv_operators(id) ON DELETE SET NULL,
  authorized_by_name text,
  amount numeric,
  reason text,
  detail text,
  reference_id uuid,
  session_id uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pdv_audit_events_store_at
  ON public.pdv_audit_events (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pdv_audit_events_store_type
  ON public.pdv_audit_events (store_id, event_type, created_at DESC);

ALTER TABLE public.pdv_audit_events ENABLE ROW LEVEL SECURITY;

-- Leitura: dono da loja ou admin da plataforma. Escrita: nenhuma
-- policy — só RPC/triggers SECURITY DEFINER gravam.
DROP POLICY IF EXISTS "Store owners can read own pdv_audit_events"
  ON public.pdv_audit_events;
CREATE POLICY "Store owners can read own pdv_audit_events"
  ON public.pdv_audit_events FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.stores s
      WHERE s.id = store_id AND s.owner_id = (select auth.uid())
    )
    OR public.has_role((select auth.uid()), 'admin')
  );

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.pdv_audit_events FROM authenticated, anon, PUBLIC;

-- ── RPC de registro (front) ──────────────────────────────────────────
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
  v_id uuid;
BEGIN
  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'store_id é obrigatório';
  END IF;
  PERFORM public.pdv_assert_store_owner(v_store_id);

  IF v_event_type NOT IN (
    'sangria', 'suprimento', 'desconto_acima_limite', 'remover_item',
    'limpar_venda', 'cancelar_venda', 'abrir_caixa', 'fechar_caixa',
    'alterar_preco', 'ajustar_estoque', 'produto_criado',
    'produto_editado', 'produto_excluido', 'operador_criado',
    'operador_editado', 'operador_desativado', 'operador_ativado',
    'pin_recusado', 'backoffice_liberado'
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

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, reason,
    detail, reference_id, session_id, created_by
  ) VALUES (
    v_store_id, v_event_type, v_operator_id,
    left(NULLIF(_payload->>'operator_name', ''), 120),
    v_authorized_by,
    left(NULLIF(_payload->>'authorized_by_name', ''), 120),
    v_amount,
    left(NULLIF(_payload->>'reason', ''), 200),
    left(NULLIF(_payload->>'detail', ''), 500),
    NULLIF(_payload->>'reference_id', '')::uuid,
    NULLIF(_payload->>'session_id', '')::uuid,
    auth.uid()
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_log_audit_event(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_log_audit_event(jsonb)
  TO authenticated, service_role;

-- ── Sangria/suprimento sempre autorizados (corpo do bloco 6, editado) ──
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

  PERFORM public.pdv_assert_store_owner(v_store_id);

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
  IF v_amount IS NULL OR v_amount <= 0 OR v_amount > 1000000 THEN
    RAISE EXCEPTION 'invalid_amount: valor do movimento inválido';
  END IF;
  IF v_reason IS NOT NULL AND v_reason NOT IN
       ('troco_inicial','reforco_troco','deposito','cofre','despesa',
        'fornecedor','retirada_dono','outro') THEN
    RAISE EXCEPTION 'invalid_reason_category: motivo do movimento inválido';
  END IF;
  -- Bloco 6 M1: operador do movimento precisa existir nesta loja.
  IF v_operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
     WHERE id = v_operator_id AND store_id = v_store_id AND active IS NOT FALSE
  ) THEN
    RAISE EXCEPTION 'invalid_operator: operador não pertence a esta loja ou está inativo';
  END IF;

  SELECT (status = 'open'), store_id INTO v_session_open, v_session_store
    FROM public.pdv_sessions WHERE id = v_session_id;
  IF v_session_open IS NOT TRUE THEN
    RAISE EXCEPTION 'Sessão de PDV não está aberta';
  END IF;
  IF v_session_store IS DISTINCT FROM v_store_id THEN
    RAISE EXCEPTION 'Sessão não pertence à loja';
  END IF;

  -- Item 1 (19/12/2026): sangria E suprimento sempre com PIN de
  -- gerente, qualquer valor. Antes só sangria acima do limite pedia
  -- PIN — a sangria de R$ 30 passava só com motivo, sem autorizador
  -- gravado, e sumia da auditoria. O autorizador passa a ser gravado
  -- em authorized_by_operator_id em todo movimento.
  IF v_manager_pin IS NULL THEN
    RAISE EXCEPTION 'manager_pin_required: % exige PIN de gerente', v_type;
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

  -- Bloco 6 M1: sangria nao passa do saldo da gaveta do turno
  -- (999.999 com PIN passava e o fechamento nascia impossivel).
  IF v_type = 'sangria'
     AND v_amount > public.pdv_drawer_balance(v_session_id, v_store_id) THEN
    RAISE EXCEPTION 'insufficient_drawer_balance: sangria maior que o saldo da gaveta (R$ %)',
      public.pdv_drawer_balance(v_session_id, v_store_id);
  END IF;

  INSERT INTO public.pdv_movements (
    session_id, store_id, type, amount, description,
    reason_category, operator_id, authorized_by_operator_id,
    created_by, client_uuid
  ) VALUES (
    v_session_id, v_store_id, v_type, v_amount, left(v_description, 500),
    v_reason, v_operator_id, v_manager_id,
    auth.uid(), v_client_uuid
  )
  ON CONFLICT (client_uuid) WHERE client_uuid IS NOT NULL DO NOTHING
  RETURNING id INTO v_movement_id;

  -- Item 2: evento sensível na mesma transação (referência = movimento;
  -- a tela deduplica contra a fonte legada pdv_movements).
  IF v_movement_id IS NOT NULL THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, authorized_by_operator_id,
      authorized_by_name, amount, reason, detail, reference_id, session_id,
      created_by
    ) VALUES (
      v_store_id, v_type, v_operator_id, v_manager_id,
      v_manager->>'operator_name', v_amount, v_reason,
      left(v_description, 500), v_movement_id, v_session_id, auth.uid()
    );
  END IF;

  IF v_movement_id IS NULL AND v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_movement_id
      FROM public.pdv_movements
      WHERE client_uuid = v_client_uuid AND store_id = v_store_id
      LIMIT 1;
    RETURN jsonb_build_object('movement_id', v_movement_id, 'idempotent', true);
  END IF;

  RETURN jsonb_build_object('movement_id', v_movement_id, 'idempotent', false);
END;
$function$
;


REVOKE ALL ON FUNCTION public.pdv_record_movement(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_record_movement(jsonb)
  TO authenticated, service_role;

-- ── Triggers de cadastro: produto/preço, estoque, operador ──────────
-- O backoffice só abre com PIN de gerente (front); o trigger registra
-- O QUE mudou mesmo se a escrita vier de outra tela do painel. Falha
-- de auditoria nunca derruba a escrita original (EXCEPTION engolida).
-- Operador/autorizador ficam nulos aqui: a liberação do backoffice é
-- registrada à parte (backoffice_liberado) com o nome do gerente.

CREATE OR REPLACE FUNCTION public.pdv_audit_product_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_old jsonb := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  v_new jsonb := CASE WHEN TG_OP = 'DELETE' THEN '{}'::jsonb ELSE to_jsonb(NEW) END;
  v_store uuid := NULLIF(COALESCE(v_new->>'store_id', v_old->>'store_id'), '')::uuid;
  v_name text := COALESCE(v_new->>'name', v_old->>'name', 'Produto');
  v_type text;
  v_detail text;
  v_amount numeric;
BEGIN
  IF v_store IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      v_type := 'produto_criado';
      v_detail := v_name;
      v_amount := NULLIF(v_new->>'price', '')::numeric;
    ELSIF TG_OP = 'DELETE' THEN
      v_type := 'produto_excluido';
      v_detail := v_name;
      v_amount := NULLIF(v_old->>'price', '')::numeric;
    ELSIF (v_old->>'price') IS DISTINCT FROM (v_new->>'price')
       OR (v_old->>'promo_price') IS DISTINCT FROM (v_new->>'promo_price') THEN
      v_type := 'alterar_preco';
      v_detail := format('%s: preço %s -> %s%s', v_name,
        COALESCE(v_old->>'price', '—'), COALESCE(v_new->>'price', '—'),
        CASE WHEN (v_old->>'promo_price') IS DISTINCT FROM (v_new->>'promo_price')
          THEN format(' · promoção %s -> %s',
            COALESCE(v_old->>'promo_price', '—'),
            COALESCE(v_new->>'promo_price', '—'))
          ELSE '' END);
      v_amount := NULLIF(v_new->>'price', '')::numeric;
    ELSIF (v_old->>'name') IS DISTINCT FROM (v_new->>'name')
       OR (v_old->>'is_available') IS DISTINCT FROM (v_new->>'is_available')
       OR (v_old->>'barcode') IS DISTINCT FROM (v_new->>'barcode')
       OR (v_old->>'internal_code') IS DISTINCT FROM (v_new->>'internal_code') THEN
      v_type := 'produto_editado';
      v_detail := v_name;
      v_amount := NULLIF(v_new->>'price', '')::numeric;
    ELSE
      RETURN NEW;
    END IF;

    INSERT INTO public.pdv_audit_events (
      store_id, event_type, amount, detail, reference_id, created_by
    ) VALUES (
      v_store, v_type, v_amount, left(v_detail, 500),
      NULLIF(COALESCE(v_new->>'id', v_old->>'id'), '')::uuid, auth.uid()
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN COALESCE(NEW, OLD);
END;
$function$;

DROP TRIGGER IF EXISTS trg_pdv_audit_product ON public.products;
CREATE TRIGGER trg_pdv_audit_product
  AFTER INSERT OR UPDATE OR DELETE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.pdv_audit_product_change();

CREATE OR REPLACE FUNCTION public.pdv_audit_stock_movement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_store uuid;
  v_name text;
BEGIN
  -- Baixa por venda é rotina, não ajuste sensível.
  IF NEW.type = 'sale' THEN
    RETURN NEW;
  END IF;
  BEGIN
    SELECT store_id, name INTO v_store, v_name
    FROM public.products WHERE id = NEW.product_id;
    IF v_store IS NOT NULL THEN
      INSERT INTO public.pdv_audit_events (
        store_id, event_type, amount, reason, detail, reference_id,
        created_by
      ) VALUES (
        v_store, 'ajustar_estoque', NEW.quantity, NEW.reason,
        left(format('%s: %s %s (saldo %s)',
          COALESCE(v_name, 'Produto'), NEW.type, NEW.quantity,
          NEW.balance_after), 500),
        NEW.product_id, auth.uid()
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_pdv_audit_stock ON public.product_stock_movements;
CREATE TRIGGER trg_pdv_audit_stock
  AFTER INSERT ON public.product_stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.pdv_audit_stock_movement();

CREATE OR REPLACE FUNCTION public.pdv_audit_operator_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_type text;
  v_detail text;
BEGIN
  BEGIN
    IF TG_OP = 'INSERT' THEN
      v_type := 'operador_criado';
      v_detail := format('%s (%s)', NEW.name, NEW.role);
    ELSIF OLD.active IS DISTINCT FROM NEW.active THEN
      v_type := CASE WHEN NEW.active THEN 'operador_ativado'
                     ELSE 'operador_desativado' END;
      v_detail := format('%s (%s)', NEW.name, NEW.role);
    ELSIF OLD.name IS DISTINCT FROM NEW.name
       OR OLD.role IS DISTINCT FROM NEW.role
       OR OLD.pin_hash IS DISTINCT FROM NEW.pin_hash THEN
      v_type := 'operador_editado';
      v_detail := format('%s (%s)%s', NEW.name, NEW.role,
        CASE WHEN OLD.pin_hash IS DISTINCT FROM NEW.pin_hash
          THEN ' · PIN trocado' ELSE '' END);
    ELSE
      RETURN NEW;
    END IF;

    INSERT INTO public.pdv_audit_events (
      store_id, event_type, detail, reference_id, created_by
    ) VALUES (
      NEW.store_id, v_type, left(v_detail, 500), NEW.id, auth.uid()
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_pdv_audit_operator ON public.pdv_operators;
CREATE TRIGGER trg_pdv_audit_operator
  AFTER INSERT OR UPDATE ON public.pdv_operators
  FOR EACH ROW EXECUTE FUNCTION public.pdv_audit_operator_change();
