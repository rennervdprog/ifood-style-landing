-- P0/P1 (18/12/2026): código interno, custo protegido e caixa aberto.
-- NÃO aplicar sem palavra do Renner (arquivo no PR).
--
-- 1) products.internal_code: SKU da loja, único por loja quando
--    preenchido (vários vazios ok). Backfill do metadata.internal_code.
-- 2) product_costs: custo de compra fora de products (products tem
--    leitura pública; custo nunca aparece pro cliente). RLS: só dono
--    da loja e admin da plataforma.
-- 3) pdv_assert_store_can_sell: com caixa aberto (sessão aberta antes
--    do fim do trial/mensalidade), vender continua — o bloqueio vale
--    para abrir novo caixa (pdv_open_session passa a conferir).

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS internal_code text;

UPDATE public.products
   SET internal_code = NULLIF(btrim(metadata->>'internal_code'), '')
 WHERE internal_code IS NULL
   AND NULLIF(btrim(metadata->>'internal_code'), '') IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS products_store_internal_code_uidx
  ON public.products (store_id, lower(internal_code))
  WHERE internal_code IS NOT NULL AND btrim(internal_code) <> '';

CREATE TABLE IF NOT EXISTS public.product_costs (
  product_id uuid PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  cost_price numeric NOT NULL CHECK (cost_price >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.product_costs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS product_costs_owner_all ON public.product_costs;
CREATE POLICY product_costs_owner_all ON public.product_costs
  FOR ALL TO authenticated
  USING (
    store_id IN (SELECT id FROM public.stores WHERE owner_id = (SELECT auth.uid()))
    OR public.is_platform_admin((SELECT auth.uid()))
  )
  WITH CHECK (
    store_id IN (SELECT id FROM public.stores WHERE owner_id = (SELECT auth.uid()))
    OR public.is_platform_admin((SELECT auth.uid()))
  );

-- Caixa aberto não bloqueia venda: sessão aberta antes do vencimento
-- (ou sem vencimento conhecido) mantém venda/sangria/fechamento.
CREATE OR REPLACE FUNCTION public.pdv_assert_store_can_sell(_store_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_is_test boolean;
  v_legacy  boolean;
  v_trial_ends_at timestamptz;
  v_next_billing timestamptz;
  v_plan_type text;
  v_last_billed timestamptz;
BEGIN
  SELECT is_test, legacy_pdv INTO v_is_test, v_legacy
  FROM public.stores WHERE id = _store_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store_not_found: loja % não encontrada', _store_id;
  END IF;

  IF COALESCE(v_is_test, false) OR COALESCE(v_legacy, false) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.store_addons
    WHERE store_id = _store_id AND addon_code = 'pdv'
      AND enabled AND price_override = 0
  ) THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.store_plans
    WHERE store_id = _store_id AND is_active
  ) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.store_plans
    WHERE store_id = _store_id AND is_active
      AND (COALESCE(monthly_fee, 0) <= 0
           OR COALESCE(essencial_lifetime_free, false)
           OR COALESCE(autonomy_lifetime_free, false))
  ) THEN
    RETURN;
  END IF;

  SELECT trial_ends_at, next_billing_date, plan_type::text, last_billed_at
    INTO v_trial_ends_at, v_next_billing, v_plan_type, v_last_billed
  FROM public.store_plans
  WHERE store_id = _store_id AND is_active
  LIMIT 1;

  -- Somente PDV sem trial e sem pagamento (documento que já usou o
  -- teste): aguardando Pix, não libera venda nem abertura de caixa.
  IF v_plan_type = 'pdv_only' AND v_trial_ends_at IS NULL AND v_last_billed IS NULL THEN
    RAISE EXCEPTION 'trial_expired: assinatura pendente; assine por Pix para liberar o PDV';
  END IF;

  -- Trial vigente (ou plano sem trial): liberado.
  IF v_trial_ends_at IS NULL OR v_trial_ends_at >= now() THEN
    RETURN;
  END IF;

  -- Pagante vigente.
  IF v_next_billing IS NOT NULL AND v_next_billing > now() THEN
    RETURN;
  END IF;

  -- P0: caixa aberto antes do fim do trial (ou da mensalidade) não
  -- bloqueia no meio da venda. Termina a venda, sangria e fecha; o
  -- bloqueio vale para abrir um novo caixa (pdv_open_session).
  IF EXISTS (
    SELECT 1 FROM public.pdv_sessions
    WHERE store_id = _store_id AND status = 'open'
      AND opened_at <= GREATEST(v_trial_ends_at, COALESCE(v_next_billing, v_trial_ends_at))
  ) THEN
    RETURN;
  END IF;

  RAISE EXCEPTION 'trial_expired: período de teste encerrado; assine um plano para continuar vendendo no PDV';
END;
$function$;

-- Abrir novo caixa exige trial vigente ou assinatura paga.
CREATE OR REPLACE FUNCTION public.pdv_open_session(_store_id uuid, _opening_amount numeric, _operator_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existing public.pdv_sessions%ROWTYPE;
  v_session public.pdv_sessions%ROWTYPE;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  IF _opening_amount IS NULL OR _opening_amount < 0 OR _opening_amount > 1000000 THEN
    RAISE EXCEPTION 'invalid_opening_amount: troco inicial inválido';
  END IF;
  IF _operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
    WHERE id = _operator_id AND store_id = _store_id AND active IS NOT FALSE
  ) THEN
    RAISE EXCEPTION 'invalid_operator: operador não pertence a esta loja ou está inativo';
  END IF;

  SELECT * INTO v_existing FROM public.pdv_sessions
   WHERE store_id = _store_id AND status = 'open' LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_open',
                              'session', to_jsonb(v_existing));
  END IF;

  -- Sem caixa aberto, a trava de trial/assinatura vale aqui: documento
  -- que já usou o teste e trial vencido só abrem caixa após Pix pago.
  -- (pdv_assert_store_can_sell libera demo/legado/VIP/grátis e trial
  -- vigente; com sessão aberta ela nem é chamada neste caminho.)
  BEGIN
    PERFORM public.pdv_assert_store_can_sell(_store_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'trial_expired%' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'trial_expired');
    END IF;
    RAISE;
  END;

  BEGIN
    INSERT INTO public.pdv_sessions
      (store_id, opened_by, opened_by_operator_id, opening_amount, status)
    VALUES (_store_id, auth.uid(), _operator_id, _opening_amount, 'open')
    RETURNING * INTO v_session;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_existing FROM public.pdv_sessions
     WHERE store_id = _store_id AND status = 'open' LIMIT 1;
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_open',
                              'session', to_jsonb(v_existing));
  END;
  RETURN jsonb_build_object('ok', true, 'session', to_jsonb(v_session));
END;
$function$;
