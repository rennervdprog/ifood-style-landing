import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PdvSessionsList } from "@/components/pdv/PdvHistorico";

// C2 (2026-12-04): PdvSessionDetail chamava useMemo DEPOIS do
// `if (movL || ordL) return <spinner/>` — quando os dados do turno
// chegavam, o nº de hooks mudava de 4 para 5 e o React derrubava a aba
// de histórico com o erro #310 (mesma classe do incidente de 07/11,
// hook após retorno condicional no TrialExpiredGuard).
// Este teste reproduz o gesto que falhou: abrir o detalhe de um turno
// e deixar os dados chegarem. Não é só assertIsDisplayed — sem a
// correção, o detalhe some (erro #310) e as asserções abaixo falham.

const SESSION = {
  id: "session-c2",
  status: "closed",
  opened_at: "2026-12-01T10:00:00.000Z",
  closed_at: "2026-12-01T18:00:00.000Z",
  opening_amount: 100,
  closing_amount: 150,
};

const MOVEMENTS = [
  {
    id: "mov-c2",
    type: "sale",
    amount: 50,
    payment_method: "dinheiro",
    order_id: "order-c2",
    created_at: "2026-12-01T12:00:00.000Z",
  },
];

const ORDERS = [
  {
    id: "order-c2",
    total_price: 50,
    subtotal: 50,
    pdv_discount: 0,
    payment_method: "dinheiro",
    created_at: "2026-12-01T12:00:00.000Z",
    status: "finalizado",
    metadata: {},
    order_items: [
      { quantity: 2, unit_price: 25, products: { name: "Coxinha" } },
    ],
  },
];

const resultsByTable: Record<string, { data: any[] }> = {
  pdv_sessions: { data: [SESSION] },
  pdv_movements: { data: MOVEMENTS },
  orders: { data: ORDERS },
};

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
    Promise.resolve(resultsByTable[table] ?? { data: [] }).then(resolve, reject);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => makeChain(table),
  },
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

function renderList() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PdvSessionsList storeId="store-c2" />
    </QueryClientProvider>
  );
}

describe("PdvSessionsList — detalhe do turno sem erro React #310 (C2)", () => {
  it("abre o detalhe do turno e renderiza o resumo quando os dados chegam", async () => {
    const user = userEvent.setup();
    renderList();

    // A lista carrega e mostra o turno.
    await screen.findByText(/Abertura:/);

    // O gesto que falhou: expandir o turno (monta o PdvSessionDetail
    // ainda carregando) e deixar os dados chegarem.
    await user.click(screen.getByText(/Abertura:/));

    // Sem a correção, a chegada dos dados muda o nº de hooks de 4 para 5
    // e o React derruba o detalhe com o erro #310 — nada disto aparece.
    expect(await screen.findByText("Total vendido")).toBeInTheDocument();
    expect(screen.getByText("Coxinha")).toBeInTheDocument();
    expect(screen.getByText("1 venda")).toBeInTheDocument();
  });
});
