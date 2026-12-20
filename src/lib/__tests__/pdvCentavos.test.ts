/**
 * Item 5 (teste do operador 19/12/2026) — centavos de custo/lucro e
 * estoque: lucro/custo diferia R$ 0,01 por arredondamento de custo por
 * venda de peso; valor em estoque diferia R$ 0,01 por arredondamento
 * por produto.
 *
 * Regra única (documentada em pdvReconciliacao): valor derivado com
 * fração de centavo acumula bruto e arredonda uma vez no total
 * exibido; linha de detalhe fecha com o total por maior resto.
 */
import { describe, it, expect } from "vitest";
import {
  allocateCents,
  calcPdvLucro,
  calcStockValues,
  roundCents,
} from "@/lib/pdvReconciliacao";

const saleByWeight = (id: string, productId: string, name: string) => ({
  id,
  pdv_discount: 0,
  order_items: [
    {
      product_id: productId,
      quantity: 1,
      // 100 g a R$ 20,00/kg = R$ 2,00 na pesagem.
      unit_price: 2,
      metadata: { weight_grams: 100 },
      products: { name },
    },
  ],
});

describe("calcPdvLucro — custo de peso não arredonda por venda", () => {
  it("3 pesagens de 100 g: custo agregado, sem o R$ 0,01 por venda", () => {
    // Custo R$ 10,05/kg × 0,100 kg = R$ 1,005 por venda.
    // Arredondando por venda: 3 × R$ 1,01 = R$ 3,03 (errado).
    // Agregado: R$ 3,015 → R$ 3,02 no total exibido.
    const orders = [
      saleByWeight("o1", "tomate", "Tomate"),
      saleByWeight("o2", "tomate", "Tomate"),
      saleByWeight("o3", "tomate", "Tomate"),
    ];
    const lucro = calcPdvLucro(orders, new Map([["tomate", 10.05]]));
    expect(lucro.totalCost).toBe(3.02);
    expect(lucro.revenueWithCost).toBe(6);
    expect(lucro.grossProfit).toBe(2.98);
    // Detalhe do produto bate com o total, centavo a centavo.
    expect(lucro.products).toHaveLength(1);
    expect(lucro.products[0].cost).toBe(3.02);
    expect(lucro.products[0].profit).toBe(2.98);
    expect(lucro.products[0].revenue).toBe(6);
  });

  it("soma do custo/lucro dos produtos é o total exibido (maior resto)", () => {
    const orders = [
      saleByWeight("o1", "a", "Produto A"),
      saleByWeight("o2", "b", "Produto B"),
    ];
    const lucro = calcPdvLucro(
      orders,
      new Map([
        ["a", 10.05],
        ["b", 10.05],
      ]),
    );
    // Bruto: custo 2 × 1,005 = 2,01; lucro 4,00 − 2,01 = 1,99.
    expect(lucro.totalCost).toBe(2.01);
    expect(lucro.grossProfit).toBe(1.99);
    const sum = (pick: (p: (typeof lucro.products)[number]) => number) =>
      roundCents(lucro.products.reduce((s, p) => s + pick(p), 0));
    expect(sum((p) => p.cost)).toBe(lucro.totalCost);
    expect(sum((p) => p.profit)).toBe(lucro.grossProfit);
    expect(sum((p) => p.revenue)).toBe(4);
  });

  it("rateio de desconto com fração de centavo fecha no total", () => {
    const orders = [
      {
        id: "o1",
        pdv_discount: 0.01,
        order_items: [
          {
            product_id: "a",
            quantity: 1,
            unit_price: 10,
            metadata: {},
            products: { name: "Produto A" },
          },
          {
            product_id: "b",
            quantity: 1,
            unit_price: 10,
            metadata: {},
            products: { name: "Produto B" },
          },
        ],
      },
    ];
    const lucro = calcPdvLucro(
      orders,
      new Map([
        ["a", 0],
        ["b", 0],
      ]),
    );
    // Líquido bruto por item: 9,995 + 9,995 = 19,99 (subtotal − desconto).
    expect(lucro.revenueWithCost).toBe(19.99);
    expect(lucro.grossProfit).toBe(19.99);
    expect(
      roundCents(lucro.products.reduce((s, p) => s + p.revenue, 0)),
    ).toBe(19.99);
    expect(
      roundCents(lucro.products.reduce((s, p) => s + p.profit, 0)),
    ).toBe(19.99);
  });

  it("item sem custo continua fora do lucro, com aviso", () => {
    const lucro = calcPdvLucro(
      [saleByWeight("o1", "sem-custo", "Sem custo")],
      new Map(),
    );
    expect(lucro.totalCost).toBe(0);
    expect(lucro.grossProfit).toBe(0);
    expect(lucro.qtyWithoutCost).toBe(1);
    expect(lucro.products[0].hasCost).toBe(false);
    expect(lucro.products[0].revenue).toBe(2);
  });
});

describe("calcStockValues — valor em estoque a venda e a custo", () => {
  it("agrega bruto e arredonda só no total (sem R$ 0,01 por produto)", () => {
    // 3 produtos × 0,100 kg: a venda 10,05/kg → 1,005 por produto
    // (por produto daria 3 × 1,01 = 3,03; agregado é 3,02).
    // A custo 5,05/kg → 0,505 por produto (3 × 0,51 = 1,53; agregado 1,52).
    const values = calcStockValues([
      { quantity: 0.1, salePrice: 10.05, costPrice: 5.05 },
      { quantity: 0.1, salePrice: 10.05, costPrice: 5.05 },
      { quantity: 0.1, salePrice: 10.05, costPrice: 5.05 },
    ]);
    expect(values.saleValue).toBe(3.02);
    expect(values.costValue).toBe(1.52);
    expect(values.itemsWithCost).toBe(3);
    expect(values.itemsWithoutCost).toBe(0);
  });

  it("sem custo cadastrado, valor a custo é null (nunca estimado)", () => {
    const values = calcStockValues([
      { quantity: 2, salePrice: 10, costPrice: null },
      { quantity: 1, salePrice: 5 },
    ]);
    expect(values.saleValue).toBe(25);
    expect(values.costValue).toBeNull();
    expect(values.itemsWithoutCost).toBe(2);
  });

  it("custo parcial conta só quem tem custo e avisa quantos faltam", () => {
    const values = calcStockValues([
      { quantity: 2, salePrice: 10, costPrice: 6 },
      { quantity: 1, salePrice: 5, costPrice: null },
    ]);
    expect(values.saleValue).toBe(25);
    expect(values.costValue).toBe(12);
    expect(values.itemsWithCost).toBe(1);
    expect(values.itemsWithoutCost).toBe(1);
  });
});

describe("allocateCents / roundCents — base da regra", () => {
  it("meio centavo arredonda para cima, igual em toda tela", () => {
    expect(roundCents(1.005)).toBe(1.01);
    expect(roundCents(2.675)).toBe(2.68);
    expect(roundCents(-1.005)).toBe(-1.01);
  });

  it("linhas somam exatamente o total, inclusive com lucro negativo", () => {
    expect(allocateCents([1.005, 1.005], 2.01)).toEqual([1.01, 1]);
    const negative = allocateCents([-0.995, -0.995], -1.99);
    expect(roundCents(negative.reduce((s, v) => s + v, 0))).toBe(-1.99);
    expect(allocateCents([], 0)).toEqual([]);
  });
});
