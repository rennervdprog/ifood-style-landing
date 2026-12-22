import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/utils";
import { toast } from "sonner";
import { Loader2, Minus, Plus, Undo2 } from "lucide-react";
import { pdvErrorMessage } from "@/lib/pdvError";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";
import { allocatePaidCents, refundQtyCents, saleRefundStatus } from "@/pages/pdv/refundItems";
import {
  REFUND_METHOD_DESTINATION,
  REFUND_METHOD_LABELS,
  refundCashCents,
  refundMatchesOriginal,
  suggestRefundLegs,
  validateRefundLegs,
  type RefundLeg,
  type RefundMethod,
} from "@/pages/pdv/apparel/refund";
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
  operatorId?: string | null;
  operatorName?: string | null;
  onDone?: () => void;
  /** Aba do gerente: reembolso pede PIN (padrão sim). */
  managerPinRequired?: boolean;
}

interface Line {
  id: string;
  quantity: number;
  unit_price: number;
  label: string;
  sku: string | null;
  refundedQuantity: number;
  refundedCents: number;
}

const METHODS: RefundMethod[] = [
  "dinheiro",
  "pix_manual",
  "maquininha_credito",
  "maquininha_debito",
  "vale_credito",
];

/**
 * Reembolsar itens de uma venda concluída (parcial ou restante).
 * Lista item/variante/SKU, vendida/reembolsada/restante e preço
 * líquido com desconto rateado; forma original sugerida, outra forma
 * com motivo + PIN. Quem decide é o servidor
 * (pdv_refund_sale_items): centavos, gaveta, estoque uma vez,
 * idempotência e Auditoria com operador + gerente.
 */
export function PdvRefundItemsDialog({
  open, onClose, orderId, operatorId, operatorName, onDone, managerPinRequired = true,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState<boolean | null>(null);
  const [order, setOrder] = useState<any>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({});
  const [legs, setLegs] = useState<RefundLeg[]>([]);
  const [reason, setReason] = useState("");
  const [managers, setManagers] = useState<StockManagerLike[] | null>(null);
  const [managersError, setManagersError] = useState(false);
  const [managerId, setManagerId] = useState<string | null>(null);
  const [managerPin, setManagerPin] = useState("");
  const [openSessionId, setOpenSessionId] = useState<string | null>(null);
  const keyRef = useRef<string>("");

  const managersState: ManagerPinState = managersError
    ? "error"
    : managers === null
      ? "loading"
      : managers.length > 0
        ? "has_managers"
        : "no_managers";

  useEffect(() => {
    if (!open || !orderId) return;
    keyRef.current = `refund-items:${orderId}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
    setReason("");
    setManagerPin("");
    setManagerId(null);
    setManagers(null);
    setManagersError(false);
    setReady(null);
    setLoading(true);
    (async () => {
      try {
        const { data: orderRow } = await (supabase as any)
          .from("orders")
          .select("id, store_id, status, subtotal, pdv_discount, total_price, payment_method, payments")
          .eq("id", orderId)
          .maybeSingle();
        if (!orderRow) { setOrder(null); return; }
        setOrder(orderRow);
        const { data: items } = await (supabase as any)
          .from("order_items")
          .select("id, product_id, quantity, unit_price, variant_id, metadata, products(name, internal_code, barcode), product_variants(size, color, sku)")
          .eq("order_id", orderId);
        const rows: Line[] = (items || []).map((it: any) => ({
          id: it.id,
          quantity: Number(it.quantity || 0),
          unit_price: Number(it.unit_price || 0),
          label: [
            it.products?.name || "Item",
            it.product_variants
              ? [it.product_variants.size, it.product_variants.color].filter(Boolean).join(" · ")
              : "",
          ].filter(Boolean).join(" — "),
          sku: it.product_variants?.sku || it.products?.internal_code || it.products?.barcode || null,
          refundedQuantity: 0,
          refundedCents: 0,
        }));
        // Já reembolsado: reembolsos por item + devoluções boutique.
        const { error: tableError } = await (supabase as any)
          .from("pdv_sale_refunds").select("id").limit(1);
        setReady(!tableError);
        if (!tableError && rows.length) {
          const { data: refundItems } = await (supabase as any)
            .from("pdv_sale_refund_items")
            .select("order_item_id, quantity, amount_cents, pdv_sale_refunds!inner(status)")
            .in("order_item_id", rows.map((r) => r.id))
            .eq("pdv_sale_refunds.status", "active");
          for (const ri of refundItems || []) {
            const line = rows.find((r) => r.id === ri.order_item_id);
            if (line) {
              line.refundedQuantity += Number(ri.quantity || 0);
              line.refundedCents += Number(ri.amount_cents || 0);
            }
          }
          const { data: returns } = await (supabase as any)
            .from("apparel_returns")
            .select("order_item_id, quantity, amount, cancelled_at")
            .in("order_item_id", rows.map((r) => r.id));
          for (const ret of returns || []) {
            if (ret.cancelled_at) continue;
            const line = rows.find((r) => r.id === ret.order_item_id);
            if (line) {
              line.refundedQuantity += Number(ret.quantity || 0);
              line.refundedCents += Math.round(Number(ret.amount || 0) * 100);
            }
          }
        }
        setLines(rows);
        setQtyMap(Object.fromEntries(rows.map((r) => [r.id, 0])));
        const { data: ops, error: opsError } = await supabase.rpc(
          "pdv_list_operators" as any,
          { _store_id: orderRow.store_id } as any,
        );
        if (opsError) { setManagersError(true); setManagers([]); }
        else setManagers(activeManagers((ops as any[]) || []));
        const { data: sessions } = await (supabase as any)
          .from("pdv_sessions")
          .select("id")
          .eq("store_id", orderRow.store_id)
          .eq("status", "open")
          .order("opened_at", { ascending: false })
          .limit(1);
        setOpenSessionId(sessions?.[0]?.id ?? null);
      } finally {
        setLoading(false);
      }
    })();
  }, [open, orderId]);

  const totalPaidCents = Math.round(Number(order?.total_price || 0) * 100);
  const calc = useMemo(
    () =>
      allocatePaidCents(
        lines.map((l) => ({
          id: l.id,
          quantity: l.quantity,
          unitPrice: l.unit_price,
          refundedQuantity: l.refundedQuantity,
          refundedCents: l.refundedCents,
        })),
        totalPaidCents,
      ),
    [lines, totalPaidCents],
  );
  const alreadyCents = calc.reduce((s, l) => s + l.refundedCents, 0);
  const status = saleRefundStatus({ totalPaidCents, refundedCents: alreadyCents });
  const selectedCents = calc.reduce(
    (s, l) => s + refundQtyCents(l, qtyMap[l.id] || 0),
    0,
  );
  const suggested = useMemo(
    () =>
      suggestRefundLegs({
        returnTotalCents: selectedCents,
        originalLegs: Array.isArray(order?.payments) ? order.payments : null,
        primaryMethod: order?.payment_method,
      }),
    [selectedCents, order],
  );

  // Sugestão acompanha a seleção até o operador editar uma forma.
  const legsTouched = useRef(false);
  useEffect(() => { legsTouched.current = false; }, [open, orderId]);
  useEffect(() => {
    if (!legsTouched.current) setLegs(suggested);
  }, [suggested]);

  const setLegCents = (method: RefundMethod, cents: number) => {
    legsTouched.current = true;
    setLegs((prev) => {
      const rest = prev.filter((l) => l.method !== method);
      return cents > 0 ? [...rest, { method, amount_cents: cents }] : rest;
    });
  };
  const legCents = (method: RefundMethod) =>
    legs.find((l) => l.method === method)?.amount_cents || 0;

  const submit = async () => {
    if (!orderId || !order) return;
    if (!operatorId) {
      toast.error("Selecione o operador do terminal antes de reembolsar.");
      return;
    }
    const items = calc
      .filter((l) => (qtyMap[l.id] || 0) > 0)
      .map((l) => ({ order_item_id: l.id, quantity: qtyMap[l.id] }));
    if (!items.length) { toast.error("Selecione ao menos 1 item."); return; }
    if (reason.trim().length < 3) { toast.error("Informe o motivo do reembolso."); return; }
    const legsError = validateRefundLegs(legs, selectedCents);
    if (legsError) { toast.error(legsError); return; }
    const managerValidation = !managerPinRequired ? null : validateManagerPinSelection({
      managers: managers ?? [],
      managerId,
      pin: managerPin,
      managersState,
    });
    if (managerValidation) { toast.error(managerValidation); return; }
    setSaving(true);
    try {
      const { data, error } = await (supabase as any).rpc("pdv_refund_sale_items", {
        _payload: {
          order_id: orderId,
          items,
          refund_legs: legs,
          reason: reason.trim(),
          operator_id: operatorId,
          manager_id: managerPinRequired ? managerId : null,
          manager_pin: managerPinRequired ? managerPin || null : null,
          session_id: openSessionId,
          idempotency_key: keyRef.current,
          form_changed: !refundMatchesOriginal(legs, suggested),
        },
      });
      if (error) throw error;
      const cents = Number(data?.refund_total_cents || selectedCents);
      toast.success(
        `Reembolso de ${formatBRL(cents / 100)} registrado${data?.credit_code ? ` · vale ${data.credit_code}` : ""}.`,
      );
      onDone?.();
      onClose();
    } catch (e: any) {
      if (isMissingRpcError(e)) {
        toast.error("Reembolso por item aguarda a atualização do banco.");
      } else {
        toast.error(pdvErrorMessage(e, "Falha no reembolso"));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-h-[92dvh] w-[calc(100vw-1rem)] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Undo2 className="h-4 w-4 text-primary" /> Reembolsar itens
          </DialogTitle>
        </DialogHeader>
        {loading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : !order ? (
          <p className="text-sm text-muted-foreground">Venda não encontrada.</p>
        ) : ready === false ? (
          <p className="text-sm text-muted-foreground" role="alert">
            Reembolso por item aguarda a atualização do banco. Nada foi
            cobrado nem alterado.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs space-y-1">
              <div className="flex justify-between"><span>Bruto da venda</span><b className="tabular-nums">{formatBRL(calc.reduce((s, l) => s + l.grossCents, 0) / 100)}</b></div>
              <div className="flex justify-between"><span>Venda (valor pago)</span><b className="tabular-nums">{formatBRL(totalPaidCents / 100)}</b></div>
              <div className="flex justify-between"><span>Já reembolsado</span><b className="tabular-nums">{formatBRL(alreadyCents / 100)}</b></div>
              <div className="flex justify-between"><span>Líquido atual</span><b className="tabular-nums">{formatBRL((totalPaidCents - alreadyCents) / 100)}</b></div>
              <div className="flex justify-between"><span>Restante reembolsável</span><b className="tabular-nums">{formatBRL(status.remainingCents / 100)}</b></div>
              <p className="font-bold">{status.label}</p>
            </div>

            <div className="space-y-2">
              {lines.map((line, i) => {
                const c = calc[i];
                const qty = qtyMap[line.id] || 0;
                return (
                  <div key={line.id} className="rounded-lg border border-border px-3 py-2 text-xs space-y-1.5">
                    <p className="font-bold break-words">
                      {line.label}
                      {line.sku ? <span className="text-muted-foreground"> · SKU {line.sku}</span> : null}
                    </p>
                    <p className="text-muted-foreground">
                      Vendida {c.quantity} · reembolsada {c.refundedQuantity} · restante {c.remainingQuantity}
                      {" "}· líquido pago {formatBRL(c.paidCents / 100)}
                    </p>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1">
                        <button type="button" aria-label={`Diminuir ${line.label}`}
                          className="min-h-11 min-w-11 rounded-lg border border-border flex items-center justify-center disabled:opacity-40"
                          disabled={qty <= 0}
                          onClick={() => setQtyMap((m) => ({ ...m, [line.id]: Math.max(0, qty - 1) }))}>
                          <Minus className="h-4 w-4" />
                        </button>
                        <span className="min-w-8 text-center text-sm font-black tabular-nums">{qty}</span>
                        <button type="button" aria-label={`Aumentar ${line.label}`}
                          className="min-h-11 min-w-11 rounded-lg border border-border flex items-center justify-center disabled:opacity-40"
                          disabled={qty >= c.remainingQuantity}
                          onClick={() => setQtyMap((m) => ({ ...m, [line.id]: Math.min(c.remainingQuantity, qty + 1) }))}>
                          <Plus className="h-4 w-4" />
                        </button>
                      </div>
                      <b className="tabular-nums">{formatBRL(refundQtyCents(c, qty) / 100)}</b>
                    </div>
                  </div>
                );
              })}
            </div>

            {selectedCents > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-bold">
                  Como o cliente recebe {formatBRL(selectedCents / 100)}
                  <span className="block font-normal text-muted-foreground">
                    Sugerido na forma original. Outra forma exige motivo e PIN do gerente.
                  </span>
                </p>
                {METHODS.map((method) => (
                  <label key={method} className="flex items-center justify-between gap-2 text-xs">
                    <span className="min-w-0">
                      <b>{REFUND_METHOD_LABELS[method]}</b>
                      <span className="block text-muted-foreground">{REFUND_METHOD_DESTINATION[method]}</span>
                    </span>
                    <input
                      inputMode="decimal"
                      aria-label={`Valor em ${REFUND_METHOD_LABELS[method]}`}
                      className="min-h-11 w-28 shrink-0 rounded-lg border border-border bg-card px-2 py-2 text-right text-sm tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      value={legCents(method) ? (legCents(method) / 100).toFixed(2).replace(".", ",") : ""}
                      placeholder="0,00"
                      onChange={(e) => {
                        const cents = Math.round(
                          Number(e.target.value.replace(/\./g, "").replace(",", ".")) * 100,
                        );
                        setLegCents(method, Number.isFinite(cents) ? Math.max(0, cents) : 0);
                      }}
                    />
                  </label>
                ))}
                <p className="text-xs text-muted-foreground">
                  {refundCashCents(legs) > 0
                    ? `Sai ${formatBRL(refundCashCents(legs) / 100)} da gaveta. Estoque reposto no item devolvido.`
                    : "Não mexe na gaveta. Estoque reposto no item devolvido."}
                </p>
              </div>
            )}

            <label className="block text-xs font-bold">
              Motivo
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Ex.: cliente devolveu 1 unidade"
                className="mt-1 min-h-11 w-full rounded-lg border border-border bg-card px-2 py-2 text-sm font-normal focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
            </label>

            {managersState === "has_managers" && (
              <label className="block text-xs font-bold" htmlFor="refund-items-manager">
                Gerente que autoriza
                <select
                  id="refund-items-manager"
                  value={managerId ?? ""}
                  onChange={(e) => { setManagerId(e.target.value || null); setManagerPin(""); }}
                  className="mt-1 min-h-11 w-full rounded-lg border border-border bg-card px-2 py-2 text-sm font-normal focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  aria-label="Gerente que autoriza o reembolso"
                >
                  <option value="">Selecione o gerente</option>
                  {(managers ?? []).map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
              </label>
            )}
            {managersState === "no_managers" ? (
              <p className="text-xs text-muted-foreground">
                Sem gerente cadastrado nesta loja: o dono confirma sem PIN.
                O reembolso fica registrado na Auditoria.
              </p>
            ) : (
              <label className="block text-xs font-bold" htmlFor="refund-items-pin">
                PIN do gerente
                <input
                  id="refund-items-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  value={managerPin}
                  disabled={managersState !== "has_managers" || !managerId}
                  onChange={(e) => setManagerPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                  placeholder={managerPinPlaceholder(managersState)}
                  className="mt-1 min-h-11 w-full rounded-lg border border-border bg-card px-2 py-2 text-sm font-normal focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
                  data-pdv-no-hotkey
                />
                <span className="mt-1 block font-normal text-muted-foreground">
                  {operatorName ? `Operador: ${operatorName}. ` : "Selecione o operador do terminal. "}
                  O PIN nunca fica gravado.
                </span>
              </label>
            )}
            {managersState === "error" && (
              <p className="text-xs font-bold text-destructive" role="alert">
                Não deu para carregar os gerentes agora — reembolso bloqueado até tentar de novo.
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Voltar</Button>
          <Button
            type="button"
            disabled={saving || loading || ready !== true || selectedCents <= 0 || !operatorId}
            onClick={submit}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Confirmar reembolso
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
