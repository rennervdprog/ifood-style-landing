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
