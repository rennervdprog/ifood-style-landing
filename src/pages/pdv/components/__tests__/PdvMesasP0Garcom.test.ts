import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// P0 reteste garçom (22/12/2026): nome da mesa truncado no caixa
// (Mesa 91 QA x Mesa 92 QA indistinguíveis em 390px) e carregamento
// mostrando 0 itens / R$ 0,00 como se fosse valor real.
const mesas = readFileSync(
  resolve(process.cwd(), "src/pages/pdv/components/PdvMesasView.tsx"),
  "utf8",
);
const garcom = readFileSync(
  resolve(process.cwd(), "src/pages/GarcomPage.tsx"),
  "utf8",
);
const migration = readFileSync(
  resolve(
    process.cwd(),
    "supabase/migrations/20261222200000_pdv_venda_mesa_atribuicao_garcom.sql",
  ),
  "utf8",
);

describe("P0 mesas/garçom — nome inteiro e loading honesto", () => {
  it("card da mesa quebra o nome em linhas, sem truncate", () => {
    expect(mesas).toContain(
      'font-black text-base leading-tight break-words [overflow-wrap:anywhere]">{t.label}',
    );
    expect(mesas).not.toContain("leading-none truncate\">{t.label}");
  });

  it("totais carregando mostram reticências, não zero falso", () => {
    expect(mesas).toContain("totalsLoading && !tot");
    expect(mesas).toContain("carregando itens");
    expect(mesas).toContain("itemsLoading && items.length === 0");
  });

  it("garçom sem snapshot mostra carregando, não lista vazia falsa", () => {
    expect(garcom).toContain("{!snapshot ? (");
  });

  it("migration grava atribuição do garçom na venda e no movimento", () => {
    expect(migration).toContain("waiter_breakdown");
    expect(migration).toContain("created_by, operator_id");
    expect(migration).toContain("'waiter_operator_name', _waiter_name");
  });
});
