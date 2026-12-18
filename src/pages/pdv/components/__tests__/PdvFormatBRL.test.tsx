import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { formatBRL } from "@/lib/utils";
import { formatBRLDisplay } from "@/hooks/useBRLInput";
import { PdvCancelSaleDialog } from "../../../../components/pdv/PdvCancelSaleDialog";
import { PdvFechamentoScreen } from "../PdvFechamentoScreen";

// PDV Fase 3 (g) — formatação de dinheiro: valores >= R$ 1.000 mostram o
// separador de milhar (R$ 1.234,56), nunca "R$ 1234,56". Os componentes são
// renderizados de verdade; o supabase só é mockado porque o diálogo e a
// tela importam o cliente (nenhuma chamada acontece nestes testes).

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: vi.fn(),
    from: () => ({
      select: () => ({
        eq: () => ({ neq: () => Promise.resolve({ data: [], error: null }) }),
        in: () => Promise.resolve({ data: [], error: null }),
      }),
    }),
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

describe("formatBRL — separador de milhar", () => {
  it("1234.56 → R$ 1.234,56", () => {
    expect(formatBRL(1234.56)).toMatch(/1\.234,56/);
    expect(formatBRL(1234.56)).toMatch(/^R\$/);
  });

  it("valores abaixo de R$ 1.000 não ganham separador", () => {
    expect(formatBRL(49.9)).toMatch(/49,90/);
    expect(formatBRL(49.9)).not.toMatch(/\d\.\d{3},/);
  });

  it("formatBRLDisplay (valor de input, sem R$) também separa milhar", () => {
    expect(formatBRLDisplay(1234.56)).toBe("1.234,56");
  });
});

describe("PdvCancelSaleDialog — valor do cancelamento", () => {
  it("venda de R$ 1.234,56 mostra o separador de milhar", () => {
    render(
      <PdvCancelSaleDialog
        open
        orderId="order-1"
        orderTotal={1234.56}
        onClose={() => {}}
        onDone={() => {}}
      />,
    );
    expect(screen.getByText(/1\.234,56/)).toBeInTheDocument();
    expect(screen.queryByText(/1234,56/)).not.toBeInTheDocument();
  });
});

function FechamentoHarness() {
  const [closingAmount, setClosingAmount] = useState("0,00");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <PdvFechamentoScreen
        currentSession={null}
        sessionSummary={{ total_sales: 0, total_orders: 0 }}
        closingAmount={closingAmount}
        setClosingAmount={setClosingAmount}
        saldoEsperado={1234.56}
        turnoSangrias={0}
        turnoSuprimentos={0}
        blindClose={false}
        setBlindClose={() => {}}
        setDenominationCounts={() => {}}
        onBack={() => {}}
        onConfirm={() => {}}
        loading={false}
      />
    </QueryClientProvider>
  );
}

describe("PdvFechamentoScreen — valor contado", () => {
  it("o esperado de R$ 1.234,56 mostra o separador de milhar", async () => {
    const user = userEvent.setup();
    render(<FechamentoHarness />);
    // Conferência cega: antes de confirmar a contagem o esperado não aparece.
    expect(screen.queryByText(/1\.234,56/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /confirmar contagem/i }));
    // "O sistema esperava R$ 1.234,56" e a caixa "Falta R$ 1.234,56".
    expect(screen.getAllByText(/1\.234,56/).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/1234,56/)).not.toBeInTheDocument();
  });

  it("contar 6 cédulas de R$ 200 preenche o campo com 1.200,00", async () => {
    const user = userEvent.setup();
    render(<FechamentoHarness />);
    // Abre a conferência por cédula e digita 6 na primeira linha (R$ 200).
    await user.click(screen.getByRole("button", { name: /conferência por cédula/i }));
    const qtyInputs = screen.getAllByPlaceholderText("0");
    expect(qtyInputs.length).toBeGreaterThan(0);
    await user.type(qtyInputs[0], "6");
    expect(screen.getByPlaceholderText("0,00")).toHaveValue("1.200,00");
  });
});
