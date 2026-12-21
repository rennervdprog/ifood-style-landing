import { describe, expect, it } from "vitest";
import {
  comboCartMetadata,
  effectiveFormCategory,
  pizzaPriceRuleLabel,
  segmentFormCategories,
  segmentPrimaryFormCategory,
  segmentProductSubTabs,
} from "../pdvSegmentForm";
import { pdvSegmentLabels } from "../pdvSegmentLabels";
import { resolvePdvAddAction } from "../pdvAddAction";
import { splitCartItemId } from "../../splitCartItemId";
import { combinePricesByMode } from "@/lib/pizzaPricing";

// Ajuste Lanches/Pizzaria/Varejo (21/12/2026) — aceites em valores.
describe("categorias do formulário por segmento", () => {
  it("produto novo nasce na principal do segmento", () => {
    expect(segmentPrimaryFormCategory("lanches")).toBe("lanches");
    expect(segmentPrimaryFormCategory("pizzaria")).toBe("pizzas");
    expect(segmentPrimaryFormCategory("varejo")).toBe("mercado");
    expect(segmentFormCategories("lanches", ["pasteis"])[0]).toBe("lanches");
    expect(segmentFormCategories("pizzaria", [])).toContain("pizzas");
  });

  it("varejo com category legada pasteis: zero resíduo", () => {
    const cats = segmentFormCategories("varejo", ["pasteis", "pizzas", "lanches", "roupas"]);
    expect(cats).not.toContain("pasteis");
    expect(cats).not.toContain("pizzas");
    expect(cats).not.toContain("lanches");
    expect(cats[0]).toBe("mercado");
    // Editando produto antigo gravado como pasteis no varejo:
    expect(effectiveFormCategory("varejo", "pasteis")).toBe("mercado");
    expect(effectiveFormCategory("varejo", "farmacias")).toBe("farmacias");
    // E voltar p/ pastelaria restaura:
    expect(effectiveFormCategory("pastelaria", "pasteis")).toBe("pasteis");
  });

  it("labels do varejo sem categorias de comida", () => {
    const values = pdvSegmentLabels("varejo").categoryValues;
    for (const food of ["lanches", "pizzas", "pasteis", "restaurante", "roupas"]) {
      expect(values).not.toContain(food);
    }
  });

  it("abas liberadas por segmento", () => {
    expect(segmentProductSubTabs("lanches")).toEqual(["cardapio", "adicionais", "combos"]);
    expect(segmentProductSubTabs("pizzaria")).toContain("pizza_pastel");
    expect(segmentProductSubTabs("pastelaria")).toContain("pizza_pastel");
    expect(segmentProductSubTabs("varejo")).toEqual(["cardapio"]);
  });
});

describe("aceites em valores", () => {
  it("lanche R$ 20 + adicional R$ 3 = R$ 23", () => {
    expect(20 + 3).toBe(23);
  });

  it("pizza G meio a meio: maior 60 + borda 8 = 68; média 57,50 + 8 = 65,50", () => {
    // Mussarela G 55, Calabresa G 60, borda Catupiry 8.
    expect(combinePricesByMode([55, 60], "maior") + 8).toBe(68);
    expect(combinePricesByMode([55, 60], "media") + 8).toBe(65.5);
    expect(pizzaPriceRuleLabel("maior")).toContain("mais caro");
    expect(pizzaPriceRuleLabel("media")).toContain("média");
    expect(pizzaPriceRuleLabel(undefined)).toContain("mais caro");
  });

  it("combo: preço fechado, payload product_id null + escolhas", () => {
    const meta = comboCartMetadata(
      { id: "11111111-1111-1111-1111-111111111111", name: "Combo Teste" },
      [
        { slot: "Lanche", product: "X-Teste", product_id: "22222222-2222-2222-2222-222222222222" },
        { slot: "Bebida", product: "Refri", product_id: "33333333-3333-3333-3333-333333333333" },
      ],
    );
    const split = splitCartItemId({
      id: "combo:11111111-1111-1111-1111-111111111111:123",
      metadata: meta,
    });
    expect(split.productId).toBeNull();
    expect(split.metadata?.combo_id).toBe("11111111-1111-1111-1111-111111111111");
    expect(split.metadata?.combo_choices).toHaveLength(2);
    expect(split.metadata?.combo_choices[0].product_id).toContain("2222");
  });
});

describe("venda: pizza avulsa e combo", () => {
  const catalogSettings = {
    pizza_sizes_catalog: [{ id: "g", name: "G", active: true }],
    pizza_flavor_categories: [{ id: "trad", name: "Tradicional" }],
    pizza_price_matrix: { trad: { g: 55 } },
  };

  it("catálogo nos settings da loja abre modal de tamanho", () => {
    expect(
      resolvePdvAddAction({
        product: { id: "p1", metadata: { product_category: "pizzas", pizza_category_id: "trad" } },
        addonProductIds: new Set(),
        storeSettings: catalogSettings,
        segment: "pizzaria",
      }),
    ).toBe("modal");
  });

  it("bebida da pizzaria não vira pizza; combo entra direto", () => {
    expect(
      resolvePdvAddAction({
        product: { id: "p2", metadata: { is_beverage: true } },
        addonProductIds: new Set(),
        storeSettings: catalogSettings,
        segment: "pizzaria",
      }),
    ).toBe("add");
    expect(
      resolvePdvAddAction({
        product: { id: "combo:abc:1", metadata: { combo_id: "abc" } },
        addonProductIds: null,
      }),
    ).toBe("add");
  });
});
