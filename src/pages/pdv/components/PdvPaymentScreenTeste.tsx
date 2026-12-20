import { AlertTriangle, ArrowLeft, Calculator, Loader2, Split, Wallet } from "lucide-react";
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
}: PdvPaymentScreenProps) => {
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
                onClick={() => setCashReceived(String(finalTotal))}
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
                    o cliente deve completar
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
              total={finalTotal}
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

