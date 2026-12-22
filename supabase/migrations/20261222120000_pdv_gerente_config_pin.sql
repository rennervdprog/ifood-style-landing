-- Aba do gerente (22/12/2026) — quais ações pedem PIN de gerente,
-- configurável por loja em stores.settings.pdv_manager_pin_actions.
-- Ausente/inválido = Recomendado: sangria, desconto acima do limite,
-- cancelar venda, reembolso, criar/editar produto e ajustar estoque
-- ligados; suprimento, fechar com diferença, recebido alto, vale
-- acima do limite e trocar segmento desligados.
-- Travas fixas nunca desligam: salvar/editar operador, alterar
-- limites do caixa e salvar esta configuração (RPC abaixo).
-- Definições substituídas capturadas do banco vivo em 22/12/2026,
-- com troca cirúrgica só no trecho do PIN.

CREATE OR REPLACE FUNCTION public.pdv_manager_pin_required(_store_id uuid, _action text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_raw jsonb;
  v_default boolean;
BEGIN
  v_default := CASE _action
    WHEN 'sangria' THEN true
    WHEN 'desconto_acima_limite' THEN true
    WHEN 'cancelar_venda' THEN true
    WHEN 'reembolso' THEN true
    WHEN 'criar_editar_produto' THEN true
    WHEN 'ajustar_estoque' THEN true
    ELSE false
  END;
  SELECT settings -> 'pdv_manager_pin_actions' -> _action
    INTO v_raw FROM public.stores WHERE id = _store_id;
  IF v_raw IS NULL OR jsonb_typeof(v_raw) <> 'boolean' THEN
    RETURN v_default;
  END IF;
  RETURN (v_raw)::boolean;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_set_manager_pin_actions(
  _store_id uuid, _actions jsonb, _manager_pin text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_manager jsonb := jsonb_build_object('operator_id', NULL, 'operator_name', NULL);
  v_old jsonb;
  v_clean jsonb := '{}'::jsonb;
  v_key text;
  v_allowed text[] := ARRAY['sangria','suprimento','desconto_acima_limite',
    'cancelar_venda','reembolso','criar_editar_produto','ajustar_estoque',
    'fechar_com_diferenca','recebido_alto','vale_acima_limite','trocar_segmento'];
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  IF _actions IS NULL OR jsonb_typeof(_actions) <> 'object' THEN
    RAISE EXCEPTION 'manager_pin_actions_invalid';
  END IF;
  FOREACH v_key IN ARRAY v_allowed LOOP
    IF _actions ? v_key THEN
      IF jsonb_typeof(_actions -> v_key) <> 'boolean' THEN
        RAISE EXCEPTION 'manager_pin_actions_invalid: %', v_key;
      END IF;
      v_clean := v_clean || jsonb_build_object(v_key, _actions -> v_key);
    END IF;
  END LOOP;
  -- Trava fixa: salvar a configuração sempre pede PIN quando há
  -- gerente ativo (bootstrap sem gerente: dono autenticado).
  IF EXISTS (SELECT 1 FROM public.pdv_operators
             WHERE store_id = _store_id AND active AND role = 'gerente') THEN
    IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
      RAISE EXCEPTION 'manager_pin_required: salvar a configuração do gerente exige PIN de gerente';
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
  END IF;
  SELECT settings -> 'pdv_manager_pin_actions' INTO v_old
    FROM public.stores WHERE id = _store_id FOR UPDATE;
  UPDATE public.stores
     SET settings = COALESCE(settings, '{}'::jsonb)
       || jsonb_build_object('pdv_manager_pin_actions', v_clean)
   WHERE id = _store_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, authorized_by_operator_id, authorized_by_name,
    detail, metadata, created_by
  ) VALUES (
    _store_id, 'gerente_pin_config_alterada',
    NULLIF(v_manager->>'operator_id', '')::uuid,
    v_manager->>'operator_name',
    'Configuração de PIN do gerente alterada',
    jsonb_build_object('before', v_old, 'after', v_clean),
    auth.uid()
  );
  RETURN jsonb_build_object('ok', true, 'actions', v_clean);
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_store_protected_columns()
 RETURNS trigger
 LANGUAGE plpgsql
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
    'pdv_segment', 'pdv_manager_pin_actions'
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
$function$
;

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
  -- Aba do gerente: sangria/suprimento pedem PIN conforme a loja.
  IF public.pdv_manager_pin_required(v_store_id, v_type) THEN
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
  ELSE
    v_manager := jsonb_build_object('operator_id', NULL, 'operator_name', NULL);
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

CREATE OR REPLACE FUNCTION public.pdv_assert_discount_manager_pin(_store_id uuid, _subtotal numeric, _discount numeric, _manager_pin text)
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
  -- Aba do gerente: interruptor desligado libera sem PIN.
  IF NOT public.pdv_manager_pin_required(_store_id, 'desconto_acima_limite') THEN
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
$function$
;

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
  _session_status text;
  _cash_amount numeric := 0;
  _new_difference numeric;
BEGIN
  SELECT o.id, o.store_id, o.pdv_session_id, o.total_price, o.status
    INTO _order FROM public.orders o WHERE o.id = _order_id;
  IF _order.id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','order_not_found'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _order.store_id AND s.owner_id = auth.uid()) THEN
    RETURN jsonb_build_object('ok',false,'error','forbidden'); END IF;
  IF _order.status = 'cancelado' THEN RETURN jsonb_build_object('ok',false,'error','already_canceled'); END IF;
  IF _reason IS NULL OR length(trim(_reason)) < 3 THEN RETURN jsonb_build_object('ok',false,'error','reason_required'); END IF;

  -- Aba do gerente: interruptor desligado cancela sem PIN.
  IF public.pdv_manager_pin_required(_order.store_id, 'cancelar_venda') THEN
    _verify := public.pdv_verify_manager_pin(_order.store_id, _pin);
  ELSE
    _verify := jsonb_build_object('ok', true, 'operator_id', NULL, 'operator_name', NULL);
  END IF;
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
    VALUES (_order.store_id, _order_id, _order.pdv_session_id, _op_id, _op_name, left(_reason, 500), COALESCE(_order.total_price,0), auth.uid());

  -- Bloco 6 M7: cancelar depois do fechamento ajusta a diferenca do
  -- turno pela parte em DINHEIRO da venda (o esperado da gaveta cai
  -- esse valor; contado nao muda, entao a diferenca sobe o mesmo).
  -- Venda sem dinheiro nao mexe na gaveta. Sessao aberta: a formula
  -- do fechamento ja exclui a cancelada, nada a ajustar.
  IF _order.pdv_session_id IS NOT NULL THEN
    SELECT status INTO _session_status FROM public.pdv_sessions
     WHERE id = _order.pdv_session_id;
    IF _session_status = 'closed' THEN
      SELECT COALESCE(SUM(amount), 0) INTO _cash_amount
        FROM public.pdv_movements
       WHERE order_id = _order_id AND type = 'sale'
         AND payment_method = 'dinheiro';
      IF _cash_amount = 0 AND NOT EXISTS (
           SELECT 1 FROM public.pdv_movements
            WHERE order_id = _order_id AND type = 'sale')
         AND EXISTS (SELECT 1 FROM public.orders
                      WHERE id = _order_id AND payment_method = 'dinheiro') THEN
        _cash_amount := COALESCE(_order.total_price, 0);
      END IF;
      IF _cash_amount <> 0 THEN
        UPDATE public.pdv_sessions
           SET closing_difference = COALESCE(closing_difference, 0) + _cash_amount
         WHERE id = _order.pdv_session_id AND status = 'closed'
         RETURNING closing_difference INTO _new_difference;
      ELSE
        SELECT closing_difference INTO _new_difference
          FROM public.pdv_sessions WHERE id = _order.pdv_session_id;
      END IF;
      RETURN jsonb_build_object('ok', true, 'operator_name', _op_name,
        'session_closed', true, 'cash_amount', _cash_amount,
        'closing_difference', _new_difference);
    END IF;
  END IF;

  RETURN jsonb_build_object('ok',true,'operator_name',_op_name,
    'session_closed', false);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_cancel_sale(_order_id uuid, _pin text, _reason text, _operator_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _order RECORD;
  _verify jsonb;
  _manager_id uuid;
  _manager_name text;
  _operator_name text;
  _session_status text;
  _cash_amount numeric := 0;
  _new_difference numeric;
  _items_detail text;
  _payment_method text;
  _payments jsonb;
  _drawer_before numeric;
  _drawer_after numeric;
  _cash_leg numeric := 0;
BEGIN
  SELECT o.id, o.store_id, o.pdv_session_id, o.total_price, o.status,
         o.payment_method, o.payments
    INTO _order FROM public.orders o WHERE o.id = _order_id;
  _payment_method := _order.payment_method;
  _payments := _order.payments;
  IF _order.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'order_not_found');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores s
                  WHERE s.id = _order.store_id AND s.owner_id = auth.uid()) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden');
  END IF;
  IF _order.status = 'cancelado' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_canceled');
  END IF;
  IF _reason IS NULL OR length(trim(_reason)) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;
  IF _operator_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'operator_required');
  END IF;
  SELECT name INTO _operator_name FROM public.pdv_operators
   WHERE id = _operator_id AND store_id = _order.store_id AND active;
  IF _operator_name IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'operator_required');
  END IF;
  IF EXISTS (SELECT 1 FROM public.pdv_sale_refunds
              WHERE order_id = _order_id AND status = 'active')
     OR EXISTS (SELECT 1 FROM public.apparel_returns
                 WHERE order_id = _order_id AND cancelled_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'sale_partially_refunded');
  END IF;

  -- Aba do gerente: interruptor desligado cancela sem PIN.
  IF public.pdv_manager_pin_required(_order.store_id, 'cancelar_venda') THEN
    _verify := public.pdv_verify_manager_pin(_order.store_id, _pin);
  ELSE
    _verify := jsonb_build_object('ok', true, 'operator_id', NULL, 'operator_name', NULL);
  END IF;
  IF NOT COALESCE((_verify->>'ok')::boolean, false) THEN
    IF _verify->>'error' = 'pin_locked' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_locked',
        'retry_after_seconds', (_verify->>'retry_after_seconds')::integer);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch');
  END IF;
  _manager_id := (_verify->>'operator_id')::uuid;
  _manager_name := _verify->>'operator_name';

  SELECT string_agg(format('%s × %s', oi.quantity,
           COALESCE(p.name, 'Item')), '; ')
    INTO _items_detail
    FROM public.order_items oi
    LEFT JOIN public.products p ON p.id = oi.product_id
   WHERE oi.order_id = _order_id;

  -- Auditoria item 2: forma/valor e gaveta antes → depois.
  IF jsonb_typeof(COALESCE(_payments, '[]'::jsonb)) = 'array' THEN
    SELECT COALESCE(SUM(COALESCE((leg->>'amount')::numeric,
             (leg->>'amount_cents')::numeric / 100)), 0) INTO _cash_leg
      FROM jsonb_array_elements(_payments) leg
     WHERE leg->>'method' = 'dinheiro';
  END IF;
  IF _cash_leg = 0 AND _payment_method = 'dinheiro' THEN
    _cash_leg := COALESCE(_order.total_price, 0);
  END IF;
  IF _order.pdv_session_id IS NOT NULL THEN
    _drawer_before := public.pdv_drawer_balance(
      _order.pdv_session_id, _order.store_id);
    _drawer_after := _drawer_before - _cash_leg;
  END IF;

  UPDATE public.orders
    SET status = 'cancelado',
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
          'canceled_at', NOW(),
          'canceled_reason', _reason,
          'canceled_by_operator', _operator_name,
          'canceled_by_operator_id', _operator_id,
          'canceled_authorized_by', _manager_name,
          'canceled_authorized_by_id', _manager_id,
          'canceled_by_user', auth.uid()
        )
    WHERE id = _order_id;

  IF _order.pdv_session_id IS NOT NULL THEN
    INSERT INTO public.pdv_movements(
      session_id, store_id, type, amount, payment_method,
      description, order_id, created_by, operator_id,
      authorized_by_operator_id)
    VALUES (_order.pdv_session_id, _order.store_id, 'cancellation',
            -1 * COALESCE(_order.total_price, 0), NULL,
            'Cancelamento: ' || _reason
              || ' (operador: ' || _operator_name
              || ', gerente: ' || _manager_name || ')',
            _order_id, auth.uid(), _operator_id, _manager_id);
  END IF;

  INSERT INTO public.pdv_sale_cancellations(
    store_id, order_id, session_id, operator_id, operator_name,
    reason, amount, canceled_by)
  VALUES (_order.store_id, _order_id, _order.pdv_session_id,
          _operator_id, _operator_name, left(_reason, 500),
          COALESCE(_order.total_price, 0), auth.uid());

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name,
    amount, reason, detail, reference_id, session_id, metadata,
    created_by
  ) VALUES (
    _order.store_id, 'cancelar_venda',
    _operator_id, _operator_name, _manager_id, _manager_name,
    COALESCE(_order.total_price, 0), _reason,
    left(format('Venda cancelada: %s · R$ %s · forma: %s · motivo: %s · estoque retornou (retorno de cancelamento)%s',
      COALESCE(_items_detail, 'sem itens'),
      replace(to_char(COALESCE(_order.total_price, 0), 'FM999999990.00'), '.', ','),
      CASE _payment_method
        WHEN 'dinheiro' THEN 'Dinheiro'
        WHEN 'pix_manual' THEN 'Pix manual'
        WHEN 'pix' THEN 'Pix manual'
        WHEN 'maquininha_pix' THEN 'Pix manual'
        WHEN 'maquininha_credito' THEN 'Cartão crédito (manual)'
        WHEN 'maquininha_debito' THEN 'Cartão débito (manual)'
        WHEN 'vale_credito' THEN 'Vale-crédito'
        WHEN 'fiado' THEN 'Fiado'
        ELSE COALESCE(_payment_method, 'não registrada') END,
      _reason,
      CASE WHEN _drawer_before IS NOT NULL
        THEN format(' · gaveta R$ %s → R$ %s',
               replace(to_char(_drawer_before, 'FM999999990.00'), '.', ','),
               replace(to_char(_drawer_after, 'FM999999990.00'), '.', ','))
        ELSE '' END), 500),
    _order_id, _order.pdv_session_id,
    jsonb_build_object(
      'operator_id', _operator_id, 'manager_id', _manager_id,
      'amount', _order.total_price,
      'payment_method', _payment_method,
      'drawer_before', _drawer_before,
      'drawer_after', _drawer_after),
    auth.uid()
  );

  IF _order.pdv_session_id IS NOT NULL THEN
    SELECT status INTO _session_status FROM public.pdv_sessions
     WHERE id = _order.pdv_session_id;
    IF _session_status = 'closed' THEN
      SELECT COALESCE(SUM(amount), 0) INTO _cash_amount
        FROM public.pdv_movements
       WHERE order_id = _order_id AND type = 'sale'
         AND payment_method = 'dinheiro';
      IF _cash_amount = 0 AND NOT EXISTS (
           SELECT 1 FROM public.pdv_movements
            WHERE order_id = _order_id AND type = 'sale')
         AND EXISTS (SELECT 1 FROM public.orders
                      WHERE id = _order_id AND payment_method = 'dinheiro') THEN
        _cash_amount := COALESCE(_order.total_price, 0);
      END IF;
      IF _cash_amount <> 0 THEN
        UPDATE public.pdv_sessions
           SET closing_difference = COALESCE(closing_difference, 0) + _cash_amount
         WHERE id = _order.pdv_session_id AND status = 'closed'
         RETURNING closing_difference INTO _new_difference;
      ELSE
        SELECT closing_difference INTO _new_difference
          FROM public.pdv_sessions WHERE id = _order.pdv_session_id;
      END IF;
      RETURN jsonb_build_object('ok', true,
        'operator_name', _operator_name,
        'manager_name', _manager_name,
        'session_closed', true, 'cash_amount', _cash_amount,
        'closing_difference', _new_difference);
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true,
    'operator_name', _operator_name, 'manager_name', _manager_name,
    'session_closed', false);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_refund_sale_items(_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order_id uuid := NULLIF(_payload->>'order_id', '')::uuid;
  v_key text := NULLIF(btrim(COALESCE(_payload->>'idempotency_key', '')), '');
  v_items jsonb := COALESCE(_payload->'items', '[]'::jsonb);
  v_reason text := NULLIF(btrim(COALESCE(_payload->>'reason', '')), '');
  v_operator_id uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_manager_id uuid := NULLIF(_payload->>'manager_id', '')::uuid;
  v_session_id uuid := NULLIF(_payload->>'session_id', '')::uuid;
  v_legs jsonb := COALESCE(_payload->'refund_legs', '[]'::jsonb);
  v_order record;
  v_existing record;
  v_operator_name text;
  v_manager jsonb;
  v_leg jsonb;
  v_leg_method text;
  v_leg_cents bigint;
  v_legs_norm jsonb := '[]'::jsonb;
  v_legs_total bigint := 0;
  v_cash_cents bigint := 0;
  v_voucher_cents bigint := 0;
  v_legs_detail text := '';
  v_session record;
  v_drawer_before numeric;
  v_drawer_after numeric;
  v_total_paid_cents bigint;
  v_gross_total bigint;
  v_line record;
  v_item jsonb;
  v_qty numeric;
  v_paid_cents bigint;
  v_already_qty numeric;
  v_already_cents bigint;
  v_amount_cents bigint;
  v_refund_total bigint := 0;
  v_detail text := '';
  v_refund_id uuid;
  v_credit_id uuid;
  v_credit_code text;
  v_credit_expires timestamptz;
  v_stock_before numeric;
  v_stock_after numeric;
  v_mov record;
  v_share numeric;
  v_returnable numeric;
  v_new_qty numeric;
  v_refunded_total bigint;
  v_status text;
  v_result jsonb;
BEGIN
  IF v_order_id IS NULL OR v_key IS NULL THEN
    RAISE EXCEPTION 'invalid_refund: venda e chave de idempotência são obrigatórias';
  END IF;
  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'invalid_refund: selecione ao menos 1 item';
  END IF;
  -- Mesmo item duas vezes no payload reporia estoque 2× (o já
  -- reembolsado exclui o reembolso corrente): recusa a duplicidade.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_items) e
     GROUP BY e->>'order_item_id' HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'invalid_refund_item: item repetido no reembolso';
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 THEN
    RAISE EXCEPTION 'refund_reason_required: informe o motivo do reembolso';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = v_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found'; END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_order.store_id);
  END IF;
  IF v_order.status::text = 'cancelado' THEN
    RAISE EXCEPTION 'order_cancelled: venda cancelada não reembolsa de novo';
  END IF;

  -- Replay do mesmo gesto: mesmo resultado, nada mexe de novo.
  SELECT * INTO v_existing FROM public.pdv_sale_refunds
   WHERE store_id = v_order.store_id AND idempotency_key = v_key;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'idempotent', true, 'refund_id', v_existing.id,
      'refund_total_cents', v_existing.total_cents,
      'refund_legs', v_existing.legs,
      'drawer_before', v_existing.drawer_before,
      'drawer_after', v_existing.drawer_after);
  END IF;

  -- Sem operador da sessão, bloqueia antes de qualquer efeito.
  IF v_operator_id IS NULL THEN
    RAISE EXCEPTION 'refund_operator_required: selecione o operador do terminal antes de reembolsar';
  END IF;
  SELECT name INTO v_operator_name FROM public.pdv_operators
   WHERE id = v_operator_id AND store_id = v_order.store_id AND active;
  IF v_operator_name IS NULL THEN
    RAISE EXCEPTION 'refund_operator_required: operador não pertence a esta loja';
  END IF;

  -- Gerente autorizador: PIN conferido contra o selecionado.
  -- Sem gerente cadastrado o dono confirma sem PIN, mas o
  -- autorizador NUNCA fica em branco na Auditoria (item 2).
  v_manager := CASE
    WHEN NOT public.pdv_manager_pin_required(v_order.store_id, 'reembolso')
      THEN jsonb_build_object('operator_id', NULL, 'name', NULL)
    WHEN COALESCE(auth.role(), '') = 'service_role'
      THEN jsonb_build_object('operator_id', NULL, 'name', NULL)
    WHEN v_manager_id IS NOT NULL
      THEN public.apparel_assert_selected_manager(
        v_order.store_id, v_manager_id,
        NULLIF(_payload->>'manager_pin', ''))
    ELSE public.apparel_assert_manager(
      v_order.store_id, NULLIF(_payload->>'manager_pin', ''))
  END;
  IF NULLIF(v_manager->>'name', '') IS NULL THEN
    v_manager := v_manager || jsonb_build_object(
      'name', 'Dono da loja (sem gerente cadastrado)');
  END IF;

  -- Pernas em centavos: forma obrigatória, soma exata conferida
  -- contra o valor calculado no servidor (abaixo).
  IF jsonb_typeof(v_legs) <> 'array' OR jsonb_array_length(v_legs) = 0 THEN
    RAISE EXCEPTION 'refund_legs_required: escolha como o cliente recebe (dinheiro, Pix manual, cartão ou vale-crédito)';
  END IF;
  FOR v_leg IN SELECT * FROM jsonb_array_elements(v_legs) LOOP
    v_leg_method := public.pdv_normalize_payment_method(v_leg->>'method', 'pdv');
    IF v_leg_method IS NULL OR v_leg_method = 'fiado' THEN
      RAISE EXCEPTION 'refund_method_invalid: forma de reembolso inválida';
    END IF;
    IF (v_leg->>'amount_cents') IS NULL
       OR (v_leg->>'amount_cents') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'refund_amount_invalid: valor do reembolso precisa fechar em centavos';
    END IF;
    v_leg_cents := (v_leg->>'amount_cents')::bigint;
    IF v_leg_cents <= 0 THEN
      RAISE EXCEPTION 'refund_amount_invalid: valor do reembolso precisa ser maior que zero';
    END IF;
    v_legs_total := v_legs_total + v_leg_cents;
    IF v_leg_method = 'dinheiro' THEN
      v_cash_cents := v_cash_cents + v_leg_cents;
    ELSIF v_leg_method = 'vale_credito' THEN
      v_voucher_cents := v_voucher_cents + v_leg_cents;
    END IF;
    v_legs_norm := v_legs_norm || jsonb_build_object(
      'method', v_leg_method, 'amount_cents', v_leg_cents);
    v_legs_detail := v_legs_detail
      || CASE WHEN v_legs_detail = '' THEN '' ELSE ' + ' END
      || format('%s R$ %s',
           CASE v_leg_method
             WHEN 'dinheiro' THEN 'Dinheiro'
             WHEN 'pix_manual' THEN 'Pix manual'
             WHEN 'vale_credito' THEN 'Vale-crédito'
             ELSE 'Cartão (estorno manual)' END,
           replace(to_char(v_leg_cents::numeric / 100, 'FM999999990.00'), '.', ','));
  END LOOP;

  -- Dinheiro sai da gaveta do turno aberto, travado FOR UPDATE.
  IF v_cash_cents > 0 THEN
    IF v_session_id IS NULL THEN
      RAISE EXCEPTION 'refund_cash_session_required: reembolso em dinheiro exige caixa aberto';
    END IF;
    SELECT * INTO v_session FROM public.pdv_sessions
     WHERE id = v_session_id AND store_id = v_order.store_id
     FOR UPDATE;
    IF NOT FOUND OR v_session.status <> 'open' THEN
      RAISE EXCEPTION 'refund_cash_session_required: reembolso em dinheiro exige caixa aberto nesta loja';
    END IF;
    v_drawer_before := public.pdv_drawer_balance(v_session_id, v_order.store_id);
    IF v_cash_cents > ROUND(v_drawer_before * 100)::bigint THEN
      RAISE EXCEPTION 'refund_exceeds_drawer: reembolso em dinheiro maior que a gaveta (R$ %). Faça um suprimento com o gerente ou reembolse por outra forma',
        replace(to_char(v_drawer_before, 'FM999999990.00'), '.', ',');
    END IF;
    v_drawer_after := v_drawer_before - (v_cash_cents::numeric / 100);
  ELSIF v_session_id IS NOT NULL THEN
    SELECT * INTO v_session FROM public.pdv_sessions
     WHERE id = v_session_id AND store_id = v_order.store_id;
    IF NOT FOUND THEN v_session_id := NULL; END IF;
  END IF;

  -- Rateio determinístico do valor pago entre as linhas.
  v_total_paid_cents := ROUND(COALESCE(v_order.total_price, 0) * 100)::bigint;
  SELECT COALESCE(SUM(ROUND(unit_price * quantity * 100)), 0)::bigint
    INTO v_gross_total
    FROM public.order_items WHERE order_id = v_order_id;

  INSERT INTO public.pdv_sale_refunds (
    store_id, order_id, session_id, idempotency_key, total_cents,
    legs, reason, operator_id, operator_name, manager_id,
    manager_name, drawer_before, drawer_after, created_by)
  VALUES (
    v_order.store_id, v_order_id, v_session_id, v_key, 1,
    v_legs_norm, v_reason, v_operator_id, v_operator_name,
    NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
    v_drawer_before, v_drawer_after, auth.uid())
  RETURNING id INTO v_refund_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    v_qty := NULLIF(v_item->>'quantity', '')::numeric;
    SELECT oi.id, oi.product_id, oi.quantity, oi.unit_price,
           COALESCE(oi.variant_id,
             NULLIF(oi.metadata->>'apparel_variant_id', '')::uuid) AS variant_id,
           p.name AS product_name, p.internal_code, p.barcode
      INTO v_line
      FROM public.order_items oi
      LEFT JOIN public.products p ON p.id = oi.product_id
     WHERE oi.id = NULLIF(v_item->>'order_item_id', '')::uuid
       AND oi.order_id = v_order_id;
    IF NOT FOUND OR v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_refund_item: item não pertence a esta venda';
    END IF;

    -- Já reembolsado nesta linha: este caminho + devolução boutique.
    SELECT COALESCE(SUM(ri.quantity), 0), COALESCE(SUM(ri.amount_cents), 0)
      INTO v_already_qty, v_already_cents
      FROM public.pdv_sale_refund_items ri
      JOIN public.pdv_sale_refunds r ON r.id = ri.refund_id
     WHERE ri.order_item_id = v_line.id AND r.status = 'active'
       AND ri.refund_id <> v_refund_id;
    SELECT v_already_qty + COALESCE(SUM(quantity), 0),
           v_already_cents + COALESCE(SUM(ROUND(amount * 100)), 0)::bigint
      INTO v_already_qty, v_already_cents
      FROM public.apparel_returns
     WHERE order_item_id = v_line.id AND cancelled_at IS NULL;
    IF v_qty > v_line.quantity - v_already_qty THEN
      RAISE EXCEPTION 'refund_exceeds_sold: já reembolsou % de % nesta linha',
        v_already_qty, v_line.quantity;
    END IF;

    -- Fatia paga da linha (maior resto, mesma conta da tela).
    IF v_gross_total > 0 THEN
      SELECT paid INTO v_paid_cents FROM (
        SELECT oi.id,
          FLOOR(v_total_paid_cents
                * ROUND(oi.unit_price * oi.quantity * 100)
                / v_gross_total)::bigint
          + CASE WHEN ROW_NUMBER() OVER (
                ORDER BY (v_total_paid_cents
                  * ROUND(oi.unit_price * oi.quantity * 100)::numeric
                  / v_gross_total)
                  - FLOOR(v_total_paid_cents
                      * ROUND(oi.unit_price * oi.quantity * 100)
                      / v_gross_total) DESC, oi.id)
              <= v_total_paid_cents - SUM(FLOOR(v_total_paid_cents
                      * ROUND(oi.unit_price * oi.quantity * 100)
                      / v_gross_total)::bigint) OVER ()
            THEN 1 ELSE 0 END AS paid
          FROM public.order_items oi
         WHERE oi.order_id = v_order_id
      ) alloc WHERE alloc.id = v_line.id;
    ELSE
      v_paid_cents := 0;
    END IF;
    v_amount_cents := LEAST(
      v_paid_cents - v_already_cents,
      ROUND(v_paid_cents * (v_already_qty + v_qty) / v_line.quantity)::bigint
        - v_already_cents);
    IF v_amount_cents < 0 THEN v_amount_cents := 0; END IF;
    v_refund_total := v_refund_total + v_amount_cents;

    -- Estoque: repõe uma vez, na variante ou no produto/insumo.
    v_stock_before := NULL;
    v_stock_after := NULL;
    IF v_line.variant_id IS NOT NULL THEN
      SELECT stock_qty INTO v_stock_before FROM public.product_variants
       WHERE id = v_line.variant_id FOR UPDATE;
      PERFORM public.apparel_adjust_stock(
        v_line.variant_id, v_qty, 'return', v_order_id,
        'return:' || v_key || ':' || v_line.id::text);
      SELECT stock_qty INTO v_stock_after FROM public.product_variants
       WHERE id = v_line.variant_id;
    ELSE
      -- Proporcional às baixas reais da venda (produto e insumos da
      -- ficha), teto no retornável: cancelar depois não repõe 2×.
      FOR v_mov IN
        SELECT m.product_id, SUM(m.quantity) AS sold_qty
          FROM public.product_stock_movements m
         WHERE m.order_id = v_order_id AND m.type = 'sale'
           AND m.order_item_id = v_line.id
         GROUP BY m.product_id
      LOOP
        v_share := v_mov.sold_qty * v_qty / v_line.quantity;
        v_returnable := public.stock_returnable_qty(
          v_order_id, v_line.id, v_mov.product_id);
        v_share := LEAST(v_share, v_returnable);
        IF v_share <= 0 THEN CONTINUE; END IF;
        SELECT quantity INTO v_stock_before FROM public.product_stock
         WHERE product_id = v_mov.product_id FOR UPDATE;
        IF v_stock_before IS NULL THEN CONTINUE; END IF;
        v_new_qty := v_stock_before + v_share;
        UPDATE public.product_stock
           SET quantity = v_new_qty, updated_at = now()
         WHERE product_id = v_mov.product_id;
        INSERT INTO public.product_stock_movements
          (product_id, store_id, type, quantity, balance_after,
           order_id, order_item_id, reason, created_by)
        VALUES
          (v_mov.product_id, v_order.store_id, 'return', v_share,
           v_new_qty, v_order_id, v_line.id, 'reembolso', auth.uid());
        IF v_new_qty > 0 THEN
          UPDATE public.products
             SET metadata = COALESCE(metadata, '{}'::jsonb) - 'out_of_stock'
           WHERE id = v_mov.product_id
             AND (metadata->>'out_of_stock') IS NOT NULL;
        END IF;
        v_stock_after := v_new_qty;
      END LOOP;
    END IF;

    -- Auditoria: item + estoque antes → depois (item 2).
    v_detail := v_detail || CASE WHEN v_detail = '' THEN '' ELSE '; ' END
      || format('%s × %s%s (R$ %s%s)', v_qty,
           COALESCE(v_line.product_name, 'Item'),
           CASE WHEN v_line.variant_id IS NOT NULL
             THEN ' ' || public.apparel_variant_label(v_line.variant_id)
             ELSE '' END,
           replace(to_char(v_amount_cents::numeric / 100, 'FM999999990.00'), '.', ','),
           CASE WHEN v_stock_before IS NOT NULL AND v_stock_after IS NOT NULL
             THEN format(', estoque %s → %s', v_stock_before, v_stock_after)
             ELSE '' END);

    INSERT INTO public.pdv_sale_refund_items (
      refund_id, store_id, order_id, order_item_id, product_id,
      variant_id, quantity, amount_cents, stock_before, stock_after,
      label)
    VALUES (
      v_refund_id, v_order.store_id, v_order_id, v_line.id,
      v_line.product_id, v_line.variant_id, v_qty, v_amount_cents,
      v_stock_before, v_stock_after,
      COALESCE(v_line.product_name, 'Item'));
  END LOOP;

  -- Soma exata no centavo; falhar aborta tudo (estoque/caixa voltam).
  IF v_legs_total <> v_refund_total THEN
    RAISE EXCEPTION 'refund_legs_mismatch: as formas somam % centavos e o valor devolvido é % centavos',
      v_legs_total, v_refund_total;
  END IF;
  UPDATE public.pdv_sale_refunds SET total_cents = v_refund_total
   WHERE id = v_refund_id;

  -- Vale: vira crédito da loja, não é dinheiro.
  IF v_voucher_cents > 0 THEN
    LOOP
      v_credit_code := 'VALE-' || upper(substr(
        md5(random()::text || clock_timestamp()::text), 1, 8));
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM public.customer_credits WHERE code = v_credit_code);
    END LOOP;
    v_credit_expires := now() + interval '90 days';
    INSERT INTO public.customer_credits (
      store_id, customer_id, customer_phone, customer_name,
      amount, balance, source_order_id, note, code, expires_at)
    VALUES (
      v_order.store_id, v_order.client_id,
      NULLIF(v_order.metadata->>'customer_phone', ''),
      NULLIF(v_order.metadata->>'customer_name', ''),
      v_voucher_cents::numeric / 100, v_voucher_cents::numeric / 100,
      v_order_id, 'Vale-crédito de reembolso', v_credit_code,
      v_credit_expires)
    RETURNING id INTO v_credit_id;
    UPDATE public.pdv_sale_refunds SET credit_id = v_credit_id
     WHERE id = v_refund_id;
  END IF;

  -- Dinheiro: movimento próprio no turno (nunca sangria/suprimento).
  IF v_cash_cents > 0 THEN
    INSERT INTO public.pdv_movements (
      session_id, store_id, type, amount, payment_method,
      description, order_id, created_by, operator_id,
      authorized_by_operator_id)
    VALUES (
      v_session_id, v_order.store_id, 'refund',
      v_cash_cents::numeric / 100, 'dinheiro',
      'Reembolso de itens: ' || v_reason, v_order_id, auth.uid(),
      v_operator_id, NULLIF(v_manager->>'operator_id', '')::uuid);
  END IF;

  -- Status da venda: parcial × reembolsada, restante reembolsável.
  SELECT COALESCE(SUM(total_cents), 0) INTO v_refunded_total
    FROM public.pdv_sale_refunds
   WHERE order_id = v_order_id AND status = 'active';
  SELECT v_refunded_total + COALESCE(SUM(ROUND(amount * 100)), 0)::bigint
    INTO v_refunded_total
    FROM public.apparel_returns
   WHERE order_id = v_order_id AND cancelled_at IS NULL
     AND mode = 'refund';
  v_status := CASE
    WHEN v_refunded_total >= v_total_paid_cents AND v_total_paid_cents > 0
      THEN 'reembolsada'
    WHEN v_refunded_total > 0 THEN 'parcialmente_reembolsada'
    ELSE NULL END;
  UPDATE public.orders SET refund_status = v_status WHERE id = v_order_id;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name,
    amount, reason, detail, reference_id, session_id, metadata,
    created_by
  ) VALUES (
    v_order.store_id, 'reembolso_itens',
    v_operator_id, v_operator_name,
    NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
    v_refund_total::numeric / 100, v_reason,
    left(format('Reembolso de itens: %s · %s · motivo: %s%s%s',
      v_detail, v_legs_detail, v_reason,
      CASE WHEN v_cash_cents > 0
        THEN format(' · gaveta R$ %s → R$ %s',
               replace(to_char(v_drawer_before, 'FM999999990.00'), '.', ','),
               replace(to_char(v_drawer_after, 'FM999999990.00'), '.', ','))
        ELSE ' · gaveta não mexe' END,
      CASE WHEN v_credit_code IS NOT NULL
        THEN format(' · vale %s até %s', v_credit_code,
               to_char(v_credit_expires, 'DD/MM/YYYY'))
        ELSE '' END), 500),
    v_order_id, v_session_id,
    jsonb_build_object(
      'refund_id', v_refund_id, 'refund_legs', v_legs_norm,
      'refund_total_cents', v_refund_total,
      'drawer_before', v_drawer_before,
      'drawer_after', v_drawer_after,
      'operator_id', v_operator_id,
      'manager_id', NULLIF(v_manager->>'operator_id', ''),
      'refund_status', v_status,
      'remaining_cents', GREATEST(v_total_paid_cents - v_refunded_total, 0)),
    auth.uid()
  );
  IF v_credit_id IS NOT NULL THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name,
      amount, detail, reference_id, metadata, created_by
    ) VALUES (
      v_order.store_id, 'vale_credito_gerado',
      v_operator_id, v_operator_name,
      NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
      v_voucher_cents::numeric / 100,
      format('Vale %s de R$ %s gerado (validade %s)', v_credit_code,
        replace(to_char(v_voucher_cents::numeric / 100, 'FM999999990.00'), '.', ','),
        to_char(v_credit_expires, 'DD/MM/YYYY')),
      v_order_id,
      jsonb_build_object('credit_id', v_credit_id, 'code', v_credit_code,
          'operator_id', v_operator_id,
          'manager_id', NULLIF(v_manager->>'operator_id', '')),
      auth.uid()
    );
  END IF;

  v_result := jsonb_build_object(
    'ok', true, 'refund_id', v_refund_id,
    'refund_total_cents', v_refund_total,
    'refund_legs', v_legs_norm,
    'drawer_before', v_drawer_before,
    'drawer_after', v_drawer_after,
    'credit_id', v_credit_id, 'credit_code', v_credit_code,
    'refund_status', v_status,
    'remaining_cents', GREATEST(v_total_paid_cents - v_refunded_total, 0));
  RETURN v_result;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_close_session(_session_id uuid, _store_id uuid, _pin text, _counted_amount numeric, _expected_amount numeric DEFAULT NULL::numeric, _closing_method text DEFAULT 'open'::text, _denomination_count jsonb DEFAULT NULL::jsonb, _justification text DEFAULT NULL::text)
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
  v_opening_amount numeric;
  v_expected_amount numeric;
  v_justification text := NULLIF(btrim(COALESCE(_justification, '')), '');
BEGIN
  IF _session_id IS NULL OR _store_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;
  IF _counted_amount IS NULL OR _counted_amount < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;

  PERFORM public.pdv_assert_store_owner(_store_id);

  v_verify := jsonb_build_object('ok', true, 'operator_id', NULL, 'operator_name', NULL);

  SELECT status, opening_amount INTO v_status, v_opening_amount
    FROM public.pdv_sessions
    WHERE id = _session_id AND store_id = _store_id;
  IF v_status IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;
  IF v_status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_closed');
  END IF;

  -- Esperado recalculado no servidor (bloco 4 M2): abertura + vendas
  -- em dinheiro sem canceladas + suprimentos − sangrias − reembolsos
  -- em dinheiro (+ cancelamentos de reembolso). O
  -- _expected_amount declarado pelo cliente segue ignorado.
  SELECT COALESCE(v_opening_amount, 0)
       + COALESCE(SUM(amount) FILTER (
           WHERE type = 'sale' AND payment_method = 'dinheiro'
             AND NOT EXISTS (
               SELECT 1 FROM public.orders o
               WHERE o.id = m.order_id AND o.status = 'cancelado')
             AND NOT EXISTS (
               SELECT 1 FROM public.pdv_movements c
               WHERE c.session_id = _session_id
                 AND c.type = 'cancellation'
                 AND c.order_id = m.order_id)), 0)
       + COALESCE(SUM(amount) FILTER (WHERE type = 'suprimento'), 0)
       - COALESCE(SUM(amount) FILTER (WHERE type = 'sangria'), 0)
       - COALESCE(SUM(amount) FILTER (
           WHERE type = 'refund' AND payment_method = 'dinheiro'), 0)
       + COALESCE(SUM(amount) FILTER (
           WHERE type = 'refund_cancel' AND payment_method = 'dinheiro'), 0)
    INTO v_expected_amount
    FROM public.pdv_movements m
    WHERE m.session_id = _session_id AND m.store_id = _store_id;

  -- Item 3: sem tolerância. Diferença exata no centavo; qualquer
  -- valor ≠ R$ 0,00 exige justificativa escrita (mínimo 3 caracteres,
  -- mesma regra da tela) autorizada pelo PIN do gerente acima.
  v_closing_difference := round(_counted_amount - v_expected_amount, 2);
  -- Aba do gerente: PIN só com diferença E interruptor ligado.
  -- Fechamento que bate fecha direto; diferença sem PIN continua
  -- exigindo justificativa escrita abaixo.
  IF v_closing_difference <> 0
     AND public.pdv_manager_pin_required(_store_id, 'fechar_com_diferenca') THEN
    IF _pin IS NULL OR _pin = '' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch');
    END IF;
    SELECT public.pdv_verify_manager_pin(_store_id, _pin) INTO v_verify;
    IF v_verify IS NULL OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false,
        'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
        'retry_after_seconds', NULLIF(v_verify->>'retry_after_seconds', '')::integer);
    END IF;
  END IF;
  v_operator_id := NULLIF(v_verify->>'operator_id', '')::uuid;
  IF v_closing_difference <> 0
     AND (v_justification IS NULL OR length(v_justification) < 3) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'justification_required',
      'closing_difference', v_closing_difference,
      'expected_amount', v_expected_amount
    );
  END IF;

  UPDATE public.pdv_sessions SET
    status = 'closed',
    closed_at = now(),
    closing_amount = _counted_amount,
    closing_difference = v_closing_difference,
    closing_method = _closing_method,
    closing_justification =
      CASE WHEN v_closing_difference <> 0 THEN v_justification ELSE NULL END,
    denomination_count = _denomination_count,
    closed_by_operator_id = v_operator_id
  WHERE id = _session_id AND store_id = _store_id AND status = 'open'
  RETURNING closing_amount, closing_difference
    INTO v_closing_amount, v_closing_difference;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_closed');
  END IF;

  -- Auditoria do fechamento na mesma transação: autorizador é o
  -- gerente do PIN; divergência leva valor exato e justificativa.
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, authorized_by_operator_id,
    authorized_by_name, amount, reason, detail, reference_id,
    session_id, metadata, created_by
  ) VALUES (
    _store_id,
    'fechar_caixa',
    v_operator_id,
    v_verify->>'operator_name',
    abs(v_closing_difference),
    CASE WHEN v_closing_difference <> 0 THEN v_justification ELSE NULL END,
    CASE
      WHEN v_closing_difference = 0 THEN
        format('Fechamento de caixa conferido · diferença R$ 0,00 · contado R$ %s',
          replace(to_char(_counted_amount, 'FM999999990.00'), '.', ','))
      ELSE
        format('Fechamento com divergência de %sR$ %s · contado R$ %s · esperado R$ %s · justificativa: %s',
          CASE WHEN v_closing_difference < 0 THEN '−' ELSE '+' END,
          replace(to_char(abs(v_closing_difference), 'FM999999990.00'), '.', ','),
          replace(to_char(_counted_amount, 'FM999999990.00'), '.', ','),
          replace(to_char(v_expected_amount, 'FM999999990.00'), '.', ','),
          v_justification)
    END,
    _session_id,
    _session_id,
    jsonb_build_object(
      'unit', 'brl',
      'difference', v_closing_difference,
      'counted_amount', _counted_amount,
      'expected_amount', v_expected_amount
    ),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'session_id', _session_id,
    'closing_amount', v_closing_amount,
    'closing_difference', v_closing_difference,
    'expected_amount', v_expected_amount,
    'closed_by_operator_id', v_operator_id
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_assert_cash_received(_store_id uuid, _total numeric, _cash_received numeric, _cash_manager_pin text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_limit numeric;
  v_has_manager boolean;
  v_verify jsonb;
  v_authorizer_id uuid;
  v_authorizer_name text;
BEGIN
  -- Payload antigo / Pix / cartao / dividido: sem recebido, sem regra.
  IF _cash_received IS NULL THEN
    RETURN jsonb_build_object('needs_audit', false);
  END IF;
  IF _cash_received > 1000000 THEN
    RAISE EXCEPTION
      'cash_received_too_high: valor recebido de R$ %s acima do máximo de R$ 1.000.000,00; a venda não confirma com esse valor, nem com PIN de gerente — confira o valor digitado',
      replace(to_char(_cash_received, 'FM999999990.00'), '.', ',');
  END IF;
  IF _cash_received < 0
     OR (_total IS NOT NULL
         AND round(_cash_received * 100) < round(_total * 100)) THEN
    -- Item 1 (resíduos boutique final): erro específico com a
    -- falta exata em centavos (amount_due − recebido).
    RAISE EXCEPTION
      'cash_received_below_total: faltam R$ %s para fechar o pagamento; confira o valor entregue pelo cliente',
      replace(
        to_char(
          GREATEST(round(COALESCE(_total, 0) * 100)
                   - round(_cash_received * 100), 0) / 100.0,
          'FM999999990.00'),
        '.', ',');
  END IF;

  -- Faixa A: mais de 10x o total (amount_due) E mais de R$ 200.
  IF NOT (round(_cash_received * 100) > 10 * round(COALESCE(_total, 0) * 100)
          AND _cash_received > 200) THEN
    RETURN jsonb_build_object('needs_audit', false);
  END IF;

  BEGIN
    SELECT (settings->>'pdv_cash_received_limit')::numeric
      INTO v_limit FROM public.stores WHERE id = _store_id;
  EXCEPTION WHEN OTHERS THEN
    v_limit := NULL;
  END;
  IF v_limit IS NULL OR v_limit <= 0 THEN
    v_limit := 1000;
  END IF;

  -- Faixa A sem passar do limite da loja: confirmacao da tela basta.
  IF round(_cash_received * 100) <= round(v_limit * 100) THEN
    RETURN jsonb_build_object('needs_audit', false, 'limit', v_limit);
  END IF;

  -- Faixa B: PIN de gerente + Auditoria. Bootstrap sem gerente nao
  -- tem PIN para pedir; service_role (testes/edge) nao digita PIN.
  SELECT EXISTS (SELECT 1 FROM public.pdv_operators
                  WHERE store_id = _store_id AND role = 'gerente'
                    AND active = true)
    INTO v_has_manager;
  IF v_has_manager AND COALESCE(auth.role(), '') <> 'service_role'
     AND public.pdv_manager_pin_required(_store_id, 'recebido_alto') THEN
    IF _cash_manager_pin IS NULL OR btrim(_cash_manager_pin) = '' THEN
      RAISE EXCEPTION
        'cash_manager_pin_required: valor recebido de R$ %s muito alto para o total de R$ %s e acima do limite de R$ %s da loja; um gerente precisa autorizar o recebimento com o PIN',
        replace(to_char(_cash_received, 'FM999999990.00'), '.', ','),
        replace(to_char(COALESCE(_total, 0), 'FM999999990.00'), '.', ','),
        replace(to_char(v_limit, 'FM999999990.00'), '.', ',');
    END IF;
    v_verify := public.pdv_verify_manager_pin(_store_id, _cash_manager_pin);
    IF v_verify IS NULL
       OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
      IF v_verify->>'error' = 'pin_locked' THEN
        RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos',
          COALESCE(v_verify->>'retry_after_seconds', '900');
      END IF;
      RAISE EXCEPTION 'cash_manager_pin_invalid';
    END IF;
    v_authorizer_id := NULLIF(v_verify->>'operator_id', '')::uuid;
    v_authorizer_name := v_verify->>'operator_name';
  END IF;

  RETURN jsonb_build_object(
    'needs_audit', true,
    'limit', v_limit,
    'authorizer_id', v_authorizer_id,
    'authorizer_name', v_authorizer_name);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_voucher_lock_validate(_store_id uuid, _code text, _amount_cents bigint, _manager_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_code text := public.pdv_voucher_normalize_code(_code);
  v record;
  v_manager jsonb := jsonb_build_object('operator_id', NULL, 'name', NULL);
  v_limit bigint;
BEGIN
  IF _amount_cents IS NULL OR _amount_cents <= 0 THEN
    RAISE EXCEPTION 'voucher_invalid_amount: informe quanto do vale entra na venda';
  END IF;
  SELECT * INTO v FROM public.customer_credits
   WHERE store_id = _store_id AND upper(code) = v_code FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'voucher_not_found: vale não encontrado nesta loja (vale de outra loja não é aceito aqui)';
  END IF;
  PERFORM public.pdv_voucher_expire_if_due(v.id);
  SELECT * INTO v FROM public.customer_credits
   WHERE id = v.id FOR UPDATE;
  IF v.status = 'cancelled' THEN
    RAISE EXCEPTION 'voucher_cancelled: vale % foi cancelado', v.code;
  END IF;
  IF v.status = 'expired'
     OR (v.expires_at IS NOT NULL AND v.expires_at <= now()) THEN
    RAISE EXCEPTION 'voucher_expired: vale % venceu em %',
      v.code, to_char(v.expires_at, 'DD/MM/YYYY');
  END IF;
  IF v.balance_cents <= 0 OR v.status = 'redeemed' THEN
    RAISE EXCEPTION 'voucher_redeemed: vale % já foi usado por completo', v.code;
  END IF;
  IF _amount_cents > v.balance_cents THEN
    RAISE EXCEPTION 'voucher_insufficient_balance: vale % tem saldo de % e a venda pede %',
      v.code, v.balance_cents / 100.0, _amount_cents / 100.0;
  END IF;
  v_limit := public.pdv_voucher_pin_limit_cents(_store_id);
  IF _amount_cents > v_limit
     AND public.pdv_manager_pin_required(_store_id, 'vale_acima_limite')
     AND COALESCE(auth.role(), '') <> 'service_role' THEN
    v_manager := public.apparel_assert_manager(_store_id, _manager_pin);
  END IF;
  RETURN jsonb_build_object(
    'voucher_id', v.id, 'code', v.code,
    'balance_before_cents', v.balance_cents,
    'initial_amount_cents', v.initial_amount_cents,
    'expires_at', v.expires_at,
    'pin_limit_cents', v_limit,
    'manager_id', NULLIF(v_manager->>'operator_id', ''),
    'manager_name', v_manager->>'name');
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_set_store_segment(_store_id uuid, _segment text, _manager_pin text DEFAULT NULL::text, _reason text DEFAULT NULL::text)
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
  IF public.pdv_manager_pin_required(_store_id, 'trocar_segmento')
     AND EXISTS (SELECT 1 FROM public.pdv_operators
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
                    || jsonb_build_object('pdv_segment', _segment)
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
$function$
;

CREATE OR REPLACE FUNCTION public.apparel_adjust_variant_stock(_variant_id uuid, _delta numeric, _reason text, _manager_pin text DEFAULT NULL::text, _min_stock_qty numeric DEFAULT NULL::numeric, _manager_id uuid DEFAULT NULL::uuid, _operator_id uuid DEFAULT NULL::uuid, _idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store uuid;
  v_before numeric;
  v_after numeric;
  v_manager jsonb;
  v_reason text := left(NULLIF(btrim(COALESCE(_reason, '')), ''), 200);
  v_existing record;
  v_operator_name text;
BEGIN
  SELECT p.store_id, v.stock_qty INTO v_store, v_before
    FROM public.product_variants v
    JOIN public.products p ON p.id = v.product_id
   WHERE v.id = _variant_id
   FOR UPDATE OF v;
  IF v_store IS NULL THEN RAISE EXCEPTION 'variant_not_found'; END IF;
  PERFORM public.pdv_assert_store_owner(v_store);

  -- Replay idempotente: mesma chave = mesmo gesto já gravado.
  -- Devolve antes/depois originais sem mexer no saldo de novo.
  IF _idempotency_key IS NOT NULL AND btrim(_idempotency_key) <> '' THEN
    SELECT before_qty, after_qty, delta INTO v_existing
      FROM public.stock_movements
     WHERE idempotency_key = _idempotency_key
       AND variant_id = _variant_id
       AND store_id = v_store;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true, 'variant_id', _variant_id,
        'before_qty', v_existing.before_qty,
        'stock_qty', v_existing.after_qty,
        'delta', v_existing.delta,
        'idempotent_replay', true);
    END IF;
  END IF;

  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'stock_adjust_reason_required: informe o motivo do ajuste';
  END IF;
  IF _delta IS NULL OR _delta = 0 OR _delta <> trunc(_delta) THEN
    RAISE EXCEPTION 'invalid_delta: informe quanto entra ou sai, em peças inteiras';
  END IF;
  IF _min_stock_qty IS NOT NULL AND _min_stock_qty < 0 THEN
    RAISE EXCEPTION 'invalid_min_stock';
  END IF;
  -- Operador autor, quando informado, precisa ser da loja.
  IF _operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
     WHERE id = _operator_id AND store_id = v_store
  ) THEN
    RAISE EXCEPTION 'operator_not_in_store';
  END IF;

  -- Nome do operador autor buscado no servidor (snapshot na
  -- Auditoria: não depende da lista de operadores na leitura).
  IF _operator_id IS NOT NULL THEN
    SELECT name INTO v_operator_name FROM public.pdv_operators
     WHERE id = _operator_id AND store_id = v_store;
  END IF;

  IF public.pdv_manager_pin_required(v_store, 'ajustar_estoque') THEN
    v_manager := public.apparel_assert_selected_manager(
      v_store, _manager_id, _manager_pin);
  ELSE
    v_manager := jsonb_build_object('operator_id', NULL, 'name', NULL);
  END IF;

  v_after := v_before + _delta;
  IF v_after < 0 THEN
    RAISE EXCEPTION 'insufficient_stock: saldo ficaria negativo (% → %)',
      v_before, v_after;
  END IF;

  UPDATE public.product_variants
     SET stock_qty = v_after,
         min_stock_qty = COALESCE(_min_stock_qty, min_stock_qty),
         updated_at = now()
   WHERE id = _variant_id;

  INSERT INTO public.stock_movements
    (store_id, variant_id, delta, reason, operator_id, pdv_operator_id,
     manager_operator_id, manager_name, note, reason_text,
     before_qty, after_qty, idempotency_key)
  VALUES
    (v_store, _variant_id, _delta, 'adjust', auth.uid(), _operator_id,
     NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
     'adjust:' || left(v_reason, 190), v_reason,
     v_before, v_after,
     NULLIF(btrim(COALESCE(_idempotency_key, '')), ''));

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id,
    authorized_by_name, amount, reason, detail, metadata, created_by
  ) VALUES (
    v_store, 'ajustar_estoque', _operator_id, v_operator_name,
    NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
    ABS(_delta), v_reason,
    format('%s: ajuste %s%s un (%s → %s)',
      public.apparel_variant_label(_variant_id),
      CASE WHEN _delta > 0 THEN '+' ELSE '' END, _delta,
      v_before, v_after),
    jsonb_build_object(
      'variant_id', _variant_id, 'delta', _delta,
      'before_qty', v_before, 'after_qty', v_after,
      'min_stock_qty', _min_stock_qty,
      'operator_id', _operator_id,
      'manager_id', NULLIF(v_manager->>'operator_id', ''),
      'idempotency_key', NULLIF(btrim(COALESCE(_idempotency_key, '')), '')),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true, 'variant_id', _variant_id,
    'before_qty', v_before, 'stock_qty', v_after, 'delta', _delta,
    'manager_id', NULLIF(v_manager->>'operator_id', ''),
    'operator_id', _operator_id,
    'idempotent_replay', false);
END;
$function$
;
