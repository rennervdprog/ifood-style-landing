-- Cobrança: primeira assinatura do Somente PDV só pelo clique, sem
-- cobrança automática do cron (Termos 7.0, seção 4). O gate em si
-- vive na edge monthly-billing (quem nunca pagou/assinou não recebe
-- Pix do cron, nem proporcional); esta migration fecha o lado da
-- liquidação e da duplicidade #MENS x #ASSIN:
--
-- 1. settle_monthly_subscription_payment conta o mês a partir do
--    MAIOR entre a liquidação e o fim do trial: assinar antecipado
--    nos últimos dias do teste não faz o lojista perder os dias
--    restantes. Pagante renovando (trial vencido há muito) segue
--    liquidação + 1 mês, como em 20261210170000.
-- 2. A liquidação marca pdv_only_first_charge_done: a "primeira
--    cobrança" passa a ser fato do PAGAMENTO, não da emissão de um
--    Pix pelo cron (que marcava a flag mesmo sem pagamento).
-- 3. Ao liquidar, cancela qualquer outra mensalidade #MENS/#ASSIN
--    pendente da mesma loja (duplicada do mesmo ciclo): pagar uma
--    não pode deixar a outra bloqueando o painel no
--    TrialExpiredGuard. #REDE- (rede) e #REP- (repasse) não são
--    tocados.
-- 4. Índice único parcial: no máximo UMA mensalidade #MENS/#ASSIN
--    pendente por loja, para qualquer escritor (cron, clique,
--    manual). Pré-condição conferida em 24/12/2026: zero lojas com
--    duplicada pendente. Se na aplicação houver duplicada, o CREATE
--    INDEX falha e a limpeza vem antes — nunca aplicar por cima.
--
-- Cópia fiel de 20261210170000_billing_same_day_next_month.sql com
-- só os pontos acima alterados.

CREATE OR REPLACE FUNCTION public.settle_monthly_subscription_payment(
  _transaction_id uuid,
  _settled_at timestamptz DEFAULT now()
)
RETURNS TABLE (
  already_applied boolean,
  store_id uuid,
  pdv_commission_decremented numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tx public.financial_transactions%ROWTYPE;
  v_plan_id uuid;
  v_trial_ends_at timestamptz;
  v_pdv_billed numeric := 0;
  v_settled_at timestamptz;
  v_marker text;
BEGIN
  IF _transaction_id IS NULL THEN
    RAISE EXCEPTION 'transaction_id é obrigatório';
  END IF;

  SELECT *
  INTO v_tx
  FROM public.financial_transactions AS ft
  WHERE ft.id = _transaction_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transação não encontrada';
  END IF;

  IF v_tx.transaction_kind <> 'commission_charge'::public.financial_transaction_type
     OR (v_tx.reference_code NOT LIKE '#MENS-%' AND v_tx.reference_code NOT LIKE '#ASSIN-%') THEN
    RAISE EXCEPTION 'A transação não é uma mensalidade';
  END IF;

  v_marker := COALESCE(v_tx.metadata ->> 'monthly_settlement_applied_at', '');
  IF v_tx.status = 'paid' AND v_marker <> '' THEN
    RETURN QUERY SELECT true, v_tx.store_id, 0::numeric;
    RETURN;
  END IF;

  SELECT sp.id, sp.trial_ends_at
  INTO v_plan_id, v_trial_ends_at
  FROM public.store_plans AS sp
  WHERE sp.store_id = v_tx.store_id
    AND sp.is_active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Plano ativo não encontrado para a loja';
  END IF;

  v_pdv_billed := GREATEST(0, COALESCE((v_tx.metadata ->> 'pdv_pending_billed')::numeric, 0));
  v_settled_at := COALESCE(v_tx.settled_at, _settled_at, now());

  UPDATE public.store_plans AS sp
  SET last_billed_at = v_settled_at,
      -- Assinatura antecipada no trial: o mês conta do fim do teste.
      next_billing_date = GREATEST(v_settled_at, COALESCE(v_trial_ends_at, v_settled_at)) + interval '1 month',
      last_billing_attempt_at = NULL,
      pdv_only_first_charge_done = true,
      pdv_commission_pending = GREATEST(0, COALESCE(sp.pdv_commission_pending, 0) - v_pdv_billed),
      updated_at = now()
  WHERE sp.id = v_plan_id;

  UPDATE public.financial_transactions AS ft
  SET status = 'paid',
      settled_at = v_settled_at,
      metadata = COALESCE(ft.metadata, '{}'::jsonb) || jsonb_build_object(
        'monthly_settlement_applied_at', v_settled_at,
        'pdv_commission_decremented', v_pdv_billed
      )
  WHERE ft.id = v_tx.id;

  -- Duplicada do mesmo ciclo (#MENS x #ASSIN): cancela as irmãs
  -- pendentes para o pagamento de uma liberar o painel por inteiro.
  UPDATE public.financial_transactions AS ft
  SET status = 'cancelled',
      metadata = COALESCE(ft.metadata, '{}'::jsonb) || jsonb_build_object(
        'cancelled_reason',
        'duplicada do mesmo ciclo; mensalidade baixada na ' || v_tx.reference_code
      )
  WHERE ft.store_id = v_tx.store_id
    AND ft.id <> v_tx.id
    AND ft.transaction_kind = 'commission_charge'::public.financial_transaction_type
    AND ft.status = 'pending'
    AND (ft.reference_code LIKE '#MENS-%' OR ft.reference_code LIKE '#ASSIN-%');

  RETURN QUERY SELECT false, v_tx.store_id, v_pdv_billed;
END;
$$;

-- Uma única mensalidade pendente por loja, para qualquer escritor.
CREATE UNIQUE INDEX IF NOT EXISTS financial_transactions_one_pending_monthly_per_store
  ON public.financial_transactions (store_id)
  WHERE status = 'pending'
    AND transaction_kind = 'commission_charge'
    AND (reference_code LIKE '#MENS-%' OR reference_code LIKE '#ASSIN-%');
