-- D1 (Fase 2 do plano de correção do PDV, 2026-12-05)
-- ─────────────────────────────────────────────────────────────────────────────
-- `get_pdv_session_summary` somava TODOS os movimentos type='sale' do turno,
-- sem excluir vendas canceladas, e fazia COUNT(*) de movimentos em
-- `total_orders` — a venda dividida (1 pedido, 2 movimentos) contava como
-- 2 vendas. A tela de fechamento e o Relatório Z herdavam esses números
-- inflados e se contradiziam com o saldo esperado (que já estava certo).
--
-- Esta migration REESCREVE a função (mesma assinatura, mesmas chaves de
-- retorno, mesma checagem de acesso):
--   1. Exclui vendas canceladas. Cancelado = `orders.status = 'cancelado'`
--      (o critério robusto que PdvRelatorios, PdvHistorico e
--      PdvTurnoConferenciaCard já usam no front) OU movimento
--      type='cancellation' na sessão (o critério do PDV ao vivo).
--   2. `total_orders` conta PEDIDOS distintos, não movimentos: venda
--      dividida = 1 venda. Movimento de venda sem `order_id` conta como
--      1 venda (mesma regra de `turnoVendasCount` em PdvPageTeste.tsx).
--   3. `by_payment` usa o mesmo filtro — o "Por pagamento" do fechamento
--      e do Z passa a bater com o total.
--
-- NÃO toca nos cálculos da taxa Pix (item 22, decisões pendentes).
--
-- Prova T1 (Fase 5, quando o Supabase voltar — NÃO aplicar agora, banco
-- pausado desde 03/12): turno com abertura R$ 100, venda R$ 100 dividida
-- (R$ 60 dinheiro + R$ 40 PIX), venda R$ 50 cancelada, sangria R$ 20 →
-- a RPC deve devolver total_sales = 100, total_orders = 1,
-- by_payment = {dinheiro: 60, maquininha_pix: 40}; o fechamento mostra
-- R$ 100 / 1 venda / esperado R$ 140 e o Relatório Z bate com ele.
-- (O "esperado R$ 140" também depende do mecanismo de exclusão do
-- saldo esperado ao vivo — D2, item 2.5; D1 garante os números da RPC.)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_pdv_session_summary(_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  result jsonb;
  total_sales numeric;
  total_orders integer;
  by_payment jsonb;
BEGIN
  -- valida acesso: dono da loja do turno OU admin (inalterado)
  IF NOT EXISTS (
    SELECT 1
    FROM public.pdv_sessions ps
    JOIN public.stores s ON s.id = ps.store_id
    WHERE ps.id = _session_id
      AND (s.owner_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))
  ) THEN
    RAISE EXCEPTION 'Access denied to session %', _session_id;
  END IF;

  -- D1: exclui cancelados e conta pedidos, não movimentos.
  -- O filtro de cancelado é o mesmo nas duas consultas abaixo.
  SELECT
    COALESCE(SUM(amount), 0),
    (COUNT(DISTINCT order_id) + COUNT(*) FILTER (WHERE order_id IS NULL))::integer
  INTO total_sales, total_orders
  FROM public.pdv_movements m
  WHERE m.session_id = _session_id
    AND m.type = 'sale'
    AND NOT EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = m.order_id AND o.status = 'cancelado'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.pdv_movements c
      WHERE c.session_id = _session_id
        AND c.type = 'cancellation'
        AND c.order_id = m.order_id
    );

  SELECT COALESCE(jsonb_object_agg(payment_method, total), '{}'::jsonb)
  INTO by_payment
  FROM (
    SELECT payment_method, SUM(amount) AS total
    FROM public.pdv_movements m
    WHERE m.session_id = _session_id
      AND m.type = 'sale'
      AND payment_method IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.orders o
        WHERE o.id = m.order_id AND o.status = 'cancelado'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.pdv_movements c
        WHERE c.session_id = _session_id
          AND c.type = 'cancellation'
          AND c.order_id = m.order_id
      )
    GROUP BY payment_method
  ) t;

  result := jsonb_build_object(
    'total_sales', total_sales,
    'total_orders', total_orders,
    'by_payment', by_payment
  );

  RETURN result;
END;
$$;
