-- =====================================================================
-- PDV -- Seletor de segmento da loja (20/12/2026)
--
-- NAO APLICADA pelo merge. O front deste PR funciona sem ela: o card
-- Segmento mostra o segmento atual e, ao confirmar a troca, a RPC
-- inexistente vira mensagem honesta ("aguarda a atualizacao do
-- banco") sem trocar nada -- NAO ha fallback de UPDATE direto, porque
-- store_type e coluna protegida e troca sem PIN/auditoria e o furo
-- que este seletor fecha. A fonte unica de leitura (pdvSegment) e as
-- listas com Boutique/Roupas valem desde ja (categoria 'roupas' ja
-- existe no enum store_category; nao se cria 'boutique').
-- Aplicacao e palavra separada do Renner, DEPOIS do front em
-- producao, com ensaio com rollback.
-- Depende de 20261219140000 (pdv_audit_events), 20261219190000
-- (guard_store_protected_columns vivo + pdv_verify_manager_pin),
-- 20261220000000 (CHECK/whitelist vivos) e 20261112090000
-- (apparel_set_store_type), ja aplicadas.
--
-- Decisoes (plano 20/12, recomendacoes): checkbox + PIN de gerente;
-- motivo opcional auditado; todos os segmentos (boutique, lanches,
-- restaurante, pizzaria, pastelaria, varejo); vale-crédito em aberto
-- so avisa; rotulo Boutique/Roupas (valor interno 'roupas'); varejo
-- mantem a categoria principal atual; categoria principal fora do
-- seletor so e recusada quando incompativel com o segmento.
--
-- Pastelaria nao tem valor no enum store_type: e store_type='food' +
-- categoria principal 'pasteis'. Varejo tambem e 'food'. Para a
-- escolha explicita nao se confundir com o legado por categoria
-- (food + principal 'lanches' continua lanches ate trocar), a RPC
-- grava settings.pdv_segment, chave protegida no guard. A leitura
-- (front pdvSegment e pdv_resolve_store_segment abaixo) segue a
-- mesma ordem: store_type especifico > escolha explicita > legado
-- por categoria > varejo.
--
-- Conteudo:
--   1) event_type segmento_alterado no CHECK de pdv_audit_events e
--      na whitelist de pdv_log_audit_event (corpo de 20261220000000
--      + 1 tipo).
--   2) pdv_resolve_store_segment: espelho SQL da fonte unica.
--   3) pdv_set_store_segment: dono + PIN de gerente (bootstrap sem
--      gerente: so o dono), recusa igual ao atual, caixa aberto e
--      comanda aberta; troca store_type + categoria principal,
--      limpa secundarias que religariam o segmento antigo e grava
--      segmento_alterado na mesma transacao (de/para de segmento e
--      de categoria, motivo opcional, sem PIN no detalhe).
--   4) guard_store_protected_columns (corpo vivo de 20261219190000)
--      + settings.pdv_segment protegida + recusa de categoria
--      principal incompativel com o segmento (secundarias livres;
--      principal inalterada de loja legada continua passando).
--   5) Aposenta apparel_set_store_type (food<->apparel sem PIN nem
--      auditoria, ninguem chama): REVOKE + DROP.
--   Anon sem execucao em tudo que nasce aqui.
--
-- Rollback: restaurar guard de 20261219190000 e pdv_log_audit_event
-- de 20261220000000; DROP pdv_set_store_segment e
-- pdv_resolve_store_segment; recriar apparel_set_store_type de
-- 20261112090000 se for preciso; o event_type novo pode ficar no
-- CHECK (linhas gravadas continuam legiveis). Segmento ja trocado
-- por loja real nao e desfeito por rollback de codigo: troca de
-- volta pelo proprio seletor.
-- =====================================================================

-- ── 1) Novo event_type no CHECK de pdv_audit_events ────────────────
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
    'limite_desconto_alterado', 'teto_gaveta_alterado',
    'recebido_acima_limite', 'segmento_alterado'
  ));

-- Whitelist da RPC de registro (corpo de 20261220000000 + 1 tipo).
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
  v_reference_id uuid := NULLIF(_payload->>'reference_id', '')::uuid;
  v_detail text := left(NULLIF(_payload->>'detail', ''), 500);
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
    'limite_desconto_alterado', 'teto_gaveta_alterado',
    'recebido_acima_limite', 'segmento_alterado'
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

  -- Mesmo fato já gravado por outra fonte (trigger × front, RPC ×
  -- front): enriquece a linha existente em vez de duplicar.
  IF v_reference_id IS NOT NULL THEN
    SELECT id INTO v_id
      FROM public.pdv_audit_events
     WHERE store_id = v_store_id
       AND event_type = v_event_type
       AND reference_id = v_reference_id
       AND created_at > now() - interval '5 minutes'
     ORDER BY created_at DESC
     LIMIT 1;
    IF v_id IS NOT NULL THEN
      UPDATE public.pdv_audit_events SET
        operator_id = COALESCE(operator_id, v_operator_id),
        operator_name = COALESCE(
          operator_name, left(NULLIF(_payload->>'operator_name', ''), 120)),
        authorized_by_operator_id =
          COALESCE(authorized_by_operator_id, v_authorized_by),
        authorized_by_name = COALESCE(
          authorized_by_name,
          left(NULLIF(_payload->>'authorized_by_name', ''), 120)),
        amount = COALESCE(amount, v_amount),
        reason = COALESCE(
          reason, left(NULLIF(_payload->>'reason', ''), 200)),
        detail = CASE
          WHEN length(COALESCE(detail, '')) < length(COALESCE(v_detail, ''))
            THEN v_detail
          ELSE detail
        END,
        metadata = metadata || COALESCE(_payload->'metadata', '{}'::jsonb)
      WHERE id = v_id;
      RETURN jsonb_build_object('ok', true, 'id', v_id, 'deduped', true);
    END IF;
  ELSIF v_event_type NOT IN (
    'pin_recusado', 'remover_item', 'limpar_venda', 'backoffice_liberado'
  ) THEN
    -- Retry/sync do mesmo gesto sem referência: devolve o já gravado.
    SELECT id INTO v_id
      FROM public.pdv_audit_events
     WHERE store_id = v_store_id
       AND event_type = v_event_type
       AND reference_id IS NULL
       AND detail IS NOT DISTINCT FROM v_detail
       AND amount IS NOT DISTINCT FROM v_amount
       AND operator_id IS NOT DISTINCT FROM v_operator_id
       AND created_at > now() - interval '10 seconds'
     ORDER BY created_at DESC
     LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'id', v_id, 'deduped', true);
    END IF;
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
    v_detail,
    v_reference_id,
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

-- ── 2) Fonte unica de segmento, espelho do front (pdvSegment.ts) ───
CREATE OR REPLACE FUNCTION public.pdv_resolve_store_segment(
  _store_type text, _settings jsonb, _category text, _categories text[])
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN _store_type = 'apparel' THEN 'boutique'
    WHEN _store_type = 'snack_bar' THEN 'lanches'
    WHEN _store_type = 'restaurant' THEN 'restaurante'
    WHEN _store_type = 'pizzeria' THEN 'pizzaria'
    WHEN COALESCE(_settings->>'pdv_segment', '') IN
      ('boutique', 'lanches', 'restaurante', 'pizzaria', 'pastelaria', 'varejo')
      THEN _settings->>'pdv_segment'
    WHEN _category = 'roupas' THEN 'boutique'
    WHEN _category = 'lanches' THEN 'lanches'
    WHEN _category = 'restaurante' THEN 'restaurante'
    WHEN _category = 'pizzas' THEN 'pizzaria'
    WHEN _category = 'pasteis' THEN 'pastelaria'
    WHEN 'lanches' = ANY (COALESCE(_categories, '{}')) THEN 'lanches'
    WHEN 'restaurante' = ANY (COALESCE(_categories, '{}')) THEN 'restaurante'
    WHEN 'pizzas' = ANY (COALESCE(_categories, '{}')) THEN 'pizzaria'
    WHEN 'pasteis' = ANY (COALESCE(_categories, '{}')) THEN 'pastelaria'
    ELSE 'varejo'
  END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_resolve_store_segment(text, jsonb, text, text[])
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_resolve_store_segment(text, jsonb, text, text[])
  TO authenticated, service_role;

-- Rotulo em portugues do segmento, para o detalhe da Auditoria.
CREATE OR REPLACE FUNCTION public.pdv_segment_label(_segment text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT CASE _segment
    WHEN 'boutique' THEN 'Boutique/Roupas'
    WHEN 'lanches' THEN 'Lanches'
    WHEN 'restaurante' THEN 'Restaurante'
    WHEN 'pizzaria' THEN 'Pizzaria'
    WHEN 'pastelaria' THEN 'Pastelaria'
    WHEN 'varejo' THEN 'Varejo'
    ELSE COALESCE(_segment, '—')
  END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_segment_label(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_segment_label(text)
  TO authenticated, service_role;

-- ── 3) Troca de segmento: um ato so, com PIN e auditoria ───────────
CREATE OR REPLACE FUNCTION public.pdv_set_store_segment(
  _store_id uuid, _segment text,
  _manager_pin text DEFAULT NULL, _reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_store public.stores%ROWTYPE;
  v_current text;
  v_new_store_type text;
  v_new_category public.store_category;
  v_new_categories public.store_category[];
  v_removed text[];
  v_manager jsonb;
  v_manager_id uuid;
  v_manager_name text;
  v_reason text := left(NULLIF(btrim(COALESCE(_reason, '')), ''), 200);
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);

  IF _segment NOT IN
    ('boutique', 'lanches', 'restaurante', 'pizzaria', 'pastelaria', 'varejo')
  THEN
    RAISE EXCEPTION 'invalid_segment: segmento fora da lista do seletor';
  END IF;

  SELECT * INTO v_store FROM public.stores
   WHERE id = _store_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store_not_found';
  END IF;

  v_current := public.pdv_resolve_store_segment(
    v_store.store_type::text, v_store.settings,
    v_store.category::text, v_store.categories::text[]);
  IF _segment = v_current THEN
    RAISE EXCEPTION 'segment_unchanged: a loja ja esta nesse segmento';
  END IF;

  -- Troca e ato de implantacao, nao de meio de turno: caixa aberto
  -- ou comanda aberta mistura venda de dois segmentos no mesmo
  -- fechamento. Carrinho e fila offline sao travas da tela (o
  -- servidor nao os ve), declaradas como tal no front.
  IF EXISTS (SELECT 1 FROM public.pdv_sessions
             WHERE store_id = _store_id AND status = 'open') THEN
    RAISE EXCEPTION 'cash_session_open: feche o caixa para trocar o segmento da loja';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pdv_tabs
             WHERE store_id = _store_id AND status = 'open') THEN
    RAISE EXCEPTION 'open_tabs_exist: feche ou cancele as comandas abertas para trocar o segmento';
  END IF;

  -- PIN de gerente quando existe gerente ativo (bootstrap sem
  -- gerente: so o dono autenticado, mesmo padrao dos outros cards).
  IF EXISTS (SELECT 1 FROM public.pdv_operators
             WHERE store_id = _store_id AND active AND role = 'gerente') THEN
    IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
      RAISE EXCEPTION 'manager_pin_required: trocar o segmento exige PIN de gerente';
    END IF;
    SELECT to_jsonb(public.pdv_verify_manager_pin(_store_id, _manager_pin))
      INTO v_manager;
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

  v_new_store_type := CASE _segment
    WHEN 'boutique' THEN 'apparel'
    WHEN 'lanches' THEN 'snack_bar'
    WHEN 'restaurante' THEN 'restaurant'
    WHEN 'pizzaria' THEN 'pizzeria'
    ELSE 'food'  -- pastelaria e varejo
  END;
  -- Categoria principal acompanha o segmento; varejo mantem a atual
  -- (nao tem categoria unica -- a tela avisa antes de confirmar).
  v_new_category := CASE _segment
    WHEN 'boutique' THEN 'roupas'::public.store_category
    WHEN 'lanches' THEN 'lanches'::public.store_category
    WHEN 'restaurante' THEN 'restaurante'::public.store_category
    WHEN 'pizzaria' THEN 'pizzas'::public.store_category
    WHEN 'pastelaria' THEN 'pasteis'::public.store_category
    ELSE v_store.category
  END;

  -- Secundarias que religariam um segmento diferente do destino
  -- saem explicitamente (o trigger sync_store_categories garante a
  -- principal no array, mas nunca remove nada). Secundaria neutra
  -- (adegas, sobremesas...) fica.
  SELECT COALESCE(array_agg(DISTINCT c::text), '{}') INTO v_removed
    FROM unnest(COALESCE(v_store.categories, '{}')) AS c
   WHERE c::text IN ('lanches', 'restaurante', 'pizzas', 'pasteis', 'roupas')
     AND c IS DISTINCT FROM v_new_category;
  -- Principal primeiro, depois as neutras que ficam (sem repetir).
  SELECT ARRAY[v_new_category] || COALESCE(array_agg(DISTINCT c), '{}')
    INTO v_new_categories
    FROM unnest(COALESCE(v_store.categories, '{}')) AS c
   WHERE c IS DISTINCT FROM v_new_category
     AND c::text NOT IN ('lanches', 'restaurante', 'pizzas', 'pasteis', 'roupas');

  UPDATE public.stores
     SET store_type = v_new_store_type::public.store_type_enum,
         category = v_new_category,
         categories = v_new_categories,
         settings = COALESCE(settings, '{}'::jsonb)
                    || jsonb_build_object('pdv_segment', _segment),
         updated_at = now()
   WHERE id = _store_id;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, authorized_by_operator_id, authorized_by_name,
    reason, detail, metadata, created_by
  ) VALUES (
    _store_id, 'segmento_alterado', v_manager_id, v_manager_name,
    v_reason,
    format('Segmento: %s → %s · Categoria principal: %s → %s',
      public.pdv_segment_label(v_current),
      public.pdv_segment_label(_segment),
      v_store.category::text, v_new_category::text),
    jsonb_build_object(
      'from_segment', v_current, 'to_segment', _segment,
      'from_category', v_store.category::text,
      'to_category', v_new_category::text,
      'removed_categories', to_jsonb(v_removed)),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'segment', _segment, 'previous_segment', v_current,
    'store_type', v_new_store_type,
    'category', v_new_category::text,
    'previous_category', v_store.category::text,
    'categories', to_jsonb(v_new_categories::text[]),
    'removed_categories', to_jsonb(v_removed));
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_set_store_segment(uuid, text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_set_store_segment(uuid, text, text, text)
  TO authenticated, service_role;

-- ── 4) Guard: corpo vivo + pdv_segment + principal incompativel ────
CREATE OR REPLACE FUNCTION public.guard_store_protected_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_changed text[] := '{}';
  v_key text;
  v_segment text;
  v_expected_category text;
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
    'pdv_discount_manager_limit_pct', 'pdv_drawer_limit',
    'pdv_segment'
  ] LOOP
    IF (NEW.settings -> v_key) IS DISTINCT FROM (OLD.settings -> v_key) THEN
      v_changed := array_append(v_changed, 'settings.' || v_key);
    END IF;
  END LOOP;

  -- Categoria principal x segmento (20/12/2026): secundaria e livre,
  -- mas trocar a PRINCIPAL para categoria de outro segmento e troca
  -- de segmento disfarcada (sem PIN/auditoria) ou desencontro novo
  -- (boutique aparecendo em Lanches). Recusa so a incompativel com o
  -- segmento atual; principal inalterada (loja legada desencontrada
  -- salvando outra coisa) continua passando, sem backfill.
  IF NEW.category IS DISTINCT FROM OLD.category THEN
    v_segment := public.pdv_resolve_store_segment(
      OLD.store_type::text, OLD.settings, OLD.category::text,
      OLD.categories::text[]);
    v_expected_category := CASE v_segment
      WHEN 'boutique' THEN 'roupas'
      WHEN 'lanches' THEN 'lanches'
      WHEN 'restaurante' THEN 'restaurante'
      WHEN 'pizzaria' THEN 'pizzas'
      WHEN 'pastelaria' THEN 'pasteis'
      ELSE NULL
    END;
    IF (v_expected_category IS NOT NULL
        AND NEW.category::text IS DISTINCT FROM v_expected_category)
       OR (v_expected_category IS NULL
           AND NEW.category::text IN
             ('lanches', 'restaurante', 'pizzas', 'pasteis', 'roupas'))
    THEN
      RAISE EXCEPTION 'category_segment_mismatch: a categoria principal nao combina com o segmento da loja; para mudar de segmento, use Trocar segmento nas Configuracoes do PDV (pede PIN do gerente)'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF array_length(v_changed, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'store_protected_columns: % não pode ser alterado direto na tabela; fale com o suporte da plataforma',
      array_to_string(v_changed, ', ')
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

-- ── 5) Aposenta a RPC antiga sem PIN nem auditoria ─────────────────
REVOKE ALL ON FUNCTION public.apparel_set_store_type(uuid, text)
  FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.apparel_set_store_type(uuid, text);
