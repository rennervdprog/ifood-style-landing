import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import FinancialStatement from "@/components/FinancialStatement";
import { FINANCE_COPY } from "@/lib/financeCommunication";

// A10 (Fase 2, item 2.9) — "PIX online" é termo morto (correção do Renner,
// 25/11: Pix online não existe mais; o termo certo é Pix Direto). O extrato
// exibia "Repasse de venda PIX online" e "Taxas de vendas pagas fora do
// PIX online". Item 22 (06/12): os rótulos passam a "Repasse de venda via Pix"
// e "Taxas de vendas recebidas direto pela loja". Este teste monta o extrato
// real (Supabase mockado com um repasse e uma taxa de venda recebida direto
// pela loja) e fixa os rótulos renderizados — e que "PIX online" não aparece
// em lugar nenhum.
//
// Padrão de mock copiado de src/components/__tests__/RepasseHistory.test.tsx
// (builder encadeável + thenable, mesma tabela por nome).

// Datas relativas: o extrato abre em "Últimos 30 dias"; fixture com data
// fixa sai da janela e o teste quebra sozinho 30 dias depois (foi o que
// aconteceu em 20/12/2026 com a fixture de 20/11).
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

const TABLE_ROWS: Record<string, unknown> = {
  financial_transactions: [
    {
      id: "tx-repasse",
      reference_code: "REP-001",
      amount: 120.5,
      status: "paid",
      transaction_kind: "store_payout",
      created_at: daysAgo(2),
      settled_at: null,
      provider: null,
      metadata: null,
    },
    {
      id: "tx-taxa",
      reference_code: "FEE-001",
      amount: 0.99,
      status: "paid",
      transaction_kind: "physical_fee",
      created_at: daysAgo(1),
      settled_at: null,
      provider: null,
      metadata: null,
    },
  ],
  orders: [],
};

function makeBuilder(rows: unknown) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "or", "order", "limit", "in", "neq", "gte", "lte"]) {
    b[m] = () => b;
  }
  b.then = (
    res: (v: { data: unknown; error: null }) => unknown,
    rej?: (e: unknown) => unknown,
  ) => Promise.resolve({ data: rows, error: null }).then(res, rej);
  return b;
}

vi.mock("@/integrations/supabase/client", () => ({
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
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

describe("A10 — rótulos do extrato usam Pix Direto, não 'PIX online'", () => {
  it("renderiza 'Repasse de venda via Pix' e 'Taxas de vendas recebidas direto pela loja'", async () => {
    renderWithQuery(<FinancialStatement storeId="demo-store" storeName="Demo" />);

    // O rótulo aparece 2× (linha da tabela desktop + card mobile, ambos
    // renderizados no jsdom); o que importa é o texto, não a contagem.
    const repasses = await screen.findAllByText("Repasse de venda via Pix");
    expect(repasses.length).toBeGreaterThanOrEqual(1);
    const taxas = await screen.findAllByText("Taxas de vendas recebidas direto pela loja");
    expect(taxas.length).toBeGreaterThanOrEqual(1);
  });

  it("nenhum 'PIX online' aparece no extrato renderizado", async () => {
    renderWithQuery(<FinancialStatement storeId="demo-store" storeName="Demo" />);
    await screen.findAllByText("Repasse de venda via Pix");
    expect(screen.queryByText(/PIX online/)).toBeNull();
  });

  it("FINANCE_COPY.physicalSalesLabel (vocabulário do financeiro) também é Pix Direto", () => {
    expect(FINANCE_COPY.physicalSalesLabel).toBe("Taxas de vendas recebidas direto pela loja");
    expect(FINANCE_COPY.physicalSalesLabel).not.toContain("PIX online");
  });
});
