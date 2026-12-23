-- Correções do reteste 23/12/2026 (versão 1.27.48 -> 1.27.49).
-- P0 perfil "Dono no caixa" não salvava; P0 auditoria/relatório
-- (caixa x garçom x autorizador); P0 resumo do turno; P1 taxa de
-- serviço vale a da ABERTURA da comanda (decisão do Renner:
-- mudar a configuração só afeta comandas novas, nunca recalcula
-- silenciosamente comanda aberta — 58,90 não vira 64,79).
-- Delivery intacto e desligado: nada aqui toca pedido de
-- delivery, taxa de entrega, repasse ou vitrine.

-- ── P0: salvar "Dono no caixa" (0/11) retornava
-- "Valor fora do permitido" e as 6 alterações não salvavam.
-- Causa raiz: pdv_set_manager_pin_actions grava o evento
-- 'gerente_pin_config_alterada', que NÃO estava no CHECK de
-- pdv_audit_events (nem na whitelist de pdv_log_audit_event) —
-- a transação inteira caía na violação de constraint.
ALTER TABLE public.pdv_audit_events
  DROP CONSTRAINT IF EXISTS pdv_audit_events_event_type_check;
ALTER TABLE public.pdv_audit_events
  ADD CONSTRAINT pdv_audit_events_event_type_check CHECK (event_type = ANY (ARRAY[
    'sangria','suprimento','desconto_acima_limite','remover_item','limpar_venda',
    'cancelar_venda','abrir_caixa','fechar_caixa','alterar_preco','ajustar_estoque',
    'produto_criado','produto_editado','produto_excluido','operador_criado',
    'operador_editado','operador_desativado','operador_ativado','pin_recusado',
    'backoffice_liberado','barcode_link','barcode_change','limite_desconto_alterado',
    'teto_gaveta_alterado','recebido_acima_limite','segmento_alterado',
    'troca_boutique','devolucao_boutique','vale_credito_gerado',
    'vale_credito_resgatado','vale_credito_estornado','vale_credito_cancelado',
    'vale_credito_expirado','reembolso_boutique','reembolso_cancelado',
    'reembolso_itens','item_comanda_cancelado','item_comanda_remocao_recusada',
    'taxa_servico_alterada','pagamento_parcial_comanda',
    'estorno_pagamento_parcial','desconto_comanda',
    'gerente_pin_config_alterada']));

-- ── P1: snapshot da taxa na abertura da comanda.
ALTER TABLE public.pdv_tabs
  ADD COLUMN IF NOT EXISTS service_fee_enabled boolean,
  ADD COLUMN IF NOT EXISTS service_fee_percent numeric;

-- Comanda já aberta na hora da migration congela a taxa vigente
-- naquele momento (a que ela já exibia/cobrava) e não muda mais.
UPDATE public.pdv_tabs t
   SET service_fee_enabled =
         COALESCE((public.pdv_service_fee_config(t.store_id)->>'enabled')::boolean, false),
       service_fee_percent =
         COALESCE((public.pdv_service_fee_config(t.store_id)->>'percent')::numeric, 0)
 WHERE t.status = 'open' AND t.service_fee_enabled IS NULL;

CREATE OR REPLACE FUNCTION public.pdv_tab_fee_snapshot()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _cfg jsonb;
BEGIN
  IF NEW.service_fee_enabled IS NULL THEN
    _cfg := public.pdv_service_fee_config(NEW.store_id);
    NEW.service_fee_enabled :=
      COALESCE((_cfg->>'enabled')::boolean, false);
    NEW.service_fee_percent :=
      COALESCE((_cfg->>'percent')::numeric, 0);
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_tab_fee_snapshot() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS pdv_tabs_fee_snapshot ON public.pdv_tabs;
CREATE TRIGGER pdv_tabs_fee_snapshot
  BEFORE INSERT ON public.pdv_tabs
  FOR EACH ROW EXECUTE FUNCTION public.pdv_tab_fee_snapshot();

-- Configuração de taxa que vale para ESTA comanda (snapshot da
-- abertura; sem snapshot, a config atual da loja).
CREATE OR REPLACE FUNCTION public.pdv_tab_service_fee_config(_tab_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN t.service_fee_enabled IS NOT NULL THEN jsonb_build_object(
      'enabled', t.service_fee_enabled,
      'percent', LEAST(30, GREATEST(0, COALESCE(t.service_fee_percent, 0))))
    ELSE public.pdv_service_fee_config(t.store_id)
  END
  FROM public.pdv_tabs t WHERE t.id = _tab_id;
$function$;
REVOKE ALL ON FUNCTION public.pdv_tab_service_fee_config(uuid)
  FROM PUBLIC, anon, authenticated;


-- ── P0: caixa correto na auditoria (turno aberto; nunca nome da loja).
CREATE OR REPLACE FUNCTION public.pdv_resolve_cashier_operator(_store_id uuid, _session_id uuid, _operator_id uuid, _operator_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _id uuid; _name text;
BEGIN
  IF _operator_id IS NOT NULL THEN
    SELECT id, name INTO _id, _name FROM public.pdv_operators
     WHERE id = _operator_id AND store_id = _store_id AND active IS NOT FALSE;
    IF _id IS NULL THEN
      RAISE EXCEPTION 'invalid_operator: operador não pertence a esta loja ou está inativo';
    END IF;
    RETURN jsonb_build_object('operator_id', _id, 'operator_name', _name, 'source', 'pin');
  END IF;
  IF _session_id IS NOT NULL THEN
    SELECT o.id, o.name INTO _id, _name
      FROM public.pdv_sessions s
      JOIN public.pdv_operators o ON o.id = s.opened_by_operator_id
     WHERE s.id = _session_id AND s.store_id = _store_id AND o.active IS NOT FALSE;
    IF _id IS NOT NULL THEN
      RETURN jsonb_build_object('operator_id', _id, 'operator_name', _name, 'source', 'session');
    END IF;
  END IF;
  -- Sem operador/sessão informados, o caixa é quem abriu o turno
  -- aberto da loja (quando há exatamente um) — desconto, remoção
  -- e backoffice não informavam a sessão e caíam no nome do
  -- perfil do dono, que pode ser o nome da loja (P0 23/12/2026).
  SELECT o.id, o.name INTO _id, _name
    FROM public.pdv_sessions s
    JOIN public.pdv_operators o ON o.id = s.opened_by_operator_id
   WHERE s.store_id = _store_id AND s.status = 'open'
     AND o.active IS NOT FALSE
   ORDER BY s.opened_at DESC
   LIMIT 2;
  IF _id IS NOT NULL AND (
    SELECT COUNT(*) FROM public.pdv_sessions
     WHERE store_id = _store_id AND status = 'open') = 1 THEN
    RETURN jsonb_build_object('operator_id', _id,
      'operator_name', _name, 'source', 'open_session');
  END IF;
  _id := NULL;
  _name := NULLIF(left(btrim(COALESCE(_operator_name, '')), 120), '');
  -- Nome da loja nunca é nome de operador.
  IF _name IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.stores
     WHERE id = _store_id AND lower(btrim(name)) = lower(_name)) THEN
    _name := NULL;
  END IF;
  IF _name IS NULL AND auth.uid() IS NOT NULL THEN
    SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''))
      INTO _name FROM public.profiles WHERE user_id = auth.uid() LIMIT 1;
    IF _name IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.stores
       WHERE id = _store_id AND lower(btrim(name)) = lower(_name)) THEN
      _name := NULL;
    END IF;
  END IF;
  RETURN jsonb_build_object('operator_id', NULL,
    'operator_name', COALESCE(_name, 'Dono da loja'), 'source', 'owner');
END;
$function$
;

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
  v_id uuid; v_op jsonb; v_operator_name text := left(NULLIF(_payload->>'operator_name', ''), 120);
BEGIN
  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'store_id é obrigatório';
  END IF;
  PERFORM public.pdv_assert_store_owner(v_store_id);
  v_op := public.pdv_resolve_cashier_operator(
    v_store_id, NULLIF(_payload->>'session_id', '')::uuid, v_operator_id, v_operator_name);
  v_operator_id := NULLIF(v_op->>'operator_id', '')::uuid;
  v_operator_name := v_op->>'operator_name';

  IF v_event_type NOT IN (
    'sangria', 'suprimento', 'desconto_acima_limite', 'remover_item',
    'limpar_venda', 'cancelar_venda', 'abrir_caixa', 'fechar_caixa',
    'alterar_preco', 'ajustar_estoque', 'produto_criado',
    'produto_editado', 'produto_excluido', 'operador_criado',
    'operador_editado', 'operador_desativado', 'operador_ativado',
    'pin_recusado', 'backoffice_liberado',
    'barcode_link', 'barcode_change',
    'limite_desconto_alterado', 'teto_gaveta_alterado',
    'recebido_acima_limite', 'segmento_alterado',
    'gerente_pin_config_alterada'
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
          operator_name, v_operator_name),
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
    v_operator_name,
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
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_set_manager_pin_actions(_store_id uuid, _actions jsonb, _manager_pin text DEFAULT NULL::text)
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
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name,
    detail, metadata, created_by
  ) VALUES (
    _store_id, 'gerente_pin_config_alterada',
    NULLIF(public.pdv_resolve_cashier_operator(
      _store_id, NULL, NULL, NULL)->>'operator_id', '')::uuid,
    public.pdv_resolve_cashier_operator(
      _store_id, NULL, NULL, NULL)->>'operator_name',
    NULLIF(v_manager->>'operator_id', '')::uuid,
    v_manager->>'operator_name',
    'Configuração de PIN do gerente alterada',
    jsonb_build_object('before', v_old, 'after', v_clean),
    auth.uid()
  );
  RETURN jsonb_build_object('ok', true, 'actions', v_clean);
END;
$function$
;

-- ── P0/P1: taxa com operador (caixa) e autorizador separados.
CREATE OR REPLACE FUNCTION public.pdv_set_service_fee(_store_id uuid, _enabled boolean, _percent numeric, _manager_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _verify jsonb;
  _has_manager boolean;
  _percent numeric := LEAST(30, GREATEST(0, COALESCE(_percent, 10)));
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  SELECT EXISTS (
    SELECT 1 FROM public.pdv_operators
     WHERE store_id = _store_id AND role = 'gerente' AND active = true
  ) INTO _has_manager;
  IF _has_manager THEN
    IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
      RAISE EXCEPTION 'manager_pin_required: taxa de serviço pede PIN do gerente';
    END IF;
    _verify := public.pdv_verify_manager_pin(_store_id, btrim(_manager_pin));
    IF NOT COALESCE((_verify->>'ok')::boolean, false) THEN
      RAISE EXCEPTION 'manager_pin_invalid: PIN do gerente incorreto';
    END IF;
  END IF;
  UPDATE public.stores
     SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object(
       'pdv_service_fee', jsonb_build_object(
         'enabled', COALESCE(_enabled, false), 'percent', _percent))
   WHERE id = _store_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, detail, created_by
  ) VALUES (
    _store_id, 'taxa_servico_alterada',
    NULLIF(public.pdv_resolve_cashier_operator(
      _store_id, NULL, NULL, NULL)->>'operator_id', '')::uuid,
    public.pdv_resolve_cashier_operator(
      _store_id, NULL, NULL, NULL)->>'operator_name',
    NULLIF(_verify->>'operator_id', '')::uuid,
    _verify->>'operator_name',
    format('Taxa de serviço %s · %s%% · vale para comandas novas (comanda aberta mantém a taxa da abertura)', 
           CASE WHEN COALESCE(_enabled, false) THEN 'ligada' ELSE 'desligada' END,
           trim(to_char(_percent, 'FM999990.00'))),
    auth.uid()
  );
  RETURN public.pdv_service_fee_config(_store_id);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_tab_account(_tab_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _tab record; _subtotal numeric; _discount numeric;
  _cfg jsonb; _fee numeric := 0; _total numeric; _paid numeric;
BEGIN
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _tab_id;
  IF _tab IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  SELECT COALESCE(SUM(quantity * unit_price), 0) INTO _subtotal
    FROM public.pdv_tab_items WHERE tab_id = _tab_id;
  _subtotal := ROUND(_subtotal, 2);
  _discount := LEAST(_subtotal, GREATEST(0, COALESCE(_tab.checkout_discount, 0)));
  _cfg := public.pdv_tab_service_fee_config(_tab_id);
  IF COALESCE((_cfg->>'enabled')::boolean, false) THEN
    _fee := ROUND(GREATEST(_subtotal - _discount, 0)
      * COALESCE((_cfg->>'percent')::numeric, 0) / 100, 2);
  END IF;
  _total := GREATEST(_subtotal - _discount, 0) + _fee;
  SELECT COALESCE(SUM(amount), 0) INTO _paid
    FROM public.pdv_tab_payments
   WHERE tab_id = _tab_id AND voided_at IS NULL;
  RETURN jsonb_build_object(
    'store_id', _tab.store_id, 'status', _tab.status,
    'subtotal', _subtotal, 'discount', _discount,
    'discount_pct', _tab.checkout_discount_pct,
    'discount_authorized',
      public.pdv_tab_discount_authorized(_tab_id, _subtotal, _discount),
    'discount_authorized_by_name',
      _tab.checkout_discount_authorized_by_name,
    'service_fee', _fee,
    'service_fee_percent', CASE WHEN _fee > 0 THEN (_cfg->>'percent')::numeric END,
    'service_fee_enabled', COALESCE((_cfg->>'enabled')::boolean, false),
    'total', _total, 'paid', ROUND(_paid, 2),
    'balance', ROUND(_total - _paid, 2));
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_tab_set_discount(_tab_id uuid, _discount numeric, _manager_pin text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _tab record; _account jsonb; _subtotal numeric; _op jsonb; _verify jsonb;
  _pct numeric; _changed boolean; _new_authorization boolean := false;
BEGIN
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _tab_id AND status = 'open' FOR UPDATE;
  IF _tab IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_tab.store_id);
  _op := public.pdv_resolve_cashier_operator(_tab.store_id, NULL, _operator_id, _operator_name);
  _operator_id := NULLIF(_op->>'operator_id', '')::uuid;
  _operator_name := _op->>'operator_name';
  SELECT COALESCE(SUM(quantity * unit_price), 0) INTO _subtotal
    FROM public.pdv_tab_items WHERE tab_id = _tab_id;
  _subtotal := ROUND(_subtotal, 2);
  IF COALESCE(_discount, -1) < 0 OR _discount > _subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', _discount;
  END IF;
  _pct := CASE WHEN _subtotal > 0
    THEN ROUND(ROUND(_discount, 2) / _subtotal * 100, 4) ELSE 0 END;
  _changed := ROUND(_discount, 2) <> COALESCE(_tab.checkout_discount, 0)
    OR COALESCE(_tab.checkout_discount_pct, -1) <> _pct;
  -- Mesmo desconto já autorizado: não pede PIN nem audita de novo.
  IF NOT _changed
     AND public.pdv_tab_discount_authorized(_tab_id, _subtotal, ROUND(_discount, 2)) THEN
    RETURN public.pdv_tab_account(_tab_id);
  END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_discount_manager_pin(_tab.store_id, _subtotal, _discount, _manager_pin);
  END IF;
  IF NULLIF(btrim(COALESCE(_manager_pin, '')), '') IS NOT NULL
     AND COALESCE(auth.role(), '') = 'authenticated' THEN
    _verify := public.pdv_verify_manager_pin(_tab.store_id, btrim(_manager_pin));
    _new_authorization := COALESCE((_verify->>'ok')::boolean, false);
  END IF;
  UPDATE public.pdv_tabs SET
      checkout_discount = ROUND(_discount, 2),
      checkout_discount_pct = _pct,
      checkout_discount_authorized_by_operator_id =
        CASE WHEN _new_authorization
             THEN NULLIF(_verify->>'operator_id', '')::uuid
             WHEN ROUND(_discount, 2) = 0 THEN NULL
             ELSE checkout_discount_authorized_by_operator_id END,
      checkout_discount_authorized_by_name =
        CASE WHEN _new_authorization THEN _verify->>'operator_name'
             WHEN ROUND(_discount, 2) = 0 THEN NULL
             ELSE checkout_discount_authorized_by_name END,
      checkout_discount_authorized_subtotal =
        CASE WHEN _new_authorization THEN _subtotal
             WHEN ROUND(_discount, 2) = 0 THEN NULL
             ELSE checkout_discount_authorized_subtotal END,
      checkout_discount_authorized_discount =
        CASE WHEN _new_authorization THEN ROUND(_discount, 2)
             WHEN ROUND(_discount, 2) = 0 THEN NULL
             ELSE checkout_discount_authorized_discount END,
      checkout_discount_authorized_at =
        CASE WHEN _new_authorization THEN now()
             WHEN ROUND(_discount, 2) = 0 THEN NULL
             ELSE checkout_discount_authorized_at END,
      updated_at = now()
   WHERE id = _tab_id;
  _account := public.pdv_tab_account(_tab_id);
  IF (_account->>'paid')::numeric > (_account->>'total')::numeric + 0.004 THEN
    RAISE EXCEPTION 'discount_below_paid: já foi pago R$ % nesta comanda; o desconto novo deixaria o total abaixo do pago. Estorne um pagamento parcial com o gerente antes.',
      replace(to_char((_account->>'paid')::numeric, 'FM999999990.00'), '.', ',');
  END IF;
  IF _changed OR _new_authorization THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name, amount, detail,
      reference_id, metadata, created_by)
    VALUES (_tab.store_id, 'desconto_comanda', _operator_id, _operator_name,
      NULLIF(_verify->>'operator_id', '')::uuid, _verify->>'operator_name',
      ROUND(_discount, 2),
      format('Desconto da comanda definido em R$ %s (total R$ %s, já pago R$ %s)',
        replace(to_char(_discount, 'FM999999990.00'), '.', ','),
        replace(to_char((_account->>'total')::numeric, 'FM999999990.00'), '.', ','),
        replace(to_char((_account->>'paid')::numeric, 'FM999999990.00'), '.', ',')),
      _tab_id, jsonb_build_object('tab_id', _tab_id, 'account', _account,
        'discount_pct', _pct,
        'waiter_operator_id', _tab.opened_by_operator_id,
        'waiter_operator_name', _tab.opened_by_operator_name), auth.uid());
  END IF;
  RETURN _account;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_remove_tab_item_cashier(_item_id uuid, _manager_pin text, _reason text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text, _idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _row record; _verify jsonb; _op jsonb; _table_label text;
  _key text := NULLIF(btrim(COALESCE(_idempotency_key, '')), '');
  _existing record; _old_subtotal numeric; _new_subtotal numeric;
  _pct numeric; _new_discount numeric; _cfg jsonb; _fee numeric := 0;
  _new_total numeric; _paid numeric; _allocated numeric;
  _account jsonb;
BEGIN
  IF _key IS NOT NULL THEN
    SELECT * INTO _existing FROM public.pdv_audit_events
     WHERE metadata->>'removal_key' = _key
       AND event_type = 'item_comanda_cancelado'
     ORDER BY created_at DESC LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'replayed', true,
        'account', public.pdv_tab_account(_existing.reference_id));
    END IF;
  END IF;
  IF NULLIF(btrim(COALESCE(_manager_pin, '')), '') IS NULL THEN
    RAISE EXCEPTION 'manager_pin_required: remover item da comanda pelo caixa pede PIN do gerente';
  END IF;
  IF length(btrim(COALESCE(_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'reason_required: informe o motivo da remoção do item';
  END IF;
  SELECT i.*, t.store_id, t.status AS tab_status, t.customer_name,
         t.table_id, t.code, t.checkout_discount, t.checkout_discount_pct
    INTO _row FROM public.pdv_tab_items i
    JOIN public.pdv_tabs t ON t.id = i.tab_id WHERE i.id = _item_id FOR UPDATE OF i, t;
  IF _row.id IS NULL THEN
    RAISE EXCEPTION 'item_not_found: este item já não está na comanda; atualize a tela';
  END IF;
  PERFORM public.pdv_assert_store_owner(_row.store_id);
  IF _row.tab_status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open: a comanda já foi fechada; o item faz parte do histórico da venda';
  END IF;
  _verify := public.pdv_verify_manager_pin(_row.store_id, btrim(_manager_pin));
  IF NOT COALESCE((_verify->>'ok')::boolean, false) THEN
    RAISE EXCEPTION 'manager_pin_invalid: PIN do gerente incorreto';
  END IF;
  _op := public.pdv_resolve_cashier_operator(_row.store_id, NULL, _operator_id, _operator_name);
  SELECT label INTO _table_label FROM public.pdv_tables WHERE id = _row.table_id;

  SELECT COALESCE(SUM(quantity * unit_price), 0) INTO _old_subtotal
    FROM public.pdv_tab_items WHERE tab_id = _row.tab_id;
  _old_subtotal := ROUND(_old_subtotal, 2);
  _new_subtotal := ROUND(_old_subtotal - _row.quantity * _row.unit_price, 2);
  _pct := COALESCE(_row.checkout_discount_pct,
    CASE WHEN _old_subtotal > 0
      THEN COALESCE(_row.checkout_discount, 0) / _old_subtotal * 100 ELSE 0 END);
  _new_discount := ROUND(_new_subtotal * _pct / 100, 2);
  _cfg := public.pdv_tab_service_fee_config(_row.tab_id);
  IF COALESCE((_cfg->>'enabled')::boolean, false) THEN
    _fee := ROUND(GREATEST(_new_subtotal - _new_discount, 0)
      * COALESCE((_cfg->>'percent')::numeric, 0) / 100, 2);
  END IF;
  _new_total := GREATEST(_new_subtotal - _new_discount, 0) + _fee;
  SELECT COALESCE(SUM(amount), 0) INTO _paid
    FROM public.pdv_tab_payments
   WHERE tab_id = _row.tab_id AND voided_at IS NULL;
  _paid := ROUND(_paid, 2);
  SELECT COALESCE(SUM((a->>'amount')::numeric), 0) INTO _allocated
    FROM public.pdv_tab_payments p,
         jsonb_array_elements(COALESCE(p.allocations, '[]'::jsonb)) a
   WHERE p.tab_id = _row.tab_id AND p.voided_at IS NULL
     AND (a->>'tab_item_id')::uuid = _row.id;

  -- Recusa visível e auditada (nunca silêncio, nunca saldo negativo).
  IF _paid > _new_total + 0.004 OR _allocated > 0 THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name, amount, reason, detail,
      reference_id, metadata, created_by)
    VALUES (_row.store_id, 'item_comanda_remocao_recusada',
      NULLIF(_op->>'operator_id', '')::uuid, _op->>'operator_name',
      NULLIF(_verify->>'operator_id', '')::uuid, _verify->>'operator_name',
      _row.quantity * _row.unit_price, left(btrim(_reason), 200),
      left(format('%s · %s · remoção recusada: já pago R$ %s, novo total R$ %s, diferença R$ %s%s',
        COALESCE(_table_label, 'Comanda no nome'), _row.name,
        replace(to_char(_paid, 'FM999999990.00'), '.', ','),
        replace(to_char(_new_total, 'FM999999990.00'), '.', ','),
        replace(to_char(GREATEST(_paid - _new_total, 0), 'FM999999990.00'), '.', ','),
        CASE WHEN _allocated > 0
          THEN ' · item já pago por seleção (R$ '
            || replace(to_char(_allocated, 'FM999999990.00'), '.', ',') || ')'
          ELSE '' END), 500),
      _row.tab_id,
      jsonb_build_object('tab_id', _row.tab_id, 'item_id', _row.id,
        'result', 'refused', 'paid', _paid, 'new_total', _new_total,
        'allocated', _allocated,
        'waiter_operator_id', _row.operator_id,
        'waiter_operator_name', _row.operator_name),
      auth.uid());
    RETURN jsonb_build_object('ok', false,
      'error', CASE WHEN _allocated > 0 AND _paid <= _new_total + 0.004
        THEN 'item_already_paid' ELSE 'paid_above_new_total' END,
      'message', CASE WHEN _allocated > 0 AND _paid <= _new_total + 0.004
        THEN format('Não removido: "%s" já foi pago por seleção nesta comanda. Estorne esse pagamento parcial com o gerente antes de remover.', _row.name)
        ELSE format('Não removido: já foi pago R$ %s e o novo total seria R$ %s (diferença de R$ %s). Estorne um pagamento parcial com o gerente antes de remover.',
          replace(to_char(_paid, 'FM999999990.00'), '.', ','),
          replace(to_char(_new_total, 'FM999999990.00'), '.', ','),
          replace(to_char(_paid - _new_total, 'FM999999990.00'), '.', ',')) END,
      'paid', _paid, 'new_total', _new_total,
      'difference', ROUND(GREATEST(_paid - _new_total, 0), 2),
      'account', public.pdv_tab_account(_row.tab_id));
  END IF;

  DELETE FROM public.pdv_tab_items WHERE id = _item_id;
  -- Desconto percentual recalcula na nova base; autorização segue
  -- válida (base menor, mesmo percentual, gerente da remoção auditado).
  UPDATE public.pdv_tabs SET
      checkout_discount = _new_discount,
      checkout_discount_pct = CASE WHEN _new_discount > 0 THEN _pct ELSE checkout_discount_pct END,
      checkout_discount_authorized_subtotal =
        CASE WHEN checkout_discount_authorized_by_operator_id IS NOT NULL
             THEN _new_subtotal ELSE checkout_discount_authorized_subtotal END,
      checkout_discount_authorized_discount =
        CASE WHEN checkout_discount_authorized_by_operator_id IS NOT NULL
             THEN _new_discount ELSE checkout_discount_authorized_discount END,
      updated_at = now()
   WHERE id = _row.tab_id;
  IF _row.sent_to_kitchen_at IS NOT NULL THEN
    INSERT INTO public.pdv_kitchen_print_jobs (store_id, tab_id, payload, idempotency_key)
    VALUES (_row.store_id, _row.tab_id, jsonb_build_object(
      'kind', 'waiter_cancel', 'table_label', _table_label, 'tab_code', _row.code,
      'tab_kind', CASE WHEN _row.table_id IS NULL THEN 'nome' ELSE 'mesa' END,
      'customer_name', _row.customer_name, 'operator_name', _row.operator_name,
      'items', jsonb_build_array(jsonb_build_object('id', _row.id, 'name', _row.name,
        'quantity', _row.quantity, 'addons', COALESCE(_row.addons, '[]'::jsonb),
        'observations', _row.observations))),
      'cancel:' || _item_id::text)
    ON CONFLICT (store_id, idempotency_key) DO NOTHING;
  END IF;
  _account := public.pdv_tab_account(_row.tab_id);
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, reason, detail,
    reference_id, metadata, created_by)
  VALUES (_row.store_id, 'item_comanda_cancelado',
    NULLIF(_op->>'operator_id', '')::uuid, _op->>'operator_name',
    NULLIF(_verify->>'operator_id', '')::uuid, _verify->>'operator_name',
    _row.quantity * _row.unit_price, left(btrim(_reason), 200),
    left(format('%s · %s · item removido pelo caixa%s · novo total R$ %s, já pago R$ %s, saldo R$ %s',
      COALESCE(_table_label, 'Comanda no nome'), _row.name,
      CASE WHEN _row.operator_name IS NOT NULL THEN ' · lançado por ' || _row.operator_name ELSE '' END,
      replace(to_char((_account->>'total')::numeric, 'FM999999990.00'), '.', ','),
      replace(to_char((_account->>'paid')::numeric, 'FM999999990.00'), '.', ','),
      replace(to_char((_account->>'balance')::numeric, 'FM999999990.00'), '.', ',')), 500),
    _row.tab_id,
    jsonb_build_object('tab_id', _row.tab_id, 'item_id', _row.id,
      'result', 'removed', 'removal_key', _key, 'account', _account,
      'waiter_operator_id', _row.operator_id,
      'waiter_operator_name', _row.operator_name,
      'sent_to_kitchen', _row.sent_to_kitchen_at IS NOT NULL),
    auth.uid());
  RETURN jsonb_build_object('ok', true, 'replayed', false, 'account', _account);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_tab_register_payment(_tab_id uuid, _session_id uuid, _method text, _amount numeric, _cash_received numeric DEFAULT NULL::numeric, _allocations jsonb DEFAULT '[]'::jsonb, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text, _idempotency_key text DEFAULT NULL::text, _cash_manager_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _tab record; _account jsonb; _method_norm text; _existing record;
  _payment_id uuid; _movement_id uuid; _label text; _alloc jsonb;
  _alloc_sum numeric := 0; _item record; _item_share numeric; _item_paid numeric;
  _cash_assert jsonb; _op jsonb;
BEGIN
  IF NULLIF(btrim(COALESCE(_idempotency_key, '')), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key_required: pagamento parcial precisa de chave de idempotência';
  END IF;
  SELECT * INTO _existing FROM public.pdv_tab_payments
   WHERE idempotency_key = _idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('payment_id', _existing.id,
      'account', public.pdv_tab_account(_existing.tab_id), 'replayed', true);
  END IF;
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _tab_id AND status = 'open' FOR UPDATE;
  IF _tab IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_tab.store_id);
  _op := public.pdv_resolve_cashier_operator(_tab.store_id, _session_id, _operator_id, _operator_name);
  _operator_id := NULLIF(_op->>'operator_id', '')::uuid;
  _operator_name := _op->>'operator_name';
  PERFORM public.pdv_assert_store_can_sell(_tab.store_id);
  IF NOT EXISTS (SELECT 1 FROM public.pdv_sessions
                  WHERE id = _session_id AND store_id = _tab.store_id AND status = 'open') THEN
    RAISE EXCEPTION 'session_not_open';
  END IF;
  _method_norm := public.pdv_normalize_payment_method(_method, 'pdv');
  IF _method_norm IS NULL OR _method_norm IN ('vale_credito', 'fiado') THEN
    RAISE EXCEPTION 'invalid_partial_method: pagamento parcial aceita dinheiro, Pix manual e cartão manual; vale e fiado fecham no pagamento final';
  END IF;
  IF COALESCE(_amount, 0) <= 0 OR _amount > 1000000
     OR ROUND(_amount * 100) <> _amount * 100 THEN
    RAISE EXCEPTION 'invalid_payment: valor do pagamento parcial inválido';
  END IF;
  _account := public.pdv_tab_account(_tab_id);
  IF _amount >= (_account->>'balance')::numeric - 0.004 THEN
    RAISE EXCEPTION 'partial_covers_balance: este valor zera a comanda; finalize a venda para gravar uma venda única';
  END IF;
  IF _method_norm = 'dinheiro' THEN
    IF _cash_received IS NOT NULL AND _cash_received < _amount THEN
      RAISE EXCEPTION 'cash_received_below_amount: recebido menor que o valor aplicado';
    END IF;
    _cash_assert := public.pdv_assert_cash_received(
      _tab.store_id, _amount, _cash_received, _cash_manager_pin);
  END IF;
  -- Alocação por item: soma fecha com o valor e nenhum item é
  -- cobrado duas vezes (teto = parte do item no total, com taxa e
  -- desconto proporcionais).
  FOR _alloc IN SELECT * FROM jsonb_array_elements(COALESCE(_allocations, '[]'::jsonb)) LOOP
    SELECT * INTO _item FROM public.pdv_tab_items
     WHERE id = (_alloc->>'tab_item_id')::uuid AND tab_id = _tab_id;
    IF _item IS NULL THEN
      RAISE EXCEPTION 'invalid_allocation: item não pertence a esta comanda';
    END IF;
    IF COALESCE((_alloc->>'amount')::numeric, 0) <= 0 THEN
      RAISE EXCEPTION 'invalid_allocation: alocação sem valor';
    END IF;
    _alloc_sum := _alloc_sum + (_alloc->>'amount')::numeric;
    _item_share := CASE WHEN (_account->>'subtotal')::numeric > 0
      THEN ROUND((_item.quantity * _item.unit_price)
        / (_account->>'subtotal')::numeric * (_account->>'total')::numeric, 2)
      ELSE 0 END;
    SELECT COALESCE(SUM((a->>'amount')::numeric), 0) INTO _item_paid
      FROM public.pdv_tab_payments p,
           jsonb_array_elements(p.allocations) a
     WHERE p.tab_id = _tab_id AND p.voided_at IS NULL
       AND (a->>'tab_item_id')::uuid = _item.id;
    IF _item_paid + (_alloc->>'amount')::numeric > _item_share + 0.01 THEN
      RAISE EXCEPTION 'item_already_paid: "%" já foi pago nesta comanda', _item.name;
    END IF;
  END LOOP;
  IF jsonb_array_length(COALESCE(_allocations, '[]'::jsonb)) > 0
     AND ROUND(_alloc_sum, 2) <> ROUND(_amount, 2) THEN
    RAISE EXCEPTION 'allocation_mismatch: a soma dos itens selecionados difere do valor pago';
  END IF;

  SELECT COALESCE(
    (SELECT label FROM public.pdv_tables WHERE id = _tab.table_id),
    CASE WHEN _tab.code IS NOT NULL THEN 'Comanda #' || _tab.code ELSE 'Comanda' END)
    INTO _label;
  INSERT INTO public.pdv_movements (
    session_id, store_id, type, amount, payment_method, description,
    order_id, created_by, operator_id)
  VALUES (_session_id, _tab.store_id, 'sale', ROUND(_amount, 2), _method_norm,
    _label
      || CASE WHEN NULLIF(btrim(COALESCE(_tab.customer_name, '')), '') IS NOT NULL
              THEN ' · ' || left(btrim(_tab.customer_name), 60) ELSE '' END
      || ' - Pagamento parcial',
    NULL, auth.uid(), _operator_id)
  RETURNING id INTO _movement_id;

  INSERT INTO public.pdv_tab_payments (
    tab_id, store_id, session_id, method, amount, cash_received,
    change_amount, allocations, operator_id, operator_name,
    idempotency_key, movement_id, created_by)
  VALUES (_tab_id, _tab.store_id, _session_id, _method_norm, ROUND(_amount, 2),
    CASE WHEN _method_norm = 'dinheiro' THEN _cash_received END,
    CASE WHEN _method_norm = 'dinheiro' AND _cash_received IS NOT NULL
         THEN ROUND(_cash_received - _amount, 2) ELSE 0 END,
    COALESCE(_allocations, '[]'::jsonb), _operator_id, _operator_name,
    _idempotency_key, _movement_id, auth.uid())
  RETURNING id INTO _payment_id;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, detail,
    reference_id, session_id, metadata, created_by)
  VALUES (_tab.store_id, 'pagamento_parcial_comanda', _operator_id, _operator_name,
    NULLIF(_cash_assert->>'authorizer_id', '')::uuid, _cash_assert->>'authorizer_name',
    ROUND(_amount, 2),
    format('%s · pagamento parcial de R$ %s em %s · saldo restante R$ %s',
      _label,
      replace(to_char(_amount, 'FM999999990.00'), '.', ','),
      _method_norm,
      replace(to_char((_account->>'balance')::numeric - _amount, 'FM999999990.00'), '.', ',')),
    _payment_id, _session_id,
    jsonb_build_object('tab_id', _tab_id, 'method', _method_norm,
      'allocations', COALESCE(_allocations, '[]'::jsonb),
      'waiter_operator_id', _tab.opened_by_operator_id,
      'waiter_operator_name', _tab.opened_by_operator_name), auth.uid());

  RETURN jsonb_build_object('payment_id', _payment_id,
    'account', public.pdv_tab_account(_tab_id), 'replayed', false);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_waiter_snapshot(_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _session record;
  _store record;
BEGIN
  SELECT * INTO _session FROM public.pdv_waiter_session(_token);
  SELECT id, name INTO _store FROM public.stores WHERE id = _session.store_id;

  RETURN jsonb_build_object(
    'store', jsonb_build_object('id', _store.id, 'name', _store.name),
    'operator', jsonb_build_object(
      'id', _session.operator_id, 'name', _session.operator_name),
    'expires_at', _session.expires_at,
    'service_fee', public.pdv_service_fee_config(_session.store_id),
    'tables', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', t.id, 'label', t.label, 'seats', t.seats,
        'status', t.status, 'sort_order', t.sort_order
      ) ORDER BY t.sort_order, t.label)
      FROM public.pdv_tables t
      WHERE t.store_id = _session.store_id
    ), '[]'::jsonb),
    'tabs', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', tab.id, 'table_id', tab.table_id, 'code', tab.code,
        'customer_name', tab.customer_name, 'opened_at', tab.opened_at,
        'opened_by_operator_id', tab.opened_by_operator_id,
        'opened_by_operator_name', tab.opened_by_operator_name,
        'checkout_discount', COALESCE(tab.checkout_discount, 0),
        'service_fee_enabled', tab.service_fee_enabled,
        'service_fee_percent', tab.service_fee_percent,
        'paid_amount', (public.pdv_tab_account(tab.id)->>'paid')::numeric,
        'balance', (public.pdv_tab_account(tab.id)->>'balance')::numeric,
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', i.id, 'product_id', i.product_id, 'name', i.name,
            'quantity', i.quantity, 'unit_price', i.unit_price,
            'addons', COALESCE(i.addons, '[]'::jsonb),
            'observations', i.observations,
            'operator_id', i.operator_id,
            'operator_name', i.operator_name,
            'sent_to_kitchen_at', i.sent_to_kitchen_at,
            'created_at', i.created_at
          ) ORDER BY i.created_at)
          FROM public.pdv_tab_items i
          WHERE i.tab_id = tab.id
        ), '[]'::jsonb)
      ) ORDER BY tab.opened_at)
      FROM public.pdv_tabs tab
      WHERE tab.store_id = _session.store_id AND tab.status = 'open'
    ), '[]'::jsonb),
    'products', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name,
        'price', CASE
          WHEN COALESCE(p.promo_active, false)
               AND p.promo_price IS NOT NULL AND p.promo_price > 0
               AND (p.promo_starts_at IS NULL OR p.promo_starts_at <= now())
               AND (p.promo_ends_at IS NULL OR p.promo_ends_at >= now())
          THEN LEAST(p.price, p.promo_price)
          ELSE p.price END,
        'printer_target', p.printer_target,
        'sort_order', COALESCE(p.pdv_sort_order, p.sort_order, 0)
      ) ORDER BY COALESCE(p.pdv_sort_order, p.sort_order, 0), p.name)
      FROM public.products p
      WHERE p.store_id = _session.store_id
        AND COALESCE(p.is_available, true) = true
        AND COALESCE(p.metadata->>'out_of_stock', '') <> 'true'
        AND COALESCE(p.sold_by_weight, false) = false
        AND COALESCE(p.pdv_product_type, '') NOT IN ('combo', 'apparel')
        AND NOT EXISTS (
          SELECT 1 FROM public.product_variants v
           WHERE v.product_id = p.id AND v.active
        )
    ), '[]'::jsonb),
    'addon_groups', COALESCE((
      SELECT jsonb_agg(DISTINCT jsonb_build_object(
        'id', g.id, 'product_id', link.product_id, 'name', g.name,
        'min_select', g.min_select, 'max_select', g.max_select,
        'sort_order', g.sort_order,
        'price_replaces_base', COALESCE(g.price_replaces_base, false),
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', ai.id, 'group_id', ai.group_id, 'name', ai.name,
            'price', ai.price, 'sort_order', ai.sort_order
          ) ORDER BY ai.sort_order, ai.name)
          FROM public.addon_items ai
          WHERE ai.group_id = g.id
        ), '[]'::jsonb)
      ))
      FROM (
        SELECT product_id, id AS group_id
          FROM public.addon_groups
         WHERE product_id IS NOT NULL
        UNION
        SELECT product_id, addon_group_id AS group_id
          FROM public.product_addon_groups
      ) link
      JOIN public.addon_groups g ON g.id = link.group_id
      JOIN public.products p ON p.id = link.product_id
      WHERE p.store_id = _session.store_id
    ), '[]'::jsonb)
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_close_tab_core_v2(_tab_id uuid, _session_id uuid, _payments jsonb, _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL::text, _cash_received numeric DEFAULT NULL::numeric, _cash_manager_pin text DEFAULT NULL::text, _prepaid_payments jsonb DEFAULT '[]'::jsonb)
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
  -- Bloco 6 M6: nome da comanda identifica o cliente do fiado.
  _customer_name text;
  _payments_norm jsonb := '[]'::jsonb;
  _primary_amount numeric := -1;
  _method text;
  -- Item 1 (residuos 23h): recebido absurdo na comanda.
  _cash_assert jsonb;
  _service_fee_cfg jsonb;
  _service_fee numeric := 0;
  -- P0 reteste garçom (22/12/2026): atribuição da venda.
  _tab_code text;
  _opened_by_id uuid;
  _opened_by_name text;
  _waiter_breakdown jsonb := '[]'::jsonb;
  _waiter_id uuid;
  _waiter_name text;
  _final_norm jsonb := '[]'::jsonb;
  _final_sum numeric := 0;
BEGIN
  SELECT t.store_id, t.table_id, NULLIF(btrim(t.customer_name), ''),
         t.code, t.opened_by_operator_id, t.opened_by_operator_name
    INTO _store, _table, _customer_name,
         _tab_code, _opened_by_id, _opened_by_name
    FROM public.pdv_tabs t WHERE t.id=_tab_id AND t.status='open' FOR UPDATE;
  IF _store IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_store);
  -- F2 (E2E 18/12): trial expirado sem plano pago não fecha venda.
  PERFORM public.pdv_assert_store_can_sell(_store);

  -- Bloco 4 M3 (E2E 18/12): a sessão precisa ser DA LOJA da comanda.
  -- Antes só conferia estar aberta: comanda fechava com a sessão de
  -- outra loja do mesmo dono e o movimento caia no caixa alheio
  -- (finalize e sangria ja conferiam a loja).
  SELECT (status='open') INTO _session_open FROM public.pdv_sessions
    WHERE id=_session_id AND store_id=_store;
  IF _session_open IS NOT TRUE THEN
    IF EXISTS (SELECT 1 FROM public.pdv_sessions WHERE id=_session_id) THEN
      RAISE EXCEPTION 'session_store_mismatch: a sessão não pertence à loja da comanda';
    END IF;
    RAISE EXCEPTION 'session_not_open';
  END IF;

  IF _table IS NOT NULL THEN
    SELECT label INTO _table_label FROM public.pdv_tables WHERE id=_table;
  END IF;

  -- Bloco 4 M4: defesa no fechamento — linha gravada antes da trava
  -- (ou por caminho futuro) com quantidade/preço inválido não fecha.
  IF EXISTS (SELECT 1 FROM public.pdv_tab_items
             WHERE tab_id=_tab_id
               AND (COALESCE(quantity,0) <= 0 OR COALESCE(unit_price,0) <= 0)) THEN
    RAISE EXCEPTION 'invalid_tab_item: a comanda tem item com quantidade ou preço inválido; remova o item e tente de novo';
  END IF;
  SELECT COALESCE(SUM(quantity * unit_price),0) INTO _subtotal FROM public.pdv_tab_items WHERE tab_id=_tab_id;
  IF _subtotal <= 0 THEN RAISE EXCEPTION 'empty_tab'; END IF;

  -- Quanto cada garçom lançou nesta comanda (autor do item). Só
  -- operador com cargo garçom entra no rateio da produtividade;
  -- item lançado no caixa não inventa garçom.
  SELECT COALESCE(jsonb_agg(x ORDER BY x.amount DESC), '[]'::jsonb)
    INTO _waiter_breakdown
    FROM (
      SELECT i.operator_id,
             MAX(i.operator_name) AS operator_name,
             ROUND(SUM(i.quantity * i.unit_price), 2) AS amount
        FROM public.pdv_tab_items i
        JOIN public.pdv_operators o
          ON o.id = i.operator_id AND o.store_id = _store
         AND o.role = 'garcom'
       WHERE i.tab_id = _tab_id AND i.operator_id IS NOT NULL
       GROUP BY i.operator_id
    ) x;
  -- Garçom principal do movimento: quem abriu, se lançou; senão quem
  -- mais lançou; senão quem abriu (comanda aberta pelo garçom e
  -- fechada sem item dele continua atribuída a ele).
  SELECT (e->>'operator_id')::uuid, e->>'operator_name'
    INTO _waiter_id, _waiter_name
    FROM jsonb_array_elements(_waiter_breakdown) e
   ORDER BY CASE WHEN (e->>'operator_id')::uuid = _opened_by_id
                 THEN 0 ELSE 1 END,
            (e->>'amount')::numeric DESC
   LIMIT 1;
  IF _waiter_id IS NULL AND _opened_by_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.pdv_operators o
                  WHERE o.id = _opened_by_id AND o.store_id = _store
                    AND o.role = 'garcom') THEN
    _waiter_id := _opened_by_id;
    _waiter_name := _opened_by_name;
    -- Comanda do garçom com itens lançados no caixa: breakdown
    -- sintetizado com o subtotal, senão o relatório do garçom
    -- subcontava a comanda inteira (P0 reteste 23/12/2026).
    IF jsonb_array_length(_waiter_breakdown) = 0 THEN
      _waiter_breakdown := jsonb_build_array(jsonb_build_object(
        'operator_id', _waiter_id,
        'operator_name', _waiter_name,
        'amount', ROUND(_subtotal, 2)));
    END IF;
  END IF;
  IF _discount < 0 OR _discount > _subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', _discount;
  END IF;
  -- Bloco 2 (E2E 18/12): desconto acima de 10% exige PIN de gerente.
  -- Final 6 itens (23/12/2026): desconto já autorizado nesta comanda,
  -- sem aumento de percentual/base, não pede PIN de novo no fechamento.
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT public.pdv_tab_discount_authorized(_tab_id, _subtotal, _discount) THEN
    PERFORM public.pdv_assert_discount_manager_pin(_store, _subtotal, _discount, _manager_pin);
  END IF;
  _service_fee_cfg := public.pdv_tab_service_fee_config(_tab_id);
  IF COALESCE((_service_fee_cfg->>'enabled')::boolean, false) THEN
    _service_fee := ROUND(
      GREATEST(_subtotal - _discount, 0)
      * COALESCE((_service_fee_cfg->>'percent')::numeric, 0) / 100, 2);
  END IF;
  _total := GREATEST(_subtotal - _discount, 0) + _service_fee;

  -- Bloco 3 A4: cortesia (desconto 100%, PIN de gerente já exigido acima)
  -- fecha sem pagamentos; parcela negativa/sem método é recusada (antes
  -- só a soma era conferida e o movimento zero quebrava na constraint).
  IF (_payments IS NULL OR jsonb_array_length(_payments) = 0) AND _total > 0 AND COALESCE(jsonb_array_length(_prepaid_payments),0) = 0 THEN
    RAISE EXCEPTION 'no_payments';
  END IF;

  -- Divisão de conta: parcelas já recebidas entram na soma e na
  -- venda gravada, mas NÃO geram movimento de novo (o movimento
  -- nasceu no recebimento parcial e é vinculado à venda no fim).
  FOR _payment IN SELECT * FROM jsonb_array_elements(COALESCE(_prepaid_payments, '[]'::jsonb)) LOOP
    _method := public.pdv_normalize_payment_method(_payment->>'method', 'pdv');
    IF _method IS NULL OR (_payment->>'amount')::numeric IS NULL
       OR (_payment->>'amount')::numeric < 0 THEN
      RAISE EXCEPTION 'invalid_payment: parcela já recebida inválida';
    END IF;
    _payments_sum := _payments_sum + (_payment->>'amount')::numeric;
    _payments_norm := _payments_norm || jsonb_build_object(
      'method', _method, 'amount', ROUND((_payment->>'amount')::numeric, 2));
    IF (_payment->>'amount')::numeric > _primary_amount THEN
      _primary_amount := (_payment->>'amount')::numeric;
      _primary_method := _method;
    END IF;
  END LOOP;

  FOR _payment IN SELECT * FROM jsonb_array_elements(COALESCE(_payments, '[]'::jsonb)) LOOP
    IF (_payment->>'amount')::numeric IS NULL
       OR (_payment->>'amount')::numeric < 0
       OR (_payment->>'amount')::numeric > 1000000 THEN
      RAISE EXCEPTION 'invalid_payment: pagamento sem valor ou método';
    END IF;
    -- Bloco 6 M6: lista fechada normalizada; fiado exige nome na comanda.
    _method := public.pdv_normalize_payment_method(_payment->>'method', 'pdv');
    IF _method IS NULL THEN
      RAISE EXCEPTION 'invalid_payment_method: forma de pagamento não aceita no PDV (%)', _payment->>'method';
    END IF;
    IF _method = 'fiado' AND (_payment->>'amount')::numeric > 0
       AND COALESCE(length(_customer_name), 0) < 2 THEN
      RAISE EXCEPTION 'fiado_requires_customer: comanda fiado precisa do nome do cliente na comanda';
    END IF;
    _payments_sum := _payments_sum + (_payment->>'amount')::numeric;
    _payments_norm := _payments_norm || jsonb_build_object(
      'method', _method, 'amount', ROUND((_payment->>'amount')::numeric, 2));
    _final_norm := _final_norm || jsonb_build_object(
      'method', _method, 'amount', ROUND((_payment->>'amount')::numeric, 2));
    _final_sum := _final_sum + (_payment->>'amount')::numeric;
    IF (_payment->>'amount')::numeric > _primary_amount THEN
      _primary_amount := (_payment->>'amount')::numeric;
      _primary_method := _method;
    END IF;
  END LOOP;
  IF ROUND(_payments_sum, 2) <> ROUND(_total, 2) THEN
    RAISE EXCEPTION 'payments_mismatch: soma dos pagamentos (%) difere do total da comanda (%)', _payments_sum, _total;
  END IF;
  IF _primary_amount < 0 THEN
    _primary_method := 'cortesia';
  END IF;

  -- Item 1 (residuos 23h): mesma reverificacao do balcao.
  _cash_assert := public.pdv_assert_cash_received(
    _store, _final_sum - public.pdv_voucher_amount_in_payments(_payments), _cash_received, _cash_manager_pin);

  INSERT INTO public.orders (
    store_id, client_id, order_source, pdv_session_id, pdv_tab_id, table_identifier,
    subtotal, delivery_fee, pdv_discount, commission_rate, total_price,
    app_fee, payment_method, payments, neighborhood, address_details, status, metadata
  ) VALUES (
    _store, NULL, 'pdv', _session_id, _tab_id, _table_label,
    _subtotal, 0, _discount, COALESCE(_commission_rate,0), _total,
    0, _primary_method, _payments_norm, 'Balcão',
    COALESCE(_table_label || ' — Comanda', 'Comanda PDV'),
    'finalizado',
    jsonb_strip_nulls(jsonb_build_object(
       'customer_name',
         CASE WHEN _customer_name IS NOT NULL
              THEN left(_customer_name, 120) END,
       'service_fee',
         CASE WHEN _service_fee > 0 THEN _service_fee END,
       'service_fee_percent',
         CASE WHEN _service_fee > 0
              THEN (_service_fee_cfg->>'percent')::numeric END,
       'tab_id', _tab_id,
       'table_id', _table,
       'table_label', _table_label,
       'tab_code', _tab_code,
       'opened_by_operator_id', _opened_by_id,
       'opened_by_operator_name', _opened_by_name,
       'waiter_operator_id', _waiter_id,
       'waiter_operator_name', _waiter_name,
       'waiter_breakdown',
         CASE WHEN jsonb_array_length(_waiter_breakdown) > 0
              THEN _waiter_breakdown END,
       'discount_authorized_by_operator_id',
         (SELECT checkout_discount_authorized_by_operator_id
            FROM public.pdv_tabs WHERE id = _tab_id),
       'discount_authorized_by_name',
         (SELECT checkout_discount_authorized_by_name
            FROM public.pdv_tabs WHERE id = _tab_id),
       'partial_payments',
         CASE WHEN COALESCE(jsonb_array_length(_prepaid_payments),0) > 0
              THEN _prepaid_payments END))
  ) RETURNING id INTO _order_id;

  FOR _item IN SELECT * FROM public.pdv_tab_items WHERE tab_id=_tab_id LOOP
    INSERT INTO public.order_items (order_id, product_id, quantity, unit_price, addons, observations, metadata)
      VALUES (_order_id, _item.product_id, _item.quantity, _item.unit_price,
        _item.addons, _item.observations,
        -- Bloco 3 A3: item avulso preserva o nome (order_items não tem
        -- coluna de nome; sem isto o histórico perde o que foi vendido).
        COALESCE(_item.metadata, '{}'::jsonb)
          || CASE WHEN _item.product_id IS NULL
                  THEN jsonb_build_object('avulso_name', _item.name)
                  ELSE '{}'::jsonb END
          || jsonb_strip_nulls(jsonb_build_object(
               'operator_id', _item.operator_id,
               'operator_name', _item.operator_name,
               'sent_to_kitchen_at', _item.sent_to_kitchen_at)))
      RETURNING id INTO _order_item_id;
    BEGIN
      -- Fase 1 (L-06): chamada interna — pdv_close_tab já verificou o dono
      -- via pdv_assert_store_owner acima; o wrapper recusaria service_role/
      -- contextos sem dono.
      -- Bloco 3 A3: item avulso (sem produto) não tem estoque pra baixar.
      IF _item.product_id IS NULL THEN
        NULL;
      ELSIF _item.metadata->>'apparel_variant_id' IS NOT NULL THEN
        -- Fase 2 (L-23): variante boutique baixa em product_variants
        -- (nunca em product_stock). insufficient_stock vira alerta
        -- (sub-bloco abaixo), não trava o fechamento.
        PERFORM public.apparel_adjust_stock(
          (_item.metadata->>'apparel_variant_id')::uuid,
          -_item.quantity, 'sale', _order_id,
          'Fechamento de comanda pdv_sale:' || _order_item_id);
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

  FOR _payment IN SELECT * FROM jsonb_array_elements(_final_norm) LOOP
    -- Bloco 3 A4: parcela zero/cortesia não gera movimento no caixa.
    IF (_payment->>'amount')::numeric = 0 THEN CONTINUE; END IF;
    INSERT INTO public.pdv_movements (session_id, store_id, type, amount, payment_method, description, order_id, created_by, operator_id)
    VALUES (_session_id, _store, 'sale', (_payment->>'amount')::numeric, _payment->>'method',
            COALESCE(_table_label,
                     CASE WHEN _tab_code IS NOT NULL
                          THEN 'Comanda #' || _tab_code ELSE 'Comanda' END)
              || CASE WHEN _customer_name IS NOT NULL
                      THEN ' · ' || left(_customer_name, 60) ELSE '' END
              || CASE WHEN _waiter_name IS NOT NULL
                      THEN ' · garçom ' || left(_waiter_name, 60) ELSE '' END
              || ' - Fechamento',
            _order_id, auth.uid(), NULL); -- caixa carimbado por pdv_stamp_sale_operator; garçom fica no metadata
  END LOOP;

  -- Item 1 (residuos 23h): faixa B na Auditoria, mesma transacao.
  IF COALESCE((_cash_assert->>'needs_audit')::boolean, false) THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name, amount, detail,
      reference_id, session_id, metadata, created_by
    ) VALUES (
      _store,
      'recebido_acima_limite',
      NULL, NULL,
      NULLIF(_cash_assert->>'authorizer_id', '')::uuid,
      _cash_assert->>'authorizer_name',
      _cash_received,
      format(
        '%s · fechamento de comanda · total R$ %s · recebido R$ %s · troco R$ %s · limite R$ %s',
        CASE WHEN NULLIF(_cash_assert->>'authorizer_id', '') IS NULL
          THEN 'Valor recebido acima do limite confirmado sem gerente cadastrado'
          ELSE 'Valor recebido acima do limite autorizado pelo gerente' END,
        replace(to_char(_total, 'FM999999990.00'), '.', ','),
        replace(to_char(_cash_received, 'FM999999990.00'), '.', ','),
        replace(to_char(_cash_received - (_final_sum - public.pdv_voucher_amount_in_payments(_payments)), 'FM999999990.00'), '.', ','),
        replace(to_char((_cash_assert->>'limit')::numeric, 'FM999999990.00'), '.', ',')),
      _order_id, _session_id,
      jsonb_build_object(
        'unit', 'brl',
        'total', _total,
        'cash_received', _cash_received,
        'troco', _cash_received - (_final_sum - public.pdv_voucher_amount_in_payments(_payments)),
        'limit', (_cash_assert->>'limit')::numeric,
        'tab_id', _tab_id),
      auth.uid()
    );
  END IF;

  UPDATE public.pdv_tabs SET status='closed', closed_at=now(), order_id=_order_id, updated_at=now() WHERE id=_tab_id;
  IF _table IS NOT NULL THEN
    UPDATE public.pdv_tables SET status='free', opened_at=NULL, opened_by=NULL, updated_at=now() WHERE id=_table;
  END IF;

  RETURN _order_id;
END;
$function$
;

-- ── P0: resumo do turno reconcilia com a taxa de serviço.
CREATE OR REPLACE FUNCTION public.pdv_closing_voucher_summary(_store_id uuid, _session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_session record;
  v_from timestamptz;
  v_to timestamptz;
  v_gross bigint;
  v_discount bigint;
  v_returns bigint;
  v_issued bigint;
  v_redeemed bigint;
  v_refunded bigint;
  v_open bigint;
  v_refund_total bigint;
  v_refund_cash bigint;
  v_refund_by_method jsonb;
  v_service_fee bigint := 0;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(_store_id);
  END IF;
  SELECT * INTO v_session FROM public.pdv_sessions
   WHERE id = _session_id AND store_id = _store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'session_not_found'; END IF;
  v_from := v_session.opened_at;
  v_to := COALESCE(v_session.closed_at, now());
  SELECT COALESCE(SUM(ROUND(subtotal * 100)), 0)::bigint,
         COALESCE(SUM(ROUND(COALESCE(pdv_discount, 0) * 100)), 0)::bigint,
         COALESCE(SUM(ROUND(
           COALESCE(NULLIF(metadata->>'service_fee', '')::numeric, 0) * 100)), 0)::bigint
    INTO v_gross, v_discount, v_service_fee
    FROM public.orders
   WHERE pdv_session_id = _session_id AND store_id = _store_id
     AND status::text <> 'cancelado';
  SELECT COALESCE(SUM(ROUND(amount * 100)), 0)::bigint INTO v_returns
    FROM public.apparel_returns
   WHERE store_id = _store_id AND cancelled_at IS NULL
     AND created_at >= v_from AND created_at <= v_to;
  -- Reembolso ativo do turno, por forma (vale não é dinheiro;
  -- Pix/cartão não mexem na gaveta).
  SELECT COALESCE(SUM(total_cents), 0)::bigint INTO v_refund_total
    FROM public.apparel_refunds
   WHERE store_id = _store_id AND status = 'active'
     AND created_at >= v_from AND created_at <= v_to;
  SELECT COALESCE(SUM((leg->>'amount_cents')::bigint), 0)::bigint
    INTO v_refund_cash
    FROM public.apparel_refunds r,
         jsonb_array_elements(r.legs) leg
   WHERE r.store_id = _store_id AND r.status = 'active'
     AND r.created_at >= v_from AND r.created_at <= v_to
     AND leg->>'method' = 'dinheiro';
  SELECT COALESCE(jsonb_object_agg(method, cents), '{}'::jsonb)
    INTO v_refund_by_method
    FROM (
      SELECT leg->>'method' AS method,
             SUM((leg->>'amount_cents')::bigint) AS cents
        FROM public.apparel_refunds r,
             jsonb_array_elements(r.legs) leg
       WHERE r.store_id = _store_id AND r.status = 'active'
         AND r.created_at >= v_from AND r.created_at <= v_to
       GROUP BY leg->>'method'
    ) s;
  SELECT
    COALESCE(SUM(amount_cents) FILTER (WHERE type = 'issue'), 0),
    COALESCE(SUM(amount_cents) FILTER (WHERE type = 'redeem'), 0),
    COALESCE(SUM(amount_cents) FILTER (WHERE type = 'refund'), 0)
    INTO v_issued, v_redeemed, v_refunded
    FROM public.voucher_movements
   WHERE store_id = _store_id
     AND created_at >= v_from AND created_at <= v_to;
  SELECT COALESCE(SUM(balance_cents), 0)::bigint INTO v_open
    FROM public.customer_credits
   WHERE store_id = _store_id
     AND status IN ('active', 'partially_redeemed')
     AND balance_cents > 0
     AND (expires_at IS NULL OR expires_at > now());
  RETURN jsonb_build_object(
    'gross_cents', v_gross,
    'discount_cents', v_discount,
    'returns_cents', v_returns,
    'voucher_issued_cents', v_issued,
    'voucher_redeemed_cents', v_redeemed - v_refunded,
    'voucher_refunded_cents', v_refunded,
    'voucher_open_cents', v_open,
    'refund_cents', v_refund_total,
    'refund_cash_cents', v_refund_cash,
    'refund_by_method', v_refund_by_method,
    'service_fee_cents', v_service_fee,
    -- Líquido reconcilia com o total cobrado: bruto − desconto
    -- + taxa de serviço − devoluções/trocas.
    'net_cents', v_gross - v_discount + v_service_fee - v_returns);
END;
$function$
;
