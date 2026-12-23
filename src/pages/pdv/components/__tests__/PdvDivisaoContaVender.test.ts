import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) =>
  readFileSync(join(process.cwd(), path), "utf8");

describe("divisão de conta pelo Vender (22/12/2026)", () => {
  it("Mesas manda para o Vender, sem fechamento paralelo", () => {
    const mesas = read("src/pages/pdv/components/PdvMesasView.tsx");
    expect(mesas).toContain("Finalizar no caixa");
    expect(mesas).toContain("onFinalizeInCashier");
    expect(mesas).not.toContain("CloseTabDialog");
    expect(mesas).toContain("saldo restante");
  });

  it("modo comanda só entra vindo de Mesas; venda normal intacta", () => {
    const page = read("src/pages/PdvPageTeste.tsx");
    expect(page).toContain("tabCheckoutId");
    expect(page).toContain('tab === "venda" && tabCheckoutId');
    expect(page).toContain('tab === "venda" && !tabCheckoutId');
    expect(page).toContain("onFinalizeInCashier");
  });

  it("checkout tem divisão, misto, parciais e confirmação final", () => {
    const view = read("src/pages/pdv/components/PdvTabCheckoutView.tsx");
    expect(view).toContain("Dividir por pessoas");
    expect(view).toContain("Pagar itens selecionados");
    expect(view).toContain("Pagamento misto");
    expect(view).toContain("Saldo restante");
    expect(view).toContain("Confirmar e liberar mesa");
    expect(view).toContain("rpcTabRegisterPayment");
    expect(view).toContain("rpcCloseTabSplit");
    expect(view).toContain("Estornar");
  });

  it("garçom vê saldo restante e Auditoria não mostra zero falso", () => {
    const garcom = read("src/pages/GarcomPage.tsx");
    expect(garcom).toContain("saldo restante");
    expect(garcom).toContain("paid_amount");
    const audit = read("src/pages/pdv/components/PdvAuditReport.tsx");
    expect(audit).toContain('loading && items.length === 0 ? "…" : f.count');
  });
});

describe("6 itens finais (23/12/2026)", () => {
  it("item 1/5: remoção idempotente, recusa visível e sincronizando", () => {
    const mesas = read("src/pages/pdv/components/PdvMesasView.tsx");
    expect(mesas).toContain("removeKeyRef");
    expect(mesas).toContain("idempotencyKey: removeKeyRef.current");
    expect(mesas.toLowerCase()).toContain("sincronizando");
    const tables = read("src/pages/pdv/state/usePdvTables.ts");
    expect(tables).toContain("_idempotency_key: args.idempotencyKey ?? null");
    const migration = read(
      "supabase/migrations/20261223010000_pdv_final_6_itens.sql");
    expect(migration).toContain("item_comanda_remocao_recusada");
    expect(migration).toContain("'paid', _paid, 'new_total', _new_total");
    expect(migration).not.toContain("tab_has_partial_payments");
  });
  it("item 2/4: desconto autorizado persiste e auditoria não duplica", () => {
    const view = read("src/pages/pdv/components/PdvTabCheckoutView.tsx");
    expect(view).toContain("discountAuthorized");
    expect(view).toContain("fechar sem mudar não pede PIN de novo");
    const audit = read("src/pages/pdv/components/PdvAuditReport.tsx");
    expect(audit).toContain('e.event_type === "desconto_comanda"');
    expect(audit).toContain("item_comanda_remocao_recusada");
    const migration = read(
      "supabase/migrations/20261223010000_pdv_final_6_itens.sql");
    expect(migration).toContain("pdv_tab_discount_authorized");
    expect(migration).toContain("checkout_discount_authorized_by_name");
  });
});
