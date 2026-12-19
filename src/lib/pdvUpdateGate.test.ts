import { describe, it, expect, afterEach } from "vitest";
import {
  setPdvSaleState,
  shouldHoldUpdateToast,
} from "@/lib/pdvUpdateGate";

// Regra do Renner (19/12/2026): toast de atualização aparece no PDV com
// caixa fechado ou carrinho vazio; só espera com venda em andamento.
describe("shouldHoldUpdateToast — PDV", () => {
  afterEach(() => setPdvSaleState(null));

  it("PDV com caixa fechado: mostra o toast", () => {
    expect(
      shouldHoldUpdateToast("/admin/pdv", { cashOpen: false, cartItemCount: 0 }),
    ).toBe(false);
    // Mesmo com itens esquecidos no carrinho, caixa fechado não é venda.
    expect(
      shouldHoldUpdateToast("/admin/pdv", { cashOpen: false, cartItemCount: 3 }),
    ).toBe(false);
  });

  it("PDV com caixa aberto e carrinho vazio: mostra o toast", () => {
    expect(
      shouldHoldUpdateToast("/admin/pdv", { cashOpen: true, cartItemCount: 0 }),
    ).toBe(false);
  });

  it("PDV com carrinho com item: guarda o toast (venda em andamento)", () => {
    expect(
      shouldHoldUpdateToast("/admin/pdv", { cashOpen: true, cartItemCount: 1 }),
    ).toBe(true);
    expect(
      shouldHoldUpdateToast("/admin-teste/pdv", {
        cashOpen: true,
        cartItemCount: 5,
      }),
    ).toBe(true);
  });

  it("PDV sem estado publicado: mostra (nenhuma venda montada)", () => {
    expect(shouldHoldUpdateToast("/admin/pdv", null)).toBe(false);
  });

  it("usa o estado publicado quando nenhum é passado", () => {
    setPdvSaleState({ cashOpen: true, cartItemCount: 2 });
    expect(shouldHoldUpdateToast("/admin/pdv")).toBe(true);
    setPdvSaleState({ cashOpen: true, cartItemCount: 0 });
    expect(shouldHoldUpdateToast("/admin/pdv")).toBe(false);
  });

  it("demais rotas críticas seguem guardadas; painel mostra", () => {
    const idle = { cashOpen: false, cartItemCount: 0 };
    expect(shouldHoldUpdateToast("/checkout", idle)).toBe(true);
    expect(shouldHoldUpdateToast("/cart", idle)).toBe(true);
    expect(shouldHoldUpdateToast("/pdv", idle)).toBe(true);
    expect(shouldHoldUpdateToast("/motoboy", idle)).toBe(true);
    expect(shouldHoldUpdateToast("/admin/cardapio", idle)).toBe(false);
    expect(shouldHoldUpdateToast("/", idle)).toBe(false);
  });
});
