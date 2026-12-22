import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { X, Loader2, AlertTriangle } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { printCancelReceipt } from "@/lib/thermalPrint";
import { pdvErrorMessage } from "@/lib/pdvError";

interface Props {
  open: boolean;
  orderId: string | null;
  orderTotal: number;
  orderNumber?: string | number | null;
  storeName?: string | null;
  paperWidth?: 58 | 80;
  storePhone?: string | null;
  storeCnpj?: string | null;
  onClose: () => void;
  onDone: () => void;
  /** Operador ativo no terminal — autoria na Auditoria. */
  operatorId?: string | null;
  operatorName?: string | null;
  /** Aba do gerente: cancelar venda pede PIN (padrão sim). */
  managerPinRequired?: boolean;
}

const REASONS = ["Erro do operador", "Cliente desistiu", "Produto em falta", "Pagamento recusado", "Outro"];

export function PdvCancelSaleDialog({
  open, orderId, orderTotal, orderNumber, storeName,
  paperWidth = 80, storePhone, storeCnpj, onClose, onDone, operatorId, operatorName, managerPinRequired = true,
}: Props) {
  const [reason, setReason] = useState(REASONS[0]);
  const [custom, setCustom] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);

  if (!open || !orderId) return null;

  const submit = async () => {
    if (!operatorId) { toast.error("Selecione o operador do terminal antes de cancelar."); return; }
    const finalReason = reason === "Outro" ? custom.trim() : reason;
    if (finalReason.length < 3) { toast.error("Descreva o motivo"); return; }
    if (managerPinRequired && !/^[0-9]{4,8}$/.test(pin)) { toast.error("PIN de 4 a 8 dígitos"); return; }
    setBusy(true);
    try {
      // Assinatura nova grava operador + gerente na Auditoria;
      // pré-migration cai na antiga (gerente) sem travar o caixa.
      let { data, error } = await supabase.rpc("pdv_cancel_sale" as any, {
        _order_id: orderId, _pin: managerPinRequired ? pin : null, _reason: finalReason,
        _operator_id: operatorId,
      } as any);
      if (error && /PGRST202|function.*does not exist|schema cache/i.test(String(error.message || error.code || ""))) {
        ({ data, error } = await supabase.rpc("pdv_cancel_sale" as any, {
          _order_id: orderId, _pin: managerPinRequired ? pin : null, _reason: finalReason,
        } as any));
      }
      if (error) throw error;
      const r = data as any;
      if (!r?.ok) {
        const map: Record<string, string> = {
          pin_mismatch: "PIN incorreto",
          operator_required: "Selecione o operador do terminal antes de cancelar.",
          already_canceled: "Venda já cancelada",
          reason_required: "Motivo obrigatório",
          forbidden: "Sem permissão",
          order_not_found: "Venda não encontrada",
          sale_partially_refunded: "Venda já tem reembolso parcial: use Reembolsar itens para o restante.",
        };
        toast.error(r?.error === "pin_locked"
          ? `PIN bloqueado por ${Math.max(1, Math.ceil((r?.retry_after_seconds ?? 900) / 60))} minuto(s) após tentativas erradas. Tente novamente depois.`
          : map[r?.error] || "Falha no cancelamento");
        return;
      }
      toast.success(`Cancelada por ${r.operator_name}`);
      // Item 1: venda paga com vale devolve o saldo ao vale
      // (trigger no servidor + esta RPC idempotente como garantia;
      // repetir não devolve duas vezes).
      try {
        const { data: refund } = await (supabase as any).rpc(
          "pdv_voucher_refund_sale",
          { _order_id: orderId },
        );
        if (Number(refund?.refunded_cents || 0) > 0) {
          toast.success(
            `Saldo de ${formatBRL(Number(refund.refunded_cents) / 100)} devolvido ao vale-crédito.`,
          );
        }
      } catch { /* pré-migration: venda com vale ainda não existe */ }
      // Comprovante físico (auditoria) — 2 vias.
      try {
        printCancelReceipt(
          {
            orderNumber: orderNumber ?? null,
            amount: orderTotal,
            reason: finalReason,
            operator: r.operator_name ?? null,
            canceledAt: new Date().toISOString(),
          },
          storeName || "Loja",
          { paperWidth, storePhone: storePhone ?? null, storeCnpj: storeCnpj ?? null },
        );
      } catch (e) { console.warn("print cancel receipt", e); }
      onDone();
      onClose();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao cancelar"));
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-card rounded-3xl border border-border shadow-2xl overflow-hidden">
        <div className="h-12 border-b border-border flex items-center justify-between px-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-red-500" />
            <p className="text-sm font-black">Cancelar venda</p>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-muted"><X className="h-4 w-4" /></button>
        </div>
        <div className="p-5 space-y-4">
          <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-3 text-xs">
            <p className="font-bold text-red-600">Valor: {formatBRL(orderTotal)}</p>
            <p className="text-muted-foreground mt-1">Ação registrada na auditoria com operador e motivo.</p>
            <p className="text-muted-foreground mt-1">
              {`${operatorName ? `Operador: ${operatorName}. ` : ""}Gerente que autoriza também fica registrado. Estoque retorna como retorno de cancelamento.`}
            </p>
          </div>
          <div className="space-y-2">
            <label className="text-xs font-bold uppercase text-muted-foreground">Motivo</label>
            <div className="grid grid-cols-2 gap-1.5">
              {REASONS.map(r => (
                <button key={r} onClick={() => setReason(r)} type="button"
                  className={`px-2 py-2 rounded-lg text-xs font-bold border ${reason === r ? "bg-primary text-primary-foreground border-primary" : "bg-muted/30 border-transparent"}`}>
                  {r}
                </button>
              ))}
            </div>
            {reason === "Outro" && (
              <input value={custom} onChange={e => setCustom(e.target.value)} placeholder="Descreva…"
                className="w-full px-3 py-2 mt-1 bg-muted/40 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/40" />
            )}
          </div>
          {managerPinRequired && (
          <div className="space-y-2">
            <label className="text-xs font-bold uppercase text-muted-foreground">PIN do gerente</label>
            <input value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
              type="password" inputMode="numeric" placeholder="••••"
              className="w-full px-3 py-3 bg-muted/40 rounded-xl text-center tracking-[0.5em] text-lg font-black focus:outline-none focus:ring-2 focus:ring-primary/40" />
          </div>
          )}
          <button onClick={submit} disabled={busy}
            className="w-full h-12 bg-red-500 text-white rounded-xl font-black flex items-center justify-center gap-2 disabled:opacity-60">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <AlertTriangle className="h-4 w-4" />} Confirmar cancelamento
          </button>
        </div>
      </div>
    </div>
  );
}