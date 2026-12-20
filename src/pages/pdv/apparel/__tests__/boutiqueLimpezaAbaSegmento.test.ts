/**
 * Testes-guarda da limpeza boutique 20/12/2026 — itens 6 e 7.
 * Item 6: aba "Todos" em Produtos simples contava modelos +
 * simples enquanto a lista mostra só simples guardados; SKU
 * mobile apertado/cortado em 320–430px.
 * Item 7: cartão de segmento só atualizava após reload/refetch,
 * porque a gravação otimista não alcançava a cache que o cartão
 * lê (["pdv-store-full", storeId]).
 * Núcleo (cálculo/estoque/vale) fora do escopo: nada aqui toca.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  countedProductsForList,
  GUARDED_ALL_LABEL,
  GUARDED_FILTER_ALL_LABEL,
} from "../boutiqueTabs";
import {
  applySegmentResultToStore,
  resolvePdvSegment,
  segmentStoreQueryKeys,
} from "../../state/pdvSegment";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(__dirname, rel), "utf-8");

describe("Item 6 — contagem da aba Todos = lista mostrada", () => {
  const products = [
    { id: "modelo-1" },
    { id: "modelo-2" },
    { id: "simples-1" },
  ];
  const withGrid = new Set(["modelo-1", "modelo-2"]);

  it("boutique conta só simples guardados, nunca modelos+simples", () => {
    expect(countedProductsForList(products, true, withGrid)).toEqual([
      { id: "simples-1" },
    ]);
  });

  it("fora da boutique conta todos, como sempre", () => {
    expect(countedProductsForList(products, false, withGrid)).toHaveLength(3);
    expect(countedProductsForList(products, false, null)).toHaveLength(3);
  });

  it("sem prova das variantes conta zero, nunca total misturado", () => {
    expect(countedProductsForList(products, true, null)).toEqual([]);
    expect(countedProductsForList(products, true, undefined)).toEqual([]);
  });

  it("rótulo diz o que conta (renomeado, não 'Todos' pelado)", () => {
    expect(GUARDED_ALL_LABEL).toBe("Todos os simples guardados");
    expect(GUARDED_FILTER_ALL_LABEL).toBe("Todos os simples");
  });

  it("fonte: contagens, navegação e toolbar usam o conjunto contado", () => {
    const menu = read("../../../admin/sections/MenuBuilderReorg.tsx");
    expect(menu).toContain("countedProductsForList");
    expect(menu).toContain("all: countedTotal");
    expect(menu).toContain("totalProducts={countedTotal}");
    expect(menu).toContain("allLabel={guardedBoutique ? GUARDED_ALL_LABEL : undefined}");
    expect(menu).toContain(
      "allLabel={guardedBoutique ? GUARDED_FILTER_ALL_LABEL : undefined}",
    );
    expect(menu).toContain("modelos com grade ficam em Modelos &amp; Grade");
    // Nenhuma contagem exibida volta a somar todos os produtos.
    expect(menu).not.toContain("all: totalProducts");
    expect(menu).not.toContain("totalProducts={totalProducts}");

    const nav = read("../../../../components/menu/SectionNav.tsx");
    expect(nav).toContain('allLabel = "Todos os produtos"');
    expect(nav).toContain("name: allLabel");
    const toolbar = read("../../../../components/menu/MenuToolbarReorg.tsx");
    expect(toolbar).toContain('item.id === "all" && allLabel ? allLabel : item.label');
  });
});

describe("Item 6 — SKU mobile sem truncar (320–430px)", () => {
  it("grade mobile: SKU em largura total, sem 2 colunas apertadas", () => {
    const form = read("../ApparelProductForm.tsx");
    expect(form).not.toContain("min-[360px]:grid-cols-2");
    expect(form).toContain('data-testid="sku-mobile"');
    expect(form).toContain("min-[431px]:hidden");
    // SKU visível no chip do modelo (não só no title/hover).
    expect(form).toContain("SKU {v.sku}");
    expect(form).toContain("[overflow-wrap:anywhere]");
    expect(form).toContain("max-w-full min-w-0");
  });

  it("carrinho/histórico/devolução: SKU quebra, nunca corta nem estoura", () => {
    const cart = read("../../components/PdvCartSection.tsx");
    expect(cart).toContain("SKU {item.metadata.apparel_sku}");
    expect(cart).toContain("[overflow-wrap:anywhere]");
    const historico = read("../../../../components/pdv/PdvHistorico.tsx");
    expect(historico).toContain("min-w-0 flex-wrap items-center gap-1 font-bold [overflow-wrap:anywhere]");
    const retorno = read("../ApparelReturnDialog.tsx");
    expect(retorno).toContain('className="min-w-0 [overflow-wrap:anywhere]"');
  });
});

describe("Item 7 — cartão de segmento atualiza na hora, sem reload", () => {
  it("caches gravadas incluem a chave que o cartão lê", () => {
    const keys = segmentStoreQueryKeys("loja-1");
    expect(keys).toContainEqual(["pdv-store-full", "loja-1"]);
    expect(keys).toContainEqual(["pdv-store"]);
    expect(keys).toContainEqual(["pdv-cardapio-store"]);
    expect(keys).toContainEqual(["my-store"]);
  });

  it("resultado da RPC aplicado na linha vira o segmento novo já", () => {
    const before = {
      id: "loja-1",
      store_type: "apparel",
      category: "roupas",
      categories: ["roupas"],
      settings: { pdv_segment: "boutique" },
    };
    const after = applySegmentResultToStore(before, "loja-1", {
      segment: "lanches",
      store_type: "snack_bar",
      category: "lanches",
      categories: ["lanches"],
    });
    expect(after).not.toBe(before);
    expect(resolvePdvSegment(after as any).segment).toBe("lanches");
    expect(after?.category).toBe("lanches");
    expect(after?.settings?.pdv_segment).toBe("lanches");
    // Ida e volta: boutique de novo também pinta na hora.
    const back = applySegmentResultToStore(after, "loja-1", {
      segment: "boutique",
      store_type: "apparel",
      category: "roupas",
      categories: ["roupas"],
    });
    expect(resolvePdvSegment(back as any).segment).toBe("boutique");
  });

  it("outra loja / cache vazia / sem resultado: nada é pintado", () => {
    const other = { id: "outra", store_type: "apparel", category: "roupas" };
    expect(
      applySegmentResultToStore(other, "loja-1", { segment: "lanches" }),
    ).toBe(other);
    expect(applySegmentResultToStore(null, "loja-1", { segment: "lanches" })).toBeNull();
    expect(applySegmentResultToStore(other, "outra", null)).toBe(other);
  });

  it("fonte: cartão grava em todas as caches e pinta estado local", () => {
    const card = read("../../components/PdvSegmentCard.tsx");
    expect(card).toContain("segmentStoreQueryKeys(storeId)");
    expect(card).toContain("applySegmentResultToStore(old, storeId, result)");
    expect(card).toContain("setAppliedStore(applied)");
    expect(card).toContain("const effectiveStore = appliedStore ?? store;");
    expect(card).toContain("resolvePdvSegment(effectiveStore).segment");
    expect(card).toContain("storeCategoryLabel(effectiveStore.category)");
    // A gravação antiga só em ["pdv-store"] morreu.
    expect(card).not.toContain('setQueriesData({ queryKey: ["pdv-store"] }');
    // Invalidações de confirmação continuam (refetch confirma, não pinta).
    expect(card).toContain('invalidateQueries({ queryKey: ["pdv-store-full", storeId] })');
    // Painel lê de pdv-store-full: é essa a chave que precisava gravar.
    const panel = read("../../components/PdvStoreSettingsPanel.tsx");
    expect(panel).toContain('queryKey: ["pdv-store-full", storeId]');
  });

  it("branco/laranja: nenhum âmbar/amarelo nos arquivos do patch", () => {
    for (const rel of [
      "../boutiqueTabs.ts",
      "../ApparelProductForm.tsx",
      "../../state/pdvSegment.ts",
      "../../components/PdvSegmentCard.tsx",
      "../../components/PdvCartSection.tsx",
      "../../../admin/sections/MenuBuilderReorg.tsx",
      "../../../../components/menu/SectionNav.tsx",
      "../../../../components/menu/MenuToolbarReorg.tsx",
    ]) {
      expect(read(rel)).not.toMatch(/amber|yellow-/i);
    }
  });
});
