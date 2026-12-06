import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvAberturaScreen } from "../PdvAberturaScreen";

// F5 (Fase 3): a edição rápida da tela de abertura promovia qualquer
// operador a gerente sem PIN — o saveEdit chamava pdv_upsert_operator
// direto. Agora, tocar em "Gerente" → "Salvar" exige o PIN de um gerente
// (mesmo padrão da aba Operadores) ANTES da RPC ser chamada. Mudar para
// "operador" continua sem PIN.

const OPERATORS = [
  { id: "op-maria", name: "Maria", active: true, role: "operador" },
  { id: "op-joao", name: "João", active: true, role: "gerente" },
];

const rpcMock = vi.fn();
rpcMock.mockImplementation(async (name: string, _params?: any) => {
  if (name === "pdv_list_operators") return { data: OPERATORS, error: null };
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

function renderScreen() {
  return render(
    <PdvAberturaScreen
      storeId="store-f5"
      storeName="Loja Teste"
      openingAmount=""
      setOpeningAmount={vi.fn()}
      onOpen={vi.fn()}
      loading={false}
    />
  );
}

beforeEach(() => {
  localStorage.clear();
  rpcMock.mockClear();
});

describe("PdvAberturaScreen — promoção a gerente exige PIN (F5)", () => {
  it("tocar em Gerente → Salvar abre o diálogo de PIN ANTES da RPC", async () => {
    const user = userEvent.setup();
    renderScreen();

    // A lista de operadores carrega.
    await screen.findByText("Maria");

    // O gesto que falhava: lápis → Gerente → Salvar.
    await user.click(screen.getByRole("button", { name: "Editar nome de Maria" }));
    await user.click(screen.getByRole("button", { name: "Gerente" }));
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    // O diálogo de PIN de gerente aparece…
    expect(await screen.findByText("Autorização do gerente")).toBeInTheDocument();
    // …e a RPC de salvar NÃO foi chamada sem o PIN.
    expect(rpcMock).not.toHaveBeenCalledWith(
      "pdv_upsert_operator",
      expect.anything()
    );
  });

  it("manter como Operador → Salvar chama a RPC direto, sem PIN", async () => {
    const user = userEvent.setup();
    renderScreen();

    await screen.findByText("Maria");

    await user.click(screen.getByRole("button", { name: "Editar nome de Maria" }));
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    await waitFor(() =>
      expect(rpcMock).toHaveBeenCalledWith(
        "pdv_upsert_operator",
        expect.objectContaining({ _role: "operador" })
      )
    );
    expect(screen.queryByText("Autorização do gerente")).not.toBeInTheDocument();
  });
});
