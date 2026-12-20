-- Itens 3 e 4 do pacote "PDV 100% funcional" (19/12/2026).
-- NÃO APLICADA — arquivo para o coordenador aplicar com a palavra do
-- Renner. Depende de 20261219140000 (pdv_audit_events) e
-- 20261219190000 (whitelist atual de pdv_log_audit_event).
--
-- Item 3 — fechamento cego sem tolerância:
--   pdv_close_session ganha _justification. Diferença (contado −
--   esperado recalculado no servidor) diferente de R$ 0,00 sem
--   justificativa escrita é recusada (justification_required) e nada
--   fecha. Com justificativa, ela é gravada em
--   pdv_sessions.closing_justification e o fechamento entra na
--   Auditoria (fechar_caixa) com autorizador, diferença exata e
--   motivo, na mesma transação. O front já manda _justification só
--   quando há divergência e, enquanto esta migration não é aplicada,
--   cai para a assinatura antiga registrando a justificativa via
--   pdv_log_audit_event — aplicar esta migration não exige troca de
--   front, e não aplicar não quebra o fechamento.
--
-- Item 4 — auditoria sem duplicar na gravação:
--   pdv_log_audit_event deixa de inserir linha nova quando o mesmo
--   fato já foi gravado segundos antes por outra fonte (trigger do
--   banco × front, RPC de sangria × front): mesma loja+tipo+
--   referência em 5 minutos enriquece a linha existente com
--   operador/autorizador/motivo que faltavam e devolve o mesmo id.
--   Retry/sync sem referência (mesmo tipo+detalhe+valor+operador em
--   10 segundos) também devolve o evento já gravado. PIN recusado,
--   remover item, limpar venda e liberar backoffice ficam fora do
--   dedupe sem referência: repetir é fato novo e continua aparecendo.
--   O trigger de estoque passa a gravar detalhe em português com a
--   unidade do produto (kg/un) em metadata.unit — amount de estoque
--   é quantidade, nunca dinheiro.
--
-- Rollback: recriar pdv_close_session/pdv_log_audit_event/
-- pdv_audit_stock_movement dos corpos de 20261218170000/
-- 20261219190000/20261219140000 e (opcional) DROP COLUMN
-- pdv_sessions.closing_justification.

-- ── Item 3: justificativa do fechamento divergente ──────────────────
ALTER TABLE public.pdv_sessions
  ADD COLUMN IF NOT EXISTS closing_justification text;

-- A assinatura antiga sai para o PostgREST não ficar ambíguo entre
-- duas funções com parâmetros default (chamada sem _justification
-- precisa resolver para esta).
DROP FUNCTION IF EXISTS public.pdv_close_session(
  uuid, uuid, text, numeric, numeric, text, jsonb
);

CREATE OR REPLACE FUNCTION public.pdv_close_session(
  _session_id uuid,
  _store_id uuid,
  _pin text,
  _counted_amount numeric,
  _expected_amount numeric DEFAULT NULL,
  _closing_method text DEFAULT 'open'::text,
  _denomination_count jsonb DEFAULT NULL::jsonb,
  _justification text DEFAULT NULL
)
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
BEGIN
  IF _session_id IS NULL OR _store_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;
  IF _pin IS NULL OR _pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch');
  END IF;
  IF _counted_amount IS NULL OR _counted_amount < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;

  PERFORM public.pdv_assert_store_owner(_store_id);

  SELECT public.pdv_verify_manager_pin(_store_id, _pin) INTO v_verify;
  IF v_verify IS NULL OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false,
      'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
      'retry_after_seconds', NULLIF(v_verify->>'retry_after_seconds', '')::integer);
  END IF;
  v_operator_id := NULLIF(v_verify->>'operator_id', '')::uuid;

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
  -- em dinheiro sem canceladas + suprimentos − sangrias. O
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
    INTO v_expected_amount
    FROM public.pdv_movements m
    WHERE m.session_id = _session_id AND m.store_id = _store_id;

  -- Item 3: sem tolerância. Diferença exata no centavo; qualquer
  -- valor ≠ R$ 0,00 exige justificativa escrita (mínimo 3 caracteres,
  -- mesma regra da tela) autorizada pelo PIN do gerente acima.
  v_closing_difference := round(_counted_amount - v_expected_amount, 2);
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
    closed_by_operator_id = v_operator_id
  WHERE id = _session_id AND store_id = _store_id AND status = 'open'
  RETURNING closing_amount, closing_difference
    INTO v_closing_amount, v_closing_difference;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_closed');
  END IF;

  -- Auditoria do fechamento na mesma transação: autorizador é o
  -- gerente do PIN; divergência leva valor exato e justificativa.
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, authorized_by_operator_id,
    authorized_by_name, amount, reason, detail, reference_id,
    session_id, metadata, created_by
  ) VALUES (
    _store_id,
    'fechar_caixa',
    v_operator_id,
    v_verify->>'operator_name',
    abs(v_closing_difference),
    CASE WHEN v_closing_difference <> 0 THEN v_justification ELSE NULL END,
    CASE
      WHEN v_closing_difference = 0 THEN
        format('Fechamento de caixa conferido · diferença R$ 0,00 · contado R$ %s',
          replace(to_char(_counted_amount, 'FM999999990.00'), '.', ','))
      ELSE
        format('Fechamento com divergência de %sR$ %s · contado R$ %s · esperado R$ %s · justificativa: %s',
          CASE WHEN v_closing_difference < 0 THEN '−' ELSE '+' END,
          replace(to_char(abs(v_closing_difference), 'FM999999990.00'), '.', ','),
          replace(to_char(_counted_amount, 'FM999999990.00'), '.', ','),
          replace(to_char(v_expected_amount, 'FM999999990.00'), '.', ','),
          v_justification)
    END,
    _session_id,
    _session_id,
    jsonb_build_object(
      'unit', 'brl',
      'difference', v_closing_difference,
      'counted_amount', _counted_amount,
      'expected_amount', v_expected_amount
    ),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'session_id', _session_id,
    'closing_amount', v_closing_amount,
    'closing_difference', v_closing_difference,
    'expected_amount', v_expected_amount,
    'closed_by_operator_id', v_operator_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_close_session(
  uuid, uuid, text, numeric, numeric, text, jsonb, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_close_session(
  uuid, uuid, text, numeric, numeric, text, jsonb, text
) TO authenticated, service_role;

-- ── Item 4: pdv_log_audit_event sem duplicar o mesmo fato ───────────
-- Corpo de 20261219190000 + dedupe antes do INSERT.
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
  v_id uuid;
BEGIN
  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'store_id é obrigatório';
  END IF;
  PERFORM public.pdv_assert_store_owner(v_store_id);

  IF v_event_type NOT IN (
    'sangria', 'suprimento', 'desconto_acima_limite', 'remover_item',
    'limpar_venda', 'cancelar_venda', 'abrir_caixa', 'fechar_caixa',
    'alterar_preco', 'ajustar_estoque', 'produto_criado',
    'produto_editado', 'produto_excluido', 'operador_criado',
    'operador_editado', 'operador_desativado', 'operador_ativado',
    'pin_recusado', 'backoffice_liberado',
    'barcode_link', 'barcode_change',
    'limite_desconto_alterado', 'teto_gaveta_alterado'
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
  IF v_reference_id IS NOT NULL THEN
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
          operator_name, left(NULLIF(_payload->>'operator_name', ''), 120)),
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
    'pin_recusado', 'remover_item', 'limpar_venda', 'backoffice_liberado'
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
    left(NULLIF(_payload->>'operator_name', ''), 120),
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

REVOKE ALL ON FUNCTION public.pdv_log_audit_event(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_log_audit_event(jsonb)
  TO authenticated, service_role;

-- ── Item 4: estoque ajustado em português, com unidade ──────────────
-- Corpo de 20261219140000; detalhe deixa de ser "Produto: in 1.500
-- (saldo 2.000)" e amount ganha metadata.unit (kg/un).
CREATE OR REPLACE FUNCTION public.pdv_audit_stock_movement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_store uuid;
  v_name text;
  v_unit text;
  v_type_label text;
BEGIN
  -- Baixa por venda é rotina, não ajuste sensível.
  IF NEW.type = 'sale' THEN
    RETURN NEW;
  END IF;
  BEGIN
    SELECT p.store_id, p.name,
           CASE
             WHEN ps.unit IN ('kg', 'g')
               OR COALESCE(p.sold_by_weight,
                    (p.metadata->>'sold_by_weight')::boolean, false)
               THEN 'kg'
             ELSE 'un'
           END
      INTO v_store, v_name, v_unit
      FROM public.products p
      LEFT JOIN public.product_stock ps ON ps.product_id = p.id
     WHERE p.id = NEW.product_id;
    IF v_store IS NOT NULL THEN
      v_type_label := CASE NEW.type
        WHEN 'in' THEN 'entrada'
        WHEN 'out' THEN 'saída'
        WHEN 'loss' THEN 'perda'
        WHEN 'adjust' THEN 'correção do saldo'
        ELSE 'ajuste'
      END;
      INSERT INTO public.pdv_audit_events (
        store_id, event_type, amount, reason, detail, reference_id,
        metadata, created_by
      ) VALUES (
        v_store, 'ajustar_estoque', NEW.quantity, NEW.reason,
        left(format('%s: %s de %s %s (saldo %s %s)',
          COALESCE(v_name, 'Produto'), v_type_label,
          replace(NEW.quantity::text, '.', ','), v_unit,
          replace(NEW.balance_after::text, '.', ','), v_unit), 500),
        NEW.product_id,
        jsonb_build_object(
          'unit', v_unit,
          'quantity', NEW.quantity,
          'balance_after', NEW.balance_after,
          'movement_type', NEW.type
        ),
        auth.uid()
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$function$;
