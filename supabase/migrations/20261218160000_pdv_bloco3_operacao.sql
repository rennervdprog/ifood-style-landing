-- Bloco 3 do pacote E2E PDV (18/12/2026) — operação que quebra venda:
-- A3 comanda com item avulso nunca fechava; A4 desconto 100%/total zero/
-- parcela zero quebrava com erro cru de constraint; A5 produto por peso
-- sem peso vendia a R$ 0,01 e peso x quantidade baixava só uma pesagem;
-- A6 baixa de estoque do balcão dependia de flag do cliente; A7 variante
-- apparel no balcão não baixava nem travava e apparel sem variante
-- vendia; A8 client_uuid de outra loja retornava sucesso falso.
-- + Parte A: guard_store_protected_columns montava a lista com
-- `text[] || 'literal'` (literal vira array -> 'malformed array literal'
-- na tela do dono); o exploit já era barrado, agora com mensagem clara.
--
-- Escritores inventariados antes da migration: pdv_finalize_sale é o
-- único chamador de pdv_decrement_order_items; stock_effective_sale_qty
-- também serve create_order_with_items (delivery desligado), triggers
-- de baixa e pdv_close_tab — multiplicar pela quantidade é coerente em
-- todos (cobrança já é quantidade x preço da pesagem). pdv_validate_
-- sale_item serve finalize, pdv_add_tab_item e pdv_create_manual_order.
-- Comanda mantém a decisão L-23 (falha de baixa vira alerta, não trava
-- o fechamento); o balcão trava com insufficient_stock.

-- ─────────────────────────────────────────────────────────────────────
-- A3: item avulso (product_id NULL) não é produto de farmácia
-- (e order_items.product_id precisa aceitar NULL: a coluna era NOT NULL,
-- segunda trava do mesmo gesto — a FK continua valendo quando há produto)
ALTER TABLE public.order_items ALTER COLUMN product_id DROP NOT NULL;
-- ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.block_restricted_pharmacy_order_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_metadata jsonb;
  v_is_pharmacy boolean;
  v_sale_mode text;
  v_requires_prescription boolean;
  v_controlled boolean;
BEGIN
  -- Bloco 3 A3 (E2E 18/12): linha avulsa sem produto vinculado (comanda)
  -- não tem cadastro pra conferir — mesmo critério dos outros triggers
  -- de order_items. Sem esta guarda, comanda com item avulso NUNCA
  -- fechava ('Produto do pedido não foi encontrado').
  IF NEW.product_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT
    COALESCE(p.metadata, '{}'::jsonb),
    (
      s.category = 'farmacias'::public.store_category
      OR 'farmacias'::public.store_category = ANY(COALESCE(s.categories, '{}'::public.store_category[]))
    )
  INTO v_metadata, v_is_pharmacy
  FROM public.products AS p
  JOIN public.stores AS s ON s.id = p.store_id
  WHERE p.id = NEW.product_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Produto do pedido não foi encontrado';
  END IF;

  IF NOT v_is_pharmacy THEN
    RETURN NEW;
  END IF;

  v_sale_mode := COALESCE(NULLIF(v_metadata ->> 'sale_mode', ''), 'platform_checkout');
  v_requires_prescription := COALESCE((v_metadata ->> 'requires_prescription')::boolean, false);
  v_controlled := COALESCE((v_metadata ->> 'controlled')::boolean, false);

  IF v_requires_prescription OR v_controlled OR v_sale_mode <> 'platform_checkout' THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'Este produto de farmácia exige validação da loja e não pode ser incluído no checkout pelo app.',
      DETAIL = 'O item permanece disponível para consulta no catálogo.';
  END IF;

  RETURN NEW;
END;
$function$;

-- ─────────────────────────────────────────────────────────────────────
-- A5: peso x quantidade coerente na baixa (cobrança já multiplica)
-- ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.stock_effective_sale_qty(_product_id uuid, _quantity numeric, _weight_grams numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_unit text;
  v_has_recipe boolean;
BEGIN
  -- Sem peso (ou peso inválido): a quantidade da linha manda, como sempre.
  IF _weight_grams IS NULL OR _weight_grams <= 0 THEN RETURN _quantity; END IF;

  -- Bloco 3 A5 (E2E 18/12): a pesagem é POR UNIDADE da linha — 500 g com
  -- quantidade 2 cobra o dobro e agora baixa 1 kg (antes baixava 0,5 kg).
  -- Com ficha técnica: o multiplicador é o peso em kg. A interna multiplica
  -- recipe.quantity × _quantity e converte da unidade da ficha para a do
  -- insumo; logo a ficha de um produto vendido por peso é lida como "por kg".
  SELECT EXISTS (
    SELECT 1 FROM public.product_recipes WHERE product_id = _product_id
  ) INTO v_has_recipe;
  IF v_has_recipe THEN RETURN _weight_grams * _quantity / 1000; END IF;

  -- Sem ficha: converte gramas para a unidade do estoque (g→kg, etc.).
  -- Unidade incompatível/ausente: convert_stock_unit devolve gramas sem
  -- conversão (não quebra a venda) — e sem linha de estoque a interna
  -- retorna true sem baixar.
  SELECT unit INTO v_unit FROM public.product_stock WHERE product_id = _product_id;
  RETURN public.convert_stock_unit(_weight_grams * _quantity, 'g', v_unit);
END;
$function$;

-- ─────────────────────────────────────────────────────────────────────
-- A7: baixa de variante no balcão, com claim idempotente por linha
-- ─────────────────────────────────────────────────────────────────────
-- Interna (sem assert de dono: quem chama — finalize/close_tab — já
-- verificou; apparel_adjust_stock continua sendo a via pública com
-- assert). Claim: stock_movements (variant_id, ref_order_id, reason
-- 'sale', note 'pdv_sale:<order_item_id>') — replay não baixa 2x e duas
-- linhas da mesma variante baixam as duas. Sem saldo: alerta + false
-- (o finalize transforma em insufficient_stock e aborta a venda).
CREATE OR REPLACE FUNCTION public.apparel_decrement_sale_internal(
  _variant_id uuid, _product_id uuid, _quantity numeric,
  _order_id uuid, _order_item_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_variant record;
  v_store uuid;
  v_new_qty numeric;
BEGIN
  IF _quantity IS NULL OR _quantity <= 0 THEN RETURN false; END IF;

  SELECT v.id, v.stock_qty, v.active, p.store_id
    INTO v_variant
    FROM public.product_variants v
    JOIN public.products p ON p.id = v.product_id
   WHERE v.id = _variant_id AND v.product_id = _product_id
   FOR UPDATE OF v;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_variant: variante não pertence ao produto %', _product_id;
  END IF;
  v_store := v_variant.store_id;

  IF EXISTS (
    SELECT 1 FROM public.stock_movements m
     WHERE m.variant_id = _variant_id
       AND m.ref_order_id = _order_id
       AND m.reason = 'sale'
       AND m.note LIKE '%pdv_sale:' || _order_item_id::text || '%'
  ) THEN
    RETURN true;
  END IF;

  IF COALESCE(v_variant.stock_qty, 0) < _quantity THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.order_stock_alerts a
       WHERE a.order_id = _order_id
         AND a.order_item_id IS NOT DISTINCT FROM _order_item_id
         AND a.product_id = _product_id
         AND a.ingredient_product_id IS NULL
         AND a.kind = 'insufficient_stock'
    ) THEN
      INSERT INTO public.order_stock_alerts
        (order_id, store_id, product_id, order_item_id, ingredient_product_id,
         kind, requested_qty, available_qty, shortfall_qty, unit, detail)
      VALUES
        (_order_id, v_store, _product_id, _order_item_id, NULL,
         'insufficient_stock', _quantity, COALESCE(v_variant.stock_qty, 0),
         _quantity - COALESCE(v_variant.stock_qty, 0), 'un',
         jsonb_build_object('apparel_variant_id', _variant_id));
    END IF;
    RETURN false;
  END IF;

  UPDATE public.product_variants
     SET stock_qty = stock_qty - _quantity, updated_at = now()
   WHERE id = _variant_id
   RETURNING stock_qty INTO v_new_qty;

  INSERT INTO public.stock_movements
    (store_id, variant_id, delta, reason, operator_id, ref_order_id, note)
  VALUES
    (v_store, _variant_id, -_quantity, 'sale', auth.uid(), _order_id,
     'pdv_sale:' || _order_item_id::text);
  RETURN true;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.apparel_decrement_sale_internal(uuid, uuid, numeric, uuid, uuid)
  FROM PUBLIC, anon, authenticated;

-- A6/A7: a baixa do pedido cobre variante apparel (antes: CONTINUE —
-- retornava stock_decremented=true sem baixar nem travar).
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
BEGIN
  FOR item IN
    SELECT id, product_id, quantity, metadata
      FROM public.order_items
     WHERE order_id = _order_id AND product_id IS NOT NULL
  LOOP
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

-- ─────────────────────────────────────────────────────────────────────
-- A5/A7: validação do item (peso obrigatório, variante obrigatória)
-- ─────────────────────────────────────────────────────────────────────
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

  -- Bloco 3 A5 (E2E 18/12): produto por peso SEM peso (ou peso 0/negativo)
  -- caía no piso products.price (=0) e vendia a R$ 0,01. Peso inválido
  -- nunca é legítimo; produto por peso exige weight_grams > 0.
  v_grams := CASE WHEN _metadata->>'weight_grams' ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (_metadata->>'weight_grams')::numeric END;
  IF v_grams IS NOT NULL AND v_grams <= 0 THEN
    RAISE EXCEPTION 'invalid_weight: o peso precisa ser maior que zero';
  END IF;
  IF (COALESCE(v_product.sold_by_weight, false)
      OR COALESCE(v_product.metadata->>'sold_by_weight', '') = 'true')
     AND v_grams IS NULL THEN
    RAISE EXCEPTION 'invalid_weight: produto vendido por peso exige informar o peso';
  END IF;

  -- Bloco 3 A7 (E2E 18/12): produto com variantes ativas (apparel) sem
  -- variante escolhida vendia sem baixar estoque de variante nenhuma.
  IF NULLIF(_metadata->>'apparel_variant_id', '') IS NULL
     AND EXISTS (SELECT 1 FROM public.product_variants
                  WHERE product_id = _product_id AND active) THEN
    RAISE EXCEPTION 'missing_variant: escolha o tamanho/cor do produto antes de vender';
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

  -- Base do piso (v_grams calculado no início — Bloco 3 A5).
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

-- ─────────────────────────────────────────────────────────────────────
-- A4/A6/A8: venda do balcão (cortesia, baixa sempre, uuid por loja)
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
  -- Cortesia (total zero) sem método grava 'cortesia'.
  IF NULLIF(v_primary_method,'') IS NULL THEN
    IF v_expected_total = 0 THEN
      v_primary_method := 'cortesia';
    ELSE
      RAISE EXCEPTION 'invalid_payment_method: payment_method obrigatório';
    END IF;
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
      NULLIF(v_item->>'observations',''),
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

  FOR v_payment IN SELECT * FROM jsonb_array_elements(v_payments) LOOP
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

  RETURN jsonb_build_object('order_id', v_order_id, 'idempotent', false, 'stock_decremented', true);
END;
$function$;

-- ─────────────────────────────────────────────────────────────────────
-- A3/A4: fechamento de comanda (avulso, cortesia, parcela zero)
-- ─────────────────────────────────────────────────────────────────────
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

  -- Bloco 3 A4: cortesia (desconto 100%, PIN de gerente já exigido acima)
  -- fecha sem pagamentos; parcela negativa/sem método é recusada (antes
  -- só a soma era conferida e o movimento zero quebrava na constraint).
  IF (_payments IS NULL OR jsonb_array_length(_payments) = 0) AND _total > 0 THEN
    RAISE EXCEPTION 'no_payments';
  END IF;

  FOR _payment IN SELECT * FROM jsonb_array_elements(COALESCE(_payments, '[]'::jsonb)) LOOP
    IF (_payment->>'amount')::numeric IS NULL
       OR (_payment->>'amount')::numeric < 0
       OR NULLIF(_payment->>'method','') IS NULL THEN
      RAISE EXCEPTION 'invalid_payment: pagamento sem valor ou método';
    END IF;
    _payments_sum := _payments_sum + (_payment->>'amount')::numeric;
  END LOOP;
  IF ABS(_payments_sum - _total) > 0.01 THEN
    RAISE EXCEPTION 'payments_mismatch: soma dos pagamentos (%) difere do total da comanda (%)', _payments_sum, _total;
  END IF;

  SELECT COALESCE(NULLIF(_payments->0->>'method',''), 'cortesia') INTO _primary_method;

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

  FOR _payment IN SELECT * FROM jsonb_array_elements(COALESCE(_payments, '[]'::jsonb)) LOOP
    -- Bloco 3 A4: parcela zero/cortesia não gera movimento no caixa.
    IF (_payment->>'amount')::numeric = 0 THEN CONTINUE; END IF;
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

-- ─────────────────────────────────────────────────────────────────────
-- Parte A: mensagem clara na trava de colunas de stores
-- ─────────────────────────────────────────────────────────────────────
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

  -- Chaves sensíveis de settings: limite de PIN da sangria (muda só pela
  -- RPC pdv_set_sangria_limit, com PIN de gerente) e versão do token do
  -- KDS. Comparação por chave: salvar o painel com spread das settings
  -- atuais (valor inalterado) continua passando.
  FOREACH v_key IN ARRAY ARRAY['pdv_sangria_manager_limit', 'kds_token_version'] LOOP
    IF (NEW.settings -> v_key) IS DISTINCT FROM (OLD.settings -> v_key) THEN
      v_changed := array_append(v_changed, 'settings.' || v_key);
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
