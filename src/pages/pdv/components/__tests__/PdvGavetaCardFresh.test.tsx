/**
 * Item 1 (teste do operador 19/12/2026) — o Financeiro dizia "Caixa
 * fechado" com o caixa aberto, corrigindo segundos depois: o card
 * pintava o cache de antes da abertura enquanto o refetch rodava.
 *
 * Este teste reproduz o gesto: cache com caixa fechado, abertura do
 * Financeiro com a busca em andamento — nada de "Caixa fechado" na
 * tela, só skeleton; quando o dado fresco chega (caixa aberto), o
 * valor da gaveta aparece.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PdvGavetaCard from "@/pages/pdv/components/PdvGavetaCard";

let resolveSession: (value: any) => void = () => {};
const sessionRow = {
  id: "sess-1",
  opening_amount: 50,
  opened_at: "2026-12-19T18:00:00.000Z",
  status: "open",
};
const movementRows = [
  {
    id: "mov-1",
    type: "sale",
    amount: 10,
    payment_method: "dinheiro",
    order_id: "ord-1",
    orders: { status: "finalizado", order_source: "pdv" },
  },
];

function makeChain(table: string) {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.in = () => chain;
  chain.gte = () => chain;
  chain.lte = () => chain;
  chain.order = () => chain;
  chain.limit = () => chain;
  chain.maybeSingle = () => {
    if (table === "pdv_sessions") {
      // Busca em andamento: a pintura acontece antes da resposta.
      return new Promise((resolve) => {
        resolveSession = resolve;
      });
    }
    return Promise.resolve({ data: { settings: {} }, error: null });
  };
  chain.then = (resolve: any, reject: any) =>
    Promise.resolve({
      data: table === "pdv_movements" ? movementRows : [],
      error: null,
    }).then(resolve, reject);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => makeChain(table),
  },
}));

describe("PdvGavetaCard — dado velho não pinta na abertura", () => {
  beforeEach(() => {
    resolveSession = () => {};
  });

  it("cache 'caixa fechado' vira skeleton até confirmar o caixa aberto", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // Linha de base antiga em cache, como no teste do operador.
    queryClient.setQueryData(["pdv-financeiro-gaveta", "store-1"], {
      open: false,
    });
    queryClient.setQueryData(["pdv-financeiro-fluxo-mes", "store-1"], {
      vendas: 0,
      sangrias: 0,
      suprimentos: 0,
      entradas: 0,
      saidas: 0,
      saldo: 0,
    });

    render(
      <QueryClientProvider client={queryClient}>
        <PdvGavetaCard storeId="store-1" />
      </QueryClientProvider>,
    );

    // Antes da resposta: skeleton, nunca o "Caixa fechado" do cache.
    expect(screen.queryByText("Caixa fechado")).not.toBeInTheDocument();
    expect(
      screen.getByLabelText("Carregando caixa atualizado"),
    ).toBeInTheDocument();

    await act(async () => {
      resolveSession({ data: sessionRow, error: null });
    });

    // Dado fresco: troco inicial R$ 50 + venda em dinheiro R$ 10.
    expect(await screen.findByText(/60,00/)).toBeInTheDocument();
    expect(screen.queryByText("Caixa fechado")).not.toBeInTheDocument();
  });
});
