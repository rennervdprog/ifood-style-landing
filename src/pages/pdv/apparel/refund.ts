// Reembolso boutique (20/12/2026): formas, sugestão pela forma
// original e validação em centavos inteiros. Espelho das regras do
// servidor (apparel_return_items na migration do reembolso) — a tela
// sugere e resume, quem decide é o banco.

export type RefundMethod =
  | "dinheiro"
  | "pix_manual"
  | "maquininha_credito"
  | "maquininha_debito"
  | "vale_credito";

export interface RefundLeg {
  method: RefundMethod;
  amount_cents: number;
}

export const REFUND_METHOD_LABELS: Record<RefundMethod, string> = {
  dinheiro: "Dinheiro",
  pix_manual: "Pix manual",
  maquininha_credito: "Cartão (estorno manual)",
  maquininha_debito: "Cartão débito (estorno manual)",
  vale_credito: "Vale-crédito",
};

/** Destino honesto: Pix/cartão do PDV são manuais, sem estorno automático. */
export const REFUND_METHOD_DESTINATION: Record<RefundMethod, string> = {
  dinheiro: "sai da gaveta agora",
  pix_manual: "você faz o Pix na mão (sem estorno automático)",
  maquininha_credito: "você estorna na maquininha (sem estorno automático)",
  maquininha_debito: "você estorna na maquininha (sem estorno automático)",
  vale_credito: "vira vale-crédito da loja",
};

/** Método cru da venda -> forma de reembolso. Fiado sugere vale. */
export function normalizeRefundMethod(raw: string | null | undefined): RefundMethod {
  const m = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (["dinheiro", "cash", "especie", "espécie"].includes(m)) return "dinheiro";
  if (m.includes("pix")) return "pix_manual";
  if (m.includes("debito") || m.includes("débito")) return "maquininha_debito";
  if (m.includes("credito") || m.includes("crédito") || m.includes("cartao") || m.includes("cartão") || m === "card") {
    return "maquininha_credito";
  }
  // vale_credito, fiado e desconhecido: vale-crédito é o destino
  // seguro (não inventa dinheiro na gaveta).
  return "vale_credito";
}

export interface OriginalLeg {
  method?: string | null;
  amount?: number | null;
  amount_cents?: number | null;
}

/**
 * Sugestão de reembolso na forma original, proporcional às pernas da
 * venda, em centavos com maior resto (soma exata). Venda dividida
 * R$ 50 (dinheiro 30 + Pix 20) devolvendo R$ 25 sugere 15 + 10.
 * Sem pernas legíveis, usa o método principal pelo total.
 */
export function suggestRefundLegs(args: {
  returnTotalCents: number;
  originalLegs?: OriginalLeg[] | null;
  primaryMethod?: string | null;
}): RefundLeg[] {
  const total = Math.max(0, Math.round(args.returnTotalCents));
  if (total === 0) return [];
  const byMethod = new Map<RefundMethod, number>();
  for (const leg of args.originalLegs || []) {
    const cents =
      leg.amount_cents != null
        ? Math.round(Number(leg.amount_cents) || 0)
        : Math.round((Number(leg.amount) || 0) * 100);
    if (cents <= 0) continue;
    const method = normalizeRefundMethod(leg.method);
    byMethod.set(method, (byMethod.get(method) || 0) + cents);
  }
  if (byMethod.size === 0) {
    return [{ method: normalizeRefundMethod(args.primaryMethod), amount_cents: total }];
  }
  const originalTotal = [...byMethod.values()].reduce((s, v) => s + v, 0);
  const shares = [...byMethod.entries()].map(([method, cents]) => {
    const exact = (total * cents) / originalTotal;
    return { method, floor: Math.floor(exact), rest: exact - Math.floor(exact) };
  });
  let missing = total - shares.reduce((s, x) => s + x.floor, 0);
  shares.sort((a, b) => b.rest - a.rest);
  for (const share of shares) {
    if (missing <= 0) break;
    share.floor += 1;
    missing -= 1;
  }
  return shares
    .filter((x) => x.floor > 0)
    .map((x) => ({ method: x.method, amount_cents: x.floor }));
}

export function refundLegsTotalCents(legs: RefundLeg[]): number {
  return legs.reduce((s, l) => s + Math.max(0, Math.round(l.amount_cents)), 0);
}

export function refundCashCents(legs: RefundLeg[]): number {
  return legs
    .filter((l) => l.method === "dinheiro")
    .reduce((s, l) => s + Math.max(0, Math.round(l.amount_cents)), 0);
}

export function refundVoucherCents(legs: RefundLeg[]): number {
  return legs
    .filter((l) => l.method === "vale_credito")
    .reduce((s, l) => s + Math.max(0, Math.round(l.amount_cents)), 0);
}

/** Erro em português ou null. Soma tem que fechar no centavo. */
export function validateRefundLegs(
  legs: RefundLeg[],
  returnTotalCents: number,
): string | null {
  const total = Math.round(returnTotalCents);
  const clean = legs.filter((l) => Math.round(l.amount_cents) !== 0);
  if (clean.length === 0) return "Escolha como o cliente recebe o reembolso.";
  if (clean.some((l) => !Number.isInteger(l.amount_cents) || l.amount_cents < 0)) {
    return "Valor de reembolso precisa fechar em centavos.";
  }
  const sum = refundLegsTotalCents(clean);
  if (sum !== total) {
    const diff = Math.abs(total - sum) / 100;
    const fmt = diff.toFixed(2).replace(".", ",");
    return sum < total
      ? `Faltam R$ ${fmt} para fechar o reembolso.`
      : `Passou R$ ${fmt} do valor devolvido.`;
  }
  return null;
}

/** Pernas iguais (método+valor) às sugeridas pela forma original? */
export function refundMatchesOriginal(legs: RefundLeg[], suggested: RefundLeg[]): boolean {
  const agg = (list: RefundLeg[]) => {
    const map = new Map<string, number>();
    for (const l of list) {
      if (l.amount_cents <= 0) continue;
      map.set(l.method, (map.get(l.method) || 0) + l.amount_cents);
    }
    return map;
  };
  const a = agg(legs);
  const b = agg(suggested);
  if (a.size !== b.size) return false;
  for (const [method, cents] of a) if (b.get(method) !== cents) return false;
  return true;
}

/** Saldo esperado da gaveta com reembolso em dinheiro (centavos). */
export function drawerAfterRefundCents(args: {
  openingCents: number;
  cashSalesCents: number;
  suprimentosCents: number;
  sangriasCents: number;
  cashRefundsCents: number;
  cashRefundCancelsCents?: number;
}): number {
  return (
    Math.round(args.openingCents) +
    Math.round(args.cashSalesCents) +
    Math.round(args.suprimentosCents) -
    Math.round(args.sangriasCents) -
    Math.round(args.cashRefundsCents) +
    Math.round(args.cashRefundCancelsCents || 0)
  );
}
