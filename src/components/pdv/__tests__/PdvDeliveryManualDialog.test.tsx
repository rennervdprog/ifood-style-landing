import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PdvDeliveryManualDialog } from "@/components/pdv/PdvDeliveryManualDialog";
import type { CartItem } from "@/pages/pdv/types";

// D4 (Fase 3, 2026-12-05): o pedido delivery manual não gravava
// `pdv_session_id` e não inseria nada em `pdv_movements` — a venda não
// aparecia no turno. Com a sessão plugada, o pedido carrega a sessão e
// o movimento de venda é gravado no turno.
// Bloco 2 (E2E 18/12): nada de insert direto — o diálogo chama a RPC
// pdv_create_manual_order, que grava pedido + itens + movimento numa
// transação. Estes testes TOCAM no botão "Criar pedido manual" e
// afirmam o payload da RPC (e que nenhum insert direto acontece).

const inserts: { table: string; payload: any }[] = [];
const rpcCalls: { name: string; args: any }[] = [];

function makeChain(table: string) {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.single = () =>
    Promise.resolve({ data: { id: "order-d4" }, error: null });
  chain.maybeSingle = () => Promise.resolve({ data: null, error: null });
  chain.insert = (payload: any) => {
    inserts.push({ table, payload });
    return chain;
  };
  chain.delete = () => chain;
  // `await` direto na cadeia (ex.: insert de order_items) resolve sem erro.
  chain.then = (resolve: any, reject: any) =>
    Promise.resolve({ data: null, error: null }).then(resolve, reject);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => makeChain(table),
    rpc: async (name: string, args: any) => {
      rpcCalls.push({ name, args });
      return { data: { ok: true, order_id: "order-d4" }, error: null };
    },
    auth: {
      getSession: () =>
        Promise.resolve({
          data: { session: { access_token: "token-teste" } },
          error: null,
        }),
    },
  },
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

// CEP: preenche rua/bairro/cidade/UF sem rede (o diálogo usa fetchCep
// quando o CEP chega a 8 dígitos).
vi.mock("@/lib/location", () => ({
  fetchCep: async () => ({
    logradouro: "Rua Teste",
    bairro: "Centro",
    localidade: "Araruama",
    uf: "RJ",
    complemento: "",
  }),
  formatCep: (v: string) => v,
}));

vi.mock("@/lib/thermalPrint", () => ({ printThermalReceipt: vi.fn() }));

// Cotação da edge (/api/quote-delivery): taxa R$ 10, destino válido.
const QUOTE = {
  ok: true,
  pricing: {
    delivery_fee: 10,
    store_delivery_base: 8,
    platform_fee_customer: 2,
    platform_fee_store_absorbed: 0,
  },
  destination: {
    lat: -22.9,
    lng: -42.0,
    neighborhood: "Centro",
    normalized_address: "Rua Teste, 10",
    cep: "28900000",
    city: "Araruama",
    state: "RJ",
    precision: "cep",
  },
  distance: { km: 2.5, source: "haversine", max_km: 15 },
  policy_version: 1,
};

const CART: CartItem[] = [
  { id: "prod-d4", name: "Coxinha", price: 50, basePrice: 50, quantity: 2 },
];

function renderDialog(sessionId?: string | null) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PdvDeliveryManualDialog
        open
        onClose={() => {}}
        storeId="store-d4"
        storeName="Loja Teste"
        cart={CART}
        subtotal={100}
        discountAmount={0}
        sessionId={sessionId}
        onSuccess={() => {}}
      />
    </QueryClientProvider>
  );
}

// Preenche o mínimo para o botão habilitar (nome + CEP + número) e TOCA
// em "Criar pedido manual". A cotação mockada (taxa R$ 10) precisa chegar
// antes do botão habilitar — sem ela, canSave fica falso.
async function fillAndConfirm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByPlaceholderText("Ex.: Dona Maria"), "Dona Maria");
  await user.type(screen.getByPlaceholderText("00000-000"), "28900000");
  // O CEP mockado preenche a rua; o número destrava a cotação.
  await screen.findByDisplayValue("Rua Teste");
  const addressSection = screen.getByText("Endereço de entrega").closest("section")!;
  const addressInputs = within(addressSection).getAllByRole("textbox");
  // [CEP, rua, número, bairro, complemento, referência]
  await user.type(addressInputs[2], "10");

  const confirmButton = await screen.findByRole("button", {
    name: "Criar pedido manual",
  });
  await waitFor(() => expect(confirmButton).toBeEnabled());
  await user.click(confirmButton);
}

beforeEach(() => {
  inserts.length = 0;
  rpcCalls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => QUOTE })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PdvDeliveryManualDialog — pedido manual aparece no turno (D4)", () => {
  it("com sessão, chama a RPC com session_id e total — sem insert direto", async () => {
    const user = userEvent.setup();
    renderDialog("session-d4");

    await fillAndConfirm(user);

    await waitFor(() =>
      expect(rpcCalls.some((c) => c.name === "pdv_create_manual_order")).toBe(true),
    );

    const call = rpcCalls.find((c) => c.name === "pdv_create_manual_order");
    expect(call?.args._payload.session_id).toBe("session-d4");
    expect(call?.args._payload.store_id).toBe("store-d4");
    // Subtotal R$ 100 + taxa R$ 10 = R$ 110, pago em dinheiro (default).
    expect(call?.args._payload.total_price).toBe(110);
    expect(call?.args._payload.payment_method).toBe("dinheiro");
    expect(call?.args._payload.items).toHaveLength(1);
    // Bloco 2: nenhum insert direto em orders/order_items/pdv_movements.
    expect(inserts).toEqual([]);
  });

  it("sem sessão, chama a RPC com session_id null (tela de Pedidos)", async () => {
    const user = userEvent.setup();
    renderDialog(undefined);

    await fillAndConfirm(user);

    await waitFor(() =>
      expect(rpcCalls.some((c) => c.name === "pdv_create_manual_order")).toBe(true),
    );

    const call = rpcCalls.find((c) => c.name === "pdv_create_manual_order");
    expect(call?.args._payload.session_id).toBeNull();
    expect(inserts).toEqual([]);
  });

  it("Fase 4 (4.11) — rótulo unificado 'Troco (opcional)' e placeholder pt-BR 'Ex.: 50,00'", async () => {
    renderDialog("session-d4");

    // O método default é dinheiro, então o campo de troco já aparece.
    expect(await screen.findByText("Troco (opcional)")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Ex.: 50,00")).toBeInTheDocument();
    expect(screen.queryByText("Troco para (opcional)")).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Ex.: 50.00")).not.toBeInTheDocument();
  });
});
