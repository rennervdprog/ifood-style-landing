import { useState } from "react";
import { AlertTriangle, ArrowLeft, Calculator, Loader2, ScanLine, Search, Split, Ticket, Wallet, X } from "lucide-react";
import BarcodeScanner from "@/components/BarcodeScanner";
import type { VoucherInfo } from "@/pages/pdv/apparel/voucher";
import { fromCents, voucherBlockReason, voucherEffectiveStatus } from "@/pages/pdv/apparel/voucher";
import { PDV_METHODS } from "@/pages/pdv/constants";
import { PdvSplitPayment } from "@/components/pdv/PdvSplitPayment";
import type { SplitPayment } from "@/components/pdv/PdvSplitPayment";
import { formatBRL } from "@/lib/utils";

/**
 * TELA 6 — Tela de pagamento do PDV no /admin-teste (cópia de PdvPaymentScreen).
 * Mesma lógica, mesmos rótulos, mesmos cálculos (troco/falta, atalhos de
 * dinheiro, divisão). Só muda a forma:
 * 1) TOKENS do produto: sai a paleta neutra + hex solto fora dos tokens
 *    (os hex da tela original listados no audit, seção 5.5 item 19) e entram foreground, muted,
 *    border-border, primary e success. Os tiles de método usam a paleta
 *    Tailwind (sem hex literal) + primary para o laranja ItaSuper.
 * 2) Tamanhos nos papéis da Tela 1: sem fracionário (nada de 17px, 15px,
 *    13px, 12px, 11,5px, 22px, 24px, 52px) — text-xs/sm/base/xl/2xl/5xl.
 * 3) Regras da divisão EXPLÍCITAS na tela: por valor, por pessoa e o
 *    restante ("Falta receber"); e o que NÃO existe: divisão por item
 *    (os itens continuam numa única venda — divide-se o valor a pagar).
 *    Nenhuma regra de negócio foi alterada, só explicitada.
 */
import { parseBRL } from "@/hooks/useBRLInput";
import {
  pdvFromCents,
  pdvPaymentCalc,
  pdvToCents,
} from "@/pages/pdv/state/pdvPaymentCalc";

interface PdvPaymentScreenProps {
  finalTotal: number;
  paymentMethod: string;
  setPaymentMethod: (v: string) => void;
  cashReceived: string;
  setCashReceived: (v: string) => void;
  troco: number;
  trocoNegativo: boolean;
  valorFaltante: number;
  splitMode: boolean;
  setSplitMode: (v: boolean) => void;
  splitPayments: SplitPayment[];
  setSplitPayments: (v: SplitPayment[]) => void;
  onBack: () => void;
  onConfirm: () => void;
  loading: boolean;
  canConfirm: boolean;
  /**
   * Item 1 (reteste 22h): gaveta acima do dobro do teto — Dinheiro
   * desabilitado NESTA tela (antes o banner dizia "bloqueada" mas a
   * opção continuava selecionável e o Confirmar ativo). Pix/cartão
   * continuam; dividido com parte em dinheiro também não confirma.
   */
  cashBlocked?: boolean;
  /** Motivo visível do bloqueio (mesma frase do banner/Auditoria). */
  cashBlockedReason?: string;
  /**
   * Item 1 (resíduos 23h): valor recebido absurdo para o total.
   * Faixa A pede o checkbox de confirmação extra; faixa B, além
   * dele, o PIN do gerente ao confirmar (gate no pai); acima do
   * teto duro não confirma. Textos vêm da regra pura
   * (pdvCashReceivedGuard) já formatados pelo pai.
   */
  cashReceivedTier?: "ok" | "confirm" | "manager" | "invalid";
  cashReceivedConfirmed?: boolean;
  setCashReceivedConfirmed?: (v: boolean) => void;
  cashReceivedWarning?: string | null;
  cashReceivedFooterReason?: string | null;
  /**
   * Item 1 (finalização boutique 20/12): vale-crédito como forma de
   * pagamento no Receber. O estado vive no pai; aqui só a consulta
   * (código manual ou leitor), saldo/validade/status, valor parcial
   * ou total e o restante em dinheiro/Pix/cartão. O resgate de
   * verdade acontece no servidor, na mesma transação da venda.
   */
  voucherCode?: string;
  setVoucherCode?: (v: string) => void;
  voucherInfo?: VoucherInfo | null;
  voucherAmountInput?: string;
  setVoucherAmountInput?: (v: string) => void;
  voucherAmountCents?: number;
  voucherLoading?: boolean;
  voucherError?: string | null;
  voucherPinLimitCents?: number;
  onVoucherLookup?: (code?: string) => void;
  onVoucherClear?: () => void;
  onVoucherCancel?: (pin: string, reason: string) => void;
}

/** Cores do quadrado arredondado por trás de cada ícone (mesmo padrão do protótipo). */
const ICON_TILE: Record<string, string> = {
  emerald: "bg-success/10 text-success",
  blue: "bg-blue-500/10 text-blue-600",
  indigo: "bg-indigo-500/10 text-indigo-600",
  orange: "bg-muted text-primary",
};

const CASH_SHORTCUTS = [10, 20, 50];

/**
 * Tela cheia de pagamento do PDV (Tela 2 do fluxo: Venda → Pagamento → Concluída).
 * Componente puramente visual — toda a lógica de negócio vive no pai (PdvPage).
 */
export const PdvPaymentScreenTeste = ({
  finalTotal,
  paymentMethod,
  setPaymentMethod,
  cashReceived,
  setCashReceived,
  troco,
  trocoNegativo,
  valorFaltante,
  splitMode,
  setSplitMode,
  splitPayments,
  setSplitPayments,
  onBack,
  onConfirm,
  loading,
  canConfirm,
  cashBlocked = false,
  cashBlockedReason,
  cashReceivedTier = "ok",
  cashReceivedConfirmed = false,
  setCashReceivedConfirmed,
  cashReceivedWarning,
  cashReceivedFooterReason,
  voucherCode = "",
  setVoucherCode,
  voucherInfo = null,
  voucherAmountInput = "",
  setVoucherAmountInput,
  voucherAmountCents = 0,
  voucherLoading = false,
  voucherError = null,
  voucherPinLimitCents = 10000,
  onVoucherLookup,
  onVoucherClear,
  onVoucherCancel,
}: PdvPaymentScreenProps) => {
  const [voucherScannerOpen, setVoucherScannerOpen] = useState(false);
  const [voucherCancelOpen, setVoucherCancelOpen] = useState(false);
  const [voucherCancelPin, setVoucherCancelPin] = useState("");
  const [voucherCancelReason, setVoucherCancelReason] = useState("");
  const voucherBlock = voucherInfo ? voucherBlockReason(voucherInfo) : null;
  const voucherAppliedCents = voucherInfo && !voucherBlock ? voucherAmountCents : 0;
  // Regra única em centavos (pdvPaymentCalc): falta pagar =
  // total − vale aplicado. O "Exato" é a falta, nunca o total
  // cheio (venda R$ 50 + vale R$ 25 → Exato R$ 25).
  const paymentCalc = pdvPaymentCalc({
    totalCents: pdvToCents(finalTotal),
    voucherAppliedCents,
    cashReceivedCents: cashReceived ? pdvToCents(parseBRL(cashReceived)) : null,
  });
  const remainderTotal = pdvFromCents(paymentCalc.amountDueCents);
  const voucherCoversTotal = paymentCalc.voucherCoversTotal;
  const cashReason =
    cashBlockedReason ||
    "Dinheiro bloqueado: gaveta acima do dobro do teto. Faça sangria ou peça a liberação do gerente. Pix e cartão continuam.";
  const splitHasCash =
    splitMode && splitPayments.some((p) => p.method === "dinheiro" && p.amount > 0);
  const cashSelectionBlocked =
    cashBlocked && ((paymentMethod === "dinheiro" && !splitMode) || splitHasCash);
  const isCash = paymentMethod === "dinheiro" && !splitMode && !cashBlocked;
  const isPixManual = paymentMethod === "maquininha_pix" && !splitMode;
  const isCartaoManual =
    (paymentMethod === "maquininha_credito" ||
      paymentMethod === "maquininha_debito") &&
    !splitMode;

  return (
    <div className="flex h-full flex-col bg-card">
      {/* ===== Header: voltar + título + pill "Caixa aberto" ===== */}
      <header className="flex items-center justify-between px-3 py-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onBack}
            aria-label="Voltar para a venda"
            className="flex min-h-12 min-w-12 items-center justify-center rounded-xl text-muted-foreground active:bg-muted"
          >
            <ArrowLeft size={22} strokeWidth={2.4} />
          </button>
          <h1 className="text-base font-extrabold text-foreground">Pagamento</h1>
        </div>
        <span className="inline-flex min-h-8 items-center gap-2 rounded-full bg-success/10 px-3 text-xs font-bold text-success">
          <span className="h-2.5 w-2.5 rounded-full bg-success" />
          Caixa aberto
        </span>
      </header>

      {/* ===== Conteúdo rolável ===== */}
      <div className="flex-1 overflow-y-auto px-4 pb-4">
        {/* Total gigante */}
        <div className="py-3 text-center">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Total a receber
          </p>
          <p className="text-5xl font-extrabold leading-tight text-foreground">
            {formatBRL(finalTotal)}
          </p>
        </div>

        {/* Conta do pagamento com vale: Total − Vale aplicado =
            Falta pagar; Recebido/Troco sobre a falta (regra única
            em centavos). Sem vale, a tela segue como sempre foi. */}
        {voucherAppliedCents > 0 && (
          <div
            aria-label="Resumo do pagamento com vale"
            className="mb-1 space-y-1.5 rounded-2xl border border-border bg-card p-4 text-sm"
          >
            <p className="flex justify-between gap-2">
              <span className="text-muted-foreground">Total</span>
              <b className="tabular-nums">{formatBRL(finalTotal)}</b>
            </p>
            <p className="flex justify-between gap-2">
              <span className="text-muted-foreground">Vale aplicado</span>
              <b className="tabular-nums">
                − {formatBRL(fromCents(voucherAppliedCents))}
              </b>
            </p>
            <p className="flex justify-between gap-2 border-t border-border pt-1.5">
              <span className="font-bold">Falta pagar</span>
              <b className="tabular-nums text-primary">
                {formatBRL(remainderTotal)}
              </b>
            </p>
            {paymentMethod === "dinheiro" && !splitMode && cashReceived && (
              <>
                <p className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Recebido</span>
                  <b className="tabular-nums">
                    {formatBRL(parseBRL(cashReceived))}
                  </b>
                </p>
                <p className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Troco</span>
                  <b className="tabular-nums">
                    {formatBRL(pdvFromCents(paymentCalc.changeCents))}
                  </b>
                </p>
              </>
            )}
          </div>
        )}

        {/* Grade 2x2 de formas de pagamento */}
        <div className="grid grid-cols-2 gap-3">
          {PDV_METHODS.map((m) => {
            const selected = paymentMethod === m.id;
            const Icon = m.icon;
            const methodBlocked = cashBlocked && m.id === "dinheiro";
            return (
              <button
                key={m.id}
                type="button"
                disabled={methodBlocked}
                onClick={() => setPaymentMethod(m.id)}
                aria-pressed={selected}
                aria-disabled={methodBlocked || undefined}
                title={methodBlocked ? cashReason : undefined}
                className={`flex min-h-[118px] flex-col items-center justify-center gap-3 rounded-2xl border-2 px-3 py-4 transition-colors ${
                  methodBlocked
                    ? "cursor-not-allowed border-border bg-muted/50 opacity-50"
                    : selected
                      ? "border-primary bg-card"
                      : "border-border bg-card active:bg-muted"
                }`}
              >
                <span
                  className={`flex h-12 w-12 items-center justify-center rounded-xl ${ICON_TILE[m.color] ?? "bg-muted text-muted-foreground"}`}
                >
                  <Icon size={28} strokeWidth={2} />
                </span>
                <span className={`text-sm font-extrabold ${selected && !methodBlocked ? "text-primary" : "text-foreground"}`}>{m.label}</span>
                {methodBlocked && (
                  <span className="text-xs font-bold leading-tight text-primary">
                    Bloqueado: gaveta acima do dobro do teto
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Item 1: motivo do bloqueio NO recebimento, no fluxo da
            tela (nunca overlay cobrindo o Confirmar no mobile). */}
        {cashBlocked && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-2xl border border-border border-l-4 border-l-primary bg-card px-4 py-3"
          >
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
            <p className="min-w-0 flex-1 text-sm font-bold leading-snug text-foreground">
              {cashReason}
              {splitHasCash
                ? " Esta venda dividida tem parte em dinheiro: troque essa parte para Pix ou cartão, ou faça a sangria antes."
                : ""}
            </p>
          </div>
        )}

        {/* Item 6: Pix manual explicado — o PDV nao gera QR nem chave;
            o cliente paga no Pix da loja e o operador confere. */}
        {isPixManual && (
          <p className="mt-4 rounded-2xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
            <strong className="text-foreground">Pix manual:</strong> o cliente paga
            no Pix da loja e você confere o recebimento no app do banco antes de
            concluir. O PDV não gera QR Code nem chave Pix, e não faz
            conciliação automática.
          </p>
        )}

        {isCartaoManual && (
          <p className="mt-4 rounded-2xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
            <strong className="text-foreground">Cartão manual:</strong> passe
            o cartão na maquininha da loja e confira a aprovação nela antes
            de concluir. O PDV só registra a venda — sem integração com a
            maquininha e sem conciliação automática.
          </p>
        )}

        <p className="mt-3 text-center text-xs text-muted-foreground">
          O cupom desta venda é não fiscal — o ItaSuper não emite nota
          fiscal nem NFC-e.
        </p>

        {/* ===== Dinheiro: quanto entregou + atalhos + troco ===== */}
        {isCash && (
          <div className="mt-4 rounded-2xl bg-muted/50 p-4">
            <div className="flex items-center gap-2">
              <Calculator size={18} className="text-muted-foreground" />
              <p className="text-sm font-bold text-foreground">Quanto o cliente entregou?</p>
            </div>

            {/* Chips de atalho */}
            <div className="mt-3 grid grid-cols-4 gap-2">
              {CASH_SHORTCUTS.map((v) => {
                const active = parseBRL(cashReceived) === v;
                return (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setCashReceived(String(v))}
                    className={`min-h-12 rounded-xl border-2 text-sm font-extrabold ${
                      active
                        ? "border-primary bg-card text-primary"
                        : "border-border bg-card text-foreground active:bg-muted"
                    }`}
                  >
                    R$ {v}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setCashReceived(String(pdvFromCents(paymentCalc.exactCents)))}
                className="min-h-12 rounded-xl border-2 border-border bg-card text-sm font-extrabold text-foreground active:bg-muted"
              >
                Exato
              </button>
            </div>

            {/* Campo de valor recebido */}
            <input
              type="text"
              inputMode="decimal"
              value={cashReceived}
              onChange={(e) => setCashReceived(e.target.value)}
              placeholder="0,00"
              aria-label="Valor recebido em dinheiro"
              className="mt-3 min-h-12 w-full rounded-xl border-2 border-border bg-card px-4 text-center text-xl font-extrabold text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
            />

            {/* Troco / Falta */}
            {trocoNegativo ? (
              <div className="mt-3 flex items-center justify-between rounded-xl bg-destructive/10 px-4 py-3">
                <div>
                  <p className="text-xs font-extrabold uppercase tracking-wide text-destructive">
                    Falta
                  </p>
                  <p className="text-xs font-medium text-destructive">
                    faltam {formatBRL(valorFaltante)} — o cliente deve completar
                  </p>
                </div>
                <p className="text-2xl font-extrabold text-destructive">
                  {formatBRL(valorFaltante)}
                </p>
              </div>
            ) : (
              <div className="mt-3 flex items-center justify-between rounded-xl bg-success/10 px-4 py-3">
                <div className="flex items-center gap-2">
                  <Wallet size={18} className="text-success" />
                  <div>
                    <p className="text-xs font-extrabold uppercase tracking-wide text-success">
                      Troco
                    </p>
                    <p className="text-xs font-medium text-success">
                      devolver ao cliente
                    </p>
                  </div>
                </div>
                <p className="text-2xl font-extrabold text-success">
                  {formatBRL(troco)}
                </p>
              </div>
            )}

            {/* Item 1 (resíduos 23h): recebido absurdo — alerta com a
                conta (total/recebido/troco) e confirmação extra. */}
            {cashReceivedTier !== "ok" && cashReceivedWarning && (
              <div
                role="alert"
                className="mt-3 space-y-3 rounded-xl border border-border border-l-4 border-l-primary bg-card px-4 py-3"
              >
                <p className="flex items-start gap-2.5 text-sm font-bold leading-snug text-foreground">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">{cashReceivedWarning}</span>
                </p>
                {cashReceivedTier !== "invalid" && (
                  <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 text-left">
                    <input
                      type="checkbox"
                      checked={cashReceivedConfirmed}
                      onChange={(e) =>
                        setCashReceivedConfirmed?.(e.target.checked)
                      }
                      className="h-5 w-5 shrink-0 accent-primary"
                    />
                    <span className="text-sm font-bold leading-snug text-foreground">
                      Conferi o valor recebido e o troco: confirmo o
                      recebimento assim
                      {cashReceivedTier === "manager"
                        ? " (um gerente autoriza com o PIN ao confirmar)"
                        : ""}
                    </span>
                  </label>
                )}
              </div>
            )}
          </div>
        )}


        {/* Item 1: vale-crédito no Receber — código manual ou leitor
            (câmera/QR/Code128, mesmo leitor do código de barras),
            consulta saldo/validade/loja/status, uso parcial/total e
            dividido com dinheiro/Pix/cartão pelo restante. */}
        <div className="mt-4 rounded-2xl border border-border bg-card p-4">
          <p className="flex items-center gap-2 text-sm font-bold text-foreground">
            <Ticket size={18} className="text-primary" />
            Vale-crédito
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Tem vale-troca? Informe o código: ele entra como pagamento
            (parcial ou total) e o restante pode ser dinheiro, Pix ou
            cartão. Vale não gera troco em dinheiro.
          </p>
          <div className="mt-3 flex min-w-0 gap-2">
            <input
              type="text"
              value={voucherCode}
              onChange={(e) => setVoucherCode?.(e.target.value.toUpperCase())}
              onKeyDown={(e) => { if (e.key === "Enter") onVoucherLookup?.(); }}
              placeholder="VALE-XXXXXXXX"
              aria-label="Código do vale-crédito"
              autoCapitalize="characters"
              className="min-h-12 min-w-0 flex-1 rounded-xl border-2 border-border bg-card px-3 text-sm font-extrabold uppercase text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
              data-pdv-no-hotkey
            />
            <button
              type="button"
              onClick={() => setVoucherScannerOpen(true)}
              className="flex min-h-12 shrink-0 items-center gap-1.5 rounded-xl border-2 border-border bg-card px-3 text-sm font-extrabold text-foreground active:bg-muted"
            >
              <ScanLine size={18} className="text-primary" />
              Ler
            </button>
            <button
              type="button"
              disabled={voucherLoading || !voucherCode.trim()}
              onClick={() => onVoucherLookup?.()}
              className="flex min-h-12 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-3 text-sm font-extrabold text-primary-foreground disabled:opacity-40"
            >
              {voucherLoading ? <Loader2 size={18} className="animate-spin" /> : <Search size={18} />}
              Consultar
            </button>
          </div>
          {voucherError && (
            <p role="alert" className="mt-3 rounded-xl border border-border border-l-4 border-l-primary bg-card px-3 py-2 text-sm font-bold text-foreground">
              {voucherError}
            </p>
          )}
          {voucherInfo && (
            <div className="mt-3 space-y-3 rounded-xl bg-muted/50 p-3">
              <div className="flex min-w-0 items-start justify-between gap-2">
                <div className="min-w-0 text-sm">
                  <p className="break-words font-extrabold text-foreground">
                    {voucherInfo.code}
                    {voucherInfo.storeName ? ` · ${voucherInfo.storeName}` : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Saldo {formatBRL(fromCents(voucherInfo.balanceCents))}
                    {" · "}
                    {voucherEffectiveStatus(voucherInfo) === "active" && "ativo"}
                    {voucherEffectiveStatus(voucherInfo) === "partially_redeemed" && "parcialmente usado"}
                    {voucherEffectiveStatus(voucherInfo) === "redeemed" && "já usado"}
                    {voucherEffectiveStatus(voucherInfo) === "expired" && "vencido"}
                    {voucherEffectiveStatus(voucherInfo) === "cancelled" && "cancelado"}
                    {voucherInfo.expiresAt
                      ? ` · vale até ${new Date(voucherInfo.expiresAt).toLocaleDateString("pt-BR")}`
                      : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onVoucherClear}
                  aria-label="Remover vale desta venda"
                  className="flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground"
                >
                  <X size={16} />
                </button>
              </div>
              {voucherBlock ? (
                <p role="alert" className="text-sm font-bold text-primary">{voucherBlock}</p>
              ) : (
                <>
                  <label className="block text-xs font-bold text-muted-foreground">
                    Quanto do vale entra nesta venda?
                    <input
                      type="text"
                      inputMode="decimal"
                      value={voucherAmountInput}
                      onChange={(e) => setVoucherAmountInput?.(e.target.value)}
                      aria-label="Valor do vale nesta venda"
                      className="mt-1 min-h-12 w-full rounded-xl border-2 border-border bg-card px-3 text-center text-xl font-extrabold text-foreground focus:border-primary focus:outline-none"
                      data-pdv-no-hotkey
                    />
                  </label>
                  <div className="space-y-1 text-sm">
                    <p className="flex justify-between gap-2">
                      <span className="text-muted-foreground">Vale nesta venda</span>
                      <b className="tabular-nums">{formatBRL(fromCents(voucherAppliedCents))}</b>
                    </p>
                    <p className="flex justify-between gap-2">
                      <span className="text-muted-foreground">Saldo que sobra no vale</span>
                      <b className="tabular-nums">{formatBRL(fromCents(Math.max(0, voucherInfo.balanceCents - voucherAppliedCents)))}</b>
                    </p>
                    <p className="flex justify-between gap-2 border-t border-border pt-1">
                      <span className="font-bold">Falta em dinheiro/Pix/cartão</span>
                      <b className="tabular-nums text-primary">{formatBRL(remainderTotal)}</b>
                    </p>
                  </div>
                  {voucherAppliedCents > voucherPinLimitCents && (
                    <p className="text-xs font-bold text-muted-foreground">
                      Acima de {formatBRL(fromCents(voucherPinLimitCents))} o resgate pede o PIN do gerente ao confirmar.
                    </p>
                  )}
                  {voucherCoversTotal && (
                    <p className="text-xs font-bold text-muted-foreground">
                      O vale fecha esta venda sozinho — não precisa escolher outra forma.
                    </p>
                  )}
                </>
              )}
              {onVoucherCancel && voucherEffectiveStatus(voucherInfo) !== "cancelled" && (
                <div className="border-t border-border pt-2">
                  {!voucherCancelOpen ? (
                    <button
                      type="button"
                      onClick={() => setVoucherCancelOpen(true)}
                      className="text-xs font-bold text-muted-foreground underline underline-offset-2"
                    >
                      Cancelar este vale (gerente)
                    </button>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs font-bold text-foreground">
                        Cancelar o vale {voucherInfo.code} — pede PIN do gerente e fica na Auditoria.
                      </p>
                      <input
                        type="password"
                        inputMode="numeric"
                        value={voucherCancelPin}
                        onChange={(e) => setVoucherCancelPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                        placeholder="PIN do gerente"
                        aria-label="PIN do gerente para cancelar o vale"
                        className="min-h-11 w-full rounded-xl border-2 border-border bg-card px-3 text-sm font-bold focus:border-primary focus:outline-none"
                        data-pdv-no-hotkey
                      />
                      <input
                        type="text"
                        value={voucherCancelReason}
                        onChange={(e) => setVoucherCancelReason(e.target.value.slice(0, 200))}
                        placeholder="Motivo do cancelamento"
                        aria-label="Motivo do cancelamento do vale"
                        className="min-h-11 w-full rounded-xl border-2 border-border bg-card px-3 text-sm focus:border-primary focus:outline-none"
                        data-pdv-no-hotkey
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => { setVoucherCancelOpen(false); setVoucherCancelPin(""); }}
                          className="min-h-11 flex-1 rounded-xl border-2 border-border bg-card text-sm font-extrabold"
                        >
                          Voltar
                        </button>
                        <button
                          type="button"
                          disabled={voucherLoading}
                          onClick={() => onVoucherCancel(voucherCancelPin, voucherCancelReason)}
                          className="min-h-11 flex-1 rounded-xl bg-primary text-sm font-extrabold text-primary-foreground disabled:opacity-40"
                        >
                          Cancelar vale
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {voucherScannerOpen && (
          <BarcodeScanner
            onClose={() => setVoucherScannerOpen(false)}
            onScan={(code) => {
              setVoucherScannerOpen(false);
              setVoucherCode?.(code.trim().toUpperCase());
              onVoucherLookup?.(code);
            }}
          />
        )}

        {/* ===== Toggle dividir pagamento + painel ===== */}
        <button
          type="button"
          onClick={() => setSplitMode(!splitMode)}
          role="switch"
          aria-checked={splitMode}
          className="mt-4 flex min-h-12 w-full items-center justify-between rounded-xl bg-muted/50 px-4"
        >
          <span className="flex items-center gap-2 text-sm font-bold text-foreground">
            <Split size={18} className="text-muted-foreground" />
            Dividir pagamento
          </span>
          <span
            className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors ${
              splitMode ? "bg-primary" : "bg-muted"
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                splitMode ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </span>
        </button>

        {!splitMode && (
          <p className="mt-2 text-xs text-muted-foreground">
            Dividir: por valor ou por pessoa. A soma das partes precisa fechar o total para confirmar.
          </p>
        )}

        {splitMode && (
          <div className="mt-3 space-y-3">
            <div className="rounded-2xl border border-border bg-card p-4 space-y-1.5">
              <p className="text-sm font-bold text-foreground">Como funciona a divisão</p>
              <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                <li>
                  <span className="font-bold text-foreground">Por valor:</span> cada parte é uma
                  forma de pagamento + um valor. Some as partes até fechar o total.
                </li>
                <li>
                  <span className="font-bold text-foreground">Por pessoa:</span> o total é repartido
                  em partes iguais; a última parte absorve os centavos que sobram. Depois, cada
                  pessoa pode trocar a forma de pagamento da sua parte.
                </li>
                <li>
                  <span className="font-bold text-foreground">O que falta:</span> aparece como
                  &ldquo;Falta receber&rdquo;. A venda só confirma quando a soma das partes fechar
                  o total — sem completar, o botão fica bloqueado.
                </li>
                <li>
                  <span className="font-bold text-foreground">Por item não existe:</span> os itens
                  continuam numa única venda — o que se divide é o valor a pagar, não a lista de itens.
                </li>
              </ul>
            </div>
            <PdvSplitPayment
              total={remainderTotal}
              payments={splitPayments}
              onChange={setSplitPayments}
              cashBlocked={cashBlocked}
            />
          </div>
        )}
      </div>

      {/* ===== CTA fixo no rodapé ===== */}
      <footer className="border-t border-border bg-card p-4">
        {cashSelectionBlocked && (
          <p className="mb-2 text-center text-xs font-bold leading-snug text-primary">
            {cashReason}
          </p>
        )}
        {!cashSelectionBlocked && cashReceivedFooterReason && (
          <p className="mb-2 text-center text-xs font-bold leading-snug text-primary">
            {cashReceivedFooterReason}
          </p>
        )}
        <button
          type="button"
          onClick={onConfirm}
          disabled={!canConfirm || loading}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-primary text-base font-extrabold text-primary-foreground transition-opacity disabled:opacity-40"
        >
          {loading && <Loader2 size={20} className="animate-spin" />}
          Confirmar recebimento
        </button>
      </footer>
    </div>
  );
};

