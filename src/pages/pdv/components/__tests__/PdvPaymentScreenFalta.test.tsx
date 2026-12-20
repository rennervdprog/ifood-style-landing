import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { PdvPaymentScreenTeste } from "../PdvPaymentScreenTeste";

// PDV Fase 4 (D6): o campo "FALTA" mostrava sempre R$ 0,00 quando o valor
// recebido era menor que o total. Causa raiz: `usePdvCart` clampava o troco
// com `Math.max(0, cashVal - finalTotal)` e a tela exibia
// `Math.abs(troco)` — ou seja, `Math.abs(0)`. A correção calcula o valor
// que falta (`valorFaltante = total - recebido`) e a tela o exibe.
//
// Estes testes renderizam a tela real com os valores que o hook real
// produziria (mesma fiação de `PdvPageTeste`), sem replicar o cálculo.

const baseProps = {
  finalTotal: 47.5,
  paymentMethod: "dinheiro",
  setPaymentMethod: vi.fn(),
  setCashReceived: vi.fn(),
  splitMode: false,
  setSplitMode: vi.fn(),
  splitPayments: [],
  setSplitPayments: vi.fn(),
  onBack: vi.fn(),
  onConfirm: vi.fn(),
  loading: false,
  canConfirm: true,
};

describe("PdvPaymentScreenTeste — FALTA mostra o valor que falta (D6)", () => {
  it("valor insuficiente: FALTA R$ 2,50 (total R$ 47,50, recebido R$ 45,00)", () => {
    render(
      <PdvPaymentScreenTeste
        {...baseProps}
        cashReceived="45,00"
        troco={0}
        trocoNegativo
        valorFaltante={2.5}
      />
    );

    expect(screen.getByText("Falta")).toBeInTheDocument();
    // Resíduos boutique item 1: "faltam R$ 2,50" + número grande
    expect(screen.getByText(/faltam R\$ 2,50/)).toBeInTheDocument();
    expect(screen.getAllByText(/2,50/).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("Troco")).not.toBeInTheDocument();
  });

  it("valor maior (T3): troco R$ 2,50 (total R$ 47,50, recebido R$ 50,00)", () => {
    render(
      <PdvPaymentScreenTeste
        {...baseProps}
        cashReceived="50,00"
        troco={2.5}
        trocoNegativo={false}
        valorFaltante={0}
      />
    );

    expect(screen.getByText("Troco")).toBeInTheDocument();
    expect(screen.getByText(/2,50/)).toBeInTheDocument();
    expect(screen.queryByText("Falta")).not.toBeInTheDocument();
  });

  it("valor exato: troco R$ 0,00, sem FALTA", () => {
    render(
      <PdvPaymentScreenTeste
        {...baseProps}
        cashReceived="47,50"
        troco={0}
        trocoNegativo={false}
        valorFaltante={0}
      />
    );

    expect(screen.getByText("Troco")).toBeInTheDocument();
    expect(screen.getByText(/0,00/)).toBeInTheDocument();
    expect(screen.queryByText("Falta")).not.toBeInTheDocument();
  });
});
