-- Comanda por nome do cliente no modo garçom (22/12/2026)
-- Restaurante que não organiza por mesa abre "Comanda no nome" sem
-- inventar número de mesa. Nome obrigatório, código curto automático
-- único entre comandas abertas, abertura idempotente (toque duplo ou
-- retry não cria duas comandas), edição de nome pelo garçom só na
-- comanda que ele abriu e via da cozinha com cabeçalho da comanda.
-- Fechamento, lançamento e cancelamento não mudam.

-- ── Idempotência da abertura ────────────────────────────────────────
ALTER TABLE public.pdv_tabs
  ADD COLUMN IF NOT EXISTS open_idempotency_key text;

CREATE UNIQUE INDEX IF NOT EXISTS pdv_tabs_open_idempotency_uidx
  ON public.pdv_tabs (store_id, open_idempotency_key)
  WHERE open_idempotency_key IS NOT NULL;

-- Código único entre comandas abertas da loja (já existia no banco
-- vivo; IF NOT EXISTS mantém a migration reaplicável).
CREATE UNIQUE INDEX IF NOT EXISTS pdv_tabs_store_code_open_uniq
  ON public.pdv_tabs (store_id, code)
  WHERE status = 'open' AND code IS NOT NULL;

-- ── Código curto automático (3 dígitos, livre entre abertas) ───────
CREATE OR REPLACE FUNCTION public.pdv_next_tab_code(_store_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _code text;
  _try integer;
BEGIN
  FOR _try IN 1..40 LOOP
    _code := (100 + floor(random() * 900))::integer::text;
    IF NOT EXISTS (
      SELECT 1 FROM public.pdv_tabs
       WHERE store_id = _store_id AND status = 'open' AND code = _code
    ) THEN
      RETURN _code;
    END IF;
  END LOOP;
  SELECT candidate::text INTO _code
    FROM generate_series(100, 999) AS candidate
   WHERE NOT EXISTS (
     SELECT 1 FROM public.pdv_tabs
      WHERE store_id = _store_id AND status = 'open'
        AND code = candidate::text
   )
   ORDER BY candidate
   LIMIT 1;
  IF _code IS NULL THEN
    RAISE EXCEPTION 'tab_code_exhausted: sem código curto livre entre as comandas abertas';
  END IF;
  RETURN _code;
END;
$function$;

-- ── Abrir comanda no nome como garçom ───────────────────────────────
CREATE OR REPLACE FUNCTION public.pdv_waiter_open_named_tab(
  _token text,
  _customer_name text,
  _idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _session record;
  _name text := left(btrim(COALESCE(_customer_name, '')), 120);
  _key text := btrim(COALESCE(_idempotency_key, ''));
  _existing record;
  _code text;
  _tab_id uuid;
  _try integer;
BEGIN
  SELECT * INTO _session FROM public.pdv_waiter_session(_token);
  PERFORM public.pdv_assert_store_can_sell(_session.store_id);
  IF length(_name) < 2 THEN
    RAISE EXCEPTION 'customer_name_required: informe o nome do cliente';
  END IF;
  IF length(_key) < 8 THEN
    RAISE EXCEPTION 'idempotency_key_required';
  END IF;

  SELECT id, code, customer_name INTO _existing
    FROM public.pdv_tabs
   WHERE store_id = _session.store_id
     AND open_idempotency_key = _key;
  IF _existing.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true, 'tab_id', _existing.id, 'code', _existing.code,
      'customer_name', _existing.customer_name, 'replayed', true);
  END IF;

  FOR _try IN 1..20 LOOP
    _code := public.pdv_next_tab_code(_session.store_id);
    BEGIN
      INSERT INTO public.pdv_tabs (
        store_id, table_id, code, customer_name, opened_by,
        opened_by_operator_id, opened_by_operator_name,
        open_idempotency_key
      ) VALUES (
        _session.store_id, NULL, _code, _name, NULL,
        _session.operator_id, _session.operator_name, _key
      ) RETURNING id INTO _tab_id;
      RETURN jsonb_build_object(
        'ok', true, 'tab_id', _tab_id, 'code', _code,
        'customer_name', _name, 'replayed', false);
    EXCEPTION WHEN unique_violation THEN
      -- Corrida: ou a mesma abertura chegou duas vezes (devolve a
      -- comanda já criada) ou o código foi tomado (tenta outro).
      SELECT id, code, customer_name INTO _existing
        FROM public.pdv_tabs
       WHERE store_id = _session.store_id
         AND open_idempotency_key = _key;
      IF _existing.id IS NOT NULL THEN
        RETURN jsonb_build_object(
          'ok', true, 'tab_id', _existing.id, 'code', _existing.code,
          'customer_name', _existing.customer_name, 'replayed', true);
      END IF;
    END;
  END LOOP;
  RAISE EXCEPTION 'tab_code_exhausted: sem código curto livre entre as comandas abertas';
END;
$function$;

-- ── Editar nome pelo garçom: só quem abriu, comanda aberta ─────────
CREATE OR REPLACE FUNCTION public.pdv_waiter_set_tab_customer_name(
  _token text,
  _tab_id uuid,
  _customer_name text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _session record;
  _tab record;
  _name text := left(btrim(COALESCE(_customer_name, '')), 120);
BEGIN
  SELECT * INTO _session FROM public.pdv_waiter_session(_token);
  IF length(_name) < 2 THEN
    RAISE EXCEPTION 'customer_name_required: informe o nome do cliente';
  END IF;
  SELECT store_id, status, opened_by_operator_id INTO _tab
    FROM public.pdv_tabs
   WHERE id = _tab_id
   FOR UPDATE;
  IF _tab.store_id IS NULL OR _tab.store_id <> _session.store_id THEN
    RAISE EXCEPTION 'tab_not_found';
  END IF;
  IF _tab.status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open';
  END IF;
  IF _tab.opened_by_operator_id IS DISTINCT FROM _session.operator_id THEN
    RAISE EXCEPTION 'forbidden: só quem abriu a comanda edita o nome';
  END IF;
  UPDATE public.pdv_tabs
     SET customer_name = _name, updated_at = now()
   WHERE id = _tab_id;
END;
$function$;

-- ── Caixa: comanda no nome exige nome e ganha código automático ────
-- Recria pdv_open_tab a partir da definição viva capturada em
-- 22/12/2026, trocando só o caminho sem mesa: nome obrigatório,
-- código digitado continua valendo (comanda de papel numerada) e,
-- sem código digitado, o servidor gera o código curto. O caminho
-- com mesa fica idêntico.
CREATE OR REPLACE FUNCTION public.pdv_open_tab(
  _store_id uuid,
  _table_id uuid DEFAULT NULL,
  _code text DEFAULT NULL,
  _customer_name text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _tab_id uuid;
  _tstatus text;
  _name text := NULLIF(left(btrim(COALESCE(_customer_name, '')), 120), '');
  _typed_code text := NULLIF(left(btrim(COALESCE(_code, '')), 40), '');
  _final_code text;
  _try integer;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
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
    INSERT INTO public.pdv_tabs (store_id, table_id, code, customer_name, opened_by)
    VALUES (_store_id, _table_id, _typed_code, _name, auth.uid())
    RETURNING id INTO _tab_id;
    RETURN _tab_id;
  END IF;

  IF _name IS NULL OR length(_name) < 2 THEN
    RAISE EXCEPTION 'customer_name_required: informe o nome do cliente';
  END IF;
  IF _typed_code IS NOT NULL THEN
    BEGIN
      INSERT INTO public.pdv_tabs (store_id, table_id, code, customer_name, opened_by)
      VALUES (_store_id, NULL, _typed_code, _name, auth.uid())
      RETURNING id INTO _tab_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'tab_code_in_use: já tem comanda aberta com esse código';
    END;
    RETURN _tab_id;
  END IF;
  FOR _try IN 1..20 LOOP
    _final_code := public.pdv_next_tab_code(_store_id);
    BEGIN
      INSERT INTO public.pdv_tabs (store_id, table_id, code, customer_name, opened_by)
      VALUES (_store_id, NULL, _final_code, _name, auth.uid())
      RETURNING id INTO _tab_id;
      RETURN _tab_id;
    EXCEPTION WHEN unique_violation THEN
      NULL; -- código tomado na corrida: tenta outro
    END;
  END LOOP;
  RAISE EXCEPTION 'tab_code_exhausted: sem código curto livre entre as comandas abertas';
END;
$function$;

-- ── Snapshot do garçom: quem abriu (id) para editar nome ───────────
-- Via da cozinha: payload ganha tab_code e tab_kind para o
-- cabeçalho sair "COMANDA João · #042" ou "MESA 5 · João".
-- Trocas cirúrgicas sobre as definições vivas, com trava: se o
-- trecho esperado não existir, a migration para em vez de fingir.
DO $do$
DECLARE
  _def text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO _def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'pdv_waiter_snapshot';
  IF position('''opened_by_operator_name'', tab.opened_by_operator_name,' IN _def) = 0 THEN
    RAISE EXCEPTION 'pdv_waiter_snapshot: trecho esperado não encontrado';
  END IF;
  IF position('opened_by_operator_id' IN _def) = 0 THEN
    _def := replace(_def,
      '''opened_by_operator_name'', tab.opened_by_operator_name,',
      '''opened_by_operator_id'', tab.opened_by_operator_id,'
      || E'\n        ''opened_by_operator_name'', tab.opened_by_operator_name,');
    EXECUTE _def;
  END IF;

  SELECT pg_get_functiondef(p.oid) INTO _def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'pdv_waiter_add_items';
  IF position('''table_label'', _table_label,' IN _def) = 0 THEN
    RAISE EXCEPTION 'pdv_waiter_add_items: trecho esperado não encontrado';
  END IF;
  IF position('tab_code' IN _def) = 0 THEN
    _def := replace(_def,
      '''table_label'', _table_label,',
      '''table_label'', _table_label,'
      || E'\n        ''tab_code'', _tab.code,'
      || E'\n        ''tab_kind'', CASE WHEN _tab.table_id IS NULL THEN ''nome'' ELSE ''mesa'' END,');
    EXECUTE _def;
  END IF;

  SELECT pg_get_functiondef(p.oid) INTO _def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'pdv_waiter_remove_item';
  IF position(E't.customer_name,\n         t.table_id' IN _def) = 0
     OR position('''table_label'', _table_label,' IN _def) = 0 THEN
    RAISE EXCEPTION 'pdv_waiter_remove_item: trecho esperado não encontrado';
  END IF;
  IF position('tab_code' IN _def) = 0 THEN
    _def := replace(_def,
      E't.customer_name,\n         t.table_id',
      E't.customer_name,\n         t.table_id, t.code');
    _def := replace(_def,
      '''table_label'', _table_label,',
      '''table_label'', _table_label,'
      || E'\n        ''tab_code'', _row.code,'
      || E'\n        ''tab_kind'', CASE WHEN _row.table_id IS NULL THEN ''nome'' ELSE ''mesa'' END,');
    EXECUTE _def;
  END IF;

  SELECT pg_get_functiondef(p.oid) INTO _def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'pdv_remove_tab_item';
  IF position('t.customer_name, t.table_id' IN _def) = 0
     OR position('''table_label'', _table_label,' IN _def) = 0 THEN
    RAISE EXCEPTION 'pdv_remove_tab_item: trecho esperado não encontrado';
  END IF;
  IF position('tab_code' IN _def) = 0 THEN
    _def := replace(_def,
      't.customer_name, t.table_id',
      't.customer_name, t.table_id, t.code');
    _def := replace(_def,
      '''table_label'', _table_label,',
      '''table_label'', _table_label,'
      || E'\n        ''tab_code'', _row.code,'
      || E'\n        ''tab_kind'', CASE WHEN _row.table_id IS NULL THEN ''nome'' ELSE ''mesa'' END,');
    EXECUTE _def;
  END IF;
END;
$do$;

-- ── Grants ──────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.pdv_next_tab_code(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdv_waiter_open_named_tab(text, text, text)
  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_waiter_set_tab_customer_name(text, uuid, text)
  TO anon, authenticated;
