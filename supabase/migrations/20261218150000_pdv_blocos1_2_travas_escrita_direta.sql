-- Blocos 1 e 2 do pacote E2E PDV (18/12/2026) — C1, C2, A1, A2, M9.
--
-- BLOCO 1: dono (ou gerente de unidade) não altera direto em `stores` as
-- colunas que decidem plano/cobrança/acesso (legacy_pdv, is_test,
-- plan_type, comissão, bloqueios, status, chaves Asaas, documento,
-- vínculo de rede/revendedor, rating, chaves sensíveis de settings como o
-- limite de PIN da sangria). Painel continua editando nome/logo/horário/
-- endereço/entrega/Pix Direto. Super Admin (is_platform_admin), RPCs
-- security definer (cadastro, matriz, upgrade) e edges service_role
-- (billing/webhooks) continuam escrevendo.
-- Mecanismo: trigger BEFORE UPDATE SECURITY INVOKER — enxerga o
-- current_user real da conexão: escrita direta via PostgREST chega como
-- 'authenticated'/'anon'; dentro de RPC security definer o current_user é
-- o dono da função (postgres) e edge chega como 'service_role'. Só a
-- escrita direta de não-admin é barrada nas colunas protegidas.
-- Assert de trial (C2): trial expirado com mensalidade > 0 bloqueia
-- também quem pagou uma vez e parou — pagante vigente é quem tem
-- next_billing_date no futuro (o billing só avança essa data no
-- pagamento; a baixa manual do Super Admin também). Fee zero, lifetime
-- free, legacy, teste/demo e add-on PDV grátis seguem liberados.
--
-- BLOCO 2: escrita direta fechada em orders, order_items, pdv_movements,
-- pdv_sessions, pdv_operators, pdv_tabs e pdv_tab_items — dono não
-- insere/altera/apaga contornando a validação das RPCs. Leitura mantida.
-- pin_hash fora da leitura de authenticated/anon (grant por coluna).
-- Abertura de caixa, pedido manual de delivery e limite de sangria
-- ganham RPC própria; o fallback de inserts diretos do checkout sai do
-- front. Desconto acima de 10% do subtotal (limite que a tela já
-- aplicava só no front) passa a exigir PIN de gerente na RPC de venda,
-- no fechamento de comanda e no pedido manual.
-- verify_order_subtotal: vira constraint trigger DEFERRED (só confere no
-- fim da transação, quando todos os itens já entraram) e só corrige
-- pedidos pdv/manual, preservando o desconto — antes conferia item a
-- item no meio da inserção e, ao "corrigir", apagava o desconto do total
-- (e com subtotal NULL a condição era sempre falsa: trigger morto).

-- ─────────────────────────────────────────────────────────────────────
-- 1) Assert de trial corrigido (C2)
-- ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.pdv_assert_store_can_sell(_store_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_is_test boolean;
  v_legacy  boolean;
BEGIN
  SELECT is_test, legacy_pdv INTO v_is_test, v_legacy
  FROM public.stores WHERE id = _store_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store_not_found: loja % não encontrada', _store_id;
  END IF;

  -- Loja de teste/demo e PDV legado: liberados.
  IF COALESCE(v_is_test, false) OR COALESCE(v_legacy, false) THEN
    RETURN;
  END IF;

  -- Add-on PDV grátis (VIP): liberado.
  IF EXISTS (
    SELECT 1 FROM public.store_addons
    WHERE store_id = _store_id AND addon_code = 'pdv'
      AND enabled AND price_override = 0
  ) THEN
    RETURN;
  END IF;

  -- Sem plano ativo: nada a bloquear aqui (acesso é decidido antes).
  IF NOT EXISTS (
    SELECT 1 FROM public.store_plans
    WHERE store_id = _store_id AND is_active
  ) THEN
    RETURN;
  END IF;

  -- Plano ativo sem mensalidade ou lifetime free: liberado.
  IF EXISTS (
    SELECT 1 FROM public.store_plans
    WHERE store_id = _store_id AND is_active
      AND (COALESCE(monthly_fee, 0) <= 0
           OR COALESCE(essencial_lifetime_free, false)
           OR COALESCE(autonomy_lifetime_free, false))
  ) THEN
    RETURN;
  END IF;

  -- Trial ainda vigente (ou plano sem trial): liberado.
  IF EXISTS (
    SELECT 1 FROM public.store_plans
    WHERE store_id = _store_id AND is_active
      AND (trial_ends_at IS NULL OR trial_ends_at >= now())
  ) THEN
    RETURN;
  END IF;

  -- Pagante vigente: next_billing_date no futuro. O billing só avança
  -- essa data quando o pagamento cai (e a baixa manual do Super Admin
  -- faz o mesmo), então quem pagou uma vez e parou cai no bloqueio
  -- abaixo quando a data vence — era o furo C2 (last_billed_at
  -- preenchido liberava para sempre).
  IF EXISTS (
    SELECT 1 FROM public.store_plans
    WHERE store_id = _store_id AND is_active
      AND next_billing_date IS NOT NULL
      AND next_billing_date > now()
  ) THEN
    RETURN;
  END IF;

  RAISE EXCEPTION 'trial_expired: período de teste encerrado; assine um plano para continuar vendendo no PDV';
END;
$function$;

-- ─────────────────────────────────────────────────────────────────────
-- 2) Desconto alto exige PIN de gerente (limite: 10% do subtotal)
-- ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.pdv_assert_discount_manager_pin(
  _store_id uuid, _subtotal numeric, _discount numeric, _manager_pin text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_manager jsonb;
BEGIN
  -- Tolerância de 1 centavo para arredondamento do percentual na tela.
  IF COALESCE(_discount, 0) <= COALESCE(_subtotal, 0) * 0.10 + 0.01 THEN
    RETURN;
  END IF;
  IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
    RAISE EXCEPTION 'manager_pin_required: desconto acima de 10%% exige PIN de gerente';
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

-- ─────────────────────────────────────────────────────────────────────
-- 3) Trava de colunas de `stores` (C1) + policy de update do admin
-- ─────────────────────────────────────────────────────────────────────
-- Super Admin já lê a linha privada, apaga loja e gerencia store_plans;
-- faltava UPDATE em stores (a sincronização de comissão e o toggle
-- is_test do painel admin caíam em 0 linhas em silêncio).
DROP POLICY IF EXISTS "Platform admin can update stores" ON public.stores;
CREATE POLICY "Platform admin can update stores"
  ON public.stores FOR UPDATE TO authenticated
  USING (is_platform_admin((SELECT auth.uid())))
  WITH CHECK (is_platform_admin((SELECT auth.uid())));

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

  IF NEW.id IS DISTINCT FROM OLD.id THEN v_changed := v_changed || 'id'; END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN v_changed := v_changed || 'owner_id'; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN v_changed := v_changed || 'status'; END IF;
  IF NEW.legacy_pdv IS DISTINCT FROM OLD.legacy_pdv THEN v_changed := v_changed || 'legacy_pdv'; END IF;
  IF NEW.is_test IS DISTINCT FROM OLD.is_test THEN v_changed := v_changed || 'is_test'; END IF;
  IF NEW.plan_type IS DISTINCT FROM OLD.plan_type THEN v_changed := v_changed || 'plan_type'; END IF;
  IF NEW.commission_rate IS DISTINCT FROM OLD.commission_rate THEN v_changed := v_changed || 'commission_rate'; END IF;
  IF NEW.rating IS DISTINCT FROM OLD.rating THEN v_changed := v_changed || 'rating'; END IF;
  IF NEW.is_matriz IS DISTINCT FROM OLD.is_matriz THEN v_changed := v_changed || 'is_matriz'; END IF;
  IF NEW.network_id IS DISTINCT FROM OLD.network_id THEN v_changed := v_changed || 'network_id'; END IF;
  IF NEW.is_draft IS DISTINCT FROM OLD.is_draft THEN v_changed := v_changed || 'is_draft'; END IF;
  IF NEW.probation_until IS DISTINCT FROM OLD.probation_until THEN v_changed := v_changed || 'probation_until'; END IF;
  IF NEW.app_enabled IS DISTINCT FROM OLD.app_enabled THEN v_changed := v_changed || 'app_enabled'; END IF;
  IF NEW.app_subscribed IS DISTINCT FROM OLD.app_subscribed THEN v_changed := v_changed || 'app_subscribed'; END IF;
  IF NEW.asaas_account_id IS DISTINCT FROM OLD.asaas_account_id THEN v_changed := v_changed || 'asaas_account_id'; END IF;
  IF NEW.asaas_wallet_id IS DISTINCT FROM OLD.asaas_wallet_id THEN v_changed := v_changed || 'asaas_wallet_id'; END IF;
  IF NEW.asaas_subaccount_api_key IS DISTINCT FROM OLD.asaas_subaccount_api_key THEN v_changed := v_changed || 'asaas_subaccount_api_key'; END IF;
  IF NEW.asaas_pix_key IS DISTINCT FROM OLD.asaas_pix_key THEN v_changed := v_changed || 'asaas_pix_key'; END IF;
  IF NEW.asaas_pix_key_type IS DISTINCT FROM OLD.asaas_pix_key_type THEN v_changed := v_changed || 'asaas_pix_key_type'; END IF;
  IF NEW.driver_pin_autofill IS DISTINCT FROM OLD.driver_pin_autofill THEN v_changed := v_changed || 'driver_pin_autofill'; END IF;
  IF NEW.partial_lock_status IS DISTINCT FROM OLD.partial_lock_status THEN v_changed := v_changed || 'partial_lock_status'; END IF;
  IF NEW.partial_lock_notified_at IS DISTINCT FROM OLD.partial_lock_notified_at THEN v_changed := v_changed || 'partial_lock_notified_at'; END IF;
  IF NEW.partial_lock_deadline IS DISTINCT FROM OLD.partial_lock_deadline THEN v_changed := v_changed || 'partial_lock_deadline'; END IF;
  IF NEW.cnpj_cpf IS DISTINCT FROM OLD.cnpj_cpf THEN v_changed := v_changed || 'cnpj_cpf'; END IF;
  IF NEW.store_type IS DISTINCT FROM OLD.store_type THEN v_changed := v_changed || 'store_type'; END IF;
  IF NEW.referred_by_reseller_id IS DISTINCT FROM OLD.referred_by_reseller_id THEN v_changed := v_changed || 'referred_by_reseller_id'; END IF;
  IF NEW.reseller_locked_at IS DISTINCT FROM OLD.reseller_locked_at THEN v_changed := v_changed || 'reseller_locked_at'; END IF;
  IF NEW.billing_blocked_at IS DISTINCT FROM OLD.billing_blocked_at THEN v_changed := v_changed || 'billing_blocked_at'; END IF;
  IF NEW.billing_block_reason IS DISTINCT FROM OLD.billing_block_reason THEN v_changed := v_changed || 'billing_block_reason'; END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN v_changed := v_changed || 'created_at'; END IF;

  -- Chaves sensíveis de settings: limite de PIN da sangria (muda só pela
  -- RPC pdv_set_sangria_limit, com PIN de gerente) e versão do token do
  -- KDS. Comparação por chave: salvar o painel com spread das settings
  -- atuais (valor inalterado) continua passando.
  FOREACH v_key IN ARRAY ARRAY['pdv_sangria_manager_limit', 'kds_token_version'] LOOP
    IF (NEW.settings -> v_key) IS DISTINCT FROM (OLD.settings -> v_key) THEN
      v_changed := v_changed || ('settings.' || v_key);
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

DROP TRIGGER IF EXISTS trg_guard_store_protected_columns ON public.stores;
CREATE TRIGGER trg_guard_store_protected_columns
  BEFORE UPDATE ON public.stores
  FOR EACH ROW EXECUTE FUNCTION public.guard_store_protected_columns();

-- Limite de sangria: única via do dono, com PIN de gerente quando já
-- existe gerente ativo (bootstrap sem gerente: só o dono, mesma regra
-- do cadastro do primeiro operador).
CREATE OR REPLACE FUNCTION public.pdv_set_sangria_limit(
  _store_id uuid, _limit numeric, _manager_pin text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_manager jsonb;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  IF _limit IS NOT NULL AND (_limit < 0 OR _limit > 1000000) THEN
    RAISE EXCEPTION 'invalid_limit: limite de sangria fora do intervalo';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pdv_operators
             WHERE store_id = _store_id AND active AND role = 'gerente') THEN
    IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
      RAISE EXCEPTION 'manager_pin_required: alterar o limite de sangria exige PIN de gerente';
    END IF;
    SELECT to_jsonb(public.pdv_verify_manager_pin(_store_id, _manager_pin)) INTO v_manager;
    IF NOT COALESCE((v_manager->>'ok')::boolean, false) THEN
      IF v_manager->>'error' = 'pin_locked' THEN
        RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos',
          COALESCE(v_manager->>'retry_after_seconds', '900');
      END IF;
      RAISE EXCEPTION 'manager_pin_invalid';
    END IF;
  END IF;
  UPDATE public.stores
     SET settings = CASE WHEN _limit IS NULL
                         THEN COALESCE(settings, '{}'::jsonb) - 'pdv_sangria_manager_limit'
                         ELSE COALESCE(settings, '{}'::jsonb)
                              || jsonb_build_object('pdv_sangria_manager_limit', _limit)
                    END
   WHERE id = _store_id;
  RETURN jsonb_build_object('ok', true, 'limit', _limit);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_set_sangria_limit(uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_set_sangria_limit(uuid, numeric, text) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────
-- 4) RPCs novas do Bloco 2: abertura de caixa e pedido manual
-- ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.pdv_open_session(
  _store_id uuid, _opening_amount numeric, _operator_id uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existing public.pdv_sessions%ROWTYPE;
  v_session public.pdv_sessions%ROWTYPE;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  IF _opening_amount IS NULL OR _opening_amount < 0 OR _opening_amount > 1000000 THEN
    RAISE EXCEPTION 'invalid_opening_amount: troco inicial inválido';
  END IF;
  IF _operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
    WHERE id = _operator_id AND store_id = _store_id AND active IS NOT FALSE
  ) THEN
    RAISE EXCEPTION 'invalid_operator: operador não pertence a esta loja ou está inativo';
  END IF;

  SELECT * INTO v_existing FROM public.pdv_sessions
   WHERE store_id = _store_id AND status = 'open' LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_open',
                              'session', to_jsonb(v_existing));
  END IF;

  BEGIN
    INSERT INTO public.pdv_sessions
      (store_id, opened_by, opened_by_operator_id, opening_amount, status)
    VALUES (_store_id, auth.uid(), _operator_id, _opening_amount, 'open')
    RETURNING * INTO v_session;
  EXCEPTION WHEN unique_violation THEN
    -- Outra aba/dispositivo abriu antes (índice de 1 sessão aberta/loja).
    SELECT * INTO v_existing FROM public.pdv_sessions
     WHERE store_id = _store_id AND status = 'open' LIMIT 1;
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_open',
                              'session', to_jsonb(v_existing));
  END;
  RETURN jsonb_build_object('ok', true, 'session', to_jsonb(v_session));
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_open_session(uuid, numeric, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_open_session(uuid, numeric, uuid) TO authenticated, service_role;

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
       OR (v_item->>'unit_price')::numeric IS NULL
       OR (v_item->>'unit_price')::numeric < 0 THEN
      RAISE EXCEPTION 'invalid_item: item sem produto, quantidade ou preço válido';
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
  PERFORM public.pdv_assert_discount_manager_pin(
    v_store_id, v_expected_subtotal, v_discount, v_manager_pin);
  IF v_delivery_fee < 0 OR v_absorbed < 0 THEN
    RAISE EXCEPTION 'invalid_delivery_fee: taxa de entrega inválida';
  END IF;
  v_expected_total := GREATEST(v_expected_subtotal + v_delivery_fee - v_discount, 0);
  IF v_total IS NULL OR ABS(v_total - v_expected_total) > 0.01 THEN
    RAISE EXCEPTION 'total_mismatch: total declarado (%) difere do recalculado (%)',
      v_total, v_expected_total;
  END IF;
  IF NULLIF(_payload->>'payment_method', '') IS NULL THEN
    RAISE EXCEPTION 'invalid_payment_method: payment_method obrigatório';
  END IF;
  IF COALESCE(_payload->>'delivery_pin', '') !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'invalid_delivery_pin: PIN de entrega de 4 dígitos';
  END IF;

  INSERT INTO public.orders (
    store_id, client_id, order_source, pdv_session_id, subtotal,
    delivery_fee, delivery_fee_absorbed_by_store, pdv_discount,
    commission_rate, total_price, app_fee, payment_method, neighborhood,
    address_details, delivery_cep, delivery_city, delivery_state,
    client_lat, client_lng, needs_change, change_for, status,
    delivery_pin, metadata
  ) VALUES (
    v_store_id, NULL, 'manual', v_session_id, v_subtotal,
    v_delivery_fee, v_absorbed, v_discount,
    0, v_total, 0, _payload->>'payment_method',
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
      NULLIF(v_item->>'observations', ''),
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
            _payload->>'payment_method', 'Venda delivery manual',
            v_order_id, auth.uid());
  END IF;

  RETURN jsonb_build_object('ok', true, 'order_id', v_order_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_create_manual_order(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_create_manual_order(jsonb) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────
-- 5) verify_order_subtotal vivo e sem apagar desconto
-- ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.verify_order_subtotal()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _real_subtotal numeric;
  _order_record record;
BEGIN
  SELECT * INTO _order_record FROM public.orders WHERE id = NEW.order_id;
  -- Só pedidos do balcão/manual: delivery tem cupom/carteira/fidelidade
  -- na conta do total e já nasce validado pela RPC de checkout.
  IF _order_record IS NULL
     OR COALESCE(_order_record.order_source, '') NOT IN ('pdv', 'manual') THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(SUM(unit_price * quantity), 0) INTO _real_subtotal
    FROM public.order_items WHERE order_id = NEW.order_id;

  IF ABS(_real_subtotal - COALESCE(_order_record.subtotal, -1)) > 0.01 THEN
    UPDATE public.orders
       SET subtotal = _real_subtotal,
           total_price = GREATEST(0, _real_subtotal
             + COALESCE(_order_record.delivery_fee, 0)
             - COALESCE(_order_record.pdv_discount, 0))
     WHERE id = NEW.order_id;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_verify_order_subtotal ON public.order_items;
CREATE CONSTRAINT TRIGGER trg_verify_order_subtotal
  AFTER INSERT ON public.order_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.verify_order_subtotal();

-- ─────────────────────────────────────────────────────────────────────
-- 6) Venda e comanda com PIN de desconto (definições vivas + trava)
-- ─────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.pdv_finalize_sale(_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id        uuid := (_payload->>'store_id')::uuid;
  v_session_id      uuid := (_payload->>'session_id')::uuid;
  v_client_uuid     uuid := NULLIF(_payload->>'client_uuid','')::uuid;
  v_table_id        text := _payload->>'table_identifier';
  v_subtotal        numeric := (_payload->>'subtotal')::numeric;
  v_discount        numeric := COALESCE((_payload->>'pdv_discount')::numeric, 0);
  v_commission      numeric := COALESCE((_payload->>'commission_rate')::numeric, 0);
  v_total           numeric := (_payload->>'total_price')::numeric;
  v_primary_method  text := _payload->>'payment_method';
  v_payments        jsonb := COALESCE(_payload->'payments', '[]'::jsonb);
  v_items           jsonb := COALESCE(_payload->'items', '[]'::jsonb);
  v_operator_id     uuid := NULLIF(_payload->>'operator_id','')::uuid;
  v_manager_pin     text := NULLIF(_payload->>'manager_pin','');
  v_do_decrement    boolean := COALESCE((_payload->>'decrement_stock')::boolean, false);
  v_decrement_ok    boolean := false;
  -- A1: autoria derivada do auth, nunca do payload (created_by do payload
  -- é ignorado; sob service_role auth.uid() é NULL — coluna nullable).
  v_created_by      uuid := auth.uid();
  v_order_id        uuid;
  v_existing_id     uuid;
  v_item            jsonb;
  v_payment         jsonb;
  v_session_store   uuid;
  v_session_open    boolean;
  v_item_product    uuid;
  v_item_qty        numeric;
  v_item_price      numeric;
  v_expected_subtotal numeric := 0;
  v_expected_total  numeric;
  v_payments_sum    numeric := 0;
  v_payment_amount  numeric;
  v_payment_method  text;
BEGIN
  -- A1 (1/4): loja e sessão são obrigatórios (mensagem mantida — os testes
  -- Deno afirmam /obrigat/i).
  IF v_store_id IS NULL OR v_session_id IS NULL THEN
    RAISE EXCEPTION 'store_id e session_id são obrigatórios';
  END IF;

  -- A1 (2/4): dono da loja. service_role passa direto (padrão L-06 da
  -- fase1_04): edge functions e testes Deno usam a service key, que não
  -- tem auth.uid(); o front (authenticated) sempre passa pelo dono.
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_store_id);
  END IF;

  -- A1 (3/4): sessão precisa estar aberta E pertencer à loja do payload
  -- (mensagem de sessão fechada mantida — os testes Deno afirmam
  -- /não está aberta/i).
  SELECT store_id, (status = 'open') INTO v_session_store, v_session_open
  FROM public.pdv_sessions WHERE id = v_session_id;
  IF v_session_open IS NOT TRUE THEN
    RAISE EXCEPTION 'Sessão de PDV não está aberta';
  END IF;
  IF v_session_store IS DISTINCT FROM v_store_id THEN
    RAISE EXCEPTION 'session_store_mismatch: a sessão não pertence à loja';
  END IF;

  -- Idempotência: se já existe pedido com este client_uuid NESTA loja,
  -- retorna ele. Só roda depois de dono/sessão: replay de outra loja não
  -- vaza o order_id nem dispara a baixa.
  IF v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_existing_id FROM public.orders
    WHERE client_uuid = v_client_uuid AND store_id = v_store_id LIMIT 1;
    IF v_existing_id IS NOT NULL THEN
      -- Fase 2 (L-02b): replay de venda já criada (ex.: payload enfileirado
      -- por JS antigo) ainda deve a baixa. O claim torna idempotente; sem
      -- saldo, registra o alerta e NÃO aborta — a venda já existe.
      IF v_do_decrement THEN
        SELECT public.pdv_decrement_order_items(v_existing_id, false) INTO v_decrement_ok;
      END IF;
      RETURN jsonb_build_object('order_id', v_existing_id, 'idempotent', true, 'stock_decremented', COALESCE(v_decrement_ok, false));
    END IF;
  END IF;

  -- F2 (E2E 18/12): trial expirado sem plano pago não registra venda.
  -- Depois do retorno idempotente: replay de venda já criada continua
  -- devolvendo o pedido existente mesmo se o trial venceu depois.
  PERFORM public.pdv_assert_store_can_sell(v_store_id);

  -- A1 (4/4): valores recalculados no servidor a partir dos itens.
  -- Itens: pelo menos 1; produto existe e é da loja; qtd > 0; preço >= 0.
  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'empty_items: a venda precisa de ao menos 1 item';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    v_item_product := NULLIF(v_item->>'product_id','')::uuid;
    v_item_qty := COALESCE((v_item->>'quantity')::numeric, 1);
    v_item_price := (v_item->>'unit_price')::numeric;
    IF v_item_product IS NULL OR v_item_qty <= 0 OR v_item_price IS NULL OR v_item_price < 0 THEN
      RAISE EXCEPTION 'invalid_item: item sem produto, quantidade ou preço válido';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_item_product AND store_id = v_store_id) THEN
      RAISE EXCEPTION 'product_not_found_or_other_store: produto % não é desta loja', v_item_product;
    END IF;
    -- F3/F4 (E2E 18/12): disponibilidade e piso de preço do cadastro.
    PERFORM public.pdv_validate_sale_item(
      v_store_id, v_item_product, v_item_price, v_item->'addons', v_item->'metadata');
    -- ROUND por linha espelha o sumMoney do front (toCents por linha).
    v_expected_subtotal := v_expected_subtotal + ROUND(v_item_qty * v_item_price, 2);
  END LOOP;

  -- Subtotal: o declarado precisa bater com o recalculado (R$ 0,01).
  IF v_subtotal IS NULL OR v_subtotal < 0 OR ABS(v_subtotal - v_expected_subtotal) > 0.01 THEN
    RAISE EXCEPTION 'subtotal_mismatch: subtotal declarado (%) difere do recalculado (%)', v_subtotal, v_expected_subtotal;
  END IF;

  -- Desconto: entre 0 e o subtotal.
  IF v_discount < 0 OR v_discount > v_expected_subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', v_discount;
  END IF;
  -- Bloco 2 (E2E 18/12): desconto acima de 10% do subtotal exige PIN de
  -- gerente NO SERVIDOR (mesmo limite que a tela já aplicava só no front).
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_discount_manager_pin(v_store_id, v_expected_subtotal, v_discount, v_manager_pin);
  END IF;

  -- Total: subtotal − desconto (nunca negativo), com a mesma tolerância.
  v_expected_total := GREATEST(v_expected_subtotal - v_discount, 0);
  IF v_total IS NULL OR v_total < 0 OR ABS(v_total - v_expected_total) > 0.01 THEN
    RAISE EXCEPTION 'total_mismatch: total declarado (%) difere do recalculado (%)', v_total, v_expected_total;
  END IF;

  -- Comissão: taxa informativa (não entra no cálculo), mas dentro de 0–100.
  IF v_commission < 0 OR v_commission > 100 THEN
    RAISE EXCEPTION 'invalid_commission_rate: comissão (%) fora do intervalo 0–100', v_commission;
  END IF;

  -- Pagamentos: pelo menos 1; valor >= 0 (0 cobre venda 100% descontada);
  -- método não vazio; soma = total (mesmo padrão do pdv_close_tab).
  IF jsonb_typeof(v_payments) <> 'array' OR jsonb_array_length(v_payments) = 0 THEN
    RAISE EXCEPTION 'no_payments';
  END IF;

  FOR v_payment IN SELECT * FROM jsonb_array_elements(v_payments) LOOP
    v_payment_amount := (v_payment->>'amount')::numeric;
    v_payment_method := NULLIF(v_payment->>'method','');
    IF v_payment_amount IS NULL OR v_payment_amount < 0 OR v_payment_method IS NULL THEN
      RAISE EXCEPTION 'invalid_payment: pagamento sem valor ou método';
    END IF;
    v_payments_sum := v_payments_sum + v_payment_amount;
  END LOOP;

  IF ABS(v_payments_sum - v_expected_total) > 0.01 THEN
    RAISE EXCEPTION 'payments_mismatch: soma dos pagamentos (%) difere do total da venda (%)', v_payments_sum, v_expected_total;
  END IF;

  -- Método principal: o front sempre envia (split usa o 1º pagamento).
  IF NULLIF(v_primary_method,'') IS NULL THEN
    RAISE EXCEPTION 'invalid_payment_method: payment_method obrigatório';
  END IF;

  -- Operador: se informado, precisa existir nesta loja e estar ativo.
  -- NULL é legítimo (venda do dono sem login de operador por PIN).
  -- (Pré-apply Fase 5 P1: confirmar as colunas store_id/active em
  -- pdv_operators — a DDL não está no repo.)
  IF v_operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
    WHERE id = v_operator_id AND store_id = v_store_id AND active IS NOT FALSE
  ) THEN
    RAISE EXCEPTION 'invalid_operator: operador não pertence a esta loja ou está inativo';
  END IF;

  INSERT INTO orders (
    store_id, client_id, order_source, pdv_session_id, table_identifier,
    subtotal, delivery_fee, pdv_discount, commission_rate, total_price,
    app_fee, payment_method, payments, neighborhood, address_details, status,
    client_uuid
  ) VALUES (
    v_store_id, NULL, 'pdv', v_session_id, v_table_id,
    v_subtotal, 0, v_discount, v_commission, v_total,
    0, v_primary_method, v_payments, 'Balcão',
    COALESCE(v_table_id || ' — Presencial', 'Pedido presencial'),
    'finalizado',
    v_client_uuid
  )
  ON CONFLICT (client_uuid) WHERE client_uuid IS NOT NULL DO NOTHING
  RETURNING id INTO v_order_id;

  -- Se o CONFLICT evitou o insert (corrida), busca o existente (nesta loja)
  IF v_order_id IS NULL AND v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_order_id FROM public.orders
    WHERE client_uuid = v_client_uuid AND store_id = v_store_id LIMIT 1;
    -- Fase 2 (L-02b): mesmo tratamento do early return acima.
    IF v_do_decrement THEN
      SELECT public.pdv_decrement_order_items(v_order_id, false) INTO v_decrement_ok;
    END IF;
    RETURN jsonb_build_object('order_id', v_order_id, 'idempotent', true, 'stock_decremented', COALESCE(v_decrement_ok, false));
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    INSERT INTO order_items (
      order_id, product_id, quantity, unit_price,
      addons, observations, metadata
    ) VALUES (
      v_order_id,
      (v_item->>'product_id')::uuid,
      COALESCE((v_item->>'quantity')::numeric, 1),
      (v_item->>'unit_price')::numeric,
      CASE WHEN v_item ? 'addons' AND v_item->'addons' <> 'null'::jsonb
           THEN v_item->'addons' ELSE NULL END,
      NULLIF(v_item->>'observations',''),
      CASE WHEN v_item ? 'metadata' AND v_item->'metadata' <> 'null'::jsonb
           THEN v_item->'metadata' ELSE NULL END
    );
  END LOOP;

  -- Fase 2 (L-02a/L-03): baixa DENTRO da transação, com claim. Insuficiência
  -- (caminho direto) aborta a venda inteira — o 2º caixa recebe
  -- insufficient_stock ANTES de concluir.
  IF v_do_decrement THEN
    PERFORM public.pdv_decrement_order_items(v_order_id, true);
  END IF;

  FOR v_payment IN SELECT * FROM jsonb_array_elements(v_payments) LOOP
    INSERT INTO pdv_movements (
      session_id, store_id, type, amount, payment_method,
      description, order_id, created_by, operator_id
    ) VALUES (
      v_session_id, v_store_id, 'sale',
      (v_payment->>'amount')::numeric,
      v_payment->>'method',
      COALESCE(v_table_id, 'Venda balcão'),
      v_order_id, v_created_by, v_operator_id
    );
  END LOOP;

  RETURN jsonb_build_object('order_id', v_order_id, 'idempotent', false, 'stock_decremented', v_do_decrement);
END;
$function$;

DROP FUNCTION IF EXISTS public.pdv_close_tab(uuid, uuid, jsonb, numeric, numeric);

CREATE OR REPLACE FUNCTION public.pdv_close_tab(_tab_id uuid, _session_id uuid, _payments jsonb, _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _store uuid; _table uuid; _table_label text;
  _subtotal numeric := 0; _total numeric; _discount numeric := COALESCE(_pdv_discount,0);
  _order_id uuid; _primary_method text; _payment jsonb; _item RECORD;
  _session_open boolean;
  _payments_sum numeric := 0;
  _order_item_id uuid;
  _ok boolean;
BEGIN
  SELECT t.store_id, t.table_id INTO _store, _table
    FROM public.pdv_tabs t WHERE t.id=_tab_id AND t.status='open';
  IF _store IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_store);
  -- F2 (E2E 18/12): trial expirado sem plano pago não fecha venda.
  PERFORM public.pdv_assert_store_can_sell(_store);

  SELECT (status='open') INTO _session_open FROM public.pdv_sessions WHERE id=_session_id;
  IF _session_open IS NOT TRUE THEN RAISE EXCEPTION 'session_not_open'; END IF;

  IF _table IS NOT NULL THEN
    SELECT label INTO _table_label FROM public.pdv_tables WHERE id=_table;
  END IF;

  SELECT COALESCE(SUM(quantity * unit_price),0) INTO _subtotal FROM public.pdv_tab_items WHERE tab_id=_tab_id;
  IF _subtotal <= 0 THEN RAISE EXCEPTION 'empty_tab'; END IF;
  IF _discount < 0 OR _discount > _subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', _discount;
  END IF;
  -- Bloco 2 (E2E 18/12): desconto acima de 10% exige PIN de gerente.
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_discount_manager_pin(_store, _subtotal, _discount, _manager_pin);
  END IF;
  _total := GREATEST(_subtotal - _discount, 0);

  IF _payments IS NULL OR jsonb_array_length(_payments) = 0 THEN
    RAISE EXCEPTION 'no_payments';
  END IF;

  SELECT COALESCE(SUM((_p->>'amount')::numeric), 0) INTO _payments_sum
  FROM jsonb_array_elements(_payments) AS _p;
  IF ABS(_payments_sum - _total) > 0.01 THEN
    RAISE EXCEPTION 'payments_mismatch: soma dos pagamentos (%) difere do total da comanda (%)', _payments_sum, _total;
  END IF;

  SELECT (_payments->0->>'method') INTO _primary_method;

  INSERT INTO public.orders (
    store_id, client_id, order_source, pdv_session_id, pdv_tab_id, table_identifier,
    subtotal, delivery_fee, pdv_discount, commission_rate, total_price,
    app_fee, payment_method, payments, neighborhood, address_details, status
  ) VALUES (
    _store, NULL, 'pdv', _session_id, _tab_id, _table_label,
    _subtotal, 0, _discount, COALESCE(_commission_rate,0), _total,
    0, _primary_method, _payments, 'Balcão',
    COALESCE(_table_label || ' — Comanda', 'Comanda PDV'),
    'finalizado'
  ) RETURNING id INTO _order_id;

  FOR _item IN SELECT * FROM public.pdv_tab_items WHERE tab_id=_tab_id LOOP
    INSERT INTO public.order_items (order_id, product_id, quantity, unit_price, addons, observations, metadata)
      VALUES (_order_id, _item.product_id, _item.quantity, _item.unit_price,
        _item.addons, _item.observations, _item.metadata)
      RETURNING id INTO _order_item_id;
    BEGIN
      -- Fase 1 (L-06): chamada interna — pdv_close_tab já verificou o dono
      -- via pdv_assert_store_owner acima; o wrapper recusaria service_role/
      -- contextos sem dono.
      IF _item.metadata->>'apparel_variant_id' IS NOT NULL THEN
        -- Fase 2 (L-23): variante boutique baixa em product_variants
        -- (nunca em product_stock). insufficient_stock vira alerta
        -- (sub-bloco abaixo), não trava o fechamento.
        PERFORM public.apparel_adjust_stock(
          (_item.metadata->>'apparel_variant_id')::uuid,
          -_item.quantity, 'sale', _order_id, 'Fechamento de comanda');
      ELSE
        SELECT public.stock_decrement_sale_internal(
          _item.product_id,
          public.stock_effective_sale_qty(_item.product_id, _item.quantity, (_item.metadata->>'weight_grams')::numeric),
          _order_id, _order_item_id) INTO _ok;
        -- _ok=false (sem saldo, caminho direto): a interna já registrou o
        -- alerta insufficient_stock; o fechamento prossegue (L-23).
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Fase 2 (L-23): falha de baixa NUNCA trava o fechamento — mas fica
      -- registrada (antes: EXCEPTION WHEN OTHERS THEN NULL, silêncio total).
      IF NOT EXISTS (
        SELECT 1 FROM public.order_stock_alerts a
        WHERE a.order_id = _order_id
          AND a.order_item_id = _order_item_id
          AND a.product_id = _item.product_id
          AND a.kind = 'decrement_error'
      ) THEN
        INSERT INTO public.order_stock_alerts
          (order_id, store_id, product_id, order_item_id, ingredient_product_id,
           kind, requested_qty, available_qty, shortfall_qty, unit, detail)
        VALUES
          (_order_id, _store, _item.product_id, _order_item_id, NULL,
           'decrement_error', GREATEST(_item.quantity, 0.001), 0, GREATEST(_item.quantity, 0.001), 'un',
           jsonb_build_object(
             'error', SQLERRM,
             'phase', 'close_tab',
             'apparel_variant_id', _item.metadata->>'apparel_variant_id',
             'note', 'available_qty=0 é placeholder: a quantidade disponível era desconhecida quando a baixa falhou.'));
      END IF;
    END;
  END LOOP;

  FOR _payment IN SELECT * FROM jsonb_array_elements(_payments) LOOP
    INSERT INTO public.pdv_movements (session_id, store_id, type, amount, payment_method, description, order_id, created_by)
    VALUES (_session_id, _store, 'sale', (_payment->>'amount')::numeric, _payment->>'method',
            COALESCE(_table_label, 'Comanda') || ' - Fechamento', _order_id, auth.uid());
  END LOOP;

  UPDATE public.pdv_tabs SET status='closed', closed_at=now(), order_id=_order_id, updated_at=now() WHERE id=_tab_id;
  IF _table IS NOT NULL THEN
    UPDATE public.pdv_tables SET status='free', opened_at=NULL, opened_by=NULL, updated_at=now() WHERE id=_table;
  END IF;

  RETURN _order_id;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.pdv_close_tab(uuid, uuid, jsonb, numeric, numeric, text)
  TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────
-- 7) Escrita direta fechada (A1/A2/M9): trigger + policies + grants
-- ─────────────────────────────────────
-- Defesa em profundidade em três camadas:
--  a) trigger SECURITY INVOKER barra INSERT/UPDATE/DELETE direto de
--     authenticated/anon não-admin (RPC definer = postgres, edge =
--     service_role: passam);
--  b) policies de escrita do dono/cliente removidas (só leitura fica);
--  c) grants de escrita revogados de authenticated/anon/PUBLIC.
CREATE OR REPLACE FUNCTION public.guard_direct_write_rpc_only()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND NOT public.is_platform_admin(auth.uid()) THEN
    RAISE EXCEPTION 'direct_write_forbidden: escrita direta em % é proibida; use a RPC do PDV',
      TG_TABLE_NAME USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_direct_write ON public.orders;
CREATE TRIGGER trg_guard_direct_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.guard_direct_write_rpc_only();
DROP TRIGGER IF EXISTS trg_guard_direct_write ON public.order_items;
CREATE TRIGGER trg_guard_direct_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_direct_write_rpc_only();
DROP TRIGGER IF EXISTS trg_guard_direct_write ON public.pdv_movements;
CREATE TRIGGER trg_guard_direct_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.pdv_movements
  FOR EACH ROW EXECUTE FUNCTION public.guard_direct_write_rpc_only();
DROP TRIGGER IF EXISTS trg_guard_direct_write ON public.pdv_sessions;
CREATE TRIGGER trg_guard_direct_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.pdv_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_direct_write_rpc_only();
DROP TRIGGER IF EXISTS trg_guard_direct_write ON public.pdv_operators;
CREATE TRIGGER trg_guard_direct_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.pdv_operators
  FOR EACH ROW EXECUTE FUNCTION public.guard_direct_write_rpc_only();
DROP TRIGGER IF EXISTS trg_guard_direct_write ON public.pdv_tabs;
CREATE TRIGGER trg_guard_direct_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.pdv_tabs
  FOR EACH ROW EXECUTE FUNCTION public.guard_direct_write_rpc_only();
DROP TRIGGER IF EXISTS trg_guard_direct_write ON public.pdv_tab_items;
CREATE TRIGGER trg_guard_direct_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.pdv_tab_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_direct_write_rpc_only();

-- Policies: sai a escrita do dono/cliente; leitura fica como está.
-- orders/order_items: checkout do cliente e painel já escrevem por RPC
-- (create_order_with_items, store_transition_order_status etc.); os
-- únicos inserts diretos do front eram o fallback do PDV e o pedido
-- manual, migrados para RPC nesta entrega.
DROP POLICY IF EXISTS "Clients can insert own orders" ON public.orders;
DROP POLICY IF EXISTS "Store owners can create PDV or manual orders" ON public.orders;
DROP POLICY IF EXISTS "Store owners can delete own empty PDV or manual orders" ON public.orders;
DROP POLICY IF EXISTS "Users can delete own empty orders" ON public.orders;
DROP POLICY IF EXISTS "Clients can insert own order items" ON public.order_items;
DROP POLICY IF EXISTS "Store owners can insert PDV order items" ON public.order_items;
DROP POLICY IF EXISTS "Store owners can insert manual order items" ON public.order_items;

DROP POLICY IF EXISTS "Store owner manages own pdv movements" ON public.pdv_movements;
DROP POLICY IF EXISTS "Store owners can manage own pdv_movements" ON public.pdv_movements;
CREATE POLICY "Store owners can read own pdv_movements"
  ON public.pdv_movements FOR SELECT TO authenticated
  USING ((store_id IN (SELECT stores.id FROM public.stores
                        WHERE stores.owner_id = (SELECT auth.uid())))
         OR has_role((SELECT auth.uid()), 'admin'::app_role));

DROP POLICY IF EXISTS "Store owner manages own pdv sessions" ON public.pdv_sessions;
DROP POLICY IF EXISTS "Store owners can manage own pdv_sessions" ON public.pdv_sessions;
CREATE POLICY "Store owners can read own pdv_sessions"
  ON public.pdv_sessions FOR SELECT TO authenticated
  USING ((store_id IN (SELECT stores.id FROM public.stores
                        WHERE stores.owner_id = (SELECT auth.uid())))
         OR has_role((SELECT auth.uid()), 'admin'::app_role));

DROP POLICY IF EXISTS "operators_owner_all" ON public.pdv_operators;
CREATE POLICY "operators_owner_read"
  ON public.pdv_operators FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.stores s
                  WHERE s.id = pdv_operators.store_id
                    AND s.owner_id = (SELECT auth.uid())));

DROP POLICY IF EXISTS "pdv_tabs_owner_all" ON public.pdv_tabs;
CREATE POLICY "pdv_tabs_owner_read"
  ON public.pdv_tabs FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.stores s
                  WHERE s.id = pdv_tabs.store_id
                    AND s.owner_id = (SELECT auth.uid())));

DROP POLICY IF EXISTS "pdv_tab_items_owner_all" ON public.pdv_tab_items;
CREATE POLICY "pdv_tab_items_owner_read"
  ON public.pdv_tab_items FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.pdv_tabs t
                   JOIN public.stores s ON s.id = t.store_id
                  WHERE t.id = pdv_tab_items.tab_id
                    AND s.owner_id = (SELECT auth.uid())));

-- Grants: sem escrita direta e sem TRUNCATE/REFERENCES/TRIGGER (M13).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.orders, public.order_items, public.pdv_movements,
     public.pdv_sessions, public.pdv_operators, public.pdv_tabs,
     public.pdv_tab_items
  FROM authenticated, anon, PUBLIC;
REVOKE TRUNCATE, REFERENCES, TRIGGER
  ON public.stores, public.store_plans, public.store_addons
  FROM authenticated, anon, PUBLIC;
-- store_plans/store_addons: dono só lê (policies já eram admin-only na
-- escrita); grant de escrita fica só para o admin via policy — o grant
-- de tabela continua necessário para o Super Admin, então não revoga.
-- stores: dono atualiza (com a trava de colunas acima); INSERT/DELETE
-- diretos não têm policy e saem do grant.
REVOKE INSERT, DELETE ON public.stores FROM authenticated, anon, PUBLIC;

-- pin_hash fora da leitura: grant por coluna em pdv_operators.
-- (Revogar só a coluna não basta enquanto existir SELECT de tabela.)
REVOKE SELECT ON public.pdv_operators FROM authenticated, anon, PUBLIC;
GRANT SELECT (id, store_id, name, active, created_by, created_at, updated_at, role)
  ON public.pdv_operators TO authenticated;
