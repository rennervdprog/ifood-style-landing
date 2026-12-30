import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AReceberTab from "../AReceberTab";
import AReceberTabTeste from "../AReceberTabTeste";

// Modal de confirmação do botão "Pago" (preview aprovado pelo Renner
// em 30/12/2026), nas DUAS cópias do A Receber: "Pago" abre o modal
// sem baixar; Voltar/X/fora/Escape fecham sem baixar; só "Confirmar
// baixa" chama o mesmo caminho de baixa atual, uma vez; erro mantém
// o modal aberto sem baixar. Supabase mockado (padrão do
// AReceberTabTeste.test.tsx), com a edge da mensalidade espiada.
const mockRpc = vi.fn();
const mockInsert = vi.fn();
const mockUpdate = vi.fn();
const mockGetUser = vi.fn();
const mockInvoke = vi.fn();

let insertResult: { error: unknown } = { error: null };

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (...args: any[]) => mockRpc(...args),
    auth: { getUser: (...args: any[]) => mockGetUser(...args) },
    functions: { invoke: (...args: any[]) => mockInvoke(...args) },
    from: (table: string) => ({
      insert: (...args: any[]) => {
        mockInsert(table, ...args);
        return Promise.resolve(insertResult);
      },
      update: (...args: any[]) => {
        mockUpdate(table, ...args);
        const chain: any = { eq: vi.fn(() => chain) };
        chain.then = (resolve: any, reject: any) =>
          Promise.resolve({ error: null }).then(resolve, reject);
        return chain;
      },
    }),
  },
}));

// Loja completa (4 tipos + fatura pendente) e loja só com mensalidade
// vencida sem fatura (sem referência). Ordem na tela: maior total
// primeiro; dentro da loja: mensalidade, comissão, taxa, PDV.
const RPC_ROWS = [
  {
    store_id: "loja-completa",
    store_name: "Loja Completa",
    phone: null,
    plan_type: "pdv_only",
    mensalidade: 120,
    comissao: 10,
    entrega_fee: 9.9,
    pdv_fee: 5,
    total: 144.9,
    next_billing_date: "2027-01-17T12:00:00.000Z",
    pending_invoice_reference: "#ASSIN-573E6D95",
  },
  {
    store_id: "loja-sem-ref",
    store_name: "Loja Vencida",
    phone: null,
    plan_type: "essencial",
    mensalidade: 89.9,
    comissao: 0,
    entrega_fee: 0,
    pdv_fee: 0,
    total: 89.9,
    next_billing_date: "2026-12-01T12:00:00.000Z",
    pending_invoice_reference: null,
  },
];

const TABS = [
  ["produção", AReceberTab],
  ["Teste", AReceberTabTeste],
] as const;

function renderTab(Tab: (typeof TABS)[number][1]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Tab />
    </QueryClientProvider>
  );
}

async function openPago(user: ReturnType<typeof userEvent.setup>, index: number) {
  await screen.findByText("Loja Completa");
  await user.click(screen.getAllByRole("button", { name: "Pago" })[index]);
  return screen.findByRole("dialog");
}

function expectNothingSettled() {
  expect(mockInvoke).not.toHaveBeenCalled();
  expect(mockInsert).not.toHaveBeenCalled();
  expect(mockUpdate).not.toHaveBeenCalled();
}

describe.each(TABS)("A Receber (%s) — modal do botão Pago", (_nome, Tab) => {
  beforeEach(() => {
    vi.clearAllMocks();
    insertResult = { error: null };
    mockRpc.mockResolvedValue({ data: RPC_ROWS, error: null });
    mockGetUser.mockResolvedValue({ data: { user: { id: "admin-1" } }, error: null });
    mockInvoke.mockResolvedValue({ data: { ok: true }, error: null });
  });

  it("Pago na mensalidade abre o modal com loja/tipo/valor/referência e consequências, sem baixar", async () => {
    const user = userEvent.setup();
    renderTab(Tab);
    const dialog = await openPago(user, 0);
    expect(within(dialog).getByText("Baixar mensalidade?")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Loja Completa");
    expect(dialog).toHaveTextContent("Mensalidade");
    expect(dialog).toHaveTextContent(/120,00/);
    expect(dialog).toHaveTextContent("#ASSIN-573E6D95");
    expect(dialog).toHaveTextContent(/já recebeu.*120,00.*por fora do Pix/);
    expect(dialog).toHaveTextContent(
      "A cobrança Pix #ASSIN-573E6D95 será cancelada e deixa de ser pagável."
    );
    expect(dialog).toHaveTextContent("O vencimento anda um mês.");
    expect(dialog).toHaveTextContent(/pago depois, o valor vira crédito/);
    expect(within(dialog).getByRole("button", { name: "Voltar" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Confirmar baixa" })).toBeInTheDocument();
    expectNothingSettled();
  });

  it.each([
    [1, "Baixar comissão?", "Comissão", /10,00/, "O saldo da comissão zera."],
    [2, "Baixar taxa de entrega?", "Taxa de entrega", /9,90/, "O saldo da taxa de entrega zera."],
    [3, "Baixar PDV?", "PDV", /5,00/, "O saldo do PDV zera."],
  ])(
    "Pago no tipo %s abre o mesmo modal com o texto do tipo, sem baixar",
    async (index, title, kindLabel, amount, zeroLine) => {
      const user = userEvent.setup();
      renderTab(Tab);
      const dialog = await openPago(user, index as number);
      expect(within(dialog).getByText(title as string)).toBeInTheDocument();
      expect(dialog).toHaveTextContent(kindLabel as string);
      expect(dialog).toHaveTextContent(amount as RegExp);
      expect(dialog).toHaveTextContent(/já recebeu.*por fora do Pix/);
      expect(dialog).toHaveTextContent(zeroLine as string);
      expect(dialog).toHaveTextContent(
        "A baixa fica registrada como recebido por fora do Pix."
      );
      expect(dialog).not.toHaveTextContent("Referência");
      expectNothingSettled();
      await user.click(within(dialog).getByRole("button", { name: "Voltar" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expectNothingSettled();
    }
  );

  it("mensalidade sem referência pendente: texto honesto, sem inventar ref nem prometer cancelamento", async () => {
    const user = userEvent.setup();
    renderTab(Tab);
    const dialog = await openPago(user, 4); // Loja Vencida
    expect(within(dialog).getByText("Baixar mensalidade?")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Loja Vencida");
    expect(dialog).toHaveTextContent(/89,90/);
    expect(dialog).toHaveTextContent(/já recebeu.*89,90.*por fora do Pix/);
    expect(dialog).toHaveTextContent("O vencimento anda um mês.");
    expect(dialog).not.toHaveTextContent("Referência");
    expect(dialog).not.toHaveTextContent("cancelada");
    expect(dialog).not.toHaveTextContent("#");
    expectNothingSettled();
  });

  it("Voltar fecha sem baixar", async () => {
    const user = userEvent.setup();
    renderTab(Tab);
    const dialog = await openPago(user, 0);
    await user.click(within(dialog).getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expectNothingSettled();
  });

  it("X fecha sem baixar", async () => {
    const user = userEvent.setup();
    renderTab(Tab);
    const dialog = await openPago(user, 0);
    await user.click(within(dialog).getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expectNothingSettled();
  });

  it("Escape fecha sem baixar", async () => {
    const user = userEvent.setup();
    renderTab(Tab);
    await openPago(user, 0);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expectNothingSettled();
  });

  it("clique fora fecha sem baixar", async () => {
    const user = userEvent.setup();
    renderTab(Tab);
    await openPago(user, 0);
    const overlay = document.querySelector(".bg-black\\/80");
    expect(overlay).not.toBeNull();
    await user.click(overlay as Element);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expectNothingSettled();
  });

  it("Confirmar baixa na mensalidade chama a edge uma vez com os mesmos parâmetros e fecha", async () => {
    const user = userEvent.setup();
    renderTab(Tab);
    const dialog = await openPago(user, 0);
    await user.click(within(dialog).getByRole("button", { name: "Confirmar baixa" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith("admin-manual-monthly-settlement", {
      body: { store_id: "loja-completa", amount: 120 },
    });
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("duplo toque em Confirmar baixa durante o envio não baixa duas vezes", async () => {
    const user = userEvent.setup();
    let resolveInvoke: (v: unknown) => void = () => {};
    mockInvoke.mockImplementation(
      () => new Promise((resolve) => { resolveInvoke = resolve; })
    );
    renderTab(Tab);
    const dialog = await openPago(user, 0);
    const confirm = within(dialog).getByRole("button", { name: "Confirmar baixa" });
    await user.click(confirm);
    expect(
      within(dialog).getByRole("button", { name: "Baixando…" })
    ).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "Baixando…" }));
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    resolveInvoke({ data: { ok: true }, error: null });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it("erro na edge mantém o modal aberto com mensagem clara, sem baixar", async () => {
    const user = userEvent.setup();
    mockInvoke.mockResolvedValue({
      data: null,
      error: {
        message: "Edge Function returned a non-2xx status code",
        context: { json: async () => ({ error: "cobrança já paga na Woovi" }) },
      },
    });
    renderTab(Tab);
    const dialog = await openPago(user, 0);
    await user.click(within(dialog).getByRole("button", { name: "Confirmar baixa" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Não deu para baixar: cobrança já paga na Woovi.");
    expect(alert).toHaveTextContent("Nada foi baixado");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    // Depois do erro, Voltar fecha normalmente, ainda sem baixar.
    await user.click(within(dialog).getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it("Confirmar baixa na comissão registra e zera uma vez, com os mesmos parâmetros de hoje", async () => {
    const user = userEvent.setup();
    renderTab(Tab);
    const dialog = await openPago(user, 1);
    await user.click(within(dialog).getByRole("button", { name: "Confirmar baixa" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockInsert).toHaveBeenCalledTimes(1);
    const [table, rows] = mockInsert.mock.calls[0];
    expect(table).toBe("payout_history");
    expect(rows[0]).toMatchObject({
      entity_type: "store",
      entity_id: "loja-completa",
      entity_name: "Loja Completa",
      amount: 10,
      payout_type: "manual",
      kind: "comissao",
      admin_user_id: "admin-1",
    });
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith("store_balances", { comissao_pendente: 0 });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("erro ao registrar a baixa mantém o modal aberto e não zera o saldo", async () => {
    const user = userEvent.setup();
    insertResult = { error: new Error("insert recusado") };
    renderTab(Tab);
    const dialog = await openPago(user, 3); // PDV
    expect(within(dialog).getByText("Baixar PDV?")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Confirmar baixa" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Não deu para baixar: insert recusado.");
    expect(alert).toHaveTextContent("Nada foi baixado");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
