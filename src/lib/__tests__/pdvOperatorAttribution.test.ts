import { describe, expect, it } from "vitest";
import {
  allocateOperatorSale,
  tabSaleContextLabel,
} from "@/lib/pdvOperatorAttribution";

describe("atribuição da venda de mesa ao garçom (P0 22/12)", () => {
  it("rateia entre dois garçons da mesma comanda, sem Sem operador", () => {
    const shares = allocateOperatorSale({
      amount: 58.9,
      operator_id: "g1",
      created_by: "dono",
      orders: {
        metadata: {
          waiter_breakdown: [
            { operator_id: "g1", operator_name: "Garçom 1", amount: 42.9 },
            { operator_id: "g2", operator_name: "Garçom 2", amount: 16 },
          ],
        },
      },
    });
    expect(shares.map((s) => s.name)).toEqual(["Garçom 1", "Garçom 2"]);
    expect(shares[0].amount).toBeCloseTo(42.9, 2);
    expect(shares[1].amount).toBeCloseTo(16, 2);
    expect(shares.reduce((s, x) => s + x.amount, 0)).toBeCloseTo(58.9, 2);
  });

  it("taxa de serviço acompanha a proporção de cada garçom", () => {
    const shares = allocateOperatorSale({
      amount: 64.79, // 58,90 + 10% de taxa
      orders: {
        metadata: {
          waiter_breakdown: [
            { operator_id: "g1", operator_name: "Garçom 1", amount: 42.9 },
            { operator_id: "g2", operator_name: "Garçom 2", amount: 16 },
          ],
        },
      },
    });
    expect(shares[0].amount).toBeCloseTo(47.19, 2);
    expect(shares[1].amount).toBeCloseTo(17.6, 2);
  });

  it("sem breakdown, mantém operador do movimento (balcão)", () => {
    expect(
      allocateOperatorSale({ amount: 10, operator_id: "op1", orders: null }),
    ).toEqual([
      { key: "op1", operatorId: "op1", userId: null, name: null, amount: 10 },
    ]);
  });

  it("contexto do Histórico mostra mesa, cliente e garçom", () => {
    expect(
      tabSaleContextLabel({
        table_identifier: "Mesa 91 QA",
        pdv_tab_id: "tab1",
        metadata: {
          customer_name: "João",
          waiter_breakdown: [
            { operator_id: "g1", operator_name: "Garçom 1", amount: 42.9 },
          ],
        },
      }),
    ).toBe("Mesa 91 QA · cliente João · garçom Garçom 1");
    expect(
      tabSaleContextLabel({
        pdv_tab_id: "tab2",
        metadata: { tab_code: "469", customer_name: "Maria" },
      }),
    ).toBe("Comanda #469 · cliente Maria");
    expect(tabSaleContextLabel({ metadata: {} })).toBeNull();
  });
});
