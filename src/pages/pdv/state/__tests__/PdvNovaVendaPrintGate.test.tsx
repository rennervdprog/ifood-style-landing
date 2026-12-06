import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useEffect, useState } from "react";
import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePdvCart } from "../usePdvCart";
import { usePdvCheckout } from "../usePdvCheckout";
import {
  stashPendingReceipt,
  flushPendingReceipt,
  hasPendingReceipt,
} from "../pendingReceipt";
import { PdvSaleSuccessScreen } from "../../components/PdvSaleSuccessScreen";

// Item 12 REABERTO (2026-10-31) — o modo de falha que o primeiro
// diagnóstico não capturou.
//
// A correção de layout (publicada) era real, mas NÃO era a causa do
// sintoma persistente. Evidência nova ao vivo (PDV da loja demo, build
// novo, SEM o banner do PWA, botão "Nova venda" totalmente visível):
// o clique por referência foi aplicado e a tela permaneceu em
// "Venda concluída!". Na mesma sessão, TODOS os cliques do fluxo de
// venda funcionavam — o que morria era só o pós-venda, até recarregar.
//
// Mecanismo: a loja demo tem `auto_print_pdv = true` → a cada venda
// concluída, usePdvCheckout chama printPdvReceipt() → safePrint() →
// window.print() ~50ms depois, COM A TELA DE SUCESSO JÁ MONTADA.
// window.print() abre o preview de impressão do navegador, que é
// MODAL: enquanto ele está aberto, nenhum clique chega à página (e
// screenshots/DOM nem o mostram — ele é UI do navegador). A única
// saída da tela de sucesso é um clique na página ("Nova venda") →
// operador preso até imprimir/cancelar o preview ou recarregar
// (navegação fecha o preview — por isso F5 "resolvia"). Em lojas com
// impressão silenciosa (kiosk) ou preview resolvido pelo operador, o
// sintoma some — daí a intermitência histórica (16/10, 20/10, 22/10)
// e os testes de componente/jsdom passarem: jsdom não tem modal.
//
// Correção: o checkout NÃO imprime durante a conclusão — entrega o
// job via onAutoPrintReady e a página o guarda (pendingReceipt,
// sessionStorage). A página imprime DEPOIS da transição: no
// "Nova venda" (clearSale primeiro, impressão em seguida), na troca
// de aba e na remontagem (reload entre concluir e sair do sucesso
// não perde o cupom).
//
// jsdom não modela o modal do navegador; o que estes testes fixam é a
// metade do mecanismo que é do app: QUANDO window.print é chamado em
// relação à transição de estado. Antes da correção, o teste 1 FALHA
// (print dispara com a tela de sucesso montada); depois, passa.
//
// P9 (2026-11-12): o adiamento só moveu o problema — o preview modal
// passou a prender a tela SEGUINTE ao "Nova venda" (4 repros ao vivo;
// experimento liga/desliga fechou a causa). Novo comportamento: no
// navegador, o flush NUNCA dispara window.print() automaticamente —
// mostra o toast "Cupom pronto — clique para imprimir" e o cupom só
// sai pelo CTA. No app Windows (Electron), onde o preload expõe
// window.itasuperPainel.requestSilentPrint, o flush mantém a
// impressão automática (lá não há modal). Os testes abaixo fixam os
// dois ramos: navegador (sem a ponte) e Electron (com a ponte).
//
// Follow-up P9 (2026-11-12, palavra do Renner): a configuração da
// loja volta a mandar. O job carrega a decisão da venda (`autoPrint`,
// de `settings.auto_print_pdv`): no navegador, com a configuração
// LIGADA, o flush imprime automaticamente DEPOIS da transição (o
// preview modal é esperado — opção do lojista, que o dispensa); com
// a configuração DESLIGADA, o checkout mostra o toast na conclusão
// e nenhum job é guardado. O que estes testes continuam fixando: o
// print NUNCA dispara com a tela de sucesso montada — a única saída
// dela é um clique na página, e o modal não pode ficar entre o
// operador e a saída. Jobs legados sem a flag caem no toast (ramo
// seguro — coberto em pendingReceipt.test.ts).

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

const STORE = {
  id: "store1",
  name: "Loja Demo",
  settings: { auto_print_pdv: true, print_copies: 2 },
} as any;
// Follow-up P9: configuração desligada — o checkout mostra o toast na
// conclusão e nenhum job é guardado.
const STORE_MANUAL = {
  ...STORE,
  settings: { auto_print_pdv: false, print_copies: 2 },
} as any;
const SESSION = { id: "session1" } as any;
const SCOPE = "store1:session1";

const prod = (over: Partial<any> = {}): any => ({
  id: "p1",
  name: "Porção de Nuggets",
  price: 25,
  image_url: null,
  section_id: "s1",
  is_available: true,
  ...over,
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Réplica da fiação do PdvPageTeste no pós-venda, com os hooks
 * REAIS (usePdvCart + usePdvCheckout) e a tela de sucesso REAL.
 * handleNewSale/clearSale/onSuccess copiam as chamadas das páginas;
 * o ctx do checkout é montado como `any` para o mesmo harness rodar
 * antes da correção (quando onAutoPrintReady nem existia no hook).
 */
function PdvCheckoutHarness({ store, onJob }: { store?: any; onJob?: (job: any) => void }) {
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
    // sucesso) — nenhum cupom se perde.
    flushPendingReceipt();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // clearSale da página (verbatim).
  const clearSale = () => {
    c.clearSale();
    setCheckoutStep("cart");
    c.setOrderDone(false);
    setLastSale(null);
  };

  // "Nova venda" da página (correção): a transição acontece PRIMEIRO;
  // a impressão adiada sai em seguida, já sobre a venda limpa — o
  // modal do navegador nunca mais fica entre o operador e a saída
  // da tela de sucesso.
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
        // Cabeça do onSuccess das páginas (verbatim nas chamadas de UI).
        c.clearSale();
        setLastSale({
          total: c.finalTotal,
          paymentMethodLabel: "Dinheiro",
          cashReceived: 25,
          troco: 0,
        });
        setCheckoutStep("success");
        c.setOrderDone(true);
      },
      onClearScheduled: () => {},
      onEmptiesFlowStart: () => {},
      // Correção: o checkout entrega o job em vez de imprimir na hora.
      onAutoPrintReady: (job: any) => {
        stashPendingReceipt(job);
        onJob?.(job);
      },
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
        <div data-testid="etapa-carrinho">itens:{c.cart.length}</div>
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

const renderHarness = (store?: any, onJob?: (job: any) => void) => {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <PdvCheckoutHarness store={store} onJob={onJob} />
    </QueryClientProvider>
  );
};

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

/** Ação do toast "Cupom pronto" capturada na chamada mais recente. */
const cupomToastAction = () => {
  const call = toastMock.mock.calls.find((c: any[]) => c[0] === "Cupom pronto — clique para imprimir");
  expect(call).toBeDefined();
  return (call[1] as any).action as { label: string; onClick: () => void };
};

describe("Item 12 reaberto — impressão automática não pode prender a tela de sucesso", () => {
  it("navegador + configuração LIGADA: concluir NÃO chama window.print; 'Nova venda' transiciona e imprime 1x, sem toast", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "montar venda" }));
    await user.click(screen.getByRole("button", { name: "concluir venda" }));
    expect(await screen.findByText("Venda concluída!")).toBeInTheDocument();

    // Tempo de sobra para o safePrint (50ms) e qualquer timer do checkout.
    await act(async () => {
      await sleep(300);
    });

    // O cerne da falha ao vivo: com auto-print ligado, window.print()
    // NÃO pode ter disparado enquanto a única saída da tela (o clique
    // em "Nova venda") ainda é necessária — o preview é modal.
    expect(printSpy).not.toHaveBeenCalled();
    expect(hasPendingReceipt()).toBe(true);

    await user.click(screen.getByRole("button", { name: "Nova venda" }));

    // Saiu do sucesso para a venda limpa…
    expect(screen.queryByText("Venda concluída!")).not.toBeInTheDocument();
    expect(screen.getByTestId("etapa-carrinho")).toHaveTextContent("itens:0");
    // …e, com a configuração ligada (follow-up P9), o flush imprime
    // 1x DEPOIS da transição, sem toast: o lojista escolheu a
    // automática e o preview modal é esperado aqui.
    await act(async () => {
      await sleep(200);
    });
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(hasPendingReceipt()).toBe(false);
    expect(
      toastMock.mock.calls.some((c: any[]) => c[0] === "Cupom pronto — clique para imprimir")
    ).toBe(false);
  });

  it("navegador + configuração DESLIGADA: concluir mostra o toast, não guarda job e 'Nova venda' não imprime — só o CTA imprime", async () => {
    const user = userEvent.setup();
    renderHarness(STORE_MANUAL);

    await user.click(screen.getByRole("button", { name: "montar venda" }));
    await user.click(screen.getByRole("button", { name: "concluir venda" }));
    expect(await screen.findByText("Venda concluída!")).toBeInTheDocument();

    await act(async () => {
      await sleep(300);
    });

    // Ramo manual do checkout: toast na conclusão, sem imprimir e
    // sem guardar job — não há nada para o flush disparar depois.
    expect(printSpy).not.toHaveBeenCalled();
    expect(hasPendingReceipt()).toBe(false);
    expect(toastMock).toHaveBeenCalledWith(
      "Cupom pronto — clique para imprimir",
      expect.objectContaining({
        duration: 8000,
        action: expect.objectContaining({ label: "Imprimir" }),
      })
    );

    await user.click(screen.getByRole("button", { name: "Nova venda" }));
    expect(screen.queryByText("Venda concluída!")).not.toBeInTheDocument();
    expect(screen.getByTestId("etapa-carrinho")).toHaveTextContent("itens:0");
    await act(async () => {
      await sleep(200);
    });
    expect(printSpy).not.toHaveBeenCalled();

    // O gesto do operador (CTA Imprimir) imprime 1x pelo caminho
    // existente (safePrint dispara window.print ~50ms depois).
    cupomToastAction().onClick();
    await act(async () => {
      await sleep(200);
    });
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it("navegador + configuração LIGADA: reload entre concluir e 'Nova venda' não perde o cupom — a remontagem imprime 1x, sem toast", async () => {
    const user = userEvent.setup();
    const first = renderHarness();

    await user.click(screen.getByRole("button", { name: "montar venda" }));
    await user.click(screen.getByRole("button", { name: "concluir venda" }));
    expect(await screen.findByText("Venda concluída!")).toBeInTheDocument();
    await act(async () => {
      await sleep(150);
    });
    expect(printSpy).not.toHaveBeenCalled();

    // "Reload": desmonta tudo e monta o PDV de novo.
    first.unmount();
    renderHarness();
    expect(screen.queryByText("Venda concluída!")).not.toBeInTheDocument();

    // A remontagem dispara o pendente na montagem — com a
    // configuração ligada, imprime 1x (follow-up P9), sem toast.
    await act(async () => {
      await sleep(700);
    });
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(hasPendingReceipt()).toBe(false);
    expect(
      toastMock.mock.calls.some((c: any[]) => c[0] === "Cupom pronto — clique para imprimir")
    ).toBe(false);
  });

  it("Electron (ponte do preload): 'Nova venda' mantém a impressão automática, sem toast", async () => {
    const user = userEvent.setup();
    (window as any).itasuperPainel = { requestSilentPrint: vi.fn() };
    renderHarness();

    await user.click(screen.getByRole("button", { name: "montar venda" }));
    await user.click(screen.getByRole("button", { name: "concluir venda" }));
    expect(await screen.findByText("Venda concluída!")).toBeInTheDocument();
    await act(async () => {
      await sleep(300);
    });
    expect(printSpy).not.toHaveBeenCalled();
    expect(hasPendingReceipt()).toBe(true);

    await user.click(screen.getByRole("button", { name: "Nova venda" }));

    expect(screen.queryByText("Venda concluída!")).not.toBeInTheDocument();
    expect(screen.getByTestId("etapa-carrinho")).toHaveTextContent("itens:0");
    // No app Windows a impressão é silenciosa (preload): o flush
    // imprime 1x depois da transição, sem toast.
    await act(async () => {
      await sleep(200);
    });
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(hasPendingReceipt()).toBe(false);
    expect(
      toastMock.mock.calls.some((c: any[]) => c[0] === "Cupom pronto — clique para imprimir")
    ).toBe(false);
  });
});

describe("Item 12 reaberto — o gate real, sem ler fonte (F8-estática)", () => {
  // F8-estática (Fase 4, 2026-12-06): a guarda anterior lia o FONTE
  // das páginas e dos módulos com readFileSync + toContain — passava
  // mesmo se a fiação estivesse quebrada em runtime. Estes testes
  // executam o caminho real e afirmam o comportamento observável.
  // Os ramos do flush (autoPrint on/off, job legado, ponte do
  // Electron, CTA do toast) já são executados pelo caminho real em
  // pendingReceipt.test.ts — aqui fica o que só o checkout prova:
  // o job que ele entrega e o ramo que ele toma por configuração.

  it("configuração LIGADA: o checkout real entrega o job pronto via onAutoPrintReady (autoPrint, loja, cópias, pedido) e NÃO imprime na conclusão", async () => {
    const user = userEvent.setup();
    const jobs: any[] = [];
    renderHarness(undefined, (job) => jobs.push(job));

    await user.click(screen.getByRole("button", { name: "montar venda" }));
    await user.click(screen.getByRole("button", { name: "concluir venda" }));
    expect(await screen.findByText("Venda concluída!")).toBeInTheDocument();

    await act(async () => {
      await sleep(300);
    });

    // O hook entregou o job pronto — com a decisão da venda e os
    // dados do cupom — em vez de imprimir direto.
    expect(jobs).toHaveLength(1);
    expect(jobs[0].autoPrint).toBe(true);
    expect(jobs[0].storeName).toBe("Loja Demo");
    expect(jobs[0].options.copies).toBe(2);
    expect(jobs[0].options.paperWidth).toBe(80);
    expect(jobs[0].order.id).toBe("order-1");
    expect(jobs[0].order.total_price).toBe(25);
    // …e nada foi impresso enquanto a tela de sucesso estava montada.
    expect(printSpy).not.toHaveBeenCalled();
    expect(hasPendingReceipt()).toBe(true);
  });

  it("configuração DESLIGADA: o checkout real NUNCA entrega job — mostra o toast na conclusão e nada é guardado", async () => {
    const user = userEvent.setup();
    const jobs: any[] = [];
    renderHarness(STORE_MANUAL, (job) => jobs.push(job));

    await user.click(screen.getByRole("button", { name: "montar venda" }));
    await user.click(screen.getByRole("button", { name: "concluir venda" }));
    expect(await screen.findByText("Venda concluída!")).toBeInTheDocument();

    await act(async () => {
      await sleep(300);
    });

    // Ramo manual do checkout: nenhum job entregue, nenhum job
    // guardado — só o toast com o CTA, na conclusão.
    expect(jobs).toEqual([]);
    expect(hasPendingReceipt()).toBe(false);
    expect(printSpy).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith(
      "Cupom pronto — clique para imprimir",
      expect.objectContaining({
        duration: 8000,
        action: expect.objectContaining({ label: "Imprimir" }),
      })
    );
  });
});
