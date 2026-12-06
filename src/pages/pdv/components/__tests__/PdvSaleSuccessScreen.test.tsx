import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useEffect, useState } from "react";
import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PdvSaleSuccessScreen } from "../PdvSaleSuccessScreen";
import { usePdvCart } from "../../state/usePdvCart";
import { usePdvCheckout } from "../../state/usePdvCheckout";
import {
  stashPendingReceipt,
  flushPendingReceipt,
  hasPendingReceipt,
} from "../../state/pendingReceipt";
import { PDV_METHODS } from "../../constants";
import { parseBRL } from "@/hooks/useBRLInput";

// Item 12 (varredura 2026-10-30): após "Venda concluída!", o botão
// "Nova venda" "não faz nada" e a tela fica presa no sucesso.
//
// Diagnóstico que estes testes documentam:
// 1) A CADEIA DO HANDLER sempre esteve íntegra — o clique chama onNewSale
//    e o reset da página (clearSale) devolve a venda limpa. Provado abaixo
//    com o hook real (usePdvCart) + a tela real, replicando a fiação do
//    PdvPage/PdvPageTeste (idêntica nos dois painéis).
// 2) O MODO DE FALHA é de layout, no layout DESKTOP: a tela de sucesso é
//    filha da coluna do caixa (overflow-hidden), abaixo do PdvSessionCard
//    e do botão "Ver produtos" (ambos shrink-0). A raiz da tela encolhe
//    (min-h-0, correção de 22/10), mas o miolo (flex-1 SEM min-h-0 e SEM
//    overflow) e o rodapé (SEM shrink-0) têm altura mínima intrínseca de
//    ~485px: em janelas com menos de ~680px de altura útil, o rodapé com
//    o botão é empurrado para além da borda da coluna e CORTADO — o botão
//    fica inalcançável (mesma queixa do commit c96d8a41, "botão Nova
//    venda fora da tela", corrigida então só na raiz).
//    jsdom não faz layout: o que se prova aqui é a PROPRIEDADE ESTRUTURAL
//    que garante o rodapé alcançável — miolo encolhível/rolável
//    (min-h-0 + overflow-y-auto, padrão do PdvPaymentScreen) e rodapé
//    fixo (shrink-0, padrão dos cabeçalhos do PdvCartSection).
//    Antes da correção estes testes estruturais FALHAM (reprodução);
//    depois, passam.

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

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: "user-1" } } }),
      getSession: async () => ({ data: { session: { user: { id: "user-1" } } } }),
    },
    rpc: async (name: string) => {
      if (name === "pdv_finalize_sale") {
        return { data: { order_id: "order-1" }, error: null };
      }
      return { data: true, error: null };
    },
    from: () => ({
      select: () => ({
        in: async () => ({ data: [], error: null }),
        eq: () => ({ order: () => ({ limit: async () => ({ data: [], error: null }) }) }),
      }),
      insert: () => ({
        select: () => ({ single: async () => ({ data: { id: "x" }, error: null }) }),
      }),
    }),
    channel: () => ({ on: () => ({ subscribe: () => ({}) }) }),
    removeChannel: () => {},
  },
}));

const SCOPE = "store1:session1";
const KEY = `pdv_cart_draft_v1:${SCOPE}`;

const STORE = {
  id: "store1",
  name: "Loja Demo",
  settings: { auto_print_pdv: true, print_copies: 2 },
} as any;
const SESSION = { id: "session1" } as any;

const prod = (over: Partial<any> = {}): any => ({
  id: "p1",
  name: "Coca 2L",
  price: 25,
  image_url: null,
  section_id: "s1",
  is_available: true,
  ...over,
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("PdvSaleSuccessScreen — clique e recibo", () => {
  it("mostra os dados da venda e o clique chama onNewSale uma vez", async () => {
    const user = userEvent.setup();
    const onNewSale = vi.fn();
    render(
      <PdvSaleSuccessScreen
        total={25}
        paymentMethodLabel="Dinheiro"
        cashReceived={30}
        troco={5}
        onNewSale={onNewSale}
      />
    );

    expect(screen.getByText("Venda concluída!")).toBeInTheDocument();
    expect(screen.getByText("Dinheiro")).toBeInTheDocument();
    expect(screen.getByText("R$ 25,00")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Nova venda" }));
    expect(onNewSale).toHaveBeenCalledTimes(1);
  });
});

describe("PdvSaleSuccessScreen — CTA 'Nova venda' laranja da marca (A11)", () => {
  it("botão 'Nova venda' é laranja #FF6A00 com sombra laranja; círculo de check segue verde", () => {
    const { container } = render(
      <PdvSaleSuccessScreen
        total={47.5}
        paymentMethodLabel="Dinheiro"
        cashReceived={50}
        troco={2.5}
        onNewSale={() => {}}
      />
    );

    const button = screen.getByRole("button", { name: "Nova venda" });
    expect(button).toHaveStyle({ backgroundColor: "#FF6A00" });
    expect(button.style.boxShadow).toContain("255, 106, 0");
    expect(button.style.boxShadow).not.toContain("22, 163, 74");

    // Decisão de escopo A11: o círculo de check é semântica de sucesso e
    // fica verde — o teste trava essa decisão para o coordenador revisar.
    const circle = container.querySelector(".rounded-full") as HTMLElement;
    expect(circle).toHaveStyle({ backgroundColor: "#16A34A" });
  });
});

describe("PdvSaleSuccessScreen — rodapé sempre alcançável (a correção)", () => {
  it("miolo encolhe/rola (min-h-0 + overflow-y-auto) e rodapé é fixo (shrink-0)", () => {
    const { container } = render(
      <PdvSaleSuccessScreen
        total={25}
        paymentMethodLabel="Dinheiro"
        cashReceived={25}
        troco={0}
        onNewSale={() => {}}
      />
    );

    const root = container.firstElementChild as HTMLElement;
    const content = root.firstElementChild as HTMLElement;
    const footer = screen.getByRole("button", { name: "Nova venda" })
      .parentElement as HTMLElement;

    // A raiz contém o transbordamento (padrão do PdvCartSection).
    expect(root.className).toContain("overflow-hidden");
    expect(root.className).toContain("min-h-0");
    // O miolo pode encolher e rolar em janelas baixas — é ele quem cede,
    // nunca o rodapé.
    expect(content.className).toContain("min-h-0");
    expect(content.className).toContain("overflow-y-auto");
    // O rodapé do botão nunca encolhe nem é cortado.
    expect(footer.className).toContain("shrink-0");
  });
});

/**
 * F8-estática (Fase 4, 2026-12-06): o harness anterior replicava a
 * fiação pós-venda à mão — `concluir` só setava estado, sem passar
 * pelo checkout, e `handleNewSale` só limpava o carrinho. Este
 * harness executa o CAMINHO REAL: a conclusão passa pelo hook real
 * `usePdvCheckout.handleVenda` (RPC, baixa de estoque na RPC, job de
 * cupom via onAutoPrintReady) e a saída passa pela composição real
 * da página (`clearSale` + `flushPendingReceipt`). A tela de sucesso
 * é a real.
 *
 * O que continua sendo cola da página (e por quê): `onSuccess`,
 * `clearSale` e `handleNewSale` são callbacks definidos DENTRO do
 * componente PdvPageTeste (2067 linhas) e não são exportados — não
 * há como importá-los. Os corpos abaixo copiam as chamadas da
 * página verbatim e leem o estado vivo do carrinho (nada de valores
 * fixos inventados). Renderizar a página inteira em jsdom exigiria
 * atravessar os portões de loja/sessão/abertura/PIN de operador +
 * AuthContext + roteador — fora do escopo deste item; a prova
 * ponta-a-ponta na página viva é Fase 5 (banco de volta).
 */
function PdvPostSaleHarness({ store }: { store?: any }) {
  const c = usePdvCart();
  const { handleVenda: runCheckout } = usePdvCheckout();
  const [checkoutStep, setCheckoutStep] = useState<"cart" | "success">("cart");
  const [lastSale, setLastSale] = useState<{
    total: number;
    paymentMethodLabel: string;
    cashReceived: number | null;
    troco: number | null;
  } | null>(null);

  useEffect(() => {
    c.setCartScope(SCOPE);
    // Montagem: dispara o cupom que ficou pendente de uma vida
    // anterior da página (ex.: reload entre concluir e sair do
    // sucesso) — nenhum cupom se perde. Idêntico à página.
    flushPendingReceipt();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // clearSale da página (verbatim nas chamadas): limpa carrinho + volta ao carrinho.
  const clearSale = () => {
    c.clearSale();
    setCheckoutStep("cart");
    c.setOrderDone(false);
    setLastSale(null);
  };

  // "Nova venda" da página (verbatim): a transição acontece PRIMEIRO;
  // a impressão adiada sai em seguida, já sobre a venda limpa.
  const handleNewSale = () => {
    clearSale();
    flushPendingReceipt();
  };

  const handleVenda = async () => {
    const ctx: any = {
      store: store ?? STORE,
      session: SESSION,
      cart: c.cart,
      splitMode: c.splitMode,
      splitPayments: c.splitPayments,
      paymentMethod: c.paymentMethod,
      cashReceived: c.cashReceived,
      cashVal: c.cashVal,
      subtotal: c.subtotal,
      finalTotal: c.finalTotal,
      discountAmount: c.discountAmount,
      troco: c.troco,
      tableId: c.tableId,
      pdvCommissionRate: 0,
      operatorId: null,
      onSuccess: async () => {
        // Cabeça do onSuccess da página (verbatim nas chamadas e nas
        // expressões): limpa a venda JÁ na conclusão (item 11) e monta
        // o recibo a partir do estado vivo do carrinho — a tela de
        // sucesso usa só `lastSale`, nunca o carrinho.
        c.clearSale();
        setLastSale({
          total: c.finalTotal,
          paymentMethodLabel:
            PDV_METHODS.find((p) => p.id === c.paymentMethod)?.label ||
            c.paymentMethod ||
            "—",
          cashReceived:
            c.paymentMethod === "dinheiro" && !c.splitMode
              ? parseBRL(c.cashReceived) || null
              : null,
          troco:
            c.paymentMethod === "dinheiro" && !c.splitMode && !c.trocoNegativo
              ? c.troco
              : null,
        });
        setCheckoutStep("success");
        c.setOrderDone(true);
      },
      onClearScheduled: () => {},
      onEmptiesFlowStart: () => {},
      // Item 12 (reaberto): o checkout entrega o cupom em vez de
      // imprimir sobre a tela de sucesso; a página o guarda e imprime
      // na saída da tela (handleNewSale/montagem/aba).
      onAutoPrintReady: (job: any) => stashPendingReceipt(job),
    };
    await runCheckout(ctx);
  };

  return (
    <div>
      {checkoutStep === "success" && lastSale ? (
        <PdvSaleSuccessScreen
          total={lastSale.total}
          paymentMethodLabel={lastSale.paymentMethodLabel}
          cashReceived={lastSale.cashReceived}
          troco={lastSale.troco}
          onNewSale={handleNewSale}
        />
      ) : (
        <div data-testid="etapa-carrinho">
          itens:{c.cart.length} pagamento:{c.paymentMethod || "—"}
        </div>
      )}
      <button
        onClick={() => {
          c.addScannedProduct(prod());
          c.setPaymentMethod("dinheiro");
          c.setCashReceived("25,00");
        }}
      >
        montar venda
      </button>
      <button onClick={() => void handleVenda()}>concluir venda</button>
    </div>
  );
}

const renderHarness = (store?: any) => {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <PdvPostSaleHarness store={store} />
    </QueryClientProvider>
  );
};

describe("Fluxo pós-venda (checkout real + tela real + gate real)", () => {
  let printSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    delete (window as any).itasuperPainel;
    toastMock.mockClear();
    toastMock.error.mockClear();
    toastMock.warning.mockClear();
    toastMock.success.mockClear();
    printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
  });

  afterEach(() => {
    delete (window as any).itasuperPainel;
    vi.restoreAllMocks();
  });

  it("concluir (checkout real) → sucesso com o recibo da venda → 'Nova venda' → venda limpa, sem reload, e o cupom sai 1x depois da transição", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "montar venda" }));
    expect(screen.getByTestId("etapa-carrinho")).toHaveTextContent("itens:1");

    await user.click(screen.getByRole("button", { name: "concluir venda" }));
    expect(await screen.findByText("Venda concluída!")).toBeInTheDocument();
    // O recibo é montado pelo onSuccess real a partir da venda viva.
    expect(screen.getByText("Dinheiro")).toBeInTheDocument();
    expect(screen.getAllByText("R$ 25,00")).toHaveLength(2); // recebido + total
    expect(screen.getByText("Troco devolvido")).toBeInTheDocument();
    // Item 11 preservado: a conclusão já apagou o rascunho persistido.
    expect(localStorage.getItem(KEY)).toBeNull();
    // Item 12 (reaberto): o cupom foi guardado, NÃO impresso com a
    // tela de sucesso montada — o preview modal não pode prender a saída.
    expect(hasPendingReceipt()).toBe(true);
    await act(async () => {
      await sleep(300);
    });
    expect(printSpy).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Nova venda" }));
    // Saiu da tela de sucesso e voltou à venda limpa — sem reload.
    expect(screen.queryByText("Venda concluída!")).not.toBeInTheDocument();
    expect(screen.getByTestId("etapa-carrinho")).toHaveTextContent("itens:0");
    expect(screen.getByTestId("etapa-carrinho")).toHaveTextContent("pagamento:—");
    expect(localStorage.getItem(KEY)).toBeNull();
    // …e o cupom adiado saiu 1x DEPOIS da transição, já sobre a venda limpa.
    await act(async () => {
      await sleep(200);
    });
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(hasPendingReceipt()).toBe(false);
  });

  it("o ciclo se repete: nova venda após 'Nova venda' salva rascunho de novo", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "montar venda" }));
    await user.click(screen.getByRole("button", { name: "concluir venda" }));
    expect(await screen.findByText("Venda concluída!")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Nova venda" }));

    await user.click(screen.getByRole("button", { name: "montar venda" }));
    expect(screen.getByTestId("etapa-carrinho")).toHaveTextContent("itens:1");
    // Venda em aberto volta a persistir (recurso do item 11 intacto).
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });
});
