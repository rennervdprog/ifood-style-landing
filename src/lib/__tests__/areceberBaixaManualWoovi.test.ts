/**
 * A Receber enxerga fatura pendente + baixa manual segura
 * (auditorias de 30/12/2026, cobrança #ASSIN-573E6D95).
 *
 * A fatura do clique (#ASSIN-, vencimento futuro) sumia do Super
 * Admin porque get_platform_receivables só contava mensalidade
 * vencida; e o botão "Pago" gravava só no banco, deixando o Pix
 * vivo na Woovi para pagar dobrado sem crédito.
 *
 * Edge e migration não rodam no Vitest: travamos o fonte (mesmo
 * padrão dos testes de cobrança) e o comportamento puro da origem
 * da linha do cartão. O ensaio SQL em rollback prova os ramos.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { receivableKindOrigin, type StoreReceivable } from "@/lib/superAdminAReceber";

const read = (...parts: string[]) =>
  readFileSync(join(process.cwd(), ...parts), "utf8");

const migration = read(
  "supabase",
  "migrations",
  "20261230160000_areceber_baixa_manual_woovi.sql",
);
const edge = read("supabase", "functions", "admin-manual-monthly-settlement", "index.ts");
const webhook = read("supabase", "functions", "woovi-webhook", "index.ts");
const aReceber = read("src", "pages", "super-admin", "tabs", "AReceberTab.tsx");
const mensalidades = read("src", "components", "finance", "MensalidadesPanel.tsx");
const config = read("supabase", "config.toml");

const row = (overrides: Partial<StoreReceivable>): StoreReceivable => ({
  store_id: "loja-1",
  name: "Loja Teste PDV 20261218",
  plan_type: "pdv_only",
  mensalidade: 120,
  mensalidade_overdue_days: 0,
  comissao: 0,
  entrega_fee: 0,
  pdv_fee: 0,
  total: 120,
  pending_invoice_reference: "#ASSIN-573E6D95",
  ...overrides,
});

describe("A Receber — fatura pendente aparece com a referência", () => {
  it("origem da linha de mensalidade é a referência da fatura pendente", () => {
    expect(receivableKindOrigin(row({}), "mensalidade")).toBe("#ASSIN-573E6D95");
    expect(
      receivableKindOrigin(row({ pending_invoice_reference: null, mensalidade_overdue_days: 3 }), "mensalidade"),
    ).toBe("Vencida há 3d");
  });

  it("RPC lê a fatura #MENS-/#ASSIN- pendente e devolve a referência", () => {
    expect(migration).toContain("pending_invoice_reference text");
    expect(migration).toContain("ft.reference_code LIKE '#MENS-%' OR ft.reference_code LIKE '#ASSIN-%'");
    expect(migration).toContain("WHEN inv.id IS NOT NULL THEN COALESCE(inv.amount, 0)");
  });

  it("comissão PDV faturada dentro da fatura não conta duas vezes", () => {
    expect(migration).toContain("pdv_pending_billed");
    expect(migration).toContain("GREATEST(0, COALESCE(sp.pdv_commission_pending, 0)");
  });

  it("cartão da loja exibe a referência e Mensalidades inclui pdv_only", () => {
    expect(aReceber).toContain("r.pending_invoice_reference");
    expect(mensalidades).toContain('"pdv_only"');
  });
});

describe("baixa manual — cancela na Woovi antes de gravar", () => {
  it("edge reverifica o super admin e cancela via DELETE na Woovi", () => {
    expect(edge).toContain('.eq("role", "admin")');
    expect(edge).toContain('wooviRequest("DELETE", invoice.reference_code)');
    expect(edge).toContain('status === "COMPLETED"');
    expect(edge).toContain('status === "EXPIRED"');
    expect(edge).toContain('"admin_settle_monthly_manually"');
    // Cancelamento vem antes da RPC de baixa.
    expect(edge.indexOf("cancelWooviCharge(invoice)")).toBeLessThan(
      edge.indexOf('"admin_settle_monthly_manually"'),
    );
  });

  it("RPC grava marcador de liquidação, payout e recusa duplo clique", () => {
    expect(migration).toContain("'monthly_settlement_applied_at', v_settled_at");
    expect(migration).toContain("INSERT INTO public.payout_history");
    expect(migration).toContain("mensalidade já baixada neste ciclo");
    expect(migration).toContain("is_platform_admin(_admin_user_id)");
    expect(migration).toContain(
      "GRANT EXECUTE ON FUNCTION public.admin_settle_monthly_manually(uuid, uuid, numeric, jsonb) TO service_role",
    );
  });

  it("edge registrada com verify_jwt ligado", () => {
    expect(config).toContain("[functions.admin-manual-monthly-settlement]\nverify_jwt = true");
  });
});

describe("webhook depois da baixa manual vira crédito uma vez só", () => {
  it("settle credita billing_credit_cents com marcador anti-replay", () => {
    expect(migration).toContain("duplicate_credit_applied_at");
    expect(migration).toContain("billing_credit_cents = COALESCE(sp.billing_credit_cents, 0) + round(v_tx.amount * 100)::integer");
    expect(migration).toContain("credited_amount numeric");
  });

  it("webhook sinaliza o crédito no retorno", () => {
    expect(webhook).toContain("duplicate_credit: credited");
  });
});
