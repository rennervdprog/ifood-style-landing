import { describe, it, expect } from "vitest";
import { parseProductCsv } from "@/lib/productCsv";

describe("parseProductCsv (P1)", () => {
  it("CSV novo com código, custo e estoque", () => {
    const rows = parseProductCsv(
      "nome;preco;custo;codigo_barras;codigo_interno;estoque;estoque_minimo;unidade;categoria;descricao;somente_pdv\n" +
      "Arroz 5kg;24.90;18.00;7894900011517;ARROZ5;20;5;un;Mercearia;Pacote;sim",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].valid).toBe(true);
    expect(rows[0].barcode).toBe("7894900011517");
    expect(rows[0].cost).toBe(18);
    expect(rows[0].stock).toBe(20);
    expect(rows[0].pdvOnly).toBe(true);
  });

  it("CSV antigo de 5 colunas continua funcionando", () => {
    const rows = parseProductCsv("Seção;Nome;Descrição;Preço;Disponível\nLanches;X-Burguer;Pão e queijo;18.90;sim");
    expect(rows[0].valid).toBe(true);
    expect(rows[0].name).toBe("X-Burguer");
    expect(rows[0].price).toBe(18.9);
    expect(rows[0].section).toBe("Lanches");
  });

  it("duplicado e dígito errado viram erro da linha, sem derrubar as outras", () => {
    const rows = parseProductCsv(
      "nome;preco;codigo_barras\nA;10;7894900011517\nB;10;7894900011517\nC;10;7894900011518\nD;10;",
    );
    expect(rows.map((r) => r.valid)).toEqual([true, false, false, true]);
    expect(rows[1].error).toMatch(/repetido/);
    expect(rows[2].error).toMatch(/Dígito verificador/);
  });
});
