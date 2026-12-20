// Estoque filtrado por segmento + delta de ajuste (resíduos boutique
// 20/12/2026, itens 3, 4 e 6) — helpers puros, sem React/Supabase.
//
// Causa do resíduo do item 3: a venda já isolava por segmento
// (productSellableInSegment), mas o Estoque listava TODOS os produtos
// da loja e somava tudo nos KPIs — em boutique, Arroz/X-Burger
// (simples guardados) apareciam e entravam em total/valor/alerta.
// Aqui mora a regra única que o Estoque passa a usar, espelhando a
// venda: boutique = só modelo com grade (variant_model); segmento
// comum = só simples. O resto é GUARDADO: continua existindo
// (histórico/conversão), aparece só na aba explícita "Guardados",
// somente leitura, e nunca soma em total/valor/alerta nem vende.
//
// Insumo (metadata.is_ingredient) é item de ficha técnica de comida:
// em boutique ele é guardado (não é modelo nem simples vendável);
// no segmento comum segue como sempre foi (seção própria).

import {
  pdvProductType,
  productSellableInSegment,
  type PdvProductType,
} from "@/pages/pdv/apparel/apparelVariant";

export interface StockSegmentItemLike {
  product_id: string;
  /** Coluna pdv_product_type quando a migration já foi aplicada. */
  pdv_product_type?: string | null;
  metadata?: Record<string, unknown> | null;
  is_ingredient?: boolean;
}

/** Tipo do item de estoque — mesma derivação da venda. */
export function stockItemType(
  item: StockSegmentItemLike,
  variantProductIds: ReadonlySet<string> | null,
): PdvProductType {
  return pdvProductType({
    pdv_product_type: item.pdv_product_type,
    metadata: item.metadata,
    hasVariants: variantProductIds
      ? variantProductIds.has(item.product_id)
      : null,
  });
}

/**
 * O item pertence ao estoque do segmento atual?
 * - boutique: só variant_model (insumo/simples = guardado);
 * - comum: só simple (modelo com grade = guardado; insumo fica,
 *   é estoque de ficha técnica do segmento de comida/varejo).
 */
export function stockItemInSegment(
  item: StockSegmentItemLike,
  isApparel: boolean,
  variantProductIds: ReadonlySet<string> | null,
): boolean {
  if (item.is_ingredient) return !isApparel;
  return productSellableInSegment(stockItemType(item, variantProductIds), isApparel);
}

export interface StockPartition<T> {
  /** Estoque do segmento atual — único conjunto que soma/alerta. */
  current: T[];
  /** Outro segmento — aba separada, somente leitura, fora dos totais. */
  guarded: T[];
}

export function partitionStockBySegment<T extends StockSegmentItemLike>(
  items: readonly T[],
  isApparel: boolean,
  variantProductIds: ReadonlySet<string> | null,
): StockPartition<T> {
  const current: T[] = [];
  const guarded: T[] = [];
  for (const item of items) {
    (stockItemInSegment(item, isApparel, variantProductIds) ? current : guarded).push(item);
  }
  return { current, guarded };
}

/**
 * Variantes só são estoque atual em boutique. No segmento comum a
 * grade inteira é guardada (leitura), fora de total/valor/alerta.
 */
export function partitionVariantsBySegment<V>(
  variants: readonly V[],
  isApparel: boolean,
): StockPartition<V> {
  return isApparel
    ? { current: [...variants], guarded: [] }
    : { current: [], guarded: [...variants] };
}

/**
 * Alerta de estoque baixo (RPC get_low_stock_products) recortado ao
 * conjunto atual: guardado não alerta nem soma no KPI, mesmo que a
 * RPC devolva a loja inteira.
 */
export function filterLowStockToCurrent<L extends { product_id: string }>(
  lowStock: readonly L[],
  currentProductIds: ReadonlySet<string>,
): L[] {
  return lowStock.filter((row) => currentProductIds.has(row.product_id));
}

// ── Delta de ajuste (item 4) ────────────────────────────────────────
// Sintoma: histórico mostrava "+-2"/"+-1" — o sinal era montado como
// "+" fixo + número já negativo. Regra única: um sinal só, derivado
// do delta assinado: -2 un / +1 un / 0 un. Nunca "+-" nem "--".

const fmtQty = (n: number): string =>
  n.toLocaleString("pt-BR", { maximumFractionDigits: 3 });

export function formatStockDelta(
  delta: number | null | undefined,
  unit: string = "un",
): string {
  const value = Number(delta);
  if (delta == null || !Number.isFinite(value)) return `0 ${unit}`;
  if (value > 0) return `+${fmtQty(value)} ${unit}`;
  if (value < 0) return `-${fmtQty(Math.abs(value))} ${unit}`;
  return `0 ${unit}`;
}

export interface StockMovementLike {
  type?: string | null;
  quantity?: number | string | null;
  delta?: number | string | null;
  balance_after?: number | string | null;
  before_qty?: number | string | null;
  after_qty?: number | string | null;
}

/**
 * Delta assinado de um movimento, de qualquer fonte que exista:
 * 1. delta gravado (ledger de variante: stock_movements.delta);
 * 2. antes/depois gravados (after - before);
 * 3. tipo + quantidade (product_stock_movements: quantity é módulo;
 *    in/return entram, out/loss/sale saem, adjust é o saldo alvo —
 *    sem antes, não inventa delta: devolve null).
 */
export function stockMovementDelta(
  movement: StockMovementLike,
): number | null {
  if (movement.delta != null && Number.isFinite(Number(movement.delta))) {
    return Number(movement.delta);
  }
  const before =
    movement.before_qty != null ? Number(movement.before_qty) : NaN;
  const after =
    movement.after_qty != null
      ? Number(movement.after_qty)
      : movement.balance_after != null
        ? Number(movement.balance_after)
        : NaN;
  if (Number.isFinite(before) && Number.isFinite(after)) {
    return after - before;
  }
  const qty = Math.abs(Number(movement.quantity));
  if (!Number.isFinite(qty)) return null;
  switch ((movement.type || "").toLowerCase()) {
    case "in":
    case "return":
    case "entry":
      return qty;
    case "out":
    case "loss":
    case "sale":
      return -qty;
    default:
      return null;
  }
}

/** Rótulo do movimento já com delta formatado e saldo, sem "+-". */
export function formatStockMovement(
  movement: StockMovementLike,
  unit: string = "un",
): string {
  const delta = stockMovementDelta(movement);
  const after =
    movement.after_qty != null
      ? Number(movement.after_qty)
      : movement.balance_after != null
        ? Number(movement.balance_after)
        : NaN;
  const saldo = Number.isFinite(after) ? ` · saldo ${fmtQty(after)} ${unit}` : "";
  if (delta == null) {
    // Ajuste legado sem antes: mostra o saldo alvo, sem sinal inventado.
    return Number.isFinite(after)
      ? `saldo definido em ${fmtQty(after)} ${unit}`
      : `0 ${unit}`;
  }
  const before =
    movement.before_qty != null ? Number(movement.before_qty) : NaN;
  const antesDepois =
    Number.isFinite(before) && Number.isFinite(after)
      ? ` (${fmtQty(before)} → ${fmtQty(after)} ${unit})`
      : saldo;
  return `${formatStockDelta(delta, unit)}${antesDepois}`;
}

// ── Gerente do ajuste (item 4) ──────────────────────────────────────
// Sintoma: placeholder "Sem gerente cadastrado, deixe vazio" mesmo
// havendo Gerente Teste — o texto era fixo, nunca lia os gerentes.
// Regra: placeholder só afirma o que a lista real de gerentes ativos
// da loja sustenta; havendo gerente, select + PIN obrigatórios.

export interface StockManagerLike {
  id: string;
  name: string;
  role?: string | null;
  active?: boolean | null;
}

/** Só gerente ativo entra no select (inativo/operador fora). */
export function activeManagers(
  operators: readonly StockManagerLike[] | null | undefined,
): StockManagerLike[] {
  return (operators || [])
    .filter((o) => o.role === "gerente" && o.active !== false)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

export type ManagerPinState = "loading" | "has_managers" | "no_managers" | "error";

export function managerPinPlaceholder(state: ManagerPinState): string {
  switch (state) {
    case "has_managers":
      return "Digite PIN do gerente";
    case "loading":
      return "Carregando gerentes…";
    case "error":
      return "Não deu para carregar os gerentes";
    default:
      return "Sem gerente cadastrado, deixe vazio";
  }
}

/**
 * Validação compartilhada gerente+PIN (ajuste e devolução/troca,
 * limpeza boutique 20/12 itens 1/3): a lista real de gerentes
 * ativos decide — havendo gerente, selecionar um da lista e digitar
 * o PIN dele é obrigatório; carregando/erro bloqueia (nunca afirma
 * "sem gerente" sem prova); sem gerente ativo, o dono confirma sem
 * PIN (regra vigente). Devolve a mensagem de erro ou null.
 */
export function validateManagerPinSelection(args: {
  managers: readonly StockManagerLike[];
  managerId: string | null;
  pin: string;
  managersState: ManagerPinState;
  /** Complemento da mensagem ("o ajuste", "a devolução"…). */
  action?: string;
}): string | null {
  if (args.managersState === "loading") {
    return "Aguarde carregar os gerentes da loja.";
  }
  if (args.managersState === "error") {
    return "Não deu para carregar os gerentes agora. Feche e tente de novo.";
  }
  if (args.managers.length > 0) {
    if (!args.managerId) {
      return `Selecione o gerente que autoriza ${args.action || "esta ação"}.`;
    }
    if (!args.managers.some((m) => m.id === args.managerId)) {
      return "Gerente selecionado não está ativo nesta loja.";
    }
    if (args.pin.length < 4) return "Digite o PIN do gerente selecionado.";
  }
  return null;
}

/**
 * Validação do ajuste antes de chamar o servidor. Motivo é
 * obrigatório (vai para ledger/Auditoria); havendo gerente ativo,
 * gerente selecionado + PIN são obrigatórios — operador sem PIN
 * não ajusta. Sem gerente, o dono confirma sem PIN (regra vigente).
 * Devolve a mensagem de erro ou null quando pode salvar.
 */
export function validateVariantAdjust(args: {
  delta: number;
  reason: string;
  managers: readonly StockManagerLike[];
  managerId: string | null;
  pin: string;
  managersState: ManagerPinState;
}): string | null {
  if (!Number.isFinite(args.delta) || args.delta === 0) {
    return "Informe o ajuste: positivo entra, negativo sai (ex.: 3 ou -1).";
  }
  if (!Number.isInteger(args.delta)) {
    return "Ajuste de variante é em peças inteiras (ex.: 3 ou -1).";
  }
  if (!args.reason.trim()) {
    return "Informe o motivo do ajuste (vai para o histórico e a Auditoria).";
  }
  return validateManagerPinSelection({ ...args, action: "o ajuste" });
}

/**
 * Chave de idempotência do gesto de ajuste: nasce quando o diálogo
 * abre (ou quando o conteúdo muda após uma falha) e é REUSADA no
 * retry/duplo clique — o servidor devolve o mesmo resultado sem
 * ajustar duas vezes. Nunca deriva do PIN nem de dado sensível.
 */
export function newStockAdjustIdempotencyKey(
  variantId: string,
  random: () => string = () =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`,
): string {
  return `adjust:${variantId}:${random()}`;
}
