import { useState } from "react";
import {
  X, RotateCcw, ShoppingCart, Tag, ChevronDown, Loader2, Send, Minus, Plus,
} from "lucide-react";
import { toast } from "sonner";
import { formatBRL } from "@/lib/utils";
import { plural } from "@/lib/plural";
import type { CartItem, SaleSnapshot } from "@/pages/pdv/types";
import { PdvTableSelector } from "./PdvTableSelector";
import { cancelEmptyTab } from "@/pages/pdv/state/usePdvTables";
import { clearSaleWithUndo } from "@/pages/pdv/clearSaleWithUndo";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { logPdvAuditEvent, terminalExecutorName } from "@/pages/pdv/auditLog";
import { apparelVariantFromLine, apparelVariantLabel, apparelColorDot } from "@/pages/pdv/apparel/apparelVariant";
import {
  DEFAULT_DISCOUNT_MANAGER_LIMIT_PCT,
  formatDiscountLimitPct,
} from "@/pages/pdv/state/pdvDiscountLimit";
import {
  EMPTY_DISCOUNT_REASON,
  discountReasonAuditText,
  isDiscountReasonValid,
  type PdvDiscountReason,
} from "@/pages/pdv/state/pdvDiscountReason";
import { PdvReasonPicker } from "./PdvReasonPicker";

/**
 * TELA 6 — Carrinho do PDV no /admin-teste (cópia de PdvCartSection).
 * Mesma lógica, mesmos rótulos, mesmos cálculos. Só muda a hierarquia:
 * 1) UM primário por tela: "Receber R$ X" é cheio (primário) também no
 *    modo comanda, e "Enviar à comanda" vira ação secundária vazada
 *    (nunca âmbar cheio competindo com o primário) — e o primário vem
 *    primeiro na ordem visual. Altura única h-12 (canon Tela 1).
 * 2) O limite de desconto é avisado ANTES do PIN: o campo mostra, sempre
 *    visível, acima de quantos % o sistema pede o PIN do gerente
 *    (limite da loja, fonte única em pdvDiscountLimit.ts).
 * 3) Tipografia nos papéis da Tela 1 (sem micro-texto 10/11px) e valores
 *    em pdv-mono (mantido). Desconto em text-success (token), não emerald.
 * O carrinho em si já é um só componente; a unificação desktop/mobile
 * vive no PdvPageTeste, que define esta seção uma única vez e a usa
 * nos dois ramos (antes, a lista de props era duplicada no PdvPage).
 * QA 30/12: item 4 (+/− por linha, − atrás do gate do gerente),
 * item 5 (cancelar o gate de desconto restaura o desconto anterior)
 * e item 7 (plural de totalItems via @/lib/plural).
 */

/** Desconto como estado completo (valor digitado + tipo). */
export interface PdvDiscountState {
  input: string;
  type: "R$" | "%";
}

/**
 * O desconto candidato passa do limite sem PIN? Nos DOIS modos: em R$,
 * converte para % do subtotal e compara com o mesmo limite (desconto
 * alto em R$ não burla a autorização). Puro, para teste focado.
 */
export function discountExceedsManagerLimit(
  candidate: PdvDiscountState,
  subtotal: number,
  limitPct: number,
): boolean {
  const v = parseFloat(candidate.input.replace(",", "."));
  if (isNaN(v)) return false;
  const pct = candidate.type === "%" ? v : subtotal > 0 ? (v / subtotal) * 100 : 0;
  return pct > limitPct + 1e-9;
}

interface Props {
  cart: CartItem[];
  storeId?: string | null;
  tableId: string;
  setTableId: (v: string) => void;
  selectedTable: { id: string; label: string } | null;
  setSelectedTable: (v: { id: string; label: string } | null) => void;
  selectedTabId: string | null;
  setSelectedTabId: (v: string | null) => void;
  onSendToTab?: () => void;
  totalItems: number;
  clearSale: () => void;
  restoreCart?: (snapshot: SaleSnapshot) => void;
  subtotal: number;
  discountAmount: number;
  finalTotal: number;
  showDiscount: boolean;
  setShowDiscount: (v: boolean | ((p: boolean) => boolean)) => void;
  discountType: "R$" | "%";
  setDiscountType: (v: "R$" | "%") => void;
  discountInput: string;
  setDiscountInput: (v: string) => void;
  /** Motivo do desconto (P0 PR2): obrigatório com desconto > 0. */
  discountReason: PdvDiscountReason;
  setDiscountReason: (v: PdvDiscountReason) => void;
  /** Recebe o índice da linha (permite remover linhas diferentes do mesmo produto). */
  removeItem: (index: number) => void;
  /**
   * Item 4 (QA 30/12): +1 na linha `index`. Livre — sem gate nem
   * auditoria neste componente; estoque/limites são decisão do pai
   * dentro do handler (recusar = não mudar o carrinho; aqui não há
   * otimismo, a quantidade exibida vem sempre da prop `cart`).
   * Ausente = botão "+" não aparece (sem fallback interno: este
   * componente não tem setCart). Linha por peso nunca mostra +/−.
   */
  onIncItem?: (index: number) => void;
  /**
   * Item 4: −1 na linha `index`, chamado SOMENTE depois do gate do
   * gerente deste componente (gatePurpose "dec", auditando a linha);
   * cancelar o gate mantém a linha intacta. Na última unidade o
   * handler do pai (decItemAt) remove a linha. Ausente = botão "−"
   * não aparece. Exige `storeId` (como remover/limpar/desconto: sem
   * ele o diálogo do gate não abre).
   */
  onDecItem?: (index: number) => void;
  loading: boolean;
  orderDone: boolean;
  mobileScroll?: boolean;
  /** Vai para a tela de pagamento (fluxo: carrinho → pagamento). */
  onGoToPayment: () => void;
  /** PIN do gerente que autorizou desconto acima do limite — servidor reverifica. */
  /** Limite de desconto sem PIN da loja (%) — fonte única (item 2). */
  discountLimitPct?: number;
  /** Aba do gerente: desconto acima do limite pede PIN (padrão sim). */
  discountPinEnabled?: boolean;
  onDiscountManagerPin?: (pin: string | null) => void;
  /** Item 6: varejo Somente PDV nao tem mesas/comandas (restaurante). */
  isPdvOnlyStore?: boolean;
  /** Item 6: operador da venda, visivel no cabecalho do carrinho. */
  operatorName?: string | null;
  /** Operador ativo — autoria dos eventos de auditoria (item 2). */
  currentOperator?: { id: string; name: string } | null;
  sessionId?: string | null;
}

export const PdvCartSectionTeste = ({
  cart, storeId, tableId, setTableId,
  selectedTable, setSelectedTable, selectedTabId, setSelectedTabId, onSendToTab,
  totalItems, clearSale, restoreCart,
  subtotal, discountAmount, finalTotal,
  showDiscount, setShowDiscount, discountType, setDiscountType,
  discountInput, setDiscountInput, discountReason, setDiscountReason,
  removeItem, onIncItem, onDecItem, loading, orderDone,
  mobileScroll = false,
  onGoToPayment,
  onDiscountManagerPin,
  isPdvOnlyStore = false,
  operatorName,
  currentOperator,
  sessionId,
  discountLimitPct = DEFAULT_DISCOUNT_MANAGER_LIMIT_PCT,
  discountPinEnabled = true,
}: Props) => {
  // Proteção de desconto: acima do limite da loja exige PIN do gerente
  const discountLimitLabel = formatDiscountLimitPct(discountLimitPct);
  const [showManagerGate, setShowManagerGate] = useState(false);
  // Item 5 (QA 30/12): pendente e snapshot são estado completo
  // (input + tipo). O snapshot é o desconto anterior à abertura do
  // gate — cancelar restaura ele inteiro, aprovar aplica o pendente.
  // Antes, cancelar deixava o campo limpo e o desconto anterior sumia.
  const [pendingDiscount, setPendingDiscount] = useState<PdvDiscountState | null>(null);
  const [discountSnapshot, setDiscountSnapshot] = useState<PdvDiscountState | null>(null);
  // Motivo anterior ao gate (cancelar restaura desconto + motivo).
  const [discountReasonSnapshot, setDiscountReasonSnapshot] =
    useState<PdvDiscountReason | null>(null);
  // Motivo do remover/diminuir/limpar (P0 PR2): PIN segue sempre.
  const [removalReason, setRemovalReason] =
    useState<PdvDiscountReason>(EMPTY_DISCOUNT_REASON);

  // Limpar a venda, remover item e diminuir quantidade (item 4)
  // também exigem PIN do gerente
  const [gatePurpose, setGatePurpose] = useState<"clear" | "remove" | "dec" | null>(null);
  const [pendingRemoveIndex, setPendingRemoveIndex] = useState<number | null>(null);
  const [pendingDecIndex, setPendingDecIndex] = useState<number | null>(null);

  // Abre o gate guardando o desconto anterior (snapshot) e o candidato
  // (pendente); limpa o campo para não deixar desconto parcial
  // aplicado atrás do modal.
  const openDiscountGate = (candidate: PdvDiscountState) => {
    setDiscountSnapshot({ input: discountInput, type: discountType });
    setDiscountReasonSnapshot(discountReason);
    setPendingDiscount(candidate);
    setDiscountInput("");
    setShowManagerGate(true);
  };

  const handleDiscountChange = (raw: string) => {
    const clean = raw.replace(/[^\d,]/g, "");
    const candidate: PdvDiscountState = { input: clean, type: discountType };
    if (discountPinEnabled && discountExceedsManagerLimit(candidate, subtotal, discountLimitPct)) {
      openDiscountGate(candidate);
      return;
    }
    setDiscountInput(clean);
  };

  // Trocar R$ ↔ % com valor já digitado também passa pelo limite:
  // 50 (R$) virando 50% não pode aplicar sem PIN. Snapshot = estado
  // anterior à troca; cancelar volta input + tipo anteriores.
  const handleDiscountTypeChange = (next: "R$" | "%") => {
    if (next === discountType) return;
    const candidate: PdvDiscountState = { input: discountInput, type: next };
    if (discountPinEnabled && discountExceedsManagerLimit(candidate, subtotal, discountLimitPct)) {
      openDiscountGate(candidate);
      return;
    }
    setDiscountType(next);
  };

  const handleManagerApproved = (mgr: { id: string; name: string }, pin?: string) => {
    if (pendingDiscount !== null) {
      // Item 5: aprovar aplica o pendente inteiro (input + tipo).
      setDiscountType(pendingDiscount.type);
      setDiscountInput(pendingDiscount.input);
      onDiscountManagerPin?.(pin ?? null);
      // P0 PR2: o evento do desconto é gravado pelo SERVIDOR na mesma
      // transação da venda (motivo + executou × autorizou); o front
      // não grava mais autorização solta sem referência da venda.
      void mgr;
      toast.success("Desconto autorizado pelo gerente");
    }
    setPendingDiscount(null);
    setDiscountSnapshot(null);
    setDiscountReasonSnapshot(null);
    setShowManagerGate(false);
  };

  const handleManagerClosed = () => {
    // Item 5: cancelar restaura o desconto anterior ao gate
    // (input + tipo) — nada do candidato fica aplicado.
    if (discountSnapshot !== null) {
      setDiscountType(discountSnapshot.type);
      setDiscountInput(discountSnapshot.input);
    }
    if (discountReasonSnapshot !== null) {
      setDiscountReason(discountReasonSnapshot);
    }
    setPendingDiscount(null);
    setDiscountSnapshot(null);
    setDiscountReasonSnapshot(null);
    setShowManagerGate(false);
    toast.info(`Desconto acima de ${discountLimitLabel} precisa de autorização do gerente`);
  };

  const inTabMode = !!selectedTabId && !isPdvOnlyStore;
  const cartEmpty = cart.length === 0;
  const ctaDisabled = cartEmpty || loading || orderDone;

  // P0 PR2: sem motivo não vai ao pagamento — abre a seção do
  // desconto para escolher na hora.
  const handleGoToPaymentGuarded = () => {
    if (discountAmount > 0 && !isDiscountReasonValid(discountReason)) {
      setShowDiscount(true);
      toast.error("Escolha o motivo do desconto para continuar.");
      return;
    }
    onGoToPayment();
  };

  const handleClearSale = () => {
    // Limpar a venda inteira exige autorização do gerente.
    setRemovalReason(EMPTY_DISCOUNT_REASON);
    setGatePurpose("clear");
  };

  const executeClearSale = async () => {
    // F1 (2c): gesto compartilhado com o ESC — cancela a comanda vazia (N2),
    // monta o snapshot do "Desfazer", limpa e mostra o toast (10 s).
    await clearSaleWithUndo({
      cart, tableId, selectedTable, selectedTabId,
      discountType, discountInput,
      discountReasonCategory: discountReason.category,
      discountReasonText: discountReason.text,
      cancelEmptyTab, clearSale, restoreCart,
    });
  };

  return (
  <div className={mobileScroll ? "flex flex-col min-h-0 overflow-visible" : "flex flex-col h-full min-h-0 overflow-hidden"}>
    {/* Cabeçalho */}
    <div className={`px-3 pt-2.5 pb-2 border-b shrink-0 transition-colors ${inTabMode ? "border-primary/40" : "border-border"}`}>
      <div className="flex items-center justify-between gap-2">
        {isPdvOnlyStore ? (
          // Item 6: sem seletor de mesa/comanda no varejo — e sem as
          // 2 queries + realtime de mesas que ele disparava a cada abertura.
          <span className="text-xs font-bold text-foreground truncate min-w-0" title={operatorName ? `Venda no caixa · Operador: ${operatorName}` : "Venda no caixa"}>
            Venda no caixa{operatorName ? ` · Operador: ${operatorName}` : ""}
          </span>
        ) : (
          <PdvTableSelector
            storeId={storeId}
            tableId={tableId}
            setTableId={setTableId}
            selectedTable={selectedTable}
            setSelectedTable={setSelectedTable}
            selectedTabId={selectedTabId}
            setSelectedTabId={setSelectedTabId}
          />
        )}
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-xs text-muted-foreground whitespace-nowrap">{plural(totalItems, "item", "itens")}</span>
          {/* 2a: o botão aparece também com a venda vazia quando há comanda
              selecionada — sem ele, a mesa ocupada só pela seleção ficava presa. */}
          {(!cartEmpty || selectedTabId) && (
            <button onClick={handleClearSale} aria-label="Limpar venda" title="Limpar venda (ESC)"
              className="min-w-11 min-h-11 flex items-center justify-center rounded-lg hover:bg-muted transition-colors">
              <RotateCcw className="h-4 w-4 text-muted-foreground" />
            </button>
          )}
        </div>
      </div>
      {inTabMode && (
        <p className="text-xs text-primary mt-1.5 font-semibold">
          Modo comanda — itens serão acumulados sem cobrar.
        </p>
      )}
    </div>

    {/* Itens */}
    <div className={mobileScroll ? "p-2 space-y-1" : "flex-1 overflow-y-auto p-2 space-y-1 min-h-0"}>
      {cartEmpty ? (
        <div className="flex flex-col items-center justify-center h-full gap-2 py-8">
          <div className="w-14 h-14 rounded-2xl bg-muted/40 flex items-center justify-center">
            <ShoppingCart className="h-6 w-6 text-muted-foreground/40" />
          </div>
          <p className="text-xs text-muted-foreground">Selecione os produtos</p>
        </div>
      ) : cart.map((item, idx) => {
        // Item 4 (QA 30/12): − qtd + por linha. Peso nunca tem
        // stepper (cada pesagem é uma linha); sem handler do pai o
        // botão correspondente não aparece e o selo de quantidade
        // continua como antes.
        const isWeightItem = !!item.metadata?.weight_grams;
        const showStepper = !isWeightItem && (!!onIncItem || !!onDecItem);
        return (
        <div key={`${item.id}__${(item.addons||[]).map(a=>a.name).join(",")}__${item.metadata?.weight_grams ?? ""}__${idx}`} className="px-2.5 py-2 rounded-xl hover:bg-muted/30 group transition-colors">
          <div className="flex items-center gap-2">
            {!showStepper && (
              <div className="w-7 h-7 rounded-lg bg-muted flex items-center justify-center shrink-0">
                <span className="text-xs font-black text-primary">
                  {isWeightItem
                    ? `${item.metadata?.weight_grams}g`
                    : item.quantity}
                </span>
              </div>
            )}
            <div className="flex-1 min-w-0">
              {/* Item 4 (boutique 20/12): nome quebra em vez de truncar
                  e a variante (tamanho/cor/SKU) tem linha própria —
                  o operador sabe exatamente qual peça está vendendo. */}
              <p className="text-xs font-semibold text-foreground break-words">{item.name}</p>
              {(() => {
                const variant = apparelVariantFromLine(item as any);
                const label = apparelVariantLabel(variant);
                if (!label) return null;
                return (
                  <p className="mt-0.5 flex flex-wrap items-center gap-1 text-xs font-bold text-foreground">
                    {variant?.color && (
                      <span
                        aria-hidden
                        className="inline-block h-3 w-3 shrink-0 rounded-full border border-border"
                        style={{ backgroundColor: apparelColorDot(variant.color) }}
                      />
                    )}
                    <span className="break-words">{label}</span>
                  </p>
                );
              })()}
              {item.metadata?.weight_grams && item.metadata?.price_per_kg ? (
                <p className="text-xs text-muted-foreground truncate">
                  {item.metadata.weight_grams} g × {formatBRL(Number(item.metadata.price_per_kg))}/kg
                </p>
              ) : null}
              {item.addons && item.addons.length > 0 && (
                <p className="text-xs text-muted-foreground truncate">
                  {item.addons.map(a => a.name).join(", ")}
                </p>
              )}
              {item.observations && !item.metadata?.weight_grams && (
                <p className="text-xs text-muted-foreground italic truncate">"{item.observations}"</p>
              )}
            </div>
            {showStepper && (
              <div className="flex items-center shrink-0">
                {onDecItem && (
                  <button
                    onClick={() => { setRemovalReason(EMPTY_DISCOUNT_REASON); setPendingDecIndex(idx); setGatePurpose("dec"); }}
                    disabled={loading || orderDone}
                    aria-label={`Diminuir quantidade de ${item.name}`}
                    title="Diminuir quantidade (pede PIN do gerente)"
                    className="min-w-11 min-h-11 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors disabled:opacity-50"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                )}
                <span className="min-w-6 text-center text-xs font-black text-foreground pdv-mono">{item.quantity}</span>
                {onIncItem && (
                  <button
                    onClick={() => onIncItem(idx)}
                    disabled={loading || orderDone}
                    aria-label={`Aumentar quantidade de ${item.name}`}
                    title="Aumentar quantidade"
                    className="min-w-11 min-h-11 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                )}
              </div>
            )}
            <p className="text-xs font-black text-foreground shrink-0 pdv-mono">{formatBRL(item.price * item.quantity)}</p>
            {/* removeItem(idx) — índice da linha, não do produto */}
            <button onClick={() => { setRemovalReason(EMPTY_DISCOUNT_REASON); setPendingRemoveIndex(idx); setGatePurpose("remove"); }} aria-label="Remover item"
              className="min-w-11 min-h-11 flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg transition-colors shrink-0">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
        );
      })}
    </div>

    {/* Rodapé: desconto, totais e ação */}
    <div className="border-t border-border shrink-0 bg-card">
      {/* Desconto */}
      <div className="px-3 pt-2.5">
        <button onClick={() => setShowDiscount(!showDiscount)}
          title="Desconto (F3)"
          className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors w-full">
          <Tag className="h-3 w-3" />
          {discountAmount > 0
            ? <span className="text-success font-bold">Desconto: −{formatBRL(discountAmount)}</span>
            : <span>Desconto</span>}
          <kbd className="ml-1 px-1.5 py-0.5 rounded bg-muted text-xs font-black text-muted-foreground">F3</kbd>
          <ChevronDown className={`h-3 w-3 ml-auto transition-transform ${showDiscount ? "rotate-180" : ""}`} />
        </button>
        <p className="mt-1 text-xs text-foreground">
          Acima de {discountLimitLabel} de desconto, o sistema pede o PIN do gerente antes de aplicar.
        </p>
        {showDiscount && (
          <div className="mt-2 rounded-xl border border-border bg-muted px-2.5 py-2">
            <p className="text-xs font-bold text-foreground">
              Acima de {discountLimitLabel}, o PIN do gerente será pedido
            </p>
            <p className="text-xs text-muted-foreground">
              Vale para desconto em % e em R$ — em R$, o valor é convertido para % do subtotal antes de comparar com o limite.
            </p>
          </div>
        )}
        {showDiscount && (
          <div className="mt-2 flex items-center gap-1.5">
            <div className="flex rounded-lg overflow-hidden border border-border shrink-0">
              <button onClick={() => handleDiscountTypeChange("R$")} className={`px-2.5 py-1.5 text-xs font-bold transition-colors ${discountType === "R$" ? "bg-primary text-primary-foreground" : "bg-muted/50 text-muted-foreground"}`}>R$</button>
              <button onClick={() => handleDiscountTypeChange("%")} className={`px-2.5 py-1.5 text-xs font-bold transition-colors ${discountType === "%" ? "bg-primary text-primary-foreground" : "bg-muted/50 text-muted-foreground"}`}>%</button>
            </div>
            <input type="text" inputMode="decimal"
              placeholder={discountType === "%" ? "10" : "5,00"}
              value={discountInput} onChange={(e) => handleDiscountChange(e.target.value)}
              className="flex-1 px-2.5 py-1.5 bg-muted/40 rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-primary/30 border border-border/50" />
          </div>
        )}
        {showDiscount && discountAmount > 0 && (
          <div className="mt-2">
            <PdvReasonPicker value={discountReason} onChange={setDiscountReason} />
          </div>
        )}
      </div>

      {/* Totais */}
      <div className="px-3 pt-2 pb-1 space-y-0.5">
        <div className="flex justify-between text-xs">
          <span className="text-muted-foreground">Subtotal</span>
          <span className="font-semibold pdv-mono">{formatBRL(subtotal)}</span>
        </div>
        {discountAmount > 0 && (
          <div className="flex justify-between text-xs">
            <span className="text-success">Desconto</span>
            <span className="font-bold text-success pdv-mono">−{formatBRL(discountAmount)}</span>
          </div>
        )}
        <div className="flex justify-between items-baseline pt-1 border-t border-border/40">
          <span className="text-sm font-extrabold">Total</span>
          <span className="text-2xl font-extrabold text-primary pdv-mono">{formatBRL(finalTotal)}</span>
        </div>
      </div>

      {/* Ações */}
      <div className="px-3 pb-3 pt-1 space-y-1.5">
        {inTabMode ? (
          <>
            <button
              onClick={handleGoToPaymentGuarded}
              disabled={ctaDisabled}
              className="w-full h-12 bg-primary text-primary-foreground font-extrabold text-base rounded-2xl flex items-center justify-center gap-2 active:scale-[0.98] transition-all shadow-lg shadow-primary/25 disabled:opacity-50"
            >
              {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> Aguarde...</>
                : <>Receber {formatBRL(finalTotal)}</>}
            </button>
            <button
              onClick={onSendToTab}
              disabled={ctaDisabled}
              className="w-full h-12 border border-border bg-card text-foreground font-bold text-sm rounded-2xl flex items-center justify-center gap-2 active:scale-[0.98] transition-all disabled:opacity-50"
            >
              {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> Enviando...</>
                : <><Send className="h-4 w-4" /> Enviar {plural(totalItems, "item", "itens")} à comanda</>}
            </button>
          </>
        ) : (
          <button
            onClick={handleGoToPaymentGuarded}
            disabled={ctaDisabled}
            className="w-full h-12 bg-primary text-primary-foreground font-extrabold text-base rounded-2xl flex items-center justify-center gap-2 active:scale-[0.98] transition-all shadow-lg shadow-primary/25 disabled:opacity-50"
          >
            {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> Aguarde...</>
              : <>Receber {formatBRL(finalTotal)}</>}
          </button>
        )}
      </div>
    </div>

    {/* Autorização do gerente para desconto alto */}
    {showManagerGate && storeId && (
      <PdvOperatorLoginDialog
        open={showManagerGate}
        storeId={storeId}
        onClose={handleManagerClosed}
        onLogin={handleManagerApproved}
        requiredRole="gerente"
        title="Autorização do gerente"
        extraContent={
          <PdvReasonPicker value={discountReason} onChange={setDiscountReason} />
        }
        confirmBlocked={!isDiscountReasonValid(discountReason)}
      />
    )}

    {/* Autorização do gerente para limpar a venda / remover item /
        diminuir quantidade (item 4). Cancelar mantém tudo intacto:
        a mutação só acontece no onLogin aprovado. */}
    {gatePurpose !== null && storeId && (
      <PdvOperatorLoginDialog
        open
        storeId={storeId}
        onClose={() => { setGatePurpose(null); setPendingRemoveIndex(null); setPendingDecIndex(null); }}
        onLogin={(mgr) => {
          // Item 2: limpar venda / remover item autorizados na auditoria.
          // Item 4: diminuir quantidade audita a linha (antes → depois),
          // mesmo eventType do "−" do catálogo ("remover_item").
          if (storeId) {
            const removed = gatePurpose === "remove" && pendingRemoveIndex !== null
              ? cart[pendingRemoveIndex] : null;
            const decreased = gatePurpose === "dec" && pendingDecIndex !== null
              ? cart[pendingDecIndex] : null;
            const decreasedDetail = decreased
              ? [
                  `Quantidade diminuída pelo botão "-": ${decreased.quantity}x ${decreased.name} → ${decreased.quantity - 1}x`,
                  apparelVariantLabel(apparelVariantFromLine(decreased as any)),
                  decreased.addons && decreased.addons.length > 0
                    ? decreased.addons.map((a) => a.name).join(", ")
                    : null,
                  decreased.observations ? `"${decreased.observations}"` : null,
                  decreased.quantity <= 1 ? "(linha removida)" : null,
                ].filter(Boolean).join(" · ")
              : null;
            void logPdvAuditEvent({
              storeId,
              eventType: gatePurpose === "clear" ? "limpar_venda" : "remover_item",
              operatorId: currentOperator?.id ?? null,
              // Executor = terminal (Dono da loja sem operador
              // selecionado); autorizador = gerente do PIN. Sem o
              // nome explícito o servidor caía em quem abriu o
              // turno e o gerente virava executor (30/12/2026).
              operatorName: terminalExecutorName(currentOperator, operatorName),
              authorizedById: mgr.id,
              authorizedByName: mgr.name,
              amount: removed
                ? removed.price * removed.quantity
                : decreased
                  ? decreased.price
                  : subtotal,
              detail: removed
                ? `${removed.quantity}x ${removed.name}`
                : decreasedDetail ?? `Venda com ${cart.length} item(ns) limpa`,
              reason: discountReasonAuditText(removalReason),
              sessionId: sessionId ?? null,
            });
          }
          if (gatePurpose === "clear") executeClearSale();
          else if (gatePurpose === "remove" && pendingRemoveIndex !== null) removeItem(pendingRemoveIndex);
          else if (gatePurpose === "dec" && pendingDecIndex !== null) onDecItem?.(pendingDecIndex);
          setGatePurpose(null);
          setPendingRemoveIndex(null);
          setPendingDecIndex(null);
        }}
        requiredRole="gerente"
        title="Autorização do gerente"
        extraContent={
          <PdvReasonPicker
            value={removalReason}
            onChange={setRemovalReason}
            label={
              gatePurpose === "clear"
                ? "Motivo para limpar a venda"
                : "Motivo para remover o item"
            }
          />
        }
        confirmBlocked={!isDiscountReasonValid(removalReason)}
      />
    )}
  </div>
  );
};

