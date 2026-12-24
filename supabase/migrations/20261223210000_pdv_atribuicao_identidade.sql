-- Correção de atribuição (23/12/2026, 1.27.49 -> 1.27.50).
-- Garçom da comanda, caixa que fechou, autorizador e quem executou
-- são campos separados e nenhum sobrescreve o outro.
-- Causas provadas no reteste: comanda aberta no caixa não tinha
-- coluna própria de garçom (opened_by_operator era o garçom OU
-- quem abriu, conforme o caminho); item lançado no caixa não
-- gravava autor (pdv_add_tab_item sem operador); sem operador
-- selecionado, o caixa caía em quem abriu o turno (o gerente
-- autorizador) e o topo mostrava o nome da loja.
-- Regra de vários garçons: rateio por item lançado; comanda com
-- garçom responsável e itens lançados no caixa conta inteira para
-- o responsável. Venda antiga sem garçom segue sem garçom.
-- Delivery intacto e desligado.

ALTER TABLE public.pdv_tabs
  ADD COLUMN IF NOT EXISTS waiter_operator_id uuid
    REFERENCES public.pdv_operators(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS waiter_operator_name text,
  ADD COLUMN IF NOT EXISTS opened_by_cashier_operator_id uuid
    REFERENCES public.pdv_operators(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS opened_by_cashier_operator_name text,
  ADD COLUMN IF NOT EXISTS closed_by_cashier_operator_id uuid
    REFERENCES public.pdv_operators(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS closed_by_cashier_operator_name text;

-- Backfill honesto: só onde opened_by já era um garçom da loja.
UPDATE public.pdv_tabs t
   SET waiter_operator_id = t.opened_by_operator_id,
       waiter_operator_name = t.opened_by_operator_name
  FROM public.pdv_operators o
 WHERE o.id = t.opened_by_operator_id AND o.store_id = t.store_id
   AND o.role = 'garcom' AND t.waiter_operator_id IS NULL;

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
    'gerente_pin_config_alterada','venda_comanda_fechada']));

-- Garçom responsável da comanda: coluna própria; legado cai em
-- opened_by garçom; depois, primeiro garçom que lançou item.
CREATE OR REPLACE FUNCTION public.pdv_tab_waiter(_tab_id uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _id uuid; _name text; _store uuid;
BEGIN
  SELECT store_id, waiter_operator_id, waiter_operator_name
    INTO _store, _id, _name FROM public.pdv_tabs WHERE id = _tab_id;
  IF _store IS NULL THEN RETURN NULL; END IF;
  IF _id IS NULL THEN
    SELECT t.opened_by_operator_id, t.opened_by_operator_name
      INTO _id, _name
      FROM public.pdv_tabs t
      JOIN public.pdv_operators o
        ON o.id = t.opened_by_operator_id AND o.store_id = t.store_id
       AND o.role = 'garcom'
     WHERE t.id = _tab_id;
  END IF;
  IF _id IS NULL THEN
    SELECT i.operator_id, MAX(i.operator_name) INTO _id, _name
      FROM public.pdv_tab_items i
      JOIN public.pdv_operators o
        ON o.id = i.operator_id AND o.store_id = _store
       AND o.role = 'garcom'
     WHERE i.tab_id = _tab_id AND i.operator_id IS NOT NULL
     GROUP BY i.operator_id
     ORDER BY MIN(i.created_at)
     LIMIT 1;
  END IF;
  IF _id IS NULL AND _name IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('operator_id', _id, 'operator_name', _name);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_tab_waiter(uuid) FROM PUBLIC, anon, authenticated;

-- Sincroniza legado: garçom responsável também aparece em
-- opened_by (cabeçalho antigo), sem apagar caixa de abertura.
CREATE OR REPLACE FUNCTION public.pdv_tab_waiter_sync()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.waiter_operator_id IS NULL
     AND NEW.opened_by_operator_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.pdv_operators o
                  WHERE o.id = NEW.opened_by_operator_id
                    AND o.store_id = NEW.store_id AND o.role = 'garcom') THEN
    NEW.waiter_operator_id := NEW.opened_by_operator_id;
    NEW.waiter_operator_name := NEW.opened_by_operator_name;
  END IF;
  IF NEW.waiter_operator_id IS NOT NULL
     AND NEW.opened_by_operator_id IS NULL THEN
    NEW.opened_by_operator_id := NEW.waiter_operator_id;
    NEW.opened_by_operator_name := NEW.waiter_operator_name;
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS pdv_tabs_waiter_sync ON public.pdv_tabs;
CREATE TRIGGER pdv_tabs_waiter_sync
  BEFORE INSERT OR UPDATE OF waiter_operator_id, opened_by_operator_id
  ON public.pdv_tabs
  FOR EACH ROW EXECUTE FUNCTION public.pdv_tab_waiter_sync();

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
     WHERE id = _operator_id AND store_id = _store_id AND active IS NOT FALSE
       AND role <> 'garcom';
    IF _id IS NULL THEN
      RAISE EXCEPTION 'invalid_operator: operador não pertence a esta loja ou está inativo';
    END IF;
    RETURN jsonb_build_object('operator_id', _id, 'operator_name', _name, 'source', 'pin');
  END IF;
  -- Ator explícito sem PIN (dono operando o caixa): quem executou
  -- é ele, nunca quem abriu o turno nem o gerente autorizador.
  _name := NULLIF(left(btrim(COALESCE(_operator_name, '')), 120), '');
  IF _name IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.stores
     WHERE id = _store_id AND lower(btrim(name)) = lower(_name)) THEN
    RETURN jsonb_build_object('operator_id', NULL,
      'operator_name', _name, 'source', 'explicit_name');
  END IF;
  _name := NULL;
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

DROP FUNCTION IF EXISTS public.pdv_open_tab(uuid,uuid,text,text,uuid);
CREATE OR REPLACE FUNCTION public.pdv_open_tab(_store_id uuid, _table_id uuid DEFAULT NULL::uuid, _code text DEFAULT NULL::text, _customer_name text DEFAULT NULL::text, _waiter_operator_id uuid DEFAULT NULL::uuid, _cashier_operator_id uuid DEFAULT NULL::uuid, _cashier_operator_name text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _tab_id uuid; _cashier jsonb;
  _tstatus text;
  _name text := NULLIF(left(btrim(COALESCE(_customer_name, '')), 120), '');
  _typed_code text := NULLIF(left(btrim(COALESCE(_code, '')), 40), '');
  _final_code text;
  _try integer;
  _waiter_name text;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  _cashier := public.pdv_resolve_cashier_operator(
    _store_id, NULL, _cashier_operator_id, _cashier_operator_name);
  IF _waiter_operator_id IS NOT NULL THEN
    SELECT name INTO _waiter_name FROM public.pdv_operators
     WHERE id = _waiter_operator_id AND store_id = _store_id
       AND role = 'garcom' AND active IS NOT FALSE;
    IF _waiter_name IS NULL THEN
      RAISE EXCEPTION 'invalid_waiter: garçom não pertence a esta loja ou está inativo';
    END IF;
  END IF;
  IF _table_id IS NOT NULL THEN
    SELECT status INTO _tstatus
      FROM public.pdv_tables
     WHERE id = _table_id AND store_id = _store_id
     FOR UPDATE;
    IF _tstatus IS NULL THEN RAISE EXCEPTION 'table_not_found'; END IF;
    IF _tstatus <> 'free' THEN RAISE EXCEPTION 'table_not_free'; END IF;
    UPDATE public.pdv_tables
       SET status = 'occupied', opened_at = now(),
           opened_by = auth.uid(), updated_at = now()
     WHERE id = _table_id;
    INSERT INTO public.pdv_tabs (store_id, table_id, code, customer_name, opened_by, opened_by_operator_id, opened_by_operator_name, waiter_operator_id, waiter_operator_name, opened_by_cashier_operator_id, opened_by_cashier_operator_name)
    VALUES (_store_id, _table_id, _typed_code, _name, auth.uid(), _waiter_operator_id, _waiter_name, _waiter_operator_id, _waiter_name, NULLIF(_cashier->>'operator_id', '')::uuid, _cashier->>'operator_name')
    RETURNING id INTO _tab_id;
    RETURN _tab_id;
  END IF;

  IF _name IS NULL OR length(_name) < 2 THEN
    RAISE EXCEPTION 'customer_name_required: informe o nome do cliente';
  END IF;
  IF _typed_code IS NOT NULL THEN
    BEGIN
      INSERT INTO public.pdv_tabs (store_id, table_id, code, customer_name, opened_by, opened_by_operator_id, opened_by_operator_name, waiter_operator_id, waiter_operator_name, opened_by_cashier_operator_id, opened_by_cashier_operator_name)
      VALUES (_store_id, NULL, _typed_code, _name, auth.uid(), _waiter_operator_id, _waiter_name, _waiter_operator_id, _waiter_name, NULLIF(_cashier->>'operator_id', '')::uuid, _cashier->>'operator_name')
      RETURNING id INTO _tab_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'tab_code_in_use: já tem comanda aberta com esse código';
    END;
    RETURN _tab_id;
  END IF;
  FOR _try IN 1..20 LOOP
    _final_code := public.pdv_next_tab_code(_store_id);
    BEGIN
      INSERT INTO public.pdv_tabs (store_id, table_id, code, customer_name, opened_by, opened_by_operator_id, opened_by_operator_name, waiter_operator_id, waiter_operator_name, opened_by_cashier_operator_id, opened_by_cashier_operator_name)
      VALUES (_store_id, NULL, _final_code, _name, auth.uid(), _waiter_operator_id, _waiter_name, _waiter_operator_id, _waiter_name, NULLIF(_cashier->>'operator_id', '')::uuid, _cashier->>'operator_name')
      RETURNING id INTO _tab_id;
      RETURN _tab_id;
    EXCEPTION WHEN unique_violation THEN
      NULL; -- código tomado na corrida: tenta outro
    END;
  END LOOP;
  RAISE EXCEPTION 'tab_code_exhausted: sem código curto livre entre as comandas abertas';
END;
$function$
;
REVOKE ALL ON FUNCTION public.pdv_open_tab(uuid,uuid,text,text,uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_open_tab(uuid,uuid,text,text,uuid,uuid,text) TO authenticated;

DROP FUNCTION IF EXISTS public.pdv_add_tab_item(uuid,uuid,text,numeric,numeric,jsonb,text,jsonb);
CREATE OR REPLACE FUNCTION public.pdv_add_tab_item(_tab_id uuid, _product_id uuid, _name text, _quantity numeric, _unit_price numeric, _addons jsonb DEFAULT NULL::jsonb, _observations text DEFAULT NULL::text, _metadata jsonb DEFAULT NULL::jsonb, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _store uuid; _item_id uuid; _st text; _op jsonb; _role text;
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
  IF COALESCE(_quantity, 1) <= 0 OR COALESCE(_quantity, 1) > 10000 THEN
    RAISE EXCEPTION 'invalid_quantity: a quantidade precisa ser maior que zero';
  END IF;
  IF _product_id IS NOT NULL AND COALESCE(_quantity, 1) <> trunc(COALESCE(_quantity, 1))
     AND NOT EXISTS (SELECT 1 FROM public.products
                      WHERE id = _product_id AND sold_by_weight) THEN
    RAISE EXCEPTION 'invalid_quantity: quantidade fracionada só em produto vendido por peso';
  END IF;
  -- Preço zero também não fecha: o trigger de order_items exige
  -- unit_price > 0 (cortesia é desconto de 100%, não item a zero).
  IF _unit_price IS NULL OR _unit_price <= 0 OR _unit_price > 1000000 THEN
    RAISE EXCEPTION 'invalid_price: o preço do item precisa ser maior que zero';
  END IF;
  IF _product_id IS NOT NULL THEN
    PERFORM public.pdv_validate_sale_item(_store, _product_id, _unit_price, _addons, _metadata);
  END IF;
  -- Autor do lançamento: operador do caixa ou dono explícito.
  -- Garçom como autor só pelo modo garçom (token), nunca por aqui.
  _op := public.pdv_resolve_cashier_operator(_store, NULL, _operator_id, _operator_name);
  SELECT role INTO _role FROM public.pdv_operators
   WHERE id = NULLIF(_op->>'operator_id', '')::uuid;
  INSERT INTO public.pdv_tab_items(tab_id, product_id, name, quantity, unit_price, addons, observations, metadata, created_by, operator_id, operator_name)
    VALUES (_tab_id, _product_id, left(_name, 200), COALESCE(_quantity,1), _unit_price, _addons, left(NULLIF(_observations,''), 500),
      COALESCE(_metadata, '{}'::jsonb) || jsonb_build_object(
        'launched_by_role', COALESCE(_role, 'dono'),
        'launched_by_operator_id', NULLIF(_op->>'operator_id', '')::uuid,
        'launched_by_operator_name', _op->>'operator_name'),
      auth.uid(), NULLIF(_op->>'operator_id', '')::uuid, _op->>'operator_name')
    RETURNING id INTO _item_id;
  UPDATE public.pdv_tabs SET updated_at=now() WHERE id=_tab_id;
  RETURN _item_id;
END $function$
;
REVOKE ALL ON FUNCTION public.pdv_add_tab_item(uuid,uuid,text,numeric,numeric,jsonb,text,jsonb,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_add_tab_item(uuid,uuid,text,numeric,numeric,jsonb,text,jsonb,uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdv_waiter_add_items(_token text, _tab_id uuid, _items jsonb, _send_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _session record;
  _tab record;
  _item jsonb;
  _product record;
  _addons jsonb;
  _addon jsonb;
  _matched record;
  _unit_price numeric;
  _base_price numeric;
  _replaces_price numeric;
  _addons_price numeric;
  _quantity numeric;
  _key text;
  _existing_id uuid;
  _inserted jsonb := '[]'::jsonb;
  _new_payload jsonb := '[]'::jsonb;
  _job_id uuid;
  _table_label text;
BEGIN
  SELECT * INTO _session FROM public.pdv_waiter_session(_token);
  IF _send_key IS NULL OR length(btrim(_send_key)) < 8 THEN
    RAISE EXCEPTION 'idempotency_key_required';
  END IF;
  IF _items IS NULL OR jsonb_typeof(_items) <> 'array'
     OR jsonb_array_length(_items) = 0
     OR jsonb_array_length(_items) > 50 THEN
    RAISE EXCEPTION 'invalid_items: envie de 1 a 50 itens';
  END IF;

  SELECT * INTO _tab
    FROM public.pdv_tabs
   WHERE id = _tab_id AND store_id = _session.store_id
   FOR UPDATE;
  IF _tab.id IS NULL THEN RAISE EXCEPTION 'tab_not_found'; END IF;
  IF _tab.status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open: comanda fechada no caixa';
  END IF;
  PERFORM public.pdv_assert_store_can_sell(_session.store_id);
  SELECT label INTO _table_label
    FROM public.pdv_tables WHERE id = _tab.table_id;

  FOR _item IN SELECT * FROM jsonb_array_elements(_items) LOOP
    _key := NULLIF(btrim(COALESCE(_item->>'idempotency_key', '')), '');
    IF _key IS NULL OR length(_key) < 8 THEN
      RAISE EXCEPTION 'idempotency_key_required';
    END IF;

    SELECT id INTO _existing_id
      FROM public.pdv_tab_items
     WHERE tab_id = _tab_id AND idempotency_key = _key;
    IF _existing_id IS NOT NULL THEN
      _inserted := _inserted || jsonb_build_object(
        'id', _existing_id, 'idempotency_key', _key, 'replayed', true);
      CONTINUE;
    END IF;

    SELECT * INTO _product
      FROM public.products
     WHERE id = NULLIF(_item->>'product_id', '')::uuid
       AND store_id = _session.store_id;
    IF _product.id IS NULL THEN
      RAISE EXCEPTION 'product_not_found_or_other_store';
    END IF;
    IF COALESCE(_product.sold_by_weight, false)
       OR COALESCE(_product.pdv_product_type, '') IN ('combo', 'apparel')
       OR EXISTS (SELECT 1 FROM public.product_variants v
                   WHERE v.product_id = _product.id AND v.active) THEN
      RAISE EXCEPTION 'waiter_product_not_supported: este produto ainda é lançado no caixa';
    END IF;

    _quantity := COALESCE(NULLIF(_item->>'quantity', '')::numeric, 1);
    IF _quantity <= 0 OR _quantity > 100
       OR _quantity <> trunc(_quantity) THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;

    _base_price := _product.price;
    IF COALESCE(_product.promo_active, false)
       AND _product.promo_price IS NOT NULL AND _product.promo_price > 0
       AND (_product.promo_starts_at IS NULL OR _product.promo_starts_at <= now())
       AND (_product.promo_ends_at IS NULL OR _product.promo_ends_at >= now()) THEN
      _base_price := LEAST(_base_price, _product.promo_price);
    END IF;

    _addons := '[]'::jsonb;
    _addons_price := 0;
    _replaces_price := NULL;
    FOR _addon IN
      SELECT * FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(_item->'addons') = 'array'
             THEN _item->'addons' ELSE '[]'::jsonb END)
    LOOP
      SELECT ai.name, ai.price, g.name AS group_name,
             COALESCE(g.price_replaces_base, false) AS replaces_base
        INTO _matched
        FROM (
          SELECT id, name, price_replaces_base
            FROM public.addon_groups WHERE product_id = _product.id
          UNION
          SELECT g.id, g.name, g.price_replaces_base
            FROM public.product_addon_groups pag
            JOIN public.addon_groups g ON g.id = pag.addon_group_id
           WHERE pag.product_id = _product.id
        ) g
        JOIN public.addon_items ai ON ai.group_id = g.id
       WHERE ai.id = NULLIF(_addon->>'id', '')::uuid
       LIMIT 1;
      IF _matched.name IS NULL THEN
        RAISE EXCEPTION 'unknown_addon: adicional não está no cadastro do produto';
      END IF;
      _addons := _addons || jsonb_build_object(
        'id', _addon->>'id',
        'name', _matched.name,
        'price', _matched.price,
        'groupName', _matched.group_name
      );
      IF _matched.replaces_base THEN
        _replaces_price := LEAST(
          COALESCE(_replaces_price, _matched.price), _matched.price);
      ELSE
        _addons_price := _addons_price + _matched.price;
      END IF;
    END LOOP;

    _unit_price := ROUND(
      COALESCE(_replaces_price, _base_price) + _addons_price, 2);
    PERFORM public.pdv_validate_sale_item(
      _session.store_id, _product.id, _unit_price, _addons, NULL);

    INSERT INTO public.pdv_tab_items (
      tab_id, product_id, name, quantity, unit_price, addons,
      observations, metadata, created_by, operator_id, operator_name,
      idempotency_key, sent_to_kitchen_at
    ) VALUES (
      _tab_id, _product.id, left(_product.name, 200), _quantity,
      _unit_price, _addons,
      NULLIF(left(btrim(COALESCE(_item->>'observations', '')), 500), ''),
      jsonb_build_object('source', 'waiter',
        'launched_by_role', 'garcom',
        'launched_by_operator_id', _session.operator_id,
        'launched_by_operator_name', _session.operator_name),
      NULL, _session.operator_id, _session.operator_name,
      _key, now()
    ) RETURNING id INTO _existing_id;

    _inserted := _inserted || jsonb_build_object(
      'id', _existing_id, 'idempotency_key', _key, 'replayed', false);
    _new_payload := _new_payload || jsonb_build_object(
      'id', _existing_id,
      'name', _product.name,
      'quantity', _quantity,
      'addons', _addons,
      'observations',
        NULLIF(left(btrim(COALESCE(_item->>'observations', '')), 500), ''),
      'printer_target', _product.printer_target
    );
  END LOOP;

  UPDATE public.pdv_tabs SET updated_at = now() WHERE id = _tab_id;

  IF jsonb_array_length(_new_payload) > 0 THEN
    UPDATE public.pdv_tabs
     SET waiter_operator_id = _session.operator_id,
         waiter_operator_name = _session.operator_name,
         updated_at = now()
   WHERE id = _tab_id AND waiter_operator_id IS NULL;
  INSERT INTO public.pdv_kitchen_print_jobs (
      store_id, tab_id, payload, created_by_operator_id,
      created_by_operator_name, idempotency_key
    ) VALUES (
      _session.store_id, _tab_id,
      jsonb_build_object(
        'kind', 'waiter_items',
        'table_label', _table_label,
        'tab_code', _tab.code,
        'tab_kind', CASE WHEN _tab.table_id IS NULL THEN 'nome' ELSE 'mesa' END,
        'customer_name', _tab.customer_name,
        'operator_name', _session.operator_name,
        'items', _new_payload
      ),
      _session.operator_id, _session.operator_name, btrim(_send_key)
    )
    ON CONFLICT (store_id, idempotency_key) DO UPDATE
      SET payload = public.pdv_kitchen_print_jobs.payload
    RETURNING id INTO _job_id;
  ELSE
    SELECT id INTO _job_id
      FROM public.pdv_kitchen_print_jobs
     WHERE store_id = _session.store_id
       AND idempotency_key = btrim(_send_key);
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'items', _inserted, 'kitchen_job_id', _job_id);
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
        'waiter_operator_id', NULLIF(public.pdv_tab_waiter(_row.tab_id)->>'operator_id', '')::uuid,
        'waiter_operator_name', public.pdv_tab_waiter(_row.tab_id)->>'operator_name',
        'launched_by_operator_id', _row.operator_id,
        'launched_by_operator_name', _row.operator_name),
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
      'waiter_operator_id', NULLIF(public.pdv_tab_waiter(_row.tab_id)->>'operator_id', '')::uuid,
      'waiter_operator_name', public.pdv_tab_waiter(_row.tab_id)->>'operator_name',
      'launched_by_operator_id', _row.operator_id,
      'launched_by_operator_name', _row.operator_name,
      'sent_to_kitchen', _row.sent_to_kitchen_at IS NOT NULL),
    auth.uid());
  RETURN jsonb_build_object('ok', true, 'replayed', false, 'account', _account);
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
        'waiter_operator_id', NULLIF(public.pdv_tab_waiter(_tab.id)->>'operator_id', '')::uuid,
        'waiter_operator_name', public.pdv_tab_waiter(_tab.id)->>'operator_name'), auth.uid());
  END IF;
  RETURN _account;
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
      'waiter_operator_id', NULLIF(public.pdv_tab_waiter(_tab.id)->>'operator_id', '')::uuid,
      'waiter_operator_name', public.pdv_tab_waiter(_tab.id)->>'operator_name'), auth.uid());

  RETURN jsonb_build_object('payment_id', _payment_id,
    'account', public.pdv_tab_account(_tab_id), 'replayed', false);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_tab_void_payment(_payment_id uuid, _reason text, _manager_pin text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _pay record; _tab record; _verify jsonb; _op jsonb;
BEGIN
  SELECT * INTO _pay FROM public.pdv_tab_payments WHERE id = _payment_id FOR UPDATE;
  IF _pay IS NULL THEN RAISE EXCEPTION 'payment_not_found'; END IF;
  IF _pay.voided_at IS NOT NULL THEN RAISE EXCEPTION 'payment_already_voided'; END IF;
  SELECT * INTO _tab FROM public.pdv_tabs WHERE id = _pay.tab_id FOR UPDATE;
  IF _tab.status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open: comanda já fechada; estorno é pelo cancelamento da venda';
  END IF;
  PERFORM public.pdv_assert_store_owner(_pay.store_id);
  IF NULLIF(btrim(COALESCE(_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'void_reason_required: informe o motivo do estorno';
  END IF;
  _op := public.pdv_resolve_cashier_operator(
    _pay.store_id, _pay.session_id, _operator_id, _operator_name);
  _operator_id := NULLIF(_op->>'operator_id', '')::uuid;
  _operator_name := _op->>'operator_name';
  _verify := public.pdv_verify_manager_pin(_pay.store_id, _manager_pin);
  IF COALESCE((_verify->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'manager_pin_required: estornar pagamento parcial pede PIN do gerente';
  END IF;
  UPDATE public.pdv_tab_payments
     SET voided_at = now(),
         voided_by_operator_id = NULLIF(_verify->>'operator_id', '')::uuid,
         voided_by_name = _verify->>'operator_name',
         void_reason = btrim(_reason)
   WHERE id = _payment_id;
  IF _pay.movement_id IS NOT NULL THEN
    DELETE FROM public.pdv_movements WHERE id = _pay.movement_id AND order_id IS NULL;
  END IF;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, reason, detail,
    reference_id, session_id, metadata, created_by)
  VALUES (_pay.store_id, 'estorno_pagamento_parcial', _operator_id, _operator_name,
    NULLIF(_verify->>'operator_id', '')::uuid, _verify->>'operator_name',
    _pay.amount, btrim(_reason),
    format('Pagamento parcial de R$ %s em %s estornado: %s',
      replace(to_char(_pay.amount, 'FM999999990.00'), '.', ','),
      _pay.method, btrim(_reason)),
    _payment_id, _pay.session_id,
    jsonb_build_object('tab_id', _pay.tab_id, 'method', _pay.method,
      'waiter_operator_id', NULLIF(public.pdv_tab_waiter(_pay.tab_id)->>'operator_id', '')::uuid,
      'waiter_operator_name', public.pdv_tab_waiter(_pay.tab_id)->>'operator_name'), auth.uid());
  RETURN jsonb_build_object('payment_id', _payment_id,
    'account', public.pdv_tab_account(_pay.tab_id));
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_waiter_remove_item(_token text, _item_id uuid, _manager_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _session record;
  _row record;
  _verify jsonb;
  _table_label text;
  _manager record;
  _lock integer;
  _fail jsonb;
BEGIN
  SELECT * INTO _session FROM public.pdv_waiter_session(_token);
  SELECT i.*, t.store_id, t.status AS tab_status, t.customer_name,
         t.table_id, t.code
    INTO _row
    FROM public.pdv_tab_items i
    JOIN public.pdv_tabs t ON t.id = i.tab_id
   WHERE i.id = _item_id AND t.store_id = _session.store_id
   FOR UPDATE OF i;
  IF _row.id IS NULL THEN RAISE EXCEPTION 'item_not_found'; END IF;
  IF _row.tab_status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open: comanda fechada no caixa';
  END IF;

  IF _row.sent_to_kitchen_at IS NULL THEN
    IF _row.operator_id IS DISTINCT FROM _session.operator_id THEN
      RAISE EXCEPTION 'forbidden: só quem lançou remove antes do envio';
    END IF;
  ELSE
    IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
      RAISE EXCEPTION 'manager_pin_required: item já enviado à cozinha pede PIN do gerente';
    END IF;
    -- Conferência direta: pdv_verify_manager_pin exige login do dono
    -- e o garçom não tem esse login. Mesma trava de tentativas.
    _lock := COALESCE(public.pdv_pin_lock_seconds(_session.store_id, 'manager'), 0);
    IF _lock > 0 THEN
      RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos', _lock;
    END IF;
    SELECT id, name INTO _manager
      FROM public.pdv_operators
     WHERE store_id = _session.store_id AND active = true
       AND role = 'gerente'
       AND pin_hash = extensions.crypt(btrim(_manager_pin), pin_hash)
     LIMIT 1;
    IF _manager.id IS NULL THEN
      _fail := public.pdv_pin_register_fail(_session.store_id, 'manager');
      IF COALESCE((_fail->>'locked')::boolean, false) THEN
        RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos',
          (_fail->>'retry_after_seconds')::integer;
      END IF;
      RAISE EXCEPTION 'manager_pin_invalid: PIN do gerente incorreto';
    END IF;
    PERFORM public.pdv_pin_register_success(_session.store_id, 'manager');
    _verify := jsonb_build_object('ok', true,
      'operator_id', _manager.id, 'operator_name', _manager.name);
  END IF;

  SELECT label INTO _table_label
    FROM public.pdv_tables WHERE id = _row.table_id;
  DELETE FROM public.pdv_tab_items WHERE id = _item_id;

  IF _row.sent_to_kitchen_at IS NOT NULL THEN
    INSERT INTO public.pdv_kitchen_print_jobs (
      store_id, tab_id, payload, created_by_operator_id,
      created_by_operator_name, idempotency_key
    ) VALUES (
      _session.store_id, _row.tab_id,
      jsonb_build_object(
        'kind', 'waiter_cancel',
        'table_label', _table_label,
        'tab_code', _row.code,
        'tab_kind', CASE WHEN _row.table_id IS NULL THEN 'nome' ELSE 'mesa' END,
        'customer_name', _row.customer_name,
        'operator_name', _session.operator_name,
        'items', jsonb_build_array(jsonb_build_object(
          'id', _row.id, 'name', _row.name,
          'quantity', _row.quantity,
          'addons', COALESCE(_row.addons, '[]'::jsonb),
          'observations', _row.observations))
      ),
      _session.operator_id, _session.operator_name,
      'cancel:' || _item_id::text
    ) ON CONFLICT (store_id, idempotency_key) DO NOTHING;

    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name, amount,
      detail, reference_id, metadata, created_by
    ) VALUES (
      _session.store_id, 'item_comanda_cancelado',
      _session.operator_id, _session.operator_name,
      NULLIF(_verify->>'operator_id', '')::uuid,
      _verify->>'operator_name',
      _row.quantity * _row.unit_price,
      left(format('%s · %s · item já enviado à cozinha cancelado pelo garçom',
                  COALESCE(_table_label, 'Comanda'), _row.name), 500),
      _row.tab_id,
      jsonb_build_object('tab_id', _row.tab_id, 'item_id', _row.id,
        'waiter_operator_id', NULLIF(public.pdv_tab_waiter(_row.tab_id)->>'operator_id', '')::uuid,
        'waiter_operator_name', public.pdv_tab_waiter(_row.tab_id)->>'operator_name',
        'launched_by_operator_id', _row.operator_id,
        'launched_by_operator_name', _row.operator_name),
      NULL
    );
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$function$
;

DROP FUNCTION IF EXISTS public.pdv_set_service_fee(uuid,boolean,numeric,text);
CREATE OR REPLACE FUNCTION public.pdv_set_service_fee(_store_id uuid, _enabled boolean, _percent numeric, _manager_pin text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _verify jsonb;
  _has_manager boolean;
  _percent numeric := LEAST(30, GREATEST(0, COALESCE(_percent, 10)));
  _op jsonb; _before jsonb;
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
  _op := public.pdv_resolve_cashier_operator(_store_id, NULL, _operator_id, _operator_name);
  SELECT settings -> 'pdv_service_fee' INTO _before
    FROM public.stores WHERE id = _store_id;
  UPDATE public.stores
     SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object(
       'pdv_service_fee', jsonb_build_object(
         'enabled', COALESCE(_enabled, false), 'percent', _percent))
   WHERE id = _store_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, detail, metadata, created_by
  ) VALUES (
    _store_id, 'taxa_servico_alterada',
    NULLIF(_op->>'operator_id', '')::uuid, _op->>'operator_name',
    NULLIF(_verify->>'operator_id', '')::uuid,
    _verify->>'operator_name',
    format('Taxa de serviço %s · %s%% · vale para comandas novas (comanda aberta mantém a taxa da abertura)', 
           CASE WHEN COALESCE(_enabled, false) THEN 'ligada' ELSE 'desligada' END,
           trim(to_char(_percent, 'FM999990.00'))),
    jsonb_build_object('before', _before,
      'after', jsonb_build_object('enabled', COALESCE(_enabled, false),
        'percent', _percent)),
    auth.uid()
  );
  RETURN public.pdv_service_fee_config(_store_id);
END;
$function$
;
REVOKE ALL ON FUNCTION public.pdv_set_service_fee(uuid,boolean,numeric,text,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_set_service_fee(uuid,boolean,numeric,text,uuid,text) TO authenticated;

DROP FUNCTION IF EXISTS public.pdv_set_manager_pin_actions(uuid,jsonb,text);
CREATE OR REPLACE FUNCTION public.pdv_set_manager_pin_actions(_store_id uuid, _actions jsonb, _manager_pin text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text)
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
      _store_id, NULL, _operator_id, _operator_name)->>'operator_id', '')::uuid,
    public.pdv_resolve_cashier_operator(
      _store_id, NULL, _operator_id, _operator_name)->>'operator_name',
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
REVOKE ALL ON FUNCTION public.pdv_set_manager_pin_actions(uuid,jsonb,text,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_set_manager_pin_actions(uuid,jsonb,text,uuid,text) TO authenticated;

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
  IF _waiter_id IS NULL
     AND NULLIF(public.pdv_tab_waiter(_tab_id)->>'operator_id', '') IS NOT NULL THEN
    _waiter_id := NULLIF(public.pdv_tab_waiter(_tab_id)->>'operator_id', '')::uuid;
    _waiter_name := public.pdv_tab_waiter(_tab_id)->>'operator_name';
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

CREATE OR REPLACE FUNCTION public.pdv_stamp_sale_operator(_order_id uuid, _store_id uuid, _session_id uuid, _operator_id uuid, _operator_name text, _manager_pin text DEFAULT NULL::text, _cash_manager_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE _op jsonb; _verify jsonb; _auth_id uuid; _auth_name text; _pin text;
BEGIN
  IF _order_id IS NULL THEN RETURN NULL; END IF;
  _op := public.pdv_resolve_cashier_operator(_store_id, _session_id, _operator_id, _operator_name);
  FOREACH _pin IN ARRAY ARRAY[_manager_pin, _cash_manager_pin] LOOP
    IF _auth_id IS NULL AND NULLIF(btrim(COALESCE(_pin, '')), '') IS NOT NULL
       AND COALESCE(auth.role(), '') = 'authenticated' THEN
      _verify := public.pdv_verify_manager_pin(_store_id, btrim(_pin));
      IF COALESCE((_verify->>'ok')::boolean, false) THEN
        _auth_id := NULLIF(_verify->>'operator_id', '')::uuid;
        _auth_name := _verify->>'operator_name';
      END IF;
    END IF;
  END LOOP;
  IF _auth_id IS NULL THEN
    SELECT checkout_discount_authorized_by_operator_id,
           checkout_discount_authorized_by_name
      INTO _auth_id, _auth_name
      FROM public.pdv_tabs WHERE order_id = _order_id AND store_id = _store_id;
  END IF;
  UPDATE public.orders SET metadata = COALESCE(metadata, '{}'::jsonb)
      || jsonb_strip_nulls(jsonb_build_object(
        'cashier_operator_id', NULLIF(_op->>'operator_id', '')::uuid,
        'cashier_operator_name', _op->>'operator_name',
        'authorized_by_operator_id', _auth_id,
        'authorized_by_name', _auth_name))
   WHERE id = _order_id AND store_id = _store_id;
  -- Movimento é do caixa que fechou (dono sem PIN: sem id, nome no
  -- metadata) — nunca do gerente que só autorizou.
  UPDATE public.pdv_movements
     SET operator_id = NULLIF(_op->>'operator_id', '')::uuid
   WHERE order_id = _order_id AND store_id = _store_id;
  UPDATE public.pdv_tabs
     SET closed_by_cashier_operator_id = NULLIF(_op->>'operator_id', '')::uuid,
         closed_by_cashier_operator_name = _op->>'operator_name'
   WHERE order_id = _order_id AND store_id = _store_id;
  -- Fechamento da comanda na Auditoria, uma vez, com os três
  -- papéis separados.
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, detail,
    reference_id, session_id, metadata, created_by)
  SELECT _store_id, 'venda_comanda_fechada',
    NULLIF(_op->>'operator_id', '')::uuid, _op->>'operator_name',
    _auth_id, _auth_name, o.total_price,
    left(COALESCE(o.metadata->>'table_label',
           CASE WHEN o.metadata->>'tab_code' IS NOT NULL
                THEN 'Comanda #' || (o.metadata->>'tab_code')
                ELSE 'Comanda' END)
         || ' · venda fechada no caixa', 500),
    o.id, _session_id,
    jsonb_strip_nulls(jsonb_build_object(
      'tab_id', o.pdv_tab_id,
      'waiter_operator_id', NULLIF(o.metadata->>'waiter_operator_id', '')::uuid,
      'waiter_operator_name', o.metadata->>'waiter_operator_name',
      'cashier_operator_id', NULLIF(_op->>'operator_id', '')::uuid,
      'cashier_operator_name', _op->>'operator_name',
      'payments', o.payments,
      'service_fee', o.metadata->'service_fee',
      'discount', o.pdv_discount)),
    auth.uid()
    FROM public.orders o
   WHERE o.id = _order_id AND o.store_id = _store_id
     AND o.pdv_tab_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.pdv_audit_events e
                      WHERE e.store_id = _store_id
                        AND e.event_type = 'venda_comanda_fechada'
                        AND e.reference_id = o.id);
  UPDATE public.pdv_audit_events SET
      operator_id = COALESCE(operator_id, NULLIF(_op->>'operator_id', '')::uuid),
      operator_name = COALESCE(operator_name, _op->>'operator_name'),
      authorized_by_operator_id = COALESCE(authorized_by_operator_id, _auth_id),
      authorized_by_name = COALESCE(authorized_by_name, _auth_name)
   WHERE store_id = _store_id AND reference_id = _order_id;
  RETURN _op || jsonb_build_object('authorized_by_operator_id', _auth_id,
    'authorized_by_name', _auth_name);
END;
$function$
;
