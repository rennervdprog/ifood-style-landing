import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PdvKdsPage from "../../PdvKdsPage";

// A14 (Fase 2, 2026-12-05): falha de rede no carregamento do KDS caía
// só no `console.error` e a tela mostrava as colunas vazias com "—",
// indistinguível de "sem pedidos". Agora a falha mostra mensagem de
// erro visível + retry (mesmo `QueryErrorState` do PDV).
// Estes testes simulam o fetch falhando e TOCAM no botão de retry:
// o retry precisa voltar a carregar e exibir os pedidos —
// `assertIsDisplayed` sozinho não vale.

let ordersResult: { data: any[]; error: any } = { data: [], error: null };
let fetchCount = 0;

const makeChain = () => {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.in = () => chain;
  chain.order = () => chain;
  chain.limit = () => {
    fetchCount += 1;
    return Promise.resolve(ordersResult);
  };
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

vi.mock("@/hooks/useKdsNewOrderSound", () => ({
  useKdsNewOrderSound: () => ({
    soundEnabled: false,
    soundMuted: false,
    soundBlocked: false,
    activateSound: vi.fn(),
    toggleMuted: vi.fn(),
  }),
}));

// KDS órfão (#866): a página ganhou a 2ª camada de acesso
// (useStorePdvAccess → PdvUpsellScreen), e o hook real usa useQuery —
// sem QueryClientProvider ele estoura antes do estado de erro. Estes
// testes são sobre o erro+retry, não sobre o portão: o acesso é mockado
// como liberado (o portão em si é coberto por PdvKdsAccess.test.tsx).
vi.mock("@/hooks/useStorePdvAccess", () => ({
  useStorePdvAccess: () => ({
    enabled: true,
    source: "legacy",
    pricePerOrder: 1,
    monthlyPrice: 0,
    cancelsAt: null,
    canReactivate: false,
    isLoading: false,
  }),
}));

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
  fetchCount = 0;
});

describe("PdvKdsPage — estado de erro + retry (A14)", () => {
  it("falha de rede mostra erro visível e retry, não colunas vazias com '—'", async () => {
    ordersResult = { data: [], error: { message: "Failed to fetch" } };
    const { unmount } = render(<PdvKdsPage />);

    expect(
      await screen.findByText("Não foi possível carregar os pedidos da cozinha"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/A tela vazia não significa que não há pedidos/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();
    // As colunas vazias não aparecem: nada de "Novos" nem de "—".
    expect(screen.queryByText("Novos")).not.toBeInTheDocument();
    expect(screen.queryByText("Em preparo")).not.toBeInTheDocument();
    expect(screen.queryByText("Prontos")).not.toBeInTheDocument();
    expect(screen.queryByText("—")).not.toBeInTheDocument();
    expect(fetchCount).toBe(1);
    unmount();
  });

  it("o retry volta a carregar e exibe os pedidos quando a rede volta", async () => {
    const user = userEvent.setup();
    ordersResult = { data: [], error: { message: "Failed to fetch" } };
    const { unmount } = render(<PdvKdsPage />);

    expect(
      await screen.findByText("Não foi possível carregar os pedidos da cozinha"),
    ).toBeInTheDocument();
    expect(fetchCount).toBe(1);

    // A rede volta antes do retry.
    ordersResult = { data: [orderFixture()], error: null };
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));

    // O retry refaz o fetch de verdade (não só re-renderiza o erro).
    expect(fetchCount).toBe(2);
    expect(await screen.findByText("Lanche Teste")).toBeInTheDocument();
    expect(
      screen.queryByText("Não foi possível carregar os pedidos da cozinha"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Em preparo")).toBeInTheDocument();
    unmount();
  });

  it("o retry mantém o erro visível se a rede continua falhando", async () => {
    const user = userEvent.setup();
    ordersResult = { data: [], error: { message: "Failed to fetch" } };
    const { unmount } = render(<PdvKdsPage />);

    expect(
      await screen.findByText("Não foi possível carregar os pedidos da cozinha"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));

    expect(fetchCount).toBe(2);
    expect(
      await screen.findByText("Não foi possível carregar os pedidos da cozinha"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Novos")).not.toBeInTheDocument();
    unmount();
  });
});
