-- PR 4 do pacote P0 do PDV (30/12/2026): onboarding de uma tela
-- ja vendendo + checklist de implantacao.
--
-- Decisoes aprovadas pelo Renner:
-- - modal pos-cadastro (nao substitui o wizard documento/termos/
--   segmento); loja nova preenche o essencial, o produto que mais
--   vende e o preco, e cai na frente de caixa ja vendendo, com o
--   caixa aberto com troco inicial R$ 0 direto, sem PIN;
-- - checklist marcavel, nada obrigatorio; o item do Pix da loja e
--   honesto: no balcao o Pix e conferido no app do banco, sem
--   prometer QR nem Pix do ItaSuper;
-- - boutique pula a semeadura de produto (produto simples sem
--   grade fica guardado fora da venda) e vai para a grade;
-- - 2 RPCs novas, 0 tabelas: o estado vive em
--   stores.settings.pdv_onboarding; a abertura chama a logica de
--   pdv_open_session na mesma transacao;
-- - documento sem trial e sem assinatura: cria produto e
--   checklist, nao finge caixa aberto e retorna
--   cash_blocked='trial_expired' para a tela mostrar assinar.
--   Nenhum Pix e gerado e nenhum trial novo e concedido aqui.
--
-- Divergencias menores declaradas no PR: _store_name opcional
-- (nome da loja pre-preenchido/editavel na mesma tela, gravado na
-- mesma transacao) e _opening_amount aceito so em R$ 0 (troco
-- diferente usa a tela de abertura de sempre, com a regra de PIN
-- dela). Loja que ja operou (sessao qualquer) ou ja tem produto
-- recusa limpo, sem duplicar produto nem caixa.

-- Tipo novo de Auditoria. Sem ele, o evento cairia no CHECK e
-- rolaria a transacao inteira do onboarding.
ALTER TABLE public.pdv_audit_events
  DROP CONSTRAINT IF EXISTS pdv_audit_events_event_type_check;
ALTER TABLE public.pdv_audit_events
  ADD CONSTRAINT pdv_audit_events_event_type_check CHECK (
    event_type = ANY (ARRAY[
      'sangria','suprimento','desconto_venda','desconto_acima_limite',
      'remover_item','limpar_venda','cancelar_venda','abrir_caixa',
      'fechar_caixa','alterar_preco','ajustar_estoque','produto_criado',
      'produto_editado','produto_excluido','operador_criado',
      'operador_editado','operador_desativado','operador_ativado',
      'pin_recusado','backoffice_liberado','barcode_link',
      'barcode_change','limite_desconto_alterado',
      'teto_gaveta_alterado','recebido_acima_limite',
      'segmento_alterado','troca_boutique','devolucao_boutique',
      'vale_credito_gerado','vale_credito_resgatado',
      'vale_credito_estornado','vale_credito_cancelado',
      'vale_credito_expirado','reembolso_boutique',
      'reembolso_cancelado','reembolso_itens',
      'item_comanda_cancelado','item_comanda_remocao_recusada',
      'taxa_servico_alterada','pagamento_parcial_comanda',
      'estorno_pagamento_parcial','desconto_comanda',
      'gerente_pin_config_alterada','venda_comanda_fechada',
      'pendencia_caixa_resolvida','ajuste_fechamento',
      'recontagem_caixa','onboarding_concluido'
    ])
  );

-- Um produto de onboarding por loja, mesmo sob clique duplo ou
-- retry concorrente: a segunda semeadura nao nasce.
CREATE UNIQUE INDEX IF NOT EXISTS products_store_onboarding_uidx
  ON public.products (store_id)
  WHERE metadata->>'onboarding' = 'true';

-- ----------------------------------------------------------------
-- Concluir o onboarding: produto (fora da boutique) + caixa com
-- troco R$ 0 + estado do checklist + evento, numa transacao so.
-- Idempotente: repeticao devolve o estado existente sem duplicar
-- produto, caixa nem evento.
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pdv_onboarding_complete(
  _store_id uuid,
  _product_name text DEFAULT NULL,
  _price numeric DEFAULT NULL,
  _opening_amount numeric DEFAULT 0,
  _store_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_store public.stores%ROWTYPE;
  v_onboarding jsonb;
  v_checklist jsonb;
  v_product public.products%ROWTYPE;
  v_has_product boolean := false;
  v_session public.pdv_sessions%ROWTYPE;
  v_has_session boolean := false;
  v_open jsonb;
  v_cash_blocked text := NULL;
  v_is_boutique boolean;
  v_name text := NULLIF(btrim(COALESCE(_product_name, '')), '');
  v_store_name text := NULLIF(btrim(COALESCE(_store_name, '')), '');
  v_price_cents bigint;
  v_detail text;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);

  -- Serializa onboarding/checklist da mesma loja: clique duplo e
  -- retry concorrente enxergam o estado ja gravado.
  SELECT * INTO v_store FROM public.stores
   WHERE id = _store_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store_not_found: loja % não encontrada', _store_id;
  END IF;

  IF v_store.plan_type IS DISTINCT FROM 'pdv_only' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_pdv_only');
  END IF;

  v_onboarding := COALESCE(v_store.settings->'pdv_onboarding', '{}'::jsonb);
  IF jsonb_typeof(v_onboarding) <> 'object' THEN
    v_onboarding := '{}'::jsonb;
  END IF;
  v_checklist := COALESCE(v_onboarding->'checklist', '{}'::jsonb);
  IF jsonb_typeof(v_checklist) <> 'object' THEN
    v_checklist := '{}'::jsonb;
  END IF;

  -- Segmento boutique espelha resolvePdvSegment: store_type
  -- especifico manda, depois a escolha explicita, depois a
  -- categoria principal legada.
  v_is_boutique := COALESCE(
    v_store.store_type::text = 'apparel'
    OR (v_store.store_type::text NOT IN
          ('apparel', 'snack_bar', 'restaurant', 'pizzeria')
        AND (v_store.settings->>'pdv_segment' = 'boutique'
             OR v_store.category::text = 'roupas')),
    false);

  SELECT * INTO v_product FROM public.products
   WHERE store_id = _store_id
     AND metadata->>'onboarding' = 'true'
   ORDER BY created_at ASC LIMIT 1;
  v_has_product := FOUND;

  SELECT * INTO v_session FROM public.pdv_sessions
   WHERE store_id = _store_id
   ORDER BY (status = 'open') DESC, opened_at DESC LIMIT 1;
  v_has_session := FOUND;

  -- Repeticao depois de concluido: devolve o estado, sem duplicar
  -- produto, caixa nem evento (o nome/preco novos sao ignorados).
  IF NULLIF(v_onboarding->>'completed_at', '') IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'already_completed', true,
      'boutique', v_is_boutique,
      'product', CASE WHEN v_has_product THEN to_jsonb(v_product) END,
      'product_id', CASE WHEN v_has_product THEN v_product.id END,
      'session', CASE WHEN v_has_session AND v_session.status = 'open'
                      THEN to_jsonb(v_session) END,
      'cash_blocked', v_onboarding->>'cash_blocked',
      'onboarding', v_onboarding);
  END IF;

  -- Loja que ja operou nao roda onboarding: nada e criado.
  IF v_has_session THEN
    RETURN jsonb_build_object(
      'ok', false, 'error', 'already_operating',
      'session', CASE WHEN v_session.status = 'open'
                      THEN to_jsonb(v_session) END);
  END IF;

  -- Loja com produto previo (fora o de onboarding) recusa limpo.
  IF EXISTS (
    SELECT 1 FROM public.products
     WHERE store_id = _store_id
       AND COALESCE(metadata->>'onboarding', '') <> 'true'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'store_has_products');
  END IF;

  IF _opening_amount IS NULL OR _opening_amount <> 0 THEN
    RETURN jsonb_build_object(
      'ok', false, 'error', 'invalid_opening_amount');
  END IF;

  IF v_store_name IS NOT NULL
     AND (length(v_store_name) < 3 OR length(v_store_name) > 120) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_store_name');
  END IF;

  -- Boutique pula a semeadura: nenhum produto simples nasce.
  IF NOT v_is_boutique AND NOT v_has_product THEN
    IF v_name IS NULL OR length(v_name) < 2 OR length(v_name) > 120 THEN
      RETURN jsonb_build_object(
        'ok', false, 'error', 'invalid_product_name');
    END IF;
    -- Centavos inteiros, regra unica: preco positivo, com no
    -- maximo 2 casas, ate o teto sao de R$ 1.000.000,00.
    IF _price IS NULL OR _price <= 0 OR _price > 1000000
       OR abs(_price * 100 - round(_price * 100)) > 0.001 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_price');
    END IF;
    v_price_cents := round(_price * 100)::bigint;

    INSERT INTO public.products (
      store_id, name, price, is_available, metadata, pdv_product_type
    ) VALUES (
      _store_id, v_name, v_price_cents::numeric / 100, true,
      jsonb_build_object('pdv_only', true, 'onboarding', true),
      'simple'
    )
    RETURNING * INTO v_product;
    v_has_product := true;
  END IF;

  IF v_store_name IS NOT NULL AND v_store_name <> v_store.name THEN
    UPDATE public.stores SET name = v_store_name WHERE id = _store_id;
  END IF;

  -- Caixa pela logica de sempre (pdv_open_session): troco R$ 0
  -- nao pede PIN, nem sem gerente; a trava de trial/assinatura
  -- continua valendo e volta estruturada, sem fingir caixa.
  v_open := public.pdv_open_session(_store_id, 0, NULL, NULL);
  IF COALESCE((v_open->>'ok')::boolean, false) THEN
    SELECT * INTO v_session FROM public.pdv_sessions
     WHERE id = (v_open->'session'->>'id')::uuid;
    v_has_session := FOUND;
  ELSIF v_open->>'error' = 'session_already_open' THEN
    SELECT * INTO v_session FROM public.pdv_sessions
     WHERE id = (v_open->'session'->>'id')::uuid;
    v_has_session := FOUND;
  ELSE
    v_cash_blocked := COALESCE(v_open->>'error', 'cash_blocked');
    v_has_session := false;
  END IF;

  v_onboarding := v_onboarding || jsonb_build_object(
    'completed_at', to_jsonb(now()),
    'dismissed_at', NULL,
    'product_id', CASE WHEN v_has_product THEN to_jsonb(v_product.id) END,
    'boutique', v_is_boutique,
    'cash_blocked', v_cash_blocked,
    'checklist', jsonb_build_object(
      'mais_produtos',
        COALESCE((v_checklist->>'mais_produtos')::boolean, false),
      'pix_loja',
        COALESCE((v_checklist->>'pix_loja')::boolean, false),
      'operador',
        COALESCE((v_checklist->>'operador')::boolean, false),
      'primeira_venda',
        COALESCE((v_checklist->>'primeira_venda')::boolean, false)
    )
  );

  UPDATE public.stores
     SET settings = COALESCE(settings, '{}'::jsonb)
                    || jsonb_build_object('pdv_onboarding', v_onboarding)
   WHERE id = _store_id;

  -- Quem executou e o dono autenticado; nao ha autorizador (sem
  -- PIN neste gesto). Identidades separadas, como no resto.
  v_detail := CASE
    WHEN v_is_boutique THEN
      'Loja começou a vender (boutique, sem produto semeado) · '
      || CASE WHEN v_cash_blocked IS NOT NULL
              THEN 'caixa não abriu: ' || v_cash_blocked
              ELSE 'caixa aberto com troco inicial R$ 0,00' END
    WHEN v_cash_blocked IS NOT NULL THEN
      format('Primeiro produto cadastrado: %s · R$ %s · caixa não '
             || 'abriu: %s',
             v_product.name,
             replace(to_char(v_product.price, 'FM999999990.00'), '.', ','),
             v_cash_blocked)
    ELSE
      format('Primeiro produto cadastrado e caixa aberto com troco '
             || 'inicial R$ 0,00: %s · R$ %s',
             v_product.name,
             replace(to_char(v_product.price, 'FM999999990.00'), '.', ','))
  END;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, detail,
    reference_id, session_id, metadata, created_by
  ) VALUES (
    _store_id, 'onboarding_concluido', NULL, 'Dono da loja',
    NULL, NULL,
    CASE WHEN v_has_product THEN v_product.price END,
    left(v_detail, 500),
    CASE WHEN v_has_product THEN v_product.id
         WHEN v_has_session THEN v_session.id
         ELSE _store_id END,
    CASE WHEN v_has_session THEN v_session.id END,
    jsonb_build_object(
      'unit', 'brl', 'onboarding', true,
      'boutique', v_is_boutique, 'cash_blocked', v_cash_blocked),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'already_completed', false,
    'boutique', v_is_boutique,
    'product', CASE WHEN v_has_product THEN to_jsonb(v_product) END,
    'product_id', CASE WHEN v_has_product THEN v_product.id END,
    'session', CASE WHEN v_has_session THEN to_jsonb(v_session) END,
    'cash_blocked', v_cash_blocked,
    'onboarding', v_onboarding);
END;
$$;

REVOKE ALL ON FUNCTION public.pdv_onboarding_complete(
  uuid, text, numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_onboarding_complete(
  uuid, text, numeric, numeric, text) TO authenticated, service_role;

-- ----------------------------------------------------------------
-- Marcacao manual do checklist e dispensa (modal/checklist).
-- Nada obrigatorio: marcar/desmarcar e gesto do lojista e fica
-- gravado na loja (sobrevive a troca de aparelho). Sem evento de
-- Auditoria por clique, para nao poluir o relatorio.
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pdv_onboarding_set_step(
  _store_id uuid,
  _step text,
  _done boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_store public.stores%ROWTYPE;
  v_onboarding jsonb;
  v_checklist jsonb;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);

  SELECT * INTO v_store FROM public.stores
   WHERE id = _store_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store_not_found: loja % não encontrada', _store_id;
  END IF;

  IF v_store.plan_type IS DISTINCT FROM 'pdv_only' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_pdv_only');
  END IF;

  IF _step IS NULL OR _step NOT IN (
    'mais_produtos', 'pix_loja', 'operador', 'primeira_venda',
    'modal', 'checklist'
  ) OR _done IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_step');
  END IF;

  v_onboarding := COALESCE(v_store.settings->'pdv_onboarding', '{}'::jsonb);
  IF jsonb_typeof(v_onboarding) <> 'object' THEN
    v_onboarding := '{}'::jsonb;
  END IF;
  v_checklist := COALESCE(v_onboarding->'checklist', '{}'::jsonb);
  IF jsonb_typeof(v_checklist) <> 'object' THEN
    v_checklist := '{}'::jsonb;
  END IF;

  IF _step IN ('mais_produtos', 'pix_loja', 'operador', 'primeira_venda') THEN
    v_checklist := v_checklist || jsonb_build_object(_step, _done);
    v_onboarding := v_onboarding
      || jsonb_build_object('checklist', v_checklist);
  ELSIF _step = 'modal' THEN
    v_onboarding := v_onboarding || jsonb_build_object(
      'dismissed_at', CASE WHEN _done THEN to_jsonb(now()) END);
  ELSE
    v_onboarding := v_onboarding || jsonb_build_object(
      'checklist_dismissed_at',
      CASE WHEN _done THEN to_jsonb(now()) END);
  END IF;

  UPDATE public.stores
     SET settings = COALESCE(settings, '{}'::jsonb)
                    || jsonb_build_object('pdv_onboarding', v_onboarding)
   WHERE id = _store_id;

  RETURN jsonb_build_object('ok', true, 'onboarding', v_onboarding);
END;
$$;

REVOKE ALL ON FUNCTION public.pdv_onboarding_set_step(uuid, text, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_onboarding_set_step(uuid, text, boolean)
  TO authenticated, service_role;

-- Corpo vivo conferido em 30/12/2026; unica mudanca: whitelist
-- ganha 'onboarding_concluido' (gate da Auditoria).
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
    'sangria', 'suprimento', 'desconto_venda', 'desconto_acima_limite', 'remover_item',
    'limpar_venda', 'cancelar_venda', 'abrir_caixa', 'fechar_caixa',
    'pendencia_caixa_resolvida', 'ajuste_fechamento', 'recontagem_caixa',
    'alterar_preco', 'ajustar_estoque', 'produto_criado',
    'produto_editado', 'produto_excluido', 'operador_criado',
    'operador_editado', 'operador_desativado', 'operador_ativado',
    'pin_recusado', 'backoffice_liberado',
    'barcode_link', 'barcode_change',
    'limite_desconto_alterado', 'teto_gaveta_alterado',
    'recebido_acima_limite', 'segmento_alterado',
    'gerente_pin_config_alterada', 'onboarding_concluido'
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
  IF v_reference_id IS NOT NULL AND v_event_type <> 'recontagem_caixa' THEN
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
    'pin_recusado', 'remover_item', 'limpar_venda', 'backoffice_liberado',
    'recontagem_caixa'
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
