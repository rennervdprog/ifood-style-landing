import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PdvRecebidoMesCard from "../PdvRecebidoMesCard";

// D10 (item 22, 06/12/2026): o "Recebido no mês" tem 3 definições sem
// rótulo — PDV = bruto, dashboard = líquido, DRE = base própria. O mesmo
// lojista via 3 números diferentes para "o que eu recebi". Este teste
// trava o rótulo do PDV: o cartão do balcão mostra o valor BRUTO
// (soma de total_price das vendas finalizadas, sem desconto nenhum).

const ORDERS = [{ total_price: 1000, payment_method: "dinheiro" }];

const resultsByTable: Record<string, { data: any[] }> = {
  orders: { data: ORDERS },
  pdv_movements: { data: [] },
};

function makeChain(table: string) {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.gte = () => chain;
  chain.lte = () => chain;
  // O `await` da queryFn resolve a cadeia como thenable.
  chain.then = (resolve: any, reject: any) =>
    Promise.resolve(resultsByTable[table] ?? { data: [] }).then(resolve, reject);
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
      <PdvRecebidoMesCard storeId="store-d10" />
    </QueryClientProvider>
  );
}

describe("PdvRecebidoMesCard — rótulo D10 (bruto)", () => {
  it("mostra 'Recebido no mês (bruto)' com o total bruto do balcão", async () => {
    renderCard();

    expect(await screen.findByText("Recebido no mês (bruto)")).toBeInTheDocument();
    // Total (R$ 1.000,00) + repartição por forma (Dinheiro, mesmo valor).
    expect(await screen.findAllByText("R$ 1.000,00")).toHaveLength(2);
    // Plural correto (item 6): 1 venda, não "1 vendas".
    expect(screen.getByText(/1 venda no balcão/)).toBeInTheDocument();
    expect(screen.getByText(/valores brutos/)).toBeInTheDocument();

    expect(screen.queryByText("Recebido no mês (PDV)")).not.toBeInTheDocument();
  });
});
