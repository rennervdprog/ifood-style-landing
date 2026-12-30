-- Pacote P0 do PDV, PR 1 — alertas de estoque, validade e sem custo
-- (30/12/2026, decisões aprovadas pelo Renner).
--
-- 1. Validade simples por produto: products.expiry_date (1 data por
--    produto, a mais próxima; lote FEFO é projeto próprio e
--    product_lots segue como está). Produto vencido só alerta,
--    nunca bloqueia a venda.
-- 2. get_expiring_products passa a ler a fonte nova COM checagem de
--    dono (a versão viva era SECURITY DEFINER sem dono: qualquer
--    autenticado lia validade de outra loja sabendo o store_id).
--    Mesma assinatura e mesmo retorno de sempre.
-- 3. Ações diretas da lista de estoque ganham RPC com PIN de
--    gerente conforme a configuração "ajustar_estoque" da loja,
--    reverificado no servidor, e Auditoria com quem executou e
--    quem autorizou em campos separados:
--      pdv_set_product_expiry / pdv_set_product_cost
-- 4. Escrita direta de expiry_date fora da RPC (sessão do dono)
--    também cai na Auditoria pelo trigger de produto, sem duplicar
--    o evento da RPC (flag transacional app.pdv_expiry_rpc).
--
-- Sem Edge Function. Venda, baixa de estoque, delivery, cobrança e
-- trial intocados.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS expiry_date date;

CREATE INDEX IF NOT EXISTS idx_products_store_expiry
  ON public.products (store_id, expiry_date)
  WHERE expiry_date IS NOT NULL;

-- ----------------------------------------------------------------
-- Leitura de vencendo/vencidos, agora com dono e fonte nova.
-- Janela: _days nulo = 7; fora de 1..365 é preso na faixa.
-- Inclui produto sem controle de estoque (saldo 0) e insumo:
-- validade importa mesmo sem controle. Quem recorta segmento é a
-- tela, igual ao alerta de estoque baixo.
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_expiring_products(
  _store_id uuid,
  _days integer DEFAULT 7
)
RETURNS TABLE (
  product_id uuid,
  product_name text,
  quantity numeric,
  expires_at date,
  days_left integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    p.id,
    p.name,
    COALESCE(ps.quantity, 0),
    p.expiry_date,
    (p.expiry_date - CURRENT_DATE)::int
  FROM public.products p
  LEFT JOIN public.product_stock ps ON ps.product_id = p.id
  WHERE p.store_id = _store_id
    AND p.expiry_date IS NOT NULL
    AND p.expiry_date <= CURRENT_DATE
      + LEAST(GREATEST(COALESCE(_days, 7), 1), 365)
    AND EXISTS (
      SELECT 1 FROM public.stores s
      WHERE s.id = _store_id AND s.owner_id = auth.uid()
    )
  ORDER BY p.expiry_date ASC, p.name ASC;
$$;

REVOKE ALL ON FUNCTION public.get_expiring_products(uuid, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_expiring_products(uuid, integer)
  TO authenticated, service_role;

-- ----------------------------------------------------------------
-- Ajustar validade (ação direta da lista de estoque).
-- _expiry_date nulo limpa a validade. Data passada é aceita de
-- propósito: registrar produto já vencido é o alerta funcionando.
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pdv_set_product_expiry(
  _product_id uuid,
  _expiry_date date,
  _manager_pin text DEFAULT NULL,
  _operator_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_store uuid;
  v_name text;
  v_old date;
  v_manager jsonb;
  v_operator_name text;
BEGIN
  SELECT store_id, name, expiry_date INTO v_store, v_name, v_old
    FROM public.products
   WHERE id = _product_id
   FOR UPDATE;
  IF v_store IS NULL THEN
    RAISE EXCEPTION 'product_not_found';
  END IF;
  PERFORM public.pdv_assert_store_owner(v_store);

  IF _expiry_date IS NOT NULL
     AND (_expiry_date < DATE '2000-01-01'
          OR _expiry_date > CURRENT_DATE + INTERVAL '10 years') THEN
    RAISE EXCEPTION 'invalid_expiry_date: validade fora da faixa aceita';
  END IF;

  IF _operator_id IS NOT NULL THEN
    SELECT name INTO v_operator_name
      FROM public.pdv_operators
     WHERE id = _operator_id AND store_id = v_store;
    IF v_operator_name IS NULL THEN
      RAISE EXCEPTION 'operator_not_in_store';
    END IF;
  END IF;

  IF public.pdv_manager_pin_required(v_store, 'ajustar_estoque') THEN
    v_manager := public.apparel_assert_manager(v_store, _manager_pin);
  ELSE
    v_manager := jsonb_build_object('operator_id', NULL, 'name', NULL);
  END IF;

  IF v_old IS NOT DISTINCT FROM _expiry_date THEN
    RETURN jsonb_build_object(
      'ok', true, 'product_id', _product_id,
      'expiry_date', _expiry_date, 'unchanged', true,
      'manager_id', NULLIF(v_manager->>'operator_id', ''),
      'operator_id', _operator_id);
  END IF;

  -- O trigger de produto audita escrita direta de validade; aqui
  -- quem audita é esta RPC, com identidades — sem evento duplicado.
  PERFORM set_config('app.pdv_expiry_rpc', '1', true);
  UPDATE public.products
     SET expiry_date = _expiry_date
   WHERE id = _product_id;
  -- Limpa a flag: ela vale só para este UPDATE, nunca para uma
  -- escrita direta posterior na mesma transação.
  PERFORM set_config('app.pdv_expiry_rpc', '', true);

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name,
    detail, reference_id, metadata, created_by
  ) VALUES (
    v_store, 'produto_editado', _operator_id, v_operator_name,
    NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
    left(format('%s: validade %s -> %s', v_name,
      COALESCE(to_char(v_old, 'DD/MM/YYYY'), 'sem validade'),
      COALESCE(to_char(_expiry_date, 'DD/MM/YYYY'), 'sem validade')), 500),
    _product_id,
    jsonb_build_object(
      'source', 'pdv_alertas',
      'field', 'expiry_date',
      'old_expiry_date', v_old,
      'new_expiry_date', _expiry_date),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true, 'product_id', _product_id,
    'expiry_date', _expiry_date, 'unchanged', false,
    'manager_id', NULLIF(v_manager->>'operator_id', ''),
    'operator_id', _operator_id);
END;
$$;

REVOKE ALL ON FUNCTION public.pdv_set_product_expiry(uuid, date, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_set_product_expiry(uuid, date, text, uuid)
  TO authenticated, service_role;

-- ----------------------------------------------------------------
-- Cadastrar/ajustar custo (ação direta "Sem custo" da lista).
-- Mesma tabela de sempre (product_costs, fora de products: custo
-- nunca vai ao cliente); o que muda é o caminho ganhar PIN
-- conforme a configuração e Auditoria com identidades separadas.
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pdv_set_product_cost(
  _product_id uuid,
  _cost_price numeric,
  _manager_pin text DEFAULT NULL,
  _operator_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_store uuid;
  v_name text;
  v_old numeric;
  v_new numeric;
  v_manager jsonb;
  v_operator_name text;
BEGIN
  SELECT store_id, name INTO v_store, v_name
    FROM public.products
   WHERE id = _product_id
   FOR UPDATE;
  IF v_store IS NULL THEN
    RAISE EXCEPTION 'product_not_found';
  END IF;
  PERFORM public.pdv_assert_store_owner(v_store);

  IF _cost_price IS NULL OR _cost_price < 0 OR _cost_price > 999999.99 THEN
    RAISE EXCEPTION 'invalid_cost_price: custo fora da faixa aceita';
  END IF;
  v_new := round(_cost_price, 2);

  IF _operator_id IS NOT NULL THEN
    SELECT name INTO v_operator_name
      FROM public.pdv_operators
     WHERE id = _operator_id AND store_id = v_store;
    IF v_operator_name IS NULL THEN
      RAISE EXCEPTION 'operator_not_in_store';
    END IF;
  END IF;

  IF public.pdv_manager_pin_required(v_store, 'ajustar_estoque') THEN
    v_manager := public.apparel_assert_manager(v_store, _manager_pin);
  ELSE
    v_manager := jsonb_build_object('operator_id', NULL, 'name', NULL);
  END IF;

  SELECT cost_price INTO v_old
    FROM public.product_costs
   WHERE product_id = _product_id;

  IF v_old IS NOT DISTINCT FROM v_new THEN
    RETURN jsonb_build_object(
      'ok', true, 'product_id', _product_id,
      'cost_price', v_new, 'unchanged', true,
      'manager_id', NULLIF(v_manager->>'operator_id', ''),
      'operator_id', _operator_id);
  END IF;

  INSERT INTO public.product_costs (product_id, store_id, cost_price, updated_at)
  VALUES (_product_id, v_store, v_new, now())
  ON CONFLICT (product_id) DO UPDATE
    SET store_id = EXCLUDED.store_id,
        cost_price = EXCLUDED.cost_price,
        updated_at = now();

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name,
    amount, detail, reference_id, metadata, created_by
  ) VALUES (
    v_store, 'produto_editado', _operator_id, v_operator_name,
    NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
    v_new,
    left(format('%s: custo %s -> %s', v_name,
      CASE WHEN v_old IS NULL THEN 'sem custo'
           ELSE 'R$ ' || replace(to_char(v_old, 'FM999999990.00'), '.', ',') END,
      'R$ ' || replace(to_char(v_new, 'FM999999990.00'), '.', ',')), 500),
    _product_id,
    jsonb_build_object(
      'source', 'pdv_alertas',
      'field', 'cost_price',
      'old_cost_price', v_old,
      'new_cost_price', v_new),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true, 'product_id', _product_id,
    'cost_price', v_new, 'unchanged', false,
    'manager_id', NULLIF(v_manager->>'operator_id', ''),
    'operator_id', _operator_id);
END;
$$;

REVOKE ALL ON FUNCTION public.pdv_set_product_cost(uuid, numeric, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_set_product_cost(uuid, numeric, text, uuid)
  TO authenticated, service_role;

-- ----------------------------------------------------------------
-- Trigger de Auditoria do produto: cópia fiel da definição viva
-- com um ramo novo — mudança de expiry_date fora da RPC também
-- audita (produto_editado, detalhe com antes/depois). Dentro da
-- RPC a flag transacional pula o ramo e vale o evento da RPC,
-- que carrega operador e autorizador.
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pdv_audit_product_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old jsonb := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  v_new jsonb := CASE WHEN TG_OP = 'DELETE' THEN '{}'::jsonb ELSE to_jsonb(NEW) END;
  v_store uuid := NULLIF(COALESCE(v_new->>'store_id', v_old->>'store_id'), '')::uuid;
  v_name text := COALESCE(v_new->>'name', v_old->>'name', 'Produto');
  v_type text;
  v_detail text;
  v_amount numeric;
BEGIN
  IF v_store IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      v_type := 'produto_criado';
      v_detail := v_name;
      v_amount := NULLIF(v_new->>'price', '')::numeric;
    ELSIF TG_OP = 'DELETE' THEN
      v_type := 'produto_excluido';
      v_detail := v_name;
      v_amount := NULLIF(v_old->>'price', '')::numeric;
    ELSIF (v_old->>'price') IS DISTINCT FROM (v_new->>'price')
       OR (v_old->>'promo_price') IS DISTINCT FROM (v_new->>'promo_price') THEN
      v_type := 'alterar_preco';
      v_detail := format('%s: preço %s -> %s%s', v_name,
        COALESCE(v_old->>'price', '—'), COALESCE(v_new->>'price', '—'),
        CASE WHEN (v_old->>'promo_price') IS DISTINCT FROM (v_new->>'promo_price')
          THEN format(' · promoção %s -> %s',
            COALESCE(v_old->>'promo_price', '—'),
            COALESCE(v_new->>'promo_price', '—'))
          ELSE '' END);
      v_amount := NULLIF(v_new->>'price', '')::numeric;
    ELSIF (v_old->>'expiry_date') IS DISTINCT FROM (v_new->>'expiry_date')
       AND COALESCE(current_setting('app.pdv_expiry_rpc', true), '') <> '1' THEN
      v_type := 'produto_editado';
      v_detail := format('%s: validade %s -> %s', v_name,
        COALESCE(to_char(NULLIF(v_old->>'expiry_date', '')::date, 'DD/MM/YYYY'), 'sem validade'),
        COALESCE(to_char(NULLIF(v_new->>'expiry_date', '')::date, 'DD/MM/YYYY'), 'sem validade'));
      v_amount := NULLIF(v_new->>'price', '')::numeric;
    ELSIF (v_old->>'name') IS DISTINCT FROM (v_new->>'name')
       OR (v_old->>'is_available') IS DISTINCT FROM (v_new->>'is_available')
       OR (v_old->>'barcode') IS DISTINCT FROM (v_new->>'barcode')
       OR (v_old->>'internal_code') IS DISTINCT FROM (v_new->>'internal_code') THEN
      v_type := 'produto_editado';
      v_detail := v_name;
      v_amount := NULLIF(v_new->>'price', '')::numeric;
    ELSE
      RETURN NEW;
    END IF;

    INSERT INTO public.pdv_audit_events (
      store_id, event_type, amount, detail, reference_id, created_by
    ) VALUES (
      v_store, v_type, v_amount, left(v_detail, 500),
      NULLIF(COALESCE(v_new->>'id', v_old->>'id'), '')::uuid, auth.uid()
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN COALESCE(NEW, OLD);
END;
$$;
