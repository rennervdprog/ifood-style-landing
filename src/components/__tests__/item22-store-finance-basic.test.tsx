import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import StoreFinanceBasic from "../StoreFinanceBasic";

// Item 22 (06/12/2026) — o financeiro do lojista descontava R$ 1,00 por
// pedido Pix da receita líquida (0 || 1) e rotulava R$ 1,99. Estes testes
// montam o componente real (Supabase mockado; useStorePlan mockado com
// override de R$ 1,99, como as 9 lojas com override) e fixam que:
//  - 2 pedidos Pix (R$ 100 + R$ 10 de entrega cada) dão receita líquida
//    R$ 218,02 (220,00 − 2 × R$ 0,99 de split), não R$ 214,04;
//  - a linha vermelha "Taxa operacional PIX" sumiu e o card do Pix diz
//    que o Pix é 100% da loja, sem taxa.

// jsdom não tem ResizeObserver (o Recharts da tela usa) — stub de ambiente.
if (typeof globalThis.ResizeObserver === "undefined") {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverStub;
}

const todayIso = new Date().toISOString();

const ORDERS = [
  { id: "ordem-000001", subtotal: 100, total_price: 110, delivery_fee: 10, app_fee: 0, payment_method: "pix", status: "entregue", created_at: todayIso },
  { id: "ordem-000002", subtotal: 100, total_price: 110, delivery_fee: 10, app_fee: 0, payment_method: "pix", status: "entregue", created_at: todayIso },
];

const TABLE_ROWS: Record<string, unknown> = {
  store_balances: { repasse_pendente: 0, comissao_pendente: 0 },
  store_plans: { plan_type: "fixed", pdv_commission_pending: 0 },
  financial_transactions: [],
  orders: ORDERS,
};

function makeBuilder(rows: unknown) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "or", "order", "limit", "in", "neq", "gte", "lte", "not"]) {
    b[m] = () => b;
  }
  b.maybeSingle = async () => ({
    data: Array.isArray(rows) ? (rows[0] ?? null) : rows,
    error: null,
  });
  b.then = (
    res: (v: { data: unknown; error: null }) => unknown,
    rej?: (e: unknown) => unknown,
  ) => Promise.resolve({ data: rows, error: null }).then(res, rej);
  return b;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => makeBuilder(TABLE_ROWS[table] ?? []),
    auth: { getSession: async () => ({ data: { session: null } }) },
  },
}));

vi.mock("@/hooks/useStorePlan", () => ({
  useStorePlan: () => ({
    planType: "fixed",
    monthlyFee: 89.9,
    commissionRate: 0,
    isFixedPlan: true,
    pixOperationalFee: 1.99,
    platformDeliverySplit: 0.99,
    isInTrial: false,
    trialDaysLeft: 0,
    isLoading: false,
  }),
}));

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("StoreFinanceBasic (item 22)", () => {
  it("receita líquida sem o desconto fantasma do Pix", async () => {
    renderWithQuery(<StoreFinanceBasic storeId="loja-1" storeName="Loja Teste" hideHistory />);
    const label = await screen.findByText("Receita líquida estimada");
    expect(label.closest("div.flex")).toHaveTextContent("R$ 218,02");
    // O fantasma: 220,00 − 2 × 1,99 (rótulo) ou − 2 × 1,00 (calculado).
    expect(screen.queryByText(/214,04/)).not.toBeInTheDocument();
    expect(screen.queryByText("Taxa operacional PIX")).not.toBeInTheDocument();
    expect(screen.queryByText(/pedido PIX/)).not.toBeInTheDocument();
  });

  it("card do Pix diz que é Pix Direto, 100% da loja, sem taxa", async () => {
    renderWithQuery(<StoreFinanceBasic storeId="loja-1" storeName="Loja Teste" hideHistory />);
    expect(
      await screen.findByText(/2 pedidos via Pix Direto\. O Pix é 100% da loja, sem taxa\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/em pedidos recebidos direto pela loja/)).toBeInTheDocument();
  });
});
