/**
 * Teste-guarda do furo pós-trial no servidor (auditoria itens 5–6,
 * 19/12/2026), absorvido no PR #994.
 *
 * Ensaio com rollback provou: trial vencido há 1h + next_billing_date
 * futuro (+23d, default de cadastro) + sem caixa aberto LIBERAVA
 * venda/abertura via API, porque pdv_assert_store_can_sell tratava
 * next_billing_date futuro como "pagante vigente" sem exigir
 * last_billed_at. A tela bloqueava; o servidor, não (~23 dias).
 *
 * Correção (migration 20261219235000, arquivo, NÃO aplicada):
 * ramo pagante vigente exige last_billed_at IS NOT NULL e
 * register_as_lojista grava next_billing_date = NULL até o primeiro
 * pagamento. A prova comportamental é o ensaio com rollback no
 * banco; aqui travamos a migration para não regredir em silêncio.
 * Conflitos aguardando decisão do Renner ficam fora: caixa aberto
 * antes do vencimento, um documento/uma loja e cron de cobrança.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPlanBillingDisplay } from "@/lib/planBillingDisplay";

const sql = readFileSync(
  join(
    process.cwd(),
    "supabase",
    "migrations",
    "20261219235000_pdv_teto_bloqueio_pin_abertura.sql",
  ),
  "utf8",
);
const code = sql
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n")
  .toLowerCase();

const assertFn = code.slice(
  code.indexOf("create or replace function public.pdv_assert_store_can_sell"),
  code.indexOf("create or replace function public.register_as_lojista"),
);
const registerFn = code.slice(
  code.indexOf("create or replace function public.register_as_lojista"),
);

describe("pdv_assert_store_can_sell — pós-trial sem pagamento bloqueia", () => {
  it("trial vencido + next_billing futuro + sem last_billed_at NÃO libera pelo ramo pagante", () => {
    // O ramo pagante vigente exige pagamento confirmado…
    expect(assertFn).toContain(
      "if v_last_billed is not null\n     and v_next_billing is not null and v_next_billing > now() then",
    );
    // …e o furo antigo (data futura sozinha liberando) não volta.
    expect(assertFn).not.toContain(
      "if v_next_billing is not null and v_next_billing > now() then",
    );
    // Sem ramo que libere, cai no bloqueio final.
    expect(assertFn).toContain(
      "raise exception 'trial_expired: período de teste encerrado",
    );
  });

  it("pagante com last_billed_at e next_billing futuro libera", () => {
    const pagante = assertFn.indexOf("v_last_billed is not null");
    const bloqueio = assertFn.indexOf("período de teste encerrado");
    expect(pagante).toBeGreaterThan(-1);
    expect(pagante).toBeLessThan(bloqueio);
    // A liquidação grava last_billed_at + next_billing_date juntos
    // (20261210170000), então quem pagou sempre tem os dois.
  });

  it("assinatura pendente (pdv_only sem trial e sem pagamento) bloqueia", () => {
    expect(assertFn).toContain(
      "if v_plan_type = 'pdv_only' and v_trial_ends_at is null and v_last_billed is null then",
    );
    expect(assertFn).toContain(
      "raise exception 'trial_expired: assinatura pendente; assine por pix para liberar o pdv'",
    );
    // Pendente é conferida antes do ramo "trial vigente ou sem trial".
    expect(assertFn.indexOf("assinatura pendente")).toBeLessThan(
      assertFn.indexOf("if v_trial_ends_at is null or v_trial_ends_at >= now() then"),
    );
  });

  it("conflito aguardando decisão intacto: caixa aberto antes do vencimento não muda", () => {
    expect(assertFn).toContain(
      "opened_at <= greatest(v_trial_ends_at, coalesce(v_next_billing, v_trial_ends_at))",
    );
  });
});

describe("register_as_lojista — next_billing_date nasce NULL", () => {
  it("INSERT grava NULL até o primeiro pagamento", () => {
    expect(registerFn).toContain("trial_ends_at, next_billing_date,");
    expect(registerFn).toContain("_trial_ends_at,\n    null,");
  });

  it("re-cadastro zera a data de quem nunca pagou e preserva a de quem já pagou", () => {
    expect(registerFn).toContain(
      "next_billing_date = case\n      when public.store_plans.last_billed_at is null then null\n      else public.store_plans.next_billing_date\n    end,",
    );
  });

  it("demais comportamentos preservados: anti-abuso, documento duplicado, permissões", () => {
    expect(registerFn).toContain("_document_used_trial_before");
    expect(registerFn).toContain("stores_cnpj_cpf_unique_idx");
    expect(registerFn).toContain(
      "grant execute on function public.register_as_lojista(text, text, text, public.store_category, text, text, text, text, text, boolean) to anon, authenticated, service_role",
    );
  });
});

describe("exibição continua coerente com next_billing_date NULL", () => {
  const now = new Date("2026-12-19T22:00:00-03:00");
  const day = 24 * 60 * 60 * 1000;

  it("trial vencido sem pagamento é assinatura pendente, mesmo com data futura crua", () => {
    const d = getPlanBillingDisplay({
      trialEndsAt: new Date(now.getTime() - day).toISOString(),
      nextBillingDate: new Date(now.getTime() + 23 * day).toISOString(),
      monthlyFee: 120,
      planType: "pdv_only",
      lastBilledAt: null,
      now,
    });
    expect(d.state).toBe("pending_subscription");
    expect(d.accessState).toBe("trial_expirado");
    expect(d.nextBillingDate).toBeNull();
  });

  it("pagante com last_billed_at exibe próxima cobrança; NULL não quebra", () => {
    const pago = getPlanBillingDisplay({
      trialEndsAt: new Date(now.getTime() - day).toISOString(),
      nextBillingDate: new Date(now.getTime() + 23 * day).toISOString(),
      monthlyFee: 120,
      planType: "pdv_only",
      lastBilledAt: new Date(now.getTime() - 7 * day).toISOString(),
      now,
    });
    expect(pago.state).toBe("active");
    const semData = getPlanBillingDisplay({
      trialEndsAt: null,
      nextBillingDate: null,
      monthlyFee: 120,
      planType: "pdv_only",
      lastBilledAt: null,
      now,
    });
    expect(semData.state).toBe("pending_subscription");
    expect(semData.headline).toContain("Assinatura pendente");
  });
});
