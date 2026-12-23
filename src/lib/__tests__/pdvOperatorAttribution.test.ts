import { describe, expect, it } from "vitest";
import {
  allocateOperatorSale,
  allocateWaiterSale,
  tabSaleContextLabel,
} from "@/lib/pdvOperatorAttribution";

describe("atribuição da venda de mesa (item 2, 23/12/2026)", () => {
  it("operador é o caixa que fechou; garçons vão na visão própria", () => {
    const movement = {
      amount: 58.9,
      operator_id: "caixa1",
      created_by: "dono",
      orders: { metadata: {
        cashier_operator_id: "caixa1",
        cashier_operator_name: "Caixa Ana",
        waiter_breakdown: [
          { operator_id: "g1", operator_name: "Garçom 1", amount: 42.9 },
          { operator_id: "g2", operator_name: "Garçom 2", amount: 16 },
        ],
      } },
    };
    expect(allocateOperatorSale(movement)).toEqual([
      { key: "caixa1", operatorId: "caixa1", userId: null,
        name: "Caixa Ana", amount: 58.9 },
    ]);
    const waiters = allocateWaiterSale({
      total_price: 58.9, metadata: movement.orders.metadata });
    expect(waiters.map((x) => x.name)).toEqual(["Garçom 1", "Garçom 2"]);
    expect(waiters.reduce((a, x) => a + x.amount, 0)).toBeCloseTo(58.9, 2);
  });

  it("taxa de serviço acompanha a proporção de cada garçom", () => {
    const waiters = allocateWaiterSale({
      total_price: 64.79,
      metadata: { waiter_breakdown: [
        { operator_id: "g1", operator_name: "Garçom 1", amount: 42.9 },
        { operator_id: "g2", operator_name: "Garçom 2", amount: 16 },
      ] },
    });
    expect(waiters[0].amount).toBeCloseTo(47.19, 2);
    expect(waiters[1].amount).toBeCloseTo(17.6, 2);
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
  it("sem breakdown, comanda do garçom conta inteira pós-desconto", () => {
    // Reteste 23/12: garçom abriu, caixa lançou -> breakdown vazio
    // subcontava a comanda no relatório do garçom.
    const waiters = allocateWaiterSale({
      total_price: 19.92,
      subtotal: 24.9,
      metadata: {
        waiter_operator_id: "g1",
        waiter_operator_name: "Renner",
        cashier_operator_name: "Gerente Teste",
      },
    });
    expect(waiters).toEqual([
      { key: "g1", operatorId: "g1", userId: null, name: "Renner", amount: 19.92 },
    ]);
  });

  it("breakdown parcial não infla: item do caixa fica fora do garçom", () => {
    // Garçom lançou 24,90 de 30,90; desconto 20% -> total 24,72.
    // Parte do garçom = 24,72 * 24,90/30,90 = 19,92 (pós-desconto).
    const waiters = allocateWaiterSale({
      total_price: 24.72,
      subtotal: 30.9,
      metadata: { waiter_breakdown: [
        { operator_id: "g1", operator_name: "Renner", amount: 24.9 },
      ] },
    });
    expect(waiters[0].amount).toBeCloseTo(19.92, 2);
  });
});
