-- =====================================================================
-- PDV Boutique — finalização 20/12/2026 (itens 1–6 do E2E 12:34–12:48)
--
-- NÃO APLICADA por este arquivo. Aplicação é palavra separada do
-- Renner, com ensaio com rollback antes. O front que acompanha:
-- - resgate de vale no Receber chama RPCs novas: sem esta migration
--   a tela diz "aguarda a atualização do banco" e o vale NÃO é usado
--   (sem fallback para desconto/aparel_apply_credit pós-venda, que
--   era o caminho inseguro: aplicava como desconto e baixava o saldo
--   depois, best-effort, podendo dobrar ou sumir);
-- - isolamento de segmento, estoque fresco, prévia R$ 45 e mobile
--   valem já no front (derivam tipo de variantes/metadata).
--
-- O que fecha no servidor:
-- 1. Vale-crédito resgatável como FORMA DE PAGAMENTO (vale_credito),
--    parcial/total, dividido com dinheiro/Pix/cartão, na MESMA
--    transação da venda (wrapper de pdv_finalize_sale/pdv_close_tab
--    que trava a linha do vale FOR UPDATE antes de delegar ao corpo
--    atual renomeado *_core_boutique). Ledger imutável
--    voucher_movements (issue/redeem/refund/expire/cancel) com
--    idempotency_key única: retry não resgata dobrado, saldo nunca
--    negativo, vale de outra loja invisível/recusado, expirado/
--    cancelado/usado bloqueados, PIN de gerente acima do limite da
--    loja (settings.pdv_voucher_pin_limit_cents, padrão R$ 100),
--    Auditoria antes/depois sem PIN. Cancelar a venda devolve o
--    saldo (trigger + RPC idempotente). customer_credits existente
--    (vale R$ 45 de 20/12 incluso) ganha centavos/status/backfill
--    do ledger sem apagar nem cobrar nada.
-- 2. Estoque: fonte única continua product_variants.stock_qty;
--    nada aqui reseta estoque em troca de segmento (a RPC de
--    segmento não toca variantes) — o front passa a ler fresco.
-- 3. products.pdv_product_type (simple|variant_model) com backfill
--    por variantes e trigger de manutenção; venda simples de modelo
--    com grade continua recusada (missing_variant) e a tela nem
--    oferece. Categoria padrão da boutique: criar modelo sem seção
--    (ou com seção de outro segmento) cai em "Boutique/Roupas".
-- 4. Centavos inteiros no vale; fechamento separa vale de dinheiro
--    (movimento vale_credito não entra na gaveta) e RPC de resumo
--    do turno: bruto/desconto/devolução/vale emitido/resgatado/
--    passivo aberto.
-- 6. RLS: voucher_movements só leitura do dono; escrita só pelas
--    RPCs SECURITY DEFINER. Anon sem execução em tudo que nasce aqui.
--
-- Depende de: 20261220130000 (boutique correções, aplicada),
-- 20261220000000 (finalize/close_tab atuais), 20261218180000
-- (pdv_normalize_payment_method), 20261218130000 (PIN gerente).
--
-- Rollback (declarado): restaurar pdv_normalize_payment_method de
-- 20261218180000; DROP dos wrappers pdv_finalize_sale(jsonb)/
-- pdv_close_tab(...) novos e ALTER FUNCTION ..._core_boutique
-- RENAME de volta aos nomes originais; DROP das RPCs/triggers de
-- vale e da tabela voucher_movements; colunas novas
-- (customer_credits.*_cents/status, products.pdv_product_type)
-- podem ficar — leituras antigas ignoram. Vale já resgatado/
-- estornado NÃO é desfeito por rollback de código (ledger é o
-- registro; desfazer é gesto de negócio, não de deploy).
-- =====================================================================

-- ── 0) Eventos de Auditoria do vale ────────────────────────────────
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
    'troca_boutique', 'devolucao_boutique', 'vale_credito_gerado',
    'vale_credito_resgatado', 'vale_credito_estornado',
    'vale_credito_cancelado', 'vale_credito_expirado'
  ));

-- ── 1) customer_credits: centavos, status e origem ─────────────────
-- Compatibilidade: amount/balance (numeric) continuam sendo a
-- leitura legada; *_cents são o espelho inteiro mantido por trigger
-- e pelas RPCs novas. Nada é apagado nem recobrado no backfill.
ALTER TABLE public.customer_credits
  ADD COLUMN IF NOT EXISTS initial_amount_cents bigint,
  ADD COLUMN IF NOT EXISTS balance_cents bigint,
  ADD COLUMN IF NOT EXISTS status text,
  ADD COLUMN IF NOT EXISTS source_sale_item_id uuid,
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 0;

UPDATE public.customer_credits
   SET initial_amount_cents = GREATEST(ROUND(amount * 100)::bigint, 0),
       balance_cents = GREATEST(ROUND(balance * 100)::bigint, 0)
 WHERE initial_amount_cents IS NULL OR balance_cents IS NULL;

UPDATE public.customer_credits
   SET status = CASE
         WHEN cancelled_at IS NOT NULL THEN 'cancelled'
         WHEN expires_at IS NOT NULL AND expires_at <= now()
              AND balance_cents > 0 THEN 'expired'
         WHEN balance_cents <= 0 THEN 'redeemed'
         WHEN balance_cents < initial_amount_cents
              THEN 'partially_redeemed'
         ELSE 'active' END
 WHERE status IS NULL;

ALTER TABLE public.customer_credits
  ALTER COLUMN initial_amount_cents SET DEFAULT 0,
  ALTER COLUMN balance_cents SET DEFAULT 0,
  ALTER COLUMN status SET DEFAULT 'active';
UPDATE public.customer_credits
   SET initial_amount_cents = COALESCE(initial_amount_cents, 0),
       balance_cents = COALESCE(balance_cents, 0),
       status = COALESCE(status, 'active');
ALTER TABLE public.customer_credits
  ALTER COLUMN initial_amount_cents SET NOT NULL,
  ALTER COLUMN balance_cents SET NOT NULL,
  ALTER COLUMN status SET NOT NULL;

ALTER TABLE public.customer_credits
  DROP CONSTRAINT IF EXISTS customer_credits_status_check;
ALTER TABLE public.customer_credits
  ADD CONSTRAINT customer_credits_status_check CHECK (status IN (
    'active', 'partially_redeemed', 'redeemed', 'expired', 'cancelled'));
ALTER TABLE public.customer_credits
  DROP CONSTRAINT IF EXISTS customer_credits_cents_check;
ALTER TABLE public.customer_credits
  ADD CONSTRAINT customer_credits_cents_check CHECK (
    initial_amount_cents >= 0 AND balance_cents >= 0
    AND balance_cents <= initial_amount_cents);

CREATE INDEX IF NOT EXISTS customer_credits_store_status_idx
  ON public.customer_credits (store_id, status)
  WHERE balance_cents > 0;

-- ── 2) Ledger imutável do vale ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.voucher_movements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  voucher_id uuid NOT NULL
    REFERENCES public.customer_credits (id) ON DELETE RESTRICT,
  store_id uuid NOT NULL REFERENCES public.stores (id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN (
    'issue', 'redeem', 'refund', 'expire', 'cancel')),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  balance_before_cents bigint,
  balance_after_cents bigint,
  sale_id uuid REFERENCES public.orders (id) ON DELETE SET NULL,
  session_id uuid,
  operator_id uuid,
  manager_id uuid,
  reason text,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT voucher_movements_pkey PRIMARY KEY (id),
  CONSTRAINT voucher_movements_idempotency_uniq UNIQUE (idempotency_key)
);
CREATE INDEX IF NOT EXISTS voucher_movements_voucher_idx
  ON public.voucher_movements (voucher_id, created_at);
CREATE INDEX IF NOT EXISTS voucher_movements_store_created_idx
  ON public.voucher_movements (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS voucher_movements_sale_idx
  ON public.voucher_movements (sale_id) WHERE sale_id IS NOT NULL;

ALTER TABLE public.voucher_movements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS voucher_movements_owner_read
  ON public.voucher_movements;
CREATE POLICY voucher_movements_owner_read ON public.voucher_movements
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.stores s
     WHERE s.id = voucher_movements.store_id AND s.owner_id = auth.uid()
  ));
REVOKE ALL ON TABLE public.voucher_movements FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.voucher_movements
  FROM authenticated;
GRANT SELECT ON TABLE public.voucher_movements TO authenticated;

-- Backfill do ledger para vales existentes (ex.: R$ 45 de 20/12):
-- issue pelo valor inicial; se já houve uso parcial sem ledger,
-- redeem de ajuste sem venda vinculada (declarado no reason).
INSERT INTO public.voucher_movements (
  voucher_id, store_id, type, amount_cents,
  balance_before_cents, balance_after_cents, sale_id, reason,
  idempotency_key, created_at)
SELECT c.id, c.store_id, 'issue', c.initial_amount_cents,
       0, c.initial_amount_cents, c.source_order_id,
       'backfill: vale existente antes do ledger',
       'issue:' || c.id::text, c.created_at
  FROM public.customer_credits c
ON CONFLICT (idempotency_key) DO NOTHING;

INSERT INTO public.voucher_movements (
  voucher_id, store_id, type, amount_cents,
  balance_before_cents, balance_after_cents, reason, idempotency_key)
SELECT c.id, c.store_id, 'redeem',
       c.initial_amount_cents - c.balance_cents,
       c.initial_amount_cents, c.balance_cents,
       'backfill: uso anterior ao ledger, sem venda vinculada',
       'backfill-redeem:' || c.id::text
  FROM public.customer_credits c
 WHERE c.balance_cents < c.initial_amount_cents
   AND c.status <> 'cancelled'
ON CONFLICT (idempotency_key) DO NOTHING;

-- ── 3) Sincronia cents/status + issue automático ───────────────────
-- Toda escrita legada (apparel_return_items, apparel_apply_credit
-- antigo) mantém amount/balance; o trigger espelha centavos e
-- status. Escrita nova mexe nos dois lados já coerentes.
CREATE OR REPLACE FUNCTION public.trg_customer_credit_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  NEW.initial_amount_cents :=
    GREATEST(ROUND(COALESCE(NEW.amount, 0) * 100)::bigint, 0);
  NEW.balance_cents :=
    GREATEST(ROUND(COALESCE(NEW.balance, 0) * 100)::bigint, 0);
  IF NEW.balance_cents > NEW.initial_amount_cents THEN
    NEW.initial_amount_cents := NEW.balance_cents;
    NEW.amount := NEW.initial_amount_cents / 100.0;
  END IF;
  NEW.status := CASE
    WHEN NEW.cancelled_at IS NOT NULL THEN 'cancelled'
    WHEN NEW.status = 'cancelled' THEN 'cancelled'
    WHEN NEW.status = 'expired'
         AND NEW.expires_at IS NOT NULL AND NEW.expires_at <= now()
      THEN 'expired'
    WHEN NEW.balance_cents <= 0 THEN 'redeemed'
    WHEN NEW.balance_cents < NEW.initial_amount_cents
      THEN 'partially_redeemed'
    ELSE 'active' END;
  IF TG_OP = 'UPDATE' THEN
    NEW.version := COALESCE(OLD.version, 0) + 1;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_customer_credit_sync
  ON public.customer_credits;
CREATE TRIGGER trg_customer_credit_sync
  BEFORE INSERT OR UPDATE ON public.customer_credits
  FOR EACH ROW EXECUTE FUNCTION public.trg_customer_credit_sync();

CREATE OR REPLACE FUNCTION public.trg_customer_credit_issue()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.voucher_movements (
    voucher_id, store_id, type, amount_cents,
    balance_before_cents, balance_after_cents, sale_id, reason,
    idempotency_key)
  VALUES (
    NEW.id, NEW.store_id, 'issue', NEW.initial_amount_cents,
    0, NEW.initial_amount_cents, NEW.source_order_id,
    'vale emitido', 'issue:' || NEW.id::text)
  ON CONFLICT (idempotency_key) DO NOTHING;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_customer_credit_issue
  ON public.customer_credits;
CREATE TRIGGER trg_customer_credit_issue
  AFTER INSERT ON public.customer_credits
  FOR EACH ROW EXECUTE FUNCTION public.trg_customer_credit_issue();

-- ── 4) Helpers do vale ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.pdv_voucher_normalize_code(_code text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN c ~ '^[A-Z0-9]{8}$' THEN 'VALE-' || c
    ELSE c END
  FROM (
    SELECT regexp_replace(
             regexp_replace(upper(btrim(COALESCE(_code, ''))),
                            '[\s_]+', '-', 'g'),
             '-+', '-', 'g') AS c
  ) s;
$function$;
REVOKE ALL ON FUNCTION public.pdv_voucher_normalize_code(text)
  FROM PUBLIC, anon, authenticated;

-- Limite de PIN do resgate: settings da loja, padrão R$ 100.
CREATE OR REPLACE FUNCTION public.pdv_voucher_pin_limit_cents(_store_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN (s.settings->>'pdv_voucher_pin_limit_cents') ~ '^[0-9]+$'
      THEN (s.settings->>'pdv_voucher_pin_limit_cents')::bigint
    WHEN (s.settings->>'pdv_voucher_pin_limit') ~ '^[0-9]+(\.[0-9]+)?$'
      THEN ROUND((s.settings->>'pdv_voucher_pin_limit')::numeric * 100)::bigint
    ELSE 10000 END
  FROM public.stores s WHERE s.id = _store_id;
$function$;
REVOKE ALL ON FUNCTION public.pdv_voucher_pin_limit_cents(uuid)
  FROM PUBLIC, anon, authenticated;

-- Expiração preguiçosa com ledger: primeira consulta/resgate depois
-- do vencimento marca expired e grava o movimento (uma vez só).
CREATE OR REPLACE FUNCTION public.pdv_voucher_expire_if_due(_voucher_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v record;
BEGIN
  SELECT * INTO v FROM public.customer_credits
   WHERE id = _voucher_id FOR UPDATE;
  IF NOT FOUND OR v.status IN ('expired', 'cancelled', 'redeemed') THEN
    RETURN;
  END IF;
  IF v.expires_at IS NULL OR v.expires_at > now() OR v.balance_cents <= 0 THEN
    RETURN;
  END IF;
  UPDATE public.customer_credits SET status = 'expired' WHERE id = v.id;
  INSERT INTO public.voucher_movements (
    voucher_id, store_id, type, amount_cents,
    balance_before_cents, balance_after_cents, reason, idempotency_key)
  VALUES (v.id, v.store_id, 'expire', v.balance_cents,
          v.balance_cents, v.balance_cents,
          'validade vencida', 'expire:' || v.id::text)
  ON CONFLICT (idempotency_key) DO NOTHING;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, amount, detail, reference_id, metadata,
    created_by)
  VALUES (v.store_id, 'vale_credito_expirado',
          v.balance_cents / 100.0,
          format('Vale %s expirou com saldo de %s',
                 v.code, v.balance_cents / 100.0),
          v.id,
          jsonb_build_object('code', v.code,
                             'balance_cents', v.balance_cents),
          auth.uid());
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_voucher_expire_if_due(uuid)
  FROM PUBLIC, anon, authenticated;

-- Consulta no Receber: só vale DESTA loja aparece; código de outra
-- loja é indistinguível de inexistente (tenant isolation).
CREATE OR REPLACE FUNCTION public.pdv_voucher_lookup(
  _store_id uuid, _code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_code text := public.pdv_voucher_normalize_code(_code);
  v record;
  v_store_name text;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(_store_id);
  END IF;
  IF v_code = '' THEN
    RETURN jsonb_build_object('found', false, 'reason', 'empty_code');
  END IF;
  SELECT * INTO v FROM public.customer_credits
   WHERE store_id = _store_id AND upper(code) = v_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'found', false, 'reason', 'not_found_or_other_store',
      'code', v_code);
  END IF;
  PERFORM public.pdv_voucher_expire_if_due(v.id);
  SELECT * INTO v FROM public.customer_credits WHERE id = v.id;
  SELECT name INTO v_store_name FROM public.stores WHERE id = _store_id;
  RETURN jsonb_build_object(
    'found', true,
    'id', v.id,
    'code', v.code,
    'store_id', v.store_id,
    'store_name', v_store_name,
    'initial_amount_cents', v.initial_amount_cents,
    'balance_cents', v.balance_cents,
    'balance', v.balance_cents / 100.0,
    'status', v.status,
    'expires_at', v.expires_at,
    'pin_limit_cents', public.pdv_voucher_pin_limit_cents(_store_id));
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_voucher_lookup(uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_voucher_lookup(uuid, text)
  TO authenticated, service_role;

-- Cancelar vale (PIN de gerente sempre, Auditoria, ledger).
CREATE OR REPLACE FUNCTION public.pdv_voucher_cancel(
  _store_id uuid, _code text, _manager_pin text DEFAULT NULL,
  _reason text DEFAULT NULL, _operator_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_code text := public.pdv_voucher_normalize_code(_code);
  v record;
  v_manager jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(_store_id);
  END IF;
  SELECT * INTO v FROM public.customer_credits
   WHERE store_id = _store_id AND upper(code) = v_code FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'voucher_not_found: vale não encontrado nesta loja';
  END IF;
  IF v.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', true, 'idempotent', true,
                              'code', v.code, 'status', v.status);
  END IF;
  v_manager := CASE
    WHEN COALESCE(auth.role(), '') = 'service_role'
      THEN jsonb_build_object('operator_id', NULL, 'name', NULL)
    ELSE public.apparel_assert_manager(_store_id, _manager_pin) END;
  UPDATE public.customer_credits
     SET cancelled_at = now(), status = 'cancelled'
   WHERE id = v.id;
  INSERT INTO public.voucher_movements (
    voucher_id, store_id, type, amount_cents,
    balance_before_cents, balance_after_cents,
    operator_id, manager_id, reason, idempotency_key)
  VALUES (v.id, _store_id, 'cancel', v.balance_cents,
          v.balance_cents, v.balance_cents,
          _operator_id,
          NULLIF(v_manager->>'operator_id', '')::uuid,
          left(NULLIF(btrim(COALESCE(_reason, '')), ''), 200),
          'cancel:' || v.id::text)
  ON CONFLICT (idempotency_key) DO NOTHING;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, authorized_by_operator_id,
    authorized_by_name, amount, reason, detail, reference_id,
    metadata, created_by)
  VALUES (_store_id, 'vale_credito_cancelado', _operator_id,
          NULLIF(v_manager->>'operator_id', '')::uuid,
          v_manager->>'name', v.balance_cents / 100.0,
          left(NULLIF(btrim(COALESCE(_reason, '')), ''), 200),
          format('Vale %s cancelado (saldo %s)', v.code,
                 v.balance_cents / 100.0),
          v.id,
          jsonb_build_object('code', v.code,
                             'balance_cents', v.balance_cents),
          auth.uid());
  RETURN jsonb_build_object('ok', true, 'code', v.code,
                            'status', 'cancelled',
                            'balance_cents', v.balance_cents);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_voucher_cancel(uuid, text, text, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_voucher_cancel(uuid, text, text, text, uuid)
  TO authenticated, service_role;

-- Estorno do resgate de uma venda cancelada: devolve o saldo uma
-- única vez por resgate (idempotency refund:<movimento>).
CREATE OR REPLACE FUNCTION public.pdv_voucher_refund_sale(_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_order record;
  v_move record;
  v_credit record;
  v_total_cents bigint := 0;
  v_count integer := 0;
BEGIN
  SELECT id, store_id, status INTO v_order
    FROM public.orders WHERE id = _order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found';
  END IF;
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND auth.uid() IS NOT NULL THEN
    PERFORM public.pdv_assert_store_owner(v_order.store_id);
  END IF;
  FOR v_move IN
    SELECT * FROM public.voucher_movements
     WHERE sale_id = _order_id AND type = 'redeem'
     ORDER BY created_at
  LOOP
    IF EXISTS (
      SELECT 1 FROM public.voucher_movements
       WHERE idempotency_key = 'refund:' || v_move.id::text
    ) THEN
      CONTINUE;
    END IF;
    SELECT * INTO v_credit FROM public.customer_credits
     WHERE id = v_move.voucher_id FOR UPDATE;
    IF NOT FOUND THEN CONTINUE; END IF;
    -- Vale cancelado depois do resgate não ressuscita saldo.
    IF v_credit.status = 'cancelled' THEN CONTINUE; END IF;
    UPDATE public.customer_credits
       SET balance = (v_credit.balance_cents + v_move.amount_cents) / 100.0,
           used_at = NULL,
           status = CASE
             WHEN v_credit.expires_at IS NOT NULL
                  AND v_credit.expires_at <= now() THEN 'expired'
             WHEN v_credit.balance_cents + v_move.amount_cents
                  >= v_credit.initial_amount_cents THEN 'active'
             ELSE 'partially_redeemed' END
     WHERE id = v_credit.id;
    INSERT INTO public.voucher_movements (
      voucher_id, store_id, type, amount_cents,
      balance_before_cents, balance_after_cents, sale_id, reason,
      idempotency_key)
    VALUES (v_credit.id, v_credit.store_id, 'refund',
            v_move.amount_cents, v_credit.balance_cents,
            v_credit.balance_cents + v_move.amount_cents,
            _order_id, 'venda cancelada: saldo devolvido ao vale',
            'refund:' || v_move.id::text)
    ON CONFLICT (idempotency_key) DO NOTHING;
    INSERT INTO public.pdv_audit_events (
      store_id, event_type, amount, detail, reference_id, metadata,
      created_by)
    VALUES (v_credit.store_id, 'vale_credito_estornado',
            v_move.amount_cents / 100.0,
            format('Vale %s: %s devolvidos pelo cancelamento da venda (saldo %s)',
                   v_credit.code, v_move.amount_cents / 100.0,
                   (v_credit.balance_cents + v_move.amount_cents) / 100.0),
            _order_id,
            jsonb_build_object(
              'code', v_credit.code,
              'amount_cents', v_move.amount_cents,
              'balance_before_cents', v_credit.balance_cents,
              'balance_after_cents',
                v_credit.balance_cents + v_move.amount_cents),
            auth.uid());
    v_total_cents := v_total_cents + v_move.amount_cents;
    v_count := v_count + 1;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'refunded_count', v_count,
                            'refunded_cents', v_total_cents);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_voucher_refund_sale(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_voucher_refund_sale(uuid)
  TO authenticated, service_role;

-- Cancelamento por qualquer caminho que vire status='cancelado'
-- devolve o saldo na mesma transação.
CREATE OR REPLACE FUNCTION public.trg_voucher_refund_on_order_cancel()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.status::text = 'cancelado'
     AND COALESCE(OLD.status::text, '') <> 'cancelado' THEN
    PERFORM public.pdv_voucher_refund_sale(NEW.id);
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_voucher_refund_on_order_cancel
  ON public.orders;
CREATE TRIGGER trg_voucher_refund_on_order_cancel
  AFTER UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.trg_voucher_refund_on_order_cancel();

-- ── 5) Resgate: trava + validação, depois baixa no ledger ──────────
-- O wrapper trava a linha do vale ANTES de criar a venda: dois
-- caixas resgatando o mesmo vale serializam no FOR UPDATE e o
-- segundo enxerga o saldo já baixado. Nunca negativo, nunca dobrado.
CREATE OR REPLACE FUNCTION public.pdv_voucher_lock_validate(
  _store_id uuid, _code text, _amount_cents bigint,
  _manager_pin text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_code text := public.pdv_voucher_normalize_code(_code);
  v record;
  v_manager jsonb := jsonb_build_object('operator_id', NULL, 'name', NULL);
  v_limit bigint;
BEGIN
  IF _amount_cents IS NULL OR _amount_cents <= 0 THEN
    RAISE EXCEPTION 'voucher_invalid_amount: informe quanto do vale entra na venda';
  END IF;
  SELECT * INTO v FROM public.customer_credits
   WHERE store_id = _store_id AND upper(code) = v_code FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'voucher_not_found: vale não encontrado nesta loja (vale de outra loja não é aceito aqui)';
  END IF;
  PERFORM public.pdv_voucher_expire_if_due(v.id);
  SELECT * INTO v FROM public.customer_credits
   WHERE id = v.id FOR UPDATE;
  IF v.status = 'cancelled' THEN
    RAISE EXCEPTION 'voucher_cancelled: vale % foi cancelado', v.code;
  END IF;
  IF v.status = 'expired'
     OR (v.expires_at IS NOT NULL AND v.expires_at <= now()) THEN
    RAISE EXCEPTION 'voucher_expired: vale % venceu em %',
      v.code, to_char(v.expires_at, 'DD/MM/YYYY');
  END IF;
  IF v.balance_cents <= 0 OR v.status = 'redeemed' THEN
    RAISE EXCEPTION 'voucher_redeemed: vale % já foi usado por completo', v.code;
  END IF;
  IF _amount_cents > v.balance_cents THEN
    RAISE EXCEPTION 'voucher_insufficient_balance: vale % tem saldo de % e a venda pede %',
      v.code, v.balance_cents / 100.0, _amount_cents / 100.0;
  END IF;
  v_limit := public.pdv_voucher_pin_limit_cents(_store_id);
  IF _amount_cents > v_limit
     AND COALESCE(auth.role(), '') <> 'service_role' THEN
    v_manager := public.apparel_assert_manager(_store_id, _manager_pin);
  END IF;
  RETURN jsonb_build_object(
    'voucher_id', v.id, 'code', v.code,
    'balance_before_cents', v.balance_cents,
    'initial_amount_cents', v.initial_amount_cents,
    'expires_at', v.expires_at,
    'pin_limit_cents', v_limit,
    'manager_id', NULLIF(v_manager->>'operator_id', ''),
    'manager_name', v_manager->>'name');
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_voucher_lock_validate(uuid, text, bigint, text)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.pdv_voucher_redeem_internal(
  _store_id uuid, _voucher_id uuid, _amount_cents bigint,
  _sale_id uuid, _session_id uuid, _operator_id uuid,
  _manager_id uuid, _manager_name text, _idempotency_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v record;
  v_after bigint;
  v_operator_name text;
  v_existing record;
BEGIN
  SELECT * INTO v_existing FROM public.voucher_movements
   WHERE idempotency_key = _idempotency_key;
  IF FOUND THEN
    SELECT * INTO v FROM public.customer_credits WHERE id = _voucher_id;
    RETURN jsonb_build_object(
      'ok', true, 'idempotent', true, 'code', v.code,
      'amount_cents', v_existing.amount_cents,
      'balance_after_cents', v.balance_cents,
      'sale_id', v_existing.sale_id);
  END IF;
  SELECT * INTO v FROM public.customer_credits
   WHERE id = _voucher_id AND store_id = _store_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'voucher_not_found: vale não encontrado nesta loja';
  END IF;
  IF _amount_cents > v.balance_cents THEN
    RAISE EXCEPTION 'voucher_insufficient_balance: saldo do vale mudou, confira e tente de novo';
  END IF;
  v_after := v.balance_cents - _amount_cents;
  UPDATE public.customer_credits
     SET balance = v_after / 100.0,
         used_at = CASE WHEN v_after = 0 THEN now() ELSE used_at END,
         status = CASE WHEN v_after = 0 THEN 'redeemed'
                       ELSE 'partially_redeemed' END
   WHERE id = v.id;
  INSERT INTO public.voucher_movements (
    voucher_id, store_id, type, amount_cents,
    balance_before_cents, balance_after_cents, sale_id, session_id,
    operator_id, manager_id, reason, idempotency_key)
  VALUES (v.id, _store_id, 'redeem', _amount_cents,
          v.balance_cents, v_after, _sale_id, _session_id,
          _operator_id, _manager_id, 'resgate no Receber',
          _idempotency_key);
  SELECT name INTO v_operator_name FROM public.pdv_operators
   WHERE id = _operator_id AND store_id = _store_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, detail,
    reference_id, session_id, metadata, created_by)
  VALUES (_store_id, 'vale_credito_resgatado',
          CASE WHEN v_operator_name IS NULL THEN NULL ELSE _operator_id END,
          v_operator_name, _manager_id, _manager_name,
          _amount_cents / 100.0,
          format('Vale %s resgatado: %s (saldo %s → %s)',
                 v.code, _amount_cents / 100.0,
                 v.balance_cents / 100.0, v_after / 100.0),
          _sale_id, _session_id,
          jsonb_build_object(
            'code', v.code, 'amount_cents', _amount_cents,
            'balance_before_cents', v.balance_cents,
            'balance_after_cents', v_after),
          auth.uid());
  RETURN jsonb_build_object(
    'ok', true, 'idempotent', false, 'code', v.code,
    'amount_cents', _amount_cents,
    'balance_before_cents', v.balance_cents,
    'balance_after_cents', v_after, 'sale_id', _sale_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_voucher_redeem_internal(
  uuid, uuid, bigint, uuid, uuid, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;

-- Forma de pagamento vale_credito na lista fechada do PDV.
CREATE OR REPLACE FUNCTION public.pdv_normalize_payment_method(
  _method text, _context text DEFAULT 'pdv')
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  m text := regexp_replace(lower(btrim(COALESCE(_method, ''))), '[\s\-]+', '_', 'g');
BEGIN
  -- CORREÇÃO NA APLICAÇÃO (20/12/2026, ensaio): a versão do arquivo
  -- apagava pix_manual/pix_loja e mudava 'pix' de pix_manual para
  -- maquininha_pix, regredindo a definição viva. Ramos do Pix
  -- restaurados exatamente como estavam; só o vale é novo.
  RETURN CASE
    WHEN m IN ('dinheiro', 'cash', 'especie', 'espécie') THEN 'dinheiro'
    WHEN m IN ('pix_manual', 'pix_loja')
      THEN CASE WHEN _context = 'manual' THEN 'pix_machine' ELSE 'pix_manual' END
    WHEN m IN ('maquininha_pix', 'pix_machine', 'pix_maquininha')
      THEN CASE WHEN _context = 'manual' THEN 'pix_machine' ELSE 'maquininha_pix' END
    WHEN m = 'pix'
      THEN CASE WHEN _context = 'manual' THEN 'pix_machine' ELSE 'pix_manual' END
    WHEN m IN ('maquininha_credito', 'cartao_credito', 'credito', 'cartao', 'card')
      THEN CASE WHEN _context = 'manual' THEN 'cartao_credito' ELSE 'maquininha_credito' END
    WHEN m IN ('maquininha_debito', 'cartao_debito', 'debito')
      THEN CASE WHEN _context = 'manual' THEN 'cartao_debito' ELSE 'maquininha_debito' END
    WHEN m IN ('fiado', 'a_prazo', 'prazo', 'crediario') THEN 'fiado'
    WHEN m IN ('vale_credito', 'vale', 'voucher', 'credito_loja',
               'vale_troca') THEN 'vale_credito'
    ELSE NULL
  END;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_normalize_payment_method(text, text)
  FROM PUBLIC, anon, authenticated;

-- ── 6) Wrappers atômicos venda/comanda + vale ──────────────────────
-- O corpo atual vira *_core_boutique (sem execução direta do
-- authenticated: chamar o core com vale pularia o resgate). Sem
-- vale no pagamento, o wrapper delega sem mudar nada — PDV comum
-- segue o mesmo caminho de antes.
DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'pdv_finalize_sale_core_boutique'
  ) THEN
    ALTER FUNCTION public.pdv_finalize_sale(jsonb)
      RENAME TO pdv_finalize_sale_core_boutique;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'pdv_close_tab_core_boutique'
  ) THEN
    ALTER FUNCTION public.pdv_close_tab(
      uuid, uuid, jsonb, numeric, numeric, text, numeric, text)
      RENAME TO pdv_close_tab_core_boutique;
  END IF;
END
$do$;
REVOKE ALL ON FUNCTION public.pdv_finalize_sale_core_boutique(jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_finalize_sale_core_boutique(jsonb)
  TO service_role;
REVOKE ALL ON FUNCTION public.pdv_close_tab_core_boutique(
  uuid, uuid, jsonb, numeric, numeric, text, numeric, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_close_tab_core_boutique(
  uuid, uuid, jsonb, numeric, numeric, text, numeric, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.pdv_finalize_sale(_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id uuid := NULLIF(_payload->>'store_id', '')::uuid;
  v_session_id uuid := NULLIF(_payload->>'session_id', '')::uuid;
  v_operator_id uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_payments jsonb := COALESCE(_payload->'payments', '[]'::jsonb);
  v_voucher_payments jsonb;
  v_payment jsonb;
  v_amount_cents bigint;
  v_code text;
  v_key text;
  v_lock jsonb;
  v_result jsonb;
  v_order_id uuid;
  v_redeem jsonb;
  v_existing record;
BEGIN
  SELECT COALESCE(jsonb_agg(p), '[]'::jsonb) INTO v_voucher_payments
    FROM jsonb_array_elements(v_payments) p
   WHERE public.pdv_normalize_payment_method(p->>'method', 'pdv')
         = 'vale_credito';
  IF jsonb_array_length(v_voucher_payments) = 0 THEN
    RETURN public.pdv_finalize_sale_core_boutique(_payload);
  END IF;
  IF jsonb_array_length(v_voucher_payments) > 1 THEN
    RAISE EXCEPTION 'voucher_multiple: use um vale por venda';
  END IF;
  v_payment := v_voucher_payments->0;
  v_code := COALESCE(NULLIF(v_payment->>'voucher_code', ''),
                     NULLIF(_payload->>'voucher_code', ''));
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'voucher_code_required: informe o código do vale';
  END IF;
  IF (v_payment->>'amount')::numeric IS NULL
     OR ROUND((v_payment->>'amount')::numeric * 100)
        <> (v_payment->>'amount')::numeric * 100 THEN
    RAISE EXCEPTION 'voucher_invalid_amount: valor do vale precisa fechar em centavos';
  END IF;
  v_amount_cents := ROUND((v_payment->>'amount')::numeric * 100)::bigint;
  v_key := COALESCE(
    NULLIF(btrim(COALESCE(_payload->>'voucher_idempotency_key', '')), ''),
    NULLIF(btrim(COALESCE(v_payment->>'voucher_idempotency_key', '')), ''),
    CASE WHEN NULLIF(_payload->>'client_uuid', '') IS NOT NULL
         THEN 'redeem:client:' || (_payload->>'client_uuid')
         END);
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'voucher_idempotency_required: resgate precisa de chave de idempotência';
  END IF;
  IF v_key NOT LIKE 'redeem:%' THEN
    v_key := 'redeem:' || v_key;
  END IF;
  -- Dono conferido antes do replay: conhecer a chave não revela
  -- venda de outra loja.
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_store_id);
  END IF;
  -- Replay do mesmo gesto: devolve a venda já criada, sem resgatar
  -- de novo (o front mantém a chave até o sucesso).
  SELECT * INTO v_existing FROM public.voucher_movements
   WHERE idempotency_key = v_key AND type = 'redeem';
  IF FOUND AND v_existing.sale_id IS NOT NULL
     AND v_existing.store_id = v_store_id THEN
    RETURN jsonb_build_object(
      'order_id', v_existing.sale_id, 'idempotent', true,
      'stock_decremented', true,
      'voucher', jsonb_build_object(
        'code', v_code, 'amount_cents', v_existing.amount_cents,
        'balance_after_cents', v_existing.balance_after_cents));
  END IF;
  v_lock := public.pdv_voucher_lock_validate(
    v_store_id, v_code, v_amount_cents,
    NULLIF(_payload->>'voucher_manager_pin', ''));
  v_result := public.pdv_finalize_sale_core_boutique(_payload);
  v_order_id := NULLIF(v_result->>'order_id', '')::uuid;
  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'voucher_sale_failed: venda não foi criada, vale não foi usado';
  END IF;
  v_redeem := public.pdv_voucher_redeem_internal(
    v_store_id, (v_lock->>'voucher_id')::uuid, v_amount_cents,
    v_order_id, v_session_id, v_operator_id,
    NULLIF(v_lock->>'manager_id', '')::uuid, v_lock->>'manager_name',
    v_key);
  RETURN v_result || jsonb_build_object('voucher', v_redeem);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_finalize_sale(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_finalize_sale(jsonb)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pdv_close_tab(
  _tab_id uuid, _session_id uuid, _payments jsonb,
  _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0,
  _manager_pin text DEFAULT NULL::text,
  _cash_received numeric DEFAULT NULL::numeric,
  _cash_manager_pin text DEFAULT NULL::text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id uuid;
  v_voucher_payments jsonb;
  v_payment jsonb;
  v_amount_cents bigint;
  v_code text;
  v_key text;
  v_lock jsonb;
  v_order_id uuid;
  v_existing record;
BEGIN
  SELECT COALESCE(jsonb_agg(p), '[]'::jsonb) INTO v_voucher_payments
    FROM jsonb_array_elements(COALESCE(_payments, '[]'::jsonb)) p
   WHERE public.pdv_normalize_payment_method(p->>'method', 'pdv')
         = 'vale_credito';
  IF jsonb_array_length(v_voucher_payments) = 0 THEN
    RETURN public.pdv_close_tab_core_boutique(
      _tab_id, _session_id, _payments, _pdv_discount,
      _commission_rate, _manager_pin, _cash_received,
      _cash_manager_pin);
  END IF;
  IF jsonb_array_length(v_voucher_payments) > 1 THEN
    RAISE EXCEPTION 'voucher_multiple: use um vale por venda';
  END IF;
  v_payment := v_voucher_payments->0;
  v_code := NULLIF(v_payment->>'voucher_code', '');
  v_key := NULLIF(btrim(COALESCE(
    v_payment->>'voucher_idempotency_key', '')), '');
  IF v_code IS NULL OR v_key IS NULL THEN
    RAISE EXCEPTION 'voucher_code_required: informe código e chave do vale';
  END IF;
  IF v_key NOT LIKE 'redeem:%' THEN
    v_key := 'redeem:' || v_key;
  END IF;
  SELECT store_id INTO v_store_id FROM public.pdv_tabs WHERE id = _tab_id;
  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'tab_not_found_or_closed';
  END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_store_id);
  END IF;
  SELECT * INTO v_existing FROM public.voucher_movements
   WHERE idempotency_key = v_key AND type = 'redeem';
  IF FOUND AND v_existing.sale_id IS NOT NULL
     AND v_existing.store_id = v_store_id THEN
    RETURN v_existing.sale_id;
  END IF;
  IF (v_payment->>'amount')::numeric IS NULL
     OR ROUND((v_payment->>'amount')::numeric * 100)
        <> (v_payment->>'amount')::numeric * 100 THEN
    RAISE EXCEPTION 'voucher_invalid_amount: valor do vale precisa fechar em centavos';
  END IF;
  v_amount_cents := ROUND((v_payment->>'amount')::numeric * 100)::bigint;
  v_lock := public.pdv_voucher_lock_validate(
    v_store_id, v_code, v_amount_cents,
    NULLIF(v_payment->>'voucher_manager_pin', ''));
  v_order_id := public.pdv_close_tab_core_boutique(
    _tab_id, _session_id, _payments, _pdv_discount,
    _commission_rate, _manager_pin, _cash_received, _cash_manager_pin);
  PERFORM public.pdv_voucher_redeem_internal(
    v_store_id, (v_lock->>'voucher_id')::uuid, v_amount_cents,
    v_order_id, _session_id,
    NULLIF(v_payment->>'operator_id', '')::uuid,
    NULLIF(v_lock->>'manager_id', '')::uuid, v_lock->>'manager_name',
    v_key);
  RETURN v_order_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_close_tab(
  uuid, uuid, jsonb, numeric, numeric, text, numeric, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_tab(
  uuid, uuid, jsonb, numeric, numeric, text, numeric, text)
  TO authenticated, service_role;

-- Legado apparel_apply_credit: continua existindo (compatibilidade),
-- mas agora com lock, loja do pedido conferida, validade/status e
-- ledger idempotente por pedido — repetir não baixa duas vezes.
-- CORREÇÃO NA APLICAÇÃO (20/12/2026, ensaio): o caminho legado não
-- tinha canal de PIN, então vale acima do limite (padrão R$ 100)
-- caía em manager_pin_required sem saída para front antigo em
-- cache. _manager_pin opcional (default NULL) mantém a chamada de
-- 3 argumentos resolvendo nesta função e dá saída com PIN; sem PIN
-- acima do limite continua bloqueado (não vira bypass do limite).
-- service_role passa direto no dono, como nas demais RPCs do PDV.
DROP FUNCTION IF EXISTS public.apparel_apply_credit(uuid, uuid, numeric);
CREATE FUNCTION public.apparel_apply_credit(
  _credit_id uuid, _order_id uuid, _amount numeric,
  _manager_pin text DEFAULT NULL)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_credit record;
  v_order_store uuid;
  v_amount_cents bigint := ROUND(COALESCE(_amount, 0) * 100)::bigint;
  v_result jsonb;
BEGIN
  IF _amount IS NULL OR _amount <= 0
     OR ROUND(_amount * 100) <> _amount * 100 THEN
    RAISE EXCEPTION 'voucher_invalid_amount: valor do vale precisa fechar em centavos';
  END IF;
  SELECT * INTO v_credit FROM public.customer_credits
   WHERE id = _credit_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'credit_not_found'; END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_credit.store_id);
  END IF;
  SELECT store_id INTO v_order_store FROM public.orders WHERE id = _order_id;
  IF v_order_store IS NULL OR v_order_store <> v_credit.store_id THEN
    RAISE EXCEPTION 'voucher_other_store: pedido não é da loja do vale';
  END IF;
  PERFORM public.pdv_voucher_lock_validate(
    v_credit.store_id, v_credit.code, v_amount_cents, _manager_pin);
  v_result := public.pdv_voucher_redeem_internal(
    v_credit.store_id, v_credit.id, v_amount_cents, _order_id,
    NULL, NULL, NULL, NULL,
    'redeem:legacy-apply:' || _order_id::text || ':' || _credit_id::text);
  RETURN (v_result->>'balance_after_cents')::bigint / 100.0;
END;
$function$;
REVOKE ALL ON FUNCTION public.apparel_apply_credit(uuid, uuid, numeric, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apparel_apply_credit(uuid, uuid, numeric, text)
  TO authenticated, service_role;

-- Listagem por telefone respeita status (cancelado/expirado fora).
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
      AND balance_cents > 0
      AND status IN ('active', 'partially_redeemed')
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

-- ── 7) Resumo do fechamento: vale separado do dinheiro ─────────────
CREATE OR REPLACE FUNCTION public.pdv_closing_voucher_summary(
  _store_id uuid, _session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_session record;
  v_from timestamptz;
  v_to timestamptz;
  v_gross bigint;
  v_discount bigint;
  v_returns bigint;
  v_issued bigint;
  v_redeemed bigint;
  v_refunded bigint;
  v_open bigint;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(_store_id);
  END IF;
  SELECT * INTO v_session FROM public.pdv_sessions
   WHERE id = _session_id AND store_id = _store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'session_not_found'; END IF;
  v_from := v_session.opened_at;
  v_to := COALESCE(v_session.closed_at, now());
  SELECT COALESCE(SUM(ROUND(subtotal * 100)), 0)::bigint,
         COALESCE(SUM(ROUND(COALESCE(pdv_discount, 0) * 100)), 0)::bigint
    INTO v_gross, v_discount
    FROM public.orders
   WHERE pdv_session_id = _session_id AND store_id = _store_id
     AND status::text <> 'cancelado';
  SELECT COALESCE(SUM(ROUND(amount * 100)), 0)::bigint INTO v_returns
    FROM public.apparel_returns
   WHERE store_id = _store_id
     AND created_at >= v_from AND created_at <= v_to;
  SELECT
    COALESCE(SUM(amount_cents) FILTER (WHERE type = 'issue'), 0),
    COALESCE(SUM(amount_cents) FILTER (WHERE type = 'redeem'), 0),
    COALESCE(SUM(amount_cents) FILTER (WHERE type = 'refund'), 0)
    INTO v_issued, v_redeemed, v_refunded
    FROM public.voucher_movements
   WHERE store_id = _store_id
     AND created_at >= v_from AND created_at <= v_to;
  SELECT COALESCE(SUM(balance_cents), 0)::bigint INTO v_open
    FROM public.customer_credits
   WHERE store_id = _store_id
     AND status IN ('active', 'partially_redeemed')
     AND balance_cents > 0
     AND (expires_at IS NULL OR expires_at > now());
  RETURN jsonb_build_object(
    'gross_cents', v_gross,
    'discount_cents', v_discount,
    'returns_cents', v_returns,
    'voucher_issued_cents', v_issued,
    'voucher_redeemed_cents', v_redeemed - v_refunded,
    'voucher_refunded_cents', v_refunded,
    'voucher_open_cents', v_open);
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_closing_voucher_summary(uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_closing_voucher_summary(uuid, uuid)
  TO authenticated, service_role;

-- Histórico de eventos vale/troca/devolução da loja (item 4).
CREATE OR REPLACE FUNCTION public.pdv_voucher_history(
  _store_id uuid, _limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_rows jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(_store_id);
  END IF;
  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT vm.id, vm.type, vm.amount_cents, vm.balance_before_cents,
           vm.balance_after_cents, vm.sale_id, vm.reason,
           vm.created_at, c.code
      FROM public.voucher_movements vm
      JOIN public.customer_credits c ON c.id = vm.voucher_id
     WHERE vm.store_id = _store_id
     ORDER BY vm.created_at DESC
     LIMIT LEAST(GREATEST(COALESCE(_limit, 50), 1), 200)
  ) t;
  RETURN v_rows;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_voucher_history(uuid, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_voucher_history(uuid, integer)
  TO authenticated, service_role;

-- ── 8) Tipo do produto: simple | variant_model ─────────────────────
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS pdv_product_type text;
UPDATE public.products p
   SET pdv_product_type = CASE
         WHEN EXISTS (
           SELECT 1 FROM public.product_variants v
            WHERE v.product_id = p.id)
           THEN 'variant_model' ELSE 'simple' END
 WHERE p.pdv_product_type IS NULL;
ALTER TABLE public.products
  ALTER COLUMN pdv_product_type SET DEFAULT 'simple';
UPDATE public.products
   SET pdv_product_type = COALESCE(pdv_product_type, 'simple');
ALTER TABLE public.products
  ALTER COLUMN pdv_product_type SET NOT NULL;
ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_pdv_product_type_check;
ALTER TABLE public.products
  ADD CONSTRAINT products_pdv_product_type_check
  CHECK (pdv_product_type IN ('simple', 'variant_model'));

CREATE OR REPLACE FUNCTION public.trg_variant_product_type()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_product uuid := COALESCE(NEW.product_id, OLD.product_id);
BEGIN
  UPDATE public.products p
     SET pdv_product_type = CASE
           WHEN EXISTS (
             SELECT 1 FROM public.product_variants v
              WHERE v.product_id = p.id)
             THEN 'variant_model' ELSE 'simple' END
   WHERE p.id = v_product;
  RETURN COALESCE(NEW, OLD);
END;
$function$;

DROP TRIGGER IF EXISTS trg_variant_product_type
  ON public.product_variants;
CREATE TRIGGER trg_variant_product_type
  AFTER INSERT OR DELETE ON public.product_variants
  FOR EACH ROW EXECUTE FUNCTION public.trg_variant_product_type();

-- Criar modelo: categoria padrão do segmento boutique. Seção
-- ausente ou de outro segmento (ex.: Mercearia, a primeira da
-- lista) não recebe o modelo: cai em "Boutique/Roupas" da loja,
-- criada se ainda não existir. Estoque inicial e SKU seguem o
-- corpo de 20261220130000.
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
  _section uuid := _section_id;
  _section_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = _store_id AND owner_id = auth.uid())
     AND NOT public.is_platform_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Sem permissão para criar produto nessa loja.';
  END IF;
  PERFORM public.apparel_assert_unique_skus(_store_id, _variants);

  SELECT name INTO _section_name FROM public.menu_sections
   WHERE id = _section AND store_id = _store_id;
  IF _section IS NULL OR _section_name IS NULL
     OR lower(_section_name) NOT LIKE '%boutique%'
     AND lower(_section_name) NOT LIKE '%roupa%'
     AND lower(_section_name) NOT LIKE '%modelo%' THEN
    SELECT id INTO _section FROM public.menu_sections
     WHERE store_id = _store_id
       AND (lower(name) LIKE '%boutique%'
            OR lower(name) LIKE '%roupa%'
            OR lower(name) LIKE '%modelo%')
     ORDER BY sort_order NULLS LAST, name
     LIMIT 1;
    IF _section IS NULL THEN
      INSERT INTO public.menu_sections (store_id, name, sort_order)
      VALUES (_store_id, 'Boutique/Roupas', 0)
      RETURNING id INTO _section;
    END IF;
  END IF;

  INSERT INTO public.products (
    store_id, name, price, section_id, image_url, is_available,
    pdv_product_type)
  VALUES (_store_id, _name, _price, _section, _image_url, true,
          'variant_model')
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
