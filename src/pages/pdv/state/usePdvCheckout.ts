import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { formatBRL, sumMoney } from "@/lib/utils";
import { parseBRL } from "@/hooks/useBRLInput";
import { printPdvReceipt } from "@/lib/thermalPrint";
import { resolvePdvSegment } from "./pdvSegment";
import {
  discountReasonPayload,
  isDiscountReasonValid,
  type PdvDiscountReason,
} from "./pdvDiscountReason";
import type { CartItem, PdvSession } from "../types";
import type { SplitPayment } from "@/components/pdv/PdvSplitPayment";
import { enqueue as outboxEnqueue, isOfflineQueueEnabled, MAX_ENTRIES } from "./pdvOutbox";
import { splitCartItemId } from "../splitCartItemId";
import type { PendingReceiptJob } from "./pendingReceipt";
import { pdvErrorMessage } from "@/lib/pdvError";
import { invalidatePdvFreshData } from "@/lib/pdvFreshData";
import { formatKg, stockAvailableKg, stockQtyNeeded } from "@/lib/pdvPesoEstoque";
import {
  formatDiscountLimitPct,
  parseDiscountLimitPct,
} from "./pdvDiscountLimit";
import {
  CASH_BLOCKED_MESSAGE,
  parseDrawerLimit,
  recordDrawerEvent,
} from "./pdvDrawerLimit";
import {
  cashReceivedGuard,
  parseCashReceivedLimit,
} from "./pdvCashReceivedGuard";
import {
  pdvFromCents,
  pdvPaymentCalc,
  pdvToCents,
} from "./pdvPaymentCalc";

/**
 * Timeout de rede para a RPC (Fase 3).
 * Item 6 (operador 19/12): 1,5s era curto demais — online, com o banco
 * lento, a venda caia na fila "offline" sem explicacao e sincronizava
 * sozinha depois. Offline de verdade (navigator.onLine=false) nem chama
 * a RPC e enfileira na hora; online, espera a resposta do servidor.
 */
const RPC_TIMEOUT_MS = 10_000;
const AUTH_TIMEOUT_MS = 800;
/** Atraso p/ limpar o carrinho após a venda (a tela de sucesso fica visível antes). */
const CLEAR_CART_DELAY_MS = 2000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("rpc_timeout")), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

/**
 * F4-seg (Fase 3): classificação do erro da RPC `pdv_finalize_sale`.
 *
 * - Rede/timeout → a venda cai na fila offline (ou no fallback, se a
 *   fila estiver desligada): pode ser reenviada depois.
 * - "Função inexistente" → venda recusada (Bloco 2: escrita direta
 *   fechada no banco; não existe mais fallback de inserts).
 * - Qualquer outro erro é recusa de NEGÓCIO (ex.: sessão fechada,
 *   estoque insuficiente): a venda é recusada com toast e NADA é
 *   gravado — nem fallback, nem fila. Antes, a sessão fechada caía
 *   no fallback e gravava pedido + itens + movimentos por inserts
 *   diretos, contornando o fechamento do caixa.
 */
const RPC_NETWORK_ERROR = /fetch|network|timeout|failed to fetch/i;
const RPC_FUNCTION_MISSING =
  /could not find the function|function .* does not exist|PGRST202/i;
const RPC_SESSION_CLOSED = /sessão de pdv não está aberta|session_not_open/i;
// Item 1 (reteste 22h): gaveta acima do dobro do teto — o servidor
// recusa o movimento em dinheiro (trigger na migration
// 20261219235000), inclusive dividido com parte em dinheiro.
const RPC_DRAWER_CASH_BLOCKED = /drawer_cash_blocked/i;
// Item 1 (resíduos 23h): valor recebido absurdo — código próprio,
// tratado ANTES do genérico /manager_pin/ (que fala de desconto).
const RPC_CASH_RECEIVED = /cash_received|cash_manager_pin/i;
const RPC_MANAGER_PIN_LOCKED = /manager_pin_locked/i;
// Item 1 (boutique final): recusa do vale é negócio — nunca fila
// offline nem fallback; a mensagem traduzida diz o motivo.
const RPC_VOUCHER = /voucher_|credit_expired|credit_not_found/i;

function isRpcNetworkError(message: string): boolean {
  return RPC_NETWORK_ERROR.test(message);
}

function isRpcFunctionMissing(message: string): boolean {
  return RPC_FUNCTION_MISSING.test(message);
}

function isRpcSessionClosed(message: string): boolean {
  return RPC_SESSION_CLOSED.test(message);
}

/**
 * Tentativa bloqueada pelo servidor entra na Auditoria (evento de
 * bloqueio do episódio, sem duplicar). O saldo/teto do payload são
 * só referência: a RPC recalcula os dois no servidor.
 */
function auditDrawerCashBlockedAttempt(ctx: {
  storeId: string;
  sessionId: string;
  storeSettings: unknown;
  operatorId?: string | null;
}): void {
  const limit = parseDrawerLimit(ctx.storeSettings);
  if (limit === null) return;
  void recordDrawerEvent(
    async (payload) => {
      const { data, error } = await supabase.rpc(
        "pdv_record_drawer_event" as any,
        { _payload: payload } as any,
      );
      return { data, error };
    },
    {
      storeId: ctx.storeId,
      sessionId: ctx.sessionId,
      kind: "bloqueio_dinheiro",
      drawerBalance: 0,
      drawerLimit: limit,
      operatorId: ctx.operatorId ?? null,
      managerPin: null,
    },
  );
}

/**
 * Finalização da venda do PDV — extraído na Fase 1 da refatoração.
 *
 * Responsabilidades:
 *  - validar carrinho/pagamento (split ou simples)
 *  - criar order + order_items
 *  - registrar movimentações (uma por forma de pagamento, suporta split)
 *  - invalidar cache de movimentações do turno
 *  - detectar produtos retornáveis (garrafas) e abrir o fluxo de empties
 *  - imprimir o cupom térmico (best-effort, não bloqueia)
 *
 * Estado externo continua de fora (cart, payment, flags) — esse hook só
 * recebe os dados e age. Mantemos a assinatura ampla porque a finalização
 * envolve várias áreas; a alternativa (passar tudo via props/contexto) é
 * mais pesada que ganho.
 */
export interface CheckoutContext {
  store:
    | {
        id: string;
        name?: string | null;
        settings?: Record<string, any> | any | null;
      }
    | null
    | undefined;
  session: PdvSession | null;
  cart: CartItem[];
  splitMode: boolean;
  splitPayments: SplitPayment[];
  paymentMethod: string;
  cashReceived: string;
  cashVal: number;
  subtotal: number;
  finalTotal: number;
  discountAmount: number;
  troco: number;
  tableId: string;
  /** Comissão da loja (0–100) — geralmente vem de useStorePlan. */
  pdvCommissionRate: number;
  /** Operador PIN logado (Fase 2) — grava em pdv_movements.operator_id. */
  operatorId?: string | null;
  operatorName?: string | null;
  /** PIN do gerente que autorizou desconto acima do limite (gate do carrinho).
   * Vai no payload: o servidor reverifica (pdv_assert_discount_manager_pin). */
  discountManagerPin?: string | null;
  /** Motivo do desconto (P0 PR2): obrigatório com desconto > 0, vai
   * no payload e na fila offline (motivo pode persistir; PIN não). */
  discountReason?: PdvDiscountReason | null;
  /** PIN do gerente que autorizou o valor recebido alto (faixa B).
   * Separado do PIN de desconto: vai em `cash_manager_pin` no
   * payload e o servidor reverifica (pdv_assert_cash_received).
   * Nunca entra na fila offline — sem conexão, a venda espera. */
  cashManagerPin?: string | null;
  /**
   * Item 1 (boutique final): vale-crédito como forma de pagamento.
   * O servidor trava a linha do vale e resgata na MESMA transação
   * da venda; a chave de idempotência é do gesto (retry não
   * resgata dobrado). Venda com vale NUNCA entra na fila offline —
   * sem conexão o saldo poderia ser gasto em dois caixas.
   */
  voucher?: {
    code: string;
    amountCents: number;
    idempotencyKey: string;
    managerPin?: string | null;
  } | null;
  /** Callbacks de UI após sucesso. Recebe o `orderId` gerado (ou placeholder offline).
   * Fase 2: `stockDecremented=true` quando a RPC já baixou o estoque (o
   * chamador pula a baixa client-side); `offlineQueued=true` quando a venda
   * foi enfileirada (a baixa acontece no flush). */
  onSuccess: (info: { orderId: string | null; stockDecremented?: boolean; offlineQueued?: boolean }) => void;
  /**
   * Agendado 2s após o sucesso. Recebe o carrinho finalizado para que o
   * chamador só limpe se ele não mudou (evita apagar nova venda iniciada
   * no intervalo — item 2.7 da auditoria).
   */
  onClearScheduled: (finalizedCart: CartItem[]) => void;
  /**
   * Impressão automática ADIADA (item 12, diagnóstico reaberto em
   * 2026-10-31). Quando a página fornece este callback, o hook NÃO chama
   * `window.print()` durante a conclusão: entrega o job de impressão
   * pronto para a página disparar DEPOIS que o operador sair da tela de
   * sucesso. Motivo: o preview de impressão do navegador é modal e
   * suspende todos os cliques na página — imprimir com a tela de
   * sucesso montada prendia o operador nela (o botão "Nova venda", a
   * única saída, parecia morto até o preview ser resolvido ou a página
   * recarregar). Sem o callback, mantém o comportamento antigo
   * (imprime na conclusão).
   */
  onAutoPrintReady?: (job: PendingReceiptJob) => void;
  onEmptiesFlowStart: (args: {
    orderId: string;
    items: { product_id: string; quantity: number }[];
  }) => void;
}

export function usePdvCheckout() {
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  // Duplo clique/retry do mesmo gesto: uma venda só. O botão já
  // desabilita com loading, mas o segundo clique pode entrar
  // antes do re-render — esta trava síncrona fecha a janela. O
  // servidor também é idempotente (client_uuid + chave do vale),
  // isto evita o erro/toast duplicado na tela.
  const inFlightRef = useRef(false);

  const handleVendaInner = useCallback(
    async (ctx: CheckoutContext) => {
      const {
        store,
        session,
        cart,
        splitMode,
        splitPayments,
        paymentMethod,
        cashReceived,
        cashVal,
        subtotal,
        finalTotal,
        discountAmount,
        troco,
        tableId,
        pdvCommissionRate,
        operatorId,
        operatorName,
        discountManagerPin,
        discountReason,
        cashManagerPin,
        voucher,
        onSuccess,
        onClearScheduled,
        onEmptiesFlowStart,
        onAutoPrintReady,
      } = ctx;

      if (!store?.id || !session) return;
      // Limite de desconto da loja (fonte única, item 2) — só para o
      // texto da recusa casar com a regra que o servidor aplicou.
      const discountLimitLabel = formatDiscountLimitPct(
        parseDiscountLimitPct(store.settings),
      );
      if (cart.length === 0) {
        toast.error("Carrinho vazio.");
        return;
      }
      if (discountAmount > 0 && !isDiscountReasonValid(discountReason)) {
        toast.error("Escolha o motivo do desconto para concluir a venda.");
        return;
      }

      // ── Validação de estoque (bloqueia venda sem estoque) ──
      // CartItem usa `id` como id do produto (não existe `product_id` no tipo).
      // Fase 2 (L-22/L-10): soma as linhas duplicadas por produto e usa a
      // quantidade pesada (weight_grams → unidade do estoque; ficha = kg),
      // espelhando stock_effective_sale_qty no banco. O finalize é a
      // autoridade final (aborta sem saldo); isto é a pré-checagem.
      const stockCheckItems = cart.filter(
        (i: any) =>
          !(i.metadata as any)?.apparel_variant_id &&
          !(i.metadata as any)?.combo_id &&
          i.id
      );
      if (stockCheckItems.length > 0) {
        const productIds = [...new Set(stockCheckItems.map((i: any) => i.id))];
        // Tabela fora dos tipos gerados — cast para evitar TS2589.
        const { data: stocks } = await (supabase as any)
          .from("product_stock")
          .select("product_id, quantity, track_stock, unit")
          .in("product_id", productIds);
        const { data: recipes } = await (supabase as any)
          .from("product_recipes")
          .select("product_id")
          .in("product_id", productIds);
        const stockMap = new Map<string, any>((stocks || []).map((s: any) => [s.product_id, s]));
        const recipeSet = new Set<string>((recipes || []).map((r: any) => r.product_id));
        const requiredByProduct = new Map<string, { qty: number; name: string; weightGrams: number }>();
        for (const item of stockCheckItems) {
          const s = stockMap.get(item.id);
          const grams = Number((item.metadata as any)?.weight_grams) || 0;
          // Espelho de stock_effective_sale_qty (item 3, 19/12): item
          // pesado baixa em kg salvo estoque explicitamente em gramas.
          // Antes, unit "un"/ausente comparava 750 g contra 12,5 kg e
          // recusava a venda como estoque insuficiente.
          const needed = stockQtyNeeded({
            quantity: item.quantity,
            weightGrams: grams,
            stockUnit: s?.unit,
            hasRecipe: recipeSet.has(item.id),
          });
          const prev = requiredByProduct.get(item.id);
          requiredByProduct.set(item.id, {
            qty: (prev?.qty ?? 0) + needed,
            name: item.name,
            weightGrams: (prev?.weightGrams ?? 0) + grams * Math.abs(item.quantity),
          });
        }
        for (const [productId, req] of requiredByProduct) {
          const s = stockMap.get(productId);
          if (s && s.track_stock && Number(s.quantity) < req.qty) {
            const isWeight = req.weightGrams > 0;
            const tem = isWeight
              ? formatKg(stockAvailableKg(s) ?? Number(s.quantity))
              : `${s.quantity} un`;
            const quer = isWeight
              ? formatKg((s?.unit || "").toLowerCase() === "g" ? req.qty / 1000 : req.qty)
              : `${req.qty} un`;
            toast.error(
              `Estoque insuficiente: ${req.name} — tem ${tem}, a venda pede ${quer}.`,
            );
            return;
          }
        }
      }

      // ── Validação de pagamento ──
      // Vale entra como parte do pagamento: dividido/simples fecham
      // o RESTANTE (total − vale). Vale que fecha o total dispensa
      // outra forma. Sem vale, a regra é a de sempre.
      // Regra única em centavos (pdvPaymentCalc), a mesma da tela
      // e do servidor: falta pagar = total − vale aplicado.
      const voucherCents = voucher ? Math.max(0, Math.round(voucher.amountCents)) : 0;
      const paymentCalc = pdvPaymentCalc({
        totalCents: pdvToCents(finalTotal),
        voucherAppliedCents: voucherCents,
        cashReceivedCents:
          paymentMethod === "dinheiro" && !splitMode && cashReceived
            ? pdvToCents(cashVal)
            : null,
        otherPaymentsCents: splitMode
          ? pdvToCents(sumMoney(splitPayments.map((p) => p.amount)))
          : null,
      });
      const voucherAmount = pdvFromCents(voucherCents);
      const remainderTotal = pdvFromCents(paymentCalc.amountDueCents);
      if (voucher && (voucherCents <= 0 || voucherCents > paymentCalc.totalCents)) {
        toast.error("Valor do vale inválido para esta venda. Confira o saldo e o valor aplicado.");
        return;
      }
      if (splitMode) {
        if (!paymentCalc.paymentsCloseTotal) {
          toast.error(
            `Pagamentos não fecham o total: faltam ${formatBRL(
              pdvFromCents(
                Math.abs(
                  paymentCalc.totalCents -
                    (paymentCalc.paymentsTotalCents ?? 0),
                ),
              ),
            )}.`,
          );
          return;
        }
      } else if (paymentCalc.amountDueCents > 0) {
        if (!paymentMethod) {
          toast.error("Selecione o pagamento.");
          return;
        }
        if (
          paymentMethod === "dinheiro" &&
          cashReceived &&
          paymentCalc.missingCents > 0
        ) {
          toast.error(
            `Faltam ${formatBRL(pdvFromCents(paymentCalc.missingCents))} para fechar o pagamento.`,
          );
          return;
        }
      }
      // Venda com vale nunca enfileira offline (saldo em dois caixas).
      if (voucher && typeof navigator !== "undefined" && navigator.onLine === false) {
        toast.error("Sem conexão: o vale-crédito só pode ser usado com internet, para o saldo não ser gasto duas vezes. A venda não foi registrada.");
        return;
      }

      // Item 1 (resíduos 23h): faixa do valor recebido, recalculada
      // aqui da mesma fonte (settings da loja) — não confia no
      // chamador. Só dinheiro sem divisão tem "recebido".
      const cashGuard =
        paymentMethod === "dinheiro" && !splitMode && cashReceived
          ? cashReceivedGuard({
              // Faixa do recebido sobre a FALTA (total − vale), a
              // mesma base da página e do servidor — não o total
              // cheio, que escondia recebido absurdo com vale.
              total: remainderTotal,
              cashReceived: cashVal,
              limit: parseCashReceivedLimit(store.settings),
            })
          : null;
      if (cashGuard?.invalid) {
        toast.error(
          pdvErrorMessage(
            "cash_received_too_high: valor recebido acima do máximo",
          ),
        );
        return;
      }
      // Faixa B offline NÃO enfileira: o PIN do gerente nunca é
      // gravado no aparelho. Sem conexão, espera a internet voltar.
      const browserOfflineNow =
        typeof navigator !== "undefined" && navigator.onLine === false;
      if (cashGuard?.needsManagerPin && browserOfflineNow) {
        toast.error(
          "Valor recebido muito alto precisa da autorização do gerente no servidor. Sem conexão agora: confira a internet e confirme de novo quando ela voltar — a venda não foi registrada.",
        );
        return;
      }

      setLoading(true);
      try {
        const browserOffline = browserOfflineNow;

        // Auditoria de operador (Fase 2 P1): quem registrou a venda.
        // Nunca deixa o PDV travado offline por causa da checagem de auth.
        let createdBy: string | null = null;
        try {
          // Item 6 (carregamento): getSession le a sessao local, sem
          // round-trip de rede antes de cada venda (getUser batia no
          // servidor de auth a cada checkout so para auditar o autor).
          const authPromise: Promise<any> = supabase.auth.getSession();
          const { data: authData } = (await withTimeout(
            authPromise,
            AUTH_TIMEOUT_MS,
          )) as any;
          createdBy = authData?.user?.id ?? authData?.session?.user?.id ?? null;
        } catch (authError) {
          console.warn("[PDV] Auth audit skipped:", authError);
        }

        const otherPayments = splitMode
          ? splitPayments
          : remainderTotal > 0.004
            ? [{ method: paymentMethod, amount: remainderTotal }]
            : [];
        const paymentsPayload = voucher
          ? [
              ...otherPayments,
              {
                method: "vale_credito",
                amount: voucherAmount,
                voucher_code: voucher.code,
              },
            ]
          : otherPayments;
        const primaryMethod =
          [...paymentsPayload].sort((a, b) => b.amount - a.amount)[0]?.method ||
          paymentMethod ||
          "dinheiro";

        // 1) Order — tenta RPC atômica primeiro (Fase 1 P0: 3 inserts não
        //    atômicos podiam deixar pedido sem itens / sem movimento).
        //    Se a RPC ainda não foi aplicada no banco externo, cai no fluxo
        //    antigo de 3 inserts (backward-compat).
        let orderId: string | null = null;
        // Fase 3: client_uuid garante idempotência no banco quando a fila
        // offline reenviar o mesmo payload.
        const clientUuid =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const rpcPayload = {
          client_uuid: clientUuid,
          store_id: store.id,
          session_id: session.id,
          table_identifier: tableId || null,
          subtotal,
          pdv_discount: discountAmount,
          commission_rate: pdvCommissionRate ?? 0,
          total_price: finalTotal,
          payment_method: primaryMethod,
          payments: paymentsPayload,
          created_by: createdBy,
          operator_id: operatorId ?? null,
          operator_name: operatorName ?? null,
          manager_pin: discountManagerPin ?? null,
          discount_reason_category: discountReasonPayload(discountReason).category,
          discount_reason_text: discountReasonPayload(discountReason).text,
          // Item 1 (resíduos 23h): o recebido finalmente vai ao
          // servidor (antes só payments[].amount = total), separado
          // do PIN de desconto. Pré-migration o servidor ignora as
          // chaves novas e a guarda da tela já valeu.
          cash_received:
            paymentMethod === "dinheiro" && !splitMode && cashReceived
              ? cashVal
              : null,
          cash_manager_pin: cashManagerPin ?? null,
          // Item 1 (boutique final): código/chave/PIN do vale. O PIN
          // nunca entra na fila offline — venda com vale nem enfileira.
          voucher_code: voucher?.code ?? null,
          voucher_idempotency_key: voucher?.idempotencyKey ?? null,
          voucher_manager_pin: voucher?.managerPin ?? null,
          // Fase 2 (L-02a): baixa o estoque DENTRO da transação do finalize.
          decrement_stock: true,
          items: cart.map((item) => {
            // N1 (F4): id composto quebra o cast `::uuid` dentro de
            // `pdv_finalize_sale`. Envia uuid pai + metadata com a variante.
            const split = splitCartItemId(item);
            return {
              product_id: split.productId,
              quantity: item.quantity,
              unit_price: item.price,
              addons:
                item.addons && item.addons.length > 0 ? item.addons : null,
              observations: item.observations || null,
              metadata: split.metadata,
            };
          }),
        };
        let shouldQueueOffline = browserOffline;
        let offlineQueued = false;
        let rpcSucceeded = false;

        if (!shouldQueueOffline) {
          try {
            const rpcPromise = (async () =>
              supabase.rpc("pdv_finalize_sale" as any, { _payload: rpcPayload } as any))();
            const { data: rpcRes, error: rpcErr } = (await withTimeout(
              rpcPromise,
              RPC_TIMEOUT_MS,
            )) as any;
            if (!rpcErr && rpcRes) {
              orderId =
                typeof rpcRes === "string"
                  ? rpcRes
                  : (rpcRes as any)?.order_id ?? (rpcRes as any)?.id ?? null;
              rpcSucceeded = orderId != null;
            } else if (rpcErr) {
              const message = String(rpcErr.message ?? rpcErr);
              if (RPC_DRAWER_CASH_BLOCKED.test(message)) {
                auditDrawerCashBlockedAttempt({
                  storeId: store.id,
                  sessionId: session.id,
                  storeSettings: store.settings,
                  operatorId,
                });
                toast.error(CASH_BLOCKED_MESSAGE);
                return;
              }
              // Fase 2 (L-03): sem saldo, a venda NÃO conclui — nem fallback,
              // nem fila offline. O operador ajusta o carrinho e tenta de novo.
              if (/insufficient_stock/i.test(message)) {
                toast.error("Estoque insuficiente para concluir a venda. Ajuste o carrinho e tente de novo.");
                return;
              }
              // F4-seg (Fase 3): sessão fechada (e qualquer outra recusa de
              // negócio) NÃO cai no fallback nem na fila — a venda é
              // recusada e nada é gravado.
              if (isRpcSessionClosed(message)) {
                toast.error("Sessão de PDV não está aberta. Reabra o caixa e tente de novo.");
                return;
              }
              if (isRpcNetworkError(message) && voucher) {
                // Timeout/rede com vale: não enfileira. A chave de
                // idempotência do gesto protege o retry manual.
                toast.error("A conexão caiu ao concluir com vale-crédito. Confira o histórico antes de tentar de novo — o vale não foi usado duas vezes.");
                return;
              } else if (isRpcNetworkError(message)) {
                shouldQueueOffline = true;
              } else if (isRpcFunctionMissing(message)) {
                // Bloco 2 (E2E 18/12): sem fallback de inserts diretos —
                // escrita direta em orders/order_items/pdv_movements está
                // fechada no banco. RPC ausente = venda recusada.
                console.warn("[PDV] RPC pdv_finalize_sale ausente:", rpcErr);
                toast.error("Não foi possível concluir a venda. Tente de novo.");
                return;
              } else if (RPC_CASH_RECEIVED.test(message)) {
                toast.error(pdvErrorMessage(message));
                return;
              } else if (RPC_MANAGER_PIN_LOCKED.test(message)) {
                toast.error(pdvErrorMessage(message));
                return;
              } else if (RPC_VOUCHER.test(message)) {
                toast.error(pdvErrorMessage(message, "Não foi possível usar o vale nesta venda."));
                return;
              } else if (/discount_reason/i.test(message)) {
                toast.error("Escolha o motivo do desconto para concluir a venda.");
                return;
              } else if (/manager_pin/i.test(message)) {
                toast.error(
                  voucher
                    ? "Resgate acima do limite precisa de autorização do gerente."
                    : `Desconto acima de ${discountLimitLabel} precisa de autorização do gerente.`,
                );
                return;
              } else if (/client_uuid_conflict/i.test(message)) {
                // Bloco 3 A8: identificador já usado — nada foi vendido;
                // concluir de novo gera um identificador novo.
                toast.error("Esta venda não foi registrada. Conclua de novo.");
                return;
              } else if (/invalid_weight/i.test(message)) {
                toast.error("Informe o peso do produto para concluir a venda.");
                return;
              } else if (/missing_variant/i.test(message)) {
                toast.error("Escolha o tamanho/cor do produto para concluir a venda.");
                return;
              } else {
                // Outro erro de negócio: recusa sem venda, sem fallback, sem fila.
                toast.error("Não foi possível concluir a venda. Tente de novo.");
                return;
              }
            }
          } catch (rpcCatch) {
            // F4-seg (Fase 3): nem todo throw é offline — o timeout do
            // withTimeout ("rpc_timeout") e a falha de rede enfileiram;
            // a recusa de negócio lançada como exceção recusa a venda.
            const message = String((rpcCatch as any)?.message ?? rpcCatch);
            if (RPC_DRAWER_CASH_BLOCKED.test(message)) {
              auditDrawerCashBlockedAttempt({
                storeId: store.id,
                sessionId: session.id,
                storeSettings: store.settings,
                operatorId,
              });
              toast.error(CASH_BLOCKED_MESSAGE);
              return;
            } else if (isRpcNetworkError(message) && voucher) {
              toast.error("A conexão caiu ao concluir com vale-crédito. Confira o histórico antes de tentar de novo — o vale não foi usado duas vezes.");
              return;
            } else if (isRpcNetworkError(message)) {
              shouldQueueOffline = true;
              console.warn("[PDV] RPC pdv_finalize_sale falhou:", rpcCatch);
            } else if (isRpcFunctionMissing(message)) {
              console.warn("[PDV] RPC pdv_finalize_sale ausente:", rpcCatch);
              toast.error("Não foi possível concluir a venda. Tente de novo.");
              return;
            } else if (RPC_CASH_RECEIVED.test(message)) {
              toast.error(pdvErrorMessage(message));
              return;
            } else if (RPC_MANAGER_PIN_LOCKED.test(message)) {
              toast.error(pdvErrorMessage(message));
              return;
            } else if (RPC_VOUCHER.test(message)) {
              toast.error(pdvErrorMessage(message, "Não foi possível usar o vale nesta venda."));
              return;
            } else if (/discount_reason/i.test(message)) {
              toast.error("Escolha o motivo do desconto para concluir a venda.");
              return;
            } else if (/manager_pin/i.test(message)) {
              toast.error(
                voucher
                  ? "Resgate acima do limite precisa de autorização do gerente."
                  : `Desconto acima de ${discountLimitLabel} precisa de autorização do gerente.`,
              );
              return;
            } else if (/client_uuid_conflict/i.test(message)) {
              toast.error("Esta venda não foi registrada. Conclua de novo.");
              return;
            } else if (/invalid_weight/i.test(message)) {
              toast.error("Informe o peso do produto para concluir a venda.");
              return;
            } else if (/missing_variant/i.test(message)) {
              toast.error("Escolha o tamanho/cor do produto para concluir a venda.");
              return;
            } else {
              toast.error(
                isRpcSessionClosed(message)
                  ? "Sessão de PDV não está aberta. Reabra o caixa e tente de novo."
                  : "Não foi possível concluir a venda. Tente de novo.",
              );
              return;
            }
          }
        }

        // Fase 3: se a RPC não voltou (timeout / offline) e a feature flag
        // está ativa, enfileira e trata como sucesso — o cupom é impresso e
        // o operador entrega o produto. A fila reenvia depois.
        if (
          !orderId &&
          shouldQueueOffline &&
          cashGuard?.needsManagerPin
        ) {
          // Faixa B com a rede caindo no meio: nada de fila — o PIN
          // do gerente não pode ser gravado no aparelho.
          toast.error(
            "A conexão caiu e o valor recebido muito alto precisa da autorização do gerente no servidor. Confira a internet e confirme de novo — a venda não foi registrada nem ficou na fila.",
          );
          return;
        }
        if (!orderId && shouldQueueOffline && discountManagerPin) {
          // Desconto acima do limite autorizado por PIN: a fila não
          // pode guardar o PIN (P0 PR2) e o replay sem PIN seria
          // recusado — a venda espera a conexão, como o vale.
          toast.error(
            "A conexão caiu e o desconto acima do limite precisa da autorização do gerente no servidor. Confira a internet e confirme de novo — a venda não foi registrada nem ficou na fila.",
          );
          return;
        }
        if (!orderId && shouldQueueOffline && isOfflineQueueEnabled()) {
          // Defesa em profundidade: nenhum PIN de gerente vai para o
          // localStorage, nem se um chamador futuro errar. O motivo
          // do desconto vai junto (não é segredo).
          const {
            manager_pin: _discountPin,
            cash_manager_pin: _cashPin,
            voucher_manager_pin: _voucherPin,
            ...queuePayload
          } = rpcPayload as typeof rpcPayload & {
            cash_manager_pin?: string | null;
          };
          const enqueued = outboxEnqueue({
            client_uuid: clientUuid,
            store_id: store.id,
            payload: queuePayload,
          });
          if (enqueued) {
            try {
              window.dispatchEvent(new Event("pdv-outbox-changed"));
            } catch {}
            orderId = clientUuid; // placeholder para o cupom / fluxos seguintes
            offlineQueued = true;
            // Item 6: dizer POR QUE enfileirou — sem conexao e diferente
            // de servidor lento estando online. Nos dois casos a fila
            // sincroniza sozinha; nao vender de novo.
            toast.warning(
              browserOffline
                ? "Sem conexão — venda salva na fila e sincroniza quando a internet voltar."
                : "Servidor demorou a responder — venda salva na fila e sincroniza sozinha. Não venda de novo.",
            );
          } else {
            toast.error(`Fila offline cheia (${MAX_ENTRIES}). Verifique a conexão.`);
          }
        }

        if (!orderId) {
          // Sem RPC e sem fila offline não há venda: nada é gravado
          // (o fallback de inserts diretos foi removido no Bloco 2).
          return;
        }

        // Item 1 (19/12): invalida de uma vez TUDO que Relatórios,
        // Financeiro e Estoque leem (antes era um subconjunto — valor
        // médio, extrato, lucro, operadores, insumos e estoque baixo
        // ficavam com o dado de antes da venda). A pintura dessas telas
        // ainda espera o dado fresco (pdvFreshGate), então mesmo a
        // chave esquecida não mostraria valor velho sem aviso.
        invalidatePdvFreshData(queryClient);
        onSuccess({ orderId, stockDecremented: rpcSucceeded, offlineQueued });
        // SEM toast de sucesso aqui: a tela "Venda concluída!" já é a
        // confirmação visual da venda. O toast antigo ("✅ Venda
        // finalizada!") renderizava no rodapé bem sobre o botão
        // "Nova venda" e não sumia — o operador ficava preso na tela
        // de sucesso sem conseguir iniciar a próxima venda
        // (bug de 2026-10-20). Avisos importantes (offline, cupom
        // manual) continuam existindo nos seus próprios fluxos.

        // 4) Empties (garrafas retornáveis) — best-effort
        if (!offlineQueued && !browserOffline) {
          try {
            const { data: prods } = await withTimeout(
              (async () =>
                supabase
                  .from("products")
                  .select("id, metadata")
                  .in(
                  "id",
                  cart
                    .filter((i: any) => !(i.metadata as any)?.combo_id)
                    .map((i) => i.id),
                ))(),
              RPC_TIMEOUT_MS,
            ) as any;
            const hasReturnable = (prods || []).some(
              (p: any) => p?.metadata?.returnable_bottle,
            );
            if (hasReturnable) {
              onEmptiesFlowStart({
                orderId: orderId,
                items: cart.map((i) => ({ product_id: i.id, quantity: i.quantity })),
              });
            }
          } catch (e) {
            console.warn("Empties detection skipped:", e);
          }
        }

        // 5) Impressão térmica — best-effort
        try {
          // Bug P1: quando `settings` é null/undefined, `?.auto_print_pdv`
          // vira undefined e `!== false` era true — imprimia sempre. Agora
          // exigimos que a configuração exista e seja diferente de false.
          const settingsObj = (store?.settings as any) || {};
          const autoPrint = settingsObj.auto_print_pdv !== false;
          // Payload único do recibo (dedup — item 19 do relatório).
          const buildReceiptPayload = () => ({
            id: orderId,
            created_at: new Date().toISOString(),
            subtotal,
            pdv_discount: discountAmount,
            total_price: finalTotal,
            payment_method: primaryMethod,
            cash_received:
              !splitMode && paymentMethod === "dinheiro" && cashReceived
                ? parseBRL(cashReceived)
                : undefined,
            troco:
              !splitMode && paymentMethod === "dinheiro" && cashReceived
                ? troco
                : undefined,
            table_identifier: tableId || null,
            payments: paymentsPayload,
            order_items: cart.map((item) => ({
              quantity: item.quantity,
              unit_price: item.price,
              products: { name: item.name },
              addons: item.addons && item.addons.length > 0 ? item.addons : null,
              observations: item.observations || null,
              metadata: item.metadata || null,
              printer_target: (item as any).printer_target ?? null,
            })),
          });
          const printOpts = {
            segment: resolvePdvSegment(store as any).segment,
            copies: settingsObj.print_copies === 1 ? 1 : 2,
            paperWidth: settingsObj.print_paper_width === 58 ? 58 : 80,
            splitByPrinter:
              resolvePdvSegment(store as any).segment !== "boutique" &&
              settingsObj.print_split_kitchen !== false &&
              cart.some((it) => (it as any).printer_target === "kitchen"),
          } as const;
          if (!autoPrint) {
            // Lojista optou por imprimir manualmente — deixamos o CTA no toast.
            toast("Cupom pronto — clique para imprimir", {
              action: {
                label: "Imprimir",
                onClick: () => {
                  try {
                    printPdvReceipt(buildReceiptPayload(), store?.name || "Loja", printOpts);
                  } catch (e) { console.warn("print error", e); }
                },
              },
              duration: 8000,
            });
          } else if (onAutoPrintReady) {
            // Item 12 (reaberto): NÃO imprimir agora. A tela de sucesso
            // acabou de montar e a única saída dela é um clique na
            // página — window.print() abriria o preview modal do
            // navegador por cima e prenderia o operador na tela.
            // Entregamos o job pronto; a página imprime DEPOIS da
            // transição (ver pendingReceipt.ts). O job carrega a
            // decisão da venda (autoPrint, da configuração
            // auto_print_pdv) para o flush honrar a escolha do
            // lojista no navegador (follow-up P9).
            onAutoPrintReady({
              order: buildReceiptPayload(),
              storeName: store?.name || "Loja",
              options: { ...printOpts },
              autoPrint,
            });
          } else {
            printPdvReceipt(buildReceiptPayload(), store?.name || "Loja", printOpts);
          }
        } catch (e) {
          console.warn("Erro ao imprimir:", e);
        }

        // 6) Limpar venda após pequeno delay (deixa toast visível)
        // Fase 3 item 10 — abre gaveta ESC/POS quando venda em dinheiro (opt-in).
        try {
          const settingsObj = (store?.settings as any) || {};
          const drawerEnabled = settingsObj.pdv_drawer_enabled === true;
          const hasCash =
            primaryMethod === "dinheiro" ||
            paymentsPayload.some((p: any) => p?.method === "dinheiro");
          if (drawerEnabled && hasCash && !offlineQueued) {
            const { openCashDrawer } = await import("@/lib/cashDrawer");
            void openCashDrawer();
          }
        } catch (e) { console.warn("[PDV] cash drawer skipped:", e); }

        setTimeout(() => onClearScheduled(cart), CLEAR_CART_DELAY_MS);
      } catch (e: any) {
        toast.error(pdvErrorMessage(e, "Erro ao finalizar."));
      } finally {
        setLoading(false);
      }
    },
    [queryClient],
  );

  const handleVenda = useCallback(
    async (ctx: CheckoutContext) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      try {
        await handleVendaInner(ctx);
      } finally {
        inFlightRef.current = false;
      }
    },
    [handleVendaInner],
  );

  return { handleVenda, checkoutLoading: loading };
}