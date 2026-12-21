import { describe, it, expect } from "vitest";
import { computeFinanceChartData } from "@/components/FinanceChartsCore";
import { paymentMethodLabel } from "@/lib/orderLabels";

// Regressão 20/12/2026 (prints do Renner, Super Admin Visão Geral "Hoje"):
// card Vendas R$ 800,91 / 12 pedidos, mas Evolução PDV R$ 994,57,
// Ticket Médio R$ 55,25 e Formas somando R$ 994,57 — os gráficos somavam
// as 6 vendas canceladas (R$ 193,66) que o card excluía.
const at = "2026-12-20T15:00:00.000Z";
const order = (status: string, payment_method: string, total_price: number) => ({
  status,
  payment_method,
  total_price,
  order_source: "pdv",
  created_at: at,
});

const ordersDoPrint = [
  // 8 finalizadas em dinheiro = R$ 600,91
  ...Array.from({ length: 7 }, () => order("finalizado", "dinheiro", 75)),
  order("finalizado", "dinheiro", 75.91),
  // 4 finalizadas em vale-crédito = R$ 200,00
  ...Array.from({ length: 4 }, () => order("finalizado", "vale_credito", 50)),
  // 6 canceladas = R$ 193,66 (não faturam)
  ...Array.from({ length: 4 }, () => order("cancelado", "dinheiro", 46.79)),
  order("cancelado", "maquininha_credito", 3.25),
  order("cancelado", "maquininha_pix", 3.25),
];

describe("computeFinanceChartData — reconciliação com o card de vendas", () => {
  it("canceladas fora: total, PDV, ticket e formas batem com o card", () => {
    const data = computeFinanceChartData(ordersDoPrint);

    expect(data.billableCount).toBe(12);
    expect(data.totalRevenue).toBeCloseTo(800.91, 2);
    expect(data.totalPdv).toBeCloseTo(800.91, 2);
    expect(data.totalDelivery).toBe(0);
    // Ticket sobre as 12 faturáveis, não sobre as 18 linhas
    expect(data.ticketMedio).toBeCloseTo(800.91 / 12, 2);

    const daily = data.dailyData[0];
    expect(daily.pdv).toBeCloseTo(800.91, 2);
    expect(daily.orders_pdv).toBe(12);

    const byName = Object.fromEntries(data.paymentData.map((p) => [p.name, p.value]));
    expect(byName["Dinheiro"]).toBeCloseTo(600.91, 2);
    expect(byName["Vale-crédito"]).toBeCloseTo(200, 2);
    expect(byName["vale_credito"]).toBeUndefined();
    // Crédito/Pix do print eram só canceladas: fatia some
    expect(byName["Crédito (PDV)"]).toBeUndefined();
    expect(byName["PIX Maquininha"]).toBeUndefined();
    const paymentSum = data.paymentData.reduce((s, p) => s + p.value, 0);
    expect(paymentSum).toBeCloseTo(data.totalRevenue, 2);
  });

  it("aguardando_pagamento também não fatura; delivery faturável entra", () => {
    const data = computeFinanceChartData([
      order("aguardando_pagamento", "pix", 100),
      { ...order("entregue", "pix", 40), order_source: "delivery" },
      order("finalizado", "dinheiro", 60),
    ]);
    expect(data.billableCount).toBe(2);
    expect(data.totalDelivery).toBeCloseTo(40, 2);
    expect(data.totalPdv).toBeCloseTo(60, 2);
    expect(data.ticketMedio).toBeCloseTo(50, 2);
  });

  it("rótulo do vale nunca sai cru", () => {
    expect(paymentMethodLabel("vale_credito")).toBe("Vale-crédito");
  });
});
