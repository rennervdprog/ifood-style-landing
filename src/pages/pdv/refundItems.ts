// Reembolso parcial por item (20/12/2026): preço líquido pago por
// linha, em centavos inteiros, com desconto rateado determinístico.
//
// Regra (espelho do servidor pdv_refund_sale_items):
// - total pago da venda = total_price em centavos;
// - cada linha recebe uma fatia proporcional ao bruto da linha
//   (unit_price × quantity), maior resto, soma exata do total pago;
// - reembolsar q de uma linha já com r reembolsados paga
//   round(fatia × (r+q)/quantidade) − já reembolsado em centavos,
//   então a última unidade zera o restante no centavo, sem sobra.

export interface RefundLineInput {
  id: string;
  quantity: number;
  unitPrice: number;
  refundedQuantity?: number;
  refundedCents?: number;
}

export interface RefundLineCalc {
  id: string;
  quantity: number;
  grossCents: number;
  paidCents: number;
  refundedQuantity: number;
  refundedCents: number;
  remainingQuantity: number;
  remainingCents: number;
}

export function allocatePaidCents(
  lines: RefundLineInput[],
  totalPaidCents: number,
): RefundLineCalc[] {
  const total = Math.max(0, Math.round(totalPaidCents));
  const gross = lines.map((l) =>
    Math.max(0, Math.round(Number(l.unitPrice || 0) * Number(l.quantity || 0) * 100)),
  );
  const grossTotal = gross.reduce((s, v) => s + v, 0);
  const shares = lines.map((l, i) => {
    const exact = grossTotal > 0 ? (total * gross[i]) / grossTotal : 0;
    return { i, floor: Math.floor(exact), rest: exact - Math.floor(exact) };
  });
  let missing = total - shares.reduce((s, x) => s + x.floor, 0);
  const order = [...shares].sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const share of order) {
    if (missing <= 0) break;
    share.floor += 1;
    missing -= 1;
  }
  const paidByIndex = new Map(shares.map((s) => [s.i, s.floor]));
  return lines.map((l, i) => {
    const quantity = Number(l.quantity || 0);
    const refundedQuantity = Math.min(quantity, Math.max(0, Number(l.refundedQuantity || 0)));
    const paidCents = paidByIndex.get(i) || 0;
    const refundedCents = Math.min(
      paidCents,
      Math.max(0, Math.round(Number(l.refundedCents || 0))),
    );
    return {
      id: l.id,
      quantity,
      grossCents: gross[i],
      paidCents,
      refundedQuantity,
      refundedCents,
      remainingQuantity: Math.max(0, quantity - refundedQuantity),
      remainingCents: Math.max(0, paidCents - refundedCents),
    };
  });
}

/** Centavos de reembolsar `qty` a mais desta linha. */
export function refundQtyCents(line: RefundLineCalc, qty: number): number {
  const q = Math.max(0, Math.min(qty, line.remainingQuantity));
  if (q <= 0 || line.quantity <= 0) return 0;
  const cumulative = Math.round(
    (line.paidCents * (line.refundedQuantity + q)) / line.quantity,
  );
  return Math.max(0, Math.min(line.remainingCents, cumulative - line.refundedCents));
}

export type SaleRefundStatus = "sem_reembolso" | "parcialmente_reembolsada" | "reembolsada";

export function saleRefundStatus(args: {
  totalPaidCents: number;
  refundedCents: number;
}): { status: SaleRefundStatus; label: string; remainingCents: number } {
  const total = Math.max(0, Math.round(args.totalPaidCents));
  const refunded = Math.max(0, Math.round(args.refundedCents));
  const remainingCents = Math.max(0, total - refunded);
  if (refunded <= 0) {
    return { status: "sem_reembolso", label: "Sem reembolso", remainingCents };
  }
  if (remainingCents <= 0) {
    return { status: "reembolsada", label: "Reembolsada", remainingCents };
  }
  return {
    status: "parcialmente_reembolsada",
    label: "Parcialmente reembolsada",
    remainingCents,
  };
}
