import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AdminPlanManager from "../AdminPlanManager";
import { CommissionSummary } from "../FinanceChartsCore";
import RepasseSection from "@/pages/admin/sections/RepasseSection";

// Item 22 (06/12/2026) — controle "Taxa PIX personalizada" removido do
// admin; card "Comissões a Repassar" e seção de repasse sem a taxa morta.
// O mock do Supabase segue o padrão do AdminPlanManagerTeste.test.tsx.
// A loja de teste tem override de R$ 1,99 no cadastro (como as 9 lojas
// reais) — o controle não pode mais aparecer nem mudar esse valor.

const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString();

const TEMPLATES = [
  {
    plan_key: "fixed",
    label: "Essencial",
    monthly_fee: 89.9,
    commission_rate: 0,
    description: "Mensalidade fixa",
    features: ["Cardápio digital"],
    sort_order: 2,
  },
];

const STORES = [
  { id: "fixa", name: "Loja Fixa", status: "ativo", address_city: "Araruama", is_test: false },
];

const PLANS = [
  {
    store_id: "fixa", plan_type: "fixed", monthly_fee: 89.9, commission_rate: 0,
    next_billing_date: day(7), last_billed_at: null, trial_ends_at: null,
    started_at: day(-30), is_active: true, essencial_lifetime_free: false,
    pdv_enabled: true, pdv_commission_rate: 0, pdv_commission_pending: 0,
    pdv_fixed_fee_per_sale: 1,
    pix_operational_fee_override: 1.99,
    platform_delivery_split_override: null,
  },
];

const mockData = (table: string) => {
  if (table === "plan_templates") return TEMPLATES;
  if (table === "stores") return STORES;
  if (table === "store_plans") return PLANS;
  if (table === "plan_change_requests") return [];
  if (table === "store_addons") return [];
  if (table === "store_balances") return { repasse_pendente: 0, comissao_pendente: 0 };
  if (table === "financial_transactions") return [];
  return [];
};

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        or: () => chain,
        order: () => chain,
        limit: () => chain,
        gte: () => chain,
        lte: () => chain,
        in: () => chain,
        not: () => chain,
        update: () => chain,
        insert: () => Promise.resolve({ data: null, error: null }),
        maybeSingle: () =>
          Promise.resolve({
            data: Array.isArray(mockData(table)) ? (mockData(table) as any[])[0] ?? null : mockData(table),
            error: null,
          }),
      };
      chain.then = (resolve: any, reject: any) =>
        Promise.resolve({ data: mockData(table), error: null }).then(resolve, reject);
      return chain;
    },
    functions: { invoke: vi.fn().mockResolvedValue({ data: {}, error: null }) },
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null } }) },
  },
}));

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("AdminPlanManager — controle de taxa PIX removido (item 22)", () => {
  it("não mostra 'PIX Online' no card do plano híbrido", async () => {
    renderWithQuery(<AdminPlanManager />);
    expect(await screen.findByText("Receita Mensal")).toBeInTheDocument();
    // Sem template híbrido no mock, o card usa o fallback — que antes
    // listava "PIX Online".
    expect(screen.queryByText("PIX Online")).not.toBeInTheDocument();
  });

  it("editor VIP não tem o controle de taxa PIX, mas mantém o de entrega", async () => {
    const user = userEvent.setup();
    renderWithQuery(<AdminPlanManager />);
    await screen.findByText("Loja Fixa");
    await user.click(screen.getByText("Loja Fixa"));
    expect(await screen.findByText("Alterar plano")).toBeInTheDocument();
    await user.click(screen.getByText("Configuração VIP"));
    expect(await screen.findByText("Taxa de entrega personalizada")).toBeInTheDocument();
    expect(screen.queryByText("Taxa PIX personalizada")).not.toBeInTheDocument();
    expect(screen.queryByText("Taxa PIX")).not.toBeInTheDocument();
    expect(screen.queryByText(/R\$ 1,99/)).not.toBeInTheDocument();
    // O resumo mantém a taxa de entrega.
    expect(screen.getByText("Taxa entrega")).toBeInTheDocument();
  });
});

describe("FinanceChartsCore — CommissionSummary (item 22)", () => {
  it("plano fixo mostra a taxa da plataforma, não a taxa PIX", () => {
    render(
      <CommissionSummary
        deliveryCommission={10}
        pdvCommission={5}
        pdvCommissionPending={0}
        planType="fixed"
        deliveryRate={6}
        pdvRate={0}
      />,
    );
    expect(screen.getByText("Taxa da plataforma R$ 0,99/entrega")).toBeInTheDocument();
    expect(screen.queryByText(/Taxa PIX/)).not.toBeInTheDocument();
    expect(screen.getByText("R$ 15,00")).toBeInTheDocument();
  });
});

describe("RepasseSection (item 22)", () => {
  it("explica o repasse só com R$ 0,99/entrega e mostra PIX grátis no fixo", async () => {
    renderWithQuery(
      <RepasseSection
        store={{ id: "s1", name: "Loja Fixa" }}
        storePlan={{
          planType: "fixed", isFixedPlan: true,
          pixOperationalFee: 1.99, platformDeliverySplit: 0.99, commissionRate: 0,
        }}
        setDashboardTab={() => {}}
        pendingTotal={0}
      />,
    );
    expect(await screen.findByText("Repasse")).toBeInTheDocument();
    expect(screen.getByText(/só junta a parte do ItaSuper\s+\(R\$ 0,99 por entrega\)/)).toBeInTheDocument();
    expect(screen.getByText("PIX Grátis")).toBeInTheDocument();
    expect(screen.queryByText(/1,99 por pedido em PIX/)).not.toBeInTheDocument();
  });
});
