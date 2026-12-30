import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyClosing,
  closingDispositionLabel,
  closingPendencyCents,
  isOpenClosingPendency,
  isValidClosingDisposition,
} from "@/pages/pdv/fechamentoCego";
import {
  AUDIT_AUTHORIZER_KINDS,
  auditEventLabel,
  mergeAuditItems,
  type AuditItem,
} from "@/pages/pdv/auditLog";
import { printZReport } from "@/lib/thermalPrint";
import { PdvAberturaScreen } from "../PdvAberturaScreen";
import { PdvFechamentoScreen } from "../PdvFechamentoScreen";

// PR 3 do pacote P0 (30/12/2026): fechamento cego de verdade +
// destino da divergência. Valores do aceite: esperado R$ 149,79,
// contado R$ 149,63, falta de R$ 0,16.

const PENDENCY = {
  id: "sessao-anterior",
  store_id: "store-pr3",
  status: "closed",
  closed_at: "2026-12-30T21:00:00.000Z",
  closing_difference: -0.16,
  closing_disposition: "proximo_turno",
  closing_disposition_amount_cents: -16,
  closing_adjustment_cents: 0,
  closing_justification: "faltou troco",
  closed_by_name: "Operador Ensaio",
  closing_disposition_resolved_at: null,
};

const rpcMock = vi.fn();
const fromMock = vi.fn();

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
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/components/SignOutConfirm", () => ({
  default: ({ children }: any) => <>{children}</>,
}));

function pendencyChain(rows: any[]) {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.order = () => chain;
  chain.limit = () => Promise.resolve({ data: rows, error: null });
  return chain;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
  vi.stubGlobal("print", vi.fn());
  fromMock.mockImplementation(() => pendencyChain([PENDENCY]));
  rpcMock.mockImplementation(async (name: string) => {
    if (name === "pdv_list_operators") return { data: [], error: null };
    if (name === "pdv_resolve_closing_pendency")
      return { data: { ok: true, session_id: PENDENCY.id }, error: null };
    if (name === "pdv_verify_manager_pin")
      return {
        data: { ok: true, operator_id: "gerente-1", operator_name: "Gerente Teste" },
        error: null,
      };
    if (name === "pdv_log_audit_event") return { data: { ok: true }, error: null };
    return { data: null, error: null };
  });
});

describe("PR 3 — destino obrigatório e pendência nomeada", () => {
  it("falta de R$ 0,16 exige destino; zero não pede nada", () => {
    const falta = classifyClosing(149.63, 149.79);
    expect(falta.diffCents).toBe(-16);
    expect(isValidClosingDisposition(falta, null)).toBe(false);
    expect(isValidClosingDisposition(falta, "quebra_caixa")).toBe(true);
    expect(isValidClosingDisposition(falta, "proximo_turno")).toBe(true);
    const zero = classifyClosing(149.79, 149.79);
    expect(isValidClosingDisposition(zero, null)).toBe(true);
    expect(closingDispositionLabel("quebra_caixa")).toBe("Quebra de caixa");
    expect(closingDispositionLabel("proximo_turno")).toBe(
      "Pendência para o próximo turno",
    );
    expect(closingDispositionLabel(null)).toBeNull();
  });

  it("pendência aberta soma ajuste pós-fechamento sem virar esperado", () => {
    expect(isOpenClosingPendency(PENDENCY)).toBe(true);
    expect(closingPendencyCents(PENDENCY)).toBe(-16);
    const comAjuste = { ...PENDENCY, closing_adjustment_cents: 1200 };
    expect(closingPendencyCents(comAjuste)).toBe(1184);
    expect(isOpenClosingPendency(comAjuste)).toBe(true);
    // Quebra encerra ali; resolvida some; legado sem destino/ajuste não vira pendência.
    expect(
      isOpenClosingPendency({ ...PENDENCY, closing_disposition: "quebra_caixa" }),
    ).toBe(false);
    expect(
      isOpenClosingPendency({
        ...PENDENCY,
        closing_disposition_resolved_at: "2026-12-31T10:00:00.000Z",
      }),
    ).toBe(false);
    expect(
      isOpenClosingPendency({
        status: "closed",
        closing_difference: -5,
        closing_disposition: null,
        closing_adjustment_cents: 0,
      }),
    ).toBe(false);
    // Ajuste sem destino (cancelamento pós-fechamento) vira pendência.
    expect(
      isOpenClosingPendency({
        status: "closed",
        closing_difference: 0,
        closing_disposition: null,
        closing_adjustment_cents: 1200,
      }),
    ).toBe(true);
  });

  it("tipos novos da Auditoria têm rótulo, autorizador e não deduplicam entre si", () => {
    for (const kind of [
      "pendencia_caixa_resolvida",
      "ajuste_fechamento",
      "recontagem_caixa",
    ]) {
      expect(auditEventLabel(kind)).not.toBe("Registro do caixa");
      expect(AUDIT_AUTHORIZER_KINDS.has(kind)).toBe(true);
    }
    const base = (partial: Partial<AuditItem>): AuditItem => ({
      id: "x",
      kind: "fechar_caixa",
      at: "2026-12-30T21:00:00Z",
      operatorName: "Operador Ensaio",
      detail: "",
      amount: 0.16,
      referenceId: "sessao-anterior",
      ...partial,
    });
    const merged = mergeAuditItems([
      [
        base({ id: "1", kind: "fechar_caixa" }),
        base({ id: "2", kind: "pendencia_caixa_resolvida" }),
        base({ id: "3", kind: "ajuste_fechamento" }),
        base({ id: "4", kind: "recontagem_caixa" }),
        base({ id: "5", kind: "recontagem_caixa" }),
      ],
    ]);
    // Fatos distintos com a mesma referência continuam distintos;
    // recontagem repetida é fato novo.
    expect(merged).toHaveLength(5);
  });

  it("Z final mostra esperado, contado, falta de R$ 0,16 e destino", () => {
    printZReport(
      {
        sessionId: "sessao-anterior",
        openedAt: "2026-12-30T10:00:00.000Z",
        closedAt: "2026-12-30T21:00:00.000Z",
        operator: "Operador Ensaio",
        openingAmount: 100,
        totalSales: 49.79,
        totalOrders: 1,
        ticketMedio: 49.79,
        byPayment: { dinheiro: 49.79 },
        sangrias: 0,
        suprimentos: 0,
        expectedCash: 149.79,
        countedCash: 149.63,
        difference: -0.16,
        justification: "faltou troco",
        disposition: "proximo_turno",
        blindClose: true,
      },
      "Loja Teste",
    );
    const html =
      document.getElementById("thermal-print-container")?.innerHTML ?? "";
    expect(html).toContain("Dinheiro esperado");
    expect(html).toContain("149,79");
    expect(html).toContain("149,63");
    expect(html).toContain("0,16");
    expect(html).toContain("Destino da diferença");
    expect(html).toContain("Pendência para o próximo turno");
    expect(html).toContain("faltou troco");
    expect(html).not.toContain("esperado oculto");
  });

  it("página mantém cego constante, trava no pai e manda destino/executor", () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
    const page = read("src/pages/PdvPageTeste.tsx");
    expect(page).toContain("const blindClose = true;");
    expect(page).not.toContain("setBlindClose(false)");
    expect(page).toContain("closingCountLock");
    expect(page).toContain("disposition: disposition ?? null");
    expect(page).toContain("operatorName,");
    const screen = read("src/pages/pdv/components/PdvFechamentoScreen.tsx");
    expect(screen).toContain("Destino da diferença");
    expect(screen).toContain("recontagem_caixa");
    expect(screen).toContain("pdv_verify_manager_pin");
    const abertura = read("src/pages/pdv/components/PdvAberturaScreen.tsx");
    expect(abertura).toContain("pdv_resolve_closing_pendency");
    expect(abertura).toContain("Deixar para depois");
    expect(abertura).toContain("não entra no troco inicial");
  });
});

describe("PR 3 — tela de fechamento com trava do pai", () => {
  function FechamentoHarness({
    onConfirm,
    onCountUnlocked,
  }: {
    onConfirm: any;
    onCountUnlocked?: any;
  }) {
    const [closingAmount, setClosingAmount] = useState("149,63");
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return (
      <QueryClientProvider client={qc}>
        <PdvFechamentoScreen
          currentSession={
            {
              id: "sessao-atual",
              store_id: "store-pr3",
              opened_at: "2026-12-30T10:00:00.000Z",
              opening_amount: 100,
              status: "open",
            } as any
          }
          storeId="store-pr3"
          sessionSummary={{ total_sales: 49.79, total_orders: 1, by_payment: { dinheiro: 49.79 } }}
          closingAmount={closingAmount}
          setClosingAmount={setClosingAmount}
          saldoEsperado={149.79}
          turnoSangrias={0}
          turnoSuprimentos={0}
          blindClose={true}
          countLock={{ sessionId: "sessao-atual", amount: "149,63" }}
          onCountLocked={vi.fn()}
          onCountUnlocked={onCountUnlocked || vi.fn()}
          operatorId="operador-1"
          operatorName="Operador Ensaio"
          setDenominationCounts={vi.fn()}
          onBack={vi.fn()}
          onConfirm={onConfirm}
          loading={false}
        />
      </QueryClientProvider>
    );
  }

  it("reentrar com trava não destrava: destino + justificativa liberam e vão no confirmar", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<FechamentoHarness onConfirm={onConfirm} />);

    // Contagem já confirmada (trava do pai): esperado visível, sem
    // campo de contagem para ajustar depois de ver.
    expect(screen.getByText(/O sistema esperava/)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("0,00")).not.toBeInTheDocument();
    expect(screen.getByText(/Divergência — falta/)).toBeInTheDocument();

    const continuar = screen.getByRole("button", { name: /Continuar/ });
    expect(continuar).toBeDisabled();

    await user.click(
      screen.getByRole("button", { name: /Deixar para o próximo turno/ }),
    );
    expect(continuar).toBeDisabled();
    await user.type(
      screen.getByPlaceholderText(/troco dado a mais/),
      "faltou troco",
    );
    expect(continuar).not.toBeDisabled();
    await user.click(continuar);
    await user.click(
      await screen.findByRole("button", { name: "Fechar caixa" }),
    );
    expect(onConfirm).toHaveBeenCalledWith(
      "",
      "faltou troco",
      undefined,
      "proximo_turno",
    );
  });

  it("recontar pede PIN + motivo, audita e só então destrava", async () => {
    const user = userEvent.setup();
    const onCountUnlocked = vi.fn();
    render(
      <FechamentoHarness onConfirm={vi.fn()} onCountUnlocked={onCountUnlocked} />,
    );
    await user.click(
      screen.getByRole("button", {
        name: /Recontar \(pede PIN do gerente e motivo\)/,
      }),
    );
    await user.type(
      screen.getByPlaceholderText("Motivo da recontagem *"),
      "contei errado",
    );
    await user.type(screen.getByPlaceholderText("PIN do gerente *"), "1234");
    await user.click(
      screen.getByRole("button", { name: "Autorizar recontagem" }),
    );
    await waitFor(() => expect(onCountUnlocked).toHaveBeenCalled());
    expect(rpcMock).toHaveBeenCalledWith("pdv_verify_manager_pin", {
      _store_id: "store-pr3",
      _pin: "1234",
    });
    expect(rpcMock).toHaveBeenCalledWith(
      "pdv_log_audit_event",
      expect.objectContaining({
        _payload: expect.objectContaining({
          event_type: "recontagem_caixa",
          operator_id: "operador-1",
          operator_name: "Operador Ensaio",
          authorized_by_operator_id: "gerente-1",
          authorized_by_name: "Gerente Teste",
          reason: "contei errado",
          reference_id: "sessao-atual",
        }),
      }),
    );
    // Destravou: campo de contagem volta.
    expect(screen.getByPlaceholderText("0,00")).toBeInTheDocument();
  });
});

describe("PR 3 — pendência na abertura", () => {
  function renderAbertura(setOpeningAmount = vi.fn()) {
    render(
      <PdvAberturaScreen
        storeId="store-pr3"
        storeName="Loja Teste"
        openingAmount="150,00"
        setOpeningAmount={setOpeningAmount}
        onOpen={vi.fn()}
        loading={false}
        managerPinForDifference={true}
      />,
    );
    return setOpeningAmount;
  }

  it("mostra falta de R$ 0,16 ao lado da conta e resolve com motivo + PIN sem mexer no troco", async () => {
    const user = userEvent.setup();
    const setOpeningAmount = renderAbertura();
    expect(
      await screen.findByText(/Pendência do fechamento anterior/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Falta de R\$ 0,16/)).toBeInTheDocument();
    expect(screen.getByText(/não entra no troco inicial/)).toBeInTheDocument();
    expect(screen.getByText(/Justificativa: faltou troco/)).toBeInTheDocument();

    setOpeningAmount.mockClear();
    await user.type(
      screen.getByLabelText("Motivo da resolução da pendência"),
      "achei a moeda",
    );
    await user.type(
      screen.getByLabelText("PIN do gerente para resolver a pendência"),
      "1234",
    );
    await user.click(
      screen.getByRole("button", { name: "Resolver pendência" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText(/Pendência do fechamento anterior/),
      ).not.toBeInTheDocument(),
    );
    expect(rpcMock).toHaveBeenCalledWith("pdv_resolve_closing_pendency", {
      _session_id: "sessao-anterior",
      _store_id: "store-pr3",
      _pin: "1234",
      _reason: "achei a moeda",
      _operator_id: null,
      _operator_name: "Dono da loja",
      _current_session_id: null,
    });
    // Resolver não altera o troco inicial digitado.
    expect(setOpeningAmount).not.toHaveBeenCalled();
  });

  it("deixar para depois é explícito e não resolve nada", async () => {
    const user = userEvent.setup();
    renderAbertura();
    await screen.findByText(/Pendência do fechamento anterior/);
    await user.click(
      screen.getByRole("button", { name: "Deixar para depois" }),
    );
    expect(
      screen.getByText(/Deixada para depois — continua pendente/),
    ).toBeInTheDocument();
    expect(rpcMock).not.toHaveBeenCalledWith(
      "pdv_resolve_closing_pendency",
      expect.anything(),
    );
  });
});
