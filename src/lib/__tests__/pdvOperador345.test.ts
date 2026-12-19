import { describe, expect, it } from "vitest";
import { findProductByScan, matchesProductSearch } from "@/lib/barcode";
import {
  formatKg,
  formatStockLabel,
  stockAvailableKg,
  stockQtyNeeded,
} from "@/lib/pdvPesoEstoque";
import {
  byPaymentFromMovements,
  byPaymentFromOrders,
  calcPdvLucro,
  countSales,
  countSalesByHour,
  mergeSaleMovements,
  roundCents,
} from "@/lib/pdvReconciliacao";

// Itens 3, 4 e 5 do teste do operador comum (19/12/2026), com as
// contas de exemplo do aceite provadas em teste.

describe("item 3 — produto por peso com estoque", () => {
  it("750 g de 12,5 kg baixa 0,75 kg e sobra 11,75 kg (unit 'un', 'kg' ou ausente)", () => {
    for (const unit of ["un", "kg", null, undefined]) {
      const needed = stockQtyNeeded({ quantity: 1, weightGrams: 750, stockUnit: unit });
      expect(needed).toBe(0.75);
      expect(12.5 - needed).toBe(11.75);
    }
  });

  it("estoque explicitamente em gramas baixa em gramas", () => {
    expect(stockQtyNeeded({ quantity: 1, weightGrams: 750, stockUnit: "g" })).toBe(750);
    expect(stockAvailableKg({ quantity: 12500, unit: "g", track_stock: true })).toBe(12.5);
  });

  it("acima do estoque continua maior que o saldo (bloqueio claro no checkout)", () => {
    const needed = stockQtyNeeded({ quantity: 1, weightGrams: 13000, stockUnit: "un" });
    expect(needed).toBe(13);
    expect(needed).toBeGreaterThan(12.5);
  });

  it("duas pesagens de 750 g baixam 1,5 kg; sem peso, quantidade manda", () => {
    expect(stockQtyNeeded({ quantity: 2, weightGrams: 750, stockUnit: "un" })).toBe(1.5);
    expect(stockQtyNeeded({ quantity: 3, weightGrams: 0, stockUnit: "un" })).toBe(3);
  });

  it("estoque de produto por peso aparece em kg, nunca '12.5 un'", () => {
    const banana = { sold_by_weight: true };
    expect(formatStockLabel(banana, { quantity: 12.5, unit: "un", track_stock: true })).toBe("12,5 kg");
    expect(formatStockLabel(banana, { quantity: 11.75, unit: "kg", track_stock: true })).toBe("11,75 kg");
    expect(formatStockLabel({ sold_by_weight: false }, { quantity: 12, unit: "un", track_stock: true })).toBe("12 un");
    expect(formatKg(0.75)).toBe("0,75 kg");
  });
});

describe("item 4 — código interno na busca do PDV", () => {
  const products = [
    { id: "p1", name: "Banana prata", barcode: null, internal_code: "BAN-001", pdv_short_code: "07" },
    { id: "p2", name: "Tomate", barcode: "7894900011517", internal_code: null, metadata: { internal_code: "TOM-02" } },
  ];

  it("exato com e sem hífen encontra (scan e busca)", () => {
    for (const q of ["BAN-001", "ban001", "ban 001", "Ban-001"]) {
      expect(findProductByScan(products as any, q)?.id).toBe("p1");
      expect(matchesProductSearch(products[0] as any, q)).toBe(true);
    }
    // Código interno vindo do metadata também.
    expect(findProductByScan(products as any, "tom02")?.id).toBe("p2");
  });

  it("parcial com e sem hífen encontra na busca", () => {
    for (const q of ["BAN", "ban-00", "ban00", "001"]) {
      expect(matchesProductSearch(products[0] as any, q)).toBe(true);
    }
    expect(matchesProductSearch(products[0] as any, "XYZ")).toBe(false);
  });

  it("EAN e nome continuam encontrando", () => {
    expect(findProductByScan(products as any, "7894900011517")?.id).toBe("p2");
    expect(matchesProductSearch(products[0] as any, "banana")).toBe(true);
    expect(matchesProductSearch(products[1] as any, "7894900")).toBe(true);
  });
});

describe("item 5 — reconciliação centavo a centavo", () => {
  // Turno de exemplo: venda com desconto, venda dividida e Pix.
  const orders = [
    {
      id: "o1", subtotal: 100, pdv_discount: 15, total_price: 85,
      payment_method: "dinheiro", payments: [{ method: "dinheiro", amount: 85 }],
      order_items: [
        { product_id: "a", quantity: 2, unit_price: 30, products: { name: "A" } },
        { product_id: "b", quantity: 1, unit_price: 40, products: { name: "B" } },
      ],
    },
    {
      id: "o2", subtotal: 50, pdv_discount: 0, total_price: 50,
      payment_method: "dinheiro",
      payments: [
        { method: "dinheiro", amount: 30 },
        { method: "maquininha_debito", amount: 10 },
        { method: "maquininha_pix", amount: 10 },
      ],
      order_items: [{ product_id: "a", quantity: 1, unit_price: 50, products: { name: "A" } }],
    },
    {
      id: "o3", subtotal: 20, pdv_discount: 0, total_price: 20,
      payment_method: "maquininha_credito", payments: null,
      order_items: [{ product_id: "sem-custo", quantity: 1, unit_price: 20, products: { name: "C" } }],
    },
  ];
  const movements = [
    { id: "m1", type: "sale", order_id: "o1", amount: 85, payment_method: "dinheiro", created_at: "2026-12-19T10:05:00" },
    { id: "m2", type: "sale", order_id: "o2", amount: 30, payment_method: "dinheiro", created_at: "2026-12-19T10:20:00" },
    { id: "m3", type: "sale", order_id: "o2", amount: 10, payment_method: "maquininha_debito", created_at: "2026-12-19T10:20:00" },
    { id: "m4", type: "sale", order_id: "o2", amount: 10, payment_method: "maquininha_pix", created_at: "2026-12-19T10:20:00" },
    { id: "m5", type: "sale", order_id: "o3", amount: 20, payment_method: "maquininha_credito", created_at: "2026-12-19T11:00:00" },
  ];

  it("detalhamento por pagamento soma o total exato, sem omitir débito", () => {
    const byPayment = byPaymentFromOrders(orders);
    expect(byPayment).toEqual({
      dinheiro: 115,
      maquininha_debito: 10,
      maquininha_pix: 10,
      maquininha_credito: 20,
    });
    const sum = roundCents(Object.values(byPayment).reduce((s, v) => s + v, 0));
    expect(sum).toBe(155); // = 85 + 50 + 20
    expect(byPaymentFromMovements(movements)).toEqual(byPayment);
  });

  it("venda dividida conta 1 no cabeçalho, na lista e na hora/pico", () => {
    expect(countSales(movements)).toBe(3);
    expect(countSalesByHour(movements)).toEqual({ 10: 2, 11: 1 });
    const merged = mergeSaleMovements(movements);
    expect(merged).toHaveLength(3);
    expect(merged[1].amount).toBe(50);
    expect(merged[1].legs).toHaveLength(3);
  });

  it("lucro abate o desconto rateado e avisa item sem custo", () => {
    const costMap = new Map([["a", 10], ["b", 25]]);
    const lucro = calcPdvLucro(orders, costMap);
    // Receita bruta com custo: 60+40+50 = 150; desconto de 15 todo em
    // itens com custo -> receita líquida 135. Custo: 2*10+25+10 = 55.
    expect(lucro.revenueWithCost).toBe(135);
    expect(lucro.totalCost).toBe(55);
    expect(lucro.grossProfit).toBe(80);
    expect(lucro.qtyWithoutCost).toBe(1);
    // Sem abater o desconto o lucro seria 95 — o bug era esse.
    expect(lucro.grossProfit).not.toBe(95);
    const prodA = lucro.products.find((p) => p.name === "A")!;
    // A: bruto 110, rateio do desconto 15*60/100=9 -> líquido 101; custo 30.
    expect(prodA.revenue).toBe(101);
    expect(prodA.profit).toBe(71);
  });

  it("lucro de produto por peso usa custo por kg e quantidade em kg", () => {
    const lucro = calcPdvLucro(
      [{
        id: "ow", subtotal: 7.5, pdv_discount: 0, total_price: 7.5,
        payment_method: "dinheiro", payments: [{ method: "dinheiro", amount: 7.5 }],
        order_items: [{
          product_id: "banana", quantity: 1, unit_price: 7.5,
          metadata: { weight_grams: 750 }, products: { name: "Banana prata" },
        }],
      }],
      new Map([["banana", 4]]), // R$ 4/kg
    );
    expect(lucro.totalCost).toBe(3); // 0,75 kg x R$ 4
    expect(lucro.grossProfit).toBe(4.5);
    expect(lucro.products[0].qty).toBe(0.75);
    expect(lucro.products[0].soldByWeight).toBe(true);
  });

  it("rateio fecha centavo a centavo com desconto ímpar", () => {
    const lucro = calcPdvLucro(
      [{
        id: "ox", subtotal: 30, pdv_discount: 10, total_price: 20,
        payment_method: "dinheiro", payments: [{ method: "dinheiro", amount: 20 }],
        order_items: [1, 2, 3].map((i) => ({
          product_id: `p${i}`, quantity: 1, unit_price: 10, products: { name: `P${i}` },
        })),
      }],
      new Map([["p1", 1], ["p2", 1], ["p3", 1]]),
    );
    expect(lucro.revenueWithCost).toBe(20);
    expect(lucro.grossProfit).toBe(17);
  });
});
