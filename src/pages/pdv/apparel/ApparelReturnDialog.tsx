import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/utils";
import { toast } from "sonner";
import { Loader2, Undo2, Wallet, Banknote, Repeat, KeyRound, CheckCircle2 } from "lucide-react";
import { pdvErrorMessage } from "@/lib/pdvError";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";
import { useQueryClient } from "@tanstack/react-query";
import {
  apparelColorDot,
  apparelExchangeDifference,
  apparelPaidUnitCents,
  apparelReturnTotalCents,
  apparelVariantFromLine,
  apparelVariantLabel,
} from "./apparelVariant";
import { invalidatePdvFreshData } from "@/lib/pdvFreshData";
import { usePdvOperator } from "@/hooks/usePdvOperator";
import {
  activeManagers,
  managerPinPlaceholder,
  validateManagerPinSelection,
  type ManagerPinState,
  type StockManagerLike,
} from "@/pages/pdv/state/stockSegment";

interface Props {
  open: boolean;
  onClose: () => void;
  orderId: string | null;
  onDone?: () => void;
  /** Operador ativo no terminal — autoria na Auditoria (item 3). */
  operatorId?: string | null;
  operatorName?: string | null;
}

interface OrderItemRow {
  id: string;
  product_id: string | null;
  quantity: number;
  unit_price: number;
  variant_id: string | null;
  metadata?: any;
  products?: { name?: string | null; price?: number | null } | null;
  product_variants?: { size?: string | null; color?: string | null; sku?: string | null } | null;
  /** Quanto desta linha já voltou em trocas anteriores (migration 20/12). */
  returned_qty?: number | null;
}

interface ReplacementVariant {
  id: string;
  product_id: string;
  size: string | null;
  color: string | null;
  sku: string | null;
  stock_qty: number;
  price_override: number | null;
}

interface ReturnResult {
  credit_code?: string | null;
  credit_balance?: number | null;
  credit_expires_at?: string | null;
  difference_due?: number | null;
  refund_amount?: number | null;
  return_total?: number | null;
}

type Mode = "credit" | "refund" | "exchange";

/**
 * Troca/devolução da boutique (correção 20/12, item 2).
 *
 * Antes: lia só `order_items.variant_id` — que a venda nunca gravava
 * (a variante ia só no metadata) — então a peça aparecia "Sem
 * variante", o total ignorava o desconto pago (R$ 100 em vez de
 * R$ 85), o estoque não repunha e a RPC antiga falhava sem gerar
 * vale. Agora:
 * - variante vem do embed OU do snapshot do metadata (vendas antigas);
 * - valor devolvido é o PAGO, com desconto rateado (espelho do servidor);
 * - troca por outra variante com diferença a pagar ou vale da sobra;
 * - PIN de gerente reverificado no servidor, auditoria completa;
 * - uma RPC atômica e idempotente (`apparel_return_items`) — sem ela
 *   (pré-migration) a tela diz que aguarda o banco e NÃO chama a RPC
 *   antiga, que creditaria o valor cheio sem repor estoque.
 */
export const ApparelReturnDialog = ({ open, onClose, orderId, onDone, operatorId, operatorName }: Props) => {
  const queryClient = useQueryClient();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [items, setItems] = useState<OrderItemRow[]>([]);
  const [order, setOrder] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({});
  const [mode, setMode] = useState<Mode>("exchange");
  const [managerPin, setManagerPin] = useState("");
  // Item 1 (limpeza 20/12): gerentes ATIVOS reais da loja — o texto
  // "Sem gerente cadastrado" era fixo e aparecia mesmo havendo
  // gerente. null = ainda carregando (nunca afirma sem prova).
  const [managers, setManagers] = useState<StockManagerLike[] | null>(null);
  const [managersError, setManagersError] = useState(false);
  const [managerId, setManagerId] = useState<string | null>(null);
  // Item 3: autoria — prop de quem chama ou, se o chamador esquecer,
  // a sessão do operador do terminal (usePdvOperator, por loja).
  // Havendo sessão, a Auditoria nunca fica "Operador não informado".
  const { operator: sessionOperator } = usePdvOperator(order?.store_id ?? null);
  const actorOperatorId = operatorId ?? sessionOperator?.id ?? null;
  const actorOperatorName = operatorName ?? sessionOperator?.name ?? null;
  const managersState: ManagerPinState = managersError
    ? "error"
    : managers === null
      ? "loading"
      : managers.length > 0
        ? "has_managers"
        : "no_managers";
  const [replacements, setReplacements] = useState<ReplacementVariant[]>([]);
  const [replacementId, setReplacementId] = useState<string>("");
  const [result, setResult] = useState<ReturnResult | null>(null);
  // Idempotência: a mesma chave vale para retry do MESMO gesto;
  // mudar seleção/modo gera gesto novo.
  const idempotencyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open || !orderId) return;
    setResult(null);
    setLoadError(null);
    setManagerPin("");
    setManagerId(null);
    setManagers(null);
    setManagersError(false);
    setReplacementId("");
    idempotencyRef.current = null;
    (async () => {
      setLoading(true);
      // Item 4: orders NÃO tem customer_phone/customer_name (vivem
      // em metadata). Selecionar essas colunas errava a leitura
      // inteira, orderRow vinha null, subtotal/desconto zeravam e a
      // prévia mostrava o preço cheio (R$ 50) enquanto o vale real
      // saía pelo pago (R$ 45). Agora lê só colunas que existem e,
      // se o pedido não carregar, bloqueia com erro recuperável —
      // nunca prévia errada.
      const [{ data: orderRow, error: orderError }, { data, error }] = await Promise.all([
        (supabase as any)
          .from("orders")
          .select("id, store_id, subtotal, pdv_discount, total_price, metadata")
          .eq("id", orderId)
          .maybeSingle(),
        (supabase as any)
          .from("order_items")
          .select(
            "id, product_id, quantity, unit_price, variant_id, metadata, products(name, price), product_variants(size,color,sku)",
          )
          .eq("order_id", orderId),
      ]);
      if (error || orderError || !orderRow) {
        setLoading(false);
        setLoadError(
          "Não foi possível carregar esta venda para calcular o valor pago. Feche e tente de novo — nada foi alterado.",
        );
        toast.error("Erro ao carregar a venda.");
        return;
      }
      const rows = (data || []) as OrderItemRow[];
      // Já devolvido por linha (tabela da migration 20/12). Pré-
      // migration a leitura falha e o teto volta a ser a quantidade
      // vendida — o servidor continua sendo a trava de verdade.
      try {
        const { data: returns } = await (supabase as any)
          .from("apparel_returns")
          .select("order_item_id, quantity")
          .in("order_item_id", rows.map((r) => r.id));
        const byItem = new Map<string, number>();
        (returns || []).forEach((r: any) =>
          byItem.set(r.order_item_id, (byItem.get(r.order_item_id) || 0) + Number(r.quantity || 0)),
        );
        rows.forEach((r) => { r.returned_qty = byItem.get(r.id) || 0; });
      } catch { /* pré-migration */ }
      setOrder(orderRow || null);
      // Gerentes reais da loja da venda (mesma RPC do ajuste de
      // estoque): só gerente ativo entra no select.
      const { data: ops, error: opsError } = await supabase.rpc(
        "pdv_list_operators" as any,
        { _store_id: orderRow.store_id } as any,
      );
      if (opsError) {
        setManagersError(true);
        setManagers([]);
      } else {
        setManagers(activeManagers((ops as any[]) || []));
      }
      setItems(rows);
      const initial: Record<string, number> = {};
      rows.forEach((r) => { initial[r.id] = 0; });
      setQtyMap(initial);
      // Variantes para troca: mesmo(s) modelo(s) da venda, com estoque.
      const productIds = [...new Set(rows.map((r) => r.product_id).filter(Boolean))];
      if (productIds.length) {
        const { data: vars } = await (supabase as any)
          .from("product_variants")
          .select("id, product_id, size, color, sku, stock_qty, price_override")
          .in("product_id", productIds)
          .eq("active", true)
          .gt("stock_qty", 0);
        setReplacements((vars || []) as ReplacementVariant[]);
      } else {
        setReplacements([]);
      }
      setLoading(false);
    })();
  }, [open, orderId]);

  const subtotal = Number(order?.subtotal || 0);
  const discount = Number(order?.pdv_discount || 0);
  const subtotalCents = Math.round(subtotal * 100);
  const discountCents = Math.round(discount * 100);
  const selected = items.filter((it) => (qtyMap[it.id] || 0) > 0);
  // Prévia em centavos = vale real do servidor (R$ 45, não R$ 50).
  const returnTotalCents = useMemo(
    () =>
      apparelReturnTotalCents(
        selected.map((it) => ({
          unitPriceCents: Math.round(Number(it.unit_price) * 100),
          qty: qtyMap[it.id] || 0,
        })),
        subtotalCents,
        discountCents,
      ),
    [selected, qtyMap, subtotalCents, discountCents],
  );
  const returnTotal = returnTotalCents / 100;
  const returnedQty = selected.reduce((s, it) => s + (qtyMap[it.id] || 0), 0);
  const replacement = replacements.find((v) => v.id === replacementId) || null;
  const replacementUnit = replacement
    ? Number(
        replacement.price_override ??
          items.find((it) => it.product_id === replacement.product_id)?.products?.price ??
          0,
      )
    : 0;
  const replacementTotal = Math.round(replacementUnit * returnedQty * 100) / 100;
  const difference = apparelExchangeDifference(replacementTotal, returnTotal);

  const touchGesture = () => { idempotencyRef.current = null; };

  const submit = async () => {
    if (selected.length === 0) { toast.error("Selecione ao menos 1 item."); return; }
    if (mode === "exchange" && !replacement) {
      toast.error("Escolha a variante que o cliente vai levar na troca.");
      return;
    }
    const managerValidation = validateManagerPinSelection({
      managers: managers ?? [],
      managerId,
      pin: managerPin,
      managersState,
      action: mode === "exchange" ? "a troca" : "a devolução",
    });
    if (managerValidation) {
      toast.error(managerValidation);
      return;
    }
    if (!idempotencyRef.current) {
      idempotencyRef.current =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    setSaving(true);
    try {
      const { data, error } = await (supabase as any).rpc("apparel_return_items", {
        _payload: {
          order_id: orderId,
          mode,
          manager_pin: managerPin || null,
          // Autoria p/ Auditoria (item 3): gerente SELECIONADO +
          // operador da sessão. RPC antiga ignora as chaves novas;
          // a migration de autoria confere o PIN contra o gerente
          // selecionado e grava operador + autorizador.
          manager_id: managerId,
          operator_id: actorOperatorId,
          idempotency_key: idempotencyRef.current,
          items: selected.map((it) => ({
            order_item_id: it.id,
            quantity: qtyMap[it.id],
          })),
          replacement_variant_id: mode === "exchange" ? replacementId : null,
          replacement_quantity: mode === "exchange" ? returnedQty : null,
        },
      });
      if (error) {
        if (isMissingRpcError(error)) {
          toast.error(
            "A troca ainda aguarda a atualização do banco. Nada foi alterado — nenhum vale foi gerado e o estoque não mexeu.",
          );
          return;
        }
        throw error;
      }
      const res = (data || {}) as ReturnResult;
      setResult(res);
      invalidatePdvFreshData(queryClient);
      queryClient.invalidateQueries({ queryKey: ["apparel-variants"] });
      queryClient.invalidateQueries({ queryKey: ["apparel-products"] });
      queryClient.invalidateQueries({ queryKey: ["stock-variants"] });
      queryClient.invalidateQueries({ queryKey: ["pdv-voucher-history"] });
      setManagerPin("");
      setManagerId(null);
      onDone?.();
      toast.success(
        mode === "exchange"
          ? Number(res.difference_due || 0) > 0
            ? `Troca registrada — cliente paga ${formatBRL(Number(res.difference_due))} de diferença.`
            : res.credit_code
              ? `Troca registrada — sobra virou vale ${res.credit_code}.`
              : "Troca registrada."
          : mode === "credit"
            ? `Vale-crédito ${res.credit_code || ""} de ${formatBRL(Number(res.credit_balance ?? returnTotal))} gerado.`
            : `Devolução registrada — reembolsar ${formatBRL(Number(res.refund_amount ?? returnTotal))}.`,
      );
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha na devolução."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Undo2 className="h-4 w-4 text-primary" /> Trocar / Devolver
          </DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
        ) : loadError ? (
          <div role="alert" className="space-y-3 rounded-xl border border-border border-l-4 border-l-primary px-4 py-3 text-sm font-bold">
            <p>{loadError}</p>
            <Button variant="outline" onClick={onClose}>Fechar e tentar de novo</Button>
          </div>
        ) : result ? (
          <div className="space-y-3">
            <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/30 px-3 py-3">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-primary" />
              <div className="min-w-0 space-y-1 text-sm">
                <p className="font-black">
                  {mode === "exchange" ? "Troca registrada" : mode === "credit" ? "Vale-crédito gerado" : "Devolução registrada"}
                </p>
                {Number(result.return_total ?? returnTotal) > 0 && (
                  <p className="text-muted-foreground">
                    Valor devolvido (pago, com desconto): {formatBRL(Number(result.return_total ?? returnTotal))}
                  </p>
                )}
                {Number(result.difference_due || 0) > 0 && (
                  <p className="font-bold">Cliente paga a diferença: {formatBRL(Number(result.difference_due))}</p>
                )}
                {result.credit_code && (
                  <p className="break-words">
                    Vale <b>{result.credit_code}</b> · saldo {formatBRL(Number(result.credit_balance || 0))}
                    {result.credit_expires_at
                      ? ` · vale até ${new Date(result.credit_expires_at).toLocaleDateString("pt-BR")}`
                      : ""}
                  </p>
                )}
                {mode === "refund" && (
                  <p>Reembolsar ao cliente: {formatBRL(Number(result.refund_amount ?? returnTotal))}</p>
                )}
                <p className="text-xs text-muted-foreground">Estoque reposto na variante devolvida e registrado na Auditoria.</p>
              </div>
            </div>
            <DialogFooter>
              <Button onClick={onClose}>Fechar</Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-3 min-w-0">
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
              {items.map((it) => {
                const label = it.products?.name || "Item";
                const variant = apparelVariantFromLine(it);
                const variantLabel = apparelVariantLabel(variant);
                const qty = qtyMap[it.id] || 0;
                const already = Number(it.returned_qty || 0);
                const maxQty = Math.max(0, Number(it.quantity) - already);
                const paidUnit =
                  apparelPaidUnitCents({
                    unitPriceCents: Math.round(Number(it.unit_price) * 100),
                    orderSubtotalCents: subtotalCents,
                    orderDiscountCents: discountCents,
                  }) / 100;
                return (
                  <div key={it.id} className="flex items-center gap-2 bg-muted/30 rounded-lg p-2 min-w-0">
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-bold text-foreground break-words">{label}</p>
                      <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                        {variant?.color && (
                          <span
                            aria-hidden
                            className="inline-block h-3 w-3 shrink-0 rounded-full border border-border"
                            style={{ backgroundColor: apparelColorDot(variant.color) }}
                          />
                        )}
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          {variantLabel || "Sem variante registrada"} · pago {formatBRL(paidUnit)}
                          {discount > 0 && paidUnit !== Number(it.unit_price)
                            ? ` (de ${formatBRL(Number(it.unit_price))})`
                            : ""}
                          {already > 0 ? ` · já devolveu ${already}` : ""}
                        </span>
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => { touchGesture(); setQtyMap((m) => ({ ...m, [it.id]: Math.max(0, (m[it.id] || 0) - 1) })); }}
                        className="w-7 h-7 rounded bg-card border border-border text-sm font-bold"
                        aria-label="Diminuir quantidade"
                      >−</button>
                      <span className="w-6 text-center text-xs font-black tabular-nums">{qty}</span>
                      <button
                        onClick={() => { touchGesture(); setQtyMap((m) => ({ ...m, [it.id]: Math.min(maxQty, (m[it.id] || 0) + 1) })); }}
                        className="w-7 h-7 rounded bg-card border border-border text-sm font-bold disabled:opacity-40"
                        disabled={qty >= maxQty}
                        aria-label="Aumentar quantidade"
                      >+</button>
                      <span className="text-xs text-muted-foreground ml-1">/{maxQty}</span>
                    </div>
                  </div>
                );
              })}
              {items.length === 0 && (
                <p className="text-xs text-muted-foreground text-center py-4">Sem itens neste pedido.</p>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              {([
                { id: "exchange", label: "Trocar", icon: Repeat },
                { id: "credit", label: "Vale-crédito", icon: Wallet },
                { id: "refund", label: "Reembolso", icon: Banknote },
              ] as const).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  onClick={() => { touchGesture(); setMode(id); }}
                  className={`flex flex-col items-center gap-1 p-3 rounded-lg border transition min-w-0 ${mode === id ? "border-primary bg-primary/10" : "border-border bg-card"}`}
                >
                  <Icon className={`h-4 w-4 ${mode === id ? "text-primary" : "text-muted-foreground"}`} />
                  <span className="text-xs font-bold break-words text-center">{label}</span>
                </button>
              ))}
            </div>

            {mode === "exchange" && (
              <label className="block text-xs font-bold" htmlFor="apparel-return-replacement">
                Cliente leva (variante com estoque)
                <select
                  id="apparel-return-replacement"
                  value={replacementId}
                  onChange={(e) => { touchGesture(); setReplacementId(e.target.value); }}
                  className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border bg-card px-2 py-2 text-sm font-normal focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <option value="">Escolha tamanho/cor…</option>
                  {replacements.map((v) => (
                    <option key={v.id} value={v.id}>
                      {[v.size, v.color].filter(Boolean).join(" · ") || "Variante"}
                      {v.sku ? ` · SKU ${v.sku}` : ""} · {v.stock_qty} em estoque
                    </option>
                  ))}
                </select>
                {replacements.length === 0 && (
                  <span className="mt-1 block font-normal text-muted-foreground">
                    Nenhuma variante deste modelo com estoque — use vale-crédito ou reembolso.
                  </span>
                )}
              </label>
            )}

            {managersState === "has_managers" && (
              <label className="block text-xs font-bold" htmlFor="apparel-return-manager">
                Gerente que autoriza
                {/* Select NATIVO (item 4): abre no toque/clique e no
                    teclado, com o seletor do aparelho no mobile —
                    o Radix abria atrás do Dialog (z-50 < z-[110]). */}
                <select
                  id="apparel-return-manager"
                  value={managerId ?? ""}
                  onChange={(e) => {
                    setManagerId(e.target.value || null);
                    setManagerPin("");
                  }}
                  className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border bg-card px-2 py-2 text-sm font-normal focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  aria-label="Gerente que autoriza a devolução"
                >
                  <option value="">Selecione o gerente</option>
                  {(managers ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {managersState === "no_managers" ? (
              <p className="text-xs text-muted-foreground">
                Sem gerente cadastrado nesta loja: o dono confirma sem
                PIN. A devolução fica registrada na Auditoria.
              </p>
            ) : (
              <label className="block text-xs font-bold" htmlFor="apparel-return-manager-pin">
                <span className="flex items-center gap-1">
                  <KeyRound className="h-3.5 w-3.5 text-primary" /> PIN do gerente
                </span>
                <input
                  id="apparel-return-manager-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  value={managerPin}
                  disabled={managersState !== "has_managers" || !managerId}
                  onChange={(e) => setManagerPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                  placeholder={managerPinPlaceholder(managersState)}
                  className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border bg-card px-2 py-2 text-sm font-normal focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
                  aria-label="PIN do gerente"
                  data-pdv-no-hotkey
                />
                <span className="mt-1 block font-normal text-muted-foreground">
                  {actorOperatorName ? `Operador: ${actorOperatorName}. ` : ""}
                  O PIN nunca fica gravado.
                </span>
              </label>
            )}
            {managersState === "error" && (
              <p className="text-xs font-bold text-destructive" role="alert">
                Não deu para carregar os gerentes agora — devolução
                bloqueada até tentar de novo.
              </p>
            )}

            <div className="space-y-1 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-muted-foreground">Crédito da devolução (valor pago)</span>
                <span className="font-black tabular-nums">{formatBRL(returnTotal)}</span>
              </div>
              {mode === "exchange" && replacement && (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-muted-foreground">
                      Peça nova ({returnedQty} × {formatBRL(replacementUnit)})
                    </span>
                    <span className="font-black tabular-nums">{formatBRL(replacementTotal)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-border pt-1">
                    <span className="text-xs font-bold">
                      {difference > 0 ? "Cliente paga a diferença" : difference < 0 ? "Sobra vira vale-crédito" : "Troca sem diferença"}
                    </span>
                    <span className="font-black tabular-nums text-primary">
                      {formatBRL(Math.abs(difference))}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {!result && !loadError && (
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
            <Button
              onClick={submit}
              disabled={
                saving ||
                returnTotal <= 0 ||
                managersState === "loading" ||
                managersState === "error" ||
                (managersState === "has_managers" &&
                  (!managerId || managerPin.length < 4))
              }
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Confirmar"}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
};
