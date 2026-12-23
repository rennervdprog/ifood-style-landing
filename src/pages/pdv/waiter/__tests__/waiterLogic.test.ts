import { describe, expect, it } from "vitest";
import {
  waiterDraftUnitPrice,
  waiterGroupsForProduct,
  waiterMatchesSearch,
  waiterMissingRequiredGroup,
  waiterSameNameTabs,
  waiterTabTitle,
  waiterServiceFee,
  waiterTabTotal,
  splitPeopleAmounts,
  remainingPeopleQuotas,
  tabServiceFeeConfig,
  pdvTabTotals,
  tabItemShares,
  type WaiterAddonGroup,
} from "@/pages/pdv/waiter/waiterLogic";

const groups: WaiterAddonGroup[] = [
  {
    id: "g1",
    product_id: "p1",
    name: "Ponto",
    min_select: 1,
    max_select: 1,
    sort_order: 1,
    items: [
      { id: "a1", group_id: "g1", name: "Ao ponto", price: 0, sort_order: 1 },
    ],
  },
  {
    id: "g2",
    product_id: "p1",
    name: "Extras",
    min_select: 0,
    max_select: 3,
    sort_order: 2,
    items: [
      { id: "a2", group_id: "g2", name: "Queijo extra", price: 6, sort_order: 1 },
    ],
  },
  {
    id: "g3",
    product_id: "p2",
    name: "Outro produto",
    min_select: 0,
    max_select: 1,
    sort_order: 1,
    items: [],
  },
];

describe("modo garçom", () => {
  it("só oferece grupos do produto, sem duplicar", () => {
    expect(waiterGroupsForProduct([...groups, groups[0]], "p1").map((g) => g.id))
      .toEqual(["g1", "g2"]);
  });

  it("exige grupo obrigatório e soma adicional", () => {
    const productGroups = waiterGroupsForProduct(groups, "p1");
    expect(waiterMissingRequiredGroup(productGroups, [])?.name).toBe("Ponto");
    expect(waiterMissingRequiredGroup(productGroups, [groups[0].items[0]])).toBeNull();
    expect(
      waiterDraftUnitPrice(
        { id: "p1", name: "Filé", price: 49.9 },
        productGroups,
        [groups[0].items[0], groups[1].items[0]],
      ),
    ).toBe(55.9);
  });

  it("taxa de serviço nasce desligada e só entra quando ligada", () => {
    expect(waiterServiceFee(100, null)).toBe(0);
    expect(waiterServiceFee(100, { enabled: false, percent: 10 })).toBe(0);
    expect(waiterServiceFee(55.9, { enabled: true, percent: 10 })).toBe(5.59);
    expect(waiterTabTotal(
      [{ quantity: 1, unit_price: 55.9 }],
      { enabled: true, percent: 10 },
    )).toEqual({ subtotal: 55.9, serviceFee: 5.59, total: 61.49 });
  });

  it("conta única: 12,00 + taxa 10% = 13,20 em card, detalhe e fechamento", () => {
    expect(pdvTabTotals(12, { enabled: true, percent: 10 })).toEqual({
      subtotal: 12, discount: 0, serviceFeeEnabled: true,
      serviceFeePercent: 10, serviceFee: 1.2, total: 13.2,
    });
    // Desconto sai antes da taxa, igual ao servidor.
    expect(pdvTabTotals(100, { enabled: true, percent: 10 }, 10)).toEqual({
      subtotal: 100, discount: 10, serviceFeeEnabled: true,
      serviceFeePercent: 10, serviceFee: 9, total: 99,
    });
    // Desligada: próxima comanda fecha sem taxa.
    expect(pdvTabTotals(12, { enabled: false, percent: 10 }).total).toBe(12);
    expect(pdvTabTotals(12, null).serviceFee).toBe(0);
  });

  it("comanda no nome: busca sem acento, nome repetido avisa e título desempata", () => {
    const tabs = [
      { id: "t1", table_id: null, code: "042", customer_name: "João" },
      { id: "t2", table_id: null, code: "043", customer_name: "Maria" },
      { id: "t3", table_id: "mesa5", code: null, customer_name: "João" },
    ];
    expect(waiterMatchesSearch("joao", tabs[0].customer_name, tabs[0].code)).toBe(true);
    expect(waiterMatchesSearch("042", tabs[0].customer_name, tabs[0].code)).toBe(true);
    expect(waiterMatchesSearch("maria", tabs[0].customer_name)).toBe(false);
    expect(waiterSameNameTabs(tabs, "joão").map((t) => t.id)).toEqual(["t1", "t3"]);
    expect(waiterSameNameTabs(tabs, "Ana")).toEqual([]);
    expect(waiterTabTitle(tabs[0], null)).toBe("João · #042");
    expect(waiterTabTitle(tabs[2], "Mesa 5")).toBe("Mesa 5");
  });

  it("divisão por pessoas: centavos explícitos e soma fecha o saldo", () => {
    // Teste B do prompt: 64,79 em 2 = 32,40 + 32,39.
    expect(splitPeopleAmounts(64.79, 2)).toEqual([32.4, 32.39]);
    expect(splitPeopleAmounts(100, 3)).toEqual([33.34, 33.33, 33.33]);
    expect(splitPeopleAmounts(64.79, 2).reduce((a, b) => a + b, 0)).toBeCloseTo(64.79, 2);
  });

  it("divisão por itens: share proporcional, pago não cobra duas vezes", () => {
    const items = [
      { id: "i1", quantity: 1, unit_price: 37.9 },
      { id: "i2", quantity: 1, unit_price: 21 },
    ];
    const totals = pdvTabTotals(58.9, { enabled: true, percent: 10 });
    expect(totals.total).toBe(64.79);
    const shares = tabItemShares(items, totals, []);
    expect(shares.reduce((s, x) => s + x.share, 0)).toBeCloseTo(64.79, 2);
    const after = tabItemShares(items, totals, [
      { allocations: [{ tab_item_id: "i1", amount: shares[0].share }] },
    ]);
    expect(after[0].remaining).toBe(0);
    expect(after[1].remaining).toBeCloseTo(shares[1].share, 2);
    // Estornado não conta como pago.
    const voided = tabItemShares(items, totals, [
      { allocations: [{ tab_item_id: "i1", amount: shares[0].share }], voided_at: "2026-12-22T00:00:00Z" },
    ]);
    expect(voided[0].remaining).toBeCloseTo(shares[0].share, 2);
  });

  it("parcial por pessoas sem alocação limita o selecionado ao saldo", () => {
    const items = [
      { id: "i1", quantity: 1, unit_price: 60 },
      { id: "i2", quantity: 1, unit_price: 40 },
    ];
    // Total 100, parcial misto de 30 sem alocações, saldo 70:
    // selecionar tudo nunca exibe/aplica mais que o saldo.
    const shares = tabItemShares(items, { subtotal: 100, total: 100, balance: 70 }, [
      { allocations: [] },
    ]);
    expect(shares.reduce((s, x) => s + x.remaining, 0)).toBeCloseTo(70, 2);
    expect(shares[0].remaining).toBeCloseTo(42, 2);
    expect(shares[0].paid).toBeCloseTo(18, 2);
  });
  it("cotas por pessoas congeladas: pagar uma não recalcula saldo/4", () => {
    // Aceite 23/12: 40,59 em 4 = 10,15/10,15/10,15/10,14.
    expect(remainingPeopleQuotas(40.59, 0, 4)).toEqual([10.15, 10.15, 10.15, 10.14]);
    expect(remainingPeopleQuotas(40.59, 10.15, 4)).toEqual([10.15, 10.15, 10.14]);
    expect(remainingPeopleQuotas(40.59, 20.3, 4)).toEqual([10.15, 10.14]);
    expect(remainingPeopleQuotas(40.59, 40.59, 4)).toEqual([]);
  });

  it("taxa vale a da abertura: snapshot vence a config atual da loja", () => {
    // Comanda aberta sem taxa (58,90) não vira 64,79 ao ligar 10%.
    const tab = { service_fee_enabled: false, service_fee_percent: 0 };
    const cfg = tabServiceFeeConfig(tab, { enabled: true, percent: 10 });
    expect(pdvTabTotals(58.9, cfg).total).toBe(58.9);
    // Comanda aberta com 10% mantém 10% mesmo se a loja desligar.
    const tab2 = { service_fee_enabled: true, service_fee_percent: 10 };
    const cfg2 = tabServiceFeeConfig(tab2, { enabled: false, percent: 11 });
    expect(pdvTabTotals(58.9, cfg2).total).toBe(64.79);
    // Sem snapshot (legado), vale a config da loja.
    expect(tabServiceFeeConfig(null, { enabled: true, percent: 11 }))
      .toEqual({ enabled: true, percent: 11 });
  });
});
