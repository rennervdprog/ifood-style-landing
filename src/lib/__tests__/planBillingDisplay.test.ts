import { describe, it, expect } from "vitest";
import { getPlanBillingDisplay } from "@/lib/planBillingDisplay";

// Item 5 (8 pontos): trial de 7 dias do Somente PDV não pode ser exibido
// como assinatura de 30 dias. Mesmo com next_billing_date gravado ~30 dias
// à frente, durante o teste a exibição é o fim do teste + dias restantes.

const NOW = new Date("2026-12-18T12:00:00-03:00");
const inDays = (n: number) => new Date(NOW.getTime() + n * 86400000).toISOString();

describe("getPlanBillingDisplay — trial × assinatura", () => {
  it("em teste: mostra fim do teste e dias restantes, ignora next_billing_date de +30d", () => {
    const d = getPlanBillingDisplay({
      trialEndsAt: inDays(5),
      nextBillingDate: inDays(30),
      monthlyFee: 120,
      now: NOW,
    });
    expect(d.state).toBe("trial");
    expect(d.trialDaysLeft).toBe(5);
    expect(d.nextBillingDate).toBeNull();
    expect(d.headline).toMatch(/^Teste grátis até \d{2}\/\d{2}\/\d{4}, faltam 5 dias\. Depois, R\$\s?120,00\/mês\.$/);
  });

  it("último dia do teste: 'falta 1 dia' (singular)", () => {
    const d = getPlanBillingDisplay({
      trialEndsAt: inDays(1),
      nextBillingDate: inDays(30),
      monthlyFee: 120,
      now: NOW,
    });
    expect(d.state).toBe("trial");
    expect(d.trialDaysLeft).toBe(1);
    expect(d.headline).toMatch(/, falta 1 dia\./);
  });

  it("assinatura ativa (trial vencido): próxima cobrança com data e valor", () => {
    const d = getPlanBillingDisplay({
      trialEndsAt: inDays(-2),
      nextBillingDate: inDays(28),
      monthlyFee: 120,
      now: NOW,
    });
    expect(d.state).toBe("active");
    expect(d.nextBillingDate).toBe(inDays(28));
    expect(d.headline).toMatch(/^Próxima cobrança em \d{2}\/\d{2}: R\$\s?120,00$/);
  });

  it("pdv_only sem trial e sem pagamento: assinatura pendente, sem próxima cobrança de 30d", () => {
    const d = getPlanBillingDisplay({
      trialEndsAt: null,
      nextBillingDate: inDays(30),
      monthlyFee: 120,
      planType: "pdv_only",
      lastBilledAt: null,
      now: NOW,
    });
    expect(d.state).toBe("pending_subscription");
    expect(d.nextBillingDate).toBeNull();
    expect(d.headline).toMatch(/Assinatura pendente/);
  });

  it("pdv_only que já pagou: assinatura ativa com próxima cobrança", () => {
    const d = getPlanBillingDisplay({
      trialEndsAt: null,
      nextBillingDate: inDays(30),
      monthlyFee: 120,
      planType: "pdv_only",
      lastBilledAt: inDays(-1),
      now: NOW,
    });
    expect(d.state).toBe("active");
    expect(d.nextBillingDate).toBe(inDays(30));
  });

  it("sem trial e sem data de cobrança: não inventa data", () => {
    const d = getPlanBillingDisplay({
      trialEndsAt: null,
      nextBillingDate: null,
      monthlyFee: 120,
      now: NOW,
    });
    expect(d.state).toBe("active");
    expect(d.nextBillingDate).toBeNull();
    expect(d.headline).toMatch(/Mensalidade de R\$\s?120,00/);
  });
});

describe("accessState — fonte única (P0)", () => {
  it("trial vigente, expirado, aguardando, ativa e cancelada", async () => {
    const { getPlanBillingDisplay, trialEndExplanation } = await import("@/lib/planBillingDisplay");
    expect(getPlanBillingDisplay({ trialEndsAt: inDays(3), monthlyFee: 120, planType: "pdv_only", now: NOW }).accessState).toBe("trial_ativo");
    expect(getPlanBillingDisplay({ trialEndsAt: inDays(-1), monthlyFee: 120, planType: "pdv_only", lastBilledAt: null, now: NOW }).accessState).toBe("trial_expirado");
    expect(getPlanBillingDisplay({ trialEndsAt: null, monthlyFee: 120, planType: "pdv_only", lastBilledAt: null, now: NOW }).accessState).toBe("aguardando_pagamento");
    expect(getPlanBillingDisplay({ trialEndsAt: null, monthlyFee: 120, planType: "pdv_only", lastBilledAt: inDays(-1), nextBillingDate: inDays(29), now: NOW }).accessState).toBe("assinatura_ativa");
    expect(getPlanBillingDisplay({ trialEndsAt: null, monthlyFee: 120, isActive: false, now: NOW }).accessState).toBe("assinatura_cancelada");
    expect(trialEndExplanation("2026-12-25T15:07:00-03:00", 120)).toMatch(/Nada é cobrado automaticamente/);
    expect(trialEndExplanation("2026-12-25T15:07:00-03:00", 120)).toMatch(/25\/12\/2026/);
  });
});
