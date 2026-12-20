import { describe, it, expect, vi } from "vitest";
import {
  addonLookupProductId,
  createAddonFetchQueue,
  resolvePdvAddAction,
  type PdvAddProductLike,
} from "../pdvAddAction";

// Item 3 (resíduos 19/12/2026 23h): cada clique esperava 2 queries
// de adicionais. Com o conjunto da loja conhecido, o clique é
// síncrono; sem ele, dedupe em voo + fila de contagem.
const simples: PdvAddProductLike = { id: "prod-simples", metadata: {} };
const comAdicional: PdvAddProductLike = { id: "prod-addon", metadata: {} };
const conhecidos = new Set(["prod-addon"]);

describe("resolvePdvAddAction", () => {
  it("produto simples conhecido adiciona na hora (sem rede)", () => {
    expect(
      resolvePdvAddAction({ product: simples, addonProductIds: conhecidos }),
    ).toBe("add");
  });

  it("produto com adicionais conhecido abre o modal na hora", () => {
    expect(
      resolvePdvAddAction({ product: comAdicional, addonProductIds: conhecidos }),
    ).toBe("modal");
  });

  it("conjunto vazio conhecido: tudo simples adiciona direto", () => {
    expect(
      resolvePdvAddAction({ product: comAdicional, addonProductIds: new Set() }),
    ).toBe("add");
  });

  it("conjunto desconhecido (null) cai no fallback por produto", () => {
    expect(
      resolvePdvAddAction({ product: simples, addonProductIds: null }),
    ).toBe("fetch-addons");
  });

  it("peso, tamanhos, pizza e pastel não dependem do conjunto", () => {
    expect(
      resolvePdvAddAction({
        product: { id: "p1", sold_by_weight: true, metadata: {} },
        addonProductIds: null,
      }),
    ).toBe("weight");
    expect(
      resolvePdvAddAction({
        product: { id: "p2", metadata: { sizes: ["P", "M"] } },
        addonProductIds: conhecidos,
      }),
    ).toBe("modal");
    expect(
      resolvePdvAddAction({
        product: {
          id: "p3",
          metadata: { sizes: ["M"], categories: ["tradicional"] },
        },
        addonProductIds: conhecidos,
      }),
    ).toBe("modal");
    expect(
      resolvePdvAddAction({
        product: { id: "p4", metadata: { pastel_builder: true } },
        addonProductIds: null,
      }),
    ).toBe("modal");
  });

  it("vestuário consulta o produto pai, nunca o id composto", () => {
    const variante: PdvAddProductLike = {
      id: "pai-uuid::variante-uuid",
      metadata: { apparel_parent_product_id: "pai-uuid" },
    };
    expect(addonLookupProductId(variante)).toBe("pai-uuid");
    expect(
      resolvePdvAddAction({
        product: variante,
        addonProductIds: new Set(["pai-uuid"]),
      }),
    ).toBe("modal");
    expect(
      resolvePdvAddAction({ product: variante, addonProductIds: conhecidos }),
    ).toBe("add");
    // Sem metadata, o pai sai do split do id composto.
    expect(addonLookupProductId({ id: "pai-uuid::variante-uuid" })).toBe(
      "pai-uuid",
    );
  });
});

describe("createAddonFetchQueue — fallback com dedupe e contagem", () => {
  it("10 cliques em produto simples: 1 busca, 10 itens", async () => {
    let resolveFetch: (v: boolean) => void = () => {};
    const fetchHasAddons = vi.fn(
      () => new Promise<boolean>((r) => { resolveFetch = r; }),
    );
    const onAdd = vi.fn();
    const onOpenModal = vi.fn();
    const queue = createAddonFetchQueue({ fetchHasAddons, onAdd, onOpenModal });

    for (let i = 0; i < 10; i += 1) queue.click(simples);
    expect(fetchHasAddons).toHaveBeenCalledTimes(1);
    expect(fetchHasAddons).toHaveBeenCalledWith("prod-simples");
    expect(queue.pendingCount()).toBe(1);

    resolveFetch(false);
    await vi.waitFor(() => expect(onAdd).toHaveBeenCalledTimes(10));
    expect(onOpenModal).not.toHaveBeenCalled();
    expect(queue.pendingCount()).toBe(0);
  });

  it("10 cliques em produto com adicionais: 1 busca, 1 modal", async () => {
    const fetchHasAddons = vi.fn(async () => true);
    const onAdd = vi.fn();
    const onOpenModal = vi.fn();
    const queue = createAddonFetchQueue({ fetchHasAddons, onAdd, onOpenModal });

    for (let i = 0; i < 10; i += 1) queue.click(comAdicional);
    await vi.waitFor(() => expect(onOpenModal).toHaveBeenCalledTimes(1));
    expect(fetchHasAddons).toHaveBeenCalledTimes(1);
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("erro na busca abre o modal uma vez (nunca adiciona no escuro)", async () => {
    const fetchHasAddons = vi.fn(async () => {
      throw new Error("rede");
    });
    const onAdd = vi.fn();
    const onOpenModal = vi.fn();
    const queue = createAddonFetchQueue({ fetchHasAddons, onAdd, onOpenModal });

    queue.click(simples);
    queue.click(simples);
    queue.click(simples);
    await vi.waitFor(() => expect(onOpenModal).toHaveBeenCalledTimes(1));
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("produtos diferentes buscam em paralelo, sem misturar contagem", async () => {
    const fetchHasAddons = vi.fn(async (id: string) => id === "prod-addon");
    const onAdd = vi.fn();
    const onOpenModal = vi.fn();
    const queue = createAddonFetchQueue({ fetchHasAddons, onAdd, onOpenModal });

    queue.click(simples);
    queue.click(simples);
    queue.click(comAdicional);
    await vi.waitFor(() => expect(onAdd).toHaveBeenCalledTimes(2));
    expect(onOpenModal).toHaveBeenCalledTimes(1);
    expect(fetchHasAddons).toHaveBeenCalledTimes(2);
  });
});
