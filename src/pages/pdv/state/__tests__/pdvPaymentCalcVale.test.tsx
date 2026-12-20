/**
 * Testes-guarda — resíduos boutique final, item 1 (20/12/2026):
 * pagamento SIMPLES com vale-crédito.
 *
 * Sintoma E2E: venda R$ 50, vale R$ 25 — "Exato" preenchia R$ 50
 * (total cheio) e recebido R$ 25 era recusado ("valor recebido
 * menor que o total"); só o dividido concluía. Causas: Exato lia
 * finalTotal na tela e o núcleo do servidor comparava o recebido
 * com o total cheio, ignorando a parcela do vale.
 *
 * Aceite coberto aqui (regra única em centavos, pdvPaymentCalc):
 * 50 − 25 vale − 25 dinheiro conclui com Exato 25 e troco 0;
 * recebido 24,99 bloqueia faltando 0,01; recebido 30 troco 5;
 * vale maior que o total usa só o total e mantém o saldo restante;
 * cancelar restaura saldo/estoque (trigger de estorno, guarda de
 * fonte); duplo clique/retry = uma venda (trava em voo no front +
 * idempotência no servidor, guarda de fonte).
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { fireEvent, render, screen } from "@testing-library/react";
import { pdvPaymentCalc } from "../pdvPaymentCalc";
import { voucherRedeemPlan, type VoucherInfo } from "../../apparel/voucher";
import { PdvPaymentScreenTeste } from "../../components/PdvPaymentScreenTeste";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(__dirname, rel), "utf-8");
const screenSource = read("../../components/PdvPaymentScreenTeste.tsx");
const checkoutSource = read("../usePdvCheckout.ts");
const pageSource = read("../../../PdvPageTeste.tsx");
const migrationVale = read(
  "../../../../../supabase/migrations/20261220140000_boutique_final_vale.sql",
);
const migrationSimples = read(
  "../../../../../supabase/migrations/20261220150000_pdv_vale_pagamento_simples.sql",
);

describe("Item 1 — regra única de pagamento com vale (centavos)", () => {
  it("aceite: 50 − 25 vale − 25 dinheiro simples, Exato 25, troco 0", () => {
    const calc = pdvPaymentCalc({
      subtotalCents: 5000,
      discountCents: 0,
      voucherBalanceCents: 2500,
      cashReceivedCents: 2500,
    });
    expect(calc.totalCents).toBe(5000);
    expect(calc.voucherAppliedCents).toBe(2500);
    expect(calc.amountDueCents).toBe(2500);
    expect(calc.exactCents).toBe(2500);
    expect(calc.missingCents).toBe(0);
    expect(calc.changeCents).toBe(0);
    expect(calc.cashCoversDue).toBe(true);
  });

  it("aceite: recebido 24,99 bloqueia — faltam 0,01", () => {
    const calc = pdvPaymentCalc({
      totalCents: 5000,
      voucherBalanceCents: 2500,
      cashReceivedCents: 2499,
    });
    expect(calc.missingCents).toBe(1);
    expect(calc.changeCents).toBe(0);
    expect(calc.cashCoversDue).toBe(false);
  });

  it("aceite: recebido 30 numa falta de 25 — troco 5", () => {
    const calc = pdvPaymentCalc({
      totalCents: 5000,
      voucherBalanceCents: 2500,
      cashReceivedCents: 3000,
    });
    expect(calc.missingCents).toBe(0);
    expect(calc.changeCents).toBe(500);
  });

  it("aceite: vale maior que o total usa só o total, saldo restante fica", () => {
    const calc = pdvPaymentCalc({
      totalCents: 3000,
      voucherBalanceCents: 4500,
      cashReceivedCents: null,
    });
    expect(calc.voucherAppliedCents).toBe(3000);
    expect(calc.amountDueCents).toBe(0);
    expect(calc.exactCents).toBe(0);
    expect(calc.voucherRemainingBalanceCents).toBe(1500);
    expect(calc.voucherCoversTotal).toBe(true);
    // O plano do vale é a MESMA conta (delegação, sem divergência).
    const plan = voucherRedeemPlan({ totalCents: 3000, balanceCents: 4500 });
    expect(plan.amountCents).toBe(calc.voucherAppliedCents);
    expect(plan.remainderCents).toBe(calc.amountDueCents);
    expect(plan.remainingBalanceCents).toBe(1500);
  });

  it("desconto entra antes do vale: 60 − 10 desconto − 25 vale = falta 25", () => {
    const calc = pdvPaymentCalc({
      subtotalCents: 6000,
      discountCents: 1000,
      voucherBalanceCents: 2500,
      cashReceivedCents: 2500,
    });
    expect(calc.totalCents).toBe(5000);
    expect(calc.amountDueCents).toBe(2500);
    expect(calc.changeCents).toBe(0);
  });

  it("pagamentos somam o total: vale + dinheiro/Pix/cartão = total", () => {
    const fechado = pdvPaymentCalc({
      totalCents: 5000,
      voucherAppliedCents: 2500,
      otherPaymentsCents: 2500,
    });
    expect(fechado.paymentsTotalCents).toBe(5000);
    expect(fechado.paymentsCloseTotal).toBe(true);
    const aberto = pdvPaymentCalc({
      totalCents: 5000,
      voucherAppliedCents: 2500,
      otherPaymentsCents: 2499,
    });
    expect(aberto.paymentsCloseTotal).toBe(false);
  });

  it("sem vale, a conta é a de sempre (PDV comum não regride)", () => {
    const calc = pdvPaymentCalc({
      totalCents: 4750,
      cashReceivedCents: 5000,
    });
    expect(calc.voucherAppliedCents).toBe(0);
    expect(calc.amountDueCents).toBe(4750);
    expect(calc.exactCents).toBe(4750);
    expect(calc.changeCents).toBe(250);
  });
});

const vale25: VoucherInfo = {
  code: "VALE-ABCD1234",
  initialAmountCents: 2500,
  balanceCents: 2500,
  status: "active",
  expiresAt: null,
  storeName: "Loja teste",
};

const baseProps = {
  finalTotal: 50,
  paymentMethod: "dinheiro",
  setPaymentMethod: vi.fn(),
  splitMode: false,
  setSplitMode: vi.fn(),
  splitPayments: [],
  setSplitPayments: vi.fn(),
  onBack: vi.fn(),
  onConfirm: vi.fn(),
  loading: false,
  canConfirm: true,
  voucherInfo: vale25,
  voucherAmountInput: "25,00",
  setVoucherAmountInput: vi.fn(),
  voucherAmountCents: 2500,
  voucherCode: "VALE-ABCD1234",
  setVoucherCode: vi.fn(),
};

describe("Item 1 — tela de pagamento simples com vale", () => {
  it("Exato preenche a falta (25), não o total cheio (50)", () => {
    const setCashReceived = vi.fn();
    render(
      <PdvPaymentScreenTeste
        {...baseProps}
        cashReceived=""
        setCashReceived={setCashReceived}
        troco={0}
        trocoNegativo={false}
        valorFaltante={25}
      />,
    );
    fireEvent.click(screen.getByText("Exato"));
    expect(setCashReceived).toHaveBeenCalledWith("25");
  });

  it("mostra Total, Vale aplicado, Falta pagar, Recebido e Troco", () => {
    render(
      <PdvPaymentScreenTeste
        {...baseProps}
        cashReceived="30"
        setCashReceived={vi.fn()}
        troco={5}
        trocoNegativo={false}
        valorFaltante={0}
      />,
    );
    expect(screen.getByLabelText("Resumo do pagamento com vale")).toBeInTheDocument();
    expect(screen.getByText("Vale aplicado")).toBeInTheDocument();
    expect(screen.getByText("Falta pagar")).toBeInTheDocument();
    expect(screen.getByText("Recebido")).toBeInTheDocument();
    expect(screen.getAllByText("Troco").length).toBeGreaterThan(0);
    expect(screen.getByText(/− R\$\s*25,00/)).toBeInTheDocument();
  });

  it("recebido 24,99 mostra faltam R$ 0,01", () => {
    render(
      <PdvPaymentScreenTeste
        {...baseProps}
        cashReceived="24,99"
        setCashReceived={vi.fn()}
        troco={0}
        trocoNegativo
        valorFaltante={0.01}
      />,
    );
    expect(screen.getByText(/faltam R\$\s*0,01/)).toBeInTheDocument();
  });
});

describe("Item 1 — guardas de fonte (a divergência não volta)", () => {
  it("Exato nunca lê o total cheio; tela/página/checkout usam a regra única", () => {
    expect(screenSource).not.toContain("setCashReceived(String(finalTotal))");
    expect(screenSource).toContain("paymentCalc.exactCents");
    expect(pageSource).toContain("pdvPaymentCalc");
    expect(checkoutSource).toContain("pdvPaymentCalc");
    // Faixa do recebido no checkout sobre a falta, não o total.
    expect(checkoutSource).toContain("total: remainderTotal");
    expect(checkoutSource).not.toContain("Valor recebido menor que o total.");
    expect(checkoutSource).toContain("para fechar o pagamento");
  });

  it("duplo clique: trava em voo no checkout + idempotência no servidor", () => {
    expect(checkoutSource).toContain("inFlightRef");
    expect(checkoutSource).toContain("if (inFlightRef.current) return;");
    // Servidor: replay pela chave do vale devolve a venda criada,
    // sem resgatar de novo; ledger tem chave única.
    expect(migrationVale).toContain("voucher_movements_idempotency_uniq");
    expect(migrationVale).toContain("idempotent");
    expect(migrationVale).toContain("FOR UPDATE");
  });

  it("cancelar restaura saldo do vale (estorno na mesma transação)", () => {
    expect(migrationVale).toContain("pdv_voucher_refund_sale");
    expect(migrationVale).toContain("trg_voucher_refund_on_order_cancel");
  });

  it("servidor recalcula amount_due dos pagamentos (migration nova)", () => {
    expect(migrationSimples).toContain("pdv_voucher_amount_in_payments");
    expect(migrationSimples).toContain(
      "v_total - public.pdv_voucher_amount_in_payments(v_payments)",
    );
    expect(migrationSimples).toContain(
      "_total - public.pdv_voucher_amount_in_payments(_payments)",
    );
    // Erro específico com a falta exata.
    expect(migrationSimples).toContain("faltam R$ %s para fechar o pagamento");
    // Guarda: padrão ausente no corpo vivo aborta sem aplicar.
    expect(migrationSimples).toContain("nada aplicado");
  });
});
