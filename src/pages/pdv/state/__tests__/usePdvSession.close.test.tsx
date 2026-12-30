import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { usePdvSession } from "../usePdvSession";

// A3 (Fase 2, item 2.3): o fechamento NÃO pode mais ser um update direto
// em pdv_sessions — passa pela RPC pdv_close_session, com o PIN de
// gerente verificado no servidor e guarda de sessão aberta. Estes testes
// reproduzem o gesto que falhou: fechar o caixa (e tentar fechar de novo).
// Não são só assertIsDisplayed — sem a correção, o 1º teste falha porque
// closeSession chamaria .update (sem .rpc) e o 2º falha porque o
// re-fechamento reescreveria os valores em vez de ser recusado.

const SESSION = {
  id: "session-a3",
  store_id: "store-a3",
  status: "open",
  opened_at: "2026-12-05T10:00:00.000Z",
  opening_amount: 100,
};

const rpcMock = vi.fn();
const toastError = vi.fn();
const toastSuccess = vi.fn();

function makeChain() {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.order = () => chain;
  chain.limit = () => chain;
  chain.maybeSingle = () => Promise.resolve({ data: SESSION, error: null });
  chain.single = () => Promise.resolve({ data: SESSION, error: null });
  chain.insert = () => chain;
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => makeChain(),
    rpc: (...args: any[]) => rpcMock(...args),
  },
}));

vi.mock("sonner", () => ({
  toast: { error: (...a: any[]) => toastError(...a), success: (...a: any[]) => toastSuccess(...a) },
}));

function Harness({ pin = "1234" }: { pin?: string }) {
  const { currentSession, screen, closeSession } = usePdvSession({
    storeId: "store-a3",
    userId: "user-a3",
  });
  const [result, setResult] = useState("-");
  return (
    <div>
      <p>tela:{screen}</p>
      <p>sessao:{currentSession?.id ?? "nenhuma"}</p>
      <p>resultado:{result}</p>
      <button
        onClick={async () => {
          const ok = await closeSession({
            countedAmount: 150,
            blindClose: false,
            denominationCounts: {},
            managerPin: pin,
          });
          setResult(ok?.ok ? "ok" : "falhou");
        }}
      >
        fechar caixa
      </button>
    </div>
  );
}

describe("usePdvSession.closeSession — fechamento por RPC com PIN (A3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    rpcMock.mockResolvedValue({
      data: { ok: true, session_id: "session-a3", closing_amount: 150, closing_difference: 10 },
      error: null,
    });
  });

  it("fecha pela RPC pdv_close_session com o PIN do gerente e os valores contados", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await screen.findByText("sessao:session-a3");

    // O gesto que falhou: tocar em "fechar caixa".
    await user.click(screen.getByRole("button", { name: "fechar caixa" }));

    expect(rpcMock).toHaveBeenCalledWith("pdv_close_session", {
      _session_id: "session-a3",
      _store_id: "store-a3",
      _pin: "1234",
      _counted_amount: 150,
      // Bloco 4 M2: sem _expected_amount — o servidor recalcula.
      _closing_method: "open",
      _denomination_count: null,
      _justification: null,
      _disposition: null,
      _operator_id: null,
      _operator_name: "Dono da loja",
    });
    expect(await screen.findByText("resultado:ok")).toBeInTheDocument();
    expect(screen.getByText("sessao:nenhuma")).toBeInTheDocument();
    expect(screen.getByText("tela:abertura")).toBeInTheDocument();
  });

  it("segundo fechamento é recusado e o caixa continua aberto", async () => {
    const user = userEvent.setup();
    rpcMock.mockResolvedValue({
      data: { ok: false, error: "session_already_closed" },
      error: null,
    });
    render(<Harness />);

    await screen.findByText("sessao:session-a3");
    await user.click(screen.getByRole("button", { name: "fechar caixa" }));

    expect(await screen.findByText("resultado:falhou")).toBeInTheDocument();
    // Nada foi limpo: a sessão do 1º fechamento segue intacta no estado.
    expect(screen.getByText("sessao:session-a3")).toBeInTheDocument();
    expect(screen.getByText("tela:venda")).toBeInTheDocument();
    expect(toastError).toHaveBeenCalledWith("Este caixa já foi fechado.");
  });

  it("PIN errado não fecha e mantém o caixa aberto", async () => {
    const user = userEvent.setup();
    rpcMock.mockResolvedValue({
      data: { ok: false, error: "pin_mismatch" },
      error: null,
    });
    render(<Harness />);

    await screen.findByText("sessao:session-a3");
    await user.click(screen.getByRole("button", { name: "fechar caixa" }));

    expect(await screen.findByText("resultado:falhou")).toBeInTheDocument();
    expect(screen.getByText("sessao:session-a3")).toBeInTheDocument();
    expect(toastError).toHaveBeenCalledWith("PIN de gerente incorreto.");
  });

  it("sem PIN chama a RPC: quem decide é o servidor (interruptor desligado/zero fecha)", async () => {
    const user = userEvent.setup();
    render(<Harness pin="" />);

    await screen.findByText("sessao:session-a3");
    await user.click(screen.getByRole("button", { name: "fechar caixa" }));

    expect(rpcMock).toHaveBeenCalledWith(
      "pdv_close_session",
      expect.objectContaining({ _pin: "" }),
    );
    expect(await screen.findByText("resultado:ok")).toBeInTheDocument();
  });
});
