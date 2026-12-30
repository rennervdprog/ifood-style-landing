import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import TrialCountdownBanner, { trialBannerState } from "../TrialCountdownBanner";
import type { StorePlanFeatures } from "@/hooks/useStorePlan";

// Trial de 7 dias do Somente PDV (aprovado em 15/12/2026): contagem no
// painel — calmo com mais de 2 dias, botão Pix faltando 2 dias ou menos,
// banner escuro no último dia. Fora do pdv_only ou sem trial ativo, nada.

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: vi.fn(async () => ({ data: { session: { user: {} } } })) },
    functions: { invoke: vi.fn(async () => ({ data: null, error: null })) },
    from: vi.fn(() => ({
      select: () => ({
        eq: () => ({ single: vi.fn(async () => ({ data: { status: "pending" } })) }),
      }),
    })),
  },
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString();

function makePlan(overrides: Partial<StorePlanFeatures>): StorePlanFeatures {
  return {
    planType: "pdv_only",
    trialEndsAt: inDays(5),
    isInTrial: true,
    trialDaysLeft: 5,
    monthlyFee: 120,
    ...overrides,
  } as StorePlanFeatures;
}

function renderBanner(plan: StorePlanFeatures) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <TrialCountdownBanner storePlan={plan} storeId="store-1" />
    </QueryClientProvider>,
  );
}

describe("trialBannerState", () => {
  it("mais de 2 dias = calmo; 2 dias = ending; hoje = último dia", () => {
    expect(trialBannerState(makePlan({ trialEndsAt: inDays(5), trialDaysLeft: 5 }))).toBe("calm");
    expect(trialBannerState(makePlan({ trialEndsAt: inDays(2), trialDaysLeft: 2 }))).toBe("ending");
    const laterToday = new Date();
    laterToday.setHours(23, 0, 0, 0);
    if (laterToday > new Date()) {
      expect(
        trialBannerState(makePlan({ trialEndsAt: laterToday.toISOString(), trialDaysLeft: 1 })),
      ).toBe("last_day");
    }
  });

  it("fora do Somente PDV ou sem trial ativo = sem banner", () => {
    expect(trialBannerState(makePlan({ planType: "fixed" }))).toBeNull();
    expect(trialBannerState(makePlan({ trialEndsAt: null, isInTrial: false, trialDaysLeft: 0 }))).toBe("pending_subscription");
    // Correção pós-teste PR 3: vencido vira aviso, não some.
    expect(
      trialBannerState(makePlan({ trialEndsAt: inDays(-1), isInTrial: false, trialDaysLeft: 0 })),
    ).toBe("expired");
    // Relógio manda mesmo com isInTrial velho no cache.
    expect(
      trialBannerState(makePlan({ trialEndsAt: inDays(-1), isInTrial: true, trialDaysLeft: 1 })),
    ).toBe("expired");
  });
});

describe("TrialCountdownBanner — render", () => {
  it("faltam 5 dias: sem banner grande (selo discreto na topbar)", () => {
    const { container } = renderBanner(makePlan({ trialEndsAt: inDays(5), trialDaysLeft: 5 }));
    expect(container.firstChild).toBeNull();
  });

  it("faltam 2 dias: banner com botão Assinar por Pix", () => {
    renderBanner(makePlan({ trialEndsAt: inDays(2), trialDaysLeft: 2 }));
    expect(screen.getByText(/Teste grátis até \d{2}\/\d{2}\/\d{4}, faltam 2 dias/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Assinar por Pix/ })).toBeTruthy();
  });

  it("vencido com turno aberto: avisa e diz que este caixa fecha normal", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TrialCountdownBanner
          storePlan={makePlan({ trialEndsAt: inDays(-1), isInTrial: false, trialDaysLeft: 0 })}
          storeId="store-1"
          openShift
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Seu teste grátis terminou/)).toBeTruthy();
    expect(screen.getByText(/pode terminar e fechar normalmente/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Assinar por Pix/ })).toBeTruthy();
  });

  it("plano Essencial em trial não mostra o banner do PDV", () => {
    const { container } = renderBanner(makePlan({ planType: "fixed" }));
    expect(container.firstChild).toBeNull();
  });
});
