import { useState } from "react";
import { ArrowLeft, Lock, Loader2, Receipt, EyeOff, Scale, Check } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { chunk } from "@/lib/batch";
import { formatBRL } from "@/lib/utils";
import { parseBRL, formatBRLDisplay } from "@/hooks/useBRLInput";
import { PdvDenominationCount } from "@/components/pdv/PdvDenominationCount";
import { PDV_METHODS } from "@/pages/pdv/constants";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";
import { useConfirmDialog } from "@/hooks/useConfirmDialog";
import { toast } from "sonner";
import type { PdvSession } from "@/pages/pdv/types";
import {
  classifyClosing,
  closingManagerPinRequired,
  isValidClosingDisposition,
  isValidClosingJustification,
  isValidManagerPin,
  type ClosingDisposition,
} from "@/pages/pdv/fechamentoCego";
import { logPdvAuditEvent } from "@/pages/pdv/auditLog";

/** TTL da query de pesagens do fechamento — Fase 4 item 4.8. */
const FECHAMENTO_STALE_MS = 30_000;

interface Props {
  currentSession: PdvSession | null;
  sessionSummary: any;
  closingAmount: string;
  setClosingAmount: (v: string) => void;
  saldoEsperado: number;
  turnoSangrias: number;
  turnoSuprimentos: number;
  blindClose: boolean;
  setDenominationCounts: (v: Record<string, number>) => void;
  onBack: () => void;
  /** A3: recebe o PIN do gerente, já validado no diálogo, para que o
   * fechamento o revalide no servidor (RPC pdv_close_session).
   * Item 3: com divergência (diferença ≠ R$ 0,00), recebe também a
   * justificativa escrita e quem autorizou, para registrar na
   * Auditoria — sem tolerância escondida. */
  onConfirm: (
    managerPin: string,
    justification?: string,
    manager?: { id: string; name: string },
    disposition?: ClosingDisposition,
  ) => Promise<{ ok: boolean; error?: string; message?: string } | void> | void;
  /** Trava de recontagem guardada no pai: voltar e reentrar não
   * destrava a contagem já confirmada nesta sessão da página. */
  countLock?: { sessionId: string; amount: string } | null;
  onCountLocked?: (amount: string) => void;
  onCountUnlocked?: () => void;
  operatorId?: string | null;
  operatorName?: string | null;
  loading: boolean;
  storeId?: string;
  /** Aba do gerente: fechar com diferença pede PIN (padrão: não). */
  managerPinForDifference?: boolean;
}

export const PdvFechamentoScreen = ({
  currentSession, sessionSummary, closingAmount, setClosingAmount,
  saldoEsperado, turnoSangrias, turnoSuprimentos,
  // blindClose segue na interface (o pai grava o método "blind" no
  // fechamento), mas não há botão de revelar nem como desligar: a
  // conferência é cega e o esperado só aparece depois que o operador
  // confirma a contagem (PR 3 do P0).
  setDenominationCounts,
  onBack, onConfirm, loading, storeId: propStoreId, managerPinForDifference = false,
  countLock, onCountLocked, onCountUnlocked, operatorId, operatorName,
}: Props) => {
  const byPayment: Record<string, number> = sessionSummary?.by_payment || {};
  // Item 3: zero = conferido; qualquer centavo de diferença é
  // divergência (antes |diff| < R$ 0,05 pintava -R$ 0,01 de verde
  // "CONFERIDO" sem justificativa — tolerância escondida).
  const closing = classifyClosing(parseBRL(closingAmount), saldoEsperado);
  const diffAmount = closing.diffAmount;
  // PIN do gerente digitado no passo 3 (só quando exigido).
  const [managerPin, setManagerPin] = useState("");
  // Contagem confirmada = trava o valor contado e só então revela o
  // esperado/diferença. Sem a trava, bastava digitar qualquer valor,
  // ler o esperado e ajustar a contagem pra bater.
  const lockedForSession =
    !!countLock && countLock.sessionId === currentSession?.id;
  const [countConfirmed, setCountConfirmed] = useState(lockedForSession);
  // Destino da divergência (obrigatório quando diferença ≠ 0).
  const [disposition, setDisposition] = useState<ClosingDisposition | null>(null);
  // Recontagem: só com PIN do gerente + motivo, auditada.
  const [recountOpen, setRecountOpen] = useState(false);
  const [recountPin, setRecountPin] = useState("");
  const [recountReason, setRecountReason] = useState("");
  const [recountBusy, setRecountBusy] = useState(false);
  // Justificativa da divergência (obrigatória quando a diferença ≠ 0).
  const [justification, setJustification] = useState("");
  const storeId = propStoreId || currentSession?.store_id;
  const hasAmount = !!closingAmount && !Number.isNaN(parseBRL(closingAmount));
  const isOk = hasAmount && closing.isOk;
  const justificationOk = isValidClosingJustification(closing, justification);
  const dispositionOk = isValidClosingDisposition(closing, disposition);
  // Mesma regra do servidor: PIN só com divergência + interruptor ligado.
  // Servidor pode exigir PIN mesmo com a tela achando que não
  // (configuração divergiu): o campo aparece ali mesmo.
  const [serverPinRequired, setServerPinRequired] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const pinRequired =
    closingManagerPinRequired(closing, managerPinForDifference) ||
    serverPinRequired;
  const pinOk = !pinRequired || isValidManagerPin(managerPin);
  const { confirm, ConfirmDialog } = useConfirmDialog();

  // Passo atual do stepper (visual): 1 = contar, 2 = comparar, 3 = autorizar, 4 = pronto
  const currentStep = !countConfirmed ? 1 : pinRequired ? 3 : 2;

  const handleContinue = async () => {
    if (!closingAmount || Number.isNaN(parseBRL(closingAmount))) {
      toast.error("Informe o valor conferido no caixa antes de fechar.");
      return;
    }
    if (!dispositionOk) {
      toast.error("Escolha o destino da diferença para fechar: quebra de caixa ou pendência para o próximo turno.");
      document.getElementById("fechamento-destino")?.focus();
      return;
    }
    if (!justificationOk) {
      toast.error(
        `Diferença de ${formatBRL(Math.abs(diffAmount))}: escreva a justificativa do fechamento.`,
      );
      document.getElementById("fechamento-justificativa")?.focus();
      return;
    }
    if (!pinOk) {
      toast.error("Digite o PIN do gerente no passo 3 para autorizar o fechamento.");
      document.getElementById("fechamento-pin-gerente")?.focus();
      return;
    }
    const ok = await confirm({
      title: "Confirmar fechamento do caixa?",
      description: "Esta ação não pode ser desfeita.",
      confirmText: "Fechar caixa",
      variant: "destructive",
    });
    if (!ok) return;
    // PIN (quando exigido) já foi coletado no passo 3, antes do modal;
    // o servidor revalida e identifica o autorizador na Auditoria.
    setCloseError(null);
    const result = await onConfirm(
      pinRequired ? managerPin.trim() : "",
      justification.trim() || undefined,
      undefined,
      closing.requiresJustification ? disposition ?? undefined : undefined,
    );
    if (result && !result.ok) {
      // Nunca voltar em silêncio: erro fica na tela até fechar.
      if (result.error === "pin_required") {
        setServerPinRequired(true);
        setCloseError(
          "A configuração da loja pede PIN do gerente para fechar com diferença. Digite o PIN no passo 3 para continuar.",
        );
        document.getElementById("fechamento-pin-gerente")?.focus();
      } else if (result.error === "pin_mismatch" || result.error === "not_manager") {
        setCloseError("PIN de gerente incorreto. O caixa continua aberto.");
      } else if (result.error === "pin_locked") {
        setCloseError("PIN bloqueado por tentativas erradas. Tente novamente depois.");
      } else if (result.error === "disposition_required") {
        setCloseError("Escolha o destino da diferença para fechar.");
      } else if (result.error === "justification_required") {
        setCloseError("Escreva a justificativa da diferença para fechar.");
      } else {
        setCloseError(result.message || "Não foi possível fechar o caixa. O turno continua aberto — tente de novo.");
      }
    }
  };

  const handleRecount = async () => {
    if (recountReason.trim().length < 3) {
      toast.error("Selecione o motivo para continuar");
      return;
    }
    if (!isValidManagerPin(recountPin)) {
      toast.error("Digite o PIN do gerente para recontar.");
      return;
    }
    if (!storeId || !currentSession) return;
    setRecountBusy(true);
    try {
      const { data, error } = await supabase.rpc(
        "pdv_verify_manager_pin" as any,
        { _store_id: storeId, _pin: recountPin.trim() } as any,
      );
      if (error) throw error;
      const r = data as any;
      if (!r?.ok) {
        void logPdvAuditEvent({
          storeId, eventType: "pin_recusado",
          operatorId: operatorId ?? null,
          operatorName: operatorName ?? null,
          reason: r?.error || "pin_mismatch",
          detail: "PIN recusado (recontagem do fechamento)",
          referenceId: currentSession.id,
          sessionId: currentSession.id,
        });
        toast.error(r?.error === "pin_locked"
          ? "PIN bloqueado por tentativas erradas. Tente novamente depois."
          : "PIN de gerente incorreto.");
        return;
      }
      await logPdvAuditEvent({
        storeId, eventType: "recontagem_caixa",
        operatorId: operatorId ?? null,
        operatorName: operatorName ?? "Dono da loja",
        authorizedById: r.operator_id ?? null,
        authorizedByName: r.operator_name ?? null,
        amount: Math.abs(parseBRL(closingAmount)),
        reason: recountReason.trim(),
        detail: `Recontagem do fechamento autorizada · contado anterior ${formatBRL(parseBRL(closingAmount))} · motivo: ${recountReason.trim()}`,
        referenceId: currentSession.id,
        sessionId: currentSession.id,
      });
      setCountConfirmed(false);
      setDisposition(null);
      setRecountOpen(false);
      setRecountPin("");
      setRecountReason("");
      onCountUnlocked?.();
    } catch {
      toast.error("Não foi possível validar o PIN agora. Tente de novo.");
    } finally {
      setRecountBusy(false);
    }
  };

  // Vendas por peso — agrega gramas/valor a partir de order_items.metadata
  // dos pedidos do turno (PDV). Sem schema novo.
  const { data: weightSummary } = useQuery({
    queryKey: ["pdv-weight-summary", currentSession?.id],
    enabled: !!currentSession?.id,
    queryFn: async () => {
      const { data: orders } = await supabase
        .from("orders")
        .select("id")
        .eq("pdv_session_id", currentSession.id)
        .neq("status", "cancelado");
      const ids = (orders || []).map((o: any) => o.id);
      if (ids.length === 0) return { totalGrams: 0, totalValue: 0, byProduct: [] as any[] };
      const batches = await Promise.all(
        chunk(ids, 100).map(async (orderIds) => {
          const { data, error } = await supabase
            .from("order_items")
            .select("product_id, quantity, unit_price, metadata, products(name)")
            .in("order_id", orderIds);
          if (error) throw error;
          return data ?? [];
        }),
      );
      const items = batches.flat();
      let totalGrams = 0;
      let totalValue = 0;
      const byProduct = new Map<string, { name: string; grams: number; value: number }>();
      (items || []).forEach((it: any) => {
        const g = Number(it?.metadata?.weight_grams || 0);
        if (g <= 0) return;
        const v = Number(it.unit_price) * Number(it.quantity || 1);
        totalGrams += g;
        totalValue += v;
        const name = it.products?.name || "Produto";
        const cur = byProduct.get(it.product_id) || { name, grams: 0, value: 0 };
        cur.grams += g;
        cur.value += v;
        byProduct.set(it.product_id, cur);
      });
      return {
        totalGrams,
        totalValue,
        byProduct: Array.from(byProduct.values()).sort((a, b) => b.value - a.value),
      };
    },
    staleTime: FECHAMENTO_STALE_MS,
  });

  // Item 4 (boutique final): bruto/desconto/devolução/vale emitido/
  // resgatado/passivo aberto do turno. Só busca/mostra depois da
  // contagem confirmada (fechamento cego não vaza número antes).
  // Pré-migration, a RPC não existe: a tela avisa que aguarda o
  // banco em vez de inventar número. Vale resgatado não é dinheiro
  // e nunca entra no esperado da gaveta (saldoEsperado já só soma
  // movimento em dinheiro).
  const { data: voucherSummary } = useQuery({
    queryKey: ["pdv-closing-voucher", storeId, currentSession?.id],
    enabled: !!storeId && !!currentSession?.id && countConfirmed,
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc(
        "pdv_closing_voucher_summary",
        { _store_id: storeId, _session_id: currentSession!.id },
      );
      if (error) {
        if (isMissingRpcError(error)) return { pendingMigration: true } as any;
        throw error;
      }
      return data as any;
    },
  });

  const stepState = (n: number): "done" | "now" | "todo" => {
    if (n < currentStep) return "done";
    if (n === currentStep) return "now";
    return "todo";
  };

  const renderStepDot = (n: number) => {
    const s = stepState(n);
    return (
      <div className="flex flex-col items-center shrink-0">
        <div
          className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-extrabold transition-all ${
            s === "done"
              ? "bg-green-600 text-white"
              : s === "now"
                ? "bg-primary text-white shadow-[0_0_0_5px_rgba(255,106,0,0.15)]"
                : "bg-muted text-muted-foreground"
          }`}
        >
          {s === "done" ? <Check className="h-4 w-4" strokeWidth={3} /> : n}
        </div>
      </div>
    );
  };

  return (
    <div className="pdv-shell min-h-dvh bg-background flex flex-col">
      <header className="h-14 border-b border-border flex items-center px-4 gap-3 bg-card shrink-0">
        <button onClick={onBack} className="p-2 rounded-xl hover:bg-muted active:scale-95 transition-all" aria-label="Voltar">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="flex-1">
          <p className="text-base font-bold">Fechar caixa</p>
          <p className="text-xs text-muted-foreground">
            Aberto às {currentSession && new Date(currentSession.opened_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
          </p>
        </div>
        <span className="text-xs font-bold text-muted-foreground">passo {currentStep} de 4</span>
      </header>

      <div className="flex-1 overflow-y-auto p-4 pb-32">
        {/* Stepper */}
        <div className="flex flex-col">
          {/* Passo 1 — Quanto tem na gaveta? */}
          <div className="flex gap-4">
            {renderStepDot(1)}
            <div className="flex-1 pb-6">
              <p className="text-base font-bold">Quanto tem na gaveta?</p>
              <p className="text-sm text-muted-foreground mt-0.5">Conte o dinheiro e digite o valor.</p>
              {!countConfirmed && (
                <div className="mt-3 space-y-3">
                  <div className="relative">
                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">R$</span>
                    <input
                      type="text" inputMode="decimal" placeholder="0,00"
                      value={closingAmount}
                      onChange={e => {
                        const digits = e.target.value.replace(/\D/g, "");
                        if (!digits) { setClosingAmount(""); return; }
                        const n = Number(digits) / 100;
                        setClosingAmount(n === 0 ? "0,00" : formatBRLDisplay(n));
                      }}
                      className="w-full pl-11 pr-4 py-4 bg-card border-2 border-border rounded-2xl text-2xl font-extrabold text-center focus:outline-none focus:border-primary transition-colors"
                    />
                  </div>
                  <PdvDenominationCount
                    onChange={(total, counts) => {
                      setDenominationCounts(counts);
                      // Item 6: zerar a contagem zera o valor — antes o
                      // total antigo ficava e a conferencia mentia.
                      setClosingAmount(formatBRLDisplay(total));
                    }}
                  />
                  <button
                    type="button"
                    disabled={!hasAmount}
                    onClick={() => {
                      setCountConfirmed(true);
                      onCountLocked?.(closingAmount);
                    }}
                    className="w-full h-12 rounded-2xl border-2 border-primary text-primary font-extrabold text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition-all disabled:opacity-40"
                  >
                    <Check className="h-4 w-4" strokeWidth={3} />
                    Confirmar contagem
                  </button>
                  <p className="text-xs text-muted-foreground text-center">
                    Depois de confirmar, o valor contado não muda mais nesta tela.
                  </p>
                </div>
              )}
              {countConfirmed && (
                <>
                  <p className="text-2xl font-extrabold mt-2 tabular-nums">{formatBRL(parseBRL(closingAmount))}</p>
                  {!recountOpen ? (
                    <button
                      type="button"
                      onClick={() => setRecountOpen(true)}
                      className="mt-2 text-sm font-bold text-primary underline underline-offset-2"
                    >
                      Recontar (pede PIN do gerente e motivo)
                    </button>
                  ) : (
                    <div className="mt-3 space-y-2 rounded-2xl border-2 border-border bg-card p-3">
                      <p className="text-sm text-muted-foreground">
                        A contagem já foi confirmada e o esperado já apareceu.
                        Recontar pede PIN do gerente e motivo, e fica na Auditoria.
                      </p>
                      <input
                        id="fechamento-recontagem-motivo"
                        type="text"
                        placeholder="Motivo da recontagem *"
                        value={recountReason}
                        onChange={(e) => setRecountReason(e.target.value)}
                        className="w-full bg-background border-2 border-border rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-primary"
                      />
                      <input
                        id="fechamento-recontagem-pin"
                        type="password"
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={8}
                        placeholder="PIN do gerente *"
                        value={recountPin}
                        onChange={(e) => setRecountPin(e.target.value.replace(/\D/g, ""))}
                        className="w-full bg-background border-2 border-border rounded-xl px-3 py-2.5 text-center text-lg font-extrabold tracking-[0.4em] focus:outline-none focus:border-primary"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={recountBusy}
                          onClick={handleRecount}
                          className="flex-1 h-11 rounded-xl bg-primary text-white text-sm font-extrabold disabled:opacity-50"
                        >
                          {recountBusy ? "Validando…" : "Autorizar recontagem"}
                        </button>
                        <button
                          type="button"
                          disabled={recountBusy}
                          onClick={() => setRecountOpen(false)}
                          className="h-11 px-4 rounded-xl border-2 border-border text-sm font-bold"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
          <div className="w-0.5 bg-border ml-6 -mt-4 mb-0 h-4" />

          {/* Passo 2 — Confere com o esperado? */}
          <div className="flex gap-4">
            {renderStepDot(2)}
            <div className="flex-1 pb-6">
              <p className="text-base font-bold">Confere com o esperado?</p>
              {!countConfirmed ? (
                <p className="text-sm text-muted-foreground mt-0.5 flex items-center gap-1.5">
                  <EyeOff className="h-3.5 w-3.5 shrink-0" />
                  Conferência cega: o esperado aparece depois que você confirmar a contagem.
                </p>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    O sistema esperava <b className="text-foreground">{formatBRL(saldoEsperado)}</b>
                    {" "}e você contou <b className="text-foreground">{formatBRL(parseBRL(closingAmount))}</b>.
                  </p>
                  <div className={`mt-2.5 rounded-xl px-4 py-3 flex justify-between items-center font-bold ${
                    isOk
                      ? "bg-green-600/10 text-green-700 dark:text-green-400"
                      : "bg-red-500/10 text-red-600 dark:text-red-400"
                  }`}>
                    <span className="text-sm uppercase tracking-wide">
                      {closing.label}
                    </span>
                    <span className="text-xl font-extrabold tabular-nums">
                      {isOk
                        ? formatBRL(0)
                        : `${diffAmount > 0 ? "+" : "−"}${formatBRL(Math.abs(diffAmount))}`}
                    </span>
                  </div>
                  {!isOk && (
                    <div className="mt-3 space-y-2">
                      <p className="text-sm text-muted-foreground">
                        Sem tolerância: qualquer diferença precisa de
                        justificativa{pinRequired ? " e do PIN do gerente" : ""} para fechar.
                        A justificativa fica registrada na Auditoria.
                      </p>
                      <div id="fechamento-destino" tabIndex={-1}>
                        <span className="text-xs font-bold text-muted-foreground uppercase">
                          Destino da diferença *
                        </span>
                        <div className="mt-1.5 grid grid-cols-1 gap-2">
                          {([
                            ["quebra_caixa", "Quebra de caixa", "Encerra aqui: a diferença fica registrada como quebra deste turno."],
                            ["proximo_turno", "Deixar para o próximo turno", "Vira pendência nomeada ao lado da conta, sem mexer no esperado do próximo caixa."],
                          ] as const).map(([value, label, hint]) => (
                            <button
                              key={value}
                              type="button"
                              aria-pressed={disposition === value}
                              onClick={() => setDisposition(value)}
                              className={`text-left rounded-2xl border-2 px-4 py-3 transition-colors ${
                                disposition === value
                                  ? "border-primary bg-card"
                                  : "border-border bg-card"
                              }`}
                            >
                              <span className="flex items-center gap-2 text-sm font-extrabold">
                                <span className={`h-4 w-4 rounded-full border-2 flex items-center justify-center ${
                                  disposition === value ? "border-primary" : "border-border"
                                }`}>
                                  {disposition === value && (
                                    <span className="h-2 w-2 rounded-full bg-primary" />
                                  )}
                                </span>
                                {label}
                              </span>
                              <span className="block mt-1 text-xs text-muted-foreground">{hint}</span>
                            </button>
                          ))}
                        </div>
                        {!dispositionOk && (
                          <p className="mt-1.5 text-xs text-muted-foreground">
                            Escolha um destino: sem ele, o fechamento não avança.
                          </p>
                        )}
                      </div>
                      <label className="block">
                        <span className="text-xs font-bold text-muted-foreground uppercase">
                          Justificativa da diferença *
                        </span>
                        <textarea
                          id="fechamento-justificativa"
                          value={justification}
                          onChange={(e) => setJustification(e.target.value)}
                          rows={3}
                          placeholder="Ex.: troco dado a mais na venda das 14h, conferido com o gerente"
                          className="mt-1.5 w-full bg-card border-2 border-border rounded-2xl px-4 py-3 text-sm focus:outline-none focus:border-primary transition-colors resize-none"
                        />
                      </label>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
          <div className="w-0.5 bg-border ml-6 -mt-4 mb-0 h-4" />

          {/* Passo 3 — Gerente autoriza */}
          <div className="flex gap-4">
            {renderStepDot(3)}
            <div className="flex-1 pb-6">
              <p className="text-base font-bold">Gerente autoriza</p>
              {!countConfirmed ? (
                <p className="text-sm text-muted-foreground mt-0.5">
                  Depois da contagem, se houver diferença, a autorização aparece aqui.
                </p>
              ) : pinRequired ? (
                <div className="mt-2 space-y-2">
                  <p className="text-sm text-muted-foreground">
                    Digite o PIN do gerente pra autorizar o fechamento com a
                    diferença justificada acima.
                  </p>
                  <label className="block">
                    <span className="text-xs font-bold text-muted-foreground uppercase">
                      PIN do gerente *
                    </span>
                    <input
                      id="fechamento-pin-gerente"
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={8}
                      placeholder="••••"
                      value={managerPin}
                      onChange={(e) => setManagerPin(e.target.value.replace(/\D/g, ""))}
                      className="mt-1.5 w-full bg-card border-2 border-border rounded-2xl px-4 py-3 text-center text-xl font-extrabold tracking-[0.4em] focus:outline-none focus:border-primary transition-colors"
                    />
                  </label>
                  {!pinOk && (
                    <p className="text-xs text-muted-foreground">
                      PIN de 4 a 8 dígitos. Sem ele, o fechamento não avança.
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground mt-0.5">
                  {isOk
                    ? "Caixa conferido: fecha sem PIN e sem justificativa."
                    : "Pela configuração da loja, fechar com diferença não pede PIN do gerente — só a justificativa acima."}
                </p>
              )}
            </div>
          </div>
          <div className="w-0.5 bg-border ml-6 -mt-4 mb-0 h-4" />

          {/* Passo 4 — Pronto */}
          <div className="flex gap-4">
            {renderStepDot(4)}
            <div className="flex-1">
              <p className="text-base font-bold">Resumo do turno</p>
              <p className="text-sm text-muted-foreground mt-0.5">
                Prévia abaixo — o resumo só é salvo depois que o fechamento concluir.
              </p>
            </div>
          </div>
        </div>

        {/* Resumo do turno (compacto) — só depois da contagem confirmada:
            troco inicial + dinheiro por pagamento + sangrias/suprimentos
            deixariam calcular o esperado antes de contar. */}
        {countConfirmed && (
        <details className="mt-4 bg-card rounded-2xl border border-border">
          <summary className="p-4 text-sm font-bold flex items-center gap-2 cursor-pointer list-none">
            <Receipt className="h-4 w-4 text-primary" /> Resumo do turno
            <span className="ml-auto text-xs text-muted-foreground font-semibold">ver</span>
          </summary>
          <div className="px-4 pb-4 space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-muted/40 rounded-xl p-3">
                <p className="text-xs text-muted-foreground uppercase font-semibold">Total vendido</p>
                <p className="text-xl font-extrabold">{formatBRL(sessionSummary?.total_sales ?? 0)}</p>
                <p className="text-xs text-muted-foreground">{sessionSummary?.total_orders ?? 0} pedido{sessionSummary?.total_orders !== 1 ? "s" : ""}</p>
              </div>
              <div className="bg-muted/40 rounded-xl p-3">
                <p className="text-xs text-muted-foreground uppercase font-semibold">Troco inicial</p>
                <p className="text-xl font-extrabold">{formatBRL(currentSession?.opening_amount ?? 0)}</p>
              </div>
              {turnoSangrias > 0 && (
                <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-3">
                  <p className="text-xs text-muted-foreground uppercase font-semibold">Sangrias</p>
                  <p className="text-lg font-extrabold text-red-500">−{formatBRL(turnoSangrias)}</p>
                </div>
              )}
              {turnoSuprimentos > 0 && (
                <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-3">
                  <p className="text-xs text-muted-foreground uppercase font-semibold">Suprimentos</p>
                  <p className="text-lg font-extrabold text-emerald-600">+{formatBRL(turnoSuprimentos)}</p>
                </div>
              )}
            </div>
            {Object.keys(byPayment).length > 0 && (
              <div className="border-t border-border/40 pt-3 space-y-1.5">
                <p className="text-xs font-bold text-muted-foreground uppercase">Por pagamento</p>
                {Object.entries(byPayment).map(([m, v]) => {
                  const pm = PDV_METHODS.find(p => p.id === m);
                  const label = m === "vale_credito" ? "Vale-crédito (não é dinheiro)" : pm?.label || m;
                  return (
                    <div key={m} className="flex justify-between items-center">
                      <span className="text-sm text-muted-foreground">{label}</span>
                      <span className="text-sm font-bold tabular-nums">{formatBRL(Number(v))}</span>
                    </div>
                  );
                })}
              </div>
            )}
            {voucherSummary?.pendingMigration ? (
              <p className="border-t border-border/40 pt-3 text-xs text-muted-foreground">
                Resumo de vale/devolução aguarda a atualização do banco.
                O dinheiro esperado acima não conta vale como dinheiro.
              </p>
            ) : voucherSummary ? (
              <div className="border-t border-border/40 pt-3 space-y-1.5">
                <p className="text-xs font-bold text-muted-foreground uppercase">
                  {voucherSummary.service_fee_cents
                    ? "Bruto, desconto, taxa de serviço, devolução e vale"
                    : "Bruto, desconto, devolução e vale"}
                </p>
                {[
                  ["Vendas brutas", voucherSummary.gross_cents],
                  ["Descontos", -(voucherSummary.discount_cents || 0)],
                  // QA8: taxa de serviço do turno, quando a RPC a
                  // devolve — bruto − descontos + taxa fecha a conta.
                  ...(voucherSummary.service_fee_cents
                    ? [["Taxa de serviço", voucherSummary.service_fee_cents]]
                    : []),
                  ["Devoluções/trocas", -(voucherSummary.returns_cents || 0)],
                  ["Vale emitido no turno", voucherSummary.voucher_issued_cents],
                  ["Vale resgatado no turno", voucherSummary.voucher_redeemed_cents],
                  ...(voucherSummary.voucher_refunded_cents
                    ? [["Saldo devolvido ao vale", voucherSummary.voucher_refunded_cents]]
                    : []),
                  ["Vale em aberto (passivo)", voucherSummary.voucher_open_cents],
                  ...(voucherSummary.refund_cents
                    ? [["Reembolsos no turno", -voucherSummary.refund_cents]]
                    : []),
                  ...Object.entries(voucherSummary.refund_by_method || {}).map(
                    ([method, cents]: any) => [
                      `Reembolso ${method === "dinheiro" ? "Dinheiro (sai da gaveta)" : method === "pix_manual" ? "Pix manual" : method === "vale_credito" ? "Vale-crédito" : "Cartão (estorno manual)"}`,
                      -Number(cents || 0),
                    ],
                  ),
                  ...(voucherSummary.net_cents != null
                    ? [["Faturamento líquido", voucherSummary.net_cents]]
                    : []),
                ].map(([label, cents]: any) => (
                  <div key={label} className="flex justify-between items-center gap-2">
                    <span className="text-sm text-muted-foreground">{label}</span>
                    <span className="text-sm font-bold tabular-nums">
                      {cents < 0 ? "−" : label === "Taxa de serviço" ? "+" : ""}{formatBRL(Math.abs(Number(cents || 0)) / 100)}
                    </span>
                  </div>
                ))}
                <div className="flex justify-between items-center gap-2 border-t border-border/40 pt-2">
                  <span className="text-sm font-bold">
                    Dinheiro esperado na gaveta
                  </span>
                  <span className="text-sm font-extrabold tabular-nums">
                    {formatBRL(saldoEsperado)}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Esperado = troco inicial + vendas em dinheiro +
                  suprimentos − sangrias − reembolsos em dinheiro.
                  Vale, Pix e cartão ficam fora
                  dele. Vale em aberto é compromisso com o cliente, não
                  dinheiro em caixa.
                </p>
              </div>
            ) : null}
            {weightSummary && weightSummary.totalGrams > 0 && (
              <div className="border-t border-border/40 pt-3">
                <p className="text-sm font-bold flex items-center gap-2">
                  <Scale className="h-4 w-4 text-primary" /> Vendas por peso
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {(weightSummary.totalGrams / 1000).toFixed(3).replace(".", ",")} kg · {formatBRL(weightSummary.totalValue)}
                </p>
              </div>
            )}
          </div>
        </details>
        )}
      </div>

      {/* CTA fixo */}
      <div
        className="fixed bottom-0 left-0 right-0 p-4 bg-card/95 backdrop-blur-sm border-t border-border"
        style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
      >
        {closeError && (
          <p role="alert" className="mb-3 rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm font-bold text-destructive">
            {closeError}
          </p>
        )}
        <button
          onClick={handleContinue}
          disabled={loading || !hasAmount || !countConfirmed || !justificationOk || !dispositionOk || !pinOk}
          className="w-full h-14 bg-primary text-white font-extrabold text-base rounded-2xl flex items-center justify-center gap-2 active:scale-[0.98] transition-all shadow-lg shadow-primary/30 disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Lock className="h-5 w-5" />}
          Continuar
        </button>
      </div>
      <ConfirmDialog />
    </div>
  );
};
