-- =====================================================================
-- PDV Boutique — correções do E2E de 20/12/2026 (itens 1–7)
--
-- NÃO APLICADA por este arquivo. Aplicação é palavra separada, com
-- ensaio com rollback. O front que acompanha funciona antes dela:
-- - item 1 (baixa dobrada) é correção só de front e vale já;
-- - troca/devolução e ajuste de variante chamam RPCs novas: sem a
--   migration a tela diz "aguarda a atualização do banco" e NÃO cai
--   na RPC antiga (que creditava o valor cheio sem repor estoque);
-- - variante no histórico/carrinho lê o snapshot do metadata, então
--   venda antiga já mostra tamanho/cor; SKU entra nas vendas novas.
--
-- Causas raiz que esta migration fecha no servidor:
-- 1. Baixa: pdv_finalize_sale já baixava a variante dentro da
--    transação e o front baixava de novo (corrigido no front). Aqui
--    a baixa ganha claim único por linha (idempotency_key), saldo
--    antes/depois e Auditoria com variante/SKU — retry/sync/clique
--    duplo não baixa 2x nem some sem rastro. Cancelamento passa a
--    repor a variante (antes só product_stock era reposto).
-- 2. Troca: a venda gravava a variante só em
--    order_items.metadata.apparel_variant_id, mas a devolução lia
--    order_items.variant_id (sempre NULL) -> "Sem variante", sem
--    reposição, e o vale saía pelo unit_price cheio ignorando o
--    desconto pago. Trigger preenche variant_id + snapshot
--    (tamanho/cor/SKU) em toda linha nova e backfill nas antigas;
--    apparel_return_items é atômica, idempotente, com PIN de
--    gerente, valor pago rateado, teto do já devolvido, troca por
--    outra variante com diferença, vale com código/validade/saldo
--    e Auditoria completa (sem PIN no registro).
-- 3. Estoque: product_variants ganha min_stock_qty (alerta) e o
--    ajuste de variante exige PIN de gerente + Auditoria.
-- 4. Variante visível: snapshot no metadata + variant_id (acima);
--    número da venda já existe (orders.order_number) — o front é
--    que não mostrava; aqui só o backfill de PDV sem número.
-- 6. Segmento: RPC de 20261220120000 já troca categoria junto; o
--    defeito era front (sem timeout/confirmação/cache velho).
--    Nada muda aqui.
-- 7. SKU único por loja: validação nas RPCs de criação + trigger
--    de guarda em product_variants (front também valida antes).
--
-- Depende de: 20261112090000 (apparel), 20261218160000
-- (apparel_decrement_sale_internal), 20261219140000
-- (pdv_audit_events), 20261218130000 (pdv_verify_manager_pin),
-- 20261220120000 (seletor de segmento) — já aplicadas.
-- Anon sem execução em tudo que nasce aqui.
--
-- Rollback: restaurar apparel_adjust_stock /
-- apparel_decrement_sale_internal / apparel_list_credits /
-- apparel_apply_credit / apparel_create_product_with_variants dos
-- corpos anteriores (20261112090000 e 20261218160000); DROP das
-- RPCs/triggers/tabelas novas; colunas novas podem ficar (leituras
-- antigas ignoram). Vale/troca já registrados não são desfeitos por
-- rollback de código.
-- =====================================================================

-- ── 0) Eventos de Auditoria da boutique ─────────────────────────────
DO $do$
DECLARE
  v_con text;
BEGIN
  FOR v_con IN
    SELECT conname
      FROM pg_constraint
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
    'troca_boutique', 'devolucao_boutique', 'vale_credito_gerado'
  ));

-- ── 1) Colunas/tabelas ──────────────────────────────────────────────
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS variant_id uuid;
DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'order_items_variant_id_fkey'
       AND conrelid = 'public.order_items'::regclass
  ) THEN
    ALTER TABLE public.order_items
      ADD CONSTRAINT order_items_variant_id_fkey
      FOREIGN KEY (variant_id) REFERENCES public.product_variants (id)
      ON DELETE SET NULL;
  END IF;
END
$do$;
CREATE INDEX IF NOT EXISTS order_items_variant_idx
  ON public.order_items (variant_id) WHERE variant_id IS NOT NULL;

ALTER TABLE public.product_variants
  ADD COLUMN IF NOT EXISTS min_stock_qty numeric NOT NULL DEFAULT 2;
ALTER TABLE public.product_variants
  DROP CONSTRAINT IF EXISTS product_variants_min_stock_qty_check;
ALTER TABLE public.product_variants
  ADD CONSTRAINT product_variants_min_stock_qty_check
  CHECK (min_stock_qty >= 0);

ALTER TABLE public.customer_credits
  ADD COLUMN IF NOT EXISTS code text;
UPDATE public.customer_credits
   SET code = 'VALE-' || upper(substr(replace(id::text, '-', ''), 1, 8))
 WHERE code IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS customer_credits_code_uniq
  ON public.customer_credits (code) WHERE code IS NOT NULL;

ALTER TABLE public.stock_movements
  ADD COLUMN IF NOT EXISTS order_item_id uuid,
  ADD COLUMN IF NOT EXISTS before_qty numeric,
  ADD COLUMN IF NOT EXISTS after_qty numeric,
  ADD COLUMN IF NOT EXISTS idempotency_key text;
CREATE UNIQUE INDEX IF NOT EXISTS stock_movements_idempotency_uniq
  ON public.stock_movements (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Devoluções/trocas registradas (teto do já devolvido + auditoria).
CREATE TABLE IF NOT EXISTS public.apparel_returns (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores (id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders (id) ON DELETE CASCADE,
  order_item_id uuid NOT NULL REFERENCES public.order_items (id) ON DELETE CASCADE,
  variant_id uuid REFERENCES public.product_variants (id) ON DELETE SET NULL,
  quantity numeric NOT NULL CHECK (quantity > 0),
  paid_unit_price numeric NOT NULL CHECK (paid_unit_price >= 0),
  amount numeric NOT NULL CHECK (amount >= 0),
  mode text NOT NULL CHECK (mode IN ('credit', 'refund', 'exchange')),
  credit_id uuid REFERENCES public.customer_credits (id) ON DELETE SET NULL,
  replacement_variant_id uuid REFERENCES public.product_variants (id) ON DELETE SET NULL,
  idempotency_key text NOT NULL,
  authorized_by_operator_id uuid,
  authorized_by_name text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT apparel_returns_pkey PRIMARY KEY (id),
  CONSTRAINT apparel_returns_idempotency_item_uniq
    UNIQUE (idempotency_key, order_item_id)
);
CREATE INDEX IF NOT EXISTS apparel_returns_item_idx
  ON public.apparel_returns (order_item_id);
CREATE INDEX IF NOT EXISTS apparel_returns_store_created_idx
  ON public.apparel_returns (store_id, created_at DESC);
ALTER TABLE public.apparel_returns ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS apparel_returns_owner_read ON public.apparel_returns;
CREATE POLICY apparel_returns_owner_read ON public.apparel_returns
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.stores s
     WHERE s.id = apparel_returns.store_id AND s.owner_id = auth.uid()
  ));

-- Resultado do gesto de troca/devolução (replay idempotente devolve
-- o mesmo resultado, sem repor/creditar de novo).
CREATE TABLE IF NOT EXISTS public.apparel_return_batches (
  idempotency_key text NOT NULL,
  store_id uuid NOT NULL REFERENCES public.stores (id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders (id) ON DELETE CASCADE,
  result jsonb NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT apparel_return_batches_pkey PRIMARY KEY (idempotency_key)
);
ALTER TABLE public.apparel_return_batches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS apparel_return_batches_owner_read
  ON public.apparel_return_batches;
CREATE POLICY apparel_return_batches_owner_read
  ON public.apparel_return_batches
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.stores s
     WHERE s.id = apparel_return_batches.store_id AND s.owner_id = auth.uid()
  ));

-- ── 2) Backfill variant_id + snapshot a partir do metadata ─────────
UPDATE public.order_items oi
   SET variant_id = (oi.metadata->>'apparel_variant_id')::uuid
 WHERE oi.variant_id IS NULL
   AND NULLIF(oi.metadata->>'apparel_variant_id', '') ~
       '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
   AND EXISTS (
     SELECT 1 FROM public.product_variants v
      WHERE v.id = (oi.metadata->>'apparel_variant_id')::uuid
        AND v.product_id = oi.product_id
   );

UPDATE public.order_items oi
   SET metadata = COALESCE(oi.metadata, '{}'::jsonb) || jsonb_build_object(
         'apparel_variant_id', v.id::text,
         'apparel_size', v.size,
         'apparel_color', v.color,
         'apparel_sku', v.sku)
  FROM public.product_variants v
 WHERE v.id = oi.variant_id
   AND (oi.metadata->>'apparel_sku' IS NULL
        OR oi.metadata->>'apparel_size' IS NULL
        OR oi.metadata->>'apparel_color' IS NULL);

-- Número da venda: PDV antigo sem order_number ganha sequência por
-- loja continuando do maior número já usado nela. (Conferir no
-- ensaio o trigger vivo set_order_number: se ele já numera PDV,
-- este backfill só cobre os nulos históricos.)
WITH numbered AS (
  SELECT o.id,
         COALESCE((SELECT MAX(o2.order_number) FROM public.orders o2
                    WHERE o2.store_id = o.store_id), 0)
         + row_number() OVER (PARTITION BY o.store_id
                              ORDER BY o.created_at, o.id) AS n
    FROM public.orders o
   WHERE o.order_source = 'pdv' AND o.order_number IS NULL
)
UPDATE public.orders o SET order_number = numbered.n
  FROM numbered WHERE numbered.id = o.id;

-- ── 3) Trigger: toda linha nova grava variant_id + snapshot ────────
-- Fecha a causa raiz sem reescrever pdv_finalize_sale/pdv_close_tab:
-- qualquer caminho que insira order_items com
-- metadata.apparel_variant_id (balcão, comanda, delivery) grava a
-- coluna e o snapshot tamanho/cor/SKU na mesma transação.
CREATE OR REPLACE FUNCTION public.trg_order_item_fill_variant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_variant record;
  v_variant_id uuid := NEW.variant_id;
BEGIN
  IF v_variant_id IS NULL
     AND NULLIF(NEW.metadata->>'apparel_variant_id', '') ~
         '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    v_variant_id := (NEW.metadata->>'apparel_variant_id')::uuid;
  END IF;
  IF v_variant_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT id, size, color, sku INTO v_variant
    FROM public.product_variants
   WHERE id = v_variant_id AND product_id = NEW.product_id;
  IF NOT FOUND THEN
    -- Variante de outro produto/inexistente: não grava vínculo
    -- errado (a validação da venda já recusa; aqui é só o vínculo).
    RETURN NEW;
  END IF;
  NEW.variant_id := v_variant.id;
  NEW.metadata := COALESCE(NEW.metadata, '{}'::jsonb) || jsonb_build_object(
    'apparel_variant_id', v_variant.id::text,
    'apparel_size', v_variant.size,
    'apparel_color', v_variant.color,
    'apparel_sku', v_variant.sku);
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.trg_order_item_fill_variant()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_order_item_fill_variant ON public.order_items;
CREATE TRIGGER trg_order_item_fill_variant
  BEFORE INSERT ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.trg_order_item_fill_variant();

-- ── 4) SKU único por loja (guarda em product_variants) ─────────────
CREATE OR REPLACE FUNCTION public.trg_variant_sku_unique()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_store uuid;
BEGIN
  IF NULLIF(btrim(COALESCE(NEW.sku, '')), '') IS NULL THEN
    RETURN NEW;
  END IF;
  NEW.sku := btrim(NEW.sku);
  SELECT store_id INTO v_store FROM public.products WHERE id = NEW.product_id;
  IF EXISTS (
    SELECT 1
      FROM public.product_variants v
      JOIN public.products p ON p.id = v.product_id
     WHERE p.store_id = v_store
       AND v.id <> NEW.id
       AND upper(btrim(COALESCE(v.sku, ''))) = upper(NEW.sku)
  ) THEN
    RAISE EXCEPTION 'sku_duplicado: SKU % já existe em outro modelo desta loja', NEW.sku;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.trg_variant_sku_unique()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_variant_sku_unique ON public.product_variants;
CREATE TRIGGER trg_variant_sku_unique
  BEFORE INSERT OR UPDATE OF sku ON public.product_variants
  FOR EACH ROW EXECUTE FUNCTION public.trg_variant_sku_unique();

-- ── 5) PIN de gerente (bootstrap sem gerente: dono) ────────────────
CREATE OR REPLACE FUNCTION public.apparel_assert_manager(
  _store_id uuid, _manager_pin text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_manager jsonb;
  v_name text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
     WHERE store_id = _store_id AND active AND role = 'gerente'
  ) THEN
    RETURN jsonb_build_object('operator_id', NULL, 'name', NULL);
  END IF;
  IF _manager_pin IS NULL OR btrim(_manager_pin) = '' THEN
    RAISE EXCEPTION 'manager_pin_required: esta ação exige PIN de gerente';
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
  SELECT name INTO v_name FROM public.pdv_operators
   WHERE id = NULLIF(v_manager->>'operator_id', '')::uuid;
  RETURN jsonb_build_object(
    'operator_id', NULLIF(v_manager->>'operator_id', ''),
    'name', v_name);
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_assert_manager(uuid, text)
  FROM PUBLIC, anon, authenticated;

-- Rótulo da variante para Auditoria/movimento.
CREATE OR REPLACE FUNCTION public.apparel_variant_label(_variant_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (SELECT p.name
            || CASE WHEN v.size IS NOT NULL THEN ' ' || v.size ELSE '' END
            || CASE WHEN v.color IS NOT NULL THEN ' · ' || v.color ELSE '' END
            || CASE WHEN v.sku IS NOT NULL THEN ' · SKU ' || v.sku ELSE '' END
       FROM public.product_variants v
       JOIN public.products p ON p.id = v.product_id
      WHERE v.id = _variant_id),
    'variante');
$function$;
REVOKE ALL ON FUNCTION public.apparel_variant_label(uuid)
  FROM PUBLIC, anon, authenticated;

-- ── 6) apparel_adjust_stock: claim + antes/depois + Auditoria ──────
-- Mesma assinatura. Note com prefixo de gesto (pdv_sale:, return:,
-- exchange:, cancel:) vira idempotency_key: repetir o mesmo gesto
-- devolve o saldo atual sem mexer de novo.
CREATE OR REPLACE FUNCTION public.apparel_adjust_stock(
  _variant_id uuid, _delta numeric, _reason text,
  _ref_order_id uuid DEFAULT NULL, _note text DEFAULT NULL)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _store uuid;
  _before numeric;
  _new_qty numeric;
  _key text := CASE
    WHEN _note ~ '^(pdv_sale|pdv_sale_client|return|exchange|cancel):'
      THEN _note
    ELSE NULL
  END;
BEGIN
  SELECT s.id, v.stock_qty INTO _store, _before
    FROM public.product_variants v
    JOIN public.products p ON p.id = v.product_id
    JOIN public.stores s ON s.id = p.store_id
   WHERE v.id = _variant_id
   FOR UPDATE OF v;
  IF _store IS NULL THEN RAISE EXCEPTION 'variant_not_found'; END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(_store);
  END IF;

  IF _key IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.stock_movements WHERE idempotency_key = _key
  ) THEN
    RETURN _before;
  END IF;

  IF _delta < 0 THEN
    UPDATE public.product_variants
       SET stock_qty = stock_qty + _delta, updated_at = now()
     WHERE id = _variant_id AND stock_qty + _delta >= 0
     RETURNING stock_qty INTO _new_qty;
    IF _new_qty IS NULL THEN RAISE EXCEPTION 'insufficient_stock'; END IF;
  ELSE
    UPDATE public.product_variants
       SET stock_qty = stock_qty + _delta, updated_at = now()
     WHERE id = _variant_id RETURNING stock_qty INTO _new_qty;
  END IF;

  INSERT INTO public.stock_movements
    (store_id, variant_id, delta, reason, operator_id, ref_order_id,
     note, before_qty, after_qty, idempotency_key)
  VALUES
    (_store, _variant_id, _delta, _reason, auth.uid(), _ref_order_id,
     _note, _before, _new_qty, _key);

  -- Ajuste manual via apparel_adjust_variant_stock grava o evento
  -- com o autorizador; aqui não duplica o mesmo fato.
  IF COALESCE(_note, '') LIKE 'adjust:%' THEN
    RETURN _new_qty;
  END IF;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, amount, detail, reference_id, metadata, created_by
  ) VALUES (
    _store, 'ajustar_estoque', ABS(_delta),
    format('%s: estoque %s → %s (%s)',
      public.apparel_variant_label(_variant_id),
      _before, _new_qty,
      CASE _reason
        WHEN 'sale' THEN 'baixa de venda'
        WHEN 'return' THEN 'reposição de devolução/troca'
        WHEN 'entry' THEN 'entrada'
        WHEN 'loss' THEN 'perda'
        ELSE 'ajuste manual'
      END),
    _ref_order_id,
    jsonb_build_object(
      'variant_id', _variant_id, 'delta', _delta,
      'before_qty', _before, 'after_qty', _new_qty, 'reason', _reason),
    auth.uid()
  );
  RETURN _new_qty;
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_adjust_stock(uuid, numeric, text, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_adjust_stock(uuid, numeric, text, uuid, text)
  TO authenticated, service_role;

-- ── 7) Baixa da venda: claim único + antes/depois + Auditoria ──────
-- Corpo de 20261218160000 + idempotency_key 'sale:<order_item>',
-- before/after e evento de Auditoria com variante/SKU. O claim por
-- note continua valendo para linhas baixadas antes desta migration.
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
  v_key text := 'sale:' || _order_item_id::text;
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
     WHERE m.idempotency_key = v_key
        OR (m.variant_id = _variant_id
            AND m.ref_order_id = _order_id
            AND m.reason = 'sale'
            AND m.note LIKE '%pdv_sale:' || _order_item_id::text || '%')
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
    (store_id, variant_id, delta, reason, operator_id, ref_order_id,
     note, order_item_id, before_qty, after_qty, idempotency_key)
  VALUES
    (v_store, _variant_id, -_quantity, 'sale', auth.uid(), _order_id,
     'pdv_sale:' || _order_item_id::text, _order_item_id,
     v_variant.stock_qty, v_new_qty, v_key);

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, amount, detail, reference_id, metadata, created_by
  ) VALUES (
    v_store, 'ajustar_estoque', _quantity,
    format('%s: estoque %s → %s (baixa de venda)',
      public.apparel_variant_label(_variant_id),
      v_variant.stock_qty, v_new_qty),
    _order_id,
    jsonb_build_object(
      'variant_id', _variant_id, 'order_item_id', _order_item_id,
      'delta', -_quantity, 'before_qty', v_variant.stock_qty,
      'after_qty', v_new_qty, 'reason', 'sale'),
    auth.uid()
  );
  RETURN true;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.apparel_decrement_sale_internal(uuid, uuid, numeric, uuid, uuid)
  FROM PUBLIC, anon, authenticated;

-- ── 8) Cancelamento repõe a variante ───────────────────────────────
-- O restore de 20261112170000 só repõe product_stock. Aqui: por
-- linha com variante, repõe vendido − já devolvido (troca/devolução
-- registrada conta), idempotente por 'cancel:<order_item>'.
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
BEGIN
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
       WHERE order_item_id = v_item.id;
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
        store_id, event_type, amount, detail, reference_id, metadata, created_by
      ) VALUES (
        v_item.store_id, 'cancelar_venda', v_rest,
        format('%s: estoque %s → %s (cancelamento repôs a variante)',
          public.apparel_variant_label(v_item.variant_id), v_before, v_after),
        _order_id,
        jsonb_build_object(
          'variant_id', v_item.variant_id, 'order_item_id', v_item.id,
          'delta', v_rest, 'before_qty', v_before, 'after_qty', v_after),
        auth.uid()
      );
    EXCEPTION WHEN OTHERS THEN
      -- Reposição nunca trava o cancelamento (mesmo padrão do
      -- restore de product_stock); falha fica em alerta.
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
REVOKE ALL ON FUNCTION public.apparel_restore_cancelled_order(uuid)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_restore_apparel_on_order_cancel()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.status::text = 'cancelado'
     AND OLD.status::text IS DISTINCT FROM NEW.status::text THEN
    PERFORM public.apparel_restore_cancelled_order(NEW.id);
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.trg_restore_apparel_on_order_cancel()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_order_cancel_restore_apparel ON public.orders;
CREATE TRIGGER trg_order_cancel_restore_apparel
  AFTER UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.trg_restore_apparel_on_order_cancel();

-- ── 9) Troca/devolução atômica e idempotente ───────────────────────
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

  v_manager := CASE
    WHEN COALESCE(auth.role(), '') = 'service_role'
      THEN jsonb_build_object('operator_id', NULL, 'name', NULL)
    ELSE public.apparel_assert_manager(
      v_order.store_id, NULLIF(_payload->>'manager_pin', ''))
  END;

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
      FROM public.apparel_returns WHERE order_item_id = v_line.id;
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
    'credit_expires_at', v_credit_expires);

  INSERT INTO public.apparel_return_batches
    (idempotency_key, store_id, order_id, result)
  VALUES (v_key, v_order.store_id, v_order_id, v_result);

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, authorized_by_operator_id, authorized_by_name,
    amount, detail, reference_id, metadata, created_by
  ) VALUES (
    v_order.store_id,
    CASE WHEN v_mode = 'exchange' THEN 'troca_boutique'
         ELSE 'devolucao_boutique' END,
    NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
    v_return_total,
    left(format('%s: %s · crédito %s%s%s',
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
        ELSE '' END), 500),
    v_order_id,
    jsonb_build_object(
      'mode', v_mode, 'return_total', v_return_total,
      'replacement_variant_id', v_replacement_id,
      'replacement_total', v_replacement_total,
      'difference', v_difference,
      'credit_code', v_credit_code, 'credit_amount', v_credit_amount),
    auth.uid()
  );
  IF v_credit_id IS NOT NULL THEN
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, authorized_by_operator_id, authorized_by_name,
      amount, detail, reference_id, metadata, created_by
    ) VALUES (
      v_order.store_id, 'vale_credito_gerado',
      NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
      v_credit_amount,
      format('Vale %s de %s gerado (validade %s)',
        v_credit_code, v_credit_amount,
        to_char(v_credit_expires, 'DD/MM/YYYY')),
      v_order_id,
      jsonb_build_object('credit_id', v_credit_id, 'code', v_credit_code),
      auth.uid()
    );
  END IF;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_return_items(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_return_items(jsonb)
  TO authenticated, service_role;

-- RPC antiga de devolução: aposentada para o front (creditava o
-- valor cheio, sem PIN, sem teto e sem repor quando variant_id era
-- NULL). Fica só para service_role, delegando para a nova.
CREATE OR REPLACE FUNCTION public.apparel_return_item(
  _order_item_id uuid, _qty numeric, _mode text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_order uuid;
  v_result jsonb;
BEGIN
  SELECT order_id INTO v_order FROM public.order_items WHERE id = _order_item_id;
  IF v_order IS NULL THEN RAISE EXCEPTION 'order_item_not_found'; END IF;
  v_result := public.apparel_return_items(jsonb_build_object(
    'order_id', v_order,
    'mode', CASE WHEN _mode = 'credit' THEN 'credit' ELSE 'refund' END,
    'idempotency_key', 'legacy:' || _order_item_id::text || ':' || _qty::text
      || ':' || _mode,
    'items', jsonb_build_array(jsonb_build_object(
      'order_item_id', _order_item_id, 'quantity', _qty))));
  RETURN NULLIF(v_result->>'credit_id', '')::uuid;
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_return_item(uuid, numeric, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apparel_return_item(uuid, numeric, text)
  TO service_role;

-- ── 10) Ajuste de variante no Estoque (PIN + mínimo + Auditoria) ───
CREATE OR REPLACE FUNCTION public.apparel_adjust_variant_stock(
  _variant_id uuid, _delta numeric, _reason text,
  _manager_pin text DEFAULT NULL, _min_stock_qty numeric DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_store uuid;
  v_before numeric;
  v_after numeric;
  v_manager jsonb;
BEGIN
  SELECT p.store_id, v.stock_qty INTO v_store, v_before
    FROM public.product_variants v
    JOIN public.products p ON p.id = v.product_id
   WHERE v.id = _variant_id;
  IF v_store IS NULL THEN RAISE EXCEPTION 'variant_not_found'; END IF;
  PERFORM public.pdv_assert_store_owner(v_store);
  v_manager := public.apparel_assert_manager(v_store, _manager_pin);
  IF _delta IS NULL OR _delta = 0 THEN
    RAISE EXCEPTION 'invalid_delta: informe quanto entra ou sai';
  END IF;
  v_after := public.apparel_adjust_stock(
    _variant_id, _delta, 'adjust', NULL,
    'adjust:' || left(COALESCE(NULLIF(btrim(_reason), ''), 'Ajuste manual no Estoque'), 190));
  IF _min_stock_qty IS NOT NULL THEN
    IF _min_stock_qty < 0 THEN RAISE EXCEPTION 'invalid_min_stock'; END IF;
    UPDATE public.product_variants
       SET min_stock_qty = _min_stock_qty, updated_at = now()
     WHERE id = _variant_id;
  END IF;
  -- apparel_adjust_stock já gravou ajustar_estoque com antes/depois;
  -- este evento amarra o autorizador (PIN) ao mesmo fato.
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, authorized_by_operator_id, authorized_by_name,
    amount, reason, detail, metadata, created_by
  ) VALUES (
    v_store, 'ajustar_estoque', NULLIF(v_manager->>'operator_id', '')::uuid,
    v_manager->>'name', ABS(_delta),
    left(NULLIF(btrim(COALESCE(_reason, '')), ''), 200),
    format('%s: ajuste autorizado %s → %s',
      public.apparel_variant_label(_variant_id), v_before, v_after),
    jsonb_build_object(
      'variant_id', _variant_id, 'delta', _delta,
      'before_qty', v_before, 'after_qty', v_after,
      'min_stock_qty', _min_stock_qty),
    auth.uid()
  );
  RETURN jsonb_build_object(
    'ok', true, 'variant_id', _variant_id,
    'before_qty', v_before, 'stock_qty', v_after);
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_adjust_variant_stock(uuid, numeric, text, text, numeric)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_adjust_variant_stock(uuid, numeric, text, text, numeric)
  TO authenticated, service_role;

-- ── 11) Vale: validade na listagem e no resgate ────────────────────
CREATE OR REPLACE FUNCTION public.apparel_list_credits(
  _store_id uuid, _phone text DEFAULT NULL)
RETURNS SETOF customer_credits
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  RETURN QUERY
    SELECT * FROM public.customer_credits
    WHERE store_id = _store_id
      AND balance > 0
      AND (expires_at IS NULL OR expires_at > now())
      AND (_phone IS NULL OR customer_phone = _phone)
    ORDER BY created_at DESC
    LIMIT 100;
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_list_credits(uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_list_credits(uuid, text)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.apparel_apply_credit(
  _credit_id uuid, _order_id uuid, _amount numeric)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _store uuid;
  _balance numeric;
  _expires timestamptz;
  _new_balance numeric;
BEGIN
  SELECT store_id, balance, expires_at INTO _store, _balance, _expires
    FROM public.customer_credits WHERE id = _credit_id FOR UPDATE;
  IF _store IS NULL THEN RAISE EXCEPTION 'credit_not_found'; END IF;
  PERFORM public.pdv_assert_store_owner(_store);
  IF _expires IS NOT NULL AND _expires <= now() THEN
    RAISE EXCEPTION 'credit_expired: vale-crédito vencido';
  END IF;
  IF _amount <= 0 OR _amount > _balance THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  _new_balance := _balance - _amount;
  UPDATE public.customer_credits
     SET balance = _new_balance,
         used_at = CASE WHEN _new_balance = 0 THEN now() ELSE used_at END,
         updated_at = now()
   WHERE id = _credit_id;
  RETURN _new_balance;
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_apply_credit(uuid, uuid, numeric)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_apply_credit(uuid, uuid, numeric)
  TO authenticated, service_role;

-- ── 12) Criação de modelo: SKU duplicado recusa antes de gravar ────
-- (trigger trg_variant_sku_unique é a trava; aqui a mensagem sai
-- antes de criar o produto, sem modelo órfão sem variantes.)
CREATE OR REPLACE FUNCTION public.apparel_assert_unique_skus(
  _store_id uuid, _variants jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_dup text;
BEGIN
  SELECT upper(btrim(v->>'sku')) INTO v_dup
    FROM jsonb_array_elements(COALESCE(_variants, '[]'::jsonb)) v
   WHERE NULLIF(btrim(COALESCE(v->>'sku', '')), '') IS NOT NULL
   GROUP BY upper(btrim(v->>'sku'))
  HAVING COUNT(*) > 1
   LIMIT 1;
  IF v_dup IS NOT NULL THEN
    RAISE EXCEPTION 'sku_duplicado: SKU % repetido na grade', v_dup;
  END IF;
  SELECT upper(btrim(v->>'sku')) INTO v_dup
    FROM jsonb_array_elements(COALESCE(_variants, '[]'::jsonb)) v
    JOIN public.product_variants pv
      ON upper(btrim(COALESCE(pv.sku, ''))) = upper(btrim(v->>'sku'))
    JOIN public.products p ON p.id = pv.product_id
   WHERE p.store_id = _store_id
     AND NULLIF(btrim(COALESCE(v->>'sku', '')), '') IS NOT NULL
   LIMIT 1;
  IF v_dup IS NOT NULL THEN
    RAISE EXCEPTION 'sku_duplicado: SKU % já existe em outro modelo desta loja', v_dup;
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_assert_unique_skus(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;

-- Overload usado pelo front (section_id): corpo de 20261112090000
-- + validação de SKU.
CREATE OR REPLACE FUNCTION public.apparel_create_product_with_variants(
  _store_id uuid, _name text, _price numeric, _section_id uuid,
  _image_url text, _variants jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _product_id uuid;
  _v jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = _store_id AND owner_id = auth.uid())
     AND NOT public.is_platform_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Sem permissão para criar produto nessa loja.';
  END IF;
  PERFORM public.apparel_assert_unique_skus(_store_id, _variants);

  INSERT INTO public.products (store_id, name, price, section_id, image_url, is_available)
  VALUES (_store_id, _name, _price, _section_id, _image_url, true)
  RETURNING id INTO _product_id;

  FOR _v IN SELECT * FROM jsonb_array_elements(_variants) LOOP
    INSERT INTO public.product_variants
      (product_id, size, color, sku, barcode, stock_qty, price_override)
    VALUES (
      _product_id,
      NULLIF(_v->>'size', ''),
      NULLIF(_v->>'color', ''),
      NULLIF(btrim(COALESCE(_v->>'sku', '')), ''),
      NULLIF(_v->>'barcode', ''),
      COALESCE((_v->>'stock_qty')::numeric, 0),
      NULLIF(_v->>'price_override', '')::numeric
    )
    ON CONFLICT (product_id, coalesce(size, ''), coalesce(color, '')) DO NOTHING;

    IF COALESCE((_v->>'stock_qty')::numeric, 0) > 0 THEN
      INSERT INTO public.stock_movements
        (store_id, variant_id, delta, reason, operator_id, note,
         before_qty, after_qty)
      SELECT _store_id, pv.id, (_v->>'stock_qty')::numeric, 'entry',
             auth.uid(), 'entrada inicial', 0, pv.stock_qty
      FROM public.product_variants pv
      WHERE pv.product_id = _product_id
        AND coalesce(pv.size, '') = coalesce(NULLIF(_v->>'size', ''), '')
        AND coalesce(pv.color, '') = coalesce(NULLIF(_v->>'color', ''), '');
    END IF;
  END LOOP;

  RETURN _product_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_create_product_with_variants(uuid, text, numeric, uuid, text, jsonb)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_create_product_with_variants(uuid, text, numeric, uuid, text, jsonb)
  TO authenticated, service_role;

-- ── 13) Conversão explícita de produto antigo sem grade ────────────
-- Reteste 20/12: produto simples do segmento anterior aparecia como
-- modelo com 0 variantes e a venda boutique ficava vazia sem
-- explicação. Regra: sem grade = guardado fora da venda boutique
-- (front rotula); converter é gesto explícito e a grade nasce no
-- MESMO produto (id/histórico preservados, sem duplicar modelo).
-- Produto que já tem variante não "reconverte" por aqui.
CREATE OR REPLACE FUNCTION public.apparel_add_variants_to_product(
  _store_id uuid, _product_id uuid, _price numeric, _variants jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _v jsonb;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  IF NOT EXISTS (
    SELECT 1 FROM public.products
     WHERE id = _product_id AND store_id = _store_id
  ) THEN
    RAISE EXCEPTION 'product_not_found_or_other_store';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.product_variants WHERE product_id = _product_id
  ) THEN
    RAISE EXCEPTION 'product_already_has_variants: este modelo já tem grade';
  END IF;
  IF _variants IS NULL OR jsonb_typeof(_variants) <> 'array'
     OR jsonb_array_length(_variants) = 0 THEN
    RAISE EXCEPTION 'invalid_variants: defina tamanhos e/ou cores da grade';
  END IF;
  PERFORM public.apparel_assert_unique_skus(_store_id, _variants);

  IF _price IS NOT NULL AND _price >= 0 THEN
    UPDATE public.products SET price = _price WHERE id = _product_id;
  END IF;

  FOR _v IN SELECT * FROM jsonb_array_elements(_variants) LOOP
    INSERT INTO public.product_variants
      (product_id, size, color, sku, barcode, stock_qty, price_override)
    VALUES (
      _product_id,
      NULLIF(_v->>'size', ''),
      NULLIF(_v->>'color', ''),
      NULLIF(btrim(COALESCE(_v->>'sku', '')), ''),
      NULLIF(_v->>'barcode', ''),
      COALESCE((_v->>'stock_qty')::numeric, 0),
      NULLIF(_v->>'price_override', '')::numeric
    );
    IF COALESCE((_v->>'stock_qty')::numeric, 0) > 0 THEN
      INSERT INTO public.stock_movements
        (store_id, variant_id, delta, reason, operator_id, note,
         before_qty, after_qty)
      SELECT _store_id, pv.id, (_v->>'stock_qty')::numeric, 'entry',
             auth.uid(), 'entrada inicial (conversão com grade)', 0, pv.stock_qty
      FROM public.product_variants pv
      WHERE pv.product_id = _product_id
        AND coalesce(pv.size, '') = coalesce(NULLIF(_v->>'size', ''), '')
        AND coalesce(pv.color, '') = coalesce(NULLIF(_v->>'color', ''), '');
    END IF;
  END LOOP;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, detail, reference_id, metadata, created_by
  ) VALUES (
    _store_id, 'produto_editado',
    format('Produto antigo convertido com grade (%s variantes) e liberado para a venda boutique',
      jsonb_array_length(_variants)),
    _product_id,
    jsonb_build_object('product_id', _product_id,
                       'variants', jsonb_array_length(_variants)),
    auth.uid()
  );
  RETURN _product_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_add_variants_to_product(uuid, uuid, numeric, jsonb)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_add_variants_to_product(uuid, uuid, numeric, jsonb)
  TO authenticated, service_role;
