import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import RecebidoNoMesCard from "../RecebidoNoMesCard";
import FinanceResult from "../FinanceResult";

// Item 22 (06/12/2026) — a taxa operacional de R$ 1,99 por pedido Pix foi
// extinta: nenhum Pix é cobrado de verdade. Estes testes montam os
// componentes reais com o Supabase mockado e fixam que:
//  - o dashboard mostra o líquido SEM o desconto fantasma (2 pedidos Pix
//    de R$ 100,00 -> R$ 200,00, não R$ 196,02);
//  - o DRE não desconta a taxa e rotula a base do número;
//  - nenhum dos dois exibe "1,99" em lugar nenhum.
// Mesmo padrão de mock do RepasseHistory.test.tsx.

const todayIso = new Date().toISOString();

const ORDERS_PIX = [
  { id: "o1", subtotal: 100, total_price: 100, delivery_fee: 0, payment_method: "pix", status: "entregue", created_at: todayIso },
  { id: "o2", subtotal: 100, total_price: 100, delivery_fee: 0, payment_method: "pix", status: "entregue", created_at: todayIso },
];

const TABLE_ROWS: Record<string, unknown> = {
  orders: ORDERS_PIX,
  store_plans: {
    plan_type: "fixed", commission_rate: 0, platform_delivery_split_override: null,
    monthly_fee: 89.9, next_billing_date: null, last_billed_at: null, pdv_commission_pending: 0,
  },
  admin_settings: { value: { platform_split: 0.99 } },
  stores_public: { platform_split_effective: 0.99 },
  store_costs: [],
  store_weekly_summaries: null,
  store_balances: null,
  financial_transactions: [],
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
  b.single = async () => ({
    data: Array.isArray(rows) ? rows[0] : rows,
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
    auth: {
      getSession: async () => ({ data: { session: null } }),
    },
  },
}));

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("RecebidoNoMesCard (item 22)", () => {
  it("não desconta a taxa PIX extinta: 2 pedidos Pix de R$ 100 mostram R$ 200,00", async () => {
    renderWithQuery(<RecebidoNoMesCard storeId="loja-1" />);
    expect(await screen.findByText("Recebido no mês (líquido)")).toBeInTheDocument();
    // findByText: o valor só aparece quando a query resolve (antes disso
    // o card mostra skeleton — o rótulo acima é estático e não prova nada).
    expect(await screen.findByText("R$ 200,00")).toBeInTheDocument();
    expect(screen.getByText(/2 pedidos entregues/)).toBeInTheDocument();
    // O fantasma: 2 × R$ 1,99 = R$ 3,98 a menos (R$ 196,02).
    expect(screen.queryByText(/196,02/)).not.toBeInTheDocument();
    expect(screen.queryByText(/1,99/)).not.toBeInTheDocument();
  });
});

describe("FinanceResult — DRE (item 22)", () => {
  it("não desconta a taxa PIX extinta e rotula a base", async () => {
    renderWithQuery(<FinanceResult storeId="loja-1" storeName="Loja Teste" />);
    expect(await screen.findByText(/Resultado do período — DRE simplificado/)).toBeInTheDocument();
    // "Vendeu" = R$ 200,00 (2 pedidos de R$ 100) — findByText porque a
    // linha só aparece quando a query de pedidos resolve (antes, spinner).
    expect(await screen.findByText("R$ 200,00")).toBeInTheDocument();
    // Taxas da plataforma: sem entrega com taxa, sem comissão e sem Pix.
    const label = screen.getByText(/Taxas da plataforma ItaSuper/);
    expect(label.closest("div.flex")).toHaveTextContent("R$ 0,00");
    expect(screen.getByText(/R\$ 0,99 por entrega/)).toBeInTheDocument();
    expect(screen.queryByText(/1,99/)).not.toBeInTheDocument();
    expect(screen.getByText(/Base: pedidos válidos do período/)).toBeInTheDocument();
  });
});
