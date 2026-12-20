import { describe, expect, it } from "vitest";
import {
  findForbiddenBoutiqueTerms,
  pdvSegmentLabels,
} from "../pdvSegmentLabels";

describe("pdvSegmentLabels — linguagem por segmento", () => {
  it("boutique: zero termos proibidos em todos os rótulos", () => {
    const labels = pdvSegmentLabels("boutique");
    const allText = Object.values(labels).flat().join(" ");
    expect(findForbiddenBoutiqueTerms(allText)).toEqual([]);
  });

  it("boutique usa linguagem de moda e só categoria de moda", () => {
    const labels = pdvSegmentLabels("boutique");
    expect(labels.storeNamePlaceholder).toContain("Boutique");
    expect(labels.productsLabel).toBe("Modelos");
    expect(labels.secondCopyLabel).toContain("etiqueta de troca");
    expect(labels.categoryValues).toEqual(["roupas"]);
    expect(labels.categoriesNote).toContain("guardados");
  });

  it("alimentação mantém a linguagem de comida", () => {
    for (const segment of ["lanches", "restaurante", "pizzaria", "pastelaria"] as const) {
      const labels = pdvSegmentLabels(segment);
      expect(labels.secondCopyLabel).toBe("Cozinha + cliente");
      expect(labels.categoryValues).toContain("lanches");
      expect(labels.categoryValues).toContain("roupas");
    }
  });

  it("varejo sem cozinha/delivery nos rótulos adaptados", () => {
    const labels = pdvSegmentLabels("varejo");
    expect(labels.secondCopyLabel).toBe("Loja + cliente");
    expect(findForbiddenBoutiqueTerms(labels.printHint)).toEqual([]);
    expect(findForbiddenBoutiqueTerms(labels.addressHint)).toEqual([]);
  });

  it("detector encontra termo proibido (guarda não é vazia)", () => {
    expect(findForbiddenBoutiqueTerms("Cozinha + cliente, combos")).toEqual(
      expect.arrayContaining(["cozinha", "combos"]),
    );
  });
});
