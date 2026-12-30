-- Bug de cancelamento 30/12/2026 (teste do PR 1 do pacote P0):
-- turno "Dono da loja" sem operador selecionado por PIN nao
-- conseguia cancelar venda: a tela bloqueava com "Selecione o
-- operador do terminal antes de cancelar." e esta RPC devolvia
-- operator_required para _operator_id NULL, sem nenhuma tela de
-- selecao. Correcao na raiz: sem operador, o executor e o dono
-- autenticado ("Dono da loja", mesma regra da venda/atribuicao);
-- operador informado continua validado na loja; gerente do PIN
-- segue autorizador separado na Auditoria. Base: definicao viva
-- conferida identica a de 20261222120000 antes desta troca.
-- Independente da migration do PR 2 (20261230130000, que so
-- aposenta a overload antiga de 3 args): pode aplicar antes ou
-- depois dela.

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
      IF _cash_amount <> 0 THEN
        UPDATE public.pdv_sessions
           SET closing_difference = COALESCE(closing_difference, 0) + _cash_amount
         WHERE id = _order.pdv_session_id AND status = 'closed'
         RETURNING closing_difference INTO _new_difference;
      ELSE
        SELECT closing_difference INTO _new_difference
          FROM public.pdv_sessions WHERE id = _order.pdv_session_id;
      END IF;
      RETURN jsonb_build_object('ok', true,
        'operator_name', _operator_name,
        'manager_name', _manager_name,
        'session_closed', true, 'cash_amount', _cash_amount,
        'closing_difference', _new_difference);
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true,
    'operator_name', _operator_name, 'manager_name', _manager_name,
    'session_closed', false);
END;
$function$
;
