/**
 * Testes ESTÁTICOS do Bloco 4 do pacote E2E PDV (18/12/2026) — caixa
 * íntegro:
 * M2 diferença de fechamento forjável (expected_amount declarado);
 * M3 comanda fechava com sessão de outra loja do mesmo dono;
 * M4 comanda aceitava quantidade zero/negativa e avulso negativo;
 * M5 adicional obrigatório não-substituidor não era exigido, adicional
 * inventado entrava e preço declarado negativo era gravado.
 * PIN de gerente p/ desconto > 10% (bloco 2) e pin_hash fora de
 * leitura (bloco 2) foram provados neste bloco e reafirmados aqui.
 *
 * A prova comportamental é o gesto real na Loja Demonstração com
 * rollback (relatório da entrega); aqui travamos a migration e o
 * front para a correção não regredir em silêncio.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261218170000_pdv_bloco4_caixa_integro.sql";
const sql = readFileSync(
  join(process.cwd(), "supabase", "migrations", MIGRATION),
  "utf8",
);
const sqlCode = sql
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n")
  .toLowerCase();

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("Bloco 4 — caixa íntegro", () => {
  it("M2: esperado do fechamento recalculado no servidor, declarado ignorado", () => {
    expect(sqlCode).toContain(
      "create or replace function public.pdv_close_session",
    );
    // Parâmetro segue p/ clientes antigos, com default, mas não entra
    // em nenhuma conta: a diferença usa o recalculado.
    expect(sqlCode).toContain("_expected_amount numeric default null");
    expect(sqlCode).not.toContain("coalesce(_expected_amount");
    expect(sqlCode).toContain(
      "closing_difference = _counted_amount - v_expected_amount",
    );
    // Fórmula da tela: abertura + dinheiro (sem canceladas) +
    // suprimentos - sangrias.
    expect(sqlCode).toContain("coalesce(v_opening_amount, 0)");
    expect(sqlCode).toContain("payment_method = 'dinheiro'");
    expect(sqlCode).toContain("o.status = 'cancelado'");
    expect(sqlCode).toContain("c.type = 'cancellation'");
    expect(sqlCode).toContain("type = 'suprimento'");
    expect(sqlCode).toContain("type = 'sangria'");
    // Front não declara mais o esperado.
    const session = read("src/pages/pdv/state/usePdvSession.ts");
    expect(session).not.toContain("_expected_amount:");
    expect(session).not.toContain("expectedAmount");
  });

  it("M3: comanda só fecha com sessão da própria loja", () => {
    expect(sqlCode).toContain(
      "create or replace function public.pdv_close_tab",
    );
    expect(sqlCode).toContain("where id=_session_id and store_id=_store");
    expect(sqlCode).toContain("session_store_mismatch");
  });

  it("M4: comanda recusa quantidade/preço inválidos, na adição e no fechamento", () => {
    expect(sqlCode).toContain(
      "create or replace function public.pdv_add_tab_item",
    );
    expect(sqlCode).toContain("invalid_quantity");
    expect(sqlCode).toContain("coalesce(_quantity, 1) <= 0");
    expect(sqlCode).toContain("invalid_price");
    expect(sqlCode).toContain("_unit_price is null or _unit_price <= 0");
    // Defesa contra linha inválida já gravada.
    expect(sqlCode).toContain("invalid_tab_item");
    // Desconto negativo/acima do subtotal segue recusado no fechamento.
    expect(sqlCode).toContain(
      "if _discount < 0 or _discount > _subtotal then",
    );
  });

  it("M5: adicional obrigatório exigido, inventado e negativo recusados", () => {
    expect(sqlCode).toContain(
      "create or replace function public.pdv_validate_sale_item",
    );
    expect(sqlCode).toContain("unknown_addon");
    expect(sqlCode).toContain("invalid_addon_price");
    expect(sqlCode).toContain("missing_required_addon");
    // A exigência vale p/ todo grupo com min_select > 0 — o filtro
    // antigo (só substituidor) não pode voltar.
    expect(sqlCode).not.toContain(
      "where coalesce(g.price_replaces_base, false) and coalesce(g.min_select, 0) > 0",
    );
    expect(sqlCode).toContain("where coalesce(g.min_select, 0) > 0");
    // O caminho antigo do inventado (entra pelo declarado) não volta.
    expect(sqlCode).not.toContain("v_addons_floor + greatest(");
  });

  it("pin_hash fora da leitura do dono (grant por coluna reafirmado)", () => {
    expect(sqlCode).toContain(
      "revoke select on public.pdv_operators from authenticated, anon, public",
    );
    expect(sqlCode).toContain(
      "grant select (id, store_id, name, active, created_by, created_at, updated_at, role)",
    );
    // Tela de operadores segue pela RPC sem pin_hash.
    const mgr = read("src/pages/pdv/components/PdvOperatorsManager.tsx");
    expect(mgr).toContain('rpc("pdv_list_operators"');
    expect(mgr).not.toContain("pin_hash");
  });
});
