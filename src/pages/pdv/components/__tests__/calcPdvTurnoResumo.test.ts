import { describe, it, expect, vi } from "vitest";
import { calcPdvTurnoResumo } from "@/components/pdv/usePdvTurnoResumo";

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
