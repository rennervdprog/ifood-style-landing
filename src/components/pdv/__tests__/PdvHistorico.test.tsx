import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PdvHistorico } from "@/components/pdv/PdvHistorico";

// D7 (Fase 3, 2026-12-05): os KPIs do Histórico são calculados sobre a
// lista de movimentos truncada em `limit` (default 100) — sem nenhum
// aviso, o lojista lia "Total" e "Vendas" como se fossem o turno inteiro.
// Este teste reproduz o gesto: abrir o Histórico com 100 movimentos
// (lista cheia = pode haver mais fora da conta) e com poucos movimentos.
// Não é só assertIsDisplayed — sem a correção, o aviso não existe e o
// findByText abaixo falha.

let mockMovements: any[] = [];

function makeChain(table: string) {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.in = () => chain;
  chain.order = () => chain;
  chain.limit = () => chain;
  chain.maybeSingle = () => Promise.resolve({ data: null, error: null });
  // O `await` das queryFns resolve a cadeia como thenable.
  chain.then = (resolve: any, reject: any) =>
    Promise.resolve({ data: table === "pdv_movements" ? mockMovements : [] }).then(resolve, reject);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => makeChain(table),
  },
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const makeMovements = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `mov-d7-${i}`,
    type: "sale",
    amount: 10,
    payment_method: "dinheiro",
    created_at: "2026-12-01T12:00:00.000Z",
  }));

function renderHistorico() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PdvHistorico storeId="store-d7" />
    </QueryClientProvider>
  );
}

describe("PdvHistorico — aviso de KPIs truncados (D7)", () => {
  it("mostra o aviso quando a lista enche o limite de 100 movimentos", async () => {
    mockMovements = makeMovements(100);
    renderHistorico();

    expect(
      await screen.findByText(/Exibindo os 100 mais recentes/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/os KPIs acima consideram só estes/)
    ).toBeInTheDocument();
  });

  it("não mostra o aviso quando há menos movimentos que o limite", async () => {
    mockMovements = makeMovements(3);
    renderHistorico();

    // Espera o carregamento terminar (KPIs renderizados) antes de
    // afirmar a ausência do aviso.
    await screen.findByText("Vendas");
    expect(screen.queryByText(/Exibindo os/)).not.toBeInTheDocument();
  });
});
