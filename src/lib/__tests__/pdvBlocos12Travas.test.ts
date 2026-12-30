/**
 * Testes ESTÁTICOS dos Blocos 1 e 2 do pacote E2E PDV (18/12/2026).
 *
 * C1: dono se auto-liberava PDV grátis alterando `stores` direto.
 * C2: assert de trial liberava quem pagou uma vez e parou.
 * A1/A2/M9: escrita direta em orders/order_items/pdv_* contornava as
 * RPCs (venda a R$ 0,01, sangria sem PIN, pin_hash legível, desconto
 * de 99,98% sem PIN).
 *
 * A prova comportamental é o gesto real na Loja Demonstração com
 * rollback (relatório da entrega); aqui travamos a migration e o
 * front para a trava não regredir em silêncio.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION =
  "20261218150000_pdv_blocos1_2_travas_escrita_direta.sql";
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

describe("Bloco 1 — trava de colunas de stores + assert de trial", () => {
  it("trigger invoker barra escrita direta de não-admin nas colunas protegidas", () => {
    expect(sqlCode).toContain("create or replace function public.guard_store_protected_columns()");
    expect(sqlCode).toContain("security invoker");
    expect(sqlCode).toContain("current_user not in ('authenticated', 'anon')");
    expect(sqlCode).toContain("is_platform_admin(auth.uid())");
    for (const col of [
      "legacy_pdv", "is_test", "plan_type", "commission_rate",
      "billing_blocked_at", "owner_id", "status", "cnpj_cpf",
      "pdv_sangria_manager_limit",
    ]) {
      expect(sqlCode).toContain(col);
    }
    expect(sqlCode).toContain("create trigger trg_guard_store_protected_columns");
  });

  it("assert de trial: pagante vigente é next_billing_date futuro (C2)", () => {
    expect(sqlCode).toContain("create or replace function public.pdv_assert_store_can_sell");
    expect(sqlCode).toContain("next_billing_date > now()");
    // O furo antigo não pode voltar.
    expect(sqlCode).not.toContain("last_billed_at is null");
    // Isenções legítimas preservadas.
    expect(sqlCode).toContain("essencial_lifetime_free");
    expect(sqlCode).toContain("addon_code = 'pdv'");
  });

  it("sangria sempre com PIN: Operadores não oferece mais alçada sem PIN", () => {
    // A RPC antiga continua na migration histórica, mas a regra
    // vigente (item 1 do reteste 19/12) é PIN do gerente sempre,
    // qualquer valor — o campo "sangria sem PIN até R$ X" saiu da
    // tela e nada na UI chama mais pdv_set_sangria_limit.
    expect(sqlCode).toContain("create or replace function public.pdv_set_sangria_limit");
    expect(sqlCode).toContain("pdv_verify_manager_pin");
    const mgr = read("src/pages/pdv/components/PdvOperatorsManager.tsx");
    expect(mgr).not.toContain('rpc("pdv_set_sangria_limit"');
    expect(mgr).not.toContain("Sangria sem PIN");
    expect(mgr).toContain("conforme a configuração do gerente");
    expect(mgr).not.toContain("sempre pedem o PIN");
    expect(mgr).not.toContain('.update({ settings })');
  });
});

describe("Bloco 2 — escrita direta fechada, tudo por RPC", () => {
  it("trigger + policies + grants fecham as 7 tabelas", () => {
    expect(sqlCode).toContain("create or replace function public.guard_direct_write_rpc_only()");
    for (const tbl of [
      "orders", "order_items", "pdv_movements", "pdv_sessions",
      "pdv_operators", "pdv_tabs", "pdv_tab_items",
    ]) {
      expect(sqlCode).toContain(`on public.${tbl}`);
    }
    expect(sqlCode).toContain("revoke insert, update, delete, truncate, references, trigger");
    expect(sqlCode).toContain('drop policy if exists "clients can insert own orders"');
    expect(sqlCode).toContain('drop policy if exists "operators_owner_all"');
  });

  it("pin_hash fora da leitura de authenticated (grant por coluna)", () => {
    expect(sqlCode).toContain("revoke select on public.pdv_operators from authenticated");
    expect(sqlCode).toContain(
      "grant select (id, store_id, name, active, created_by, created_at, updated_at, role)",
    );
  });

  it("desconto acima de 10% exige PIN de gerente nas três RPCs de venda", () => {
    expect(sqlCode).toContain("create or replace function public.pdv_assert_discount_manager_pin");
    expect(sqlCode).toContain("_subtotal, 0) * 0.10");
    // finalize + close_tab + manual chamam a trava.
    expect(sqlCode.split("pdv_assert_discount_manager_pin(").length).toBeGreaterThanOrEqual(4);
    expect(sqlCode).toContain("drop function if exists public.pdv_close_tab(uuid, uuid, jsonb, numeric, numeric)");
  });

  it("abertura de caixa e pedido manual ganham RPC própria", () => {
    expect(sqlCode).toContain("create or replace function public.pdv_open_session");
    expect(sqlCode).toContain("create or replace function public.pdv_create_manual_order");
    const session = read("src/pages/pdv/state/usePdvSession.ts");
    expect(session).toContain('"pdv_open_session"');
    const manual = read("src/components/pdv/PdvDeliveryManualDialog.tsx");
    expect(manual).toContain('"pdv_create_manual_order"');
  });

  it("front sem insert direto nas tabelas fechadas e sem fallback", () => {
    for (const f of [
      "src/pages/pdv/state/usePdvCheckout.ts",
      "src/pages/pdv/state/usePdvSession.ts",
      "src/components/pdv/PdvDeliveryManualDialog.tsx",
    ]) {
      const src = read(f);
      expect(src).not.toMatch(/from\("(orders|order_items|pdv_movements|pdv_sessions)"[^)]*\)\s*\.insert\(/);
      expect(src).not.toMatch(/from\("(orders|order_items)"\)\s*\.delete\(/);
    }
    const checkout = read("src/pages/pdv/state/usePdvCheckout.ts");
    expect(checkout).toContain("manager_pin: discountManagerPin ?? null");
  });

  it("verify_order_subtotal deferred e preservando o desconto", () => {
    expect(sqlCode).toContain("create constraint trigger trg_verify_order_subtotal");
    expect(sqlCode).toContain("deferrable initially deferred");
    expect(sqlCode).toContain("coalesce(_order_record.pdv_discount, 0)");
  });
});
