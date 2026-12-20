-- =====================================================================
-- PDV — residuos do reteste de 19/12/2026 23h (itens 1 e 2, servidor)
--
-- NAO APLICADA pelo merge. O front deste PR funciona sem ela:
--   - a guarda do valor recebido (confirmacao extra, PIN do gerente
--     na faixa B, teto duro) ja vale na tela do balcao e da comanda;
--   - pdv_finalize_sale ignora cash_received/cash_manager_pin no
--     payload e pdv_close_tab repete sem os parametros novos quando
--     o PostgREST devolve PGRST202 (funcao antiga).
-- A reverificacao no servidor e a Auditoria (recebido_acima_limite)
-- so passam a valer depois desta migration. Aplicacao e palavra
-- separada do Renner, DEPOIS do front em producao.
-- Depende de 20261219140000 (pdv_audit_events), 20261218180000
-- (pdv_finalize_sale/pdv_close_tab vivos), 20261219220000
-- (pdv_log_audit_event vivo) e 20261219235000 (pdv_open_session
-- vivo + pdv_verify_manager_pin), ja aplicadas.
--
-- Conteudo:
--   1) Item 1: event_type recebido_acima_limite no CHECK de
--      pdv_audit_events e na whitelist de pdv_log_audit_event
--      (corpo de 20261219220000 + 1 tipo).
--   2) Item 1: pdv_assert_cash_received — mesma regra da tela
--      (pdvCashReceivedGuard): faixa A > 10x o total e > R$ 200;
--      faixa B acima de stores.settings.pdv_cash_received_limit
--      (ausente/invalido = R$ 1.000) pede PIN de gerente (bootstrap
--      sem gerente: so a confirmacao da tela, auditoria sem
--      autorizador); acima de R$ 1.000.000 recusa sempre.
--   3) Item 1: pdv_finalize_sale (corpo de 20261218180000) le
--      cash_received/cash_manager_pin do payload, reverifica e
--      grava recebido_acima_limite na mesma transacao.
--   4) Item 1: pdv_close_tab ganha _cash_received/_cash_manager_pin
--      (assinatura antiga sai p/ o PostgREST nao ficar ambiguo),
--      mesma reverificacao e auditoria.
--   5) Item 2: pdv_open_session (corpo de 20261219235000) com a
--      frase completa do invalid_opening_amount: troco, maximo de
--      R$ 1.000.000,00 e limite da loja que pede o PIN.
--
-- Rollback: restaurar pdv_finalize_sale/pdv_close_tab de
-- 20261218180000 (close_tab volta a assinatura de 6 parametros),
-- pdv_log_audit_event de 20261219220000 e pdv_open_session de
-- 20261219235000; DROP FUNCTION pdv_assert_cash_received; o
-- event_type novo pode ficar no CHECK (linhas gravadas continuam
-- legiveis).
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
    'recebido_acima_limite'
  ));

-- Whitelist da RPC de registro (corpo de 20261219220000 + 1 tipo).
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
    'recebido_acima_limite'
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

-- ── 2) Item 1: reverificacao do valor recebido ─────────────────────
-- Espelho de pdvCashReceivedGuard (front). Retorna jsonb:
-- {needs_audit, limit, authorizer_id, authorizer_name}. Recusa com
-- codigo proprio (cash_received_too_high, cash_received_below_total,
-- cash_manager_pin_required, cash_manager_pin_invalid) — nunca a
-- frase generica de desconto/PIN.
CREATE OR REPLACE FUNCTION public.pdv_assert_cash_received(
  _store_id uuid, _total numeric, _cash_received numeric,
  _cash_manager_pin text)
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
    RAISE EXCEPTION
      'cash_received_below_total: valor recebido menor que o total da venda; confira o valor entregue pelo cliente';
  END IF;

  -- Faixa A: mais de 10x o total E mais de R$ 200 (centavos, estrito).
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
  IF v_has_manager AND COALESCE(auth.role(), '') <> 'service_role' THEN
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
$function$;

REVOKE ALL ON FUNCTION public.pdv_assert_cash_received(uuid, numeric, numeric, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_assert_cash_received(uuid, numeric, numeric, text)
  TO authenticated, service_role;

-- ── 3) Item 1: pdv_finalize_sale (corpo de 20261218180000 + recebido) ──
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
  -- Bloco 6 M6: cliente identificado p/ fiado + pagamentos normalizados.
  v_customer_name   text := NULLIF(btrim(_payload->>'customer_name'), '');
  v_client_id       uuid := NULLIF(_payload->>'client_id', '')::uuid;
  v_payments_norm   jsonb := '[]'::jsonb;
  v_primary_amount  numeric := -1;
  v_sold_by_weight  boolean;
  -- Item 1 (residuos 23h): valor recebido + PIN do recebido alto,
  -- separados do PIN de desconto (manager_pin).
  v_cash_received   numeric := NULLIF(_payload->>'cash_received', '')::numeric;
  v_cash_manager_pin text := NULLIF(_payload->>'cash_manager_pin', '');
  v_cash_assert     jsonb;
  v_operator_name   text;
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

  -- Idempotência: se já existe pedido com este client_uuid NESTA loja,
  -- retorna ele. Bloco 6 (baixo): roda ANTES da checagem de sessão
  -- aberta — a fila offline que reenvia depois do fechamento recebe o
  -- pedido existente, nao erro. Depois do dono: replay de outra loja
  -- nao vaza o order_id nem dispara a baixa.
  IF v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_existing_id FROM public.orders
    WHERE client_uuid = v_client_uuid AND store_id = v_store_id LIMIT 1;
    IF v_existing_id IS NOT NULL THEN
      -- Fase 2 (L-02b): replay de venda já criada (ex.: payload enfileirado
      -- por JS antigo) ainda deve a baixa. O claim torna idempotente; sem
      -- saldo, registra o alerta e NÃO aborta — a venda já existe.
      -- Bloco 3 A6: a baixa é sempre do servidor, sem flag do cliente.
      SELECT public.pdv_decrement_order_items(v_existing_id, false) INTO v_decrement_ok;
      RETURN jsonb_build_object('order_id', v_existing_id, 'idempotent', true, 'stock_decremented', COALESCE(v_decrement_ok, false));
    END IF;
    -- Bloco 3 A8 (E2E 18/12): client_uuid já usado em OUTRA loja retornava
    -- {order_id: null, idempotent: true} — sucesso falso, nenhuma venda.
    -- Agora é recusa clara (sem vazar de qual loja/pedido é o uuid).
    IF EXISTS (SELECT 1 FROM public.orders WHERE client_uuid = v_client_uuid) THEN
      RAISE EXCEPTION 'client_uuid_conflict: este identificador de venda já foi usado; conclua a venda de novo';
    END IF;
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
    IF v_item_product IS NULL OR v_item_qty <= 0 OR v_item_qty > 10000
       OR v_item_price IS NULL OR v_item_price < 0 OR v_item_price > 1000000 THEN
      RAISE EXCEPTION 'invalid_item: item sem produto, quantidade ou preço válido';
    END IF;
    SELECT sold_by_weight INTO v_sold_by_weight FROM public.products
     WHERE id = v_item_product AND store_id = v_store_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'product_not_found_or_other_store: produto % não é desta loja', v_item_product;
    END IF;
    -- Bloco 6 (baixo): quantidade fracionada so onde faz sentido
    -- (produto por peso); 0,5 pastel unitario e recusado.
    IF v_item_qty <> trunc(v_item_qty) AND NOT COALESCE(v_sold_by_weight, false) THEN
      RAISE EXCEPTION 'invalid_quantity: quantidade fracionada só em produto vendido por peso';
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

  -- Pagamentos: valor >= 0 (0 cobre parcela zerada/cortesia); método não
  -- vazio; soma = total. Bloco 3 A4: total zero (cortesia, desconto 100%
  -- já exige PIN de gerente acima) é venda legítima e pode vir sem
  -- pagamentos; total > 0 sem pagamentos segue recusado.
  IF jsonb_typeof(v_payments) <> 'array'
     OR (jsonb_array_length(v_payments) = 0 AND v_expected_total > 0) THEN
    RAISE EXCEPTION 'no_payments';
  END IF;

  FOR v_payment IN SELECT * FROM jsonb_array_elements(v_payments) LOOP
    v_payment_amount := (v_payment->>'amount')::numeric;
    -- Bloco 6 M6: forma de pagamento e lista fechada, normalizada
    -- (DINHEIRO /espaco viram dinheiro; bitcoin_xyz e recusado).
    v_payment_method := public.pdv_normalize_payment_method(v_payment->>'method', 'pdv');
    IF v_payment_amount IS NULL OR v_payment_amount < 0 OR v_payment_amount > 1000000 THEN
      RAISE EXCEPTION 'invalid_payment: pagamento sem valor ou método';
    END IF;
    IF v_payment_method IS NULL THEN
      RAISE EXCEPTION 'invalid_payment_method: forma de pagamento não aceita no PDV (%)', v_payment->>'method';
    END IF;
    IF v_payment_method = 'fiado' AND v_payment_amount > 0
       AND COALESCE(length(v_customer_name), 0) < 2 AND v_client_id IS NULL THEN
      RAISE EXCEPTION 'fiado_requires_customer: venda fiado precisa do nome do cliente';
    END IF;
    v_payments_sum := v_payments_sum + v_payment_amount;
    v_payments_norm := v_payments_norm || jsonb_build_object(
      'method', v_payment_method, 'amount', ROUND(v_payment_amount, 2));
    -- Principal derivado: maior parcela (empate = primeira).
    IF v_payment_amount > v_primary_amount THEN
      v_primary_amount := v_payment_amount;
      v_primary_method := v_payment_method;
    END IF;
  END LOOP;

  -- Bloco 6 (baixo): soma fecha no centavo com o total gravado
  -- (antes total+0,01 passava e o movimento divergia do pedido).
  IF ROUND(v_payments_sum, 2) <> ROUND(v_total, 2) THEN
    RAISE EXCEPTION 'payments_mismatch: soma dos pagamentos (%) difere do total da venda (%)', v_payments_sum, v_total;
  END IF;

  -- Método principal coerente com os pagamentos (derivado acima); o
  -- declarado, se vier, precisa ser da lista fechada. Cortesia
  -- (total zero, sem pagamentos) grava 'cortesia'.
  IF NULLIF(_payload->>'payment_method', '') IS NOT NULL
     AND public.pdv_normalize_payment_method(_payload->>'payment_method', 'pdv') IS NULL
     AND NOT (v_expected_total = 0
              AND lower(btrim(_payload->>'payment_method')) = 'cortesia') THEN
    RAISE EXCEPTION 'invalid_payment_method: forma de pagamento não aceita no PDV (%)', _payload->>'payment_method';
  END IF;
  IF v_primary_amount < 0 THEN
    v_primary_method := 'cortesia';
  END IF;

  -- Item 1 (residuos 23h): recebido absurdo reverificado no
  -- servidor (faixa B pede PIN de gerente; acima de R$ 1.000.000
  -- nao confirma). Payload antigo sem cash_received nao muda nada.
  v_cash_assert := public.pdv_assert_cash_received(
    v_store_id, v_total, v_cash_received, v_cash_manager_pin);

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
    client_uuid, metadata
  ) VALUES (
    v_store_id, v_client_id, 'pdv', v_session_id, v_table_id,
    v_subtotal, 0, v_discount, v_commission, v_total,
    0, v_primary_method, v_payments_norm, 'Balcão',
    COALESCE(v_table_id || ' — Presencial', 'Pedido presencial'),
    'finalizado',
    v_client_uuid,
    CASE WHEN v_customer_name IS NOT NULL
         THEN jsonb_build_object('customer_name', left(v_customer_name, 120))
         ELSE NULL END
  )
  ON CONFLICT (client_uuid) WHERE client_uuid IS NOT NULL DO NOTHING
  RETURNING id INTO v_order_id;

  -- Se o CONFLICT evitou o insert (corrida), busca o existente (nesta loja)
  IF v_order_id IS NULL AND v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_order_id FROM public.orders
    WHERE client_uuid = v_client_uuid AND store_id = v_store_id LIMIT 1;
    -- Bloco 3 A8: corrida com outra loja usando o mesmo uuid — recusa
    -- clara, nunca sucesso com order_id null.
    IF v_order_id IS NULL THEN
      RAISE EXCEPTION 'client_uuid_conflict: este identificador de venda já foi usado; conclua a venda de novo';
    END IF;
    -- Fase 2 (L-02b): mesmo tratamento do early return acima.
    SELECT public.pdv_decrement_order_items(v_order_id, false) INTO v_decrement_ok;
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
      left(NULLIF(v_item->>'observations',''), 500),
      CASE WHEN v_item ? 'metadata' AND v_item->'metadata' <> 'null'::jsonb
           THEN v_item->'metadata' ELSE NULL END
    );
  END LOOP;

  -- Fase 2 (L-02a/L-03): baixa DENTRO da transação, com claim. Insuficiência
  -- (caminho direto) aborta a venda inteira — o 2º caixa recebe
  -- insufficient_stock ANTES de concluir.
  -- Bloco 3 A6 (E2E 18/12): SEMPRE, ignorando a flag decrement_stock do
  -- cliente (false/ausente vendia 10 de estoque 4 sem baixar nem travar).
  PERFORM public.pdv_decrement_order_items(v_order_id, true);

  FOR v_payment IN SELECT * FROM jsonb_array_elements(v_payments_norm) LOOP
    -- Bloco 3 A4: parcela zero/cortesia não gera movimento (amount > 0 é
    -- constraint do caixa; movimento zero quebrava com erro cru na tela).
    IF (v_payment->>'amount')::numeric = 0 THEN CONTINUE; END IF;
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

  -- Item 1 (residuos 23h): faixa B entra na Auditoria na mesma
  -- transacao, com total/recebido/troco/limite e autorizador.
  IF COALESCE((v_cash_assert->>'needs_audit')::boolean, false) THEN
    SELECT name INTO v_operator_name FROM public.pdv_operators
     WHERE id = v_operator_id AND store_id = v_store_id;
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name, amount, detail,
      reference_id, session_id, metadata, created_by
    ) VALUES (
      v_store_id,
      'recebido_acima_limite',
      CASE WHEN v_operator_name IS NULL THEN NULL ELSE v_operator_id END,
      v_operator_name,
      NULLIF(v_cash_assert->>'authorizer_id', '')::uuid,
      v_cash_assert->>'authorizer_name',
      v_cash_received,
      format(
        '%s · total R$ %s · recebido R$ %s · troco R$ %s · limite R$ %s',
        CASE WHEN NULLIF(v_cash_assert->>'authorizer_id', '') IS NULL
          THEN 'Valor recebido acima do limite confirmado sem gerente cadastrado'
          ELSE 'Valor recebido acima do limite autorizado pelo gerente' END,
        replace(to_char(v_total, 'FM999999990.00'), '.', ','),
        replace(to_char(v_cash_received, 'FM999999990.00'), '.', ','),
        replace(to_char(v_cash_received - v_total, 'FM999999990.00'), '.', ','),
        replace(to_char((v_cash_assert->>'limit')::numeric, 'FM999999990.00'), '.', ',')),
      v_order_id, v_session_id,
      jsonb_build_object(
        'unit', 'brl',
        'total', v_total,
        'cash_received', v_cash_received,
        'troco', v_cash_received - v_total,
        'limit', (v_cash_assert->>'limit')::numeric),
      auth.uid()
    );
  END IF;

  RETURN jsonb_build_object('order_id', v_order_id, 'idempotent', false, 'stock_decremented', true);
END;
$function$
;

REVOKE ALL ON FUNCTION public.pdv_finalize_sale(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_finalize_sale(jsonb)
  TO authenticated, service_role;

-- ── 4) Item 1: pdv_close_tab com recebido (corpo de 20261218180000) ──
-- A assinatura antiga sai para o PostgREST nao ficar ambiguo entre
-- duas funcoes com parametros default (mesmo padrao da abertura).
DROP FUNCTION IF EXISTS public.pdv_close_tab(uuid, uuid, jsonb, numeric, numeric, text);

CREATE OR REPLACE FUNCTION public.pdv_close_tab(
  _tab_id uuid, _session_id uuid, _payments jsonb,
  _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0,
  _manager_pin text DEFAULT NULL::text,
  _cash_received numeric DEFAULT NULL::numeric,
  _cash_manager_pin text DEFAULT NULL::text)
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
BEGIN
  SELECT t.store_id, t.table_id, NULLIF(btrim(t.customer_name), '')
    INTO _store, _table, _customer_name
    FROM public.pdv_tabs t WHERE t.id=_tab_id AND t.status='open';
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
  IF _discount < 0 OR _discount > _subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', _discount;
  END IF;
  -- Bloco 2 (E2E 18/12): desconto acima de 10% exige PIN de gerente.
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_discount_manager_pin(_store, _subtotal, _discount, _manager_pin);
  END IF;
  _total := GREATEST(_subtotal - _discount, 0);

  -- Bloco 3 A4: cortesia (desconto 100%, PIN de gerente já exigido acima)
  -- fecha sem pagamentos; parcela negativa/sem método é recusada (antes
  -- só a soma era conferida e o movimento zero quebrava na constraint).
  IF (_payments IS NULL OR jsonb_array_length(_payments) = 0) AND _total > 0 THEN
    RAISE EXCEPTION 'no_payments';
  END IF;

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
    _store, _total, _cash_received, _cash_manager_pin);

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
    CASE WHEN _customer_name IS NOT NULL
         THEN jsonb_build_object('customer_name', left(_customer_name, 120))
         ELSE NULL END
  ) RETURNING id INTO _order_id;

  FOR _item IN SELECT * FROM public.pdv_tab_items WHERE tab_id=_tab_id LOOP
    INSERT INTO public.order_items (order_id, product_id, quantity, unit_price, addons, observations, metadata)
      VALUES (_order_id, _item.product_id, _item.quantity, _item.unit_price,
        _item.addons, _item.observations,
        -- Bloco 3 A3: item avulso preserva o nome (order_items não tem
        -- coluna de nome; sem isto o histórico perde o que foi vendido).
        CASE WHEN _item.product_id IS NULL
             THEN COALESCE(_item.metadata, '{}'::jsonb)
                  || jsonb_build_object('avulso_name', _item.name)
             ELSE _item.metadata END)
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

  FOR _payment IN SELECT * FROM jsonb_array_elements(_payments_norm) LOOP
    -- Bloco 3 A4: parcela zero/cortesia não gera movimento no caixa.
    IF (_payment->>'amount')::numeric = 0 THEN CONTINUE; END IF;
    INSERT INTO public.pdv_movements (session_id, store_id, type, amount, payment_method, description, order_id, created_by)
    VALUES (_session_id, _store, 'sale', (_payment->>'amount')::numeric, _payment->>'method',
            COALESCE(_table_label, 'Comanda') || ' - Fechamento', _order_id, auth.uid());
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
        replace(to_char(_cash_received - _total, 'FM999999990.00'), '.', ','),
        replace(to_char((_cash_assert->>'limit')::numeric, 'FM999999990.00'), '.', ',')),
      _order_id, _session_id,
      jsonb_build_object(
        'unit', 'brl',
        'total', _total,
        'cash_received', _cash_received,
        'troco', _cash_received - _total,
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

REVOKE ALL ON FUNCTION public.pdv_close_tab(uuid, uuid, jsonb, numeric, numeric, text, numeric, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_tab(uuid, uuid, jsonb, numeric, numeric, text, numeric, text)
  TO authenticated, service_role;

-- ── 5) Item 2: pdv_open_session com a frase completa do teto duro ──
-- (corpo de 20261219235000; so a leitura do limite sobe e a recusa
-- acima do maximo ganha troco/maximo/limite na mensagem)
CREATE OR REPLACE FUNCTION public.pdv_open_session(
  _store_id uuid,
  _opening_amount numeric,
  _operator_id uuid DEFAULT NULL::uuid,
  _manager_pin text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existing public.pdv_sessions%ROWTYPE;
  v_session public.pdv_sessions%ROWTYPE;
  v_limit numeric;
  v_last_closing numeric;
  v_needs_manager boolean;
  v_has_manager boolean;
  v_verify jsonb;
  v_authorizer_id uuid;
  v_authorizer_name text;
  v_operator_name text;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  -- Item 2 (residuos 23h): o limite da loja entra na frase do erro —
  -- ele e o limiar que pede PIN; acima do maximo nao abre.
  BEGIN
    SELECT (settings->>'pdv_opening_amount_limit')::numeric
      INTO v_limit FROM public.stores WHERE id = _store_id;
  EXCEPTION WHEN OTHERS THEN
    v_limit := NULL;
  END;
  IF v_limit IS NULL OR v_limit <= 0 THEN
    v_limit := 1000;
  END IF;
  IF _opening_amount IS NULL OR _opening_amount < 0 THEN
    RAISE EXCEPTION
      'invalid_opening_amount: troco inicial inválido; confira a contagem — acima do limite de R$ %s a abertura pede confirmação extra e PIN de gerente',
      replace(to_char(v_limit, 'FM999999990.00'), '.', ',');
  END IF;
  IF _opening_amount > 1000000 THEN
    RAISE EXCEPTION
      'invalid_opening_amount: troco inicial de R$ %s acima do máximo de R$ 1.000.000,00; o caixa não abre com esse valor, nem com PIN de gerente — confira a contagem, acima do limite de R$ %s a abertura já pede confirmação extra e PIN de gerente',
      replace(to_char(_opening_amount, 'FM999999990.00'), '.', ','),
      replace(to_char(v_limit, 'FM999999990.00'), '.', ',');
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

  -- Sem caixa aberto, a trava de trial/assinatura vale aqui.
  BEGIN
    PERFORM public.pdv_assert_store_can_sell(_store_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'trial_expired%' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'trial_expired');
    END IF;
    RAISE;
  END;

  -- Item 3: troco muito alto ou muito acima do ultimo fechamento
  -- exige PIN de gerente (mesma regra da tela, em centavos).
  -- v_limit ja lido acima (item 2).
  SELECT closing_amount INTO v_last_closing
    FROM public.pdv_sessions
   WHERE store_id = _store_id AND status = 'closed'
     AND closing_amount IS NOT NULL
   ORDER BY closed_at DESC NULLS LAST
   LIMIT 1;
  v_needs_manager :=
    round(_opening_amount * 100) > round(v_limit * 100)
    OR (v_last_closing IS NOT NULL
        AND round(_opening_amount * 100) >
            round(GREATEST(v_last_closing + 500, 3 * v_last_closing) * 100));

  IF v_needs_manager THEN
    SELECT EXISTS (SELECT 1 FROM public.pdv_operators
                    WHERE store_id = _store_id AND role = 'gerente'
                      AND active = true)
      INTO v_has_manager;
    -- Bootstrap sem gerente: nao ha PIN para pedir; a confirmacao
    -- extra da tela vale e a auditoria registra sem autorizador.
    IF v_has_manager THEN
      IF _manager_pin IS NULL OR _manager_pin = '' THEN
        RETURN jsonb_build_object(
          'ok', false, 'error', 'opening_manager_pin_required');
      END IF;
      v_verify := public.pdv_verify_manager_pin(_store_id, _manager_pin);
      IF v_verify IS NULL
         OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
        RETURN jsonb_build_object('ok', false,
          'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
          'retry_after_seconds',
            NULLIF(v_verify->>'retry_after_seconds', '')::integer);
      END IF;
      v_authorizer_id := NULLIF(v_verify->>'operator_id', '')::uuid;
      v_authorizer_name := v_verify->>'operator_name';
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.pdv_sessions
      (store_id, opened_by, opened_by_operator_id, opening_amount, status)
    VALUES (_store_id, auth.uid(), _operator_id, _opening_amount, 'open')
    RETURNING * INTO v_session;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_existing FROM public.pdv_sessions
     WHERE store_id = _store_id AND status = 'open' LIMIT 1;
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_open',
                              'session', to_jsonb(v_existing));
  END;

  -- Auditoria da abertura na mesma transacao: valor, operador e
  -- autorizador (quando o valor pediu gerente). A tela deduplica
  -- contra a fonte legada de sessoes pela referencia (sessao).
  SELECT name INTO v_operator_name FROM public.pdv_operators
   WHERE id = _operator_id AND store_id = _store_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, detail,
    reference_id, session_id, metadata, created_by
  ) VALUES (
    _store_id,
    'abrir_caixa',
    CASE WHEN v_operator_name IS NULL THEN NULL ELSE _operator_id END,
    v_operator_name,
    v_authorizer_id, v_authorizer_name,
    _opening_amount,
    CASE WHEN v_needs_manager
      THEN format(
        'Abertura de caixa autorizada pelo gerente · troco inicial R$ %s',
        replace(to_char(_opening_amount, 'FM999999990.00'), '.', ','))
      ELSE format(
        'Abertura de caixa · troco inicial R$ %s',
        replace(to_char(_opening_amount, 'FM999999990.00'), '.', ','))
    END,
    v_session.id, v_session.id,
    jsonb_build_object('unit', 'brl'),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'session', to_jsonb(v_session),
    'opening_authorized_by', v_authorizer_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_open_session(uuid, numeric, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_open_session(uuid, numeric, uuid, text)
  TO authenticated, service_role;
