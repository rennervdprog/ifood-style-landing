-- Resíduos boutique 20/12/2026 — Frente C (itens 3, 4 e 6):
-- estoque por segmento (front), ajuste de variante com gerente
-- selecionado + motivo obrigatório + ledger imutável + idempotência.
--
-- ARQUIVO APENAS: não aplicada nesta entrega. Aplicar só com palavra
-- do Renner, depois de 20261220140000_boutique_final_vale (a coluna
-- pdv_product_type e o ledger de vale vêm dela; esta migration não
-- depende dela para rodar, mas a ordem mantém o histórico limpo).
-- Reversível: rollback no MANIFEST.md da frente (drop das funções
-- novas + recriação da assinatura antiga; colunas novas podem ficar,
-- são aditivas e nullable).
--
-- O que muda no servidor:
-- 1. stock_movements ganha autoria real do ajuste: pdv_operator_id
--    (operador do terminal), manager_operator_id/manager_name
--    (gerente que autorizou) e reason_text (motivo legível). O
--    operator_id antigo continua sendo auth.uid() (conta da loja).
-- 2. Ledger imutável: UPDATE/DELETE em stock_movements é recusado
--    para authenticated/anon (correção é movimento novo, nunca
--    reescrever o passado). service_role mantém a rota de manutenção.
-- 3. apparel_adjust_variant_stock passa a exigir: motivo não vazio,
--    delta inteiro != 0, gerente SELECIONADO ativo da loja conferido
--    contra o PIN (PIN de outro gerente não autoriza em nome do
--    selecionado; erro único manager_pin_invalid, sem vazar qual
--    parte falhou) e aceita _operator_id + _idempotency_key: retry
--    com a mesma chave devolve o resultado gravado sem ajustar de
--    novo. Sem gerente ativo na loja, o dono confirma sem PIN
--    (regra vigente) e o evento grava sem autorizador.
--    A assinatura antiga de 5 parâmetros é substituída por esta com
--    defaults: chamada antiga (5 args nomeados) continua resolvendo.
-- PIN nunca é gravado: nem no ledger, nem na Auditoria, nem no retorno.

ALTER TABLE public.stock_movements
  ADD COLUMN IF NOT EXISTS pdv_operator_id uuid,
  ADD COLUMN IF NOT EXISTS manager_operator_id uuid,
  ADD COLUMN IF NOT EXISTS manager_name text,
  ADD COLUMN IF NOT EXISTS reason_text text;

DO $do$
BEGIN
  IF to_regclass('public.pdv_operators') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conname = 'stock_movements_pdv_operator_fk'
    ) THEN
      ALTER TABLE public.stock_movements
        ADD CONSTRAINT stock_movements_pdv_operator_fk
        FOREIGN KEY (pdv_operator_id)
        REFERENCES public.pdv_operators (id) ON DELETE SET NULL;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conname = 'stock_movements_manager_operator_fk'
    ) THEN
      ALTER TABLE public.stock_movements
        ADD CONSTRAINT stock_movements_manager_operator_fk
        FOREIGN KEY (manager_operator_id)
        REFERENCES public.pdv_operators (id) ON DELETE SET NULL;
    END IF;
  END IF;
END
$do$;

-- Ledger imutável (item 4): movimento gravado não se edita nem apaga
-- pela conta da loja/operador. Ajuste errado se corrige com outro
-- ajuste (delta inverso + motivo), preservando antes/depois.
CREATE OR REPLACE FUNCTION public.stock_movements_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION 'stock_ledger_immutable: movimento de estoque não pode ser alterado nem apagado; registre um ajuste de correção';
END;
$function$;
REVOKE ALL ON FUNCTION public.stock_movements_immutable()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS stock_movements_immutable_trg
  ON public.stock_movements;
CREATE TRIGGER stock_movements_immutable_trg
  BEFORE UPDATE OR DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.stock_movements_immutable();

-- Gerente selecionado + PIN: o PIN precisa ser DO gerente escolhido.
CREATE OR REPLACE FUNCTION public.apparel_assert_selected_manager(
  _store_id uuid, _manager_id uuid, _manager_pin text)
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
    -- Sem gerente ativo: dono confirma sem PIN (regra vigente).
    RETURN jsonb_build_object('operator_id', NULL, 'name', NULL);
  END IF;
  IF _manager_id IS NULL THEN
    RAISE EXCEPTION 'manager_required: selecione o gerente que autoriza';
  END IF;
  SELECT name INTO v_name
    FROM public.pdv_operators
   WHERE id = _manager_id
     AND store_id = _store_id
     AND active
     AND role = 'gerente';
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'manager_pin_invalid';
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
  -- PIN válido de OUTRO gerente não autoriza em nome do selecionado.
  IF NULLIF(v_manager->>'operator_id', '')::uuid IS DISTINCT FROM _manager_id THEN
    RAISE EXCEPTION 'manager_pin_invalid';
  END IF;
  RETURN jsonb_build_object('operator_id', _manager_id, 'name', v_name);
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_assert_selected_manager(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;

-- Ajuste de variante: atômico (lock da variante), motivo obrigatório,
-- antes/depois no ledger e na Auditoria, idempotente por chave.
DROP FUNCTION IF EXISTS public.apparel_adjust_variant_stock(uuid, numeric, text, text, numeric);
CREATE OR REPLACE FUNCTION public.apparel_adjust_variant_stock(
  _variant_id uuid, _delta numeric, _reason text,
  _manager_pin text DEFAULT NULL, _min_stock_qty numeric DEFAULT NULL,
  _manager_id uuid DEFAULT NULL, _operator_id uuid DEFAULT NULL,
  _idempotency_key text DEFAULT NULL)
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
  v_reason text := left(NULLIF(btrim(COALESCE(_reason, '')), ''), 200);
  v_existing record;
BEGIN
  SELECT p.store_id, v.stock_qty INTO v_store, v_before
    FROM public.product_variants v
    JOIN public.products p ON p.id = v.product_id
   WHERE v.id = _variant_id
   FOR UPDATE OF v;
  IF v_store IS NULL THEN RAISE EXCEPTION 'variant_not_found'; END IF;
  PERFORM public.pdv_assert_store_owner(v_store);

  -- Replay idempotente: mesma chave = mesmo gesto já gravado.
  -- Devolve antes/depois originais sem mexer no saldo de novo.
  IF _idempotency_key IS NOT NULL AND btrim(_idempotency_key) <> '' THEN
    SELECT before_qty, after_qty, delta INTO v_existing
      FROM public.stock_movements
     WHERE idempotency_key = _idempotency_key
       AND variant_id = _variant_id
       AND store_id = v_store;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true, 'variant_id', _variant_id,
        'before_qty', v_existing.before_qty,
        'stock_qty', v_existing.after_qty,
        'delta', v_existing.delta,
        'idempotent_replay', true);
    END IF;
  END IF;

  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'stock_adjust_reason_required: informe o motivo do ajuste';
  END IF;
  IF _delta IS NULL OR _delta = 0 OR _delta <> trunc(_delta) THEN
    RAISE EXCEPTION 'invalid_delta: informe quanto entra ou sai, em peças inteiras';
  END IF;
  IF _min_stock_qty IS NOT NULL AND _min_stock_qty < 0 THEN
    RAISE EXCEPTION 'invalid_min_stock';
  END IF;
  -- Operador autor, quando informado, precisa ser da loja.
  IF _operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
     WHERE id = _operator_id AND store_id = v_store
  ) THEN
    RAISE EXCEPTION 'operator_not_in_store';
  END IF;

  v_manager := public.apparel_assert_selected_manager(
    v_store, _manager_id, _manager_pin);

  v_after := v_before + _delta;
  IF v_after < 0 THEN
    RAISE EXCEPTION 'insufficient_stock: saldo ficaria negativo (% → %)',
      v_before, v_after;
  END IF;

  UPDATE public.product_variants
     SET stock_qty = v_after,
         min_stock_qty = COALESCE(_min_stock_qty, min_stock_qty),
         updated_at = now()
   WHERE id = _variant_id;

  INSERT INTO public.stock_movements
    (store_id, variant_id, delta, reason, operator_id, pdv_operator_id,
     manager_operator_id, manager_name, note, reason_text,
     before_qty, after_qty, idempotency_key)
  VALUES
    (v_store, _variant_id, _delta, 'adjust', auth.uid(), _operator_id,
     NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
     'adjust:' || left(v_reason, 190), v_reason,
     v_before, v_after,
     NULLIF(btrim(COALESCE(_idempotency_key, '')), ''));

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, authorized_by_operator_id,
    authorized_by_name, amount, reason, detail, metadata, created_by
  ) VALUES (
    v_store, 'ajustar_estoque', _operator_id,
    NULLIF(v_manager->>'operator_id', '')::uuid, v_manager->>'name',
    ABS(_delta), v_reason,
    format('%s: ajuste %s%s un (%s → %s)',
      public.apparel_variant_label(_variant_id),
      CASE WHEN _delta > 0 THEN '+' ELSE '' END, _delta,
      v_before, v_after),
    jsonb_build_object(
      'variant_id', _variant_id, 'delta', _delta,
      'before_qty', v_before, 'after_qty', v_after,
      'min_stock_qty', _min_stock_qty,
      'operator_id', _operator_id,
      'manager_id', NULLIF(v_manager->>'operator_id', ''),
      'idempotency_key', NULLIF(btrim(COALESCE(_idempotency_key, '')), '')),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true, 'variant_id', _variant_id,
    'before_qty', v_before, 'stock_qty', v_after, 'delta', _delta,
    'manager_id', NULLIF(v_manager->>'operator_id', ''),
    'operator_id', _operator_id,
    'idempotent_replay', false);
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_adjust_variant_stock(uuid, numeric, text, text, numeric, uuid, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_adjust_variant_stock(uuid, numeric, text, text, numeric, uuid, uuid, text)
  TO authenticated, service_role;
