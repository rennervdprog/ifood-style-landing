-- =====================================================================
-- PDV — ajustes do reteste de 19/12/2026 (itens 2, 3 e 6)
--
-- NÃO APLICADA pelo merge. O front deste PR funciona sem ela:
--   - limite de desconto e teto de gaveta salvam pelo caminho direto
--     antigo, com aviso honesto na tela, enquanto as RPCs abaixo não
--     existem;
--   - o servidor continua exigindo PIN de gerente em desconto acima
--     de 10% (regra atual) até esta migration ser aplicada — baixar
--     ou subir o limite em Configurações só passa a valer no servidor
--     depois dela.
-- Aplicação é palavra separada do Renner, DEPOIS do front em produção.
-- Depende de 20261219140000 (pdv_audit_events + pdv_log_audit_event),
-- já aplicada em 19/12/2026.
--
-- Conteúdo:
--   1) Item 3: backfill products.price = price_per_kg nos produtos
--      por peso que nasceram com price 0 pelo diálogo do PDV
--      (apareciam R$ 0,00 em Mais vendidos/Estoque).
--   2) Itens 2+6: novos event_types de auditoria
--      (limite_desconto_alterado, teto_gaveta_alterado) no CHECK e
--      na whitelist de pdv_log_audit_event.
--   3) Itens 2+6: chaves pdv_discount_manager_limit_pct e
--      pdv_drawer_limit entram no guard de colunas protegidas —
--      mudam só pelas RPCs abaixo, com PIN de gerente (mesmo padrão
--      de pdv_sangria_manager_limit). Salvar o painel com spread das
--      settings atuais (valor inalterado) continua passando.
--   4) Item 2: pdv_assert_discount_manager_pin lê o limite da loja
--      (stores.settings.pdv_discount_manager_limit_pct, ausente ou
--      inválido = 10, o padrão de sempre) e
--      pdv_set_discount_limit grava com PIN + auditoria.
--   5) Item 6: pdv_set_drawer_limit grava o teto com PIN + auditoria
--      (bootstrap sem gerente: só o dono, mesma regra do limite de
--      sangria).
--
-- Rollback: restaurar pdv_assert_discount_manager_pin,
-- guard_store_protected_columns e pdv_log_audit_event das migrations
-- 20261218150000/20261218160000/20261219140000; DROP FUNCTION
-- pdv_set_discount_limit, pdv_set_drawer_limit; o backfill de price
-- não tem rollback (price 0 em produto por peso era o defeito).
-- =====================================================================

-- ── 1) Item 3: backfill do preço espelho dos produtos por peso ──────
UPDATE public.products
   SET price = price_per_kg
 WHERE sold_by_weight
   AND (price IS NULL OR price = 0)
   AND price_per_kg > 0;

-- ── 2) Novos event_types no CHECK de pdv_audit_events ───────────────
DO $do$
DECLARE
  v_con text;
BEGIN
  FOR v_con IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.pdv_audit_events'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%event_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.pdv_audit_events DROP CONSTRAINT %I', v_con);
  END LOOP;
END
$do$;

ALTER TABLE public.pdv_audit_events
  ADD CONSTRAINT pdv_audit_events_event_type_check CHECK (event_type IN (
    'sangria', 'suprimento', 'desconto_acima_limite', 'remover_item',
    'limpar_venda', 'cancelar_venda', 'abrir_caixa', 'fechar_caixa',
    'alterar_preco', 'ajustar_estoque', 'produto_criado',
    'produto_editado', 'produto_excluido', 'operador_criado',
    'operador_editado', 'operador_desativado', 'operador_ativado',
    'pin_recusado', 'backoffice_liberado',
    'barcode_link', 'barcode_change',
    'limite_desconto_alterado', 'teto_gaveta_alterado'
  ));

-- Whitelist da RPC de registro (corpo de 20261219140000 + 2 tipos).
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
    'pin_recusado', 'backoffice_liberado',
    'barcode_link', 'barcode_change',
    'limite_desconto_alterado', 'teto_gaveta_alterado'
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
    detail, reference_id, session_id, metadata, created_by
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
    COALESCE(_payload->'metadata', '{}'::jsonb),
    auth.uid()
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_log_audit_event(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_log_audit_event(jsonb)
  TO authenticated, service_role;

-- ── 3) Guard: chaves novas protegidas (corpo de 20261218160000) ─────
CREATE OR REPLACE FUNCTION public.guard_store_protected_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_changed text[] := '{}';
  v_key text;
BEGIN
  -- Só escrita direta via API (PostgREST) de quem não é admin da
  -- plataforma. RPC security definer roda como postgres; edge/cron
  -- como service_role; SQL direto como postgres — todos passam.
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF public.is_platform_admin(auth.uid()) THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id THEN v_changed := array_append(v_changed, 'id'); END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN v_changed := array_append(v_changed, 'owner_id'); END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN v_changed := array_append(v_changed, 'status'); END IF;
  IF NEW.legacy_pdv IS DISTINCT FROM OLD.legacy_pdv THEN v_changed := array_append(v_changed, 'legacy_pdv'); END IF;
  IF NEW.is_test IS DISTINCT FROM OLD.is_test THEN v_changed := array_append(v_changed, 'is_test'); END IF;
  IF NEW.plan_type IS DISTINCT FROM OLD.plan_type THEN v_changed := array_append(v_changed, 'plan_type'); END IF;
  IF NEW.commission_rate IS DISTINCT FROM OLD.commission_rate THEN v_changed := array_append(v_changed, 'commission_rate'); END IF;
  IF NEW.rating IS DISTINCT FROM OLD.rating THEN v_changed := array_append(v_changed, 'rating'); END IF;
  IF NEW.is_matriz IS DISTINCT FROM OLD.is_matriz THEN v_changed := array_append(v_changed, 'is_matriz'); END IF;
  IF NEW.network_id IS DISTINCT FROM OLD.network_id THEN v_changed := array_append(v_changed, 'network_id'); END IF;
  IF NEW.is_draft IS DISTINCT FROM OLD.is_draft THEN v_changed := array_append(v_changed, 'is_draft'); END IF;
  IF NEW.probation_until IS DISTINCT FROM OLD.probation_until THEN v_changed := array_append(v_changed, 'probation_until'); END IF;
  IF NEW.app_enabled IS DISTINCT FROM OLD.app_enabled THEN v_changed := array_append(v_changed, 'app_enabled'); END IF;
  IF NEW.app_subscribed IS DISTINCT FROM OLD.app_subscribed THEN v_changed := array_append(v_changed, 'app_subscribed'); END IF;
  IF NEW.asaas_account_id IS DISTINCT FROM OLD.asaas_account_id THEN v_changed := array_append(v_changed, 'asaas_account_id'); END IF;
  IF NEW.asaas_wallet_id IS DISTINCT FROM OLD.asaas_wallet_id THEN v_changed := array_append(v_changed, 'asaas_wallet_id'); END IF;
  IF NEW.asaas_subaccount_api_key IS DISTINCT FROM OLD.asaas_subaccount_api_key THEN v_changed := array_append(v_changed, 'asaas_subaccount_api_key'); END IF;
  IF NEW.asaas_pix_key IS DISTINCT FROM OLD.asaas_pix_key THEN v_changed := array_append(v_changed, 'asaas_pix_key'); END IF;
  IF NEW.asaas_pix_key_type IS DISTINCT FROM OLD.asaas_pix_key_type THEN v_changed := array_append(v_changed, 'asaas_pix_key_type'); END IF;
  IF NEW.driver_pin_autofill IS DISTINCT FROM OLD.driver_pin_autofill THEN v_changed := array_append(v_changed, 'driver_pin_autofill'); END IF;
  IF NEW.partial_lock_status IS DISTINCT FROM OLD.partial_lock_status THEN v_changed := array_append(v_changed, 'partial_lock_status'); END IF;
  IF NEW.partial_lock_notified_at IS DISTINCT FROM OLD.partial_lock_notified_at THEN v_changed := array_append(v_changed, 'partial_lock_notified_at'); END IF;
  IF NEW.partial_lock_deadline IS DISTINCT FROM OLD.partial_lock_deadline THEN v_changed := array_append(v_changed, 'partial_lock_deadline'); END IF;
  IF NEW.cnpj_cpf IS DISTINCT FROM OLD.cnpj_cpf THEN v_changed := array_append(v_changed, 'cnpj_cpf'); END IF;
  IF NEW.store_type IS DISTINCT FROM OLD.store_type THEN v_changed := array_append(v_changed, 'store_type'); END IF;
  IF NEW.referred_by_reseller_id IS DISTINCT FROM OLD.referred_by_reseller_id THEN v_changed := array_append(v_changed, 'referred_by_reseller_id'); END IF;
  IF NEW.reseller_locked_at IS DISTINCT FROM OLD.reseller_locked_at THEN v_changed := array_append(v_changed, 'reseller_locked_at'); END IF;
  IF NEW.billing_blocked_at IS DISTINCT FROM OLD.billing_blocked_at THEN v_changed := array_append(v_changed, 'billing_blocked_at'); END IF;
  IF NEW.billing_block_reason IS DISTINCT FROM OLD.billing_block_reason THEN v_changed := array_append(v_changed, 'billing_block_reason'); END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN v_changed := array_append(v_changed, 'created_at'); END IF;

  -- Chaves sensíveis de settings: limite de PIN da sangria (legado,
  -- muda só pela RPC pdv_set_sangria_limit), limite de desconto sem
  -- PIN e teto de gaveta (mudam só pelas RPCs pdv_set_discount_limit
  -- / pdv_set_drawer_limit, com PIN de gerente) e versão do token do
  -- KDS. Comparação por chave: salvar o painel com spread das
  -- settings atuais (valor inalterado) continua passando.
  FOREACH v_key IN ARRAY ARRAY[
    'pdv_sangria_manager_limit', 'kds_token_version',
    'pdv_discount_manager_limit_pct', 'pdv_drawer_limit'
  ] LOOP
    IF (NEW.settings -> v_key) IS DISTINCT FROM (OLD.settings -> v_key) THEN
      v_changed := array_append(v_changed, 'settings.' || v_key);
    END IF;
  END LOOP;

  IF array_length(v_changed, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'store_protected_columns: % não pode ser alterado direto na tabela; fale com o suporte da plataforma',
      array_to_string(v_changed, ', ')
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

-- ── 4) Item 2: assert de desconto lê o limite da loja ───────────────
-- Corpo de 20261218150000 com o 10% fixo trocado pela leitura de
-- stores.settings.pdv_discount_manager_limit_pct (ausente/inválido
-- = 10). Mesma tolerância de 1 centavo, mesmos códigos de erro.
CREATE OR REPLACE FUNCTION public.pdv_assert_discount_manager_pin(
  _store_id uuid, _subtotal numeric, _discount numeric, _manager_pin text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_manager jsonb;
  v_limit_pct numeric;
  v_limit_label text;
BEGIN
  BEGIN
    SELECT (settings->>'pdv_discount_manager_limit_pct')::numeric
      INTO v_limit_pct
      FROM public.stores
     WHERE id = _store_id;
  EXCEPTION WHEN OTHERS THEN
    v_limit_pct := NULL;
  END;
  IF v_limit_pct IS NULL OR v_limit_pct < 0 OR v_limit_pct > 100 THEN
    v_limit_pct := 10;
  END IF;

  -- Tolerância de 1 centavo para arredondamento do percentual na tela.
  IF COALESCE(_discount, 0) <= COALESCE(_subtotal, 0) * (v_limit_pct / 100) + 0.01 THEN
    RETURN;
  END IF;
  IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
    v_limit_label := CASE
      WHEN v_limit_pct = trunc(v_limit_pct) THEN trunc(v_limit_pct)::bigint::text
      ELSE replace(v_limit_pct::text, '.', ',')
    END;
    RAISE EXCEPTION 'manager_pin_required: desconto acima de %%% exige PIN de gerente',
      v_limit_label;
  END IF;
  SELECT to_jsonb(public.pdv_verify_manager_pin(_store_id, _manager_pin)) INTO v_manager;
  IF NOT COALESCE((v_manager->>'ok')::boolean, false) THEN
    IF v_manager->>'error' = 'pin_locked' THEN
      RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos',
        COALESCE(v_manager->>'retry_after_seconds', '900');
    END IF;
    RAISE EXCEPTION 'manager_pin_invalid';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_assert_discount_manager_pin(uuid, numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_assert_discount_manager_pin(uuid, numeric, numeric, text) TO authenticated, service_role;

-- Limite de desconto: única via do dono, com PIN de gerente quando já
-- existe gerente ativo (bootstrap sem gerente: só o dono). Espelho de
-- pdv_set_sangria_limit (20261218150000) + evento na Auditoria.
CREATE OR REPLACE FUNCTION public.pdv_set_discount_limit(
  _store_id uuid, _limit_pct numeric, _manager_pin text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_manager jsonb;
  v_manager_id uuid;
  v_manager_name text;
  v_old_pct numeric;
  v_old_label text;
  v_new_label text;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  IF _limit_pct IS NOT NULL AND (_limit_pct < 0 OR _limit_pct > 100) THEN
    RAISE EXCEPTION 'invalid_limit: limite de desconto fora do intervalo (0 a 100)';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pdv_operators
             WHERE store_id = _store_id AND active AND role = 'gerente') THEN
    IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
      RAISE EXCEPTION 'manager_pin_required: alterar o limite de desconto exige PIN de gerente';
    END IF;
    SELECT to_jsonb(public.pdv_verify_manager_pin(_store_id, _manager_pin)) INTO v_manager;
    IF NOT COALESCE((v_manager->>'ok')::boolean, false) THEN
      IF v_manager->>'error' = 'pin_locked' THEN
        RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos',
          COALESCE(v_manager->>'retry_after_seconds', '900');
      END IF;
      RAISE EXCEPTION 'manager_pin_invalid';
    END IF;
    v_manager_id := NULLIF(v_manager->>'operator_id', '')::uuid;
    SELECT name INTO v_manager_name
      FROM public.pdv_operators WHERE id = v_manager_id;
  END IF;

  BEGIN
    SELECT (settings->>'pdv_discount_manager_limit_pct')::numeric
      INTO v_old_pct FROM public.stores WHERE id = _store_id;
  EXCEPTION WHEN OTHERS THEN
    v_old_pct := NULL;
  END;
  IF v_old_pct IS NULL OR v_old_pct < 0 OR v_old_pct > 100 THEN
    v_old_pct := 10;
  END IF;

  UPDATE public.stores
     SET settings = CASE WHEN _limit_pct IS NULL
                         THEN COALESCE(settings, '{}'::jsonb) - 'pdv_discount_manager_limit_pct'
                         ELSE COALESCE(settings, '{}'::jsonb)
                              || jsonb_build_object('pdv_discount_manager_limit_pct', _limit_pct)
                    END
   WHERE id = _store_id;

  v_old_label := CASE WHEN v_old_pct = trunc(v_old_pct)
                      THEN trunc(v_old_pct)::bigint::text
                      ELSE replace(v_old_pct::text, '.', ',') END;
  v_new_label := CASE WHEN _limit_pct IS NULL THEN '10 (padrão)'
                      WHEN _limit_pct = trunc(_limit_pct)
                      THEN trunc(_limit_pct)::bigint::text
                      ELSE replace(_limit_pct::text, '.', ',') END;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, authorized_by_operator_id, authorized_by_name,
    amount, detail, metadata, created_by
  ) VALUES (
    _store_id, 'limite_desconto_alterado', v_manager_id, v_manager_name,
    _limit_pct,
    format('Limite de desconto sem PIN: %s%% → %s%%', v_old_label, v_new_label),
    jsonb_build_object('old_limit_pct', v_old_pct, 'new_limit_pct', _limit_pct),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true, 'limit_pct', _limit_pct, 'previous_limit_pct', v_old_pct);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_set_discount_limit(uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_set_discount_limit(uuid, numeric, text) TO authenticated, service_role;

-- ── 5) Item 6: teto de gaveta pela RPC, com PIN + auditoria ─────────
-- Espelho de pdv_set_sangria_limit: dono + PIN de gerente quando já
-- existe gerente ativo (bootstrap sem gerente: só o dono).
-- _limit NULL = desligar o teto.
CREATE OR REPLACE FUNCTION public.pdv_set_drawer_limit(
  _store_id uuid, _limit numeric, _manager_pin text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_manager jsonb;
  v_manager_id uuid;
  v_manager_name text;
  v_old_limit numeric;
  v_old_label text;
  v_new_label text;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  IF _limit IS NOT NULL AND (_limit <= 0 OR _limit > 1000000) THEN
    RAISE EXCEPTION 'invalid_limit: teto de gaveta fora do intervalo';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pdv_operators
             WHERE store_id = _store_id AND active AND role = 'gerente') THEN
    IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
      RAISE EXCEPTION 'manager_pin_required: alterar o teto de gaveta exige PIN de gerente';
    END IF;
    SELECT to_jsonb(public.pdv_verify_manager_pin(_store_id, _manager_pin)) INTO v_manager;
    IF NOT COALESCE((v_manager->>'ok')::boolean, false) THEN
      IF v_manager->>'error' = 'pin_locked' THEN
        RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos',
          COALESCE(v_manager->>'retry_after_seconds', '900');
      END IF;
      RAISE EXCEPTION 'manager_pin_invalid';
    END IF;
    v_manager_id := NULLIF(v_manager->>'operator_id', '')::uuid;
    SELECT name INTO v_manager_name
      FROM public.pdv_operators WHERE id = v_manager_id;
  END IF;

  BEGIN
    SELECT (settings->>'pdv_drawer_limit')::numeric
      INTO v_old_limit FROM public.stores WHERE id = _store_id;
  EXCEPTION WHEN OTHERS THEN
    v_old_limit := NULL;
  END;
  IF v_old_limit IS NOT NULL AND v_old_limit <= 0 THEN
    v_old_limit := NULL;
  END IF;

  UPDATE public.stores
     SET settings = COALESCE(settings, '{}'::jsonb)
                    || jsonb_build_object('pdv_drawer_limit', _limit)
   WHERE id = _store_id;

  v_old_label := CASE WHEN v_old_limit IS NULL THEN 'desligado'
                      ELSE 'R$ ' || replace(v_old_limit::text, '.', ',') END;
  v_new_label := CASE WHEN _limit IS NULL THEN 'desligado'
                      ELSE 'R$ ' || replace(_limit::text, '.', ',') END;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, authorized_by_operator_id, authorized_by_name,
    amount, detail, metadata, created_by
  ) VALUES (
    _store_id, 'teto_gaveta_alterado', v_manager_id, v_manager_name,
    _limit,
    format('Teto de gaveta: %s → %s', v_old_label, v_new_label),
    jsonb_build_object('old_limit', v_old_limit, 'new_limit', _limit),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true, 'limit', _limit, 'previous_limit', v_old_limit);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_set_drawer_limit(uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_set_drawer_limit(uuid, numeric, text) TO authenticated, service_role;
