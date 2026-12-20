import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PDV_SEGMENTS,
  pdvSegmentInfo,
  resolvePdvSegment,
  segmentCategoriesRemoved,
} from "@/pages/pdv/state/pdvSegment";
import { pdvErrorMessage } from "@/lib/pdvError";
import { auditEventLabel } from "@/pages/pdv/auditLog";

// Seletor de segmento (20/12/2026). A prova comportamental é o gesto
// no aparelho + a migration aplicada; aqui travamos a fonte única
// (legado não perde combo, boutique não ganha fantasma), as telas
// usando o helper sem fallback próprio e o contrato da migration.

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("fonte única — store_type manda", () => {
  it("apparel com categoria legada lanches é só boutique (sem fantasma)", () => {
    const r = resolvePdvSegment({
      store_type: "apparel",
      category: "lanches",
      categories: ["lanches"],
    });
    expect(r.segment).toBe("boutique");
    expect(r.isApparel).toBe(true);
    expect(r.isSnackBar).toBe(false);
    expect(r.isRestaurant).toBe(false);
  });

  it("snack_bar/restaurant/pizzeria ignoram categoria de outro segmento", () => {
    expect(
      resolvePdvSegment({ store_type: "snack_bar", category: "restaurante" }),
    ).toMatchObject({ segment: "lanches", isSnackBar: true, isRestaurant: false });
    expect(
      resolvePdvSegment({ store_type: "restaurant", category: "lanches" }),
    ).toMatchObject({ segment: "restaurante", isRestaurant: true, isSnackBar: false });
    expect(
      resolvePdvSegment({ store_type: "pizzeria", category: "pasteis", categories: ["pasteis"] }),
    ).toMatchObject({ segment: "pizzaria", isPizzeria: true, isPastelaria: false });
  });
});

describe("fonte única — legado food continua ligando", () => {
  it("food + lanches (as lojas legadas) segue lanches com combos", () => {
    const r = resolvePdvSegment({
      store_type: "food",
      category: "lanches",
      categories: ["lanches"],
    });
    expect(r).toMatchObject({ segment: "lanches", isSnackBar: true });
  });

  it("food + restaurante/pizzas/pasteis/roupas pela principal", () => {
    expect(resolvePdvSegment({ store_type: "food", category: "restaurante" }))
      .toMatchObject({ segment: "restaurante", isRestaurant: true });
    expect(resolvePdvSegment({ store_type: "food", category: "pizzas" }))
      .toMatchObject({ segment: "pizzaria", isPizzeria: true });
    expect(resolvePdvSegment({ store_type: "food", category: "pasteis" }))
      .toMatchObject({ segment: "pastelaria", isPastelaria: true });
    expect(resolvePdvSegment({ store_type: "food", category: "roupas", categories: ["roupas", "lanches"] }))
      .toMatchObject({ segment: "boutique", isApparel: true, isSnackBar: false });
  });

  it("food pizzas+pastéis mantém os dois builders", () => {
    const r = resolvePdvSegment({
      store_type: "food",
      category: "pizzas",
      categories: ["pizzas", "pasteis"],
    });
    expect(r.isPizzeria).toBe(true);
    expect(r.isPastelaria).toBe(true);
  });

  it("food sem categoria de segmento é varejo; sem loja também", () => {
    expect(resolvePdvSegment({ store_type: "food", category: "farmacias" }).segment)
      .toBe("varejo");
    expect(resolvePdvSegment(null).segment).toBe("varejo");
    expect(resolvePdvSegment(undefined).storeCats).toEqual([]);
  });
});

describe("fonte única — escolha explícita do seletor", () => {
  it("varejo mantendo principal Lanches não religa combos", () => {
    const r = resolvePdvSegment({
      store_type: "food",
      category: "lanches",
      categories: ["lanches"],
      settings: { pdv_segment: "varejo" },
    });
    expect(r).toMatchObject({ segment: "varejo", isSnackBar: false });
  });

  it("pastelaria explícita é food + pasteis; varejo saindo da boutique idem", () => {
    expect(
      resolvePdvSegment({
        store_type: "food",
        category: "pasteis",
        settings: { pdv_segment: "pastelaria" },
      }),
    ).toMatchObject({ segment: "pastelaria", isPastelaria: true });
    expect(
      resolvePdvSegment({
        store_type: "food",
        category: "roupas",
        settings: { pdv_segment: "varejo" },
      }),
    ).toMatchObject({ segment: "varejo", isApparel: false });
  });

  it("settings inválida cai no legado, nunca quebra", () => {
    expect(
      resolvePdvSegment({
        store_type: "food",
        category: "lanches",
        settings: { pdv_segment: "boutique-x" },
      }).segment,
    ).toBe("lanches");
  });
});

describe("mapa segmento → store_type/categoria principal", () => {
  it("todos os segmentos do plano, com roupas (não 'boutique')", () => {
    expect(PDV_SEGMENTS.map((s) => s.segment)).toEqual([
      "boutique", "lanches", "restaurante", "pizzaria", "pastelaria", "varejo",
    ]);
    expect(pdvSegmentInfo("boutique")).toMatchObject({
      label: "Boutique/Roupas", storeType: "apparel", primaryCategory: "roupas",
    });
    expect(pdvSegmentInfo("pastelaria")).toMatchObject({
      storeType: "food", primaryCategory: "pasteis",
    });
    // Varejo mantém a principal atual (decisão §10.6).
    expect(pdvSegmentInfo("varejo").primaryCategory).toBeNull();
  });

  it("secundárias religantes saem, neutras ficam", () => {
    const store = {
      category: "lanches",
      categories: ["lanches", "pizzas", "sobremesas"],
    };
    expect(segmentCategoriesRemoved(store, "boutique")).toEqual(["lanches", "pizzas"]);
    expect(segmentCategoriesRemoved(store, "varejo")).toEqual(["pizzas"]);
    expect(segmentCategoriesRemoved(store, "pizzaria")).toEqual(["lanches"]);
  });
});

describe("telas usam a fonte única, sem fallback próprio", () => {
  it("venda e Produtos leem pdvSegment", () => {
    for (const f of ["src/pages/PdvPageTeste.tsx", "src/pages/PdvCardapioPage.tsx"]) {
      const src = read(f);
      expect(src).toContain("resolvePdvSegment");
      expect(src).not.toContain('store_type === "apparel"');
      expect(src).not.toContain('store_type === "snack_bar"');
      expect(src).not.toContain('storeCats.includes("pasteis")');
      expect(src).not.toContain('cats.includes("lanches")');
    }
  });

  it("Configurações alcançável com caixa fechado (abertura)", () => {
    const page = read("src/pages/PdvPageTeste.tsx");
    expect(page).toContain('"configuracoes"');
    expect(page).toContain("onViewSettings");
    expect(read("src/pages/pdv/components/PdvAberturaScreen.tsx"))
      .toContain("Configurações da loja");
  });

  it("card no painel, com bloqueios e sem fallback direto", () => {
    const panel = read("src/pages/pdv/components/PdvStoreSettingsPanel.tsx");
    expect(panel).toContain("PdvSegmentCard");
    const card = read("src/pages/pdv/components/PdvSegmentCard.tsx");
    expect(card).toContain("pdv_set_store_segment");
    expect(card).toContain("Feche o caixa para trocar o segmento");
    expect(card).toContain("Entendi que preciso cadastrar os produtos");
    expect(card).toContain("Motivo da troca (opcional");
    expect(card).toContain("aguarda a atualização do banco");
    // Sem UPDATE direto na loja: store_type protegido, troca só RPC.
    // Leitura de conferencia pos-troca (item 6 boutique) e permitida.
    expect(card).not.toMatch(/\.from\("stores"\)[\s\S]{0,200}\.update\(/);
    expect(card).toContain('.select("id, store_type, category, categories, settings")');
    // Invalidações que fazem a tela virar na hora.
    for (const key of ["pdv-store", "pdv-store-full", "pdv-cardapio-store", "my-store", "pdv_store_v1"]) {
      expect(card).toContain(key);
    }
  });

  it("Boutique/Roupas nas listas de categoria", () => {
    for (const f of [
      "src/components/StoreSettings.tsx",
      "src/pages/admin/components/teste/StoreSettingsTeste.tsx",
      "src/pages/admin/components/teste/StoreSettingsReorg.tsx",
      "src/components/CategoryScroll.tsx",
    ]) {
      const src = read(f);
      expect(src).toContain('"roupas"');
      expect(src).toContain("Boutique/Roupas");
    }
    const types = read("src/integrations/supabase/types.ts");
    expect(types).toContain('"pasteis"');
    expect(types).toContain('"roupas"');
    expect(types).toContain("store_type: string");
  });
});

describe("auditoria e erros em português", () => {
  it("segmento_alterado tem rótulo e códigos traduzidos", () => {
    expect(auditEventLabel("segmento_alterado")).toBe("Segmento da loja alterado");
    expect(pdvErrorMessage(new Error("segment_unchanged"))).toContain("já está nesse segmento");
    expect(pdvErrorMessage(new Error("cash_session_open"))).toContain("Feche o caixa");
    expect(pdvErrorMessage(new Error("open_tabs_exist"))).toContain("comandas abertas");
    expect(pdvErrorMessage(new Error("category_segment_mismatch: x")))
      .toContain("Trocar segmento");
  });
});

describe("migration do seletor (arquivo, não aplicada)", () => {
  const sql = read("supabase/migrations/20261220120000_pdv_seletor_segmento.sql");

  it("RPC com PIN, bloqueios, auditoria e categoria acompanhando", () => {
    expect(sql).toContain("pdv_set_store_segment");
    expect(sql).toContain("pdv_verify_manager_pin");
    expect(sql).toContain("segment_unchanged");
    expect(sql).toContain("cash_session_open");
    expect(sql).toContain("open_tabs_exist");
    expect(sql).toContain("'segmento_alterado'");
    expect(sql).toContain("'roupas'::public.store_category");
    expect(sql).toContain("pdv_segment");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.pdv_set_store_segment");
    expect(sql).toContain("FROM PUBLIC, anon");
  });

  it("CHECK/whitelist, guard de principal e fim da RPC antiga", () => {
    expect(sql).toContain("pdv_audit_events_event_type_check");
    expect(sql).toContain("category_segment_mismatch");
    expect(sql).toContain("DROP FUNCTION IF EXISTS public.apparel_set_store_type");
    // Chaves protegidas vivas do guard preservadas.
    for (const key of [
      "pdv_sangria_manager_limit", "kds_token_version",
      "pdv_discount_manager_limit_pct", "pdv_drawer_limit",
    ]) {
      expect(sql).toContain(key);
    }
  });
});
