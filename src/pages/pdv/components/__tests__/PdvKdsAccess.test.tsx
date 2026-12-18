import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PdvKdsPage from "../../../PdvKdsPage";

// Item 2.15 (Fase 2): 2ª camada de checagem de acesso dentro da página.
// O guard da rota (PdvAccessLayout) já barra sem acesso, mas a página não
// pode depender só dele — mesmo hook e mesmo comportamento de negação do
// PDV (PdvPage → PdvUpsellScreen). Estes testes rodam no `test:pdv` do CI
// (o teste antigo da página vive em src/pages/__tests__/, fora do filtro).

const accessState = vi.hoisted(() => ({
  current: {
    enabled: true,
    source: "legacy",
    pricePerOrder: 1,
    monthlyPrice: 0,
    cancelsAt: null,
    canReactivate: false,
    isLoading: false,
  } as any,
}));

vi.mock("@/hooks/useStorePdvAccess", () => ({
  useStorePdvAccess: () => accessState.current,
}));

let ordersResult: { data: any[]; error: any } = { data: [], error: null };

const makeChain = () => {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.in = () => chain;
  chain.order = () => chain;
  chain.limit = () => Promise.resolve(ordersResult);
  chain.maybeSingle = () => Promise.resolve({ data: null, error: null });
  return chain;
};

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => makeChain(),
    channel: () => ({ on: () => ({ subscribe: () => ({}) }) }),
    removeChannel: vi.fn(),
  },
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-teste" } }),
}));

vi.mock("react-router-dom", async (importActual) => {
  const actual: any = await importActual();
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const orderWith = (items: any[]) => ({
  id: "7e311067-0459-4265-a3db-e7fe56c596bc",
  status: "preparando",
  created_at: new Date().toISOString(),
  confirmed_at: null,
  order_source: "manual",
  address_details: null,
  order_items: items,
});

const renderPage = () => {
  // PdvUpsellScreen usa useQueryClient — precisa do provider.
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PdvKdsPage />
    </QueryClientProvider>
  );
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("pdv_store_v1", JSON.stringify({ id: "store-teste" }));
  ordersResult = { data: [], error: null };
  accessState.current = {
    enabled: true,
    source: "legacy",
    pricePerOrder: 1,
    monthlyPrice: 0,
    cancelsAt: null,
    canReactivate: false,
    isLoading: false,
  };
});

describe("PdvKdsPage — 2ª camada de checagem de acesso (item 2.15)", () => {
  it("loja com acesso ao PDV vê o KDS normalmente", async () => {
    ordersResult = {
      data: [
        orderWith([
          { id: "it1", quantity: 1, observations: null, addons: [], products: { name: "Lanche Teste" } },
        ]),
      ],
      error: null,
    };
    const { unmount } = renderPage();
    expect(await screen.findByText("Lanche Teste")).toBeInTheDocument();
    expect(screen.queryByText("Ative o PDV da sua loja")).not.toBeInTheDocument();
    unmount();
  });

  it("loja sem acesso ao PDV (Essencial sem add-on) vê o upsell, não o KDS", async () => {
    accessState.current = {
      enabled: false,
      source: "none",
      pricePerOrder: 0,
      monthlyPrice: 49,
      cancelsAt: null,
      canReactivate: false,
      isLoading: false,
    };
    ordersResult = {
      data: [
        orderWith([
          { id: "it1", quantity: 1, observations: null, addons: [], products: { name: "Lanche Teste" } },
        ]),
      ],
      error: null,
    };
    const { unmount } = renderPage();
    expect(await screen.findByText("Ative o PDV da sua loja")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ativar PDV agora" })).toBeInTheDocument();
    // Os pedidos existem, mas a tela negada não os mostra.
    expect(screen.queryByText("Lanche Teste")).not.toBeInTheDocument();
    unmount();
  });

  it("enquanto o acesso carrega, não expulsa por engano", async () => {
    accessState.current = {
      enabled: false,
      source: "none",
      pricePerOrder: 0,
      monthlyPrice: 49,
      cancelsAt: null,
      canReactivate: false,
      isLoading: true,
    };
    ordersResult = {
      data: [
        orderWith([
          { id: "it1", quantity: 1, observations: null, addons: [], products: { name: "Lanche Teste" } },
        ]),
      ],
      error: null,
    };
    const { unmount } = renderPage();
    expect(await screen.findByText("Lanche Teste")).toBeInTheDocument();
    expect(screen.queryByText("Ative o PDV da sua loja")).not.toBeInTheDocument();
    unmount();
  });
});
