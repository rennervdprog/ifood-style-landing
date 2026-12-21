/**
 * Reembolso boutique por forma (20/12/2026, itens 1-6).
 * Dinheiro sai da gaveta; Pix/cartão manuais não mexem; vale é
 * passivo. Pernas em centavos somando o valor PAGO.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  drawerAfterRefundCents,
  normalizeRefundMethod,
  refundCashCents,
  refundMatchesOriginal,
  suggestRefundLegs,
  validateRefundLegs,
} from "../refund";
import { calcPdvTurnoResumo } from "@/components/pdv/usePdvTurnoResumo";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(__dirname, rel), "utf-8");
const dialog = read("../ApparelReturnDialog.tsx");
const migration = read(
  "../../../../../supabase/migrations/20261220190000_boutique_reembolso_formas.sql",
);
const fechamento = read("../../components/PdvFechamentoScreen.tsx");

describe("item 1 — formas e sugestão pela forma original", () => {
  it("venda dinheiro sugere dinheiro; Pix sugere Pix manual; cartão sugere cartão", () => {
    expect(suggestRefundLegs({ returnTotalCents: 5000, primaryMethod: "dinheiro" }))
      .toEqual([{ method: "dinheiro", amount_cents: 5000 }]);
    expect(suggestRefundLegs({ returnTotalCents: 5000, primaryMethod: "pix_manual" }))
      .toEqual([{ method: "pix_manual", amount_cents: 5000 }]);
    expect(suggestRefundLegs({ returnTotalCents: 5000, primaryMethod: "maquininha_credito" }))
      .toEqual([{ method: "maquininha_credito", amount_cents: 5000 }]);
    expect(normalizeRefundMethod("fiado")).toBe("vale_credito");
  });

  it("dividida proporcional no centavo: 30+20 devolvendo 25 -> 15+10", () => {
    const legs = suggestRefundLegs({
      returnTotalCents: 2500,
      originalLegs: [
        { method: "dinheiro", amount: 30 },
        { method: "pix_manual", amount: 20 },
      ],
    });
    expect(legs).toEqual([
      { method: "dinheiro", amount_cents: 1500 },
      { method: "pix_manual", amount_cents: 1000 },
    ]);
  });

  it("vale + dinheiro combinados somam exato; falta 1 centavo bloqueia", () => {
    const legs = [
      { method: "vale_credito" as const, amount_cents: 2500 },
      { method: "dinheiro" as const, amount_cents: 2500 },
    ];
    expect(validateRefundLegs(legs, 5000)).toBeNull();
    expect(validateRefundLegs(legs, 5001)).toContain("Faltam R$ 0,01");
    expect(validateRefundLegs([], 5000)).toContain("Escolha como");
    expect(refundCashCents(legs)).toBe(2500);
    expect(refundMatchesOriginal(legs, legs)).toBe(true);
    expect(
      refundMatchesOriginal(legs, [{ method: "dinheiro", amount_cents: 5000 }]),
    ).toBe(false);
  });
});

describe("item 2 — caixa/financeiro", () => {
  it("venda 50 dinheiro + reembolso 50 dinheiro: esperado volta à abertura", () => {
    expect(
      drawerAfterRefundCents({
        openingCents: 10000,
        cashSalesCents: 5000,
        suprimentosCents: 0,
        sangriasCents: 0,
        cashRefundsCents: 5000,
      }),
    ).toBe(10000);
    const resumo = calcPdvTurnoResumo(
      { status: "closed", opening_amount: 100, closing_amount: 100 },
      [
        { type: "sale", amount: 50, payment_method: "dinheiro", order_id: "o1" },
        { type: "refund", amount: 50, payment_method: "dinheiro", order_id: "o1" },
      ],
      new Set(),
    );
    expect(resumo.saldoEsperado).toBe(100);
    expect(resumo.diff).toBe(0);
    expect(resumo.totalReembolsosDinheiro).toBe(50);
  });

  it("reembolso Pix não gera movimento de gaveta: esperado inalterado", () => {
    const resumo = calcPdvTurnoResumo(
      { status: "closed", opening_amount: 100, closing_amount: 100 },
      [{ type: "sale", amount: 50, payment_method: "pix_manual", order_id: "o1" }],
      new Set(),
    );
    expect(resumo.saldoEsperado).toBe(100);
    expect(resumo.totalReembolsosDinheiro).toBe(0);
  });

  it("cancelamento do reembolso devolve o dinheiro ao esperado", () => {
    const resumo = calcPdvTurnoResumo(
      { status: "open", opening_amount: 100, closing_amount: 0 },
      [
        { type: "sale", amount: 50, payment_method: "dinheiro", order_id: "o1" },
        { type: "refund", amount: 50, payment_method: "dinheiro", order_id: "o1" },
        { type: "refund_cancel", amount: 50, payment_method: "dinheiro", order_id: "o1" },
      ],
      new Set(),
    );
    expect(resumo.saldoEsperado).toBe(150);
    expect(resumo.totalReembolsosDinheiro).toBe(0);
  });
});

describe("itens 3-5 — servidor, auditoria e modal", () => {
  it("migration exige pernas/motivo, trava gaveta e grava movimento", () => {
    expect(migration).toContain("refund_legs_required");
    expect(migration).toContain("refund_reason_required");
    expect(migration).toContain("refund_exceeds_drawer");
    expect(migration).toContain("refund_legs_mismatch");
    expect(migration).toContain("'refund',\n        v_cash_cents::numeric / 100, 'dinheiro'");
    expect(migration).toContain("apparel_cancel_refund");
    expect(migration).toContain("reembolso_boutique");
    expect(migration).toContain("refund_by_method");
    expect(migration).toContain("FOR UPDATE");
    // Ensaio 20/12: CHECK vivo de pdv_movements.type recusava
    // o movimento refund; a migration expande o CHECK.
    expect(migration).toContain("pdv_movements_type_check");
    expect(migration).toContain("'refund', 'refund_cancel'");
    // Sem PIN em detalhe/metadata da auditoria do reembolso.
    const audit = migration.slice(migration.indexOf("reembolso_boutique'"));
    expect(audit.slice(0, 2500)).not.toContain("manager_pin");
  });

  it("modal: subopções, destino honesto, motivo e resumo da gaveta", () => {
    expect(dialog).toContain("Como o cliente recebe? (obrigatório)");
    expect(dialog).toContain("Pix e cartão são manuais, sem estorno automático");
    expect(dialog).toContain("Motivo do reembolso");
    expect(dialog).toContain("Confira antes de confirmar");
    expect(dialog).toContain("Não mexe na gaveta");
    expect(dialog).toContain("refund_legs: mode === \"refund\" ? refundLegs : null");
    expect(dialog).toContain("Cancelar reembolso (PIN do gerente)");
    // Pré-migration bloqueia em vez de cair no genérico.
    expect(dialog).toContain("ainda aguarda a atualização do");
  });

  it("fechamento separa reembolso por forma e líquido", () => {
    expect(fechamento).toContain("Reembolsos no turno");
    expect(fechamento).toContain("refund_by_method");
    expect(fechamento).toContain("− reembolsos em dinheiro");
  });
});
