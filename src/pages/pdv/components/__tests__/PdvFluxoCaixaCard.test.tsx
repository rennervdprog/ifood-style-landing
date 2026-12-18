import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PdvFluxoCaixaCard from "@/pages/pdv/components/PdvFluxoCaixaCard";

// D3 (2026-12-04): o fluxo somava a venda cancelada — mês com R$ 100
// válida + R$ 80 cancelada mostrava R$ 180, enquanto o Recebido (mesma
// aba) mostrava R$ 100. A causa: o movimento `sale` do pedido cancelado
// continua em pdv_movements (nenhum código do repo cria movimento
// `cancellation` — D2), então somar por tipo não basta.
// Este teste reproduz o cenário T4 da Fase 5 com os movimentos que o
// banco devolveria: a venda válida (pedido finalizado), a venda
// cancelada (pedido cancelado), um eventual movimento `cancellation`,
// uma sangria e um suprimento (sem pedido, entram direto).
// Sem a correção, Entradas sai R$ 270 (100 + 80 + 80 + 10) e o saldo
// R$ 250; com ela, Entradas R$ 110 e saldo R$ 90.

const MOVEMENTS = [
  {
    id: "mov-valida",
    type: "sale",
    amount: 100,
    created_at: "2026-12-05T12:00:00.000Z",
    orders: { status: "finalizado", order_source: "pdv" },
  },
  {
    id: "mov-cancelada",
    type: "sale",
    amount: 80,
    created_at: "2026-12-05T13:00:00.000Z",
    orders: { status: "cancelado", order_source: "pdv" },
  },
  {
    id: "mov-cancellation",
    type: "cancellation",
    amount: 80,
    created_at: "2026-12-05T13:05:00.000Z",
    orders: { status: "cancelado", order_source: "pdv" },
  },
  {
    id: "mov-sangria",
    type: "sangria",
    amount: 20,
    created_at: "2026-12-05T14:00:00.000Z",
    orders: null,
  },
  {
    id: "mov-suprimento",
    type: "suprimento",
    amount: 10,
    created_at: "2026-12-05T15:00:00.000Z",
    orders: null,
  },
];

function makeChain(table: string) {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.in = () => chain;
  chain.gte = () => chain;
  chain.lte = () => chain;
  // O `await` da queryFn resolve a cadeia como thenable.
  chain.then = (resolve: any, reject: any) =>
    Promise.resolve(
      table === "pdv_movements" ? { data: MOVEMENTS, error: null } : { data: [], error: null },
    ).then(resolve, reject);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => makeChain(table),
  },
}));

function renderCard() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PdvFluxoCaixaCard storeId="store-d3" />
    </QueryClientProvider>
  );
}

describe("PdvFluxoCaixaCard — fluxo mensal exclui cancelados (D3)", () => {
  it("mostra R$ 100 de vendas com 1 válida de R$ 100 + 1 cancelada de R$ 80 (T4)", async () => {
    renderCard();

    // Resultado do mês: só vendas R$ 100 (suprimento/sangria são gaveta).
    expect((await screen.findAllByText("R$ 100,00")).length).toBeGreaterThan(0);
    expect(screen.queryByText("R$ 90,00")).not.toBeInTheDocument();
    expect(screen.queryByText("R$ 110,00")).not.toBeInTheDocument();
    // Sangria aparece como movimento de gaveta: R$ 20.
    expect(screen.getByText("R$ 20,00")).toBeInTheDocument();

    // O número errado da auditoria não aparece em lugar nenhum.
    expect(screen.queryByText("R$ 180,00")).not.toBeInTheDocument();
    expect(screen.queryByText("R$ 270,00")).not.toBeInTheDocument();
    expect(screen.queryByText("R$ 250,00")).not.toBeInTheDocument();
  });
});
