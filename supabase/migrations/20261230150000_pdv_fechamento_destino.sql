-- PR 3 do pacote P0 do PDV (30/12/2026): fechamento cego de
-- verdade + destino da divergencia.
--
-- Decisoes aprovadas pelo Renner:
-- - destino obrigatorio em toda divergencia (falta ou sobra):
--   quebra_caixa encerra ali; proximo_turno vira pendencia nomeada
--   ao lado da conta, nunca carry aritmetico no esperado;
-- - resolver pendencia usa o mesmo interruptor fechar_com_diferenca,
--   com motivo obrigatorio e PIN reverificado no servidor;
-- - identidade executou x autorizou separada no fechamento e na
--   resolucao (o gerente do PIN nunca vira quem fechou);
-- - cancelamento pos-fechamento gera ajuste registrado
--   (closing_adjustment_cents + evento ajuste_fechamento), sem
--   reescrever closing_difference nem o destino ja dado;
-- - centavos inteiros, sem tolerancia escondida.
--
-- Sessoes antigas com diferenca e sem destino ficam como legado
-- (disposition NULL, sem pendencia), exceto ajuste pos-fechamento
-- novo, que vira pendencia nomeada ate ser resolvido.

ALTER TABLE public.pdv_sessions
  ADD COLUMN IF NOT EXISTS closing_disposition text,
  ADD COLUMN IF NOT EXISTS closing_disposition_amount_cents bigint,
  ADD COLUMN IF NOT EXISTS closing_adjustment_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS closed_by_name text,
  ADD COLUMN IF NOT EXISTS closing_disposition_resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS closing_disposition_resolved_by_session_id uuid
    REFERENCES public.pdv_sessions(id),
  ADD COLUMN IF NOT EXISTS closing_disposition_resolved_by_operator_id uuid,
  ADD COLUMN IF NOT EXISTS closing_disposition_resolved_by_name text,
  ADD COLUMN IF NOT EXISTS closing_disposition_resolution_reason text;

ALTER TABLE public.pdv_sessions
  DROP CONSTRAINT IF EXISTS pdv_sessions_closing_disposition_check;
ALTER TABLE public.pdv_sessions
  ADD CONSTRAINT pdv_sessions_closing_disposition_check CHECK (
    closing_disposition IS NULL
    OR closing_disposition IN ('quebra_caixa', 'proximo_turno')
  );

-- Destino amarrado a diferenca: com destino, o valor gravado e a
-- diferenca do fechamento em centavos; sem destino, sem valor.
ALTER TABLE public.pdv_sessions
  DROP CONSTRAINT IF EXISTS pdv_sessions_closing_disposition_amount_check;
ALTER TABLE public.pdv_sessions
  ADD CONSTRAINT pdv_sessions_closing_disposition_amount_check CHECK (
    (closing_disposition IS NULL
       AND closing_disposition_amount_cents IS NULL)
    OR (closing_disposition IS NOT NULL
        AND closing_difference IS NOT NULL
        AND closing_difference <> 0
        AND closing_disposition_amount_cents
            = round(closing_difference * 100)::bigint)
  );

-- Resolucao completa ou nenhuma: data + quem resolveu + motivo.
ALTER TABLE public.pdv_sessions
  DROP CONSTRAINT IF EXISTS pdv_sessions_closing_resolution_check;
ALTER TABLE public.pdv_sessions
  ADD CONSTRAINT pdv_sessions_closing_resolution_check CHECK (
    (closing_disposition_resolved_at IS NULL
       AND closing_disposition_resolved_by_name IS NULL
       AND closing_disposition_resolution_reason IS NULL)
    OR (closing_disposition_resolved_at IS NOT NULL
        AND closing_disposition_resolved_by_name IS NOT NULL
        AND length(btrim(closing_disposition_resolution_reason)) >= 3)
  );

CREATE INDEX IF NOT EXISTS idx_pdv_sessions_closing_pendency
  ON public.pdv_sessions (store_id, closed_at)
  WHERE status = 'closed'
    AND closing_disposition_resolved_at IS NULL
    AND (closing_disposition = 'proximo_turno'
         OR closing_adjustment_cents <> 0);

-- Tipos novos de Auditoria (resolucao, ajuste, recontagem). Sem
-- eles, o evento cairia no CHECK e rolaria a transacao inteira.
ALTER TABLE public.pdv_audit_events
  DROP CONSTRAINT IF EXISTS pdv_audit_events_event_type_check;
ALTER TABLE public.pdv_audit_events
  ADD CONSTRAINT pdv_audit_events_event_type_check CHECK (
    event_type = ANY (ARRAY[
      'sangria','suprimento','desconto_venda','desconto_acima_limite',
      'remover_item','limpar_venda','cancelar_venda','abrir_caixa',
      'fechar_caixa','alterar_preco','ajustar_estoque','produto_criado',
      'produto_editado','produto_excluido','operador_criado',
      'operador_editado','operador_desativado','operador_ativado',
      'pin_recusado','backoffice_liberado','barcode_link',
      'barcode_change','limite_desconto_alterado',
      'teto_gaveta_alterado','recebido_acima_limite',
      'segmento_alterado','troca_boutique','devolucao_boutique',
      'vale_credito_gerado','vale_credito_resgatado',
      'vale_credito_estornado','vale_credito_cancelado',
      'vale_credito_expirado','reembolso_boutique',
      'reembolso_cancelado','reembolso_itens',
      'item_comanda_cancelado','item_comanda_remocao_recusada',
      'taxa_servico_alterada','pagamento_parcial_comanda',
      'estorno_pagamento_parcial','desconto_comanda',
      'gerente_pin_config_alterada','venda_comanda_fechada',
      'pendencia_caixa_resolvida','ajuste_fechamento',
      'recontagem_caixa'
    ])
  );

-- Pendencias abertas da loja: destino proximo turno nao resolvido
-- ou ajuste pos-fechamento sem destino. Valor efetivo = destino
-- (ou diferenca original) + ajustes, em centavos assinados.
CREATE OR REPLACE FUNCTION public.pdv_closing_pendencies(_store_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(jsonb_agg(item ORDER BY item->>'closed_at'), '[]'::jsonb)
  FROM (
    SELECT jsonb_build_object(
      'session_id', s.id,
      'closed_at', s.closed_at,
      'disposition', s.closing_disposition,
      'difference_cents',
        COALESCE(s.closing_disposition_amount_cents,
                 round(COALESCE(s.closing_difference, 0) * 100)::bigint)
        + COALESCE(s.closing_adjustment_cents, 0),
      'adjustment_cents', COALESCE(s.closing_adjustment_cents, 0),
      'justification', s.closing_justification,
      'closed_by_name', s.closed_by_name
    ) AS item
    FROM public.pdv_sessions s
    WHERE s.store_id = _store_id
      AND s.status = 'closed'
      AND s.closing_disposition_resolved_at IS NULL
      AND (s.closing_disposition = 'proximo_turno'
           OR (s.closing_disposition IS NULL
               AND COALESCE(s.closing_adjustment_cents, 0) <> 0))
      AND COALESCE(s.closing_disposition_amount_cents,
                   round(COALESCE(s.closing_difference, 0) * 100)::bigint)
          + COALESCE(s.closing_adjustment_cents, 0) <> 0
  ) pend;
$function$;

REVOKE ALL ON FUNCTION public.pdv_closing_pendencies(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_closing_pendencies(uuid)
  TO service_role;

-- Resolver pendencia: ato registrado com motivo; PIN conforme o
-- mesmo interruptor de fechar com diferenca, reverificado aqui.
CREATE OR REPLACE FUNCTION public.pdv_resolve_closing_pendency(
  _session_id uuid,
  _store_id uuid,
  _pin text DEFAULT NULL,
  _reason text DEFAULT NULL,
  _operator_id uuid DEFAULT NULL,
  _operator_name text DEFAULT NULL,
  _current_session_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_session public.pdv_sessions%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(_reason, '')), '');
  v_verify jsonb := jsonb_build_object(
    'ok', true, 'operator_id', NULL, 'operator_name', NULL);
  v_authorizer_id uuid;
  v_executor_id uuid;
  v_executor_name text;
  v_op jsonb;
  v_effective_cents bigint;
BEGIN
  IF _session_id IS NULL OR _store_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pendency_not_found');
  END IF;
  PERFORM public.pdv_assert_store_owner(_store_id);

  SELECT * INTO v_session FROM public.pdv_sessions
   WHERE id = _session_id AND store_id = _store_id
   FOR UPDATE;
  IF NOT FOUND OR v_session.status <> 'closed' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pendency_not_found');
  END IF;
  IF v_session.closing_disposition_resolved_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', false, 'error', 'pendency_already_resolved');
  END IF;
  v_effective_cents :=
    COALESCE(v_session.closing_disposition_amount_cents,
             round(COALESCE(v_session.closing_difference, 0) * 100)::bigint)
    + COALESCE(v_session.closing_adjustment_cents, 0);
  IF NOT (v_session.closing_disposition = 'proximo_turno'
          OR (v_session.closing_disposition IS NULL
              AND COALESCE(v_session.closing_adjustment_cents, 0) <> 0))
     OR v_effective_cents = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pendency_not_found');
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;

  IF _operator_id IS NULL
     AND NULLIF(btrim(COALESCE(_operator_name, '')), '') IS NULL THEN
    v_executor_id := NULL;
    v_executor_name := 'Dono da loja';
  ELSE
    BEGIN
      v_op := public.pdv_resolve_cashier_operator(
        _store_id, _current_session_id, _operator_id, _operator_name);
    EXCEPTION WHEN OTHERS THEN
      RETURN jsonb_build_object('ok', false, 'error', 'operator_required');
    END;
    v_executor_id := NULLIF(v_op->>'operator_id', '')::uuid;
    v_executor_name := COALESCE(v_op->>'operator_name', 'Dono da loja');
  END IF;

  IF public.pdv_manager_pin_required(_store_id, 'fechar_com_diferenca') THEN
    IF _pin IS NULL OR _pin = '' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch');
    END IF;
    v_verify := public.pdv_verify_manager_pin(_store_id, _pin);
    IF v_verify IS NULL
       OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false,
        'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
        'retry_after_seconds',
          NULLIF(v_verify->>'retry_after_seconds', '')::integer);
    END IF;
  END IF;
  v_authorizer_id := NULLIF(v_verify->>'operator_id', '')::uuid;

  UPDATE public.pdv_sessions SET
    closing_disposition_resolved_at = now(),
    closing_disposition_resolved_by_session_id = _current_session_id,
    closing_disposition_resolved_by_operator_id = v_executor_id,
    closing_disposition_resolved_by_name = v_executor_name,
    closing_disposition_resolution_reason = v_reason
  WHERE id = _session_id AND store_id = _store_id
    AND closing_disposition_resolved_at IS NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false, 'error', 'pendency_already_resolved');
  END IF;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name,
    amount, reason, detail, reference_id, session_id,
    metadata, created_by
  ) VALUES (
    _store_id, 'pendencia_caixa_resolvida',
    v_executor_id, v_executor_name,
    v_authorizer_id, v_verify->>'operator_name',
    abs(v_effective_cents) / 100.0, v_reason,
    format('Pendência de fechamento resolvida: %sR$ %s do turno fechado em %s · motivo: %s',
      CASE WHEN v_effective_cents < 0 THEN '−' ELSE '+' END,
      replace(to_char(abs(v_effective_cents) / 100.0,
                      'FM999999990.00'), '.', ','),
      to_char(v_session.closed_at AT TIME ZONE 'America/Sao_Paulo',
              'DD/MM/YYYY HH24:MI'),
      v_reason),
    _session_id,
    COALESCE(_current_session_id, _session_id),
    jsonb_build_object(
      'unit', 'brl',
      'difference_cents', v_effective_cents,
      'disposition', v_session.closing_disposition),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'session_id', _session_id,
    'difference_cents', v_effective_cents,
    'resolved_by_name', v_executor_name,
    'authorized_by_name', v_verify->>'operator_name'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_resolve_closing_pendency(
  uuid, uuid, text, text, uuid, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_resolve_closing_pendency(
  uuid, uuid, text, text, uuid, text, uuid)
  TO authenticated, service_role;


-- Assinatura antiga do fechamento sai: a nova tem defaults nos
-- parametros novos, entao chamador antigo resolve nela e divergencia
-- sem destino e recusada com disposition_required (deploy coordenado:
-- front novo e migration sobem juntos, nesta ordem de palavras).
DROP FUNCTION IF EXISTS public.pdv_close_session(
  uuid, uuid, text, numeric, numeric, text, jsonb, text);

CREATE FUNCTION public.pdv_close_session(_session_id uuid, _store_id uuid, _pin text, _counted_amount numeric, _expected_amount numeric DEFAULT NULL::numeric, _closing_method text DEFAULT 'blind'::text, _denomination_count jsonb DEFAULT NULL::jsonb, _justification text DEFAULT NULL::text, _disposition text DEFAULT NULL::text, _operator_id uuid DEFAULT NULL::uuid, _operator_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_verify jsonb;
  v_operator_id uuid;
  v_status text;
  v_closing_amount numeric;
  v_closing_difference numeric;
  v_opening_amount numeric;
  v_expected_amount numeric;
  v_justification text := NULLIF(btrim(COALESCE(_justification, '')), '');
  v_disposition text := NULLIF(btrim(COALESCE(_disposition, '')), '');
  v_executor_id uuid;
  v_executor_name text;
  v_op jsonb;
BEGIN
  IF _session_id IS NULL OR _store_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;
  IF _counted_amount IS NULL OR _counted_amount < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;

  PERFORM public.pdv_assert_store_owner(_store_id);

  v_verify := jsonb_build_object('ok', true, 'operator_id', NULL, 'operator_name', NULL);

  -- PR3 P0: quem executou o fechamento e o operador do terminal
  -- (ou "Dono da loja" sem operador selecionado); o gerente do PIN
  -- e so o autorizador, campo separado que nunca sobrescreve.
  IF _operator_id IS NULL
     AND NULLIF(btrim(COALESCE(_operator_name, '')), '') IS NULL THEN
    v_executor_id := NULL;
    v_executor_name := 'Dono da loja';
  ELSE
    BEGIN
      v_op := public.pdv_resolve_cashier_operator(
        _store_id, _session_id, _operator_id, _operator_name);
    EXCEPTION WHEN OTHERS THEN
      RETURN jsonb_build_object('ok', false, 'error', 'operator_required');
    END;
    v_executor_id := NULLIF(v_op->>'operator_id', '')::uuid;
    v_executor_name := COALESCE(v_op->>'operator_name', 'Dono da loja');
  END IF;

  SELECT status, opening_amount INTO v_status, v_opening_amount
    FROM public.pdv_sessions
    WHERE id = _session_id AND store_id = _store_id;
  IF v_status IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;
  IF v_status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_closed');
  END IF;

  -- Esperado recalculado no servidor (bloco 4 M2): abertura + vendas
  -- em dinheiro sem canceladas + suprimentos − sangrias − reembolsos
  -- em dinheiro (+ cancelamentos de reembolso). O
  -- _expected_amount declarado pelo cliente segue ignorado.
  SELECT COALESCE(v_opening_amount, 0)
       + COALESCE(SUM(amount) FILTER (
           WHERE type = 'sale' AND payment_method = 'dinheiro'
             AND NOT EXISTS (
               SELECT 1 FROM public.orders o
               WHERE o.id = m.order_id AND o.status = 'cancelado')
             AND NOT EXISTS (
               SELECT 1 FROM public.pdv_movements c
               WHERE c.session_id = _session_id
                 AND c.type = 'cancellation'
                 AND c.order_id = m.order_id)), 0)
       + COALESCE(SUM(amount) FILTER (WHERE type = 'suprimento'), 0)
       - COALESCE(SUM(amount) FILTER (WHERE type = 'sangria'), 0)
       - COALESCE(SUM(amount) FILTER (
           WHERE type = 'refund' AND payment_method = 'dinheiro'), 0)
       + COALESCE(SUM(amount) FILTER (
           WHERE type = 'refund_cancel' AND payment_method = 'dinheiro'), 0)
    INTO v_expected_amount
    FROM public.pdv_movements m
    WHERE m.session_id = _session_id AND m.store_id = _store_id;

  -- Item 3: sem tolerância. Diferença exata no centavo; qualquer
  -- valor ≠ R$ 0,00 exige justificativa escrita (mínimo 3 caracteres,
  -- mesma regra da tela) autorizada pelo PIN do gerente acima.
  v_closing_difference := round(_counted_amount - v_expected_amount, 2);
  -- PR3 P0: destino obrigatorio em toda divergencia (falta ou
  -- sobra). Zero nao pede destino e grava NULL.
  IF v_closing_difference = 0 THEN
    v_disposition := NULL;
  ELSIF v_disposition IS NULL
        OR v_disposition NOT IN ('quebra_caixa', 'proximo_turno') THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'disposition_required',
      'closing_difference', v_closing_difference,
      'expected_amount', v_expected_amount
    );
  END IF;
  -- Aba do gerente: PIN só com diferença E interruptor ligado.
  -- Fechamento que bate fecha direto; diferença sem PIN continua
  -- exigindo justificativa escrita abaixo.
  IF v_closing_difference <> 0
     AND public.pdv_manager_pin_required(_store_id, 'fechar_com_diferenca') THEN
    IF _pin IS NULL OR _pin = '' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch');
    END IF;
    SELECT public.pdv_verify_manager_pin(_store_id, _pin) INTO v_verify;
    IF v_verify IS NULL OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false,
        'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
        'retry_after_seconds', NULLIF(v_verify->>'retry_after_seconds', '')::integer);
    END IF;
  END IF;
  v_operator_id := NULLIF(v_verify->>'operator_id', '')::uuid;
  IF v_closing_difference <> 0
     AND (v_justification IS NULL OR length(v_justification) < 3) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'justification_required',
      'closing_difference', v_closing_difference,
      'expected_amount', v_expected_amount
    );
  END IF;

  UPDATE public.pdv_sessions SET
    status = 'closed',
    closed_at = now(),
    closing_amount = _counted_amount,
    closing_difference = v_closing_difference,
    closing_method = _closing_method,
    closing_justification =
      CASE WHEN v_closing_difference <> 0 THEN v_justification ELSE NULL END,
    denomination_count = _denomination_count,
    closing_disposition = v_disposition,
    closing_disposition_amount_cents =
      CASE WHEN v_disposition IS NULL THEN NULL
           ELSE round(v_closing_difference * 100)::bigint END,
    closed_by_operator_id = v_executor_id,
    closed_by_name = v_executor_name
  WHERE id = _session_id AND store_id = _store_id AND status = 'open'
  RETURNING closing_amount, closing_difference
    INTO v_closing_amount, v_closing_difference;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_closed');
  END IF;

  -- Auditoria do fechamento na mesma transação: autorizador é o
  -- gerente do PIN; divergência leva valor exato e justificativa.
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id,
    authorized_by_name, amount, reason, detail, reference_id,
    session_id, metadata, created_by
  ) VALUES (
    _store_id,
    'fechar_caixa',
    v_executor_id,
    v_executor_name,
    v_operator_id,
    v_verify->>'operator_name',
    abs(v_closing_difference),
    CASE WHEN v_closing_difference <> 0 THEN v_justification ELSE NULL END,
    CASE
      WHEN v_closing_difference = 0 THEN
        format('Fechamento de caixa conferido · diferença R$ 0,00 · contado R$ %s',
          replace(to_char(_counted_amount, 'FM999999990.00'), '.', ','))
      ELSE
        format('Fechamento com divergência de %sR$ %s · contado R$ %s · esperado R$ %s · destino: %s · justificativa: %s',
          CASE WHEN v_closing_difference < 0 THEN '−' ELSE '+' END,
          replace(to_char(abs(v_closing_difference), 'FM999999990.00'), '.', ','),
          replace(to_char(_counted_amount, 'FM999999990.00'), '.', ','),
          replace(to_char(v_expected_amount, 'FM999999990.00'), '.', ','),
          CASE v_disposition WHEN 'quebra_caixa' THEN 'quebra de caixa'
               ELSE 'pendência para o próximo turno' END,
          v_justification)
    END,
    _session_id,
    _session_id,
    jsonb_build_object(
      'unit', 'brl',
      'difference', v_closing_difference,
      'counted_amount', _counted_amount,
      'expected_amount', v_expected_amount,
      'disposition', v_disposition,
      'disposition_amount_cents',
        CASE WHEN v_disposition IS NULL THEN NULL
             ELSE round(v_closing_difference * 100)::bigint END
    ),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'session_id', _session_id,
    'closing_amount', v_closing_amount,
    'closing_difference', v_closing_difference,
    'expected_amount', v_expected_amount,
    'closing_disposition', v_disposition,
    'closed_by_operator_id', v_executor_id,
    'closed_by_name', v_executor_name,
    'authorized_by_operator_id', v_operator_id,
    'authorized_by_name', v_verify->>'operator_name'
  );
END;
$function$;


REVOKE ALL ON FUNCTION public.pdv_close_session(
  uuid, uuid, text, numeric, numeric, text, jsonb, text, text, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_session(
  uuid, uuid, text, numeric, numeric, text, jsonb, text, text, uuid, text)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pdv_open_session(_store_id uuid, _opening_amount numeric, _operator_id uuid DEFAULT NULL::uuid, _manager_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existing public.pdv_sessions%ROWTYPE;
  v_session public.pdv_sessions%ROWTYPE;
  v_limit numeric;
  v_last_closing numeric;
  v_needs_manager boolean;
  v_has_manager boolean;
  v_verify jsonb;
  v_authorizer_id uuid;
  v_authorizer_name text;
  v_operator_name text;
  v_pendencies jsonb;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  -- PR3 P0: pendencias de fechamento abertas da loja, nomeadas ao
  -- lado da conta. Nunca somam nem subtraem do troco inicial nem
  -- do esperado do turno novo.
  v_pendencies := public.pdv_closing_pendencies(_store_id);
  -- Item 2 (residuos 23h): o limite da loja entra na frase do erro —
  -- ele e o limiar que pede PIN; acima do maximo nao abre.
  BEGIN
    SELECT (settings->>'pdv_opening_amount_limit')::numeric
      INTO v_limit FROM public.stores WHERE id = _store_id;
  EXCEPTION WHEN OTHERS THEN
    v_limit := NULL;
  END;
  IF v_limit IS NULL OR v_limit <= 0 THEN
    v_limit := 1000;
  END IF;
  IF _opening_amount IS NULL OR _opening_amount < 0 THEN
    RAISE EXCEPTION
      'invalid_opening_amount: troco inicial inválido; confira a contagem — acima do limite de R$ %s a abertura pede confirmação extra e PIN de gerente',
      replace(to_char(v_limit, 'FM999999990.00'), '.', ',');
  END IF;
  IF _opening_amount > 1000000 THEN
    RAISE EXCEPTION
      'invalid_opening_amount: troco inicial de R$ %s acima do máximo de R$ 1.000.000,00; o caixa não abre com esse valor, nem com PIN de gerente — confira a contagem, acima do limite de R$ %s a abertura já pede confirmação extra e PIN de gerente',
      replace(to_char(_opening_amount, 'FM999999990.00'), '.', ','),
      replace(to_char(v_limit, 'FM999999990.00'), '.', ',');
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
                              'session', to_jsonb(v_existing),
                              'closing_pendencies', v_pendencies);
  END IF;

  -- Sem caixa aberto, a trava de trial/assinatura vale aqui.
  BEGIN
    PERFORM public.pdv_assert_store_can_sell(_store_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'trial_expired%' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'trial_expired');
    END IF;
    RAISE;
  END;

  -- Item 3: troco muito alto ou muito acima do ultimo fechamento
  -- exige PIN de gerente (mesma regra da tela, em centavos).
  -- v_limit ja lido acima (item 2).
  SELECT closing_amount INTO v_last_closing
    FROM public.pdv_sessions
   WHERE store_id = _store_id AND status = 'closed'
     AND closing_amount IS NOT NULL
   ORDER BY closed_at DESC NULLS LAST
   LIMIT 1;
  v_needs_manager :=
    round(_opening_amount * 100) > round(v_limit * 100)
    OR (v_last_closing IS NOT NULL
        AND round(_opening_amount * 100) >
            round(GREATEST(v_last_closing + 500, 3 * v_last_closing) * 100));

  IF v_needs_manager THEN
    SELECT EXISTS (SELECT 1 FROM public.pdv_operators
                    WHERE store_id = _store_id AND role = 'gerente'
                      AND active = true)
      INTO v_has_manager;
    -- Bootstrap sem gerente: nao ha PIN para pedir; a confirmacao
    -- extra da tela vale e a auditoria registra sem autorizador.
    IF v_has_manager THEN
      IF _manager_pin IS NULL OR _manager_pin = '' THEN
        RETURN jsonb_build_object(
          'ok', false, 'error', 'opening_manager_pin_required');
      END IF;
      v_verify := public.pdv_verify_manager_pin(_store_id, _manager_pin);
      IF v_verify IS NULL
         OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
        RETURN jsonb_build_object('ok', false,
          'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
          'retry_after_seconds',
            NULLIF(v_verify->>'retry_after_seconds', '')::integer);
      END IF;
      v_authorizer_id := NULLIF(v_verify->>'operator_id', '')::uuid;
      v_authorizer_name := v_verify->>'operator_name';
    END IF;
  END IF;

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

  -- Auditoria da abertura na mesma transacao: valor, operador e
  -- autorizador (quando o valor pediu gerente). A tela deduplica
  -- contra a fonte legada de sessoes pela referencia (sessao).
  SELECT name INTO v_operator_name FROM public.pdv_operators
   WHERE id = _operator_id AND store_id = _store_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, detail,
    reference_id, session_id, metadata, created_by
  ) VALUES (
    _store_id,
    'abrir_caixa',
    CASE WHEN v_operator_name IS NULL THEN NULL ELSE _operator_id END,
    v_operator_name,
    v_authorizer_id, v_authorizer_name,
    _opening_amount,
    CASE WHEN v_needs_manager
      THEN format(
        'Abertura de caixa autorizada pelo gerente · troco inicial R$ %s',
        replace(to_char(_opening_amount, 'FM999999990.00'), '.', ','))
      ELSE format(
        'Abertura de caixa · troco inicial R$ %s',
        replace(to_char(_opening_amount, 'FM999999990.00'), '.', ','))
    END,
    v_session.id, v_session.id,
    jsonb_build_object('unit', 'brl'),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'session', to_jsonb(v_session),
    'opening_authorized_by', v_authorizer_id,
    'closing_pendencies', v_pendencies
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_cancel_sale(_order_id uuid, _pin text, _reason text, _operator_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _order RECORD;
  _verify jsonb;
  _manager_id uuid;
  _manager_name text;
  _operator_name text;
  _session_status text;
  _cash_amount numeric := 0;
  _new_difference numeric;
  _items_detail text;
  _payment_method text;
  _payments jsonb;
  _drawer_before numeric;
  _drawer_after numeric;
  _cash_leg numeric := 0;
  _adjustment_cents bigint := 0;
  _disposition text;
BEGIN
  SELECT o.id, o.store_id, o.pdv_session_id, o.total_price, o.status,
         o.payment_method, o.payments
    INTO _order FROM public.orders o WHERE o.id = _order_id;
  _payment_method := _order.payment_method;
  _payments := _order.payments;
  IF _order.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'order_not_found');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores s
                  WHERE s.id = _order.store_id AND s.owner_id = auth.uid()) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden');
  END IF;
  IF _order.status = 'cancelado' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_canceled');
  END IF;
  IF _reason IS NULL OR length(trim(_reason)) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;
  -- Bug 30/12/2026: turno aberto sem operador selecionado por PIN
  -- opera como "Dono da loja" (regra provada do PDV: PdvPageTeste
  -- mostra esse nome e operatorId vem null). Exigir operador do
  -- terminal aqui tornava o cancelamento impossivel nessa condicao,
  -- sem tela para selecionar. Sem operador, quem executa e o dono
  -- autenticado (a checagem de dono acima ja passou); o gerente do
  -- PIN segue autorizador, papel separado na Auditoria.
  IF _operator_id IS NULL THEN
    _operator_name := 'Dono da loja';
  ELSE
    SELECT name INTO _operator_name FROM public.pdv_operators
     WHERE id = _operator_id AND store_id = _order.store_id AND active;
    IF _operator_name IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'operator_required');
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.pdv_sale_refunds
              WHERE order_id = _order_id AND status = 'active')
     OR EXISTS (SELECT 1 FROM public.apparel_returns
                 WHERE order_id = _order_id AND cancelled_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'sale_partially_refunded');
  END IF;

  -- Aba do gerente: interruptor desligado cancela sem PIN.
  IF public.pdv_manager_pin_required(_order.store_id, 'cancelar_venda') THEN
    _verify := public.pdv_verify_manager_pin(_order.store_id, _pin);
  ELSE
    _verify := jsonb_build_object('ok', true, 'operator_id', NULL, 'operator_name', NULL);
  END IF;
  IF NOT COALESCE((_verify->>'ok')::boolean, false) THEN
    IF _verify->>'error' = 'pin_locked' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_locked',
        'retry_after_seconds', (_verify->>'retry_after_seconds')::integer);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch');
  END IF;
  _manager_id := (_verify->>'operator_id')::uuid;
  _manager_name := _verify->>'operator_name';

  SELECT string_agg(format('%s × %s', oi.quantity,
           COALESCE(p.name, 'Item')), '; ')
    INTO _items_detail
    FROM public.order_items oi
    LEFT JOIN public.products p ON p.id = oi.product_id
   WHERE oi.order_id = _order_id;

  -- Auditoria item 2: forma/valor e gaveta antes → depois.
  IF jsonb_typeof(COALESCE(_payments, '[]'::jsonb)) = 'array' THEN
    SELECT COALESCE(SUM(COALESCE((leg->>'amount')::numeric,
             (leg->>'amount_cents')::numeric / 100)), 0) INTO _cash_leg
      FROM jsonb_array_elements(_payments) leg
     WHERE leg->>'method' = 'dinheiro';
  END IF;
  IF _cash_leg = 0 AND _payment_method = 'dinheiro' THEN
    _cash_leg := COALESCE(_order.total_price, 0);
  END IF;
  IF _order.pdv_session_id IS NOT NULL THEN
    _drawer_before := public.pdv_drawer_balance(
      _order.pdv_session_id, _order.store_id);
    _drawer_after := _drawer_before - _cash_leg;
  END IF;

  UPDATE public.orders
    SET status = 'cancelado',
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
          'canceled_at', NOW(),
          'canceled_reason', _reason,
          'canceled_by_operator', _operator_name,
          'canceled_by_operator_id', _operator_id,
          'canceled_authorized_by', _manager_name,
          'canceled_authorized_by_id', _manager_id,
          'canceled_by_user', auth.uid()
        )
    WHERE id = _order_id;

  IF _order.pdv_session_id IS NOT NULL THEN
    INSERT INTO public.pdv_movements(
      session_id, store_id, type, amount, payment_method,
      description, order_id, created_by, operator_id,
      authorized_by_operator_id)
    VALUES (_order.pdv_session_id, _order.store_id, 'cancellation',
            -1 * COALESCE(_order.total_price, 0), NULL,
            'Cancelamento: ' || _reason
              || ' (operador: ' || _operator_name
              || ', gerente: ' || COALESCE(_manager_name, 'sem PIN (configuracao)') || ')',
            _order_id, auth.uid(), _operator_id, _manager_id);
  END IF;

  INSERT INTO public.pdv_sale_cancellations(
    store_id, order_id, session_id, operator_id, operator_name,
    reason, amount, canceled_by)
  VALUES (_order.store_id, _order_id, _order.pdv_session_id,
          _operator_id, _operator_name, left(_reason, 500),
          COALESCE(_order.total_price, 0), auth.uid());

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name,
    amount, reason, detail, reference_id, session_id, metadata,
    created_by
  ) VALUES (
    _order.store_id, 'cancelar_venda',
    _operator_id, _operator_name, _manager_id, _manager_name,
    COALESCE(_order.total_price, 0), _reason,
    left(format('Venda cancelada: %s · R$ %s · forma: %s · motivo: %s · estoque retornou (retorno de cancelamento)%s',
      COALESCE(_items_detail, 'sem itens'),
      replace(to_char(COALESCE(_order.total_price, 0), 'FM999999990.00'), '.', ','),
      CASE _payment_method
        WHEN 'dinheiro' THEN 'Dinheiro'
        WHEN 'pix_manual' THEN 'Pix manual'
        WHEN 'pix' THEN 'Pix manual'
        WHEN 'maquininha_pix' THEN 'Pix manual'
        WHEN 'maquininha_credito' THEN 'Cartão crédito (manual)'
        WHEN 'maquininha_debito' THEN 'Cartão débito (manual)'
        WHEN 'vale_credito' THEN 'Vale-crédito'
        WHEN 'fiado' THEN 'Fiado'
        ELSE COALESCE(_payment_method, 'não registrada') END,
      _reason,
      CASE WHEN _drawer_before IS NOT NULL
        THEN format(' · gaveta R$ %s → R$ %s',
               replace(to_char(_drawer_before, 'FM999999990.00'), '.', ','),
               replace(to_char(_drawer_after, 'FM999999990.00'), '.', ','))
        ELSE '' END), 500),
    _order_id, _order.pdv_session_id,
    jsonb_build_object(
      'operator_id', _operator_id, 'manager_id', _manager_id,
      'amount', _order.total_price,
      'payment_method', _payment_method,
      'drawer_before', _drawer_before,
      'drawer_after', _drawer_after),
    auth.uid()
  );

  IF _order.pdv_session_id IS NOT NULL THEN
    SELECT status INTO _session_status FROM public.pdv_sessions
     WHERE id = _order.pdv_session_id;
    IF _session_status = 'closed' THEN
      SELECT COALESCE(SUM(amount), 0) INTO _cash_amount
        FROM public.pdv_movements
       WHERE order_id = _order_id AND type = 'sale'
         AND payment_method = 'dinheiro';
      IF _cash_amount = 0 AND NOT EXISTS (
           SELECT 1 FROM public.pdv_movements
            WHERE order_id = _order_id AND type = 'sale')
         AND EXISTS (SELECT 1 FROM public.orders
                      WHERE id = _order_id AND payment_method = 'dinheiro') THEN
        _cash_amount := COALESCE(_order.total_price, 0);
      END IF;
      -- PR3 P0: cancelamento pos-fechamento gera AJUSTE registrado,
      -- nunca reescreve closing_difference nem o destino ja dado.
      -- O ajuste vive ao lado (closing_adjustment_cents) e na
      -- Auditoria, com executor e autorizador separados.
      IF _cash_amount <> 0 THEN
        UPDATE public.pdv_sessions
           SET closing_adjustment_cents =
                 COALESCE(closing_adjustment_cents, 0)
                 + round(_cash_amount * 100)::bigint
         WHERE id = _order.pdv_session_id AND status = 'closed'
         RETURNING closing_difference,
                   closing_adjustment_cents,
                   closing_disposition
              INTO _new_difference, _adjustment_cents, _disposition;
        INSERT INTO public.pdv_audit_events (
          store_id, event_type, operator_id, operator_name,
          authorized_by_operator_id, authorized_by_name,
          amount, reason, detail, reference_id, session_id,
          metadata, created_by
        ) VALUES (
          _order.store_id, 'ajuste_fechamento',
          _operator_id, _operator_name, _manager_id, _manager_name,
          abs(_cash_amount), _reason,
          format('Ajuste de fechamento: venda em dinheiro de R$ %s cancelada depois do fechamento · divergência original R$ %s · ajuste acumulado %sR$ %s · destino: %s · motivo: %s',
            replace(to_char(abs(_cash_amount), 'FM999999990.00'), '.', ','),
            replace(to_char(COALESCE(_new_difference, 0), 'FM999999990.00'), '.', ','),
            CASE WHEN _adjustment_cents < 0 THEN '−' ELSE '+' END,
            replace(to_char(abs(_adjustment_cents) / 100.0, 'FM999999990.00'), '.', ','),
            CASE _disposition WHEN 'quebra_caixa' THEN 'quebra de caixa'
                 WHEN 'proximo_turno' THEN 'pendência para o próximo turno'
                 ELSE 'sem destino (fechamento conferido ou legado)' END,
            _reason),
          _order_id, _order.pdv_session_id,
          jsonb_build_object(
            'unit', 'brl',
            'adjustment_cents', round(_cash_amount * 100)::bigint,
            'adjustment_total_cents', _adjustment_cents,
            'closing_difference', _new_difference,
            'disposition', _disposition),
          auth.uid()
        );
      ELSE
        SELECT closing_difference, closing_adjustment_cents,
               closing_disposition
          INTO _new_difference, _adjustment_cents, _disposition
          FROM public.pdv_sessions WHERE id = _order.pdv_session_id;
      END IF;
      RETURN jsonb_build_object('ok', true,
        'operator_name', _operator_name,
        'manager_name', _manager_name,
        'session_closed', true, 'cash_amount', _cash_amount,
        'closing_difference', _new_difference,
        'closing_adjustment_cents', _adjustment_cents,
        'closing_disposition', _disposition);
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true,
    'operator_name', _operator_name, 'manager_name', _manager_name,
    'session_closed', false);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_log_audit_event(_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id uuid := (_payload->>'store_id')::uuid;
  v_event_type text := _payload->>'event_type';
  v_operator_id uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_authorized_by uuid := NULLIF(_payload->>'authorized_by_operator_id', '')::uuid;
  v_amount numeric := NULLIF(_payload->>'amount', '')::numeric;
  v_reference_id uuid := NULLIF(_payload->>'reference_id', '')::uuid;
  v_detail text := left(NULLIF(_payload->>'detail', ''), 500);
  v_id uuid; v_op jsonb; v_operator_name text := left(NULLIF(_payload->>'operator_name', ''), 120);
BEGIN
  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'store_id é obrigatório';
  END IF;
  PERFORM public.pdv_assert_store_owner(v_store_id);
  v_op := public.pdv_resolve_cashier_operator(
    v_store_id, NULLIF(_payload->>'session_id', '')::uuid, v_operator_id, v_operator_name);
  v_operator_id := NULLIF(v_op->>'operator_id', '')::uuid;
  v_operator_name := v_op->>'operator_name';

  IF v_event_type NOT IN (
    'sangria', 'suprimento', 'desconto_venda', 'desconto_acima_limite', 'remover_item',
    'limpar_venda', 'cancelar_venda', 'abrir_caixa', 'fechar_caixa',
    'pendencia_caixa_resolvida', 'ajuste_fechamento', 'recontagem_caixa',
    'alterar_preco', 'ajustar_estoque', 'produto_criado',
    'produto_editado', 'produto_excluido', 'operador_criado',
    'operador_editado', 'operador_desativado', 'operador_ativado',
    'pin_recusado', 'backoffice_liberado',
    'barcode_link', 'barcode_change',
    'limite_desconto_alterado', 'teto_gaveta_alterado',
    'recebido_acima_limite', 'segmento_alterado',
    'gerente_pin_config_alterada'
  ) THEN
    RAISE EXCEPTION 'invalid_event_type: %', v_event_type;
  END IF;
  IF v_amount IS NOT NULL AND (v_amount < 0 OR v_amount > 1000000) THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  -- Autoria não pode ser inventada: operador/autorizador precisam
  -- existir nesta loja, e autorizador precisa ser gerente.
  IF v_operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
    WHERE id = v_operator_id AND store_id = v_store_id
  ) THEN
    RAISE EXCEPTION 'invalid_operator';
  END IF;
  IF v_authorized_by IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
    WHERE id = v_authorized_by AND store_id = v_store_id
      AND role = 'gerente'
  ) THEN
    RAISE EXCEPTION 'invalid_authorizer';
  END IF;

  -- Mesmo fato já gravado por outra fonte (trigger × front, RPC ×
  -- front): enriquece a linha existente em vez de duplicar.
  IF v_reference_id IS NOT NULL AND v_event_type <> 'recontagem_caixa' THEN
    SELECT id INTO v_id
      FROM public.pdv_audit_events
     WHERE store_id = v_store_id
       AND event_type = v_event_type
       AND reference_id = v_reference_id
       AND created_at > now() - interval '5 minutes'
     ORDER BY created_at DESC
     LIMIT 1;
    IF v_id IS NOT NULL THEN
      UPDATE public.pdv_audit_events SET
        operator_id = COALESCE(operator_id, v_operator_id),
        operator_name = COALESCE(
          operator_name, v_operator_name),
        authorized_by_operator_id =
          COALESCE(authorized_by_operator_id, v_authorized_by),
        authorized_by_name = COALESCE(
          authorized_by_name,
          left(NULLIF(_payload->>'authorized_by_name', ''), 120)),
        amount = COALESCE(amount, v_amount),
        reason = COALESCE(
          reason, left(NULLIF(_payload->>'reason', ''), 200)),
        detail = CASE
          WHEN length(COALESCE(detail, '')) < length(COALESCE(v_detail, ''))
            THEN v_detail
          ELSE detail
        END,
        metadata = metadata || COALESCE(_payload->'metadata', '{}'::jsonb)
      WHERE id = v_id;
      RETURN jsonb_build_object('ok', true, 'id', v_id, 'deduped', true);
    END IF;
  ELSIF v_event_type NOT IN (
    'pin_recusado', 'remover_item', 'limpar_venda', 'backoffice_liberado',
    'recontagem_caixa'
  ) THEN
    -- Retry/sync do mesmo gesto sem referência: devolve o já gravado.
    SELECT id INTO v_id
      FROM public.pdv_audit_events
     WHERE store_id = v_store_id
       AND event_type = v_event_type
       AND reference_id IS NULL
       AND detail IS NOT DISTINCT FROM v_detail
       AND amount IS NOT DISTINCT FROM v_amount
       AND operator_id IS NOT DISTINCT FROM v_operator_id
       AND created_at > now() - interval '10 seconds'
     ORDER BY created_at DESC
     LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'id', v_id, 'deduped', true);
    END IF;
  END IF;

  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, reason,
    detail, reference_id, session_id, metadata, created_by
  ) VALUES (
    v_store_id, v_event_type, v_operator_id,
    v_operator_name,
    v_authorized_by,
    left(NULLIF(_payload->>'authorized_by_name', ''), 120),
    v_amount,
    left(NULLIF(_payload->>'reason', ''), 200),
    v_detail,
    v_reference_id,
    NULLIF(_payload->>'session_id', '')::uuid,
    COALESCE(_payload->'metadata', '{}'::jsonb),
    auth.uid()
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$function$;
