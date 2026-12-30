import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvCancelSaleDialog } from "@/components/pdv/PdvCancelSaleDialog";

// Bug 30/12/2026 (teste do PR 1): venda #74, turno "Dono da loja"
// sem operador selecionado por PIN, motivo e PIN corretos, e o
// cancelamento recusava com "Selecione o operador do terminal
// antes de cancelar." — sem nenhuma tela para selecionar.
// Regra: sem operador, quem executa é o Dono da loja (servidor
// registra executor × autorizador separados); com operador
// selecionado, ele é o executor.

const rpcCalls: Array<{ name: string; args: any }> = [];
let cancelResult: any = { ok: true, operator_name: "Dono da loja" };

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: vi.fn(async (name: string, args: any) => {
      rpcCalls.push({ name, args });
      if (name === "pdv_cancel_sale")
        return { data: cancelResult, error: null };
      return { data: null, error: null };
    }),
  },
}));

const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { error: (...a: any[]) => toastError(...a), success: vi.fn() },
}));
vi.mock("@/lib/thermalPrint", () => ({ printCancelReceipt: vi.fn() }));

beforeEach(() => {
  rpcCalls.length = 0;
  cancelResult = { ok: true, operator_name: "Dono da loja" };
  toastError.mockClear();
});

async function confirmar(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByPlaceholderText("••••"), "1234");
  await user.click(
    screen.getByRole("button", { name: /Confirmar cancelamento/ }),
  );
}

describe("cancelar venda — operador do terminal (bug 30/12/2026)", () => {
  it("sem operador selecionado (Dono da loja) cancela com motivo e PIN", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(
      <PdvCancelSaleDialog
        open
        orderId="order-74"
        orderTotal={12}
        operatorId={null}
        operatorName="Dono da loja"
        onClose={() => {}}
        onDone={onDone}
      />,
    );
    expect(screen.getByText(/Operador: Dono da loja/)).toBeInTheDocument();
    await confirmar(user);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const call = rpcCalls.find((c) => c.name === "pdv_cancel_sale");
    expect(call?.args).toMatchObject({
      _order_id: "order-74",
      _reason: "Erro do operador",
      _operator_id: null,
    });
    expect(toastError).not.toHaveBeenCalledWith(
      expect.stringContaining("operador do terminal"),
    );
  });

  it("com operador selecionado, ele vai como executor", async () => {
    const user = userEvent.setup();
    cancelResult = { ok: true, operator_name: "Operador Comum" };
    render(
      <PdvCancelSaleDialog
        open
        orderId="order-75"
        orderTotal={12}
        operatorId="op-1"
        operatorName="Operador Comum"
        onClose={() => {}}
        onDone={() => {}}
      />,
    );
    await confirmar(user);
    await waitFor(() =>
      expect(
        rpcCalls.find((c) => c.name === "pdv_cancel_sale")?.args,
      ).toMatchObject({ _operator_id: "op-1" }),
    );
  });

  it("PIN errado recusa sem cancelar", async () => {
    const user = userEvent.setup();
    cancelResult = { ok: false, error: "pin_mismatch" };
    const onDone = vi.fn();
    render(
      <PdvCancelSaleDialog
        open
        orderId="order-76"
        orderTotal={12}
        operatorId={null}
        operatorName="Dono da loja"
        onClose={() => {}}
        onDone={onDone}
      />,
    );
    await confirmar(user);
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("PIN incorreto"),
    );
    expect(onDone).not.toHaveBeenCalled();
  });

  it("motivo Outro vazio bloqueia antes de chamar o servidor", async () => {
    const user = userEvent.setup();
    render(
      <PdvCancelSaleDialog
        open
        orderId="order-77"
        orderTotal={12}
        operatorId={null}
        operatorName="Dono da loja"
        onClose={() => {}}
        onDone={() => {}}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Outro" }));
    await confirmar(user);
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Descreva o motivo"),
    );
    expect(
      rpcCalls.find((c) => c.name === "pdv_cancel_sale"),
    ).toBeUndefined();
  });
});
