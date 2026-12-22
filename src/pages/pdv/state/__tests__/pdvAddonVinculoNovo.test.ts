import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolvePdvAddAction } from "@/pages/pdv/state/pdvAddAction";

// 22/12/2026 (relato do Renner): criou o grupo de adicionais,
// vinculou ao produto e, ao clicar no produto no PDV, ele entrou
// direto no carrinho, sem abrir a seleção de adicionais.
//
// Causa: o clique decide pelo conjunto `pdv-addon-products`
// carregado com o catálogo. Grupo criado/vinculado depois dessa
// carga não entrava no conjunto — ninguém invalidava a query e o
// staleTime segurava o conjunto velho ("sem adicionais" conhecido).
// A query fresca ao vivo retornava os vínculos; era cache, não
// vínculo faltando.

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const produto = { id: "prod-vinculado", metadata: {} };

describe("vínculo novo de adicionais no clique do PDV", () => {
  it("reproduz o erro: conjunto velho (sem o vínculo) adiciona direto", () => {
    expect(
      resolvePdvAddAction({ product: produto, addonProductIds: new Set() }),
    ).toBe("add");
  });

  it("conjunto fresco (com o vínculo) abre a seleção de adicionais", () => {
    expect(
      resolvePdvAddAction({
        product: produto,
        addonProductIds: new Set(["prod-vinculado"]),
      }),
    ).toBe("modal");
  });

  it("realtime de adicionais invalida o conjunto do PDV", () => {
    const sync = read("src/components/GlobalRealtimeSync.tsx");
    expect(sync).toContain('invalidateScoped("pdv-addon-products", storeId)');
  });

  it("gerenciador de adicionais invalida o conjunto ao criar/vincular", () => {
    const mgr = read("src/components/AddonManagerTeste.tsx");
    expect(mgr).toContain('["pdv-addon-products", storeId]');
  });

  it("voltar ao PDV ou focar a aba rebusca o conjunto", () => {
    const catalog = read("src/pages/pdv/state/usePdvCatalog.ts");
    const bloco = catalog.slice(catalog.indexOf("pdv-addon-products"));
    expect(bloco).toContain('refetchOnMount: "always"');
    expect(bloco).toContain('refetchOnWindowFocus: "always"');
  });
});
