import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvAberturaScreen } from "../PdvAberturaScreen";

// Item 2 (19/12/2026): em "Quem está no caixa?", o lápis abria a
// edição de nome/função SEM PIN — dava para renomear qualquer um,
// rebaixar gerente e (na tela) trocar operador para gerente, sem
// auditoria. Agora: o lápis só abre com PIN de gerente (ou sessão de
// gerente viva, item 6) e SALVAR sempre pede PIN fresco, qualquer
// mudança, gravando pela RPC segura com auditoria do autorizador.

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
  if (name === "pdv_upsert_operator_secure")
    return { data: { ok: true, id: "op-maria" }, error: null };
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

/** No diálogo de PIN: escolhe o gerente e digita 1234 no teclado. */
async function authorizeAsManager(user: ReturnType<typeof userEvent.setup>) {
  // O João aparece na lista da tela e no diálogo de PIN (o último).
  const joaoButtons = await screen.findAllByRole("button", { name: /João/ });
  await user.click(joaoButtons[joaoButtons.length - 1]);
  for (const d of ["1", "2", "3", "4"]) {
    await user.click(screen.getByRole("button", { name: d }));
  }
  await user.click(screen.getByRole("button", { name: /Entrar/ }));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  rpcMock.mockClear();
});

describe("PdvAberturaScreen — editar operador exige PIN do gerente (item 2)", () => {
  it("sem PIN, o lápis NÃO abre a edição", async () => {
    const user = userEvent.setup();
    renderScreen();

    await screen.findByText("Maria");
    await user.click(screen.getByRole("button", { name: "Editar nome de Maria" }));

    // Veio o PIN do gerente, não o formulário de edição.
    expect(await screen.findByText("Autorização do gerente")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Salvar" })).not.toBeInTheDocument();
    expect(rpcMock).not.toHaveBeenCalledWith(
      "pdv_upsert_operator_secure",
      expect.anything()
    );
    expect(rpcMock).not.toHaveBeenCalledWith(
      "pdv_upsert_operator",
      expect.anything()
    );
  });

  it("com PIN abre, promove e salvar pede PIN fresco antes da RPC", async () => {
    const user = userEvent.setup();
    renderScreen();

    await screen.findByText("Maria");
    await user.click(screen.getByRole("button", { name: "Editar nome de Maria" }));
    await authorizeAsManager(user);

    // Formulário abriu depois do PIN.
    await user.click(await screen.findByRole("button", { name: "Gerente" }));
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    // Salvar pede PIN de novo — e a RPC ainda não foi chamada.
    expect(
      await screen.findByText("Gerente: confirmar e salvar")
    ).toBeInTheDocument();
    expect(rpcMock).not.toHaveBeenCalledWith(
      "pdv_upsert_operator_secure",
      expect.anything()
    );

    await authorizeAsManager(user);

    await waitFor(() =>
      expect(rpcMock).toHaveBeenCalledWith(
        "pdv_upsert_operator_secure",
        expect.objectContaining({
          _id: "op-maria",
          _role: "gerente",
          _manager_pin: "1234",
        })
      )
    );
  });

  it("só renomear (manter Operador) também pede PIN ao salvar", async () => {
    const user = userEvent.setup();
    renderScreen();

    await screen.findByText("Maria");
    await user.click(screen.getByRole("button", { name: "Editar nome de Maria" }));
    await authorizeAsManager(user);

    await user.click(await screen.findByRole("button", { name: "Salvar" }));

    expect(
      await screen.findByText("Gerente: confirmar e salvar")
    ).toBeInTheDocument();
    expect(rpcMock).not.toHaveBeenCalledWith(
      "pdv_upsert_operator_secure",
      expect.anything()
    );
    expect(rpcMock).not.toHaveBeenCalledWith(
      "pdv_upsert_operator",
      expect.anything()
    );
  });

  it("sessão de gerente viva abre a edição direto, mas salvar pede PIN", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(
      "pdv:manager-session:store-f5",
      JSON.stringify({
        operatorId: null,
        authorizedById: "op-joao",
        authorizedByName: "João",
        authorizedAt: Date.now(),
        until: Date.now() + 5 * 60 * 1000,
        ttlMinutes: 5,
      })
    );
    renderScreen();

    await screen.findByText("Maria");
    await user.click(screen.getByRole("button", { name: "Editar nome de Maria" }));

    // Abriu sem novo PIN (item 6)…
    await user.click(await screen.findByRole("button", { name: "Salvar" }));
    // …mas a escrita continua pedindo PIN fresco (item 2).
    expect(
      await screen.findByText("Gerente: confirmar e salvar")
    ).toBeInTheDocument();
  });
});
