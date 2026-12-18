-- Bloco 4 (caixa integro) do pacote E2E PDV (18/12/2026) — M2, M3, M4, M5
-- + pin_hash (reafirmado) e PIN de desconto (ja do bloco 2, provado).
--
-- M2: pdv_close_session aceitava o expected_amount declarado sem
-- recalcular (esperado 0/NULL gravava a diferenca forjada). Agora o
-- esperado e recalculado no servidor com a formula da tela de
-- fechamento; o parametro segue na assinatura (clientes antigos) mas e
-- ignorado, e ganha DEFAULT NULL para o front parar de enviar.
-- M3: pdv_close_tab so conferia a sessao aberta; comanda fechava com a
-- sessao de outra loja do mesmo dono. Agora exige sessao da loja.
-- M4: pdv_add_tab_item aceitava quantidade zero/negativa e avulso
-- negativo; pdv_close_tab ganha defesa contra linha invalida ja
-- gravada. Desconto negativo/acima do subtotal ja era recusado.
-- M5: pdv_validate_sale_item (balcao, comanda e pedido manual) nao
-- exigia adicional obrigatorio nao-substituidor, aceitava adicional
-- inventado e preco declarado negativo. Agora: todo grupo com
-- min_select > 0 e exigido, adicional fora do cadastro e recusado e
-- preco declarado negativo e recusado (o piso do cadastrado ja existia).
-- PIN de gerente p/ desconto > 10%: ja aplicado no bloco 2 nas tres
-- RPCs de venda e provado neste bloco (inclusive desconto por item via
-- piso de preco); as brechas eram o adicional negativo (M5) e a linha
-- negativa da comanda (M4), fechadas acima.
-- pin_hash: grant por coluna do bloco 2 reafirmado (dono nao le
-- pin_hash nem select *; tela de operadores usa pdv_list_operators e
-- a verificacao de PIN segue nas RPCs security definer).

CREATE OR REPLACE FUNCTION public.pdv_close_session(_session_id uuid, _store_id uuid, _pin text, _counted_amount numeric, _expected_amount numeric DEFAULT NULL, _closing_method text DEFAULT 'open'::text, _denomination_count jsonb DEFAULT NULL::jsonb)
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

  -- Bloco 4 M2 (E2E 18/12): o esperado é RECALCULADO no servidor; o
  -- _expected_amount declarado pelo cliente é ignorado (esperado 0 ou
  -- NULL com contado 100 gravava diferenca +100). Mesma fórmula da tela
  -- de fechamento (saldoEsperado) e de get_pdv_session_summary:
  -- abertura + vendas em dinheiro (sem as canceladas) + suprimentos
  -- - sangrias. Venda cancelada sai pelas duas fontes: status do
  -- pedido e movimento 'cancellation'.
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
    INTO v_expected_amount
    FROM public.pdv_movements m
    WHERE m.session_id = _session_id AND m.store_id = _store_id;

  UPDATE public.pdv_sessions SET
    status = 'closed',
    closed_at = now(),
    closing_amount = _counted_amount,
    closing_difference = _counted_amount - v_expected_amount,
    closing_method = _closing_method,
    denomination_count = _denomination_count,
    closed_by_operator_id = v_operator_id
  WHERE id = _session_id AND store_id = _store_id AND status = 'open'
  RETURNING closing_amount, closing_difference
    INTO v_closing_amount, v_closing_difference;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_closed');
  END IF;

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
  -- Bloco 4 M4 (E2E 18/12): comanda aceitava quantidade zero/negativa e
  -- item avulso com preco negativo (linha -1 = estorno disfarcado, o
  -- subtotal chegou a -78,50). No balcao ja era recusado.
  IF COALESCE(_quantity, 1) <= 0 THEN
    RAISE EXCEPTION 'invalid_quantity: a quantidade precisa ser maior que zero';
  END IF;
  -- Preço zero também não fecha: o trigger de order_items exige
  -- unit_price > 0 (cortesia é desconto de 100%, não item a zero).
  IF _unit_price IS NULL OR _unit_price <= 0 THEN
    RAISE EXCEPTION 'invalid_price: o preço do item precisa ser maior que zero';
  END IF;
  IF _product_id IS NOT NULL THEN
    PERFORM public.pdv_validate_sale_item(_store, _product_id, _unit_price, _addons, _metadata);
  END IF;
  INSERT INTO public.pdv_tab_items(tab_id, product_id, name, quantity, unit_price, addons, observations, metadata, created_by)
    VALUES (_tab_id, _product_id, _name, COALESCE(_quantity,1), _unit_price, _addons, NULLIF(_observations,''), _metadata, auth.uid())
    RETURNING id INTO _item_id;
  UPDATE public.pdv_tabs SET updated_at=now() WHERE id=_tab_id;
  RETURN _item_id;
END $function$;

CREATE OR REPLACE FUNCTION public.pdv_close_tab(_tab_id uuid, _session_id uuid, _payments jsonb, _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL::text)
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

CREATE OR REPLACE FUNCTION public.pdv_validate_sale_item(_store_id uuid, _product_id uuid, _unit_price numeric, _addons jsonb, _metadata jsonb)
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
    -- Bloco 4 M5 (E2E 18/12): preço declarado negativo entrava no
    -- pedido/comanda (inventado a -100; cadastrado a -5 gravado no
    -- jsonb mesmo com o piso cobrando o cadastro). Desconto disfarçado
    -- de adicional nao existe: preço declarado, se vier, é >= 0.
    IF v_addon ? 'price' AND v_addon->'price' <> 'null'::jsonb
       AND (v_addon->>'price' !~ '^-?[0-9]+(\.[0-9]+)?$'
            OR (v_addon->>'price')::numeric < 0) THEN
      RAISE EXCEPTION 'invalid_addon_price: adicional % com preço inválido',
        COALESCE(v_addon->>'name', '(sem nome)');
    END IF;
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
      -- Bloco 4 M5: adicional que não casa (grupo, nome) no cadastro do
      -- produto é recusado. Antes entrava pelo declarado (inventado a
      -- preço 0 ou negativo passava; a tela só oferece o cadastrado).
      RAISE EXCEPTION 'unknown_addon: adicional % (%) não está no cadastro do produto',
        COALESCE(v_addon->>'name', '(sem nome)'),
        COALESCE(v_addon->>'groupName', '(sem grupo)');
    ELSIF v_replaces THEN
      v_flavor_min := LEAST(COALESCE(v_flavor_min, v_matched_price), v_matched_price);
    ELSE
      v_addons_floor := v_addons_floor + v_matched_price;
    END IF;
  END LOOP;

  -- Grupo obrigatório sem escolha: o front exige min_select. Bloco 4
  -- M5: vale para TODO grupo com min_select > 0, não só o substituidor
  -- (o não-substituidor, ex. molho obrigatório, não era exigido).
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
    WHERE COALESCE(g.min_select, 0) > 0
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

-- pin_hash fora da leitura de authenticated/anon/PUBLIC (bloco 2,
-- reafirmado no bloco 4): grant por coluna sem pin_hash.
REVOKE SELECT ON public.pdv_operators FROM authenticated, anon, PUBLIC;
GRANT SELECT (id, store_id, name, active, created_by, created_at, updated_at, role)
  ON public.pdv_operators TO authenticated;
