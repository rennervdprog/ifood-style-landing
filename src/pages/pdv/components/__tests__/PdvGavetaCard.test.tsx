import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PdvGavetaCard from "@/pages/pdv/components/PdvGavetaCard";

// Item 4 (8 pontos): gaveta do turno, saldo do mês e troco inicial são
// três contas separadas. Cenário: troco inicial R$ 50, venda em dinheiro
// R$ 100, sangria R$ 20, suprimento R$ 10 → gaveta R$ 140; saldo do mês
// (vendas + suprimentos − sangrias) R$ 90. Sem turno aberto, a gaveta
// mostra "Caixa fechado", nunca um número inventado.

let mockSession: any = null;
const MOVEMENTS = [
  { id: "m1", type: "sale", amount: 100, payment_method: "dinheiro", order_id: "o1", orders: { status: "finalizado", order_source: "pdv" } },
  { id: "m2", type: "sangria", amount: 20, payment_method: null, order_id: null, orders: null },
  { id: "m3", type: "suprimento", amount: 10, payment_method: null, order_id: null, orders: null },
];
const ORDERS = [{ id: "o1", status: "finalizado" }];

function makeChain(table: string) {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.in = () => chain;
  chain.gte = () => chain;
  chain.lte = () => chain;
  chain.order = () => chain;
  chain.limit = () => chain;
  chain.maybeSingle = () =>
    Promise.resolve({ data: table === "pdv_sessions" ? mockSession : null, error: null });
  chain.then = (resolve: any, reject: any) =>
    Promise.resolve({
      data: table === "pdv_movements" ? MOVEMENTS : table === "orders" ? ORDERS : [],
      error: null,
    }).then(resolve, reject);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (table: string) => makeChain(table) },
}));

function renderCard() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <PdvGavetaCard storeId="store-1" />
    </QueryClientProvider>,
  );
}

describe("PdvGavetaCard — gaveta × saldo do mês × troco inicial", () => {
  it("turno aberto: gaveta R$ 140, resultado do mês R$ 100, troco R$ 50", async () => {
    mockSession = { id: "s1", opening_amount: 50, opened_at: "2026-12-18T11:00:00Z", status: "open" };
    renderCard();
    expect(await screen.findByText("Dinheiro da gaveta")).toBeTruthy();
    expect(screen.getByText(/R\$\s?140,00/)).toBeTruthy();
    expect(screen.getByText("Resultado do mês")).toBeTruthy();
    expect(screen.getAllByText(/R\$\s?100,00/).length).toBeGreaterThan(0);
    expect(screen.getByText("Troco inicial")).toBeTruthy();
    expect(screen.getAllByText(/R\$\s?50,00/).length).toBeGreaterThan(0);
  });

  it("sem turno aberto: caixa fechado, sem número falso na gaveta", async () => {
    mockSession = null;
    renderCard();
    expect(await screen.findByText("Caixa fechado")).toBeTruthy();
    expect(screen.queryByText(/R\$\s?140,00/)).toBeNull();
    // Resultado do mês continua existindo (é do mês, não do turno).
    expect(screen.getByText(/R\$\s?100,00/)).toBeTruthy();
  });
});
