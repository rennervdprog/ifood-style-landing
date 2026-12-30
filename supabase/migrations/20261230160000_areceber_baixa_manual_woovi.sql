-- A Receber enxerga a fatura pendente + baixa manual segura
-- (auditorias de 30/12/2026, cobrança #ASSIN-573E6D95).
--
-- 1. get_platform_receivables não lia financial_transactions: a
--    mensalidade a receber só existia se next_billing_date já tivesse
--    vencido. Fatura gerada pelo clique (#ASSIN-, vencimento futuro)
--    sumia da tela, sem referência e sem botão "Pago" alcançável.
--    Agora a fatura #MENS-/#ASSIN- pendente entra uma vez só, pelo
--    valor dela (mensalidade + comissão PDV faturada + add-ons -
--    crédito), e o PDV pendente fora da fatura é o resíduo, para a
--    comissão faturada não contar duas vezes. Sem fatura, vale a
--    regra antiga do vencimento. A referência vai no retorno para o
--    cartão da loja exibir.
-- 2. admin_settle_monthly_manually: baixa manual atômica no servidor
--    (a edge cancela na Woovi ANTES e só então chama esta RPC).
--    Grava payout_history, baixa a fatura mais recente com o marcador
--    monthly_settlement_applied_at (o webhook reconhece replay),
--    cancela as irmãs, avança o vencimento como a liquidação normal
--    e desconta a comissão PDV faturada uma vez. Duplo clique sem
--    fatura pendente e vencimento futuro é recusado.
-- 3. settle_monthly_subscription_payment: Pix pago DEPOIS da baixa
--    manual (ou da irmã cancelada como duplicada) não reaplica a
--    liquidação nem some: vira crédito de billing_credit_cents no
--    valor da fatura, uma vez só, sinalizado no metadata. Sem
--    avançar vencimento de novo e sem descontar comissão de novo.

-- ── 1. A Receber com a fatura pendente ──────────────────────────────
DROP FUNCTION IF EXISTS public.get_platform_receivables();

CREATE FUNCTION public.get_platform_receivables()
 RETURNS TABLE(store_id uuid, store_name text, phone text, plan_type text, monthly_fee numeric, next_billing_date date, mensalidade numeric, comissao numeric, entrega_fee numeric, pdv_fee numeric, total numeric, balance_updated_at timestamp with time zone, pending_invoice_reference text, pending_invoice_amount numeric)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    s.id AS store_id,
    s.name AS store_name,
    p.phone AS phone,
    COALESCE(sp.plan_type::text, 'fixed') AS plan_type,
    COALESCE(sp.monthly_fee, 0) AS monthly_fee,
    sp.next_billing_date::date,
    -- Fatura pendente manda no valor (uma vez só); sem fatura, a
    -- regra antiga do vencimento.
    CASE
      WHEN inv.id IS NOT NULL THEN COALESCE(inv.amount, 0)
      WHEN sp.next_billing_date IS NOT NULL
       AND sp.next_billing_date <= CURRENT_DATE
      THEN COALESCE(sp.monthly_fee, 0)
      ELSE 0
    END AS mensalidade,
    COALESCE(sb.comissao_pendente, 0) AS comissao,
    COALESCE(sb.repasse_pendente, 0) AS entrega_fee,
    -- Comissão PDV já faturada dentro da fatura pendente não conta
    -- de novo: aqui só o resíduo acumulado depois da emissão.
    GREATEST(0, COALESCE(sp.pdv_commission_pending, 0)
      - CASE WHEN inv.id IS NOT NULL
          THEN GREATEST(0, COALESCE((inv.metadata ->> 'pdv_pending_billed')::numeric, 0))
          ELSE 0 END) AS pdv_fee,
    (CASE
      WHEN inv.id IS NOT NULL THEN COALESCE(inv.amount, 0)
      WHEN sp.next_billing_date IS NOT NULL
       AND sp.next_billing_date <= CURRENT_DATE
      THEN COALESCE(sp.monthly_fee, 0)
      ELSE 0
    END)
    + COALESCE(sb.comissao_pendente, 0)
    + COALESCE(sb.repasse_pendente, 0)
    + GREATEST(0, COALESCE(sp.pdv_commission_pending, 0)
      - CASE WHEN inv.id IS NOT NULL
          THEN GREATEST(0, COALESCE((inv.metadata ->> 'pdv_pending_billed')::numeric, 0))
          ELSE 0 END) AS total,
    sb.updated_at AS balance_updated_at,
    inv.reference_code AS pending_invoice_reference,
    inv.amount AS pending_invoice_amount
  FROM public.stores s
  LEFT JOIN public.store_balances sb ON sb.store_id = s.id
  LEFT JOIN public.store_plans   sp ON sp.store_id = s.id AND sp.is_active = true
  LEFT JOIN public.profiles      p  ON p.id = s.owner_id
  LEFT JOIN LATERAL (
    SELECT ft.id, ft.reference_code, ft.amount, ft.metadata
    FROM public.financial_transactions ft
    WHERE ft.store_id = s.id
      AND ft.transaction_kind = 'commission_charge'::public.financial_transaction_type
      AND ft.status = 'pending'
      AND (ft.reference_code LIKE '#MENS-%' OR ft.reference_code LIKE '#ASSIN-%')
    ORDER BY ft.created_at DESC
    LIMIT 1
  ) inv ON true
  WHERE public.is_platform_admin(auth.uid())
    AND COALESCE(s.is_test, false) = false
  ORDER BY total DESC NULLS LAST, s.name;
$function$;

REVOKE ALL ON FUNCTION public.get_platform_receivables() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_platform_receivables() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_platform_receivables() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_platform_receivables() TO service_role;

-- ── 2. Baixa manual atômica (chamada pela edge após cancelar na Woovi)
CREATE OR REPLACE FUNCTION public.admin_settle_monthly_manually(
  _store_id uuid,
  _admin_user_id uuid,
  _amount numeric,
  _woovi_cancellations jsonb DEFAULT '[]'::jsonb
)
RETURNS TABLE (
  settled_reference text,
  amount numeric,
  next_billing_date timestamptz,
  cancelled_references text[]
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_store_name text;
  v_plan public.store_plans%ROWTYPE;
  v_newest public.financial_transactions%ROWTYPE;
  v_has_invoice boolean := false;
  v_pdv_billed numeric := 0;
  v_settled_at timestamptz := now();
  v_next timestamptz;
  v_cancelled text[] := ARRAY[]::text[];
  v_expected numeric;
BEGIN
  IF _store_id IS NULL OR _admin_user_id IS NULL THEN
    RAISE EXCEPTION 'store_id e admin_user_id são obrigatórios';
  END IF;
  IF NOT public.is_platform_admin(_admin_user_id) THEN
    RAISE EXCEPTION 'apenas o super admin pode baixar mensalidade manualmente';
  END IF;
  IF _amount IS NULL OR _amount <= 0 THEN
    RAISE EXCEPTION 'valor da baixa manual deve ser positivo';
  END IF;

  SELECT s.name INTO v_store_name FROM public.stores s WHERE s.id = _store_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loja não encontrada';
  END IF;

  SELECT * INTO v_plan
  FROM public.store_plans sp
  WHERE sp.store_id = _store_id AND sp.is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Plano ativo não encontrado para a loja';
  END IF;

  SELECT * INTO v_newest
  FROM public.financial_transactions ft
  WHERE ft.store_id = _store_id
    AND ft.transaction_kind = 'commission_charge'::public.financial_transaction_type
    AND ft.status = 'pending'
    AND (ft.reference_code LIKE '#MENS-%' OR ft.reference_code LIKE '#ASSIN-%')
  ORDER BY ft.created_at DESC
  LIMIT 1
  FOR UPDATE;
  v_has_invoice := FOUND;

  IF v_has_invoice THEN
    v_expected := v_newest.amount;
  ELSE
    -- Sem fatura: só baixa o que já venceu. Vencimento futuro sem
    -- fatura = já baixado/pago neste ciclo (duplo clique não avança
    -- o vencimento duas vezes).
    IF v_plan.next_billing_date IS NOT NULL AND v_plan.next_billing_date > v_settled_at THEN
      RAISE EXCEPTION 'mensalidade já baixada neste ciclo (sem fatura pendente e vencimento futuro)';
    END IF;
    v_expected := COALESCE(v_plan.monthly_fee, 0);
  END IF;

  IF round(_amount, 2) <> round(v_expected, 2) THEN
    RAISE EXCEPTION 'valor da baixa (%) difere do valor devido (%); atualize a tela', _amount, v_expected;
  END IF;

  IF v_has_invoice THEN
    v_pdv_billed := GREATEST(0, COALESCE((v_newest.metadata ->> 'pdv_pending_billed')::numeric, 0));

    UPDATE public.financial_transactions ft
    SET status = 'paid',
        settled_at = v_settled_at,
        metadata = COALESCE(ft.metadata, '{}'::jsonb) || jsonb_build_object(
          'manual_settlement', 'recebido por fora (fora da Woovi); baixa manual super admin ' || to_char(v_settled_at, 'YYYY-MM-DD'),
          'manual_settlement_admin_user_id', _admin_user_id,
          -- Marcador que o webhook usa para reconhecer replay: sem
          -- ele, Pix pago depois reaplicava a liquidação inteira.
          'monthly_settlement_applied_at', v_settled_at,
          'pdv_commission_decremented', v_pdv_billed,
          'woovi_cancellations', COALESCE(_woovi_cancellations, '[]'::jsonb)
        )
    WHERE ft.id = v_newest.id AND ft.status = 'pending';

    WITH cancelled AS (
      UPDATE public.financial_transactions ft
      SET status = 'cancelled',
          metadata = COALESCE(ft.metadata, '{}'::jsonb) || jsonb_build_object(
            'cancelled_reason', 'duplicada do mesmo ciclo; mensalidade baixada manualmente na ' || v_newest.reference_code,
            'manual_settlement_admin_user_id', _admin_user_id,
            'woovi_cancellations', COALESCE(_woovi_cancellations, '[]'::jsonb)
          )
      WHERE ft.store_id = _store_id
        AND ft.id <> v_newest.id
        AND ft.transaction_kind = 'commission_charge'::public.financial_transaction_type
        AND ft.status = 'pending'
        AND (ft.reference_code LIKE '#MENS-%' OR ft.reference_code LIKE '#ASSIN-%')
      RETURNING ft.reference_code
    )
    SELECT COALESCE(array_agg(reference_code), ARRAY[]::text[]) INTO v_cancelled FROM cancelled;
  END IF;

  v_next := GREATEST(v_settled_at, COALESCE(v_plan.trial_ends_at, v_settled_at)) + interval '1 month';

  UPDATE public.store_plans sp
  SET last_billed_at = v_settled_at,
      next_billing_date = v_next,
      last_billing_attempt_at = NULL,
      pdv_only_first_charge_done = true,
      pdv_commission_pending = GREATEST(0, COALESCE(sp.pdv_commission_pending, 0) - v_pdv_billed),
      updated_at = now()
  WHERE sp.id = v_plan.id;

  INSERT INTO public.payout_history (
    entity_type, entity_id, entity_name, amount, payout_type, kind, notes, admin_user_id
  ) VALUES (
    'store', _store_id::text, v_store_name, round(_amount, 2), 'manual', 'mensalidade',
    'Marcado como pago manualmente pelo super admin (Mensalidade)'
      || CASE WHEN v_has_invoice THEN ' ' || v_newest.reference_code ELSE '' END,
    _admin_user_id
  );

  RETURN QUERY SELECT
    CASE WHEN v_has_invoice THEN v_newest.reference_code ELSE NULL END,
    round(_amount, 2),
    v_next,
    v_cancelled;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_settle_monthly_manually(uuid, uuid, numeric, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_settle_monthly_manually(uuid, uuid, numeric, jsonb) FROM anon;
REVOKE ALL ON FUNCTION public.admin_settle_monthly_manually(uuid, uuid, numeric, jsonb) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.admin_settle_monthly_manually(uuid, uuid, numeric, jsonb) TO service_role;

-- ── 3. Webhook depois da baixa manual vira crédito, uma vez só ──────
DROP FUNCTION IF EXISTS public.settle_monthly_subscription_payment(uuid, timestamptz);

CREATE FUNCTION public.settle_monthly_subscription_payment(
  _transaction_id uuid,
  _settled_at timestamptz DEFAULT now()
)
RETURNS TABLE (
  already_applied boolean,
  store_id uuid,
  pdv_commission_decremented numeric,
  credited_amount numeric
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
  v_credit_marker text;
  v_is_manual boolean;
  v_is_duplicate_cancelled boolean;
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
  v_credit_marker := COALESCE(v_tx.metadata ->> 'duplicate_credit_applied_at', '');
  v_is_manual := COALESCE(v_tx.metadata ->> 'manual_settlement', '') <> '';
  v_is_duplicate_cancelled := v_tx.status = 'cancelled'
    AND COALESCE(v_tx.metadata ->> 'cancelled_reason', '') LIKE 'duplicada do mesmo ciclo%';

  -- Pix pago depois da baixa manual (ou da irmã cancelada como
  -- duplicada): o mês já foi baixado uma vez. O dinheiro que entrou
  -- vira crédito para a próxima fatura, sinalizado no metadata, sem
  -- avançar vencimento nem descontar comissão de novo. Replay do
  -- webhook não credita duas vezes.
  IF (v_tx.status = 'paid' AND v_is_manual) OR v_is_duplicate_cancelled THEN
    IF v_credit_marker <> '' THEN
      RETURN QUERY SELECT true, v_tx.store_id, 0::numeric, 0::numeric;
      RETURN;
    END IF;

    SELECT sp.id INTO v_plan_id
    FROM public.store_plans AS sp
    WHERE sp.store_id = v_tx.store_id AND sp.is_active = true
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Plano ativo não encontrado para a loja';
    END IF;

    v_settled_at := COALESCE(_settled_at, now());

    UPDATE public.store_plans AS sp
    SET billing_credit_cents = COALESCE(sp.billing_credit_cents, 0) + round(v_tx.amount * 100)::integer,
        updated_at = now()
    WHERE sp.id = v_plan_id;

    UPDATE public.financial_transactions AS ft
    SET metadata = COALESCE(ft.metadata, '{}'::jsonb) || jsonb_build_object(
          'duplicate_credit_applied_at', v_settled_at,
          'duplicate_credit_amount', v_tx.amount,
          'duplicate_credit_reason', 'Pix pago após baixa manual/duplicada; valor virou crédito para a próxima fatura'
        )
    WHERE ft.id = v_tx.id;

    RETURN QUERY SELECT true, v_tx.store_id, 0::numeric, v_tx.amount;
    RETURN;
  END IF;

  IF v_tx.status = 'paid' AND v_marker <> '' THEN
    RETURN QUERY SELECT true, v_tx.store_id, 0::numeric, 0::numeric;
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

  RETURN QUERY SELECT false, v_tx.store_id, v_pdv_billed, 0::numeric;
END;
$$;

REVOKE ALL ON FUNCTION public.settle_monthly_subscription_payment(uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.settle_monthly_subscription_payment(uuid, timestamptz) FROM anon;
REVOKE ALL ON FUNCTION public.settle_monthly_subscription_payment(uuid, timestamptz) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.settle_monthly_subscription_payment(uuid, timestamptz) TO service_role;
