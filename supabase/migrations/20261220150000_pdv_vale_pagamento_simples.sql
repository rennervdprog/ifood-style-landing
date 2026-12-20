-- Resíduos boutique final, item 1 (20/12/2026): pagamento SIMPLES
-- com vale-crédito.
--
-- Sintoma (E2E 20/12): venda R$ 50, vale R$ 25, recebido R$ 25 em
-- dinheiro no pagamento simples → recusa "valor recebido menor
-- que o total". No dividido funcionava. Causa: o núcleo da venda
-- (pdv_finalize_sale_core_boutique, corpo de 20261220000000)
-- chama pdv_assert_cash_received(store, v_total, cash_received)
-- com o TOTAL CHEIO, ignorando a parcela vale_credito dos
-- pagamentos. No dividido cash_received vai NULL e a regra nem
-- roda — por isso só o simples quebrava. O troco da Auditoria
-- (recebido − total) tinha o mesmo defeito.
--
-- Regra única (espelho de src/pages/pdv/state/pdvPaymentCalc.ts,
-- tudo em centavos):
--   total_cents       = subtotal_cents − discount_cents
--   voucher_applied   <= min(saldo, total)   [lock na linha do vale]
--   amount_due_cents  = total − voucher_applied
--   cash_received     >= amount_due (quando dinheiro simples)
--   change            = cash_received − amount_due
--   vale + dinheiro + Pix + cartão = total   [já conferido no núcleo]
-- O servidor recalcula amount_due dos PAGAMENTOS (nunca confia
-- num campo solto da UI) e a faixa do recebido absurdo passa a
-- medir sobre a falta, igual à tela.
--
-- Como: NÃO reescreve o corpo vivo dos núcleos (ele pode ter
-- correções que o arquivo do repo não tem). Troca cirúrgica, com
-- guarda, só nos pontos da conta:
--   1) pdv_voucher_amount_in_payments(payments): soma da parcela
--      vale_credito normalizada, em reais (numeric, centavos
--      exatos — o wrapper já exige valor fechado em centavos).
--   2) Nos dois núcleos (venda e comanda): o total passado ao
--      assert vira (total − vale) e o troco da Auditoria vira
--      recebido − (total − vale). Se o padrão esperado não for
--      encontrado no corpo vivo, a migration ABORTA sem aplicar
--      nada (transação) — nunca aplica pela metade.
--   3) pdv_assert_cash_received: mesma regra/faixas, mas a recusa
--      por falta diz o valor exato: "faltam R$ X para fechar o
--      pagamento" (o front mostra a frase do servidor).
-- Idempotente: rodar de novo não troca duas vezes (marcador
-- pdv_voucher_amount_in_payments no corpo = já aplicado).
--
-- Rollback: reverter as trocas do item 2 (amount_due → total) e
-- restaurar pdv_assert_cash_received de 20261220000000; a função
-- do item 1 pode ficar (ninguém chama). Nenhum dado é tocado:
-- saldo/ledger do vale, estoque e cancelamento (trigger de
-- estorno de 20261220140000) não mudam.

-- ── 1) Vale aplicado dentro dos pagamentos ──────────────────────
CREATE OR REPLACE FUNCTION public.pdv_voucher_amount_in_payments(
  _payments jsonb)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT COALESCE(SUM((p->>'amount')::numeric), 0)
    FROM jsonb_array_elements(COALESCE(_payments, '[]'::jsonb)) p
   WHERE public.pdv_normalize_payment_method(p->>'method', 'pdv')
         = 'vale_credito';
$function$;
REVOKE ALL ON FUNCTION public.pdv_voucher_amount_in_payments(jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_voucher_amount_in_payments(jsonb)
  TO service_role;

-- ── 2) Núcleos: assert e troco sobre amount_due ─────────────────
DO $do$
DECLARE
  v_def text;
  v_new text;
BEGIN
  -- Venda (pdv_finalize_sale_core_boutique)
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'pdv_finalize_sale_core_boutique';
  IF v_def IS NULL THEN
    RAISE EXCEPTION
      'pdv_vale_simples: pdv_finalize_sale_core_boutique não existe — aplique 20261220140000 antes';
  END IF;
  IF position('pdv_voucher_amount_in_payments' in v_def) = 0 THEN
    v_new := replace(v_def,
      'v_store_id, v_total, v_cash_received, v_cash_manager_pin',
      'v_store_id, v_total - public.pdv_voucher_amount_in_payments(v_payments), v_cash_received, v_cash_manager_pin');
    v_new := replace(v_new,
      'v_cash_received - v_total',
      'v_cash_received - (v_total - public.pdv_voucher_amount_in_payments(v_payments))');
    IF v_new = v_def
       OR position('pdv_voucher_amount_in_payments(v_payments), v_cash_received' in v_new) = 0 THEN
      RAISE EXCEPTION
        'pdv_vale_simples: padrão do assert não encontrado no núcleo da venda — nada aplicado, conferir o corpo vivo';
    END IF;
    EXECUTE v_new;
  END IF;

  -- Comanda (pdv_close_tab_core_boutique)
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'pdv_close_tab_core_boutique';
  IF v_def IS NULL THEN
    RAISE EXCEPTION
      'pdv_vale_simples: pdv_close_tab_core_boutique não existe — aplique 20261220140000 antes';
  END IF;
  IF position('pdv_voucher_amount_in_payments' in v_def) = 0 THEN
    v_new := replace(v_def,
      '_store, _total, _cash_received, _cash_manager_pin',
      '_store, _total - public.pdv_voucher_amount_in_payments(_payments), _cash_received, _cash_manager_pin');
    v_new := replace(v_new,
      '_cash_received - _total',
      '_cash_received - (_total - public.pdv_voucher_amount_in_payments(_payments))');
    IF v_new = v_def
       OR position('pdv_voucher_amount_in_payments(_payments), _cash_received' in v_new) = 0 THEN
      RAISE EXCEPTION
        'pdv_vale_simples: padrão do assert não encontrado no núcleo da comanda — nada aplicado, conferir o corpo vivo';
    END IF;
    EXECUTE v_new;
  END IF;
END
$do$;

-- ── 3) Assert: falta com valor exato ────────────────────────────
-- Mesmo corpo de 20261220000000; _total agora é o amount_due
-- (total − vale) quando há vale. Só muda a frase da falta.
CREATE OR REPLACE FUNCTION public.pdv_assert_cash_received(
  _store_id uuid, _total numeric, _cash_received numeric,
  _cash_manager_pin text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_limit numeric;
  v_has_manager boolean;
  v_verify jsonb;
  v_authorizer_id uuid;
  v_authorizer_name text;
BEGIN
  -- Payload antigo / Pix / cartao / dividido: sem recebido, sem regra.
  IF _cash_received IS NULL THEN
    RETURN jsonb_build_object('needs_audit', false);
  END IF;
  IF _cash_received > 1000000 THEN
    RAISE EXCEPTION
      'cash_received_too_high: valor recebido de R$ %s acima do máximo de R$ 1.000.000,00; a venda não confirma com esse valor, nem com PIN de gerente — confira o valor digitado',
      replace(to_char(_cash_received, 'FM999999990.00'), '.', ',');
  END IF;
  IF _cash_received < 0
     OR (_total IS NOT NULL
         AND round(_cash_received * 100) < round(_total * 100)) THEN
    -- Item 1 (resíduos boutique final): erro específico com a
    -- falta exata em centavos (amount_due − recebido).
    RAISE EXCEPTION
      'cash_received_below_total: faltam R$ %s para fechar o pagamento; confira o valor entregue pelo cliente',
      replace(
        to_char(
          GREATEST(round(COALESCE(_total, 0) * 100)
                   - round(_cash_received * 100), 0) / 100.0,
          'FM999999990.00'),
        '.', ',');
  END IF;

  -- Faixa A: mais de 10x o total (amount_due) E mais de R$ 200.
  IF NOT (round(_cash_received * 100) > 10 * round(COALESCE(_total, 0) * 100)
          AND _cash_received > 200) THEN
    RETURN jsonb_build_object('needs_audit', false);
  END IF;

  BEGIN
    SELECT (settings->>'pdv_cash_received_limit')::numeric
      INTO v_limit FROM public.stores WHERE id = _store_id;
  EXCEPTION WHEN OTHERS THEN
    v_limit := NULL;
  END;
  IF v_limit IS NULL OR v_limit <= 0 THEN
    v_limit := 1000;
  END IF;

  -- Faixa A sem passar do limite da loja: confirmacao da tela basta.
  IF round(_cash_received * 100) <= round(v_limit * 100) THEN
    RETURN jsonb_build_object('needs_audit', false, 'limit', v_limit);
  END IF;

  -- Faixa B: PIN de gerente + Auditoria. Bootstrap sem gerente nao
  -- tem PIN para pedir; service_role (testes/edge) nao digita PIN.
  SELECT EXISTS (SELECT 1 FROM public.pdv_operators
                  WHERE store_id = _store_id AND role = 'gerente'
                    AND active = true)
    INTO v_has_manager;
  IF v_has_manager AND COALESCE(auth.role(), '') <> 'service_role' THEN
    IF _cash_manager_pin IS NULL OR btrim(_cash_manager_pin) = '' THEN
      RAISE EXCEPTION
        'cash_manager_pin_required: valor recebido de R$ %s muito alto para o total de R$ %s e acima do limite de R$ %s da loja; um gerente precisa autorizar o recebimento com o PIN',
        replace(to_char(_cash_received, 'FM999999990.00'), '.', ','),
        replace(to_char(COALESCE(_total, 0), 'FM999999990.00'), '.', ','),
        replace(to_char(v_limit, 'FM999999990.00'), '.', ',');
    END IF;
    v_verify := public.pdv_verify_manager_pin(_store_id, _cash_manager_pin);
    IF v_verify IS NULL
       OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
      IF v_verify->>'error' = 'pin_locked' THEN
        RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos',
          COALESCE(v_verify->>'retry_after_seconds', '900');
      END IF;
      RAISE EXCEPTION 'cash_manager_pin_invalid';
    END IF;
    v_authorizer_id := NULLIF(v_verify->>'operator_id', '')::uuid;
    v_authorizer_name := v_verify->>'operator_name';
  END IF;

  RETURN jsonb_build_object(
    'needs_audit', true,
    'limit', v_limit,
    'authorizer_id', v_authorizer_id,
    'authorizer_name', v_authorizer_name);
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_assert_cash_received(uuid, numeric, numeric, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_assert_cash_received(uuid, numeric, numeric, text)
  TO authenticated, service_role;
