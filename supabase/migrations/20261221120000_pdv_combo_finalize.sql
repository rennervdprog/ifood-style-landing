-- Ajuste segmentos Lanches/Pizzaria/Varejo (21/12/2026) — combo no PDV.
--
-- SOMENTE PDV: pdv_finalize_sale_core_boutique e
-- pdv_decrement_order_items são exclusivas do caixa; delivery
-- (createOrder/RPCs de pedido, taxa, repasse, vitrine) não é
-- tocado. Banco só somando: função nova de validação + ramo combo
-- nas duas funções do PDV (cópia verbatim da definição viva em
-- 21/12/2026 com o ramo inserido; nenhum outro comportamento muda).
--
-- Combo: front manda product_id NULL (order_items.product_id já é
-- nullable) + metadata {combo_id, combo_name, combo_choices[]}.
-- Servidor valida combo ativo da loja, preço fechado >= preço do
-- combo (adicional pode somar acima; abaixo é adulteração) e cada
-- escolha como produto da loja dentro das etapas do combo. A baixa
-- dos componentes acontece em pdv_decrement_order_items, agregada
-- por produto e idempotente por order_item+produto (replay do
-- client_uuid não baixa de novo). Combo sem etapas/escolhas vende
-- pelo preço fechado sem baixar componente (nada definido).
--
-- NÃO APLICADA por esta entrega: arquivo + ensaio em transação com
-- rollback. Aplicar só com palavra do Renner, antes de vender combo
-- em loja Somente PDV (sem ela, combo é recusado pelo servidor).

CREATE OR REPLACE FUNCTION public.pdv_assert_combo_item(
  _store_id uuid, _item jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_combo record;
  v_choice jsonb;
  v_pid uuid;
  v_price numeric := (_item->>'unit_price')::numeric;
BEGIN
  SELECT * INTO v_combo FROM public.combo_definitions
   WHERE id = NULLIF(_item->'metadata'->>'combo_id','')::uuid
     AND store_id = _store_id AND active IS TRUE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'combo_not_found_or_other_store: combo não é desta loja ou está inativo';
  END IF;
  IF v_price IS NULL OR v_price < v_combo.price - 0.01 THEN
    RAISE EXCEPTION 'combo_price_mismatch: preço do combo abaixo do cadastrado';
  END IF;
  FOR v_choice IN
    SELECT * FROM jsonb_array_elements(
      COALESCE(_item->'metadata'->'combo_choices', '[]'::jsonb))
  LOOP
    v_pid := NULLIF(v_choice->>'product_id','')::uuid;
    IF v_pid IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.products
       WHERE id = v_pid AND store_id = _store_id
    ) THEN
      RAISE EXCEPTION 'combo_choice_invalid: item do combo não é desta loja';
    END IF;
    IF jsonb_typeof(v_combo.slots) = 'array'
       AND jsonb_array_length(v_combo.slots) > 0
       AND NOT EXISTS (
         SELECT 1
           FROM jsonb_array_elements(v_combo.slots) slot,
                jsonb_array_elements_text(
                  COALESCE(slot->'product_ids', '[]'::jsonb)) pid
          WHERE pid = v_pid::text
       ) THEN
      RAISE EXCEPTION 'combo_choice_invalid: item fora das etapas do combo';
    END IF;
  END LOOP;
END;
$fn$;

REVOKE ALL ON FUNCTION public.pdv_assert_combo_item(uuid, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.pdv_finalize_sale_core_boutique(_payload jsonb)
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
    -- Combo Lanches (21/12/2026): product_id NULL + metadata.combo_id.
    -- Preço fechado validado contra combo_definitions da loja;
    -- escolhas precisam ser produtos da loja dentro das etapas.
    IF v_item_product IS NULL
       AND NULLIF(v_item->'metadata'->>'combo_id','') IS NOT NULL THEN
      IF v_item_qty <= 0 OR v_item_qty > 10000
         OR v_item_qty <> trunc(v_item_qty)
         OR v_item_price IS NULL OR v_item_price < 0 OR v_item_price > 1000000 THEN
        RAISE EXCEPTION 'invalid_item: combo sem quantidade ou preço válido';
      END IF;
      PERFORM public.pdv_assert_combo_item(v_store_id, v_item);
      v_expected_subtotal := v_expected_subtotal + ROUND(v_item_qty * v_item_price, 2);
      CONTINUE;
    END IF;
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
    v_store_id, v_total - public.pdv_voucher_amount_in_payments(v_payments), v_cash_received, v_cash_manager_pin);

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
      NULLIF(v_item->>'product_id','')::uuid,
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
        replace(to_char(v_cash_received - (v_total - public.pdv_voucher_amount_in_payments(v_payments)), 'FM999999990.00'), '.', ','),
        replace(to_char((v_cash_assert->>'limit')::numeric, 'FM999999990.00'), '.', ',')),
      v_order_id, v_session_id,
      jsonb_build_object(
        'unit', 'brl',
        'total', v_total,
        'cash_received', v_cash_received,
        'troco', v_cash_received - (v_total - public.pdv_voucher_amount_in_payments(v_payments)),
        'limit', (v_cash_assert->>'limit')::numeric),
      auth.uid()
    );
  END IF;

  RETURN jsonb_build_object('order_id', v_order_id, 'idempotent', false, 'stock_decremented', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_decrement_order_items(_order_id uuid, _raise_on_insufficient boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  item record;
  v_qty numeric;
  v_ok boolean;
  v_any_failed boolean := false;
  v_choice record;
BEGIN
  FOR item IN
    SELECT id, product_id, quantity, metadata
      FROM public.order_items
     WHERE order_id = _order_id
       AND (product_id IS NOT NULL
            OR NULLIF(metadata->>'combo_id','') IS NOT NULL)
  LOOP
    -- Combo: baixa cada componente escolhido UMA vez (agregado por
    -- produto; a idempotência de stock_decrement_sale_internal é
    -- por order_item+produto, replay não baixa de novo).
    IF item.product_id IS NULL THEN
      FOR v_choice IN
        SELECT (c->>'product_id')::uuid AS pid,
               SUM(COALESCE(NULLIF(c->>'quantity','')::numeric, 1)) AS qtd
          FROM jsonb_array_elements(
                 COALESCE(item.metadata->'combo_choices', '[]'::jsonb)) c
         WHERE NULLIF(c->>'product_id','') IS NOT NULL
         GROUP BY 1
      LOOP
        SELECT public.stock_decrement_sale_internal(
          v_choice.pid, v_choice.qtd * item.quantity, _order_id, item.id)
          INTO v_ok;
        IF v_ok IS NOT TRUE THEN
          v_any_failed := true;
          IF _raise_on_insufficient THEN
            RAISE EXCEPTION 'insufficient_stock: product_id=% requested=%',
              v_choice.pid, v_choice.qtd * item.quantity;
          END IF;
        END IF;
      END LOOP;
      CONTINUE;
    END IF;
    -- Bloco 3 A7: linha boutique baixa em product_variants (nunca em
    -- product_stock), com trava de saldo da variante.
    IF NULLIF(item.metadata->>'apparel_variant_id', '') IS NOT NULL THEN
      SELECT public.apparel_decrement_sale_internal(
        (item.metadata->>'apparel_variant_id')::uuid,
        item.product_id, item.quantity, _order_id, item.id) INTO v_ok;
      IF v_ok IS NOT TRUE THEN
        v_any_failed := true;
        IF _raise_on_insufficient THEN
          RAISE EXCEPTION 'insufficient_stock: variant_id=% requested=%',
            item.metadata->>'apparel_variant_id', item.quantity;
        END IF;
      END IF;
      CONTINUE;
    END IF;

    v_qty := public.stock_effective_sale_qty(
      item.product_id, item.quantity, (item.metadata->>'weight_grams')::numeric);

    SELECT public.stock_decrement_sale_internal(item.product_id, v_qty, _order_id, item.id) INTO v_ok;
    IF v_ok IS NOT TRUE THEN
      v_any_failed := true;
      IF _raise_on_insufficient THEN
        RAISE EXCEPTION 'insufficient_stock: product_id=% requested=%', item.product_id, v_qty;
      END IF;
    END IF;
  END LOOP;
  RETURN NOT v_any_failed;
END;
$function$;
