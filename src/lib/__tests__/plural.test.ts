import { describe, it, expect } from "vitest";
import { plural, pluralWord } from "@/lib/plural";

describe("plural (contagens pt-BR)", () => {
  it("1 pedido no singular; 0 e 2+ no plural", () => {
    expect(plural(1, "pedido")).toBe("1 pedido");
    expect(plural(0, "pedido")).toBe("0 pedidos");
    expect(plural(2, "pedido")).toBe("2 pedidos");
  });

  it("venda/dia seguem a mesma regra", () => {
    expect(plural(1, "venda")).toBe("1 venda");
    expect(plural(3, "venda")).toBe("3 vendas");
    expect(plural(1, "dia")).toBe("1 dia");
    expect(plural(7, "dia")).toBe("7 dias");
  });

  it("frase com adjetivo usa as duas formas inteiras", () => {
    expect(plural(1, "pedido válido", "pedidos válidos")).toBe("1 pedido válido");
    expect(plural(2, "pedido válido", "pedidos válidos")).toBe("2 pedidos válidos");
    expect(plural(1, "pedido ativo", "pedidos ativos")).toBe("1 pedido ativo");
  });

  it("pluralWord devolve só a palavra", () => {
    expect(pluralWord(1, "dia")).toBe("dia");
    expect(pluralWord(2, "dia")).toBe("dias");
  });
});
