import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvCancelSaleDialog } from "@/components/pdv/PdvCancelSaleDialog";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { PdvOperatorsManager } from "@/pages/pdv/components/PdvOperatorsManager";

// F10 (Fase 4, 2026-12-06): os PINs do PDV eram digitados em inputs sem
// `type="password"` — os dígitos ficavam visíveis na tela. Estes testes
// RENDERIZAM cada diálogo/campo e afirmam que o input é `type="password"`
// (e que os dígitos digitados continuam indo para o valor, sem aparecer
// como texto). Os inputs que NÃO são PIN (nome, limite de sangria) ficam
// de fora — só os 5 campos de PIN listados na auditoria mudaram.

const MANAGER = { id: "m1", name: "Gerente", active: true, role: "gerente" };

let mockListOperatorsResult: any[] = [];

function makeChain(_table: string) {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.update = () => chain;
  chain.maybeSingle = () =>
    Promise.resolve({ data: { settings: {} }, error: null });
  chain.then = (resolve: any, reject: any) =>
    Promise.resolve({ data: null, error: null }).then(resolve, reject);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: vi.fn(async (name: string) => {
      if (name === "pdv_list_operators")
        return { data: mockListOperatorsResult, error: null };
      if (name === "pdv_verify_manager_pin")
        return {
          data: { ok: true, operator_id: "m1", operator_name: "Gerente" },
          error: null,
        };
      return { data: null, error: null };
    }),
    from: (table: string) => makeChain(table),
  },
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/thermalPrint", () => ({ printCancelReceipt: vi.fn() }));

beforeEach(() => {
  mockListOperatorsResult = [];
  window.localStorage.clear();
  // Item 6: a sessão de gerente vive no sessionStorage — sem limpar,
  // o teste seguinte já abriria Operadores liberado.
  window.sessionStorage.clear();
});

/** Digita o PIN e prova que o valor entrou mas o campo continua mascarado. */
async function typePinAndAssertMasked(
  user: ReturnType<typeof userEvent.setup>,
  input: HTMLElement,
) {
  expect(input).toHaveAttribute("type", "password");
  await user.type(input, "1234");
  expect(input).toHaveValue("1234");
  expect(input).toHaveAttribute("type", "password");
}

describe("F10 — PINs com type=password", () => {
  it("PdvCancelSaleDialog: PIN do gerente é password e aceita os dígitos", async () => {
    const user = userEvent.setup();
    render(
      <PdvCancelSaleDialog
        open
        orderId="order-f10"
        orderTotal={50}
        onClose={() => {}}
        onDone={() => {}}
      />,
    );
    const pin = screen.getByPlaceholderText("••••");
    await typePinAndAssertMasked(user, pin);
  });

  it("PdvOperatorLoginDialog (criar): PIN do novo operador é password", async () => {
    const user = userEvent.setup();
    mockListOperatorsResult = [];
    render(
      <PdvOperatorLoginDialog
        open
        storeId="store-f10"
        onClose={() => {}}
        onLogin={() => {}}
      />,
    );
    // Sem operadores, o diálogo cai no passo de criar o primeiro (gerente).
    const pin = await screen.findByPlaceholderText("••••");
    await typePinAndAssertMasked(user, pin);
    // O campo de nome ao lado NÃO é PIN: não vira password.
    expect(screen.getByPlaceholderText("Ex: Silvia")).not.toHaveAttribute(
      "type",
      "password",
    );
  });

  it("PdvOperatorLoginDialog (gate do gerente): PIN do gerente é password", async () => {
    const user = userEvent.setup();
    mockListOperatorsResult = [MANAGER];
    render(
      <PdvOperatorLoginDialog
        open
        storeId="store-f10"
        onClose={() => {}}
        onLogin={() => {}}
      />,
    );
    await screen.findByRole("button", { name: /Gerente/ });
    await user.click(
      screen.getByRole("button", { name: /Adicionar operador/ }),
    );
    const pin = await screen.findByPlaceholderText("PIN do gerente");
    await typePinAndAssertMasked(user, pin);
  });

  it("PdvOperatorsManager (novo operador): PIN do formulário é password", async () => {
    const user = userEvent.setup();
    mockListOperatorsResult = [MANAGER];
    render(<PdvOperatorsManager storeId="store-f10" />);
    // Gate do gerente: escolhe o gerente e digita o PIN no teclado.
    await user.click(
      await screen.findByRole("button", { name: /Gerente/ }),
    );
    for (const d of ["1", "2", "3", "4"]) {
      await user.click(screen.getByRole("button", { name: d }));
    }
    await user.click(screen.getByRole("button", { name: /Entrar/ }));
    await screen.findByRole("button", { name: /Novo/ });
    await user.click(screen.getByRole("button", { name: /Novo/ }));
    const pin = await screen.findByPlaceholderText("••••");
    await typePinAndAssertMasked(user, pin);
  });

  it("PdvOperatorsManager (trocar PIN): novo PIN é password", async () => {
    const user = userEvent.setup();
    mockListOperatorsResult = [MANAGER];
    render(<PdvOperatorsManager storeId="store-f10" />);
    await user.click(
      await screen.findByRole("button", { name: /Gerente/ }),
    );
    for (const d of ["1", "2", "3", "4"]) {
      await user.click(screen.getByRole("button", { name: d }));
    }
    await user.click(screen.getByRole("button", { name: /Entrar/ }));
    await screen.findByRole("button", { name: /Novo/ });
    await user.click(screen.getByTitle("Trocar PIN"));
    const pin = await screen.findByPlaceholderText("••••");
    await typePinAndAssertMasked(user, pin);
    // Item 1 do reteste: o campo "sangria sem PIN até R$ 200" saiu —
    // sangria/suprimento sempre pedem PIN do gerente, qualquer valor.
    expect(screen.queryByPlaceholderText("200")).toBeNull();
    expect(
      screen.getByText(/sempre pedem o PIN do gerente, qualquer/),
    ).toBeInTheDocument();
  });
});
