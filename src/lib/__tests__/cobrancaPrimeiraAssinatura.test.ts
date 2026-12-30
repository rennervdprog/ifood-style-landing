/**
 * Primeira assinatura do Somente PDV sem cobrança automática
 * (análise crítica 24/12/2026, item C3; Termos 7.0, seção 4).
 *
 * Regra: trial de 7 dias sem cartão e sem cobrança automática. Quem
 * nunca pagou/assinou NÃO recebe Pix do cron monthly-billing (nem o
 * proporcional de R$ 23,23); a primeira assinatura é só o clique
 * "Assinar por Pix" (subscribe-plan-payment), no valor cheio. Quem
 * já pagou renova normal pelo cron. Trial vencido bloqueia sem dever.
 *
 * As edges são self-contained e não rodam no Vitest: aqui travamos o
 * fonte (mesmo padrão dos testes de migration) e o comportamento das
 * funções puras de exibição/banner.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { trialBannerState } from "@/components/TrialCountdownBanner";
import { getPlanBillingDisplay } from "@/lib/planBillingDisplay";
import type { StorePlanFeatures } from "@/hooks/useStorePlan";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: vi.fn(async () => ({ data: { session: null } })) },
    functions: { invoke: vi.fn(async () => ({ data: null, error: null })) },
    from: vi.fn(() => ({
      select: () => ({ eq: () => ({ single: vi.fn(async () => ({ data: null })) }) }),
    })),
  },
}));

const read = (...parts: string[]) =>
  readFileSync(join(process.cwd(), ...parts), "utf8");

const monthlyBilling = read("supabase", "functions", "monthly-billing", "index.ts");
const subscribe = read("supabase", "functions", "subscribe-plan-payment", "index.ts");
const migration = read(
  "supabase",
  "migrations",
  "20261224183000_cobranca_primeira_assinatura_sem_cron.sql",
);
const aReceber = read("src", "pages", "super-admin", "tabs", "AReceberTab.tsx");
const aReceberTeste = read("src", "pages", "super-admin", "tabs", "AReceberTabTeste.tsx");

describe("monthly-billing — cron nunca cobra quem nunca assinou", () => {
  it("gate pdv_only sem pagamento pula sem gerar Pix (skipped_never_subscribed)", () => {
    expect(monthlyBilling).toContain('plan.plan_type === "pdv_only"');
    expect(monthlyBilling).toContain("!(plan as any).last_billed_at");
    expect(monthlyBilling).toContain('"skipped_never_subscribed"');
    expect(monthlyBilling).toContain('"would_skip_never_subscribed"');
  });

  it("gate roda antes da reserva atômica e do dedupe (não cancela o Pix do clique)", () => {
    const gate = monthlyBilling.indexOf("skipped_never_subscribed");
    const lock = monthlyBilling.indexOf("Reserva atômica");
    expect(gate).toBeGreaterThan(-1);
    expect(lock).toBeGreaterThan(gate);
  });

  it("pagante por baixa manual antiga (mensalidade paga, sem last_billed_at) renova", () => {
    expect(monthlyBilling).toContain('.eq("status", "paid")');
    expect(monthlyBilling).toContain(
      '.or("reference_code.like.#MENS-*,reference_code.like.#ASSIN-*")',
    );
  });

  it("sem proração da mensalidade pdv_only: primeira e renovação são cheias", () => {
    expect(monthlyBilling).not.toContain("proporcional 1º mês");
    expect(monthlyBilling).not.toContain("prorate(planMonthly");
    expect(monthlyBilling).not.toContain("pdvOnlyFirst");
  });

  it("erro de insert da fatura não é ignorado (Pix sem linha = pagamento órfão)", () => {
    expect(monthlyBilling).toContain("txInsertError");
    expect(monthlyBilling).toContain("creditTxError");
  });
});

describe("subscribe-plan-payment — primeira assinatura só pelo clique, valor cheio", () => {
  it("assinar antes do fim do trial não é mais recusado", () => {
    expect(subscribe).not.toContain("Seu período de teste ainda está ativo");
  });

  it("dedupe enxerga #MENS e #ASSIN pendentes (não cria a segunda cobrança)", () => {
    expect(subscribe).toContain(
      '.or("reference_code.like.#MENS-*,reference_code.like.#ASSIN-*")',
    );
    expect(subscribe).not.toContain('.like("reference_code", "#ASSIN-%")');
  });

  it("Pix expirado é cancelado e reemitido; quem nunca pagou paga o valor cheio", () => {
    expect(subscribe).toContain("pix expirado sem pagamento");
    expect(subscribe).toContain(
      "const amount = hasPaidBefore ? Math.max(monthlyFee, expiredMensAmount) : monthlyFee;",
    );
  });

  it("pagante em dia não assina de novo no mesmo ciclo", () => {
    expect(subscribe).toContain("Sua assinatura já está ativa");
  });

  it("rótulo do Somente PDV e erro de insert tratados", () => {
    expect(subscribe).toContain('"Plano Somente PDV"');
    expect(subscribe).toContain("insertError");
    expect(subscribe).toContain("first_subscription: !hasPaidBefore");
  });
});

describe("migration — liquidação e duplicidade", () => {
  it("mês conta do maior entre liquidação e fim do trial (antecipado não perde dias)", () => {
    expect(migration).toContain(
      "GREATEST(v_settled_at, COALESCE(v_trial_ends_at, v_settled_at)) + interval '1 month'",
    );
  });

  it("flag da primeira cobrança é fato do pagamento e duplicada irmã é cancelada", () => {
    expect(migration).toContain("pdv_only_first_charge_done = true");
    expect(migration).toContain("duplicada do mesmo ciclo; mensalidade baixada na ");
  });

  it("índice único parcial: uma mensalidade pendente por loja", () => {
    expect(migration).toContain(
      "CREATE UNIQUE INDEX IF NOT EXISTS financial_transactions_one_pending_monthly_per_store",
    );
    expect(migration).toContain("WHERE status = 'pending'");
  });
});

describe("baixa manual do super admin também é pagamento", () => {
  it("AReceber e AReceberTeste baixam mensalidade pela edge segura, sem update direto", () => {
    expect(aReceber).toContain('"admin-manual-monthly-settlement"');
    expect(aReceberTeste).toContain('"admin-manual-monthly-settlement"');
    expect(aReceber).not.toContain("manual_settlement:");
    expect(aReceberTeste).not.toContain("manual_settlement:");
  });
});

describe("banner/exibição — quem já assinou não é chamado a assinar de novo", () => {
  const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString();
  const plan = (overrides: Partial<StorePlanFeatures>) =>
    ({
      planType: "pdv_only",
      trialEndsAt: inDays(2),
      isInTrial: true,
      trialDaysLeft: 2,
      monthlyFee: 120,
      lastBilledAt: null,
      ...overrides,
    }) as StorePlanFeatures;

  it("trial acabando sem pagamento oferece o botão; já pago, não", () => {
    expect(trialBannerState(plan({}))).toBe("ending");
    expect(trialBannerState(plan({ lastBilledAt: inDays(0) }))).toBeNull();
  });

  it("pagou antecipado no trial: exibição é assinatura ativa, não teste grátis", () => {
    const now = new Date();
    const d = getPlanBillingDisplay({
      trialEndsAt: inDays(2),
      nextBillingDate: inDays(32),
      monthlyFee: 120,
      planType: "pdv_only",
      lastBilledAt: now.toISOString(),
      now,
    });
    expect(d.state).toBe("active");
    expect(d.accessState).toBe("assinatura_ativa");
  });
});
