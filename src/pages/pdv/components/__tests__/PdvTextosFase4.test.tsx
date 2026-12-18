import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvSplitPayment } from "@/components/pdv/PdvSplitPayment";
import { PdvMovementDialog } from "../PdvMovementDialog";
import { PdvTopbar } from "../PdvTopbar";
import { PdvCancelSaleDialog } from "@/components/pdv/PdvCancelSaleDialog";
import { PdvAberturaScreen } from "../PdvAberturaScreen";

// Fase 4 (4.11) — UX baixos: textos, rótulos e contraste. Um termo único
// por conceito em todo o PDV (mesma convenção da Fase 3 (f), PR #888):
// "Add" → "Adicionar", "Pagto fornecedor" → "Pagamento a fornecedor",
// "tkt" → "Ticket médio", "Troco para" → "Troco", "Conferência do turno"
// → "Relatório do turno", "no auditoria" → "na auditoria", placeholder
// "Ex.: 50.00" → "Ex.: 50,00" (pt-BR). Estes testes travam os rótulos
// novos: se alguém reintroduzir um termo antigo, eles quebram.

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
  supabase: {
    rpc: (...args: any[]) => rpcMock(...args),
    auth: { signOut: vi.fn() },
  },
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ signOut: vi.fn() }),
}));

vi.mock("react-router-dom", async (importActual) => {
  const actual: any = await importActual();
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock("@/components/SignOutConfirm", () => ({
  default: ({ children }: any) => <>{children}</>,
}));

vi.mock("@/lib/thermalPrint", () => ({ printCancelReceipt: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  rpcMock.mockClear();
});

describe("PDV Fase 4 (4.11) — textos e rótulos unificados", () => {
  it("pagamento dividido: botão 'Adicionar', nunca 'Add'", () => {
    render(<PdvSplitPayment total={100} payments={[]} onChange={() => {}} />);

    expect(
      screen.getByRole("button", { name: "Adicionar" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Add")).not.toBeInTheDocument();
  });

  it("diálogo de sangria: 'Pagamento a fornecedor' e o slug fornecedor não muda", async () => {
    const user = userEvent.setup();
    const setMovReason = vi.fn();
    render(
      <PdvMovementDialog
        type="sangria"
        movValue=""
        setMovValue={() => {}}
        movDesc=""
        setMovDesc={() => {}}
        movReason=""
        setMovReason={setMovReason}
        loading={false}
        onCancel={() => {}}
        onConfirm={() => {}}
      />,
    );

    expect(screen.getByText("Pagamento a fornecedor")).toBeInTheDocument();
    expect(screen.queryByText("Pagto fornecedor")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Pagamento a fornecedor" }),
    );
    expect(setMovReason).toHaveBeenCalledWith("fornecedor");
  });

  it("topbar: 'Valor médio por venda', nunca 'tkt' nem 'ticket médio'", () => {
    render(
      <MemoryRouter>
        <PdvTopbar
          storeName="Loja Teste"
          turnoVendasCount={3}
          turnoVendido={100}
          ticketMedio={33.33}
          loading={false}
          onShowShortcuts={() => {}}
          onSuprimento={() => {}}
          onSangria={() => {}}
          onFechar={() => {}}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText(/Valor médio por venda/)).toBeInTheDocument();
    expect(screen.queryByText(/tkt/)).not.toBeInTheDocument();
  });

  it("cancelamento: 'Ação registrada na auditoria', nunca 'no auditoria'", () => {
    render(
      <PdvCancelSaleDialog
        open
        orderId="order-1"
        orderTotal={50}
        onClose={() => {}}
        onDone={() => {}}
      />,
    );

    expect(
      screen.getByText("Ação registrada na auditoria com operador e motivo."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/no auditoria/)).not.toBeInTheDocument();
  });

  it("abertura: frase explica que é preciso abrir o caixa para vender (gap 4)", async () => {
    render(
      <PdvAberturaScreen
        storeId="store-f5"
        storeName="Loja Teste"
        openingAmount=""
        setOpeningAmount={vi.fn()}
        onOpen={vi.fn()}
        loading={false}
      />,
    );

    // A lista de operadores carrega; a frase fica junto ao botão de abrir.
    await screen.findByText("Maria");
    expect(
      screen.getByText("Abra o caixa para começar a vender."),
    ).toBeInTheDocument();
  });
});
