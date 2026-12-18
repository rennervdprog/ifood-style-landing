import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvAberturaScreen } from "../PdvAberturaScreen";

// (j) Fase 3 — gap 3: falha de rede ao listar operadores deixava a lista
// vazia sem mensagem nem retry. Agora mostra o erro visível + retry e
// mantém o fail-closed (o tutorial de primeiro acesso NÃO aparece em
// caso de erro). Os testes TOCAM no botão de retry: ele precisa refazer
// o fetch de verdade, não só re-renderizar o erro.
// + tingido residual: o card do operador selecionado e o card
// "Primeiro acesso" distinguem por borda, sem tinta de fundo.

let rpcResult: { data: any; error: any } = { data: [], error: null };
let rpcCalls = 0;
let currentOperator: any = null;

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async () => { rpcCalls += 1; return rpcResult; },
  },
}));

vi.mock("@/hooks/usePdvOperator", () => ({
  usePdvOperator: () => ({ operator: currentOperator, setOperator: vi.fn() }),
}));

vi.mock("@/components/pdv/PdvOperatorLoginDialog", () => ({
  PdvOperatorLoginDialog: () => null,
}));

vi.mock("react-router-dom", async (importActual) => {
  const actual: any = await importActual();
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const operatorFixture = { id: "op1", name: "Maria", active: true, role: "gerente" };

const renderScreen = () =>
  render(
    <PdvAberturaScreen
      storeId="store-teste"
      storeName="Loja Teste"
      openingAmount=""
      setOpeningAmount={vi.fn()}
      onOpen={vi.fn()}
      loading={false}
    />
  );

beforeEach(() => {
  rpcResult = { data: [], error: null };
  rpcCalls = 0;
  currentOperator = null;
});

describe("PdvAberturaScreen — falha de rede ao carregar operadores (gap 3)", () => {
  it("mostra mensagem de erro + retry e NÃO mostra o tutorial (fail-closed)", async () => {
    rpcResult = { data: null, error: { message: "Failed to fetch" } };
    const { unmount } = renderScreen();

    expect(await screen.findByText("Não foi possível carregar os operadores")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();
    // Fail-closed: sem a lista, o tutorial de primeiro acesso não aparece.
    expect(screen.queryByText("Primeiro acesso? Comece aqui")).not.toBeInTheDocument();
    expect(rpcCalls).toBe(1);
    unmount();
  });

  it("o retry refaz o fetch e exibe os operadores quando a rede volta", async () => {
    const user = userEvent.setup();
    rpcResult = { data: null, error: { message: "Failed to fetch" } };
    const { unmount } = renderScreen();

    expect(await screen.findByText("Não foi possível carregar os operadores")).toBeInTheDocument();

    // A rede volta antes do retry.
    rpcResult = { data: [operatorFixture], error: null };
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));

    expect(rpcCalls).toBe(2);
    expect(await screen.findByText("Maria")).toBeInTheDocument();
    expect(screen.queryByText("Não foi possível carregar os operadores")).not.toBeInTheDocument();
    unmount();
  });

  it("o retry mantém o erro visível se a rede continua falhando", async () => {
    const user = userEvent.setup();
    rpcResult = { data: null, error: { message: "Failed to fetch" } };
    const { unmount } = renderScreen();

    expect(await screen.findByText("Não foi possível carregar os operadores")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));

    expect(rpcCalls).toBe(2);
    expect(await screen.findByText("Não foi possível carregar os operadores")).toBeInTheDocument();
    unmount();
  });
});

describe("PdvAberturaScreen — fundo tingido residual (j)", () => {
  it("o card do operador selecionado distingue por borda, sem tinta de fundo", async () => {
    currentOperator = { id: "op1", name: "Maria", loggedAt: Date.now() };
    rpcResult = { data: [operatorFixture], error: null };
    const { unmount } = renderScreen();

    expect(await screen.findByText("Maria")).toBeInTheDocument();
    const card = screen.getByText("Maria").closest("div.border-2") as HTMLElement | null;
    expect(card).not.toBeNull();
    expect(card!.className).toContain("border-primary");
    expect(card!.className).not.toContain("bg-primary/10");
    expect(card!.className).not.toContain("bg-primary/5");
    unmount();
  });

  it("o card 'Primeiro acesso' usa borda, sem tinta de fundo", async () => {
    rpcResult = { data: [], error: null };
    const { unmount } = renderScreen();

    const label = await screen.findByText("Primeiro acesso? Comece aqui");
    const card = label.closest("button") as HTMLElement | null;
    expect(card).not.toBeNull();
    expect(card!.className).toContain("border-primary/30");
    expect(card!.className).not.toContain("bg-primary/5");
    expect(card!.className).not.toContain("bg-primary/10");
    unmount();
  });
});
