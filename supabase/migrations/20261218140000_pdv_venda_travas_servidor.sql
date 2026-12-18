-- Travas de servidor da venda do PDV — falhas F2, F3 e F4 do E2E de
-- 18/12/2026 (pacote de pendências da volta do banco, item 13):
--   F2 trial expirado bloqueava só na tela; a RPC vendia mesmo assim.
--   F3 unit_price adulterado era aceito pela RPC.
--   F4 produto indisponível vendia pela RPC.
--
-- As três RPCs de venda (pdv_finalize_sale, pdv_add_tab_item,
-- pdv_close_tab) são recriadas a partir da definição viva no banco em
-- 18/12/2026, com inserções pontuais marcadas "F2/F3/F4 (E2E 18/12)".
-- pdv_close_tab recebe só a trava de trial: preço/disponibilidade são
-- validados quando o item entra na comanda (pdv_add_tab_item) e travar
-- o fechamento por mudança posterior de cadastro prenderia comanda já
-- consumida. Delivery não é tocado (segue desligado).

-- ─────────────────────────────────────────────────────────────────────────
-- F2: loja com trial expirado e sem plano pago não registra venda no PDV.
--
-- Espelha a regra da tela (TrialExpiredGuard): bloqueia só quando há
-- trial_ends_at vencido, monthly_fee > 0 e last_billed_at nulo (nunca
-- pagou). Nunca bloqueia:
--   - loja demo/teste (stores.is_test);
--   - legacy_pdv (R$ 1/venda, sem mensalidade);
--   - VIP do add-on PDV (store_addons pdv enabled, price_override = 0);
--   - mensalidade zero (monthly_fee = 0/null) e quem já foi faturado
--     (last_billed_at preenchido — pagante, incl. pdv_only que já pagou);
--   - quem está em trial vigente ou sem trial.
-- Vale para qualquer chamador (authenticated ou service_role): é estado
-- da loja, não do chamador. A demo (is_test) segue vendendo nos testes.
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

  IF COALESCE(v_is_test, false) OR COALESCE(v_legacy, false) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.store_addons
    WHERE store_id = _store_id AND addon_code = 'pdv'
      AND enabled AND price_override = 0
  ) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.store_plans
    WHERE store_id = _store_id
      AND trial_ends_at IS NOT NULL
      AND trial_ends_at < now()
      AND COALESCE(monthly_fee, 0) > 0
      AND last_billed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'trial_expired: período de teste encerrado; assine um plano para continuar vendendo no PDV';
  END IF;
END;
$function$;

-- ─────────────────────────────────────────────────────────────────────────
-- F3 + F4: item de venda do PDV validado contra o cadastro.
--
-- F4 (disponibilidade, mesma regra da tela): recusa produto com
-- is_available = false ou metadata.out_of_stock = true (catálogo do PDV
-- filtra is_available; o modal bloqueia os dois) e variante boutique
-- inativa.
--
-- F3 (preço): o servidor calcula o PISO legítimo do preço unitário a
-- partir do cadastro e RECUSA unit_price abaixo do piso (tolerância de
-- R$ 0,01; por peso, 1 g). Acima do piso passa: desconto legítimo é o
-- campo próprio pdv_discount (já validado entre 0 e o subtotal), preço
-- acima do cadastro não lesa a loja, e "corrigir" o preço no servidor
-- quebraria subtotal/pagamentos já recebidos no balcão. Composição do
-- piso, espelhando o front (ProductDetailModal/PdvWeightDialog):
--   - por peso: price_per_kg do cadastro × weight_grams/1000 (o
--     price_per_kg do metadata do item é ignorado);
--   - variante boutique: coalesce(price_override, products.price),
--     variante precisa ser do produto;
--   - grupo price_replaces_base (sabor): a base é o sabor escolhido —
--     piso é o menor preço legítimo entre os sabores escolhidos e os
--     preços de tamanho cadastrados (overrides/matriz/legado), porque
--     soma/média/maior e tamanho menor são composições legítimas acima
--     desse piso; grupo substituidor obrigatório (min_select > 0) sem
--     sabor escolhido é recusado;
--   - demais produtos: menor entre products.price, promo_price vigente
--     e preços de tamanho cadastrados;
--   - adicionais comuns: preço do cadastro (addon_items) casado por
--     (grupo, nome) dentro dos grupos do produto — o jsonb do carrinho
--     não carrega id. Adicional não encontrado no cadastro (renomeado/
--     removido com o carrinho aberto) entra pelo preço declarado, para
--     não travar venda legítima; ele nunca reduz a base.
CREATE OR REPLACE FUNCTION public.pdv_validate_sale_item(
  _store_id uuid,
  _product_id uuid,
  _unit_price numeric,
  _addons jsonb,
  _metadata jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_product       RECORD;
  v_addons        jsonb := '[]'::jsonb;
  v_addon         jsonb;
  v_matched_price numeric;
  v_replaces      boolean;
  v_flavor_min    numeric;
  v_addons_floor  numeric := 0;
  v_base_floor    numeric;
  v_size_min      numeric;
  v_variant       RECORD;
  v_grams         numeric;
  v_price_per_kg  numeric;
  v_tolerance     numeric := 0.01;
  v_group         RECORD;
  v_selected      integer;
BEGIN
  SELECT * INTO v_product
  FROM public.products
  WHERE id = _product_id AND store_id = _store_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product_not_found_or_other_store: produto % não é desta loja', _product_id;
  END IF;

  -- F4: indisponível/esgotado não vende (mesma regra da tela).
  IF v_product.is_available IS FALSE
     OR COALESCE(v_product.metadata->>'out_of_stock', '') = 'true' THEN
    RAISE EXCEPTION 'product_unavailable: produto % está indisponível', _product_id;
  END IF;

  -- Adicionais: array jsonb; string JSON legada é aceita e convertida.
  IF _addons IS NOT NULL AND _addons <> 'null'::jsonb THEN
    IF jsonb_typeof(_addons) = 'array' THEN
      v_addons := _addons;
    ELSIF jsonb_typeof(_addons) = 'string' THEN
      BEGIN
        v_addons := (_addons->>0)::jsonb;
        IF jsonb_typeof(v_addons) <> 'array' THEN
          v_addons := '[]'::jsonb;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_addons := '[]'::jsonb;
      END;
    END IF;
  END IF;

  -- Preços de tamanho cadastrados (pizza): menor valor positivo entre
  -- overrides do produto, tamanhos legados e matriz da loja.
  SELECT MIN(x) INTO v_size_min FROM (
    SELECT (value)::numeric AS x
    FROM jsonb_each_text(CASE WHEN jsonb_typeof(v_product.metadata->'pizza_size_overrides') = 'object'
                              THEN v_product.metadata->'pizza_size_overrides' ELSE '{}'::jsonb END)
    WHERE value ~ '^-?[0-9]+(\.[0-9]+)?$'
    UNION ALL
    SELECT (e->>'price')::numeric
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(v_product.metadata->'sizes') = 'array'
           THEN v_product.metadata->'sizes' ELSE '[]'::jsonb END) e
    WHERE e->>'price' ~ '^-?[0-9]+(\.[0-9]+)?$'
    UNION ALL
    SELECT (sz.value)::numeric
    FROM public.stores s,
         jsonb_each(CASE WHEN jsonb_typeof(s.settings->'pizza_price_matrix') = 'object'
                         THEN s.settings->'pizza_price_matrix' ELSE '{}'::jsonb END) cat,
         jsonb_each_text(CASE WHEN jsonb_typeof(cat.value) = 'object'
                              THEN cat.value ELSE '{}'::jsonb END) sz
    WHERE s.id = _store_id AND sz.value ~ '^-?[0-9]+(\.[0-9]+)?$'
  ) cand WHERE x > 0;

  -- Adicionais: casa (grupo, nome) no cadastro do produto.
  FOR v_addon IN SELECT * FROM jsonb_array_elements(v_addons) LOOP
    SELECT MIN(ai.price), BOOL_OR(COALESCE(g.price_replaces_base, false))
      INTO v_matched_price, v_replaces
    FROM (
      SELECT id, name, price_replaces_base FROM public.addon_groups
      WHERE product_id = _product_id
      UNION
      SELECT g.id, g.name, g.price_replaces_base
      FROM public.product_addon_groups pag
      JOIN public.addon_groups g ON g.id = pag.addon_group_id
      WHERE pag.product_id = _product_id
    ) g
    JOIN public.addon_items ai ON ai.group_id = g.id
    WHERE g.name = v_addon->>'groupName'
      AND ai.name = v_addon->>'name';

    IF v_matched_price IS NULL THEN
      -- Não está (mais) no cadastro: entra pelo declarado, sem reduzir base.
      v_addons_floor := v_addons_floor + GREATEST(
        CASE WHEN v_addon->>'price' ~ '^-?[0-9]+(\.[0-9]+)?$'
             THEN (v_addon->>'price')::numeric ELSE 0 END, 0);
    ELSIF v_replaces THEN
      v_flavor_min := LEAST(COALESCE(v_flavor_min, v_matched_price), v_matched_price);
    ELSE
      v_addons_floor := v_addons_floor + v_matched_price;
    END IF;
  END LOOP;

  -- Grupo substituidor obrigatório sem sabor escolhido: o front exige
  -- min_select; sem isso a base cairia a zero por omissão.
  FOR v_group IN
    SELECT g.name, g.min_select FROM (
      SELECT id, name, min_select, price_replaces_base FROM public.addon_groups
      WHERE product_id = _product_id
      UNION
      SELECT g2.id, g2.name, g2.min_select, g2.price_replaces_base
      FROM public.product_addon_groups pag
      JOIN public.addon_groups g2 ON g2.id = pag.addon_group_id
      WHERE pag.product_id = _product_id
    ) g
    WHERE COALESCE(g.price_replaces_base, false) AND COALESCE(g.min_select, 0) > 0
  LOOP
    SELECT COUNT(*) INTO v_selected
    FROM jsonb_array_elements(v_addons) e
    WHERE e->>'groupName' = v_group.name;
    IF v_selected < v_group.min_select THEN
      RAISE EXCEPTION 'missing_required_addon: grupo % exige ao menos % escolha(s)',
        v_group.name, v_group.min_select;
    END IF;
  END LOOP;

  -- Base do piso.
  v_grams := CASE WHEN _metadata->>'weight_grams' ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (_metadata->>'weight_grams')::numeric END;
  IF v_grams IS NOT NULL AND v_grams > 0
     AND (COALESCE(v_product.sold_by_weight, false)
          OR v_product.price_per_kg IS NOT NULL
          OR v_product.metadata ? 'price_per_kg') THEN
    v_price_per_kg := COALESCE(
      v_product.price_per_kg,
      CASE WHEN v_product.metadata->>'price_per_kg' ~ '^-?[0-9]+(\.[0-9]+)?$'
           THEN (v_product.metadata->>'price_per_kg')::numeric END,
      v_product.price);
    v_base_floor := ROUND(v_price_per_kg * v_grams / 1000, 2);
    -- Modo "por valor" deriva gramas arredondadas: tolera 1 g.
    v_tolerance := GREATEST(0.01, v_price_per_kg / 1000);
  ELSIF NULLIF(_metadata->>'apparel_variant_id', '') IS NOT NULL THEN
    IF _metadata->>'apparel_variant_id' !~
       '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
      RAISE EXCEPTION 'invalid_variant: variante não pertence ao produto %', _product_id;
    END IF;
    SELECT * INTO v_variant
    FROM public.product_variants
    WHERE id = (_metadata->>'apparel_variant_id')::uuid
      AND product_id = _product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invalid_variant: variante não pertence ao produto %', _product_id;
    END IF;
    IF v_variant.active IS FALSE THEN
      RAISE EXCEPTION 'product_unavailable: variante do produto % está inativa', _product_id;
    END IF;
    v_base_floor := COALESCE(v_variant.price_override, v_product.price);
  ELSIF v_flavor_min IS NOT NULL THEN
    v_base_floor := LEAST(v_flavor_min, COALESCE(v_size_min, v_flavor_min));
  ELSE
    v_base_floor := v_product.price;
    IF COALESCE(v_product.promo_active, false)
       AND v_product.promo_price IS NOT NULL AND v_product.promo_price > 0
       AND (v_product.promo_starts_at IS NULL OR v_product.promo_starts_at <= now())
       AND (v_product.promo_ends_at IS NULL OR v_product.promo_ends_at >= now()) THEN
      v_base_floor := LEAST(v_base_floor, v_product.promo_price);
    END IF;
    v_base_floor := LEAST(v_base_floor, COALESCE(v_size_min, v_base_floor));
  END IF;

  IF _unit_price IS NULL
     OR _unit_price < COALESCE(v_base_floor, 0) + v_addons_floor - v_tolerance THEN
    RAISE EXCEPTION 'price_mismatch: preço unitário (%) abaixo do piso do cadastro (%) para o produto %',
      _unit_price, COALESCE(v_base_floor, 0) + v_addons_floor, _product_id;
  END IF;
END;
$function$;

-- Objeto novo nasce fechado (F8): helpers são internos das RPCs de venda
-- (SECURITY DEFINER roda como dono); nenhum papel de API executa direto.
REVOKE EXECUTE ON FUNCTION public.pdv_assert_store_can_sell(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_assert_store_can_sell(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.pdv_assert_store_can_sell(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.pdv_validate_sale_item(uuid, uuid, numeric, jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_validate_sale_item(uuid, uuid, numeric, jsonb, jsonb) FROM anon;
REVOKE EXECUTE ON FUNCTION public.pdv_validate_sale_item(uuid, uuid, numeric, jsonb, jsonb) FROM authenticated;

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

CREATE OR REPLACE FUNCTION public.pdv_add_tab_item(_tab_id uuid, _product_id uuid, _name text, _quantity numeric, _unit_price numeric, _addons jsonb DEFAULT NULL::jsonb, _observations text DEFAULT NULL::text, _metadata jsonb DEFAULT NULL::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _store uuid; _item_id uuid; _st text;
BEGIN
  SELECT store_id, status INTO _store, _st FROM public.pdv_tabs WHERE id=_tab_id;
  IF _store IS NULL THEN RAISE EXCEPTION 'tab_not_found'; END IF;
  IF _st <> 'open' THEN RAISE EXCEPTION 'tab_not_open'; END IF;
  PERFORM public.pdv_assert_store_owner(_store);
  -- F2/F3/F4 (E2E 18/12): comanda não nasce de loja com trial expirado,
  -- nem com item indisponível ou abaixo do piso do cadastro. Item sem
  -- produto (avulso/manual) segue livre de preço/disponibilidade.
  PERFORM public.pdv_assert_store_can_sell(_store);
  IF _product_id IS NOT NULL THEN
    PERFORM public.pdv_validate_sale_item(_store, _product_id, _unit_price, _addons, _metadata);
  END IF;
  INSERT INTO public.pdv_tab_items(tab_id, product_id, name, quantity, unit_price, addons, observations, metadata, created_by)
    VALUES (_tab_id, _product_id, _name, COALESCE(_quantity,1), _unit_price, _addons, NULLIF(_observations,''), _metadata, auth.uid())
    RETURNING id INTO _item_id;
  UPDATE public.pdv_tabs SET updated_at=now() WHERE id=_tab_id;
  RETURN _item_id;
END $function$;

CREATE OR REPLACE FUNCTION public.pdv_close_tab(_tab_id uuid, _session_id uuid, _payments jsonb, _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0)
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

-- Recriar função não altera ACL existente; reafirma o fechamento F8
-- (anon/PUBLIC sem EXECUTE) nas três RPCs alteradas.
REVOKE EXECUTE ON FUNCTION public.pdv_finalize_sale(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_finalize_sale(jsonb) FROM anon;
REVOKE EXECUTE ON FUNCTION public.pdv_add_tab_item(uuid, uuid, text, numeric, numeric, jsonb, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_add_tab_item(uuid, uuid, text, numeric, numeric, jsonb, text, jsonb) FROM anon;
REVOKE EXECUTE ON FUNCTION public.pdv_close_tab(uuid, uuid, jsonb, numeric, numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_close_tab(uuid, uuid, jsonb, numeric, numeric) FROM anon;
