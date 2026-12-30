import { describe, it, expect } from "vitest";
import { incCartItemAt, decCartItemAt } from "../usePdvCart";
import type { CartItem } from "../../types";

// Item 4 (QA 30/12): +/- por LINHA (índice) do carrinho.
// Regras puras exercitadas de verdade; a ligação do gate do gerente
// no "−" é guarda de fonte em PdvCartSectionTeste.qa4-5-7.test.ts.
const line = (over: Partial<CartItem>): CartItem =>
  ({
    id: "prod-1",
    name: "Produto",
    basePrice: 10,
    price: 10,
    quantity: 1,
    ...over,
  }) as CartItem;

describe("incCartItemAt / decCartItemAt", () => {
  it("+ soma só na linha do índice, sem misturar linhas do mesmo produto", () => {
    const cart = [
      line({ quantity: 1, observations: "sem cebola" }),
      line({ quantity: 2, observations: "com cebola" }),
    ];
    const next = incCartItemAt(cart, 1);
    expect(next.map((i) => i.quantity)).toEqual([1, 3]);
    expect(cart.map((i) => i.quantity)).toEqual([1, 2]);
  });

  it("− tira uma unidade só da linha do índice", () => {
    const cart = [line({ quantity: 1 }), line({ quantity: 3 })];
    expect(decCartItemAt(cart, 1).map((i) => i.quantity)).toEqual([1, 2]);
  });

  it("− na última unidade remove a linha (mesma semântica do decItem)", () => {
    const cart = [line({ quantity: 1 }), line({ id: "prod-2", quantity: 1 })];
    const next = decCartItemAt(cart, 0);
    expect(next).toHaveLength(1);
    expect(next[0].id).toBe("prod-2");
  });

  it("linha por peso nunca muda no +/− (cada pesagem é uma linha)", () => {
    const cart = [
      line({
        quantity: 1,
        metadata: { weight_grams: 350, price_per_kg: 40 } as any,
      }),
    ];
    expect(incCartItemAt(cart, 0)).toBe(cart);
    expect(decCartItemAt(cart, 0)).toBe(cart);
  });

  it("índice fora do carrinho é no-op", () => {
    const cart = [line({ quantity: 1 })];
    expect(incCartItemAt(cart, 5)).toBe(cart);
    expect(decCartItemAt(cart, -1)).toBe(cart);
    expect(incCartItemAt([], 0)).toEqual([]);
  });
});
