// Vale-crédito da boutique (finalização 20/12/2026, item 1).
// Regras puras, em CENTAVOS inteiros, espelhadas no servidor
// (migration 20261220140000): o front nunca decide saldo — ele só
// monta a intenção (código + valor) e o servidor, com lock na linha
// do vale dentro da mesma transação da venda, aceita ou recusa.
// Sem React/Supabase — testável isolado.
import { pdvPaymentCalc } from "../state/pdvPaymentCalc";

export type VoucherStatus =
  | "active"
  | "partially_redeemed"
  | "redeemed"
  | "expired"
  | "cancelled";

export interface VoucherInfo {
  code: string;
  initialAmountCents: number;
  balanceCents: number;
  status: VoucherStatus;
  expiresAt: string | null;
  storeName?: string | null;
}

/** Limite padrão (centavos) acima do qual resgatar pede PIN de gerente. */
export const VOUCHER_PIN_LIMIT_DEFAULT_CENTS = 10_000; // R$ 100,00

/**
 * Limite configurável por loja: settings.pdv_voucher_pin_limit_cents
 * (centavos) ou settings.pdv_voucher_pin_limit (reais). Sem config
 * válida, vale o padrão declarado de R$ 100.
 */
export function voucherPinLimitCents(settings: unknown): number {
  const s = (settings || {}) as Record<string, unknown>;
  const cents = Number(s.pdv_voucher_pin_limit_cents);
  if (Number.isFinite(cents) && cents >= 0) return Math.round(cents);
  const reais = Number(s.pdv_voucher_pin_limit);
  if (Number.isFinite(reais) && reais >= 0) return Math.round(reais * 100);
  return VOUCHER_PIN_LIMIT_DEFAULT_CENTS;
}

export function voucherNeedsManagerPin(
  amountCents: number,
  settings: unknown,
): boolean {
  return Math.round(amountCents) > voucherPinLimitCents(settings);
}

/**
 * Normaliza o código digitado/lido: maiúsculas, sem espaços.
 * Aceita "VALE-ABCD1234", "vale abcd1234" e o miolo "ABCD1234"
 * (etiqueta/leitor podem entregar sem o prefixo) — o servidor faz a
 * mesma normalização e só aceita vale DESTA loja.
 */
export function normalizeVoucherCode(raw: string | null | undefined): string {
  const clean = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!clean) return "";
  if (/^[A-Z0-9]{8}$/.test(clean)) return `VALE-${clean}`;
  return clean;
}

export const toCents = (reais: number): number =>
  Math.round((Number(reais) || 0) * 100);
export const fromCents = (cents: number): number =>
  Math.round(Number(cents) || 0) / 100;

/** Status efetivo: vencimento manda sobre o status gravado. */
export function voucherEffectiveStatus(
  v: Pick<VoucherInfo, "status" | "balanceCents" | "initialAmountCents" | "expiresAt">,
  now: Date = new Date(),
): VoucherStatus {
  if (v.status === "cancelled") return "cancelled";
  if (v.expiresAt && new Date(v.expiresAt).getTime() <= now.getTime()) {
    return "expired";
  }
  if (v.balanceCents <= 0) return "redeemed";
  if (v.balanceCents < v.initialAmountCents) return "partially_redeemed";
  return "active";
}

/** Motivo de bloqueio do resgate, ou null se pode resgatar. */
export function voucherBlockReason(
  v: VoucherInfo | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!v) return "Vale não encontrado nesta loja. Confira o código — vale de outra loja não é aceito aqui.";
  const status = voucherEffectiveStatus(v, now);
  if (status === "cancelled") return `Vale ${v.code} foi cancelado e não pode ser usado.`;
  if (status === "expired") {
    const when = v.expiresAt
      ? ` em ${new Date(v.expiresAt).toLocaleDateString("pt-BR")}`
      : "";
    return `Vale ${v.code} venceu${when} e não pode ser usado.`;
  }
  if (status === "redeemed" || v.balanceCents <= 0) {
    return `Vale ${v.code} já foi usado por completo (saldo R$ 0,00).`;
  }
  return null;
}

export interface VoucherRedeemPlan {
  /** Quanto do vale entra nesta venda (centavos, 0..min(saldo,total)). */
  amountCents: number;
  /** Saldo que sobra no vale depois da venda. */
  remainingBalanceCents: number;
  /** Quanto falta pagar em dinheiro/Pix/cartão. */
  remainderCents: number;
  /** true quando o vale sozinho fecha a venda. */
  coversTotal: boolean;
}

/**
 * Plano de resgate: parcial ou total, nunca acima do saldo nem do
 * total da venda (vale não gera troco em dinheiro).
 * Ex.: venda R$ 50, vale R$ 45 -> amount 4500, remainder 500 (dinheiro),
 * saldo restante 0. Venda R$ 30, vale R$ 45 -> amount 3000, sobra 1500.
 */
export function voucherRedeemPlan(args: {
  totalCents: number;
  balanceCents: number;
  requestedCents?: number | null;
}): VoucherRedeemPlan {
  // Regra única (pdvPaymentCalc): aplicado = min(saldo, total,
  // pedido); restante = total − aplicado. Não recalcular aqui.
  const calc = pdvPaymentCalc({
    totalCents: args.totalCents,
    voucherBalanceCents: args.balanceCents,
    voucherRequestedCents: args.requestedCents ?? null,
  });
  return {
    amountCents: calc.voucherAppliedCents,
    remainingBalanceCents: calc.voucherRemainingBalanceCents,
    remainderCents: calc.amountDueCents,
    coversTotal: calc.voucherCoversTotal,
  };
}

/**
 * Resumo financeiro do fechamento (item 4): bruto, desconto,
 * devolução, vale emitido/resgatado/aberto e dinheiro esperado SEM
 * contar vale como dinheiro na gaveta. Tudo em centavos.
 */
export interface ClosingSummaryCents {
  grossCents: number;
  discountCents: number;
  returnsCents: number;
  voucherIssuedCents: number;
  voucherRedeemedCents: number;
  voucherOpenCents: number;
  cashExpectedCents: number;
}

export function closingSummaryCents(args: {
  openingCents: number;
  cashSalesCents: number;
  sangriasCents: number;
  suprimentosCents: number;
  grossCents: number;
  discountCents: number;
  returnsCents: number;
  voucherIssuedCents: number;
  voucherRedeemedCents: number;
  voucherOpenCents: number;
}): ClosingSummaryCents {
  const r = (n: number) => Math.round(Number(n) || 0);
  return {
    grossCents: r(args.grossCents),
    discountCents: r(args.discountCents),
    returnsCents: r(args.returnsCents),
    voucherIssuedCents: r(args.voucherIssuedCents),
    voucherRedeemedCents: r(args.voucherRedeemedCents),
    voucherOpenCents: r(args.voucherOpenCents),
    // Vale resgatado NÃO é dinheiro: fora da gaveta esperada.
    cashExpectedCents:
      r(args.openingCents) +
      r(args.cashSalesCents) +
      r(args.suprimentosCents) -
      r(args.sangriasCents),
  };
}
