// Regra ÚNICA de cálculo do pagamento do PDV (resíduos boutique
// final, item 1 — 20/12/2026). Sintoma: venda R$ 50 com vale de
// R$ 25 — o "Exato" preenchia R$ 50 (total cheio, ignorando o vale)
// e recebido R$ 25 era recusado, porque tela simples, dividido,
// checkout e servidor calculavam cada um do seu jeito.
//
// Toda a conta vive aqui, em CENTAVOS inteiros, e é consumida pela
// tela de pagamento (Exato/troco/falta), pela página (pode
// confirmar), pelo checkout (validação antes da RPC) e pelo plano
// do vale (voucher.ts). O servidor espelha a mesma regra na
// migration 20261220150000 (amount_due = total − vale aplicado,
// recalculado dos pagamentos, nunca confiando na UI):
//
//   total_cents          = subtotal_cents − discount_cents
//   voucher_applied      = min(saldo, total, pedido)   (nunca > total)
//   amount_due_cents     = total − voucher_applied     (falta pagar)
//   exact_cents          = amount_due_cents            (botão Exato)
//   missing_cents        = max(amount_due − recebido, 0)
//   change_cents         = max(recebido − amount_due, 0)
//   vale + dinheiro + Pix + cartão = total
//
// Sem React/Supabase — testável isolado.

export interface PdvPaymentCalcInput {
  /** Subtotal em centavos (antes do desconto). */
  subtotalCents?: number | null;
  /** Desconto em centavos. */
  discountCents?: number | null;
  /**
   * Total já fechado em centavos (subtotal − desconto). Quando
   * informado, vence subtotal/desconto — é o `finalTotal` que a
   * página e o checkout já têm em mãos.
   */
  totalCents?: number | null;
  /** Saldo do vale em centavos (null/ausente = sem vale). */
  voucherBalanceCents?: number | null;
  /**
   * Quanto do vale o operador pediu para usar (null = usar o
   * máximo possível). Sempre limitado a min(saldo, total): vale
   * maior que a venda usa só o total e o saldo restante fica.
   */
  voucherRequestedCents?: number | null;
  /**
   * Vale já aplicado em centavos, quando quem chama já resolveu o
   * plano (ex.: checkout recebe `voucher.amountCents`). Limitado
   * ao total; vence saldo/pedido.
   */
  voucherAppliedCents?: number | null;
  /** Valor entregue em dinheiro, em centavos (null = não informado). */
  cashReceivedCents?: number | null;
  /**
   * Soma das outras formas (dinheiro/Pix/cartão) em centavos, para
   * conferir o fechamento vale + outras = total (dividido).
   */
  otherPaymentsCents?: number | null;
}

export interface PdvPaymentCalc {
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  voucherAppliedCents: number;
  /** Saldo que sobra no vale depois desta venda. */
  voucherRemainingBalanceCents: number;
  /** Falta pagar em dinheiro/Pix/cartão depois do vale. */
  amountDueCents: number;
  /** Botão "Exato": sempre o que falta, nunca o total cheio. */
  exactCents: number;
  cashReceivedCents: number | null;
  /** Quanto ainda falta do recebido (0 quando fecha ou sobra). */
  missingCents: number;
  /** Troco a devolver (0 quando falta ou fecha exato). */
  changeCents: number;
  /** Recebido cobre o que falta (ou não há nada a pagar). */
  cashCoversDue: boolean;
  /** Vale sozinho fecha a venda. */
  voucherCoversTotal: boolean;
  /** vale + outras formas, quando otherPaymentsCents foi informado. */
  paymentsTotalCents: number | null;
  /** vale + outras = total (null quando não informado). */
  paymentsCloseTotal: boolean | null;
}

const cents = (n: number | null | undefined): number =>
  Math.max(0, Math.round(Number(n) || 0));

export function pdvPaymentCalc(input: PdvPaymentCalcInput): PdvPaymentCalc {
  const subtotalCents = cents(input.subtotalCents);
  const discountCents = Math.min(cents(input.discountCents), subtotalCents);
  const totalCents =
    input.totalCents != null
      ? cents(input.totalCents)
      : Math.max(0, subtotalCents - discountCents);

  const balanceCents = cents(input.voucherBalanceCents);
  const capCents = Math.min(balanceCents, totalCents);
  const voucherAppliedCents =
    input.voucherAppliedCents != null
      ? Math.min(cents(input.voucherAppliedCents), totalCents)
      : input.voucherRequestedCents != null
        ? Math.min(cents(input.voucherRequestedCents), capCents)
        : capCents;

  const amountDueCents = totalCents - voucherAppliedCents;
  const cashReceivedCents =
    input.cashReceivedCents == null ? null : cents(input.cashReceivedCents);
  const missingCents =
    cashReceivedCents == null
      ? amountDueCents
      : Math.max(0, amountDueCents - cashReceivedCents);
  const changeCents =
    cashReceivedCents == null
      ? 0
      : Math.max(0, cashReceivedCents - amountDueCents);

  const paymentsTotalCents =
    input.otherPaymentsCents == null
      ? null
      : voucherAppliedCents + cents(input.otherPaymentsCents);

  return {
    subtotalCents,
    discountCents,
    totalCents,
    voucherAppliedCents,
    voucherRemainingBalanceCents: Math.max(
      0,
      balanceCents - voucherAppliedCents,
    ),
    amountDueCents,
    exactCents: amountDueCents,
    cashReceivedCents,
    missingCents,
    changeCents,
    cashCoversDue: amountDueCents === 0 || missingCents === 0,
    voucherCoversTotal: totalCents > 0 && amountDueCents === 0 && voucherAppliedCents > 0,
    paymentsTotalCents,
    paymentsCloseTotal:
      paymentsTotalCents == null ? null : paymentsTotalCents === totalCents,
  };
}

/** Reais (float da UI) → centavos inteiros, sem tropeçar em float. */
export const pdvToCents = (reais: number | null | undefined): number =>
  Math.round((Number(reais) || 0) * 100);

/** Centavos → reais para exibição (formatBRL). */
export const pdvFromCents = (valueCents: number): number =>
  Math.round(Number(valueCents) || 0) / 100;
