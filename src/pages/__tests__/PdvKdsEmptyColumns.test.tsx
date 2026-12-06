import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import PdvKdsPage from "../PdvKdsPage";

// (j) Fase 3 — gap 2: a coluna vazia do KDS era só um "—", indistinguível
// de erro de carregamento (o A14 já cobre o erro com QueryErrorState).
// Agora cada coluna diz o que está vazio: "Sem pedidos novos" /
// "Sem pedidos em preparo" / "Sem pedidos prontos".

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

const accessState = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/hooks/useStorePdvAccess", () => ({
  useStorePdvAccess: () => ({
    enabled: accessState.enabled,
    source: "legacy",
    pricePerOrder: 1,
    monthlyPrice: 0,
    cancelsAt: null,
    canReactivate: false,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/useKdsNewOrderSound", () => ({
  useKdsNewOrderSound: () => ({
    soundEnabled: false,
    soundMuted: false,
    soundBlocked: false,
    activateSound: vi.fn(),
    toggleMuted: vi.fn(),
  }),
}));

vi.mock("react-router-dom", async (importActual) => {
  const actual: any = await importActual();
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const orderFixture = () => ({
  id: "7e311067-0459-4265-a3db-e7fe56c596bc",
  order_number: 992038,
  status: "preparando",
  created_at: new Date().toISOString(),
  confirmed_at: null,
  order_source: "manual",
  address_details: null,
  order_items: [
    {
      id: "it1",
      quantity: 1,
      observations: null,
      addons: [],
      products: { name: "Lanche Teste" },
    },
  ],
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("pdv_store_v1", JSON.stringify({ id: "store-teste" }));
  ordersResult = { data: [], error: null };
});

describe("PdvKdsPage — coluna vazia com texto (gap 2)", () => {
  it("sem pedidos, cada coluna diz o que está vazio em vez de '—'", async () => {
    ordersResult = { data: [], error: null };
    const { unmount } = render(<PdvKdsPage />);

    expect(await screen.findByText("Sem pedidos novos")).toBeInTheDocument();
    expect(screen.getByText("Sem pedidos em preparo")).toBeInTheDocument();
    expect(screen.getByText("Sem pedidos prontos")).toBeInTheDocument();
    expect(screen.queryByText("—")).not.toBeInTheDocument();
    unmount();
  });

  it("com pedido em preparo, só as colunas vazias mostram o texto", async () => {
    ordersResult = { data: [orderFixture()], error: null };
    const { unmount } = render(<PdvKdsPage />);

    expect(await screen.findByText("Lanche Teste")).toBeInTheDocument();
    expect(screen.getByText("Sem pedidos novos")).toBeInTheDocument();
    expect(screen.getByText("Sem pedidos prontos")).toBeInTheDocument();
    expect(screen.queryByText("Sem pedidos em preparo")).not.toBeInTheDocument();
    expect(screen.queryByText("—")).not.toBeInTheDocument();
    unmount();
  });
});
