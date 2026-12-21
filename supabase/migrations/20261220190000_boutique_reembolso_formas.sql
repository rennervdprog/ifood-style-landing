-- =====================================================================
-- Reembolso boutique por forma (20/12/2026, itens 1-6).
--
-- Sintoma: devolução tinha Trocar / Vale-crédito / Reembolso
-- genérico. Reembolso não separava Dinheiro/Pix/Cartão, não dizia o
-- destino, não mexia na gaveta nem no fechamento.
--
-- O que entra:
--   * apparel_refunds: lote do reembolso com pernas em CENTAVOS
--     [{method, amount_cents}] (dinheiro|pix_manual|
--     maquininha_credito|maquininha_debito|vale_credito), motivo
--     obrigatório, operador, gerente autorizador, sessão e
--     gaveta antes/depois. Vale+dinheiro/Pix/cartão combinados são
--     pernas do mesmo gesto; a perna vale gera o vale-crédito.
--   * apparel_return_items: mode='refund' EXIGE refund_legs somando
--     exatamente o valor PAGO (desconto rateado, centavo), motivo
--     >= 3 e PIN de gerente (como já exigia). Dinheiro exige caixa
--     aberto da loja, trava a sessão FOR UPDATE, bloqueia acima da
--     gaveta (refund_exceeds_drawer: suprimento do gerente ou outra
--     forma) e grava movimento type='refund' em dinheiro no turno.
--     Pix/cartão são registro manual — nenhum estorno automático é
--     fingido. Replay pela mesma idempotency_key devolve o mesmo
--     resultado sem repor/baixar de novo.
--   * apparel_cancel_refund: cancela com PIN+motivo, repõe o caixa
--     (movimento refund_cancel), tira a peça do estoque de novo,
--     cancela o vale gerado se ainda não usado (usado = bloqueia) e
--     marca apparel_returns.cancelled_at (teto de devolução e
--     resumo ignoram cancelados).
--   * pdv_drawer_balance / pdv_close_session: esperado = abertura +
--     dinheiro + suprimentos − sangrias − reembolsos em dinheiro
--     + cancelamentos de reembolso. Venda R$ 50 em dinheiro com
--     reembolso R$ 50 em dinheiro volta o esperado à abertura;
--     reembolso Pix não mexe no esperado.
--   * pdv_closing_voucher_summary: + refund_cents,
--     refund_cash_cents, refund_by_method e net_cents
--     (bruto − desconto − devoluções ativas).
--   * Auditoria: eventos reembolso_boutique/reembolso_cancelado
--     com operador, autorizador, motivo, pernas, gaveta
--     antes/depois — sem PIN em detalhe/metadata.
--
-- Corpos de apparel_return_items (20261220173000), pdv_close_session
-- (20261219220000) e pdv_closing_voucher_summary (20261220140000)
-- copiados VERBATIM com os trechos do reembolso marcados.
-- pdv_drawer_balance: corpo vivo conferido em 20/12/2026
-- (pg_get_functiondef) — mesma conta canônica, sem regra extra;
-- mantida a forma plpgsql viva, só com os termos de reembolso
-- (sessão inexistente segue devolvendo 0, como no vivo).
-- Ensaio com rollback em 20/12/2026 pegou o defeito que o CI não
-- vê: pdv_movements_type_check vivo só aceitava
-- sale/sangria/suprimento/cancellation e recusava o movimento
-- type='refund' do reembolso em dinheiro (23514). A expansão do
-- CHECK para refund/refund_cancel entra nesta migration.
-- NÃO aplicada pelo merge.
--
-- Rollback: dropar apparel_cancel_refund e apparel_refunds, tirar
-- refund_id/cancelled_at de apparel_returns, recriar as 4 funções
-- das migrations citadas; event_types novos e os tipos novos de
-- movimento podem ficar nos CHECKs.
-- Rollback não desfaz reembolso já pago.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.apparel_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  session_id uuid REFERENCES public.pdv_sessions(id) ON DELETE SET NULL,
  idempotency_key text NOT NULL,
  total_cents bigint NOT NULL CHECK (total_cents > 0),
  legs jsonb NOT NULL CHECK (jsonb_typeof(legs) = 'array'),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 3),
  credit_id uuid REFERENCES public.customer_credits(id) ON DELETE SET NULL,
  operator_id uuid,
  operator_name text,
  manager_id uuid,
  manager_name text,
  drawer_before numeric,
  drawer_after numeric,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'cancelled')),
  cancelled_at timestamptz,
  cancelled_reason text,
  cancelled_by_operator_id uuid,
  cancelled_by_name text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT apparel_refunds_idempotency_uniq UNIQUE (idempotency_key)
);
CREATE INDEX IF NOT EXISTS apparel_refunds_store_created_idx
  ON public.apparel_refunds (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS apparel_refunds_order_idx
  ON public.apparel_refunds (order_id);
ALTER TABLE public.apparel_refunds ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS apparel_refunds_owner_read ON public.apparel_refunds;
CREATE POLICY apparel_refunds_owner_read ON public.apparel_refunds
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.stores s
     WHERE s.id = apparel_refunds.store_id AND s.owner_id = auth.uid()
  ));
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.apparel_refunds FROM authenticated, anon, PUBLIC;
REVOKE SELECT ON public.apparel_refunds FROM anon, PUBLIC;
GRANT SELECT ON public.apparel_refunds TO authenticated;

ALTER TABLE public.apparel_returns
  ADD COLUMN IF NOT EXISTS refund_id uuid
    REFERENCES public.apparel_refunds(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

-- Movimentos do reembolso: o CHECK vivo de pdv_movements.type só
-- aceita sale/sangria/suprimento/cancellation. Sem expandir, o
-- reembolso em dinheiro morre no INSERT do movimento (ensaio
-- 20/12/2026, 23514 pdv_movements_type_check).
DO $do$
DECLARE
  v_con text;
BEGIN
  FOR v_con IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'public.pdv_movements'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%sangria%'
  LOOP
    EXECUTE format('ALTER TABLE public.pdv_movements DROP CONSTRAINT %I', v_con);
  END LOOP;
END
$do$;
ALTER TABLE public.pdv_movements
  ADD CONSTRAINT pdv_movements_type_check CHECK (type IN (
    'sale', 'sangria', 'suprimento', 'cancellation',
    'refund', 'refund_cancel'
  ));

-- Auditoria: superconjunto do CHECK vivo + eventos do reembolso.
DO $do$
DECLARE
  v_con text;
BEGIN
  FOR v_con IN
    SELECT conname FROM pg_constraint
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
    'recebido_acima_limite', 'segmento_alterado',
    'troca_boutique', 'devolucao_boutique', 'vale_credito_gerado',
    'vale_credito_resgatado', 'vale_credito_estornado',
    'vale_credito_cancelado', 'vale_credito_expirado',
    'reembolso_boutique', 'reembolso_cancelado'
  ));

-- Saldo da gaveta: corpo vivo plpgsql preservado, com reembolso.
CREATE OR REPLACE FUNCTION public.pdv_drawer_balance(
  _session_id uuid, _store_id uuid)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_opening numeric;
  v_balance numeric;
BEGIN
  SELECT opening_amount INTO v_opening FROM public.pdv_sessions
   WHERE id = _session_id AND store_id = _store_id;
  SELECT COALESCE(v_opening, 0)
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
           WHERE type = 'refund_cancel'
             AND payment_method = 'dinheiro'), 0)
    INTO v_balance
    FROM public.pdv_movements m
   WHERE m.session_id = _session_id AND m.store_id = _store_id;
  RETURN COALESCE(v_balance, 0);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_drawer_balance(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_drawer_balance(uuid, uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.apparel_return_items(_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_order_id uuid := NULLIF(_payload->>'order_id', '')::uuid;
  v_mode text := _payload->>'mode';
  v_key text := NULLIF(btrim(COALESCE(_payload->>'idempotency_key', '')), '');
  v_items jsonb := COALESCE(_payload->'items', '[]'::jsonb);
  v_replacement_id uuid := NULLIF(_payload->>'replacement_variant_id', '')::uuid;
  v_replacement_qty numeric := NULLIF(_payload->>'replacement_quantity', '')::numeric;
  v_order record;
  v_manager jsonb;
  v_existing jsonb;
  v_item jsonb;
  v_line record;
  v_qty numeric;
  v_already numeric;
  v_variant_id uuid;
  v_paid_unit numeric;
  v_return_total numeric := 0;
  v_returned_qty numeric := 0;
  v_replacement record;
  v_replacement_total numeric := 0;
  v_difference numeric := 0;
  v_credit_amount numeric := 0;
  v_credit_id uuid;
  v_credit_code text;
  v_credit_expires timestamptz;
  v_result jsonb;
  v_detail text := '';
  -- Autoria (limpeza 20/12 item 3): operador da sessão + gerente
  -- selecionado, vindos do payload. Nome é buscado no servidor,
  -- nunca confiado do cliente.
  v_operator_id uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_manager_id uuid := NULLIF(_payload->>'manager_id', '')::uuid;
  v_operator_name text;
  -- Reembolso por forma (20/12): pernas em centavos, motivo,
  -- sessão/gaveta e destino. Modo refund sem pernas é recusado —
  -- reembolso genérico não existe mais no servidor novo.
  v_reason text := NULLIF(btrim(COALESCE(_payload->>'reason', '')), '');
  v_session_id uuid := NULLIF(_payload->>'session_id', '')::uuid;
  v_refund_legs jsonb := COALESCE(_payload->'refund_legs', '[]'::jsonb);
  v_leg jsonb;
  v_leg_method text;
  v_leg_cents bigint;
  v_legs_norm jsonb := '[]'::jsonb;
  v_legs_total_cents bigint := 0;
  v_cash_cents bigint := 0;
  v_voucher_cents bigint := 0;
  v_refund_id uuid;
  v_drawer_before numeric;
  v_drawer_after numeric;
  v_session record;
  v_legs_detail text := '';
BEGIN
  IF v_order_id IS NULL OR v_key IS NULL THEN
    RAISE EXCEPTION 'invalid_return: pedido e chave de idempotência são obrigatórios';
  END IF;
  IF v_mode NOT IN ('credit', 'refund', 'exchange') THEN
    RAISE EXCEPTION 'invalid_return_mode: %', v_mode;
  END IF;
  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'invalid_return: selecione ao menos 1 item';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = v_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found'; END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_order.store_id);
  END IF;
  IF v_order.status::text = 'cancelado' THEN
    RAISE EXCEPTION 'order_cancelled: venda cancelada não troca nem devolve (estoque já reposto)';
  END IF;

  -- Replay do mesmo gesto: mesmo resultado, nada mexe de novo.
  SELECT result INTO v_existing FROM public.apparel_return_batches
   WHERE idempotency_key = v_key AND store_id = v_order.store_id;
  IF v_existing IS NOT NULL THEN
    RETURN v_existing || jsonb_build_object('idempotent', true);
  END IF;

  -- Operador autor: só vale se for desta loja; sessão velha de
  -- outra loja vira NULL em vez de travar a devolução.
  IF v_operator_id IS NOT NULL THEN
    SELECT name INTO v_operator_name FROM public.pdv_operators
     WHERE id = v_operator_id AND store_id = v_order.store_id;
    IF NOT FOUND THEN
      v_operator_id := NULL;
      v_operator_name := NULL;
    END IF;
  END IF;

  -- Gerente selecionado: o PIN precisa ser DELE (mesma trava do
  -- ajuste). Front antigo sem manager_id: deriva do PIN, como antes.
  v_manager := CASE
    WHEN COALESCE(auth.role(), '') = 'service_role'
      THEN jsonb_build_object('operator_id', NULL, 'name', NULL)
    WHEN v_manager_id IS NOT NULL
      THEN public.apparel_assert_selected_manager(
        v_order.store_id, v_manager_id,
        NULLIF(_payload->>'manager_pin', ''))
    ELSE public.apparel_assert_manager(
      v_order.store_id, NULLIF(_payload->>'manager_pin', ''))
  END;

  IF v_mode = 'refund' THEN
    IF v_reason IS NULL OR length(v_reason) < 3 THEN
      RAISE EXCEPTION 'refund_reason_required: informe o motivo do reembolso';
    END IF;
    IF jsonb_typeof(v_refund_legs) <> 'array'
       OR jsonb_array_length(v_refund_legs) = 0 THEN
      RAISE EXCEPTION 'refund_legs_required: escolha como o cliente recebe (dinheiro, Pix manual, cartão ou vale-crédito)';
    END IF;
    FOR v_leg IN SELECT * FROM jsonb_array_elements(v_refund_legs) LOOP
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
      v_legs_total_cents := v_legs_total_cents + v_leg_cents;
      IF v_leg_method = 'dinheiro' THEN
        v_cash_cents := v_cash_cents + v_leg_cents;
      ELSIF v_leg_method = 'vale_credito' THEN
        v_voucher_cents := v_voucher_cents + v_leg_cents;
      END IF;
      v_legs_norm := v_legs_norm || jsonb_build_object(
        'method', v_leg_method, 'amount_cents', v_leg_cents);
      v_legs_detail := v_legs_detail
        || CASE WHEN v_legs_detail = '' THEN '' ELSE ' + ' END
        || format('%s %s',
             CASE v_leg_method
               WHEN 'dinheiro' THEN 'Dinheiro'
               WHEN 'pix_manual' THEN 'Pix manual'
               WHEN 'vale_credito' THEN 'Vale-crédito'
               ELSE 'Cartão (estorno manual)' END,
             (v_leg_cents::numeric / 100));
    END LOOP;
    -- Dinheiro sai da gaveta do turno aberto: sessão obrigatória,
    -- travada FOR UPDATE (dois reembolsos simultâneos serializam).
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
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    v_qty := NULLIF(v_item->>'quantity', '')::numeric;
    SELECT oi.id, oi.product_id, oi.quantity, oi.unit_price,
           COALESCE(oi.variant_id,
             NULLIF(oi.metadata->>'apparel_variant_id', '')::uuid) AS variant_id
      INTO v_line
      FROM public.order_items oi
     WHERE oi.id = NULLIF(v_item->>'order_item_id', '')::uuid
       AND oi.order_id = v_order_id;
    IF NOT FOUND OR v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_return_item: item não pertence a esta venda';
    END IF;
    SELECT COALESCE(SUM(quantity), 0) INTO v_already
      FROM public.apparel_returns
     WHERE order_item_id = v_line.id AND cancelled_at IS NULL;
    IF v_qty > v_line.quantity - v_already THEN
      RAISE EXCEPTION 'return_exceeds_sold: já devolveu % de % nesta linha',
        v_already, v_line.quantity;
    END IF;
    v_variant_id := v_line.variant_id;
    -- Valor PAGO: desconto da venda rateado pelo subtotal.
    -- Peça de R$ 100 com desconto de R$ 15 devolve R$ 85.
    v_paid_unit := ROUND(
      v_line.unit_price *
      CASE WHEN COALESCE(v_order.subtotal, 0) > 0
        THEN 1 - LEAST(GREATEST(COALESCE(v_order.pdv_discount, 0), 0),
                       v_order.subtotal) / v_order.subtotal
        ELSE 1 END, 2);
    v_return_total := v_return_total + ROUND(v_paid_unit * v_qty, 2);
    v_returned_qty := v_returned_qty + v_qty;
    v_detail := v_detail || CASE WHEN v_detail = '' THEN '' ELSE '; ' END
      || format('%s × %s (pago %s)',
           v_qty,
           CASE WHEN v_variant_id IS NOT NULL
             THEN public.apparel_variant_label(v_variant_id)
             ELSE 'item sem variante' END,
           v_paid_unit);

    IF v_variant_id IS NOT NULL THEN
      PERFORM public.apparel_adjust_stock(
        v_variant_id, v_qty, 'return', v_order_id,
        'return:' || v_key || ':' || v_line.id::text);
    END IF;
    INSERT INTO public.apparel_returns (
      store_id, order_id, order_item_id, variant_id, quantity,
      paid_unit_price, amount, mode, replacement_variant_id,
      idempotency_key, authorized_by_operator_id, authorized_by_name)
    VALUES (
      v_order.store_id, v_order_id, v_line.id, v_variant_id, v_qty,
      v_paid_unit, ROUND(v_paid_unit * v_qty, 2), v_mode,
      CASE WHEN v_mode = 'exchange' THEN v_replacement_id ELSE NULL END,
      v_key,
      NULLIF(v_manager->>'operator_id', '')::uuid,
      v_manager->>'name');
  END LOOP;

  IF v_mode = 'exchange' THEN
    IF v_replacement_id IS NULL THEN
      RAISE EXCEPTION 'invalid_exchange: escolha a variante da troca';
    END IF;
    v_replacement_qty := COALESCE(v_replacement_qty, v_returned_qty);
    SELECT v.id, v.stock_qty, v.price_override, p.price, p.store_id
      INTO v_replacement
      FROM public.product_variants v
      JOIN public.products p ON p.id = v.product_id
     WHERE v.id = v_replacement_id AND v.active
     FOR UPDATE OF v;
    IF NOT FOUND OR v_replacement.store_id <> v_order.store_id THEN
      RAISE EXCEPTION 'invalid_exchange: variante da troca não é desta loja';
    END IF;
    IF v_replacement.stock_qty < v_replacement_qty THEN
      RAISE EXCEPTION 'insufficient_stock: variante da troca sem estoque suficiente';
    END IF;
    v_replacement_total := ROUND(
      COALESCE(v_replacement.price_override, v_replacement.price)
      * v_replacement_qty, 2);
    v_difference := ROUND(v_replacement_total - v_return_total, 2);
    PERFORM public.apparel_adjust_stock(
      v_replacement_id, -v_replacement_qty, 'sale', v_order_id,
      'exchange:' || v_key);
    v_credit_amount := GREATEST(-v_difference, 0);
  ELSIF v_mode = 'credit' THEN
    v_credit_amount := v_return_total;
  ELSIF v_mode = 'refund' THEN
    -- Soma exata no centavo contra o valor PAGO (desconto rateado).
    -- Falhar aqui aborta a transação: estoque, vale e caixa voltam.
    IF v_legs_total_cents <> ROUND(v_return_total * 100)::bigint THEN
      RAISE EXCEPTION 'refund_legs_mismatch: as formas somam % centavos e o valor devolvido é % centavos',
        v_legs_total_cents, ROUND(v_return_total * 100)::bigint;
    END IF;
    v_credit_amount := v_voucher_cents::numeric / 100;
  END IF;

  IF v_credit_amount > 0 THEN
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
      v_credit_amount, v_credit_amount,
      v_order_id, 'Vale-troca devolução', v_credit_code, v_credit_expires)
    RETURNING id INTO v_credit_id;
    UPDATE public.apparel_returns SET credit_id = v_credit_id
     WHERE idempotency_key = v_key;
  END IF;

  IF v_mode = 'refund' THEN
    INSERT INTO public.apparel_refunds (
      store_id, order_id, session_id, idempotency_key, total_cents,
      legs, reason, credit_id, operator_id, operator_name,
      manager_id, manager_name, drawer_before, drawer_after, created_by)
    VALUES (
      v_order.store_id, v_order_id, v_session_id, v_key,
      v_legs_total_cents, v_legs_norm, v_reason, v_credit_id,
      v_operator_id, v_operator_name,
      NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
      v_drawer_before, v_drawer_after, auth.uid())
    RETURNING id INTO v_refund_id;
    UPDATE public.apparel_returns SET refund_id = v_refund_id
     WHERE idempotency_key = v_key AND cancelled_at IS NULL;
    -- Dinheiro: movimento próprio no turno (não é sangria nem
    -- venda). Fechamento/gaveta subtraem type='refund' em dinheiro;
    -- Pix/cartão/vale não geram movimento de gaveta.
    IF v_cash_cents > 0 THEN
      INSERT INTO public.pdv_movements (
        session_id, store_id, type, amount, payment_method,
        description, order_id, created_by)
      VALUES (
        v_session_id, v_order.store_id, 'refund',
        v_cash_cents::numeric / 100, 'dinheiro',
        'Reembolso devolução boutique', v_order_id, auth.uid());
    END IF;
  END IF;

  v_result := jsonb_build_object(
    'ok', true,
    'mode', v_mode,
    'return_total', v_return_total,
    'replacement_total', CASE WHEN v_mode = 'exchange'
      THEN v_replacement_total ELSE NULL END,
    'difference_due', CASE WHEN v_mode = 'exchange'
      THEN GREATEST(v_difference, 0) ELSE 0 END,
    'refund_amount', CASE WHEN v_mode = 'refund'
      THEN v_return_total ELSE 0 END,
    'credit_id', v_credit_id,
    'credit_code', v_credit_code,
    'credit_balance', CASE WHEN v_credit_id IS NOT NULL
      THEN v_credit_amount ELSE NULL END,
    'credit_expires_at', v_credit_expires,
    'refund_id', v_refund_id,
    'refund_legs', CASE WHEN v_mode = 'refund' THEN v_legs_norm ELSE NULL END,
    'refund_total_cents', CASE WHEN v_mode = 'refund'
      THEN v_legs_total_cents ELSE NULL END,
    'drawer_before', v_drawer_before,
    'drawer_after', v_drawer_after);

  INSERT INTO public.apparel_return_batches
    (idempotency_key, store_id, order_id, result)
  VALUES (v_key, v_order.store_id, v_order_id, v_result);

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name,
    amount, reason, detail, reference_id, session_id, metadata, created_by
  ) VALUES (
    v_order.store_id,
    CASE WHEN v_mode = 'exchange' THEN 'troca_boutique'
         WHEN v_mode = 'refund' THEN 'reembolso_boutique'
         ELSE 'devolucao_boutique' END,
    v_operator_id, v_operator_name,
    NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
    v_return_total,
    CASE WHEN v_mode = 'refund' THEN v_reason ELSE NULL END,
    left(format('%s: %s · crédito %s%s%s%s',
      CASE WHEN v_mode = 'exchange' THEN 'Troca' ELSE 'Devolução' END,
      v_detail, v_return_total,
      CASE WHEN v_mode = 'exchange'
        THEN format(' · levou %s × %s (%s) · diferença %s',
               v_replacement_qty,
               public.apparel_variant_label(v_replacement_id),
               v_replacement_total, v_difference)
        ELSE '' END,
      CASE WHEN v_credit_code IS NOT NULL
        THEN format(' · vale %s de %s até %s',
               v_credit_code, v_credit_amount,
               to_char(v_credit_expires, 'DD/MM/YYYY'))
        ELSE '' END,
      CASE WHEN v_mode = 'refund'
        THEN format(' · reembolso %s · motivo: %s%s',
               v_legs_detail, v_reason,
               CASE WHEN v_cash_cents > 0
                 THEN format(' · gaveta %s → %s',
                        v_drawer_before, v_drawer_after)
                 ELSE ' · gaveta não mexe' END)
        ELSE '' END), 500),
    v_order_id,
    v_session_id,
    jsonb_build_object(
      'mode', v_mode, 'return_total', v_return_total,
      'refund_id', v_refund_id, 'refund_legs', v_legs_norm,
      'drawer_before', v_drawer_before, 'drawer_after', v_drawer_after,
      'replacement_variant_id', v_replacement_id,
      'replacement_total', v_replacement_total,
      'difference', v_difference,
      'credit_code', v_credit_code, 'credit_amount', v_credit_amount,
      'operator_id', v_operator_id,
      'manager_id', NULLIF(v_manager->>'operator_id', '')),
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
      v_credit_amount,
      format('Vale %s de %s gerado (validade %s)',
        v_credit_code, v_credit_amount,
        to_char(v_credit_expires, 'DD/MM/YYYY')),
      v_order_id,
      jsonb_build_object('credit_id', v_credit_id, 'code', v_credit_code,
          'operator_id', v_operator_id,
          'manager_id', NULLIF(v_manager->>'operator_id', '')),
      auth.uid()
    );
  END IF;
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.apparel_return_items(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_return_items(jsonb)
  TO authenticated, service_role;

-- ── Cancelar reembolso: restaura estoque/caixa/saldo com PIN ──────
CREATE OR REPLACE FUNCTION public.apparel_cancel_refund(_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_refund_id uuid := NULLIF(_payload->>'refund_id', '')::uuid;
  v_reason text := NULLIF(btrim(COALESCE(_payload->>'reason', '')), '');
  v_operator_id uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_manager_id uuid := NULLIF(_payload->>'manager_id', '')::uuid;
  v_operator_name text;
  v_refund record;
  v_manager jsonb;
  v_line record;
  v_credit record;
  v_cash_cents bigint := 0;
  v_leg jsonb;
BEGIN
  IF v_refund_id IS NULL THEN
    RAISE EXCEPTION 'refund_not_found';
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 THEN
    RAISE EXCEPTION 'refund_reason_required: informe o motivo do cancelamento';
  END IF;
  SELECT * INTO v_refund FROM public.apparel_refunds
   WHERE id = v_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_refund.store_id);
  END IF;
  IF v_refund.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', true, 'idempotent', true,
      'refund_id', v_refund_id, 'status', 'cancelled');
  END IF;
  IF v_operator_id IS NOT NULL THEN
    SELECT name INTO v_operator_name FROM public.pdv_operators
     WHERE id = v_operator_id AND store_id = v_refund.store_id;
    IF NOT FOUND THEN
      v_operator_id := NULL;
      v_operator_name := NULL;
    END IF;
  END IF;
  v_manager := CASE
    WHEN COALESCE(auth.role(), '') = 'service_role'
      THEN jsonb_build_object('operator_id', NULL, 'name', NULL)
    WHEN v_manager_id IS NOT NULL
      THEN public.apparel_assert_selected_manager(
        v_refund.store_id, v_manager_id,
        NULLIF(_payload->>'manager_pin', ''))
    ELSE public.apparel_assert_manager(
      v_refund.store_id, NULLIF(_payload->>'manager_pin', ''))
  END;
  -- Vale gerado pela perna vale: só cancela se ninguém usou.
  IF v_refund.credit_id IS NOT NULL THEN
    SELECT * INTO v_credit FROM public.customer_credits
     WHERE id = v_refund.credit_id FOR UPDATE;
    IF FOUND AND COALESCE(v_credit.balance_cents,
         ROUND(v_credit.balance * 100)::bigint)
       < COALESCE(v_credit.initial_amount_cents,
         ROUND(v_credit.amount * 100)::bigint) THEN
      RAISE EXCEPTION 'refund_credit_already_used: o vale deste reembolso já foi usado; cancele pela Auditoria com o gerente';
    END IF;
  END IF;
  -- Estoque: a peça sai de novo (desfaz a reposição), uma vez.
  FOR v_line IN
    SELECT * FROM public.apparel_returns
     WHERE refund_id = v_refund_id AND cancelled_at IS NULL
  LOOP
    IF v_line.variant_id IS NOT NULL THEN
      PERFORM public.apparel_adjust_stock(
        v_line.variant_id, -v_line.quantity, 'sale', v_refund.order_id,
        'refund-cancel:' || v_refund.idempotency_key || ':' || v_line.id::text);
    END IF;
  END LOOP;
  UPDATE public.apparel_returns SET cancelled_at = now()
   WHERE refund_id = v_refund_id AND cancelled_at IS NULL;
  -- Caixa: dinheiro volta como movimento próprio no mesmo turno
  -- (se o turno já fechou, o movimento fica no turno do reembolso e
  -- o histórico mostra; gaveta atual não é inventada).
  SELECT COALESCE(SUM((leg->>'amount_cents')::bigint), 0) INTO v_cash_cents
    FROM jsonb_array_elements(v_refund.legs) leg
   WHERE leg->>'method' = 'dinheiro';
  IF v_cash_cents > 0 AND v_refund.session_id IS NOT NULL THEN
    INSERT INTO public.pdv_movements (
      session_id, store_id, type, amount, payment_method,
      description, order_id, created_by)
    VALUES (
      v_refund.session_id, v_refund.store_id, 'refund_cancel',
      v_cash_cents::numeric / 100, 'dinheiro',
      'Cancelamento de reembolso boutique', v_refund.order_id, auth.uid());
  END IF;
  IF v_refund.credit_id IS NOT NULL THEN
    UPDATE public.customer_credits
       SET status = 'cancelled', balance = 0, balance_cents = 0,
           cancelled_at = now()
     WHERE id = v_refund.credit_id;
    INSERT INTO public.voucher_movements (
      store_id, voucher_id, type, amount_cents, balance_after_cents,
      sale_id, session_id, operator_id, manager_id, idempotency_key)
    VALUES (
      v_refund.store_id, v_refund.credit_id, 'cancel',
      COALESCE(v_credit.initial_amount_cents,
        ROUND(v_credit.amount * 100)::bigint), 0,
      v_refund.order_id, v_refund.session_id, v_operator_id,
      NULLIF(v_manager->>'operator_id', '')::uuid,
      'cancel:refund:' || v_refund.idempotency_key)
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;
  UPDATE public.apparel_refunds
     SET status = 'cancelled', cancelled_at = now(),
         cancelled_reason = v_reason,
         cancelled_by_operator_id =
           NULLIF(v_manager->>'operator_id', '')::uuid,
         cancelled_by_name = v_manager->>'name'
   WHERE id = v_refund_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name,
    amount, reason, detail, reference_id, session_id, metadata, created_by
  ) VALUES (
    v_refund.store_id, 'reembolso_cancelado',
    v_operator_id, v_operator_name,
    NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
    v_refund.total_cents::numeric / 100, v_reason,
    left(format('Reembolso cancelado: %s · motivo: %s',
      v_refund.legs::text, v_reason), 500),
    v_refund.order_id, v_refund.session_id,
    jsonb_build_object('refund_id', v_refund_id,
      'legs', v_refund.legs, 'total_cents', v_refund.total_cents,
      'operator_id', v_operator_id,
      'manager_id', NULLIF(v_manager->>'operator_id', '')),
    auth.uid()
  );
  RETURN jsonb_build_object('ok', true, 'refund_id', v_refund_id,
    'status', 'cancelled', 'total_cents', v_refund.total_cents);
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_cancel_refund(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_cancel_refund(jsonb)
  TO authenticated, service_role;

-- ── Fechamento: esperado com reembolso em dinheiro ──
CREATE OR REPLACE FUNCTION public.pdv_close_session(
  _session_id uuid,
  _store_id uuid,
  _pin text,
  _counted_amount numeric,
  _expected_amount numeric DEFAULT NULL,
  _closing_method text DEFAULT 'open'::text,
  _denomination_count jsonb DEFAULT NULL::jsonb,
  _justification text DEFAULT NULL
)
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
  IF _pin IS NULL OR _pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch');
  END IF;
  IF _counted_amount IS NULL OR _counted_amount < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;

  PERFORM public.pdv_assert_store_owner(_store_id);

  SELECT public.pdv_verify_manager_pin(_store_id, _pin) INTO v_verify;
  IF v_verify IS NULL OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false,
      'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
      'retry_after_seconds', NULLIF(v_verify->>'retry_after_seconds', '')::integer);
  END IF;
  v_operator_id := NULLIF(v_verify->>'operator_id', '')::uuid;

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
$function$;

REVOKE ALL ON FUNCTION public.pdv_close_session(
  uuid, uuid, text, numeric, numeric, text, jsonb, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_session(
  uuid, uuid, text, numeric, numeric, text, jsonb, text
) TO authenticated, service_role;
-- ── Resumo do fechamento: reembolso por forma ──
CREATE OR REPLACE FUNCTION public.pdv_closing_voucher_summary(
  _store_id uuid, _session_id uuid)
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
         COALESCE(SUM(ROUND(COALESCE(pdv_discount, 0) * 100)), 0)::bigint
    INTO v_gross, v_discount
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
    'net_cents', v_gross - v_discount - v_returns);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_closing_voucher_summary(uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_closing_voucher_summary(uuid, uuid)
  TO authenticated, service_role;
