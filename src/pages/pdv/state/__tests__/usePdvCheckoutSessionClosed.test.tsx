import { describe, it, expect, beforeEach, vi } from "vitest";
import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePdvCheckout } from "../usePdvCheckout";
import { list as listOutbox } from "../pdvOutbox";

// F4-seg (Fase 3) — o fallback do checkout não pode contornar a
// sessão fechada.
//
// Antes da correção, quando a RPC `pdv_finalize_sale` recusava com
// "Sessão de PDV não está aberta" (migration
// 20261112160000:76-77), a mensagem não casava com o regex de rede,
// `shouldQueueOffline` ficava falso e o código caía no fallback
// `if (!orderId)` — gravando pedido + itens + movimentos por inserts
// diretos, sem checar a sessão. Estes testes fixam: recusa de
// negócio = toast + SEM venda, SEM insert, SEM fila; só rede/timeout
// enfileira. Bloco 2 (E2E 18/12): o fallback de inserts diretos foi
// removido (escrita direta fechada no banco) — "função inexistente"
// também recusa a venda, sem insert nenhum.

const toastMock = vi.hoisted(() => {
  const fn: any = vi.fn();
  fn.success = vi.fn();
  fn.error = vi.fn();
  fn.warning = vi.fn();
  fn.info = vi.fn();
  fn.dismiss = vi.fn();
  return fn;
});

vi.mock("sonner", () => ({ toast: toastMock }));

const rpcState = vi.hoisted(() => ({
  mode: "ok" as
    | "ok"
    | "session-closed"
    | "throw-session-closed"
    | "network"
    | "function-missing",
  insertCalls: [] as string[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: "user-1" } } }),
      getSession: async () => ({ data: { session: { user: { id: "user-1" } } } }),
    },
    rpc: async (name: string) => {
      if (name !== "pdv_finalize_sale") return { data: true, error: null };
      if (rpcState.mode === "session-closed") {
        return { data: null, error: { message: "Sessão de PDV não está aberta" } };
      }
      if (rpcState.mode === "throw-session-closed") {
        throw new Error("Sessão de PDV não está aberta");
      }
      if (rpcState.mode === "network") {
        return { data: null, error: { message: "Failed to fetch" } };
      }
      if (rpcState.mode === "function-missing") {
        return {
          data: null,
          error: {
            message:
              "Could not find the function public.pdv_finalize_sale in the schema cache",
          },
        };
      }
      return { data: { order_id: "order-1" }, error: null };
    },
    from: (table: string) => ({
      select: () => ({
        in: async () => ({ data: [], error: null }),
        eq: () => ({ order: () => ({ limit: async () => ({ data: [], error: null }) }) }),
      }),
      insert: (rows: any) => {
        rpcState.insertCalls.push(table);
        return {
          select: () => ({
            single: async () => ({ data: { id: "order-fallback" }, error: null }),
          }),
          error: null,
        };
      },
      delete: () => ({ eq: async () => ({ error: null }) }),
    }),
    channel: () => ({ on: () => ({ subscribe: () => ({}) }) }),
    removeChannel: () => {},
  },
}));

const STORE = {
  id: "store1",
  name: "Loja Demo",
  settings: { auto_print_pdv: true, print_copies: 2 },
} as any;
const SESSION = { id: "session1" } as any;

const SESSION_CLOSED_TOAST =
  "Sessão de PDV não está aberta. Reabra o caixa e tente de novo.";

function CheckoutHarness({ onSuccess }: { onSuccess: (info: any) => void }) {
  const { handleVenda } = usePdvCheckout();
  const [status, setStatus] = useState("aguardando");

  const run = async () => {
    const ctx: any = {
      store: STORE,
      session: SESSION,
      cart: [{ id: "p1", name: "Porção de Nuggets", price: 25, quantity: 1 }],
      splitMode: false,
      splitPayments: [],
      paymentMethod: "dinheiro",
      cashReceived: "",
      cashVal: 0,
      subtotal: 25,
      finalTotal: 25,
      discountAmount: 0,
      troco: 0,
      tableId: "",
      pdvCommissionRate: 0,
      operatorId: null,
      onSuccess: (info: any) => {
        setStatus("sucesso");
        onSuccess(info);
      },
      onClearScheduled: () => {},
      onEmptiesFlowStart: () => {},
      onAutoPrintReady: () => {},
    };
    await handleVenda(ctx);
    setStatus((s) => (s === "sucesso" ? s : "recusada"));
  };

  return (
    <div>
      <div data-testid="status">{status}</div>
      <button onClick={() => void run()}>concluir venda</button>
    </div>
  );
}

const renderHarness = (onSuccess: (info: any) => void) => {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <CheckoutHarness onSuccess={onSuccess} />
    </QueryClientProvider>
  );
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  rpcState.mode = "ok";
  rpcState.insertCalls.length = 0;
  toastMock.mockClear();
  toastMock.error.mockClear();
  toastMock.warning.mockClear();
});

describe("F4-seg — RPC recusa por sessão fechada: sem venda, sem fallback", () => {
  it("erro de sessão fechada devolvido pela RPC: toast + nenhum insert + onSuccess não chamado", async () => {
    rpcState.mode = "session-closed";
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    renderHarness(onSuccess);

    await user.click(screen.getByRole("button", { name: "concluir venda" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(SESSION_CLOSED_TOAST)
    );
    expect(screen.getByTestId("status")).toHaveTextContent("recusada");
    expect(onSuccess).not.toHaveBeenCalled();
    // Nenhum dos 3 inserts do fallback aconteceu.
    expect(rpcState.insertCalls).toEqual([]);
    // Nem a fila offline recebeu a venda recusada.
    expect(listOutbox("store1")).toEqual([]);
  });

  it("sessão fechada lançada como exceção (catch): mesmo comportamento — toast + nenhum insert", async () => {
    rpcState.mode = "throw-session-closed";
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    renderHarness(onSuccess);

    await user.click(screen.getByRole("button", { name: "concluir venda" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(SESSION_CLOSED_TOAST)
    );
    expect(screen.getByTestId("status")).toHaveTextContent("recusada");
    expect(onSuccess).not.toHaveBeenCalled();
    expect(rpcState.insertCalls).toEqual([]);
    expect(listOutbox("store1")).toEqual([]);
  });

  it("erro de rede continua enfileirando (sem fallback): onSuccess com offlineQueued + 1 entrada na fila", async () => {
    rpcState.mode = "network";
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    renderHarness(onSuccess);

    await user.click(screen.getByRole("button", { name: "concluir venda" }));

    await waitFor(() =>
      expect(onSuccess).toHaveBeenCalledWith(
        expect.objectContaining({ offlineQueued: true })
      )
    );
    expect(screen.getByTestId("status")).toHaveTextContent("sucesso");
    expect(toastMock.warning).toHaveBeenCalledWith(
      "Servidor demorou a responder — venda salva na fila e sincroniza sozinha. Não venda de novo."
    );
    // Enfileirada, não gravada por inserts diretos.
    expect(rpcState.insertCalls).toEqual([]);
    expect(listOutbox("store1")).toHaveLength(1);
  });

  it("Bloco 2: RPC inexistente recusa a venda — sem fallback, sem inserts", async () => {
    rpcState.mode = "function-missing";
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    renderHarness(onSuccess);

    await user.click(screen.getByRole("button", { name: "concluir venda" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível concluir a venda. Tente de novo."
      )
    );
    expect(screen.getByTestId("status")).toHaveTextContent("recusada");
    expect(onSuccess).not.toHaveBeenCalled();
    expect(rpcState.insertCalls).toEqual([]);
    expect(listOutbox("store1")).toEqual([]);
  });

  it("controle: RPC OK conclui sem inserts (o mock registra inserts quando eles acontecem)", async () => {
    rpcState.mode = "ok";
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    renderHarness(onSuccess);

    await user.click(screen.getByRole("button", { name: "concluir venda" }));

    await waitFor(() =>
      expect(onSuccess).toHaveBeenCalledWith(
        expect.objectContaining({ orderId: "order-1" })
      )
    );
    expect(screen.getByTestId("status")).toHaveTextContent("sucesso");
    expect(rpcState.insertCalls).toEqual([]);
    expect(toastMock.error).not.toHaveBeenCalled();
  });
});
