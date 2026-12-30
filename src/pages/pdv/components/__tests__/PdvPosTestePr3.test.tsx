import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { humanizeAuditDetail } from "@/pages/pdv/auditLog";
import { PdvFechamentoScreen } from "../PdvFechamentoScreen";
import { PdvAberturaScreen } from "../PdvAberturaScreen";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import PdvTurnoConferenciaCard from "@/components/pdv/PdvTurnoConferenciaCard";

// Correções pós-teste PR 3 (30/12/2026): passo 12 falhou (sobra de
// R$ 0,21, quebra de caixa, interruptor de PIN desligado na tela e o
// fechamento voltava em silêncio), Z sem destino/justificativa,
// Auditoria duplicando motivo, modal motivo+PIN mudo sem motivo e
// resolução de pendência com PIN errado.

const rpcMock = vi.fn();
const fromMock = vi.fn();
const toastError = vi.fn();

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (...args: any[]) => rpcMock(...args),
    from: (...args: any[]) => fromMock(...args),
  },
}));

vi.mock("react-router-dom", async (importActual) => {
  const actual: any = await importActual();
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("sonner", () => ({
  toast: {
    error: (...a: any[]) => toastError(...a),
    success: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@/components/SignOutConfirm", () => ({
  default: ({ children }: any) => <>{children}</>,
}));

const PENDENCY = {
  id: "sessao-anterior",
  store_id: "store-pr3",
  status: "closed",
  closed_at: "2026-12-30T21:00:00.000Z",
  closing_difference: -0.16,
  closing_disposition: "proximo_turno",
  closing_disposition_amount_cents: -16,
  closing_adjustment_cents: 0,
  closing_justification: "Teste falta",
  closed_by_name: "Gerente Teste",
  closing_disposition_resolved_at: null,
};

function chain(rows: any[]) {
  const c: any = {};
  c.select = () => c;
  c.eq = () => c;
  c.order = () => c;
  c.limit = () => Promise.resolve({ data: rows, error: null });
  return c;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  fromMock.mockImplementation(() => chain([PENDENCY]));
  rpcMock.mockImplementation(async (name: string) => {
    if (name === "pdv_list_operators")
      return {
        data: [{ id: "gerente-1", name: "Gerente Teste", active: true, role: "gerente" }],
        error: null,
      };
    if (name === "pdv_log_audit_event") return { data: { ok: true }, error: null };
    return { data: null, error: null };
  });
});

function FechamentoHarness({ onConfirm }: { onConfirm: any }) {
  const [closingAmount, setClosingAmount] = useState("62,21");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <PdvFechamentoScreen
        currentSession={
          {
            id: "sessao-atual",
            store_id: "store-pr3",
            opened_at: "2026-12-30T19:44:00.000Z",
            opening_amount: 50,
            status: "open",
          } as any
        }
        storeId="store-pr3"
        sessionSummary={{ total_sales: 12, total_orders: 1, by_payment: { dinheiro: 12 } }}
        closingAmount={closingAmount}
        setClosingAmount={setClosingAmount}
        saldoEsperado={62}
        turnoSangrias={0}
        turnoSuprimentos={0}
        blindClose={true}
        countLock={{ sessionId: "sessao-atual", amount: "62,21" }}
        onCountLocked={vi.fn()}
        onCountUnlocked={vi.fn()}
        operatorId="gerente-1"
        operatorName="Gerente Teste"
        setDenominationCounts={vi.fn()}
        onBack={vi.fn()}
        onConfirm={onConfirm}
        loading={false}
        managerPinForDifference={false}
      />
    </QueryClientProvider>
  );
}

async function preencherSobraQuebra(user: any) {
  expect(screen.getByText(/Divergência — sobra/)).toBeInTheDocument();
  expect(
    screen.getByText(/fechar com diferença não pede PIN do gerente/),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Quebra de caixa/ }));
  await user.type(screen.getByPlaceholderText(/troco dado a mais/), "Teste sobra");
  await user.click(screen.getByRole("button", { name: /Continuar/ }));
  await user.click(await screen.findByRole("button", { name: "Fechar caixa" }));
}

describe("pós-teste PR 3 — fechamento passo 12", () => {
  it("sobra de R$ 0,21 com quebra e interruptor desligado confirma só com destino + justificativa", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn(async () => ({ ok: true }));
    render(<FechamentoHarness onConfirm={onConfirm} />);
    await preencherSobraQuebra(user);
    expect(onConfirm).toHaveBeenCalledWith("", "Teste sobra", undefined, "quebra_caixa");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("servidor exigindo PIN: erro fica na tela e o campo de PIN aparece ali mesmo", async () => {
    const user = userEvent.setup();
    const onConfirm = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: "pin_required" })
      .mockResolvedValueOnce({ ok: true });
    render(<FechamentoHarness onConfirm={onConfirm} />);
    await preencherSobraQuebra(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /pede PIN do gerente para fechar com diferença/,
    );
    const pin = screen.getByPlaceholderText("••••");
    await user.type(pin, "1234");
    await user.click(screen.getByRole("button", { name: /Continuar/ }));
    await user.click(await screen.findByRole("button", { name: "Fechar caixa" }));
    expect(onConfirm).toHaveBeenLastCalledWith(
      "1234",
      "Teste sobra",
      undefined,
      "quebra_caixa",
    );
  });

  it("erro genérico do fechamento nunca é silêncio", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn(async () => ({
      ok: false,
      error: "close_failed",
      message: "Erro ao fechar caixa.",
    }));
    render(<FechamentoHarness onConfirm={onConfirm} />);
    await preencherSobraQuebra(user);
    expect(await screen.findByRole("alert")).toHaveTextContent("Erro ao fechar caixa.");
  });
});

describe("pós-teste PR 3 — Auditoria sem duplicar", () => {
  it("justificativa embutida + reason não repete e destino vira rótulo", () => {
    const detail = humanizeAuditDetail(
      "fechar_caixa",
      "Fechamento com divergência de −R$ 0,16 · contado R$ 111,84 · esperado R$ 112,00 · destino: proximo_turno · justificativa: Teste falta · Teste falta",
    );
    expect(detail.match(/Teste falta/g)).toHaveLength(1);
    expect(detail).toContain("Deixar para o próximo turno");
    expect(detail).not.toContain("proximo_turno");
  });

  it("motivo da resolução embutido + reason não repete", () => {
    const detail = humanizeAuditDetail(
      "pendencia_caixa_resolvida",
      "Pendência de fechamento resolvida: −R$ 0,16 do turno fechado em 30/12/2026 16:26 · motivo: Conferido no teste · Conferido no teste",
    );
    expect(detail.match(/Conferido no teste/g)).toHaveLength(1);
  });
});

describe("pós-teste PR 3 — modal motivo + PIN", () => {
  it("Entrar sem motivo avisa e não verifica PIN", async () => {
    const user = userEvent.setup();
    render(
      <PdvOperatorLoginDialog
        open
        storeId="store-pr3"
        requiredRole="gerente"
        title="Motivo para limpar a venda"
        extraContent={<p>Escolha o motivo</p>}
        confirmBlocked
        onClose={vi.fn()}
        onLogin={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole("button", { name: /Gerente Teste/ }));
    // Teclado numérico do diálogo: digita 1234 e toca Entrar.
    for (const d of ["1", "2", "3", "4"]) {
      await user.click(screen.getByRole("button", { name: d }));
    }
    await user.click(screen.getByRole("button", { name: /Entrar/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Selecione o motivo para continuar",
    );
    expect(toastError).toHaveBeenCalledWith("Selecione o motivo para continuar");
    expect(rpcMock).not.toHaveBeenCalledWith(
      "pdv_verify_manager_pin",
      expect.anything(),
    );
  });
});

describe("pós-teste PR 3 — resolução de pendência", () => {
  it("PIN errado recusa com mensagem visível e pendência continua aberta", async () => {
    const user = userEvent.setup();
    rpcMock.mockImplementation(async (name: string) => {
      if (name === "pdv_resolve_closing_pendency")
        return { data: { ok: false, error: "pin_mismatch" }, error: null };
      if (name === "pdv_list_operators") return { data: [], error: null };
      return { data: null, error: null };
    });
    render(
      <PdvAberturaScreen
        storeId="store-pr3"
        storeName="Loja Teste"
        openingAmount="50,00"
        setOpeningAmount={vi.fn()}
        onOpen={vi.fn()}
        loading={false}
        managerPinForDifference={true}
      />,
    );
    expect(await screen.findByText(/Pendência do fechamento anterior/)).toBeInTheDocument();
    await user.type(
      screen.getByLabelText("Motivo da resolução da pendência"),
      "Conferido no teste",
    );
    await user.type(
      screen.getByLabelText("PIN do gerente para resolver a pendência"),
      "9999",
    );
    await user.click(screen.getByRole("button", { name: "Resolver pendência" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /PIN de gerente incorreto\. A pendência continua aberta\./,
    );
    expect(screen.getByText(/Pendência do fechamento anterior/)).toBeInTheDocument();
    expect(screen.getByText(/Falta de R\$ 0,16/)).toBeInTheDocument();
  });
});

describe("pós-teste PR 3 — Z em tela", () => {
  it("card do turno mostra destino e justificativa da falta de R$ 0,16", async () => {
    const session = {
      id: "sessao-z",
      store_id: "store-pr3",
      status: "closed",
      opened_at: "2026-12-30T19:22:00.000Z",
      closed_at: "2026-12-30T19:26:00.000Z",
      opening_amount: 100,
      closing_amount: 111.84,
      closing_difference: -0.16,
      closing_disposition: "proximo_turno",
      closing_justification: "Teste falta",
      closed_by_name: "Gerente Teste",
    };
    const movements = [
      {
        id: "mov-1",
        session_id: "sessao-z",
        type: "sale",
        payment_method: "dinheiro",
        amount: 12,
        order_id: "ord-1",
        created_at: "2026-12-30T19:24:00.000Z",
      },
    ];
    fromMock.mockImplementation((table: string) => {
      const c: any = {};
      c.select = () => c;
      c.eq = () => c;
      c.in = () => c;
      c.is = () => c;
      c.order = () => c;
      c.limit = () => Promise.resolve({ data: [], error: null });
      c.maybeSingle = () =>
        Promise.resolve({
          data: table === "pdv_sessions" ? session : null,
          error: null,
        });
      c.then = (resolve: any, reject: any) =>
        Promise.resolve({
          data: table === "pdv_movements" ? movements : [],
          error: null,
        }).then(resolve, reject);
      return c;
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PdvTurnoConferenciaCard sessionId="sessao-z" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Destino da diferença")).toBeInTheDocument();
    expect(screen.getByText("Deixar para o próximo turno")).toBeInTheDocument();
    expect(screen.getByText("Justificativa")).toBeInTheDocument();
    expect(screen.getByText("Teste falta")).toBeInTheDocument();
  });
});
