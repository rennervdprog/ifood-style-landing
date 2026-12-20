import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvPaymentScreenTeste } from "../PdvPaymentScreenTeste";
import { CASH_BLOCKED_MESSAGE } from "@/pages/pdv/state/pdvDrawerLimit";

// Item 1 (reteste 19/12/2026 22h): teto R$ 50, gaveta R$ 120 — o
// banner dizia "venda em dinheiro bloqueada", mas no recebimento a
// opção Dinheiro continuava selecionável e o Confirmar ativo.
// Agora: Dinheiro desabilitado com motivo visível, Pix/cartão
// passam, dividido com parte em dinheiro não confirma.

const baseProps = {
  finalTotal: 80,
  setPaymentMethod: vi.fn(),
  cashReceived: "",
  setCashReceived: vi.fn(),
  troco: 0,
  trocoNegativo: false,
  valorFaltante: 0,
  splitMode: false,
  setSplitMode: vi.fn(),
  splitPayments: [],
  setSplitPayments: vi.fn(),
  onBack: vi.fn(),
  onConfirm: vi.fn(),
  loading: false,
  canConfirm: true,
  cashBlocked: true,
  cashBlockedReason: CASH_BLOCKED_MESSAGE,
};

describe("PdvPaymentScreenTeste — dinheiro bloqueado acima de 2× o teto", () => {
  it("Dinheiro desabilitado com motivo visível; Pix/cartão selecionáveis", async () => {
    const user = userEvent.setup();
    const setPaymentMethod = vi.fn();
    render(
      <PdvPaymentScreenTeste
        {...baseProps}
        paymentMethod="maquininha_pix"
        setPaymentMethod={setPaymentMethod}
      />,
    );

    const dinheiro = screen.getByRole("button", { name: /Dinheiro/ });
    expect(dinheiro).toBeDisabled();
    expect(
      screen.getByText("Bloqueado: gaveta acima do dobro do teto"),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Dinheiro bloqueado: gaveta acima do dobro do teto",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Pix e cartão continuam",
    );

    await user.click(dinheiro);
    expect(setPaymentMethod).not.toHaveBeenCalledWith("dinheiro");

    const pix = screen.getByRole("button", { name: /Pix/ });
    expect(pix).not.toBeDisabled();
    await user.click(pix);
    expect(setPaymentMethod).toHaveBeenCalled();
  });

  it("dinheiro já selecionado quando bloqueia: Confirmar não confirma", () => {
    render(
      <PdvPaymentScreenTeste
        {...baseProps}
        paymentMethod="dinheiro"
        canConfirm={false}
      />,
    );
    expect(
      screen.getByRole("button", { name: /Confirmar recebimento/ }),
    ).toBeDisabled();
    // Sem o painel de troco de uma venda que não pode acontecer.
    expect(screen.queryByText("Quanto o cliente entregou?")).not.toBeInTheDocument();
  });

  it("dividido com parte em dinheiro: aviso e parte nova em dinheiro barrada", () => {
    render(
      <PdvPaymentScreenTeste
        {...baseProps}
        paymentMethod=""
        splitMode
        splitPayments={[
          { method: "dinheiro", amount: 30 },
          { method: "maquininha_pix", amount: 50 },
        ]}
        canConfirm={false}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "tem parte em dinheiro",
    );
    expect(
      screen.getByRole("button", { name: /Confirmar recebimento/ }),
    ).toBeDisabled();
    // Seletor de nova parte: Dinheiro desabilitado na divisão também.
    const pickerButtons = screen.getAllByRole("button", { name: /Dinheiro/ });
    expect(pickerButtons.some((b) => (b as HTMLButtonElement).disabled)).toBe(
      true,
    );
  });

  it("dividido só Pix/cartão confirma normal", () => {
    render(
      <PdvPaymentScreenTeste
        {...baseProps}
        paymentMethod=""
        splitMode
        splitPayments={[
          { method: "maquininha_pix", amount: 50 },
          { method: "maquininha_credito", amount: 30 },
        ]}
        canConfirm
      />,
    );
    expect(
      screen.getByRole("button", { name: /Confirmar recebimento/ }),
    ).not.toBeDisabled();
  });

  it("sem bloqueio, Dinheiro volta a ser selecionável", () => {
    render(
      <PdvPaymentScreenTeste
        {...baseProps}
        paymentMethod="dinheiro"
        cashBlocked={false}
        cashReceived="80,00"
      />,
    );
    expect(screen.getByRole("button", { name: /Dinheiro/ })).not.toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
