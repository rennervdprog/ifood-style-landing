import { describe, it, expect, vi } from "vitest";
import {
  calcPdvTurnoResumo,
  calcPdvTurnoFaturamento,
} from "@/components/pdv/usePdvTurnoResumo";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// D1 (Fase 2, 2026-12-05): o fechamento somava vendas canceladas e contava
// MOVIMENTOS em vez de pedidos — venda dividida (1 pedido, 2 movimentos)
// contava como 2 vendas, e o Relatório Z herdava o número errado.
// Este teste reproduz o exemplo da auditoria (§5.2 D1) na fonte única do
// front (calcPdvTurnoResumo — alimenta o card de conferência, o drill-down
// do relatório e o PDF do turno via pdvReportPdf.ts) e fixa a regra:
// excluir cancelados e contar PEDIDOS distintos.

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

const SESSION = {
  id: "session-d1",
  status: "closed",
  opened_at: "2026-12-01T10:00:00.000Z",
  closed_at: "2026-12-01T18:00:00.000Z",
  opening_amount: 100,
  closing_amount: 140,
};

describe("D1 — calcPdvTurnoResumo exclui cancelados e conta pedidos", () => {
  it("turno R$ 100 dividida + cancelada R$ 50 + sangria R$ 20 → R$ 100, 1 venda, esperado R$ 140", () => {
    const movements = [
      { id: "m1", type: "sale", amount: 60, payment_method: "dinheiro", order_id: "order-a" },
      { id: "m2", type: "sale", amount: 40, payment_method: "maquininha_pix", order_id: "order-a" },
      { id: "m3", type: "sale", amount: 50, payment_method: "dinheiro", order_id: "order-b" },
      { id: "m4", type: "sangria", amount: 20, order_id: null },
    ];
    const resumo = calcPdvTurnoResumo(SESSION, movements, new Set(["order-b"]));

    // Antes da correção: totalVendido 150, salesCount 3, dinheiro 110.
    expect(resumo.totalVendido).toBe(100);
    expect(resumo.salesCount).toBe(1);
    expect(resumo.byPayment).toEqual({ dinheiro: 60, maquininha_pix: 40 });
    expect(resumo.dinheiro).toBe(60);
    expect(resumo.totalSangrias).toBe(20);
    expect(resumo.saldoEsperado).toBe(140);
    expect(resumo.diff).toBe(0);
    expect(resumo.isOk).toBe(true);
  });

  it("venda dividida sem cancelamento conta 1 venda; movimento sem pedido conta 1", () => {
    const movements = [
      { id: "m1", type: "sale", amount: 30, payment_method: "dinheiro", order_id: "order-a" },
      { id: "m2", type: "sale", amount: 20, payment_method: "maquininha_pix", order_id: "order-a" },
      { id: "m3", type: "sale", amount: 10, payment_method: "dinheiro", order_id: null },
    ];
    const resumo = calcPdvTurnoResumo(
      { ...SESSION, opening_amount: 0, closing_amount: 0 },
      movements,
      new Set(),
    );

    expect(resumo.totalVendido).toBe(60);
    expect(resumo.salesCount).toBe(2);
  });

  it("todas as vendas canceladas → zero vendido, zero vendas, esperado = abertura", () => {
    const movements = [
      { id: "m1", type: "sale", amount: 50, payment_method: "dinheiro", order_id: "order-a" },
    ];
    const resumo = calcPdvTurnoResumo(SESSION, movements, new Set(["order-a"]));

    expect(resumo.totalVendido).toBe(0);
    expect(resumo.salesCount).toBe(0);
    expect(resumo.byPayment).toEqual({});
    expect(resumo.saldoEsperado).toBe(100);
  });
});


describe("limpeza boutique item 5 — faturamento do turno deduz devoluções", () => {
  it("bruto R$ 185, devolução R$ 50 → líquido R$ 135, separados", () => {
    expect(calcPdvTurnoFaturamento(185, 5000)).toEqual({
      bruto: 185,
      devolucoes: 50,
      liquido: 135,
    });
  });

  it("sem devolução o líquido é o bruto; devolução maior que a venda fica negativa, sem clamp", () => {
    expect(calcPdvTurnoFaturamento(100, 0).liquido).toBe(100);
    expect(calcPdvTurnoFaturamento(30, 5000)).toEqual({
      bruto: 30,
      devolucoes: 50,
      liquido: -20,
    });
  });

  it("centavo exato: bruto R$ 85,01 − devolução de 1 centavo = R$ 85,00", () => {
    expect(calcPdvTurnoFaturamento(85.01, 1).liquido).toBe(85);
  });

  it("fechamento não muda: vale/devolução fora do saldo esperado e da diferença", () => {
    // Venda R$ 100 em dinheiro + R$ 50 em vale; gaveta conta R$ 100.
    const movements = [
      { id: "m1", type: "sale", amount: 100, payment_method: "dinheiro", order_id: "order-a" },
      { id: "m2", type: "sale", amount: 50, payment_method: "vale_credito", order_id: "order-b" },
    ];
    const resumo = calcPdvTurnoResumo(
      { ...SESSION, opening_amount: 0, closing_amount: 100 },
      movements,
      new Set(),
    );
    expect(resumo.totalVendido).toBe(150);
    expect(resumo.saldoEsperado).toBe(100);
    expect(resumo.diff).toBe(0);
    expect(resumo.isOk).toBe(true);
    // O líquido do relatório deduz a devolução sem tocar a conferência.
    expect(calcPdvTurnoFaturamento(resumo.totalVendido, 5000).liquido).toBe(100);
  });

  it("relatório do turno mostra bruto/devolução/líquido e Vale-crédito, sem slug cru", () => {
    const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");
    const relatorios = read("src/components/pdv/PdvRelatorios.tsx");
    expect(relatorios).toContain("Faturamento líquido");
    expect(relatorios).toContain("Faturamento bruto");
    expect(relatorios).toContain("Devoluções/trocas");
    expect(relatorios).toContain("usePdvTurnoDevolucoes");
    expect(relatorios).toContain('vale_credito:       { label: "Vale-crédito"');
    const card = read("src/components/pdv/PdvTurnoConferenciaCard.tsx");
    expect(card).toContain("Faturamento líquido");
    expect(card).toContain('vale_credito: "Vale-crédito"');
    // Fórmula do fechamento: reembolso em dinheiro sai da gaveta
    // (20/12); vale/Pix/cartão seguem fora do esperado.
    const resumo = read("src/components/pdv/usePdvTurnoResumo.ts");
    expect(resumo).toContain(
      "opening + dinheiro + totalSuprimentos - totalSangrias - totalReembolsosDinheiro;",
    );
    expect(resumo).toContain("pdv_closing_voucher_summary");
    expect(resumo).toContain("returns_cents");
  });
});
