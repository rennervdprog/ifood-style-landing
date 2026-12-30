import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  discountNeedsManagerPin,
  formatDiscountLimitPct,
  parseDiscountLimitPct,
} from "@/pages/pdv/state/pdvDiscountLimit";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";
import { nextFreeShortCode } from "@/pages/pdv/components/PdvCreateWeightProductDialog";

// Ajustes do reteste de 19/12/2026 (itens 1–6). A prova
// comportamental é o gesto no aparelho; aqui travamos a regra única
// de cada item para a contradição não voltar em silêncio.

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("item 1 — sangria/suprimento conforme configuração do gerente (QA 30/12)", () => {
  it("Operadores mostra a regra, sem campo de alçada", () => {
    const mgr = read("src/pages/pdv/components/PdvOperatorsManager.tsx");
    expect(mgr).toContain("conforme a configuração do gerente");
    expect(mgr).not.toContain("sempre pedem o PIN");
    expect(mgr).not.toContain("Sangria sem PIN");
    expect(mgr).not.toContain("DEFAULT_SANGRIA_MANAGER_LIMIT");
    expect(mgr).not.toContain("pdv_set_sangria_limit");
  });

  it("constante morta do limite sem PIN saiu", () => {
    expect(read("src/pages/pdv/constants.ts")).not.toContain(
      "DEFAULT_SANGRIA_MANAGER_LIMIT",
    );
  });

  it("diálogo de sangria promete o mesmo que a regra", () => {
    const dialog = read("src/pages/pdv/components/PdvMovementDialog.tsx");
    expect(dialog).toContain("O PIN do gerente será pedido");
    expect(dialog).toContain("Não pede PIN do gerente nesta loja");
  });
});

describe("item 2 — limite de desconto, fonte única", () => {
  it("ausente/inválido = 10%; configurado vale; 0 pede PIN sempre", () => {
    expect(parseDiscountLimitPct(null)).toBe(10);
    expect(parseDiscountLimitPct({})).toBe(10);
    expect(parseDiscountLimitPct({ pdv_discount_manager_limit_pct: 15 })).toBe(15);
    expect(parseDiscountLimitPct({ pdv_discount_manager_limit_pct: "7.5" })).toBe(7.5);
    expect(parseDiscountLimitPct({ pdv_discount_manager_limit_pct: 0 })).toBe(0);
    expect(parseDiscountLimitPct({ pdv_discount_manager_limit_pct: 150 })).toBe(10);
    expect(parseDiscountLimitPct({ pdv_discount_manager_limit_pct: "x" })).toBe(10);
    expect(formatDiscountLimitPct(10)).toBe("10%");
    expect(formatDiscountLimitPct(7.5)).toBe("7,5%");
  });

  it("10% passa sem PIN, 15% pede (limite padrão)", () => {
    expect(
      discountNeedsManagerPin({ subtotal: 100, discountAmount: 10, limitPct: 10 }),
    ).toBe(false);
    expect(
      discountNeedsManagerPin({ subtotal: 100, discountAmount: 15, limitPct: 10 }),
    ).toBe(true);
    expect(
      discountNeedsManagerPin({ subtotal: 100, discountAmount: 15, limitPct: 20 }),
    ).toBe(false);
  });

  it("nenhuma tela mantém o 10% fixo no código", () => {
    for (const f of [
      "src/pages/pdv/components/PdvCartSectionTeste.tsx",
      "src/pages/pdv/components/PdvMesasView.tsx",
      "src/components/pdv/PdvDeliveryManualDialog.tsx",
      "src/pages/pdv/state/usePdvCheckout.ts",
      "src/pages/pdv/components/PdvAuditReport.tsx",
    ]) {
      const src = read(f);
      expect(src).toContain("pdvDiscountLimit");
      expect(src).not.toContain("DISCOUNT_MANAGER_LIMIT = 10");
      expect(src).not.toContain("acima de 10%");
      expect(src).not.toContain("Acima de 10%");
    }
  });

  it("Configurações edita com PIN e fallback honesto pré-migration", () => {
    const card = read("src/pages/pdv/components/PdvDiscountLimitCard.tsx");
    expect(card).toContain('rpc("pdv_set_discount_limit"');
    expect(card).toContain("isMissingRpcError");
    expect(card).toContain("servidor ainda aplica 10%");
    expect(card).toContain("Alteração não salva");
    const panel = read("src/pages/pdv/components/PdvStoreSettingsPanel.tsx");
    expect(panel).toContain("PdvDiscountLimitCard");
    expect(panel).toContain("PdvDrawerLimitCard");
  });

  it("auditoria do desconto registra o limite aplicado", () => {
    // P0 PR2: o evento do desconto é gravado pelo servidor na venda;
    // o detalhe com o limite vive na migration, não mais no carrinho.
    const migration = read(
      "supabase/migrations/20261230130000_pdv_motivo_desconto_cancelamento.sql",
    );
    expect(migration).toContain("limite sem PIN:");
    const audit = read("src/pages/pdv/components/PdvAuditReport.tsx");
    expect(audit).toContain("parseDiscountLimitPct");
    expect(audit).toContain("limite sem PIN:");
  });
});

describe("item 3 — produto por peso consistente", () => {
  it("diálogo grava price espelho do preço/kg, nunca 0", () => {
    const dialog = read("src/pages/pdv/components/PdvCreateWeightProductDialog.tsx");
    expect(dialog).toContain("price: pricePerKg");
    expect(dialog).not.toContain("price: 0");
    // Nascimento completo: categoria, códigos e estoque definido.
    expect(dialog).toContain("section_id: sectionId || null");
    expect(dialog).toContain("pdv_short_code: short");
    expect(dialog).toContain("Controlar estoque");
    expect(dialog).toContain('rpc("stock_set_unit"');
    expect(dialog).toContain('.select("id")');
  });

  it("código curto gerado é o próximo livre", () => {
    expect(nextFreeShortCode(new Set())).toBe("01");
    expect(nextFreeShortCode(new Set(["01", "02", "05"]))).toBe("06");
    expect(nextFreeShortCode(new Set(["a1", "b2"]))).toBe("01");
  });

  it("Mais vendidos e lista de Produtos mostram R$/kg", () => {
    const fav = read("src/pages/pdv/components/PdvFavoritesBar.tsx");
    expect(fav).toContain("price_per_kg ?? p.price");
    expect(fav).toContain("/kg");
    const menu = read("src/pages/admin/sections/MenuBuilderReorg.tsx");
    expect(menu).toContain("price_per_kg ?? product.metadata?.price_per_kg");
    // Salvar produto por peso em Produtos fixa a unidade do estoque.
    expect(menu.split('rpc("stock_set_unit"').length).toBeGreaterThanOrEqual(3);
  });

  it("Estoque separa un × kg e lê os campos de peso", () => {
    const stock = read("src/pages/admin/tabs/StockTab.tsx");
    expect(stock).toContain("sold_by_weight, price_per_kg, section_id, pdv_short_code");
    expect(stock).toContain("totalKg");
    expect(stock).toContain("un × kg separados");
    expect(stock).toContain("stockAvailableKg");
    expect(stock).toContain('item.sold_by_weight ? "kg" : "un"');
  });
});

describe("item 4 — novo produto por peso pede PIN", () => {
  it("botão passa pelo gate; cancelar não abre; criação audita", () => {
    const page = read("src/pages/PdvPageTeste.tsx");
    expect(page).toContain("onClick={openCreateWeight}");
    expect(page).not.toContain("onClick={() => setShowCreateWeight(true)}");
    expect(page).toContain('title="Gerente: novo produto por peso"');
    expect(page).toContain('eventType: "produto_criado"');
    expect(page).toContain("createWeightAuthorizedBy");
    // Gerente logado abre direto, sem PIN de novo.
    expect(page).toContain('pdvOperator?.role === "gerente"');
  });
});

describe("item 6 — teto de gaveta claro e auditado", () => {
  it("card separa estado salvo, rotula sugestão e marca não salvo", () => {
    const card = read("src/pages/pdv/components/PdvDrawerLimitCard.tsx");
    expect(card).toContain("Estado atual: DESLIGADO");
    expect(card).toContain("Estado atual: LIGADO em");
    expect(card).toContain("é só uma sugestão");
    expect(card).toContain("Alteração não salva");
    expect(card).toContain('rpc("pdv_set_drawer_limit"');
    expect(card).toContain("isMissingRpcError");
    // Fail-closed: erro ao listar gerentes não libera a gravação.
    expect(card).toContain("Não foi possível confirmar os gerentes");
    expect(card).not.toContain("não trava o dono");
  });

  it("Auditoria filtra teto e limite de desconto", () => {
    const audit = read("src/pages/pdv/components/PdvAuditReport.tsx");
    expect(audit).toContain('"teto_gaveta_alterado"');
    expect(audit).toContain('"limite_desconto_alterado"');
    const log = read("src/pages/pdv/auditLog.ts");
    expect(log).toContain('"limite_desconto_alterado"');
    expect(log).toContain('"teto_gaveta_alterado"');
  });
});

describe("migration 20261219190000 (arquivo, não aplicada)", () => {
  const sql = read("supabase/migrations/20261219190000_pdv_ajustes_reteste.sql");
  const sqlCode = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .toLowerCase();

  it("backfill do preço espelho", () => {
    expect(sqlCode).toContain("update public.products");
    expect(sqlCode).toContain("set price = price_per_kg");
    expect(sqlCode).toContain("sold_by_weight");
  });

  it("RPCs novas com PIN de gerente e evento de auditoria", () => {
    expect(sqlCode).toContain("create or replace function public.pdv_set_discount_limit");
    expect(sqlCode).toContain("create or replace function public.pdv_set_drawer_limit");
    expect(sqlCode).toContain("'limite_desconto_alterado'");
    expect(sqlCode).toContain("'teto_gaveta_alterado'");
    expect(sqlCode.split("pdv_verify_manager_pin").length).toBeGreaterThanOrEqual(4);
  });

  it("assert lê a config com padrão 10 e guard protege as chaves", () => {
    expect(sqlCode).toContain("pdv_discount_manager_limit_pct");
    expect(sqlCode).toContain("v_limit_pct := 10");
    expect(sqlCode).toContain("'pdv_drawer_limit'");
    expect(sqlCode).toContain("create or replace function public.guard_store_protected_columns()");
    // Comportamento anterior preservado no guard.
    expect(sqlCode).toContain("'pdv_sangria_manager_limit'");
    expect(sqlCode).toContain("'kds_token_version'");
  });

  it("front detecta RPC ausente só pelo erro certo", () => {
    expect(isMissingRpcError({ code: "PGRST202", message: "x" })).toBe(true);
    expect(
      isMissingRpcError({
        message:
          "Could not find the function public.pdv_set_discount_limit in the schema cache",
      }),
    ).toBe(true);
    expect(isMissingRpcError({ message: "manager_pin_invalid" })).toBe(false);
    expect(isMissingRpcError(null)).toBe(false);
  });
});
