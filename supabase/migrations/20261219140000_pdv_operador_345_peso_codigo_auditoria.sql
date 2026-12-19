-- Itens 3, 4 e 5 do teste do operador comum (19/12/2026).
-- NÃO aplicar sem palavra do Renner (arquivo no PR).
--
-- 3) Peso: banana com estoque 12,5 kg recusava venda de 750 g.
--    stock_effective_sale_qty convertia gramas para a unidade do
--    estoque via convert_stock_unit; com unit 'un'/ausente (produto
--    por peso criado em Produtos/Estoque) devolvia 750 crus contra
--    saldo 12,5. Regra nova, espelhada no cliente
--    (src/lib/pdvPesoEstoque.ts): item pesado baixa em kg, salvo
--    estoque explicitamente em gramas ('g'). Ficha técnica de
--    produto por peso continua lida "por kg".
--    Backfill: product_stock de produto sold_by_weight com unit
--    'un'/nula passa a 'kg' — a quantidade já estava digitada em kg
--    (12,5), só o rótulo estava errado ("12.5 un").
--
-- 4) Código: vincular/trocar EAN pede PIN do gerente reverificado no
--    servidor e grava evento em pdv_audit_events na mesma transação
--    (pdv_link_product_barcode). Operador comum nunca troca EAN em
--    silêncio. A busca por código interno com/sem hífen é do cliente
--    (src/lib/barcode.ts) e não precisa de schema.
--
-- 5) Reconciliação (lucro com desconto, detalhamento somando o
--    total, contagem única) é cálculo do cliente sobre orders/
--    pdv_movements existentes — sem schema novo.

-- ─────────────────────────────────────────────────────────────────────
-- 3a) Backfill do rótulo de unidade de produto por peso
-- ─────────────────────────────────────────────────────────────────────
UPDATE public.product_stock ps
   SET unit = 'kg'
  FROM public.products p
 WHERE p.id = ps.product_id
   AND COALESCE(p.sold_by_weight, (p.metadata->>'sold_by_weight')::boolean, false)
   AND (ps.unit IS NULL OR ps.unit = 'un');

-- ─────────────────────────────────────────────────────────────────────
-- 3b) Conversão consistente gramas -> unidade do estoque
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

  -- A pesagem é POR UNIDADE da linha: 750 g x 2 baixa 1,5 kg.
  -- Com ficha técnica: o multiplicador é o peso em kg (ficha de
  -- produto por peso é lida "por kg").
  SELECT EXISTS (
    SELECT 1 FROM public.product_recipes WHERE product_id = _product_id
  ) INTO v_has_recipe;
  IF v_has_recipe THEN RETURN _weight_grams * _quantity / 1000; END IF;

  SELECT unit INTO v_unit FROM public.product_stock WHERE product_id = _product_id;

  -- Estoque explicitamente em gramas baixa em gramas. Qualquer outra
  -- unidade ('kg', 'un' legada ou ausente) de item pesado significa
  -- quantidade em kg: 750 g de um saldo de 12,5 baixa 0,75 e sobra
  -- 11,75. Antes, 'un'/ausente devolvia 750 crus e a venda era
  -- recusada como estoque insuficiente.
  IF lower(COALESCE(v_unit, '')) = 'g' THEN
    RETURN _weight_grams * _quantity;
  END IF;
  RETURN _weight_grams * _quantity / 1000;
END;
$function$;

-- ─────────────────────────────────────────────────────────────────────
-- 4a) Eventos sensíveis do PDV (auditoria)
--     Genérica de propósito: o item 2 (auditoria) pode ler daqui.
--     Escrita só via RPC SECURITY DEFINER; leitura do dono/admin.
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.pdv_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  kind text NOT NULL,
  operator_id uuid REFERENCES public.pdv_operators(id) ON DELETE SET NULL,
  operator_name text,
  authorized_by_operator_id uuid REFERENCES public.pdv_operators(id) ON DELETE SET NULL,
  authorized_by_name text,
  detail text,
  amount numeric,
  order_id uuid,
  session_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pdv_audit_events_store_created_idx
  ON public.pdv_audit_events (store_id, created_at DESC);

ALTER TABLE public.pdv_audit_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pdv_audit_events_owner_select ON public.pdv_audit_events;
CREATE POLICY pdv_audit_events_owner_select ON public.pdv_audit_events
  FOR SELECT TO authenticated
  USING (
    store_id IN (SELECT id FROM public.stores WHERE owner_id = (SELECT auth.uid()))
    OR public.is_platform_admin((SELECT auth.uid()))
  );

REVOKE ALL ON TABLE public.pdv_audit_events FROM anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.pdv_audit_events FROM authenticated;

-- ─────────────────────────────────────────────────────────────────────
-- 4b) Vincular/trocar código de barras com PIN do gerente + auditoria
-- ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.pdv_link_product_barcode(
  _store_id uuid,
  _product_id uuid,
  _barcode text,
  _manager_pin text,
  _operator_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_verify jsonb;
  v_product public.products%ROWTYPE;
  v_operator_name text;
  v_code text := regexp_replace(COALESCE(_barcode, ''), '[\s-]', '', 'g');
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);

  IF v_code !~ '^[0-9]{8,14}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_barcode');
  END IF;

  -- PIN do gerente reverificado no servidor (com a trava F7).
  v_verify := public.pdv_verify_manager_pin(_store_id, _manager_pin);
  IF NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', COALESCE(v_verify->>'error', 'not_manager'),
      'retry_after_seconds', (v_verify->>'retry_after_seconds')::integer
    );
  END IF;

  SELECT * INTO v_product
    FROM public.products
   WHERE id = _product_id AND store_id = _store_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'product_not_found');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.products
     WHERE store_id = _store_id AND id <> _product_id AND barcode = v_code
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'barcode_duplicate');
  END IF;

  IF _operator_id IS NOT NULL THEN
    SELECT name INTO v_operator_name
      FROM public.pdv_operators
     WHERE id = _operator_id AND store_id = _store_id;
  END IF;

  UPDATE public.products SET barcode = v_code WHERE id = _product_id;

  INSERT INTO public.pdv_audit_events (
    store_id, kind, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, detail, metadata
  ) VALUES (
    _store_id,
    CASE WHEN v_product.barcode IS NULL OR v_product.barcode = ''
         THEN 'barcode_link' ELSE 'barcode_change' END,
    _operator_id,
    v_operator_name,
    (v_verify->>'operator_id')::uuid,
    v_verify->>'operator_name',
    CASE WHEN v_product.barcode IS NULL OR v_product.barcode = ''
         THEN format('Código %s vinculado a %s', v_code, v_product.name)
         ELSE format('Código de %s trocado de %s para %s',
                     v_product.name, v_product.barcode, v_code) END,
    jsonb_build_object(
      'product_id', _product_id,
      'product_name', v_product.name,
      'previous_barcode', v_product.barcode,
      'barcode', v_code
    )
  );

  RETURN jsonb_build_object('ok', true, 'barcode', v_code);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.pdv_link_product_barcode(uuid, uuid, text, text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_link_product_barcode(uuid, uuid, text, text, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_link_product_barcode(uuid, uuid, text, text, uuid) TO authenticated;
