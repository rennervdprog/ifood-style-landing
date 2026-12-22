-- Modo garçom por mesa — fase 1 (22/12/2026)
-- Link/QR da loja + PIN do operador com papel "garcom" emite sessão
-- curta só de garçom no servidor. Garçom vê mesas/comandas abertas e
-- catálogo simples, abre comanda e lança itens com adicionais e
-- observação. Nunca fecha comanda, nunca vê dinheiro/relatório.
-- Envio gera fila de impressão da via da cozinha (sem preço), só com
-- itens novos. Item já enviado só cancela com PIN do gerente.
-- Taxa de serviço opcional, desligada por padrão, configurada pelo
-- gerente em stores.settings.pdv_service_fee.

-- ── Papel garçom ────────────────────────────────────────────────────
ALTER TABLE public.pdv_operators
  DROP CONSTRAINT IF EXISTS pdv_operators_role_chk;
ALTER TABLE public.pdv_operators
  ADD CONSTRAINT pdv_operators_role_chk
  CHECK (role IN ('operador', 'gerente', 'garcom'));

-- ── Quem lançou, idempotência e envio à cozinha ─────────────────────
ALTER TABLE public.pdv_tab_items
  ADD COLUMN IF NOT EXISTS operator_id uuid
    REFERENCES public.pdv_operators(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS operator_name text,
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS sent_to_kitchen_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS pdv_tab_items_idempotency_uidx
  ON public.pdv_tab_items (tab_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE public.pdv_tabs
  ADD COLUMN IF NOT EXISTS opened_by_operator_id uuid
    REFERENCES public.pdv_operators(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS opened_by_operator_name text;


-- Novos eventos de auditoria do garçom/taxa, preservando os existentes.
DO $do$
DECLARE _def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO _def
    FROM pg_constraint
   WHERE conrelid = 'public.pdv_audit_events'::regclass
     AND conname = 'pdv_audit_events_event_type_check';
  IF _def IS NOT NULL AND _def NOT LIKE '%item_comanda_cancelado%' THEN
    ALTER TABLE public.pdv_audit_events
      DROP CONSTRAINT pdv_audit_events_event_type_check;
    _def := replace(_def, ']))',
      ', ''item_comanda_cancelado''::text, ''taxa_servico_alterada''::text]))');
    EXECUTE 'ALTER TABLE public.pdv_audit_events '
      || 'ADD CONSTRAINT pdv_audit_events_event_type_check ' || _def;
  END IF;
END;
$do$;

-- ── Sessões de garçom (token guardado só como hash) ─────────────────
CREATE TABLE IF NOT EXISTS public.pdv_waiter_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  operator_id uuid NOT NULL REFERENCES public.pdv_operators(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pdv_waiter_sessions_operator_idx
  ON public.pdv_waiter_sessions (operator_id, expires_at);
ALTER TABLE public.pdv_waiter_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pdv_waiter_sessions FROM anon, authenticated;

-- Desativar, trocar papel ou trocar PIN derruba as sessões do garçom.
CREATE OR REPLACE FUNCTION public.pdv_waiter_revoke_on_operator_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.active IS DISTINCT FROM OLD.active
     OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.pin_hash IS DISTINCT FROM OLD.pin_hash THEN
    UPDATE public.pdv_waiter_sessions
       SET revoked_at = now()
     WHERE operator_id = NEW.id AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS pdv_waiter_revoke_on_operator_change
  ON public.pdv_operators;
CREATE TRIGGER pdv_waiter_revoke_on_operator_change
  AFTER UPDATE ON public.pdv_operators
  FOR EACH ROW
  EXECUTE FUNCTION public.pdv_waiter_revoke_on_operator_change();

-- ── Fila de impressão da cozinha ────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.pdv_kitchen_print_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  tab_id uuid NOT NULL REFERENCES public.pdv_tabs(id) ON DELETE CASCADE,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'claimed', 'printed', 'failed')),
  claimed_by uuid,
  claimed_at timestamptz,
  printed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  created_by_operator_id uuid REFERENCES public.pdv_operators(id) ON DELETE SET NULL,
  created_by_operator_name text,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS pdv_kitchen_print_jobs_pending_idx
  ON public.pdv_kitchen_print_jobs (store_id, status, created_at);
ALTER TABLE public.pdv_kitchen_print_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pdv_kitchen_print_jobs FROM anon, authenticated;

DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime'
       AND schemaname = 'public'
       AND tablename = 'pdv_kitchen_print_jobs'
  ) THEN
    ALTER PUBLICATION supabase_realtime
      ADD TABLE public.pdv_kitchen_print_jobs;
  END IF;
END;
$do$;

-- ── Helpers internos ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.pdv_waiter_token_hash(_token text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'extensions'
AS $function$
  SELECT encode(extensions.digest(COALESCE(_token, ''), 'sha256'), 'hex');
$function$;

CREATE OR REPLACE FUNCTION public.pdv_waiter_session(_token text)
RETURNS TABLE (
  session_id uuid,
  store_id uuid,
  operator_id uuid,
  operator_name text,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  RETURN QUERY
  SELECT s.id, s.store_id, s.operator_id, o.name, s.expires_at
    FROM public.pdv_waiter_sessions s
    JOIN public.pdv_operators o ON o.id = s.operator_id
   WHERE s.token_hash = public.pdv_waiter_token_hash(_token)
     AND s.revoked_at IS NULL
     AND s.expires_at > now()
     AND o.active = true
     AND o.role = 'garcom'
     AND o.store_id = s.store_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'waiter_session_invalid: sessão do garçom inválida ou expirada; entre de novo com o PIN';
  END IF;
  UPDATE public.pdv_waiter_sessions
     SET last_seen_at = now()
   WHERE token_hash = public.pdv_waiter_token_hash(_token);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_service_fee_config(_store_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT jsonb_build_object(
    'enabled', COALESCE((s.settings->'pdv_service_fee'->>'enabled')::boolean, false),
    'percent', LEAST(30, GREATEST(0,
      COALESCE(NULLIF(s.settings->'pdv_service_fee'->>'percent', '')::numeric, 10)))
  )
  FROM public.stores s
  WHERE s.id = _store_id;
$function$;

-- ── Login do garçom: link da loja (slug ou id) + PIN ────────────────
CREATE OR REPLACE FUNCTION public.pdv_waiter_login(_store_key text, _pin text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _store record;
  _operator record;
  _lock integer;
  _fail jsonb;
  _token text;
  _expires timestamptz := now() + interval '8 hours';
BEGIN
  SELECT id, name, slug INTO _store
    FROM public.stores
   WHERE status = 'ativo'
     AND (slug = lower(btrim(COALESCE(_store_key, '')))
          OR id::text = btrim(COALESCE(_store_key, '')))
   LIMIT 1;
  IF _store.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'store_not_found');
  END IF;

  _lock := COALESCE(public.pdv_pin_lock_seconds(_store.id, 'waiter'), 0);
  IF _lock > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pin_locked',
                              'retry_after_seconds', _lock);
  END IF;
  IF _pin IS NULL OR _pin !~ '^[0-9]{4,8}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_pin');
  END IF;

  SELECT id, name INTO _operator
    FROM public.pdv_operators
   WHERE store_id = _store.id
     AND active = true
     AND role = 'garcom'
     AND pin_hash = extensions.crypt(_pin, pin_hash)
   ORDER BY created_at ASC, id ASC
   LIMIT 1;

  IF _operator.id IS NULL THEN
    _fail := public.pdv_pin_register_fail(_store.id, 'waiter');
    IF COALESCE((_fail->>'locked')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_locked',
                                'retry_after_seconds',
                                (_fail->>'retry_after_seconds')::integer);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch',
                              'attempts_remaining',
                              (_fail->>'attempts_remaining')::integer);
  END IF;

  PERFORM public.pdv_pin_register_success(_store.id, 'waiter');
  _token := encode(extensions.gen_random_bytes(32), 'hex');
  INSERT INTO public.pdv_waiter_sessions
    (store_id, operator_id, token_hash, expires_at)
  VALUES
    (_store.id, _operator.id, public.pdv_waiter_token_hash(_token), _expires);

  RETURN jsonb_build_object(
    'ok', true,
    'token', _token,
    'expires_at', _expires,
    'store_id', _store.id,
    'store_name', _store.name,
    'operator_id', _operator.id,
    'operator_name', _operator.name
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_waiter_logout(_token text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
  UPDATE public.pdv_waiter_sessions
     SET revoked_at = now()
   WHERE token_hash = public.pdv_waiter_token_hash(_token)
     AND revoked_at IS NULL;
$function$;

-- ── Snapshot enxuto do garçom ───────────────────────────────────────
-- Mesas, comandas abertas com itens, catálogo simples disponível e
-- adicionais. Sem caixa, sem relatório, sem fechamento. O total da
-- própria comanda vai junto para ele conferir com o cliente.
CREATE OR REPLACE FUNCTION public.pdv_waiter_snapshot(_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _session record;
  _store record;
BEGIN
  SELECT * INTO _session FROM public.pdv_waiter_session(_token);
  SELECT id, name INTO _store FROM public.stores WHERE id = _session.store_id;

  RETURN jsonb_build_object(
    'store', jsonb_build_object('id', _store.id, 'name', _store.name),
    'operator', jsonb_build_object(
      'id', _session.operator_id, 'name', _session.operator_name),
    'expires_at', _session.expires_at,
    'service_fee', public.pdv_service_fee_config(_session.store_id),
    'tables', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', t.id, 'label', t.label, 'seats', t.seats,
        'status', t.status, 'sort_order', t.sort_order
      ) ORDER BY t.sort_order, t.label)
      FROM public.pdv_tables t
      WHERE t.store_id = _session.store_id
    ), '[]'::jsonb),
    'tabs', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', tab.id, 'table_id', tab.table_id, 'code', tab.code,
        'customer_name', tab.customer_name, 'opened_at', tab.opened_at,
        'opened_by_operator_name', tab.opened_by_operator_name,
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', i.id, 'product_id', i.product_id, 'name', i.name,
            'quantity', i.quantity, 'unit_price', i.unit_price,
            'addons', COALESCE(i.addons, '[]'::jsonb),
            'observations', i.observations,
            'operator_id', i.operator_id,
            'operator_name', i.operator_name,
            'sent_to_kitchen_at', i.sent_to_kitchen_at,
            'created_at', i.created_at
          ) ORDER BY i.created_at)
          FROM public.pdv_tab_items i
          WHERE i.tab_id = tab.id
        ), '[]'::jsonb)
      ) ORDER BY tab.opened_at)
      FROM public.pdv_tabs tab
      WHERE tab.store_id = _session.store_id AND tab.status = 'open'
    ), '[]'::jsonb),
    'products', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name,
        'price', CASE
          WHEN COALESCE(p.promo_active, false)
               AND p.promo_price IS NOT NULL AND p.promo_price > 0
               AND (p.promo_starts_at IS NULL OR p.promo_starts_at <= now())
               AND (p.promo_ends_at IS NULL OR p.promo_ends_at >= now())
          THEN LEAST(p.price, p.promo_price)
          ELSE p.price END,
        'printer_target', p.printer_target,
        'sort_order', COALESCE(p.pdv_sort_order, p.sort_order, 0)
      ) ORDER BY COALESCE(p.pdv_sort_order, p.sort_order, 0), p.name)
      FROM public.products p
      WHERE p.store_id = _session.store_id
        AND COALESCE(p.is_available, true) = true
        AND COALESCE(p.metadata->>'out_of_stock', '') <> 'true'
        AND COALESCE(p.sold_by_weight, false) = false
        AND COALESCE(p.pdv_product_type, '') NOT IN ('combo', 'apparel')
        AND NOT EXISTS (
          SELECT 1 FROM public.product_variants v
           WHERE v.product_id = p.id AND v.active
        )
    ), '[]'::jsonb),
    'addon_groups', COALESCE((
      SELECT jsonb_agg(DISTINCT jsonb_build_object(
        'id', g.id, 'product_id', link.product_id, 'name', g.name,
        'min_select', g.min_select, 'max_select', g.max_select,
        'sort_order', g.sort_order,
        'price_replaces_base', COALESCE(g.price_replaces_base, false),
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', ai.id, 'group_id', ai.group_id, 'name', ai.name,
            'price', ai.price, 'sort_order', ai.sort_order
          ) ORDER BY ai.sort_order, ai.name)
          FROM public.addon_items ai
          WHERE ai.group_id = g.id
        ), '[]'::jsonb)
      ))
      FROM (
        SELECT product_id, id AS group_id
          FROM public.addon_groups
         WHERE product_id IS NOT NULL
        UNION
        SELECT product_id, addon_group_id AS group_id
          FROM public.product_addon_groups
      ) link
      JOIN public.addon_groups g ON g.id = link.group_id
      JOIN public.products p ON p.id = link.product_id
      WHERE p.store_id = _session.store_id
    ), '[]'::jsonb)
  );
END;
$function$;

-- ── Abrir comanda como garçom ───────────────────────────────────────
CREATE OR REPLACE FUNCTION public.pdv_waiter_open_tab(
  _token text,
  _table_id uuid,
  _customer_name text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _session record;
  _tab_id uuid;
  _table_status text;
BEGIN
  SELECT * INTO _session FROM public.pdv_waiter_session(_token);
  PERFORM public.pdv_assert_store_can_sell(_session.store_id);
  IF _table_id IS NULL THEN
    RAISE EXCEPTION 'table_required: escolha a mesa';
  END IF;
  SELECT status INTO _table_status
    FROM public.pdv_tables
   WHERE id = _table_id AND store_id = _session.store_id
   FOR UPDATE;
  IF _table_status IS NULL THEN
    RAISE EXCEPTION 'table_not_found';
  END IF;
  IF _table_status <> 'free' THEN
    RAISE EXCEPTION 'table_not_free: mesa já ocupada';
  END IF;
  UPDATE public.pdv_tables
     SET status = 'occupied', opened_at = now(),
         opened_by = NULL, updated_at = now()
   WHERE id = _table_id;
  INSERT INTO public.pdv_tabs (
    store_id, table_id, customer_name, opened_by,
    opened_by_operator_id, opened_by_operator_name
  ) VALUES (
    _session.store_id, _table_id,
    NULLIF(left(btrim(COALESCE(_customer_name, '')), 120), ''),
    NULL, _session.operator_id, _session.operator_name
  ) RETURNING id INTO _tab_id;
  RETURN _tab_id;
END;
$function$;

-- ── Lançar e enviar itens (lote atômico e idempotente) ──────────────
CREATE OR REPLACE FUNCTION public.pdv_waiter_add_items(
  _token text,
  _tab_id uuid,
  _items jsonb,
  _send_key text
)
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
      jsonb_build_object('source', 'waiter'),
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
    INSERT INTO public.pdv_kitchen_print_jobs (
      store_id, tab_id, payload, created_by_operator_id,
      created_by_operator_name, idempotency_key
    ) VALUES (
      _session.store_id, _tab_id,
      jsonb_build_object(
        'kind', 'waiter_items',
        'table_label', _table_label,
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
$function$;

-- ── Cancelar item como garçom ───────────────────────────────────────
-- Antes do envio: só quem lançou. Já enviado: PIN do gerente + aviso
-- impresso de cancelamento para a cozinha.
CREATE OR REPLACE FUNCTION public.pdv_waiter_remove_item(
  _token text,
  _item_id uuid,
  _manager_pin text DEFAULT NULL
)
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
         t.table_id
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
      detail, reference_id, created_by
    ) VALUES (
      _session.store_id, 'item_comanda_cancelado',
      _session.operator_id, _session.operator_name,
      NULLIF(_verify->>'operator_id', '')::uuid,
      _verify->>'operator_name',
      _row.quantity * _row.unit_price,
      left(format('%s · %s · item já enviado à cozinha cancelado pelo garçom',
                  COALESCE(_table_label, 'Comanda'), _row.name), 500),
      _row.tab_id, NULL
    );
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

-- ── Fila da cozinha no caixa ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.pdv_claim_kitchen_print_job(_store_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE _job record;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  UPDATE public.pdv_kitchen_print_jobs
     SET status = 'pending', claimed_by = NULL, claimed_at = NULL
   WHERE store_id = _store_id
     AND status = 'claimed'
     AND claimed_at < now() - interval '2 minutes';
  SELECT * INTO _job
    FROM public.pdv_kitchen_print_jobs
   WHERE store_id = _store_id AND status = 'pending'
   ORDER BY created_at ASC
   FOR UPDATE SKIP LOCKED
   LIMIT 1;
  IF _job.id IS NULL THEN RETURN NULL; END IF;
  UPDATE public.pdv_kitchen_print_jobs
     SET status = 'claimed', claimed_by = auth.uid(),
         claimed_at = now(), attempts = attempts + 1
   WHERE id = _job.id;
  RETURN jsonb_build_object(
    'id', _job.id, 'tab_id', _job.tab_id, 'payload', _job.payload,
    'created_at', _job.created_at, 'attempts', _job.attempts + 1);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_finish_kitchen_print_job(
  _job_id uuid,
  _printed boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE _store uuid;
BEGIN
  SELECT store_id INTO _store
    FROM public.pdv_kitchen_print_jobs WHERE id = _job_id;
  IF _store IS NULL THEN RAISE EXCEPTION 'job_not_found'; END IF;
  PERFORM public.pdv_assert_store_owner(_store);
  UPDATE public.pdv_kitchen_print_jobs
     SET status = CASE WHEN _printed THEN 'printed' ELSE 'pending' END,
         printed_at = CASE WHEN _printed THEN now() ELSE printed_at END,
         claimed_by = NULL, claimed_at = NULL
   WHERE id = _job_id AND status = 'claimed';
END;
$function$;

-- ── Taxa de serviço: gerente configura ──────────────────────────────
CREATE OR REPLACE FUNCTION public.pdv_set_service_fee(
  _store_id uuid,
  _enabled boolean,
  _percent numeric,
  _manager_pin text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _verify jsonb;
  _has_manager boolean;
  _percent numeric := LEAST(30, GREATEST(0, COALESCE(_percent, 10)));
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
  UPDATE public.stores
     SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object(
       'pdv_service_fee', jsonb_build_object(
         'enabled', COALESCE(_enabled, false), 'percent', _percent))
   WHERE id = _store_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, detail, created_by
  ) VALUES (
    _store_id, 'taxa_servico_alterada', NULL, NULL,
    NULLIF(_verify->>'operator_id', '')::uuid,
    _verify->>'operator_name',
    format('Taxa de serviço %s · %s%%',
           CASE WHEN COALESCE(_enabled, false) THEN 'ligada' ELSE 'desligada' END,
           trim(to_char(_percent, 'FM999990.00'))),
    auth.uid()
  );
  RETURN public.pdv_service_fee_config(_store_id);
END;
$function$;

-- ── Operador: papel garçom nas RPCs existentes ──────────────────────
-- pdv_upsert_operator_secure e pdv_upsert_operator são recriadas a
-- partir da definição viva capturada em 22/12/2026, trocando só a
-- lista de papéis e a regra do último gerente (sair de gerente para
-- qualquer outro papel). O restante é idêntico.
DO $do$
DECLARE
  _def text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO _def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'pdv_upsert_operator_secure';
  _def := replace(_def,
    '_role NOT IN (''gerente'', ''operador'')',
    '_role NOT IN (''gerente'', ''operador'', ''garcom'')');
  _def := replace(_def,
    'IF _id IS NOT NULL AND _final_role = ''operador'' AND _old_role = ''gerente''',
    'IF _id IS NOT NULL AND _final_role <> ''gerente'' AND _old_role = ''gerente''');
  EXECUTE _def;

  SELECT pg_get_functiondef(p.oid) INTO _def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'pdv_upsert_operator';
  _def := replace(_def,
    '_role NOT IN (''gerente'', ''operador'')',
    '_role NOT IN (''gerente'', ''operador'', ''garcom'')');
  _def := replace(_def,
    'IF _role = ''operador'' THEN',
    'IF _role IS NOT NULL AND _role <> ''gerente'' THEN');
  EXECUTE _def;
END;
$do$;

-- PIN de garçom não entra no PDV do caixa.
DO $do$
DECLARE _def text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO _def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'pdv_verify_operator_pin';
  _def := replace(_def,
    'PERFORM public.pdv_pin_register_success(_store_id, ''operator'');',
    'IF _row.role = ''garcom'' THEN
       RETURN jsonb_build_object(''ok'', false, ''error'', ''waiter_role'');
     END IF;
     PERFORM public.pdv_pin_register_success(_store_id, ''operator'');');
  EXECUTE _def;
END;
$do$;

-- ── Remover item no caixa: enviado pede PIN do gerente ──────────────
DROP FUNCTION IF EXISTS public.pdv_remove_tab_item(uuid);
CREATE OR REPLACE FUNCTION public.pdv_remove_tab_item(
  _item_id uuid,
  _manager_pin text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _store uuid;
  _status text;
  _row record;
  _verify jsonb;
  _table_label text;
BEGIN
  SELECT i.*, t.store_id, t.status AS tab_status,
         t.customer_name, t.table_id
    INTO _row
    FROM public.pdv_tab_items i
    JOIN public.pdv_tabs t ON t.id = i.tab_id
   WHERE i.id = _item_id;
  IF _row.id IS NULL THEN RAISE EXCEPTION 'item_not_found'; END IF;
  _store := _row.store_id;
  PERFORM public.pdv_assert_store_owner(_store);
  IF _row.tab_status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open: a comanda já foi fechada; o item faz parte do histórico da venda';
  END IF;
  IF _row.sent_to_kitchen_at IS NOT NULL
     AND COALESCE(auth.role(), '') <> 'service_role' THEN
    IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
      RAISE EXCEPTION 'manager_pin_required: item já enviado à cozinha pede PIN do gerente';
    END IF;
    _verify := public.pdv_verify_manager_pin(_store, btrim(_manager_pin));
    IF NOT COALESCE((_verify->>'ok')::boolean, false) THEN
      RAISE EXCEPTION 'manager_pin_invalid: PIN do gerente incorreto';
    END IF;
  END IF;
  DELETE FROM public.pdv_tab_items WHERE id = _item_id;
  IF _row.sent_to_kitchen_at IS NOT NULL THEN
    SELECT label INTO _table_label
      FROM public.pdv_tables WHERE id = _row.table_id;
    INSERT INTO public.pdv_kitchen_print_jobs (
      store_id, tab_id, payload, idempotency_key
    ) VALUES (
      _store, _row.tab_id,
      jsonb_build_object(
        'kind', 'waiter_cancel',
        'table_label', _table_label,
        'customer_name', _row.customer_name,
        'operator_name', _row.operator_name,
        'items', jsonb_build_array(jsonb_build_object(
          'id', _row.id, 'name', _row.name,
          'quantity', _row.quantity,
          'addons', COALESCE(_row.addons, '[]'::jsonb),
          'observations', _row.observations))
      ),
      'cancel:' || _item_id::text
    ) ON CONFLICT (store_id, idempotency_key) DO NOTHING;
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, operator_id, operator_name,
      authorized_by_operator_id, authorized_by_name, amount,
      detail, reference_id, created_by
    ) VALUES (
      _store, 'item_comanda_cancelado',
      _row.operator_id, _row.operator_name,
      NULLIF(_verify->>'operator_id', '')::uuid,
      _verify->>'operator_name',
      _row.quantity * _row.unit_price,
      left(format('%s · %s · item já enviado à cozinha cancelado no caixa',
                  COALESCE(_table_label, 'Comanda'), _row.name), 500),
      _row.tab_id, auth.uid()
    );
  END IF;
END;
$function$;

-- ── Fechamento com taxa de serviço ──────────────────────────────────
-- Recria pdv_close_tab_core_boutique a partir da definição viva,
-- trocando só: cálculo da taxa, total, metadata do pedido e o
-- desconto não passar do subtotal. Sem taxa ligada, idêntico.
DO $do$
DECLARE _def text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO _def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'pdv_close_tab_core_boutique';
  _def := replace(_def,
    '_cash_assert jsonb;',
    '_cash_assert jsonb;
  _service_fee_cfg jsonb;
  _service_fee numeric := 0;');
  _def := replace(_def,
    '_total := GREATEST(_subtotal - _discount, 0);',
    '_service_fee_cfg := public.pdv_service_fee_config(_store);
  IF COALESCE((_service_fee_cfg->>''enabled'')::boolean, false) THEN
    _service_fee := ROUND(
      GREATEST(_subtotal - _discount, 0)
      * COALESCE((_service_fee_cfg->>''percent'')::numeric, 0) / 100, 2);
  END IF;
  _total := GREATEST(_subtotal - _discount, 0) + _service_fee;');
  _def := replace(_def,
    'CASE WHEN _customer_name IS NOT NULL
         THEN jsonb_build_object(''customer_name'', left(_customer_name, 120))
         ELSE NULL END',
    'jsonb_strip_nulls(jsonb_build_object(
       ''customer_name'',
         CASE WHEN _customer_name IS NOT NULL
              THEN left(_customer_name, 120) END,
       ''service_fee'',
         CASE WHEN _service_fee > 0 THEN _service_fee END,
       ''service_fee_percent'',
         CASE WHEN _service_fee > 0
              THEN (_service_fee_cfg->>''percent'')::numeric END))');
  EXECUTE _def;
END;
$do$;

-- ── Grants ──────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.pdv_waiter_token_hash(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.pdv_waiter_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.pdv_service_fee_config(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdv_waiter_login(text, text)
  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_waiter_logout(text)
  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_waiter_snapshot(text)
  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_waiter_open_tab(text, uuid, text)
  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_waiter_add_items(text, uuid, jsonb, text)
  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_waiter_remove_item(text, uuid, text)
  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_claim_kitchen_print_job(uuid)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_finish_kitchen_print_job(uuid, boolean)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_set_service_fee(uuid, boolean, numeric, text)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_remove_tab_item(uuid, text)
  TO authenticated;
