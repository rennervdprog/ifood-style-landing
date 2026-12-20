import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  byPaymentFromMovements,
  countSales,
  roundCents,
} from "@/lib/pdvReconciliacao";
import { PDV_FRESH_QUERY_OPTIONS } from "@/lib/pdvFreshData";
import { classifyClosing } from "@/pages/pdv/fechamentoCego";

// ─── Resumo de conferência de um turno ───────────────────────────────────────

export interface PdvTurnoResumo {
  opening: number;
  closing: number;
  totalVendido: number;
  salesCount: number;
  totalSangrias: number;
  totalSuprimentos: number;
  /** Vendas em dinheiro (compõem o saldo esperado do caixa). */
  dinheiro: number;
  saldoEsperado: number;
  /** null quando o turno está aberto ou sem valor contado. */
  diff: number | null;
  isOk: boolean;
  byPayment: Record<string, number>;
}

/**
 * Cálculos de conferência de caixa de um turno.
 * Mesma lógica do detalhe inline do histórico (PdvSessionDetail) —
 * fonte única para não duplicar regra de negócio.
 */
export function calcPdvTurnoResumo(
  session: any,
  movements: any[],
  /** Ids de pedidos cancelados — vendas vinculadas são excluídas dos totais. */
  canceledOrderIds?: Set<string> | null
): PdvTurnoResumo {
  const opening = Number(session?.opening_amount || 0);
  const closing = Number(session?.closing_amount || 0);
  // Vendas canceladas continuam com type='sale' no movimento — excluir aqui.
  const isCanceledSale = (m: any) =>
    !!m.order_id && !!canceledOrderIds?.has(m.order_id);
  const sales = movements.filter((m: any) => m.type === "sale" && !isCanceledSale(m));
  const totalVendido = roundCents(sales.reduce((s: number, m: any) => s + Number(m.amount), 0));
  const totalSangrias = movements
    .filter((m: any) => m.type === "sangria")
    .reduce((s: number, m: any) => s + Number(m.amount), 0);
  const totalSuprimentos = movements
    .filter((m: any) => m.type === "suprimento")
    .reduce((s: number, m: any) => s + Number(m.amount), 0);
  const dinheiro = sales
    .filter((m: any) => m.payment_method === "dinheiro")
    .reduce((s: number, m: any) => s + Number(m.amount), 0);
  const saldoEsperado = opening + dinheiro + totalSuprimentos - totalSangrias;
  // Item 3: sem tolerância — conferido só com diferença de R$ 0,00
  // (antes |diff| < R$ 0,05 escondia falta/sobra de até 4 centavos).
  // Turno fechado contando R$ 0,00 também tem diferença (não é "sem
  // contagem"); turno aberto segue sem diff.
  const isClosed =
    session?.status === "closed" || !!session?.closed_at;
  const closingClass =
    isClosed || closing > 0
      ? classifyClosing(closing, saldoEsperado)
      : null;
  const diff = closingClass ? closingClass.diffAmount : null;
  const isOk = closingClass?.isOk ?? false;
  // Detalhamento soma exatamente totalVendido (todas as formas).
  const byPayment = byPaymentFromMovements(sales);
  // D1 (Fase 2): conta PEDIDOS, não movimentos — a venda dividida gera um
  // movimento por forma de pagamento, mas é uma venda só. Mesma regra de
  // turnoVendasCount (PdvPageTeste) e de total_orders da RPC
  // get_pdv_session_summary: pedidos distintos + movimentos sem order_id.
  const salesCount = countSales(sales);
  return {
    opening,
    closing,
    totalVendido,
    salesCount,
    totalSangrias,
    totalSuprimentos,
    dinheiro,
    saldoEsperado,
    diff,
    isOk,
    byPayment,
  };
}

/**
 * Ids de pedidos cancelados de um turno — união das duas fontes que o front
 * já usa: (a) movimento type='cancellation' em pdv_movements (o que o PDV
 * ao vivo lê) e (b) orders.status='cancelado' (o que o Histórico lê).
 *
 * D2: a definição de pdv_cancel_sale não existe no repo (só a chamada e um
 * REVOKE) e o corpo deployado só pode ser lido com o banco de volta
 * (Fase 5/P1). Enquanto não se prova que a RPC insere o movimento, a união
 * garante que a venda cancelada some dos totais do turno qualquer que seja
 * a fonte que existir no banco.
 */
export function getCanceledOrderIds(
  movements: any[],
  orders?: Array<{ id: string; status?: string | null }> | null
): Set<string> {
  const ids = new Set<string>();
  (movements ?? []).forEach((m: any) => {
    if (m?.type === "cancellation" && m?.order_id) ids.add(m.order_id as string);
  });
  (orders ?? []).forEach((o) => {
    if (o?.status === "cancelado" && o?.id) ids.add(o.id);
  });
  return ids;
}

/** Linha de sessão de caixa pelo id. */
export function usePdvSession(sessionId?: string | null) {
  return useQuery({
    queryKey: ["pdv-session", sessionId],
    queryFn: async () => {
      const { data } = await supabase
        .from("pdv_sessions" as any)
        .select("*")
        .eq("id", sessionId)
        .maybeSingle();
      return (data ?? null) as any | null;
    },
    enabled: !!sessionId,
    // Item 1: estado do turno sempre confirmado ao abrir a tela.
    ...PDV_FRESH_QUERY_OPTIONS,
  });
}

/**
 * Todas as movimentações de um turno (vendas, sangrias, suprimentos...).
 * Mesma queryKey do detalhe inline do histórico — compartilha o cache.
 */
export function usePdvSessionMovements(sessionId?: string | null) {
  return useQuery({
    queryKey: ["pdv-session-mov", sessionId],
    queryFn: async () => {
      const { data } = await supabase
        .from("pdv_movements" as any)
        .select("*")
        .eq("session_id", sessionId)
        .order("created_at", { ascending: false });
      return (data || []) as any[];
    },
    enabled: !!sessionId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });
}

/** "08/10 12:37" — formato curto para cabeçalhos de turno. */
export const formatPdvDateTime = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
