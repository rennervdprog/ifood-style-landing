import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PdvFluxoCaixaCard from "@/pages/pdv/components/PdvFluxoCaixaCard";
import FluxoCaixaPanel from "@/components/finance/FluxoCaixaPanel";

// D11 (Fase 4, item 4.7) — dois "fluxos de caixa" homônimos com fontes
// disjuntas: PdvFluxoCaixaCard lê pdv_movements (caixa do balcão, mês
// corrente) e FluxoCaixaPanel lê financial_transactions (transações
// financeiras da plataforma, últimos 7/30/90 dias). Mesmo nome, universos
// diferentes, sem explicação. Este teste monta as duas telas reais
// (Supabase mockado) e fixa que cada uma explica a própria fonte no
// título e no subtítulo — e que os títulos não são mais iguais.
//
// Padrão de mock copiado de
// src/pages/pdv/components/__tests__/FinancialStatementLabels.test.tsx
// (builder encadeável + thenable, mesma tabela por nome).

const TABLE_ROWS: Record<string, unknown[]> = {
  pdv_movements: [
    // D3 (#861): a venda só conta com o pedido finalizado do balcão
    // (join orders) — fixture acompanha o formato que o banco devolve.
    { type: "sale", amount: 100, orders: { status: "finalizado", order_source: "pdv" } },
    { type: "sangria", amount: 20 },
    { type: "suprimento", amount: 10 },
  ],
  financial_transactions: [
    {
      id: "tx-in",
      amount: 200,
      type: "credit",
      created_at: new Date().toISOString(),
      description: "Cobrança recebida",
    },
    {
      id: "tx-out",
      amount: 50,
      type: "debit",
      created_at: new Date().toISOString(),
      description: "Pagamento",
    },
  ],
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

describe("D11 — os dois fluxos de caixa se distinguem pela fonte", () => {
  it("PDV: título 'Resultado do mês' + subtítulo das vendas do balcão", async () => {
    renderWithQuery(<PdvFluxoCaixaCard storeId="demo-store" />);

    expect(await screen.findByText("Resultado do mês")).toBeInTheDocument();
    expect(
      screen.getByText("Recebido em vendas no balcão. Troco, sangria e suprimento não entram aqui."),
    ).toBeInTheDocument();
    // O cartão continua somando os movimentos: 100 + 10 − 20 = 90.
    expect((await screen.findAllByText(/100,00/)).length).toBeGreaterThan(0);
  });

  it("PDV: o título não diz 'Financeiro'", async () => {
    renderWithQuery(<PdvFluxoCaixaCard storeId="demo-store" />);
    await screen.findByText("Resultado do mês");
    expect(screen.queryByText(/Financeiro/)).toBeNull();
  });

  it("Financeiro: título 'Fluxo de caixa — Financeiro' + subtítulo das transações", async () => {
    renderWithQuery(<FluxoCaixaPanel />);

    expect(await screen.findByText("Fluxo de caixa — Financeiro")).toBeInTheDocument();
    expect(
      screen.getByText("Transações financeiras da plataforma: cobranças e pagamentos"),
    ).toBeInTheDocument();
    expect(screen.getByText(/Fonte: financial_transactions/)).toBeInTheDocument();
  });

  it("Financeiro: o título não diz 'PDV'", async () => {
    renderWithQuery(<FluxoCaixaPanel />);
    await screen.findByText("Fluxo de caixa — Financeiro");
    expect(screen.queryByText(/— PDV/)).toBeNull();
  });
});
