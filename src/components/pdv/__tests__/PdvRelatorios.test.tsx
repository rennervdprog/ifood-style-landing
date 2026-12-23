import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PdvRelatorios } from "@/components/pdv/PdvRelatorios";

// D8 (Fase 4, 2026-12-06): o ranking de operadores contava PERNAS de
// pagamento como vendas (10 vendas, 5 divididas em 2 métodos → 15
// "vendas"), e o fallback sem movimentos colapsava o split inteiro no
// método principal do pedido (R$ 60 dinheiro + R$ 40 PIX viravam
// R$ 100 num só método). Este teste reproduz o cenário T7 da Fase 5
// pelo caminho real (render + agregação do componente), não lê fonte
// nem replica a lógica à mão: sem a correção, o ranking mostra
// "15 pedidos" e o "Pix manual" some do fallback.
//
// O recharts (`ResponsiveContainer`) precisa de ResizeObserver, que o
// jsdom não tem — stub de teste, sem efeito na produção.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
);

let mockMovements: any[] = [];
let mockOrders: any[] = [];
// Schema real de profiles: user_id/full_name (id/name não existem).
const mockProfiles = [{ user_id: "op-1", full_name: "Operador Teste", email: "op@teste.com" }];

function makeChain(table: string) {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.in = () => chain;
  chain.gte = () => chain;
  chain.lte = () => chain;
  chain.order = () => chain;
  chain.limit = () => chain;
  chain.maybeSingle = () => Promise.resolve({ data: { name: "Loja Teste" }, error: null });
  // O `await` das queryFns resolve a cadeia como thenable.
  chain.then = (resolve: any, reject: any) =>
    Promise.resolve({
      data:
        table === "pdv_movements"
          ? mockMovements
          : table === "orders"
            ? mockOrders
            : table === "profiles"
              ? mockProfiles
              : [],
    }).then(resolve, reject);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => makeChain(table),
  },
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

// T7: 10 vendas de R$ 100, 5 delas divididas (R$ 60 dinheiro + R$ 40 PIX).
function makeOrders(): any[] {
  return Array.from({ length: 10 }, (_, i) => {
    const split = i < 5;
    return {
      id: `ord-${i + 1}`,
      status: "finalizado",
      subtotal: 100,
      total_price: 100,
      pdv_discount: 0,
      commission_rate: 0,
      payment_method: "dinheiro",
      payments: split
        ? [
            { method: "dinheiro", amount: 60 },
            { method: "maquininha_pix", amount: 40 },
          ]
        : [{ method: "dinheiro", amount: 100 }],
      created_at: "2026-12-01T12:00:00.000Z",
      order_items: [],
    };
  });
}

// Mesmas 10 vendas como movimentos: 5 divididas geram 2 pernas cada (15 linhas).
function makeMovements(): any[] {
  const rows: any[] = [];
  for (let i = 0; i < 10; i++) {
    const split = i < 5;
    rows.push({
      id: `mov-${i + 1}-a`,
      type: "sale",
      amount: split ? 60 : 100,
      payment_method: "dinheiro",
      order_id: `ord-${i + 1}`,
      created_by: "op-1",
      operator_id: null,
      created_at: "2026-12-01T12:00:00.000Z",
    });
    if (split) {
      rows.push({
        id: `mov-${i + 1}-b`,
        type: "sale",
        amount: 40,
        payment_method: "maquininha_pix",
        order_id: `ord-${i + 1}`,
        created_by: "op-1",
        operator_id: null,
        created_at: "2026-12-01T12:00:00.000Z",
      });
    }
  }
  return rows;
}

function renderRelatorios() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PdvRelatorios storeId="store-d8" />
    </QueryClientProvider>
  );
}

describe("PdvRelatorios — ranking conta pedidos, fallback preserva o split (D8)", () => {
  it("ranking do operador conta 10 pedidos, não 15 pernas", async () => {
    mockOrders = makeOrders();
    mockMovements = makeMovements();
    renderRelatorios();

    // Espera o ranking renderizar (só existe com operatorStats).
    await screen.findByText("Produtividade por Operador");
    expect(screen.getByText("Operador Teste")).toBeInTheDocument();
    // "10 pedidos" aparece 2×: no KPI de Vendas e na linha do ranking.
    // Sem a correção, o ranking mostraria "15 pedidos" (só 1× "10 pedidos").
    expect(screen.getAllByText("10 vendas")).toHaveLength(2);
    expect(screen.queryByText("15 vendas")).not.toBeInTheDocument();
    // Total do operador não muda: 10 × R$ 100 (aparece no KPI, no
    // ranking e no centro do gráfico de pagamento).
    expect(screen.getAllByText(/1\.000,00/).length).toBeGreaterThan(0);
  });

  it("fallback sem movimentos distribui o split por método", async () => {
    mockOrders = makeOrders();
    mockMovements = [];
    renderRelatorios();

    await screen.findByText("Formas de Pagamento");
    // 5 × R$ 60 + 5 × R$ 100 em dinheiro; 5 × R$ 40 em Pix manual (id maquininha_pix).
    // Sem a correção, tudo colapsava em dinheiro (R$ 1.000,00) e o PIX
    // maquininha nem aparecia.
    expect(screen.getByText("Pix manual")).toBeInTheDocument();
    expect(screen.getByText(/800,00/)).toBeInTheDocument();
    expect(screen.getByText(/200,00/)).toBeInTheDocument();
    // Total preservado: R$ 1.000,00 (KPI + centro do gráfico).
    expect(screen.getAllByText(/1\.000,00/).length).toBeGreaterThan(0);
  });
});
