import { describe, it, expect, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvStatusBar } from "../PdvStatusBar";
import { PdvShortcutsDialog } from "../PdvShortcutsDialog";
import { PdvMovementDialog } from "../PdvMovementDialog";
import { PdvTopbar } from "../PdvTopbar";

// Fase 3 (f) — rótulos divergentes unificados. Um termo único por conceito
// em todo o PDV; a tabela de termos é a decisão do Renner no PR. Estes
// testes travam os rótulos: se alguém reintroduzir um termo antigo
// ("Fundo de troco", "Reforço", "Fechar o caixa", "N vendas" como contagem),
// eles quebram. Não é só assertIsDisplayed — os botões de motivo são
// clicados e o slug interno enviado é conferido (o slug NÃO muda, só o
// rótulo visível).

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { signOut: vi.fn() } },
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ signOut: vi.fn() }),
}));

function renderMovementDialog(type: "sangria" | "suprimento") {
  const setMovReason = vi.fn();
  render(
    <PdvMovementDialog
      type={type}
      movValue=""
      setMovValue={() => {}}
      movDesc=""
      setMovDesc={() => {}}
      movReason=""
      setMovReason={setMovReason}
      loading={false}
      onCancel={() => {}}
      onConfirm={() => {}}
    />
  );
  return { setMovReason };
}

describe("PDV Fase 3 (f) — rótulos unificados", () => {
  it("barra de status usa Receber / Suprimento / Finalizar venda / Fechar caixa", () => {
    render(<PdvStatusBar />);

    expect(screen.getByText("Receber")).toBeInTheDocument();
    expect(screen.getByText("Suprimento")).toBeInTheDocument();
    expect(screen.getByText("Finalizar venda")).toBeInTheDocument();
    expect(screen.getByText("Fechar caixa")).toBeInTheDocument();

    expect(screen.queryByText("Pagamento")).not.toBeInTheDocument();
    expect(screen.queryByText("Reforço")).not.toBeInTheDocument();
    expect(screen.queryByText("Fechar o caixa")).not.toBeInTheDocument();
  });

  it("diálogo de atalhos usa Suprimento e Fechar caixa (sem o parêntese nem 'Iniciar')", () => {
    render(<PdvShortcutsDialog onClose={() => {}} />);

    expect(screen.getByText("Suprimento")).toBeInTheDocument();
    expect(screen.getByText("Finalizar venda")).toBeInTheDocument();
    expect(screen.getByText("Fechar caixa")).toBeInTheDocument();

    expect(screen.queryByText("Suprimento (reforço de caixa)")).not.toBeInTheDocument();
    expect(screen.queryByText("Iniciar fechamento de caixa")).not.toBeInTheDocument();
  });

  it("diálogo de suprimento mostra 'Troco inicial' e 'Suprimento' e mantém o slug reforco_troco", async () => {
    const user = userEvent.setup();
    const { setMovReason } = renderMovementDialog("suprimento");

    expect(screen.getByText("Troco inicial")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Ex: Suprimento")).toBeInTheDocument();
    expect(screen.queryByText("Reforço de troco")).not.toBeInTheDocument();

    // O gesto: tocar no motivo envia o slug interno de sempre — só o
    // rótulo visível mudou.
    await user.click(screen.getByRole("button", { name: "Suprimento" }));
    expect(setMovReason).toHaveBeenCalledWith("reforco_troco");
  });

  it("diálogo de sangria mostra 'Retirada do dono' e o subtítulo 'Sangria — retirada de dinheiro do caixa'", async () => {
    const user = userEvent.setup();
    const { setMovReason } = renderMovementDialog("sangria");

    expect(screen.getByText("Sangria — retirada de dinheiro do caixa")).toBeInTheDocument();
    expect(screen.queryByText("Retirada de dinheiro do caixa")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retirada do dono" }));
    expect(setMovReason).toHaveBeenCalledWith("retirada_dono");
  });

  it("topbar conta pedidos ('3 pedidos'), nunca '3 vendas'", () => {
    render(
      <MemoryRouter>
        <PdvTopbar
          storeName="Loja Teste"
          turnoVendasCount={3}
          turnoVendido={100}
          ticketMedio={0}
          loading={false}
          onShowShortcuts={() => {}}
          onSuprimento={() => {}}
          onSangria={() => {}}
          onFechar={() => {}}
        />
      </MemoryRouter>
    );

    expect(screen.getByText(/3 pedidos/)).toBeInTheDocument();
    expect(screen.queryByText(/3 vendas/)).not.toBeInTheDocument();
  });
});
