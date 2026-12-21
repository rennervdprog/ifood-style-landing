-- Reembolso parcial por item + auditoria do cancelamento (20/12/2026)
--
-- Item 1: venda concluída ganha "Reembolsar itens" além do cancelar
-- integral. Preço líquido pago por linha em centavos inteiros, com
-- desconto rateado determinístico (maior resto sobre o bruto da
-- linha; a última unidade zera o restante no centavo). Forma
-- original sugerida na tela; dinheiro/Pix manual/cartão manual/
-- vale/dividido somando exato. Motivo + PIN de gerente sempre —
-- trocar a forma nunca é sem motivo+PIN. Dinheiro sai da gaveta
-- (movimento type='refund', conta do fechamento já subtrai),
-- Pix/cartão/vale não mexem na gaveta. Estoque repõe a quantidade/
-- variante uma vez (idempotência por chave + restante travado na
-- linha do pedido). Status da venda: refund_status parcial/total.
--
-- Item 2: cancelar/reembolsar grava operador da sessão, gerente
-- autorizador (nome/id, nunca PIN), motivo, venda/itens, forma/
-- valor e estoque/gaveta antes/depois na Auditoria. Sem operador,
-- bloqueia antes. Retorno de estoque é 'return' com reason
-- 'reembolso'/'cancelamento' — nunca suprimento.
--
-- ORDEM: aplicar DEPOIS da 20261220190000 (reembolso boutique),
-- de onde vêm apparel_returns.cancelled_at/mode e o movimento
-- type='refund'. Os trechos abaixo repetem o mínimo em forma
-- idempotente para a função não nascer quebrada fora de ordem.
--
-- Não altera núcleo provado: troca/vale boutique, fechamento e
-- gaveta seguem as mesmas contas. Cancelar integral depois de
-- reembolso parcial é recusado (reembolse o restante) para não
-- repor estoque nem tirar dinheiro duas vezes.

-- Status de reembolso da venda (a coluna não existia no esquema:
-- sem isto o UPDATE de refund_status quebra em runtime).
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS refund_status text;

-- Movimento de reembolso em dinheiro precisa caber no CHECK vivo.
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

CREATE TABLE IF NOT EXISTS public.pdv_sale_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  session_id uuid REFERENCES public.pdv_sessions(id) ON DELETE SET NULL,
  idempotency_key text NOT NULL,
  total_cents bigint NOT NULL CHECK (total_cents > 0),
  legs jsonb NOT NULL CHECK (jsonb_typeof(legs) = 'array'),
  reason text NOT NULL,
  credit_id uuid REFERENCES public.customer_credits(id) ON DELETE SET NULL,
  operator_id uuid,
  operator_name text,
  manager_id uuid,
  manager_name text,
  drawer_before numeric,
  drawer_after numeric,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS public.pdv_sale_refund_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_id uuid NOT NULL REFERENCES public.pdv_sale_refunds(id) ON DELETE CASCADE,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  order_item_id uuid NOT NULL,
  product_id uuid,
  variant_id uuid,
  quantity numeric NOT NULL CHECK (quantity > 0),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  stock_before numeric,
  stock_after numeric,
  label text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pdv_sale_refund_items_order_item_idx
  ON public.pdv_sale_refund_items (order_item_id);
CREATE INDEX IF NOT EXISTS pdv_sale_refunds_order_idx
  ON public.pdv_sale_refunds (order_id, status);

ALTER TABLE public.pdv_sale_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pdv_sale_refund_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pdv_sale_refunds_owner_read ON public.pdv_sale_refunds;
CREATE POLICY pdv_sale_refunds_owner_read ON public.pdv_sale_refunds
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.stores s
             WHERE s.id = pdv_sale_refunds.store_id
               AND s.owner_id = auth.uid()));
DROP POLICY IF EXISTS pdv_sale_refund_items_owner_read
  ON public.pdv_sale_refund_items;
CREATE POLICY pdv_sale_refund_items_owner_read
  ON public.pdv_sale_refund_items
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.stores s
             WHERE s.id = pdv_sale_refund_items.store_id
               AND s.owner_id = auth.uid()));
REVOKE ALL ON public.pdv_sale_refunds FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.pdv_sale_refund_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.pdv_sale_refunds TO authenticated;
GRANT SELECT ON public.pdv_sale_refund_items TO authenticated;
GRANT ALL ON public.pdv_sale_refunds TO service_role;
GRANT ALL ON public.pdv_sale_refund_items TO service_role;

-- Auditoria: superconjunto do CHECK vivo + reembolso_itens.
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
    'reembolso_boutique', 'reembolso_cancelado', 'reembolso_itens'
  ));

-- ── Reembolsar itens (parcial ou restante) ───────────────────────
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
$function$;
REVOKE ALL ON FUNCTION public.pdv_refund_sale_items(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_refund_sale_items(jsonb)
  TO authenticated, service_role;

-- ── Cancelar integral com operador + auditoria ───────────────────
-- Mesma conta viva de pdv_cancel_sale, agora com operador da sessão
-- validado, evento de Auditoria completo e trava contra cancelar
-- depois de reembolso parcial (estoque/dinheiro não voltam 2×).
CREATE OR REPLACE FUNCTION public.pdv_cancel_sale(
  _order_id uuid, _pin text, _reason text, _operator_id uuid)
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

  _verify := public.pdv_verify_manager_pin(_order.store_id, _pin);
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
$function$;
REVOKE ALL ON FUNCTION public.pdv_cancel_sale(uuid, text, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_cancel_sale(uuid, text, text, uuid)
  TO authenticated, service_role;

-- Reposição de variante no cancelamento também desconta o que já
-- voltou por reembolso de itens (nunca repõe 2×).
CREATE OR REPLACE FUNCTION public.apparel_restore_cancelled_order(_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_item record;
  v_sold numeric;
  v_returned numeric;
  v_rest numeric;
  v_before numeric;
  v_after numeric;
  v_operator_id uuid;
  v_operator_name text;
  v_manager_id uuid;
  v_manager_name text;
BEGIN
  SELECT NULLIF(metadata->>'canceled_by_operator_id', '')::uuid,
         metadata->>'canceled_by_operator',
         NULLIF(metadata->>'canceled_authorized_by_id', '')::uuid,
         metadata->>'canceled_authorized_by'
    INTO v_operator_id, v_operator_name, v_manager_id, v_manager_name
    FROM public.orders WHERE id = _order_id;
  FOR v_item IN
    SELECT oi.id, oi.product_id,
           COALESCE(oi.variant_id,
             NULLIF(oi.metadata->>'apparel_variant_id', '')::uuid) AS variant_id,
           o.store_id
      FROM public.order_items oi
      JOIN public.orders o ON o.id = oi.order_id
     WHERE oi.order_id = _order_id
       AND COALESCE(oi.variant_id,
             NULLIF(oi.metadata->>'apparel_variant_id', '')::uuid) IS NOT NULL
  LOOP
    BEGIN
      IF EXISTS (
        SELECT 1 FROM public.stock_movements
         WHERE idempotency_key = 'cancel:' || v_item.id::text
      ) THEN
        CONTINUE;
      END IF;
      SELECT COALESCE(SUM(-delta), 0) INTO v_sold
        FROM public.stock_movements
       WHERE variant_id = v_item.variant_id
         AND ref_order_id = _order_id AND reason = 'sale' AND delta < 0;
      SELECT COALESCE(SUM(quantity), 0) INTO v_returned
        FROM public.apparel_returns
       WHERE order_item_id = v_item.id AND cancelled_at IS NULL;
      SELECT v_returned + COALESCE(SUM(ri.quantity), 0)
        INTO v_returned
        FROM public.pdv_sale_refund_items ri
        JOIN public.pdv_sale_refunds r ON r.id = ri.refund_id
       WHERE ri.order_item_id = v_item.id AND r.status = 'active';
      v_rest := GREATEST(v_sold - v_returned, 0);
      IF v_rest <= 0 THEN CONTINUE; END IF;

      SELECT stock_qty INTO v_before FROM public.product_variants
       WHERE id = v_item.variant_id FOR UPDATE;
      IF v_before IS NULL THEN CONTINUE; END IF;
      UPDATE public.product_variants
         SET stock_qty = stock_qty + v_rest, updated_at = now()
       WHERE id = v_item.variant_id
       RETURNING stock_qty INTO v_after;
      INSERT INTO public.stock_movements
        (store_id, variant_id, delta, reason, operator_id, ref_order_id,
         note, order_item_id, before_qty, after_qty, idempotency_key)
      VALUES
        (v_item.store_id, v_item.variant_id, v_rest, 'return', auth.uid(),
         _order_id, 'cancel:' || v_item.id::text, v_item.id,
         v_before, v_after, 'cancel:' || v_item.id::text);
      INSERT INTO public.pdv_audit_events (
        store_id, event_type, operator_id, operator_name,
        authorized_by_operator_id, authorized_by_name,
        amount, detail, reference_id, metadata, created_by
      ) VALUES (
        v_item.store_id, 'cancelar_venda', v_operator_id, v_operator_name,
        v_manager_id, v_manager_name, v_rest,
        format('%s: estoque %s → %s (retorno de cancelamento repôs a variante)',
          public.apparel_variant_label(v_item.variant_id), v_before, v_after),
        _order_id,
        jsonb_build_object(
          'variant_id', v_item.variant_id, 'order_item_id', v_item.id,
          'delta', v_rest, 'before_qty', v_before, 'after_qty', v_after),
        auth.uid()
      );
    EXCEPTION WHEN OTHERS THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.order_stock_alerts a
         WHERE a.order_id = _order_id
           AND a.order_item_id IS NOT DISTINCT FROM v_item.id
           AND a.kind = 'restore_error'
      ) THEN
        INSERT INTO public.order_stock_alerts
          (order_id, store_id, product_id, order_item_id,
           ingredient_product_id, kind, requested_qty, available_qty,
           shortfall_qty, unit, detail)
        VALUES
          (_order_id, v_item.store_id, v_item.product_id, v_item.id,
           NULL, 'restore_error', COALESCE(v_rest, 0), 0,
           COALESCE(v_rest, 0), 'un',
           jsonb_build_object(
             'error', SQLERRM, 'phase', 'apparel_cancel_restore',
             'apparel_variant_id', v_item.variant_id));
      END IF;
    END;
  END LOOP;
END;
$function$;
