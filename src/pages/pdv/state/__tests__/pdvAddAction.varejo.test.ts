import { describe, it, expect } from "vitest";
import { resolvePdvAddAction, type PdvAddProductLike } from "../pdvAddAction";

// QA 30/12: no varejo, produto com adicionais/tamanhos/pastel legados
// (grupo de outro segmento, guardado no cadastro) entra direto, sem
// modal e sem fetch. Boutique ("roupas") e lanches intactos.
const comAdicional: PdvAddProductLike = { id: "prod-addon", metadata: {} };
const conhecidos = new Set(["prod-addon"]);
const comTamanhos: PdvAddProductLike = {
  id: "prod-tamanhos",
  metadata: { sizes: ["P", "M", "G"] },
};
const pastel: PdvAddProductLike = {
  id: "prod-pastel",
  metadata: { pastel_builder: true },
};

describe("resolvePdvAddAction — varejo entra direto", () => {
  it("varejo: adicionais conhecidos não abrem modal", () => {
    expect(
      resolvePdvAddAction({
        product: comAdicional,
        addonProductIds: conhecidos,
        segment: "varejo",
      }),
    ).toBe("add");
  });

  it("varejo: conjunto de adicionais desconhecido não dispara fetch", () => {
    expect(
      resolvePdvAddAction({
        product: comAdicional,
        addonProductIds: null,
        segment: "varejo",
      }),
    ).toBe("add");
  });

  it("varejo: tamanhos e pastel legados entram direto", () => {
    expect(
      resolvePdvAddAction({
        product: comTamanhos,
        addonProductIds: conhecidos,
        segment: "varejo",
      }),
    ).toBe("add");
    expect(
      resolvePdvAddAction({
        product: pastel,
        addonProductIds: null,
        segment: "varejo",
      }),
    ).toBe("add");
  });

  it("varejo: peso continua abrindo o diálogo de peso", () => {
    expect(
      resolvePdvAddAction({
        product: { id: "prod-peso", sold_by_weight: true, metadata: {} },
        addonProductIds: null,
        segment: "varejo",
      }),
    ).toBe("weight");
  });

  it("boutique (roupas) e lanches intactos: modal como antes", () => {
    for (const segment of ["roupas", "lanches"]) {
      expect(
        resolvePdvAddAction({
          product: comAdicional,
          addonProductIds: conhecidos,
          segment,
        }),
      ).toBe("modal");
      expect(
        resolvePdvAddAction({
          product: comTamanhos,
          addonProductIds: conhecidos,
          segment,
        }),
      ).toBe("modal");
      expect(
        resolvePdvAddAction({ product: pastel, addonProductIds: null, segment }),
      ).toBe("modal");
    }
  });

  it("sem segmento, comportamento antigo preservado", () => {
    expect(
      resolvePdvAddAction({ product: comAdicional, addonProductIds: conhecidos }),
    ).toBe("modal");
    expect(
      resolvePdvAddAction({ product: comAdicional, addonProductIds: null }),
    ).toBe("fetch-addons");
  });
});
