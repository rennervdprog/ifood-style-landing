import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvAberturaScreen } from "../PdvAberturaScreen";

// Item 3 (reteste 19/12/2026 22h):
// - confirmação com troco zero mostrava "são R$ de troco" (sem valor);
// - abrir com R$ 999.999,99 de troco era aceito sem aviso.
// Agora: valor sempre formatado, confirmação explícita, e valor
// muito alto pede confirmação extra + PIN do gerente.

const OPERATORS = [
  { id: "op-maria", name: "Maria", active: true, role: "operador" },
  { id: "op-joao", name: "João", active: true, role: "gerente" },
];

const rpcMock = vi.fn();
rpcMock.mockImplementation(async (name: string, _params?: any) => {
  if (name === "pdv_list_operators") return { data: OPERATORS, error: null };
  if (name === "pdv_verify_manager_pin")
    return {
      data: { ok: true, operator_id: "op-joao", operator_name: "João", role: "gerente" },
      error: null,
    };
  return { data: null, error: null };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: any[]) => rpcMock(...args) },
}));

vi.mock("react-router-dom", async (importActual) => {
  const actual: any = await importActual();
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock("@/components/SignOutConfirm", () => ({
  default: ({ children }: any) => <>{children}</>,
}));

function seedOperator() {
  localStorage.setItem(
    "pdv:operator:store-abertura",
    JSON.stringify({
      id: "op-maria",
      name: "Maria",
      role: "operador",
      loggedAt: Date.now(),
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  rpcMock.mockClear();
});

describe("PdvAberturaScreen — troco zero e abertura segura (item 3)", () => {
  it('troco zero: "são R$ 0,00 de troco", com valor', async () => {
    seedOperator();
    render(
      <PdvAberturaScreen
        storeId="store-abertura"
        storeName="Loja Teste"
        openingAmount=""
        setOpeningAmount={vi.fn()}
        onOpen={vi.fn()}
        loading={false}
      />,
    );
    expect(
      await screen.findByText(/são R\$ 0,00 de troco/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/são R\$ de troco/)).not.toBeInTheDocument();
  });

  it("abertura normal: confirmação explícita e abre sem PIN", async () => {
    seedOperator();
    const onOpen = vi.fn();
    const user = userEvent.setup();
    render(
      <PdvAberturaScreen
        storeId="store-abertura"
        storeName="Loja Teste"
        openingAmount="100,00"
        setOpeningAmount={vi.fn()}
        onOpen={onOpen}
        loading={false}
        openingLimit={1000}
        lastClosingAmount={90}
      />,
    );
    await screen.findByText(/são R\$ 100,00 de troco/);
    const abrir = screen.getByRole("button", { name: /Abrir caixa/ });
    expect(abrir).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /Contei o dinheiro/ }));
    expect(abrir).not.toBeDisabled();
    await user.click(abrir);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith();
  });

  it("R$ 999.999,99: confirmação extra + PIN do gerente antes de abrir", async () => {
    seedOperator();
    const onOpen = vi.fn();
    const user = userEvent.setup();
    render(
      <PdvAberturaScreen
        storeId="store-abertura"
        storeName="Loja Teste"
        openingAmount="999.999,99"
        setOpeningAmount={vi.fn()}
        onOpen={onOpen}
        loading={false}
        openingLimit={1000}
        lastClosingAmount={100}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /bem alto|bem acima do último fechamento/,
    );
    await user.click(screen.getByRole("checkbox", { name: /Contei o dinheiro/ }));
    // Sem a confirmação extra, o botão segue travado.
    const abrir = screen.getByRole("button", { name: /Abrir caixa/ });
    expect(abrir).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /Contei de novo/ }));
    expect(abrir).not.toBeDisabled();
    await user.click(abrir);
    // Não abriu direto: veio o PIN do gerente.
    expect(onOpen).not.toHaveBeenCalled();
    expect(
      await screen.findByText("Gerente: autorizar abertura"),
    ).toBeInTheDocument();

    const joaoButtons = await screen.findAllByRole("button", { name: /João/ });
    await user.click(joaoButtons[joaoButtons.length - 1]);
    for (const d of ["1", "2", "3", "4"]) {
      await user.click(screen.getByRole("button", { name: d }));
    }
    await user.click(screen.getByRole("button", { name: /Entrar/ }));

    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(onOpen).toHaveBeenCalledWith({
      managerPin: "1234",
      manager: { id: "op-joao", name: "João" },
    });
  });
});
