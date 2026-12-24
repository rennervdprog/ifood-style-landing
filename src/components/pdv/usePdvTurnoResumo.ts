import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  byPaymentFromMovements,
  countSales,
  roundCents,
} from "@/lib/pdvReconciliacao";
import { PDV_FRESH_QUERY_OPTIONS } from "@/lib/pdvFreshData";
import { classifyClosing } from "@/pages/pdv/fechamentoCego";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";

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
  /** Reembolsos em dinheiro do turno (saem da gaveta). */
  totalReembolsosDinheiro: number;
  /** Reembolsos por forma (dinheiro/Pix/cartão/vale), valores + . */
  reembolsosByPayment: Record<string, number>;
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
  // Reembolso em dinheiro sai da gaveta; cancelamento devolve.
  // Pix/cartão/vale não geram movimento de gaveta.
  const refundMovs = movements.filter(
    (m: any) => m.type === "refund" || m.type === "refund_cancel",
  );
  const totalReembolsosDinheiro = roundCents(
    refundMovs
      .filter((m: any) => m.payment_method === "dinheiro")
      .reduce(
        (s: number, m: any) =>
          s + (m.type === "refund" ? Number(m.amount) : -Number(m.amount)),
        0,
      ),
  );
  const reembolsosByPayment: Record<string, number> = {};
  for (const m of refundMovs) {
    const method = m.payment_method || "dinheiro";
    reembolsosByPayment[method] = roundCents(
      (reembolsosByPayment[method] || 0) +
        (m.type === "refund" ? Number(m.amount) : -Number(m.amount)),
    );
  }
  const saldoEsperado =
    opening + dinheiro + totalSuprimentos - totalSangrias - totalReembolsosDinheiro;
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
    totalReembolsosDinheiro,
    reembolsosByPayment,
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

/**
 * Faturamento do turno (limpeza boutique, item 5): a venda devolvida
 * continua "finalizada" e o vale é passivo, então o faturamento
 * bruto das vendas NÃO deduz a devolução sozinho. Bruto, devoluções
 * e líquido são mostrados separados; líquido = bruto − devoluções,
 * em centavos inteiros. Isto é só leitura do relatório — não entra
 * no saldo esperado nem na diferença do fechamento (calcPdvTurnoResumo
 * acima segue intacto: devolução em vale não é dinheiro da gaveta).
 * Líquido pode ficar negativo (devolução de venda de outro turno
 * maior que as vendas deste) e é mostrado como está, sem clamp.
 */
export interface PdvTurnoFaturamento {
  /** Vendas do turno já com desconto abatido, antes das devoluções. */
  bruto: number;
  devolucoes: number;
  liquido: number;
}

export function calcPdvTurnoFaturamento(
  brutoReais: number,
  devolucoesCents: number,
  ajustes?: { descontosReais?: number; taxaServicoReais?: number },
): PdvTurnoFaturamento {
  // Bruto é o subtotal das vendas fechadas; líquido = bruto
  // − descontos + taxa de serviço − devoluções. Chamar o total
  // já líquido de "bruto" escondia desconto e taxa (23/12/2026).
  const brutoCents = Math.round((Number(brutoReais) || 0) * 100);
  const devCents = Math.round(Number(devolucoesCents) || 0);
  const descCents = Math.round((Number(ajustes?.descontosReais) || 0) * 100);
  const taxaCents = Math.round((Number(ajustes?.taxaServicoReais) || 0) * 100);
  return {
    bruto: brutoCents / 100,
    devolucoes: devCents / 100,
    liquido: (brutoCents - descCents + taxaCents - devCents) / 100,
  };
}

/**
 * Devoluções/trocas do turno em centavos, pela MESMA RPC do resumo
 * do fechamento (pdv_closing_voucher_summary → returns_cents, janela
 * abertura→fechamento da sessão) para relatório e fechamento nunca
 * divergirem. Mesma queryKey do fechamento: invalidação e cache
 * compartilhados. RPC ausente (pré-migration) devolve null — a tela
 * avisa em vez de afirmar líquido sem deduzir.
 */
export function usePdvTurnoDevolucoes(
  storeId?: string | null,
  sessionId?: string | null,
) {
  return useQuery({
    queryKey: ["pdv-closing-voucher", storeId, sessionId],
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc(
        "pdv_closing_voucher_summary",
        { _store_id: storeId, _session_id: sessionId },
      );
      if (error) {
        if (isMissingRpcError(error)) return { pendingMigration: true } as any;
        throw error;
      }
      // Mesmo formato que a tela de fechamento guarda nesta queryKey
      // (objeto cru da RPC): compartilhar a chave com formato
      // diferente faria uma tela ler o cache da outra errado.
      return data as any;
    },
    enabled: !!storeId && !!sessionId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });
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

/**
 * Reconciliação completa do turno (item 3, 23/12/2026).
 * Nenhuma diferença sem linha: recebido por forma (movimentos) =
 * vendas fechadas + parciais de mesas ainda abertas + residual
 * explicado (parcial de turno anterior vinculado neste turno etc.).
 * Faturamento líquido = vendas brutas − descontos + taxa de serviço
 * − devoluções/trocas. Vale emitido é passivo (informativo); vale
 * resgatado já está dentro do total das vendas fechadas.
 */
export interface PdvTurnoReconciliacao {
  vendasBrutas: number;
  descontos: number;
  taxaServico: number;
  totalVendasFechadas: number;
  devolucoes: number;
  faturamentoLiquido: number;
  valeEmitido: number;
  valeResgatado: number;
  recebidoPorForma: number;
  parciaisMesasAbertas: number;
  residualRecebido: number;
}

export function calcPdvTurnoReconciliacao(args: {
  orders: any[];
  recebidoPorForma: number;
  parciaisMesasAbertas: number;
  devolucoesCents?: number | null;
  valeEmitidoCents?: number | null;
  valeResgatadoCents?: number | null;
}): PdvTurnoReconciliacao {
  const valid = (args.orders ?? []).filter((o: any) => o.status !== "cancelado");
  const vendasBrutas = roundCents(valid.reduce(
    (s: number, o: any) => s + Number(o.subtotal || 0), 0));
  const descontos = roundCents(valid.reduce(
    (s: number, o: any) => s + Number(o.pdv_discount || 0), 0));
  const taxaServico = roundCents(valid.reduce(
    (s: number, o: any) => s + Number(o.metadata?.service_fee || 0), 0));
  const totalVendasFechadas = roundCents(valid.reduce(
    (s: number, o: any) => s + Number(o.total_price || 0), 0));
  const devolucoes = roundCents((args.devolucoesCents ?? 0) / 100);
  const recebidoPorForma = roundCents(args.recebidoPorForma || 0);
  const parciaisMesasAbertas = roundCents(args.parciaisMesasAbertas || 0);
  return {
    vendasBrutas,
    descontos,
    taxaServico,
    totalVendasFechadas,
    devolucoes,
    faturamentoLiquido: roundCents(totalVendasFechadas - devolucoes),
    valeEmitido: roundCents((args.valeEmitidoCents ?? 0) / 100),
    valeResgatado: roundCents((args.valeResgatadoCents ?? 0) / 100),
    recebidoPorForma,
    parciaisMesasAbertas,
    residualRecebido: roundCents(
      recebidoPorForma - totalVendasFechadas - parciaisMesasAbertas),
  };
}
