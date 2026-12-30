import { describe, it, expect, vi, beforeEach } from "vitest";
import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PdvHistorico } from "@/components/pdv/PdvHistorico";
import { PdvCartSectionTeste } from "../PdvCartSectionTeste";
import {
  EMPTY_DISCOUNT_REASON,
  type PdvDiscountReason,
} from "@/pages/pdv/state/pdvDiscountReason";

// Correções pós-teste do PR 2 + cancelamento (30/12/2026, Loja Teste
// PDV 20261218, roteiro de 26 passos):
// 1) passo 18 — detalhe da venda no Histórico não mostrava o motivo
//    do desconto (a Auditoria registrava certo);
// 2) passos 24–25 — remoção de item registrava o gerente como
//    executor ("Gerente Teste · autorizado por Gerente Teste");
// 3) passo 21 — PIN errado acima do limite não foi observado no
//    manual; aqui: recusa, desconto não entra, nenhum evento de
//    desconto autorizado.

const MANAGER = {
  id: "gerente-1",
  name: "Gerente Teste",
  active: true,
  role: "gerente",
};

let pinOk = true;
const rpcMock = vi.fn(async (name: string, args?: any) => {
  if (name === "pdv_list_operators") return { data: [MANAGER], error: null };
  if (name === "pdv_verify_manager_pin") {
    return pinOk
      ? {
          data: {
            ok: true,
            operator_id: MANAGER.id,
            operator_name: MANAGER.name,
            role: "gerente",
          },
          error: null,
        }
      : { data: { ok: false, error: "pin_mismatch" }, error: null };
  }
  if (name === "pdv_voucher_history")
    return { data: { rows: [] }, error: null };
  void args;
  return { data: { ok: true }, error: null };
});

const MOVEMENTS = [
  {
    id: "mov-1",
    type: "sale",
    amount: 11,
    payment_method: "dinheiro",
    order_id: "venda-1",
    created_at: "2026-12-30T15:00:00.000Z",
  },
  {
    id: "mov-2",
    type: "sale",
    amount: 9,
    payment_method: "dinheiro",
    order_id: "venda-2",
    created_at: "2026-12-30T15:05:00.000Z",
  },
];
const ORDERS = [
  {
    id: "venda-1",
    status: "finalizado",
    metadata: {},
    subtotal: 12,
    pdv_discount: 1,
    pdv_discount_reason_category: "negociacao",
    pdv_discount_reason_text: null,
    total_price: 11,
    payment_method: "dinheiro",
    payments: null,
    order_items: [
      { quantity: 2, unit_price: 6, products: { name: "Arroz branco" } },
    ],
  },
  {
    id: "venda-2",
    status: "finalizado",
    metadata: {},
    subtotal: 12,
    pdv_discount: 3,
    pdv_discount_reason_category: "negociacao",
    pdv_discount_reason_text: null,
    total_price: 9,
    payment_method: "dinheiro",
    payments: null,
    order_items: [
      { quantity: 2, unit_price: 6, products: { name: "Arroz branco" } },
    ],
  },
];
const AUDIT_EVENTS = [
  { reference_id: "venda-2", authorized_by_name: "Gerente Teste" },
];

function makeChain(table: string) {
  const chain: any = {};
  for (const m of ["select", "eq", "in", "order", "limit", "not"]) {
    chain[m] = () => chain;
  }
  chain.maybeSingle = () => Promise.resolve({ data: null, error: null });
  chain.then = (resolve: any, reject: any) =>
    Promise.resolve({
      data:
        table === "pdv_movements"
          ? MOVEMENTS
          : table === "orders"
            ? ORDERS
            : table === "pdv_audit_events"
              ? AUDIT_EVENTS
              : [],
      error: null,
    }).then(resolve, reject);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => makeChain(table),
    rpc: (...args: any[]) => rpcMock(...(args as [string, any])),
  },
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

beforeEach(() => {
  pinOk = true;
  rpcMock.mockClear();
  localStorage.clear();
});

function auditPayloads() {
  return rpcMock.mock.calls
    .filter(([name]) => name === "pdv_log_audit_event")
    .map(([, args]) => (args as any)._payload);
}

async function typeManagerPin(user: ReturnType<typeof userEvent.setup>) {
  const gerenteButtons = await screen.findAllByRole("button", {
    name: /Gerente Teste/,
  });
  await user.click(gerenteButtons[gerenteButtons.length - 1]);
  for (const d of ["1", "2", "3", "4"]) {
    await user.click(screen.getByRole("button", { name: d }));
  }
  await user.click(screen.getByRole("button", { name: /Entrar/ }));
}

describe("correção 1 — motivo do desconto no detalhe do Histórico", () => {
  it("dentro do limite mostra o motivo; acima do limite, motivo e autorizador", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <PdvHistorico storeId="loja-teste" />
      </QueryClientProvider>,
    );

    // Espera a lista sair do skeleton (dado fresco) antes de abrir.
    await screen.findAllByText(/Arroz branco/);
    const vendas = screen
      .getAllByRole("button", { name: /Venda/ })
      .filter((b) => /Arroz branco/.test(b.textContent || ""));
    expect(vendas).toHaveLength(2);

    // Venda de R$ 11 (desconto R$ 1, dentro do limite): motivo junto
    // da linha de desconto, sem autorizador inventado.
    await user.click(vendas[0]);
    expect(
      await screen.findByText(/Desconto · Negociação/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/autorizado por/)).not.toBeInTheDocument();

    // Venda de R$ 9 (desconto R$ 3, acima do limite): motivo e quem
    // autorizou, lidos do evento de Auditoria da venda.
    await user.click(vendas[1]);
    expect(
      await screen.findByText(
        /Desconto · Negociação · autorizado por Gerente Teste/,
      ),
    ).toBeInTheDocument();
  });
});

function CartHarness({
  onRemoveItem,
  onDiscountInput,
}: {
  onRemoveItem: (index: number) => void;
  onDiscountInput: (value: string) => void;
}) {
  const [showDiscount, setShowDiscount] = useState(true);
  const [discountType, setDiscountType] = useState<"R$" | "%">("R$");
  const [discountInput, setDiscountInputState] = useState("");
  const [discountReason, setDiscountReason] =
    useState<PdvDiscountReason>(EMPTY_DISCOUNT_REASON);
  const setDiscountInput = (value: string) => {
    onDiscountInput(value);
    setDiscountInputState(value);
  };
  return (
    <PdvCartSectionTeste
      cart={[
        { id: "arroz", name: "Arroz branco", price: 6, quantity: 1 },
        { id: "feijao", name: "Feijão preto", price: 6, quantity: 1 },
      ] as any}
      storeId="loja-teste"
      tableId=""
      setTableId={() => {}}
      selectedTable={null}
      setSelectedTable={() => {}}
      selectedTabId={null}
      setSelectedTabId={() => {}}
      totalItems={2}
      clearSale={() => {}}
      subtotal={12}
      discountAmount={0}
      finalTotal={12}
      showDiscount={showDiscount}
      setShowDiscount={setShowDiscount}
      discountType={discountType}
      setDiscountType={setDiscountType}
      discountInput={discountInput}
      setDiscountInput={setDiscountInput}
      discountReason={discountReason}
      setDiscountReason={setDiscountReason}
      removeItem={onRemoveItem}
      loading={false}
      orderDone={false}
      onGoToPayment={() => {}}
      isPdvOnlyStore
      currentOperator={null}
      sessionId="sessao-1"
      discountLimitPct={10}
      discountPinEnabled
    />
  );
}

describe("correção 2 — executor da remoção é o terminal, não o gerente", () => {
  it("remover sem operador selecionado audita Dono da loja × gerente", async () => {
    const user = userEvent.setup();
    const onRemoveItem = vi.fn();
    render(
      <CartHarness onRemoveItem={onRemoveItem} onDiscountInput={() => {}} />,
    );

    const removeButtons = screen.getAllByRole("button", {
      name: "Remover item",
    });
    await user.click(removeButtons[1]);
    await user.click(
      await screen.findByRole("radio", { name: "Erro de preço" }),
    );
    await typeManagerPin(user);

    await waitFor(() => expect(onRemoveItem).toHaveBeenCalledWith(1));
    const eventos = auditPayloads().filter(
      (p) => p.event_type === "remover_item",
    );
    expect(eventos).toHaveLength(1);
    expect(eventos[0].operator_id).toBeNull();
    expect(eventos[0].operator_name).toBe("Dono da loja");
    expect(eventos[0].authorized_by_operator_id).toBe(MANAGER.id);
    expect(eventos[0].authorized_by_name).toBe("Gerente Teste");
    expect(eventos[0].reason).toBe("Erro de preço");
  });
});

describe("lacuna passo 21 — PIN errado acima do limite", () => {
  it("recusa, desconto não entra e nenhum evento autorizado é gravado", async () => {
    pinOk = false;
    const user = userEvent.setup();
    const appliedDiscounts: string[] = [];
    render(
      <CartHarness
        onRemoveItem={() => {}}
        onDiscountInput={(v) => appliedDiscounts.push(v)}
      />,
    );

    // Desconto de R$ 3 em R$ 12 (25%, limite 10%): abre o gate.
    const input = screen.getByPlaceholderText("5,00");
    await user.type(input, "3");
    await user.click(
      await screen.findByRole("radio", { name: "Negociação" }),
    );
    await typeManagerPin(user);

    // PIN recusado: o gate continua aberto e o desconto candidato
    // nunca foi aplicado ao campo (só o snapshot vazio vale).
    await waitFor(() =>
      expect(
        rpcMock.mock.calls.some(
          ([name]) => name === "pdv_verify_manager_pin",
        ),
      ).toBe(true),
    );
    expect(appliedDiscounts).not.toContain("3");
    expect(screen.getByPlaceholderText("5,00")).toHaveValue("");

    // Auditoria: só o PIN recusado; nenhum desconto autorizado.
    const eventos = auditPayloads();
    expect(eventos.map((p) => p.event_type)).toEqual(["pin_recusado"]);
    expect(
      eventos.some((p) =>
        ["desconto_venda", "desconto_acima_limite"].includes(p.event_type),
      ),
    ).toBe(false);
  });
});
