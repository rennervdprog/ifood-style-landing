/**
 * Pacote P0, PR 1 (30/12/2026) — alertas de estoque, validade e
 * sem custo. Unidade na derivação pura + guarda de fonte/SQL nos
 * pontos do desenho aprovado: validade simples, vencido só alerta,
 * janela 7/15/30 sem persistir, sem-custo conta vendável ativo,
 * RPC de vencendo com dono, PIN/Auditoria nas ações diretas e
 * nenhum banner órfão amarelo de volta.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  countStockAlerts,
  daysUntilExpiry,
  expiryBadgeLabel,
  formatExpiryDate,
  hasNoCost,
  isExpiring,
  isLowStock,
  matchesAlertFilter,
  type StockAlertItem,
} from "@/pages/pdv/state/stockAlerts";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const stockTab = read("src/pages/admin/tabs/StockTab.tsx");
const migration = read(
  "supabase/migrations/20261230120000_pdv_alertas_estoque_validade_custo.sql",
);

// 30/12/2026 ao meio-dia local: bordas de dia civil sem fuso no meio.
const today = new Date(2026, 11, 30, 12, 0, 0);

const item = (over: Partial<StockAlertItem>): StockAlertItem => ({
  product_id: "p1",
  track_stock: true,
  quantity: 10,
  min_quantity: 2,
  expiry_date: null,
  ...over,
});

describe("dias até a validade (bordas)", () => {
  it("hoje = 0, ontem = -1, +7 = 7, sem data = null", () => {
    expect(daysUntilExpiry("2026-12-30", today)).toBe(0);
    expect(daysUntilExpiry("2026-12-29", today)).toBe(-1);
    expect(daysUntilExpiry("2027-01-06", today)).toBe(7);
    expect(daysUntilExpiry(null, today)).toBeNull();
    expect(daysUntilExpiry(undefined, today)).toBeNull();
    expect(daysUntilExpiry("lixo", today)).toBeNull();
  });

  it("timestamp ISO usa o dia gravado, sem converter fuso", () => {
    expect(daysUntilExpiry("2027-01-06T00:00:00.000Z", today)).toBe(7);
  });

  it("janela 7/15/30: vencido sempre entra, futuro só dentro da janela", () => {
    const vencido = item({ expiry_date: "2026-12-01" });
    const em10 = item({ expiry_date: "2027-01-09" });
    const em40 = item({ expiry_date: "2027-02-08" });
    expect(isExpiring(vencido, 7, today)).toBe(true);
    expect(isExpiring(em10, 7, today)).toBe(false);
    expect(isExpiring(em10, 15, today)).toBe(true);
    expect(isExpiring(em40, 30, today)).toBe(false);
    expect(isExpiring(item({}), 30, today)).toBe(false);
  });

  it("rótulo do selo e data formatada", () => {
    expect(expiryBadgeLabel(-3)).toBe("Vencido há 3 dias");
    expect(expiryBadgeLabel(-1)).toBe("Vencido ontem");
    expect(expiryBadgeLabel(0)).toBe("Vence hoje");
    expect(expiryBadgeLabel(1)).toBe("Vence amanhã");
    expect(expiryBadgeLabel(5)).toBe("Vence em 5 dias");
    expect(formatExpiryDate("2027-01-05")).toBe("05/01/2027");
    expect(formatExpiryDate(null)).toBe("");
  });
});

describe("estoque baixo e sem custo", () => {
  it("baixo exige controle e quantidade <= mínimo", () => {
    expect(isLowStock(item({ quantity: 2, min_quantity: 2 }))).toBe(true);
    expect(isLowStock(item({ quantity: 0, min_quantity: 0 }))).toBe(true);
    expect(isLowStock(item({ quantity: 3, min_quantity: 2 }))).toBe(false);
    expect(
      isLowStock(item({ track_stock: false, quantity: 0, min_quantity: 5 })),
    ).toBe(false);
  });

  it("sem custo conta vendável ativo com ou sem controle; insumo fora", () => {
    const costs = new Map([["p1", 5]]);
    expect(hasNoCost(item({ product_id: "p1" }), costs)).toBe(false);
    expect(hasNoCost(item({ product_id: "p2" }), costs)).toBe(true);
    expect(
      hasNoCost(item({ product_id: "p2", track_stock: false }), costs),
    ).toBe(true);
    expect(
      hasNoCost(item({ product_id: "p2", is_ingredient: true }), costs),
    ).toBe(false);
    // Mapa não lido não inventa alerta.
    expect(hasNoCost(item({ product_id: "p2" }), undefined)).toBe(false);
  });

  it("filtro composto e contagens dos chips", () => {
    const items = [
      item({ product_id: "a", quantity: 1, min_quantity: 2 }),
      item({ product_id: "b", expiry_date: "2027-01-02" }),
      item({ product_id: "c" }),
      item({ product_id: "d", is_ingredient: true, expiry_date: "2026-12-31" }),
    ];
    const ctx = { windowDays: 7, costMap: new Map([["a", 1], ["b", 2]]), today };
    expect(items.filter((i) => matchesAlertFilter(i, "baixo", ctx)).map((i) => i.product_id)).toEqual(["a"]);
    expect(items.filter((i) => matchesAlertFilter(i, "vencendo", ctx)).map((i) => i.product_id)).toEqual(["b", "d"]);
    expect(items.filter((i) => matchesAlertFilter(i, "sem_custo", ctx)).map((i) => i.product_id)).toEqual(["c"]);
    expect(items.filter((i) => matchesAlertFilter(i, "todos", ctx))).toHaveLength(4);
    expect(countStockAlerts(items, ctx)).toEqual({ todos: 4, baixo: 1, vencendo: 2, semCusto: 1 });
    // Baixo com variantes boutique entra pelo override da tela.
    expect(countStockAlerts(items, { ...ctx, lowOverride: 4 }).baixo).toBe(4);
  });
});

describe("guarda de fonte — tela de Estoque", () => {
  it("chips filtráveis dos 3 alertas + janela 7/15/30 sem persistir", () => {
    expect(stockTab).toContain("Todos ({alertCounts.todos})");
    expect(stockTab).toContain("Estoque baixo (");
    expect(stockTab).toContain("Vencendo (");
    expect(stockTab).toContain("Sem custo (");
    expect(stockTab).toContain("EXPIRY_WINDOWS");
    expect(stockTab).not.toContain("localStorage.setItem(\"pdv-expiry");
  });

  it("ações diretas chamam as RPCs novas com PIN e operador", () => {
    expect(stockTab).toContain('"pdv_set_product_expiry"');
    expect(stockTab).toContain('"pdv_set_product_cost"');
    expect(stockTab).toContain("_operator_id: actorOperatorId");
    expect(stockTab).toContain("get_expiring_products");
  });

  it("sem amarelo/âmbar nem fundo tingido no resumo de alertas", () => {
    expect(stockTab).not.toMatch(/yellow|amber/);
    expect(stockTab).not.toMatch(/bg-orange-50(?![0-9])/);
  });

  it("banners órfãos de validade/estoque baixo foram removidos", () => {
    expect(existsSync(join(process.cwd(), "src/components/ExpiryAlertBanner.tsx"))).toBe(false);
    expect(existsSync(join(process.cwd(), "src/components/LowStockAlertBanner.tsx"))).toBe(false);
  });
});

describe("guarda da migration", () => {
  it("coluna de validade simples + índice parcial", () => {
    expect(migration).toContain("ADD COLUMN IF NOT EXISTS expiry_date date");
    expect(migration).toContain("idx_products_store_expiry");
  });

  it("get_expiring_products lê a fonte nova com checagem de dono", () => {
    expect(migration).toContain("p.expiry_date");
    expect(migration).toMatch(/get_expiring_products[\s\S]*owner_id = auth\.uid\(\)/);
    expect(migration).not.toContain("product_lots l");
  });

  it("ações diretas: PIN conforme configuração + Auditoria separada", () => {
    expect(migration).toContain("pdv_set_product_expiry");
    expect(migration).toContain("pdv_set_product_cost");
    expect(migration).toContain("pdv_manager_pin_required(v_store, 'ajustar_estoque')");
    expect(migration).toContain("apparel_assert_manager(v_store, _manager_pin)");
    expect(migration).toContain("authorized_by_operator_id");
    expect(migration).toContain("pdv_assert_store_owner(v_store)");
  });

  it("grants fechados: nada para anon/PUBLIC nas funções novas", () => {
    expect(migration).toContain(
      "REVOKE ALL ON FUNCTION public.pdv_set_product_expiry(uuid, date, text, uuid)",
    );
    expect(migration).toContain(
      "REVOKE ALL ON FUNCTION public.pdv_set_product_cost(uuid, numeric, text, uuid)",
    );
    expect(migration).not.toMatch(/GRANT EXECUTE[^;]*TO anon/);
  });

  it("escrita direta de validade audita sem duplicar o evento da RPC", () => {
    expect(migration).toContain("app.pdv_expiry_rpc");
    expect(migration).toContain("expiry_date') IS DISTINCT FROM");
  });
});
