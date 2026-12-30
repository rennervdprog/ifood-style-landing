import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowLeft, Banknote, CheckCircle2, Clock, CreditCard, Lock,
  Receipt, Smartphone, Trash2, Users, Utensils,
} from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { parseBRL } from "@/hooks/useBRLInput";
import { pdvErrorMessage } from "@/lib/pdvError";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import {
  usePdvTables, usePdvTabItems, usePdvTabPayments,
  rpcTabSetDiscount, rpcTabRegisterPayment, rpcTabVoidPayment,
  rpcCloseTabSplit, verifyTabClosed, isPdvTimeoutOrNetworkError,
  type PdvTabPaymentRow,
} from "@/pages/pdv/state/usePdvTables";
import type { PdvSession } from "@/pages/pdv/types";
import {
  pdvTabTotals, remainingPeopleQuotas, tabItemShares,
  tabServiceFeeConfig, waiterTabTitle,
} from "@/pages/pdv/waiter/waiterLogic";
import {
  discountNeedsManagerPin, formatDiscountLimitPct,
} from "@/pages/pdv/state/pdvDiscountLimit";
import { parseManagerPinConfig } from "@/pages/pdv/state/pdvManagerPinActions";
import {
  cashReceivedGuard, cashReceivedWarning, DEFAULT_CASH_RECEIVED_LIMIT,
  MAX_CASH_RECEIVED,
} from "@/pages/pdv/state/pdvCashReceivedGuard";
import { invalidatePdvFreshData } from "@/lib/pdvFreshData";
import {
  isDiscountReasonCategory,
  isDiscountReasonValid,
  type PdvDiscountReason,
} from "@/pages/pdv/state/pdvDiscountReason";
import { PdvReasonPicker } from "./PdvReasonPicker";

const METHODS = [
  { id: "dinheiro", label: "Dinheiro", icon: Banknote },
  { id: "maquininha_pix", label: "Pix manual", icon: Smartphone },
  { id: "maquininha_credito", label: "Crédito manual", icon: CreditCard },
  { id: "maquininha_debito", label: "Débito manual", icon: CreditCard },
] as const;

const methodLabel = (id: string) =>
  METHODS.find((m) => m.id === id)?.label ?? id;

function timeAgo(iso: string): string {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "agora";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h${m % 60}m` : `${h}h`;
}

const cents = (v: number) => Math.round(v * 100) / 100;

interface Props {
  storeId: string;
  tabId: string;
  session: PdvSession | null;
  storeSettings?: Record<string, any> | null;
  discountLimitPct: number;
  cashReceivedLimit?: number;
  commissionRate?: number;
  operator: { id: string; name: string } | null;
  onExit: () => void;
  onDone: () => void;
}

type Mode = "misto" | "pessoas" | "itens";

/**
 * Modo comanda da aba Vender (22/12/2026): só entra vindo de
 * Mesas > Finalizar no caixa. A venda normal de balcão não muda.
 * Itens da comanda travados; desconto, divisão por pessoas/itens e
 * pagamento misto com parciais registrados no servidor — sair e
 * voltar retoma do mesmo saldo, mesa só libera ao zerar.
 */
export function PdvTabCheckoutView({
  storeId, tabId, session, storeSettings, discountLimitPct,
  cashReceivedLimit = DEFAULT_CASH_RECEIVED_LIMIT, commissionRate = 0,
  operator, onExit, onDone,
}: Props) {
  const qc = useQueryClient();
  const { tables, tabs, loading: tabsLoading } = usePdvTables(storeId);
  const { items, loading: itemsLoading } = usePdvTabItems(tabId);
  const { payments, loading: paymentsLoading } = usePdvTabPayments(tabId);
  const tab = tabs.find((t) => t.id === tabId) ?? null;
  const tableLabel = tab?.table_id
    ? tables.find((t) => t.id === tab.table_id)?.label
    : null;
  const title = tab ? waiterTabTitle(tab, tableLabel) : "Comanda";
  const waiterName = useMemo(() => {
    const names = [...new Set(items.map((i) => i.operator_name).filter(Boolean))];
    return names.length > 0
      ? names.join(", ")
      : tab?.waiter_operator_name ?? tab?.opened_by_operator_name ?? null;
  }, [items, tab]);

  const subtotal = cents(items.reduce(
    (s, it) => s + Number(it.quantity) * Number(it.unit_price), 0));
  const totals = pdvTabTotals(
    subtotal,
    tabServiceFeeConfig(tab, storeSettings?.pdv_service_fee),
    Number(tab?.checkout_discount ?? 0));
  const activePayments = payments.filter((p) => !p.voided_at);
  const paid = cents(activePayments.reduce((s, p) => s + Number(p.amount), 0));
  const balance = cents(Math.max(0, totals.total - paid));
  const shares = useMemo(
    () => tabItemShares(items, { ...totals, balance }, payments),
    [items, totals, payments, balance],
  );
  const loading = tabsLoading || itemsLoading || paymentsLoading;

  const [mode, setMode] = useState<Mode>("misto");
  const [method, setMethod] = useState<string>("dinheiro");
  const [amountInput, setAmountInput] = useState("");
  const [cashInput, setCashInput] = useState("");
  const [people, setPeople] = useState(2);
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [discountInput, setDiscountInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmFinal, setConfirmFinal] = useState<null | {
    amount: number; cashReceived: number | null;
    allocations: Array<{ tab_item_id: string; amount: number }>;
  }>(null);
  const [gate, setGate] = useState<null | {
    title: string; action: (pin: string) => void; reason?: boolean;
  }>(null);
  // Motivo do desconto da comanda (P0 PR2): null = o que já está
  // gravado na comanda; escolher na tela passa a valer no Aplicar.
  const [discountReasonLocal, setDiscountReasonLocal] =
    useState<PdvDiscountReason | null>(null);
  const discountReason: PdvDiscountReason = discountReasonLocal ?? {
    category: isDiscountReasonCategory(tab?.checkout_discount_reason_category)
      ? tab.checkout_discount_reason_category
      : null,
    text: tab?.checkout_discount_reason_text ?? "",
  };
  const [voidTarget, setVoidTarget] = useState<PdvTabPaymentRow | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [cashConfirmed, setCashConfirmed] = useState(false);
  const [closeNotice, setCloseNotice] = useState<string | null>(null);
  const discountPinRef = useRef<string | null>(null);
  const cashPinRef = useRef<string | null>(null);
  const paymentKeyRef = useRef<string | null>(null);

  const refreshAll = async () => {
    await Promise.all([
      qc.refetchQueries({ queryKey: ["pdv-tabs-open", storeId] }),
      qc.refetchQueries({ queryKey: ["pdv-tables", storeId] }),
      qc.refetchQueries({ queryKey: ["pdv-tab-items", tabId] }),
      qc.refetchQueries({ queryKey: ["pdv-tab-payments", tabId] }),
      qc.refetchQueries({ queryKey: ["pdv-tabs-totals"] }),
      qc.refetchQueries({ queryKey: ["pdv-tabs-paid"] }),
    ]);
  };

  // Cotas congeladas no total: pagar uma cota não recalcula as
  // restantes como saldo/pessoas (P2 reteste 23/12/2026).
  const peopleAmounts = remainingPeopleQuotas(totals.total, paid, people);
  const selectedSum = cents(shares
    .filter((s) => selectedItems.has(s.tabItemId))
    .reduce((sum, s) => sum + s.remaining, 0));
  const suggestedAmount = mode === "pessoas"
    ? peopleAmounts[0] ?? balance
    : mode === "itens"
      ? selectedSum
      : balance;
  const amount = Math.min(balance, amountInput.trim() ? cents(parseBRL(amountInput)) : suggestedAmount);
  const cashReceived = method === "dinheiro"
    ? (cashInput.trim() ? cents(parseBRL(cashInput)) : amount)
    : null;
  const troco = method === "dinheiro" && cashReceived !== null
    ? cents(Math.max(0, cashReceived - amount))
    : 0;
  const guard = cashReceivedGuard({
    total: amount, cashReceived, limit: cashReceivedLimit,
  });

  const allocationsFor = (): Array<{ tab_item_id: string; amount: number }> =>
    mode === "itens"
      ? shares
          .filter((s) => selectedItems.has(s.tabItemId) && s.remaining > 0)
          .map((s) => ({ tab_item_id: s.tabItemId, amount: s.remaining }))
      : [];

  const doRegisterPartial = async () => {
    if (!session) return;
    setBusy(true);
    try {
      if (!paymentKeyRef.current) {
        paymentKeyRef.current = `tabpay:${tabId}:${crypto.randomUUID()}`;
      }
      await rpcTabRegisterPayment({
        tabId, sessionId: session.id, method, amount,
        cashReceived, allocations: allocationsFor(),
        operatorId: operator?.id ?? null, operatorName: operator?.name ?? "Dono da loja",
        idempotencyKey: paymentKeyRef.current,
        cashManagerPin: cashPinRef.current,
      });
      paymentKeyRef.current = null;
      cashPinRef.current = null;
      setAmountInput("");
      setCashInput("");
      setCashConfirmed(false);
      setSelectedItems(new Set());
      await refreshAll();
      invalidatePdvFreshData(qc);
      toast.success(`Pagamento parcial registrado. Saldo restante ${formatBRL(cents(balance - amount))}.`);
    } catch (e: any) {
      // Timeout: a chave de idempotência fica guardada — repetir o
      // gesto devolve o mesmo pagamento, nunca cobra duas vezes.
      toast.error(isPdvTimeoutOrNetworkError(e)
        ? "Pagamento não confirmado (conexão lenta). Toque de novo: não cobra duas vezes."
        : pdvErrorMessage(e, "Falha ao registrar pagamento"));
      await refreshAll();
    } finally {
      setBusy(false);
    }
  };

  const doCloseFinal = async (finalAmount: number, finalCash: number | null) => {
    if (!session) return;
    setBusy(true);
    setCloseNotice(null);
    try {
      await rpcCloseTabSplit({
        tabId, sessionId: session.id,
        payments: finalAmount > 0 ? [{ method, amount: finalAmount }] : [],
        commissionRate,
        managerPin: discountPinRef.current,
        cashReceived: method === "dinheiro" ? finalCash : null,
        cashManagerPin: cashPinRef.current,
        operatorId: operator?.id ?? null, operatorName: operator?.name ?? "Dono da loja",
      });
      discountPinRef.current = null;
      cashPinRef.current = null;
      await refreshAll();
      invalidatePdvFreshData(qc);
      toast.success(`${title} fechada. Mesa liberada.`);
      onDone();
    } catch (e: any) {
      // Timeout/sem conexão NÃO trava a tela nem pede reload:
      // confere no servidor se fechou; se não fechou, estado
      // recuperável com retry idempotente (não duplica a venda).
      if (isPdvTimeoutOrNetworkError(e)) {
        const check = await verifyTabClosed(tabId).catch(
          () => ({ closed: false, orderId: null }));
        await refreshAll();
        if (check.closed) {
          toast.success(`${title} fechada. Mesa liberada.`);
          onDone();
          return;
        }
        setCloseNotice(
          "O fechamento não foi confirmado (conexão lenta). " +
          "A comanda continua aberta e nada foi cobrado duas vezes: " +
          "toque em Finalizar de novo para confirmar.",
        );
        toast.error("Fechamento não confirmado — tente de novo, sem recarregar.");
        return;
      }
      toast.error(pdvErrorMessage(e, "Falha ao finalizar a comanda"));
      await refreshAll();
    } finally {
      setBusy(false);
      setConfirmFinal(null);
    }
  };

  const handlePay = () => {
    if (!session) { toast.error("Abra o caixa para receber."); return; }
    if (amount <= 0) { toast.error("Informe o valor do pagamento."); return; }
    if (mode === "itens" && selectedItems.size === 0) {
      toast.error("Selecione os itens que esta pessoa vai pagar.");
      return;
    }
    if (method === "dinheiro" && cashReceived !== null && cashReceived < amount) {
      toast.error("Valor recebido menor que o valor aplicado.");
      return;
    }
    if (guard.invalid) {
      toast.error(cashReceivedWarning({
        tier: guard.tier, formattedTotal: formatBRL(amount),
        formattedReceived: formatBRL(cashReceived ?? 0),
        formattedTroco: formatBRL(troco),
        formattedLimit: formatBRL(cashReceivedLimit),
        formattedMax: formatBRL(MAX_CASH_RECEIVED),
      }));
      return;
    }
    const proceed = () => {
      if (amount >= balance - 0.004) {
        // Zera a comanda: confirmação final com formas e valores.
        setConfirmFinal({
          amount: balance, cashReceived, allocations: allocationsFor(),
        });
      } else {
        void doRegisterPartial();
      }
    };
    if (guard.needsManagerPin && !cashPinRef.current) {
      setGate({
        title: "Gerente: valor recebido alto",
        action: (pin) => { cashPinRef.current = pin; proceed(); },
      });
      return;
    }
    if (guard.needsConfirmation && !cashConfirmed) {
      toast.error("Confira o valor recebido alto e marque a confirmação.");
      return;
    }
    proceed();
  };

  const applyDiscount = async (pin?: string) => {
    const pct = Number(discountInput.replace(",", "."));
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      toast.error("Informe o desconto em % (0 a 100).");
      return;
    }
    const discount = cents((subtotal * pct) / 100);
    if (discount > 0 && !isDiscountReasonValid(discountReason)) {
      toast.error("Escolha o motivo do desconto para aplicar.");
      return;
    }
    const run = async (managerPin?: string) => {
      setBusy(true);
      try {
        await rpcTabSetDiscount({
          tabId, discount, managerPin: managerPin ?? null,
          operatorId: operator?.id ?? null, operatorName: operator?.name ?? "Dono da loja",
          reasonCategory: discount > 0 ? discountReason.category : null,
          reasonText: discount > 0 ? discountReason.text || null : null,
        });
        if (managerPin) discountPinRef.current = managerPin;
        setDiscountInput("");
        await refreshAll();
        toast.success(discount > 0
          ? `Desconto de ${formatBRL(discount)} aplicado à comanda.`
          : "Desconto removido da comanda.");
      } catch (e: any) {
        toast.error(pdvErrorMessage(e, "Falha ao aplicar desconto"));
      } finally {
        setBusy(false);
      }
    };
    if (pin) { void run(pin); return; }
    const discountPinOn = parseManagerPinConfig(storeSettings)
      .desconto_acima_limite;
    if (discountPinOn && discountNeedsManagerPin({ subtotal, discountAmount: discount, limitPct: discountLimitPct })) {
      setGate({
        title: `Gerente: desconto acima de ${formatDiscountLimitPct(discountLimitPct)}`,
        action: (managerPin) => void run(managerPin),
        reason: true,
      });
      return;
    }
    void run();
  };

  const discountPctNow = subtotal > 0 ? (totals.discount / subtotal) * 100 : 0;
  // Item 4: desconto já autorizado nesta comanda (percentual igual,
  // base não maior) não pede PIN de novo ao fechar.
  const discountAuthorized = !!tab?.checkout_discount_authorized_by_operator_id
    && tab?.checkout_discount_pct != null
    && Math.abs(totals.discount - Math.round(subtotal * Number(tab.checkout_discount_pct)) / 100) <= 0.01
    && subtotal <= Number(tab?.checkout_discount_authorized_subtotal ?? 0) + 0.01
    && totals.discount <= Number(tab?.checkout_discount_authorized_discount ?? 0) + 0.01;
  const finalNeedsDiscountPin = discountNeedsManagerPin({
    subtotal, discountAmount: totals.discount, limitPct: discountLimitPct,
  }) && !discountPinRef.current && !discountAuthorized;

  return (
    <div className="flex-1 overflow-y-auto pb-28">
      <div className="mx-auto w-full max-w-3xl px-3 py-3 space-y-3">
        <button
          onClick={onExit}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-border px-3 text-sm font-bold"
        >
          <ArrowLeft className="h-4 w-4" /> Voltar para Mesas
        </button>

        {/* Banner da comanda */}
        <section className="rounded-2xl border border-primary/40 bg-primary/5 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-xl font-black break-words [overflow-wrap:anywhere]">
                <Utensils className="h-5 w-5 shrink-0 text-primary" /> {title}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {tab?.customer_name ? `${tab.customer_name} · ` : ""}
                {waiterName ? `garçom ${waiterName} · ` : ""}
                {tab ? <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" /> aberta há {timeAgo(tab.opened_at)}</span> : "carregando…"}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Saldo restante</p>
              <p className="text-2xl font-black tabular-nums">
                {loading ? "…" : formatBRL(balance)}
              </p>
              <p className="text-xs text-muted-foreground tabular-nums">
                total {loading ? "…" : formatBRL(totals.total)}
                {paid > 0 ? ` · pago ${formatBRL(paid)}` : ""}
              </p>
            </div>
          </div>
          {paid > 0 && balance > 0 && (
            <p className="mt-2 text-xs font-bold text-primary">
              Pagamento parcial registrado — a mesa continua ocupada até zerar o saldo.
            </p>
          )}
        </section>

        {/* Itens travados */}
        <section className="rounded-2xl border border-border bg-card p-3">
          <h3 className="mb-2 flex items-center gap-1.5 text-sm font-black">
            <Lock className="h-4 w-4 text-muted-foreground" /> Itens da comanda
          </h3>
          {loading && items.length === 0 ? (
            <div className="space-y-2" aria-label="Carregando itens da comanda">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-12 rounded-xl bg-muted/40 animate-pulse" />
              ))}
              <p className="text-center text-xs text-muted-foreground">Carregando itens…</p>
            </div>
          ) : (
            <ul className="space-y-1.5">
              {items.map((it) => {
                const share = shares.find((s) => s.tabItemId === it.id);
                const itemPaid = share && share.remaining <= 0.004 && share.paid > 0;
                return (
                  <li key={it.id} className="flex items-center gap-2 rounded-xl border border-border px-3 py-2">
                    {mode === "itens" && (
                      <input
                        type="checkbox"
                        aria-label={`Pagar ${it.name}`}
                        disabled={!!itemPaid || (share?.remaining ?? 0) <= 0.004}
                        checked={selectedItems.has(it.id)}
                        onChange={(e) => {
                          setSelectedItems((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(it.id); else next.delete(it.id);
                            return next;
                          });
                          setAmountInput("");
                        }}
                        className="h-5 w-5 shrink-0 accent-[var(--primary)]"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold break-words">
                        {Number(it.quantity)}× {it.name}
                        {itemPaid && (
                          <span className="ml-2 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-black text-emerald-700">
                            pago
                          </span>
                        )}
                      </p>
                      {Array.isArray(it.addons) && it.addons.map((a: any, i: number) => (
                        <p key={i} className="text-xs text-muted-foreground">+ {a.name}</p>
                      ))}
                      {it.observations && (
                        <p className="text-xs font-bold">Obs.: {it.observations}</p>
                      )}
                      {share && share.paid > 0 && !itemPaid && (
                        <p className="text-xs font-bold text-primary tabular-nums">
                          cobertura parcial · pago {formatBRL(share.paid)} · falta {formatBRL(share.remaining)}
                        </p>
                      )}
                    </div>
                    <span className="shrink-0 text-sm font-bold tabular-nums">
                      {formatBRL(Number(it.quantity) * Number(it.unit_price))}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          <dl className="mt-3 space-y-1 border-t border-border pt-3 text-sm tabular-nums">
            <div className="flex justify-between"><dt className="text-muted-foreground">Subtotal</dt><dd className="font-bold">{loading ? "…" : formatBRL(totals.subtotal)}</dd></div>
            {totals.discount > 0 && (
              <div className="flex justify-between"><dt className="text-muted-foreground">Desconto</dt><dd className="font-bold">−{formatBRL(totals.discount)}</dd></div>
            )}
            {totals.serviceFeeEnabled && (
              <div className="flex justify-between"><dt className="text-muted-foreground">Taxa de serviço ({totals.serviceFeePercent}%)</dt><dd className="font-bold">+{formatBRL(totals.serviceFee)}</dd></div>
            )}
            <div className="flex justify-between text-base"><dt className="font-black">Total</dt><dd className="font-black">{loading ? "…" : formatBRL(totals.total)}</dd></div>
            {paid > 0 && (
              <div className="flex justify-between"><dt className="text-muted-foreground">Já pago</dt><dd className="font-bold">−{formatBRL(paid)}</dd></div>
            )}
            <div className="flex justify-between text-base"><dt className="font-black">Saldo restante</dt><dd className="font-black text-primary">{loading ? "…" : formatBRL(balance)}</dd></div>
          </dl>

          {/* Desconto */}
          <div className="mt-3 flex items-end gap-2">
            <label className="flex-1">
              <span className="mb-1 block text-xs font-bold text-muted-foreground">
                Desconto % {totals.discount > 0 ? `(atual ${discountPctNow.toFixed(1).replace(".", ",")}%)` : `(acima de ${formatDiscountLimitPct(discountLimitPct)} pede gerente)`}
              </span>
              <input
                inputMode="decimal"
                value={discountInput}
                onChange={(e) => setDiscountInput(e.target.value)}
                placeholder="0"
                aria-label="Desconto em porcentagem"
                className="h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
              />
            </label>
            <button
              onClick={() => void applyDiscount()}
              disabled={busy || !discountInput.trim()}
              className="h-11 rounded-xl border border-border px-4 text-sm font-black disabled:opacity-50"
            >
              Aplicar desconto
            </button>
          </div>
          {(discountInput.trim() !== "" || totals.discount > 0) && (
            <div className="mt-2">
              <PdvReasonPicker
                value={discountReason}
                onChange={setDiscountReasonLocal}
              />
              {totals.discount > 0 && !isDiscountReasonValid(discountReason) && (
                <p className="mt-1 text-xs font-bold text-destructive">
                  Esta comanda tem desconto sem motivo registrado. Escolha o
                  motivo e toque em Aplicar desconto para poder fechar.
                </p>
              )}
            </div>
          )}
          {discountAuthorized && tab?.checkout_discount_authorized_by_name && (
            <p className="mt-2 text-xs font-bold text-primary">
              Desconto autorizado por {tab.checkout_discount_authorized_by_name} — fechar sem mudar não pede PIN de novo.
            </p>
          )}
        </section>

        {/* Pagamentos já feitos */}
        {payments.length > 0 && (
          <section className="rounded-2xl border border-border bg-card p-3">
            <h3 className="mb-2 text-sm font-black">Pagamentos registrados</h3>
            <ul className="space-y-1.5">
              {payments.map((p) => (
                <li key={p.id} className="flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className={`font-bold tabular-nums ${p.voided_at ? "line-through text-muted-foreground" : ""}`}>
                      {methodLabel(p.method)} {formatBRL(Number(p.amount))}
                      {Number(p.change_amount) > 0 ? ` · troco ${formatBRL(Number(p.change_amount))}` : ""}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(p.created_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                      {p.operator_name ? ` · ${p.operator_name}` : ""}
                      {p.voided_at ? ` · estornado${p.voided_by_name ? ` por ${p.voided_by_name}` : ""}: ${p.void_reason ?? ""}` : ""}
                    </p>
                  </div>
                  {!p.voided_at && (
                    <button
                      onClick={() => { setVoidTarget(p); setVoidReason(""); }}
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-destructive/40 px-2 text-xs font-black text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Estornar
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Divisão / pagamento */}
        <section className="rounded-2xl border border-border bg-card p-3 space-y-3">
          <div className="grid grid-cols-3 gap-2">
            {([
              { id: "pessoas", label: "Dividir por pessoas", icon: Users },
              { id: "itens", label: "Pagar itens selecionados", icon: Receipt },
              { id: "misto", label: "Pagamento misto", icon: CreditCard },
            ] as const).map((m) => (
              <button
                key={m.id}
                onClick={() => { setMode(m.id); setAmountInput(""); }}
                className={`min-h-14 rounded-2xl border px-2 py-2 text-xs font-black flex flex-col items-center justify-center gap-1 ${
                  mode === m.id
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background"
                }`}
              >
                <m.icon className="h-5 w-5" /> {m.label}
              </button>
            ))}
          </div>

          {mode === "pessoas" && (
            <div>
              <div className="flex items-center gap-3">
                <span className="text-sm font-bold">Pessoas</span>
                <button aria-label="Menos pessoas" onClick={() => setPeople((n) => Math.max(2, n - 1))}
                  className="h-10 w-10 rounded-xl border border-border text-lg font-black">−</button>
                <span className="min-w-8 text-center text-lg font-black tabular-nums">{people}</span>
                <button aria-label="Mais pessoas" onClick={() => setPeople((n) => Math.min(20, n + 1))}
                  className="h-10 w-10 rounded-xl border border-border text-lg font-black">+</button>
              </div>
              <p className="mt-2 text-sm text-muted-foreground tabular-nums">
                {paid > 0
                  ? `Cotas restantes (${peopleAmounts.length} de ${people}): `
                  : `Cotas (${people} pessoas): `}
                {peopleAmounts.map((v) => formatBRL(v)).join(" + ")} = {formatBRL(balance)}
              </p>
            </div>
          )}
          {mode === "itens" && (
            <p className="text-sm text-muted-foreground">
              Marque os itens na lista acima. Selecionado:{" "}
              <b className="tabular-nums text-foreground">{formatBRL(Math.min(selectedSum, balance))}</b>
              {" "}(com a parte proporcional da taxa/desconto). O restante continua na mesa.
            </p>
          )}
          {mode === "misto" && (
            <p className="text-sm text-muted-foreground">
              Receba parte agora numa forma e o restante depois em outra —
              cada recebimento fica registrado e o saldo cai na hora.
            </p>
          )}

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {METHODS.map((m) => (
              <button
                key={m.id}
                onClick={() => setMethod(m.id)}
                className={`min-h-12 rounded-2xl border px-2 py-2 text-xs font-black flex items-center justify-center gap-1.5 ${
                  method === m.id
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background"
                }`}
              >
                <m.icon className="h-4 w-4" /> {m.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label>
              <span className="mb-1 block text-xs font-bold text-muted-foreground">Valor aplicado</span>
              <input
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => { setAmountInput(e.target.value); setCashConfirmed(false); }}
                placeholder={formatBRL(suggestedAmount)}
                aria-label="Valor aplicado"
                className="h-12 w-full rounded-xl border border-input bg-background px-3 text-base font-bold tabular-nums"
              />
            </label>
            {method === "dinheiro" && (
              <label>
                <span className="mb-1 block text-xs font-bold text-muted-foreground">Recebido em dinheiro</span>
                <input
                  inputMode="decimal"
                  value={cashInput}
                  onChange={(e) => { setCashInput(e.target.value); setCashConfirmed(false); }}
                  placeholder={formatBRL(amount)}
                  aria-label="Recebido em dinheiro"
                  className="h-12 w-full rounded-xl border border-input bg-background px-3 text-base font-bold tabular-nums"
                />
              </label>
            )}
          </div>
          <p className="text-sm tabular-nums">
            Aplicado <b>{formatBRL(amount)}</b>
            {method === "dinheiro" && <> · troco <b>{formatBRL(troco)}</b></>}
            {" "}· falta depois <b>{formatBRL(cents(Math.max(0, balance - amount)))}</b>
          </p>
          {guard.needsConfirmation && (
            <label className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm">
              <input
                type="checkbox" checked={cashConfirmed}
                onChange={(e) => setCashConfirmed(e.target.checked)}
                className="mt-0.5 h-5 w-5 accent-[var(--primary)]"
              />
              <span>{cashReceivedWarning({
                tier: guard.tier, formattedTotal: formatBRL(amount),
                formattedReceived: formatBRL(cashReceived ?? 0),
                formattedTroco: formatBRL(troco),
                formattedLimit: formatBRL(cashReceivedLimit),
                formattedMax: formatBRL(MAX_CASH_RECEIVED),
              })}</span>
            </label>
          )}

          <button
            onClick={handlePay}
            disabled={busy || loading || balance <= 0 || !session}
            className="h-14 w-full rounded-2xl bg-primary text-base font-black text-primary-foreground disabled:opacity-50 flex items-center justify-center gap-2"
          >
            <CheckCircle2 className="h-5 w-5" />
            {amount >= balance - 0.004
              ? `Finalizar ${formatBRL(balance)}`
              : `Registrar pagamento de ${formatBRL(amount)}`}
          </button>
          {!session && (
            <p className="text-center text-xs font-bold text-destructive">
              Abra o caixa para receber.
            </p>
          )}
          {closeNotice && (
            <p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm font-bold text-destructive">
              {closeNotice}
            </p>
          )}
          <p className="text-center text-xs text-muted-foreground">
            Sair sem finalizar mantém a comanda aberta com o saldo e os
            pagamentos já feitos. Ao zerar, a venda é gravada uma única
            vez e a mesa libera na hora.
          </p>
        </section>
      </div>

      {/* Confirmação final */}
      {confirmFinal && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/60 sm:items-center sm:justify-center">
          <div className="w-full rounded-t-2xl bg-background p-4 sm:max-w-md sm:rounded-2xl">
            <h3 className="text-lg font-black">Confirmar fechamento — {title}</h3>
            <dl className="mt-3 space-y-1 text-sm tabular-nums">
              <div className="flex justify-between"><dt className="text-muted-foreground">Subtotal</dt><dd className="font-bold">{formatBRL(totals.subtotal)}</dd></div>
              {totals.discount > 0 && (
                <div className="flex justify-between"><dt className="text-muted-foreground">Desconto</dt><dd className="font-bold">−{formatBRL(totals.discount)}</dd></div>
              )}
              {totals.serviceFeeEnabled && (
                <div className="flex justify-between"><dt className="text-muted-foreground">Taxa de serviço ({totals.serviceFeePercent}%)</dt><dd className="font-bold">+{formatBRL(totals.serviceFee)}</dd></div>
              )}
              <div className="flex justify-between"><dt className="font-black">Total</dt><dd className="font-black">{formatBRL(totals.total)}</dd></div>
              {activePayments.map((p) => (
                <div key={p.id} className="flex justify-between">
                  <dt className="text-muted-foreground">{methodLabel(p.method)} (parcial)</dt>
                  <dd className="font-bold">{formatBRL(Number(p.amount))}</dd>
                </div>
              ))}
              <div className="flex justify-between">
                <dt className="text-muted-foreground">{methodLabel(method)} (final)</dt>
                <dd className="font-bold">{formatBRL(confirmFinal.amount)}</dd>
              </div>
              {method === "dinheiro" && confirmFinal.cashReceived !== null && (
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Recebido · troco</dt>
                  <dd className="font-bold">
                    {formatBRL(confirmFinal.cashReceived)} · {formatBRL(cents(Math.max(0, confirmFinal.cashReceived - confirmFinal.amount)))}
                  </dd>
                </div>
              )}
            </dl>
            {finalNeedsDiscountPin && (
              <p className="mt-3 text-sm font-bold text-destructive">
                O desconto desta comanda pede PIN do gerente para fechar.
              </p>
            )}
            {totals.discount > 0 && !isDiscountReasonValid(discountReason) && (
              <p className="mt-3 text-sm font-bold text-destructive">
                Desconto sem motivo registrado: volte, escolha o motivo e
                aplique o desconto de novo para fechar.
              </p>
            )}
            <div className="mt-4 flex gap-2">
              <button onClick={() => setConfirmFinal(null)} disabled={busy}
                className="h-12 flex-1 rounded-xl border border-border font-black disabled:opacity-50">
                Voltar
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  if (totals.discount > 0 && !isDiscountReasonValid(discountReason)) {
                    toast.error("Escolha o motivo do desconto e aplique de novo para fechar.");
                    return;
                  }
                  if (finalNeedsDiscountPin) {
                    setGate({
                      title: "Gerente: desconto da comanda",
                      action: (pin) => {
                        discountPinRef.current = pin;
                        void doCloseFinal(confirmFinal.amount, confirmFinal.cashReceived);
                      },
                    });
                    return;
                  }
                  void doCloseFinal(confirmFinal.amount, confirmFinal.cashReceived);
                }}
                className="h-12 flex-1 rounded-xl bg-primary font-black text-primary-foreground disabled:opacity-50"
              >
                {busy ? "Fechando…" : "Confirmar e liberar mesa"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Estorno de parcial */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/60 sm:items-center sm:justify-center">
          <div className="w-full rounded-t-2xl bg-background p-4 sm:max-w-md sm:rounded-2xl">
            <h3 className="text-lg font-black">Estornar pagamento parcial</h3>
            <p className="mt-2 text-sm">
              {methodLabel(voidTarget.method)} {formatBRL(Number(voidTarget.amount))}.
              Estorno pede PIN do gerente e motivo, e fica na Auditoria.
            </p>
            <input
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Motivo do estorno"
              aria-label="Motivo do estorno"
              className="mt-3 h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
            />
            <div className="mt-4 flex gap-2">
              <button onClick={() => setVoidTarget(null)} disabled={busy}
                className="h-12 flex-1 rounded-xl border border-border font-black disabled:opacity-50">
                Cancelar
              </button>
              <button
                disabled={busy || !voidReason.trim()}
                onClick={() => {
                  const target = voidTarget;
                  const reason = voidReason.trim();
                  setVoidTarget(null);
                  setGate({
                    title: "Gerente: estornar pagamento parcial",
                    action: (pin) => {
                      setBusy(true);
                      rpcTabVoidPayment({
                        paymentId: target.id, reason, managerPin: pin,
                        operatorId: operator?.id ?? null,
                        operatorName: operator?.name ?? null,
                      })
                        .then(async () => {
                          await refreshAll();
                          invalidatePdvFreshData(qc);
                          toast.success("Pagamento parcial estornado.");
                        })
                        .catch((e: any) => toast.error(pdvErrorMessage(e, "Falha ao estornar")))
                        .finally(() => setBusy(false));
                    },
                  });
                }}
                className="h-12 flex-1 rounded-xl bg-destructive font-black text-destructive-foreground disabled:opacity-50"
              >
                Estornar com gerente
              </button>
            </div>
          </div>
        </div>
      )}

      {gate && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          requiredRole="gerente"
          title={gate.title}
          onClose={() => setGate(null)}
          onLogin={(_mgr, pin) => {
            const action = gate.action;
            setGate(null);
            if (pin) action(pin);
          }}
          extraContent={
            gate.reason ? (
              <PdvReasonPicker
                value={discountReason}
                onChange={setDiscountReasonLocal}
              />
            ) : undefined
          }
          confirmBlocked={!!gate.reason && !isDiscountReasonValid(discountReason)}
        />
      )}
    </div>
  );
}
