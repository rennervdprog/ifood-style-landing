/**
 * Produto por peso × estoque (item 3 do teste do operador, 19/12/2026).
 *
 * Sintoma: banana com estoque 12,5 kg recusou venda de 750 g como
 * "Estoque insuficiente" — a pré-checagem comparava 750 (gramas) com
 * 12,5 (kg) quando `product_stock.unit` não era "kg" (produto criado
 * em Produtos/Estoque nasce com unit "un"/nula, mesmo vendido por peso).
 *
 * Regra única (cliente e servidor — espelho de
 * `stock_effective_sale_qty` na migration): item com `weight_grams`
 * baixa em kg, salvo estoque explicitamente em gramas ("g"), que baixa
 * em gramas. Ficha técnica de produto por peso é lida "por kg".
 * Unidade "un"/ausente num produto por peso significa que a quantidade
 * foi digitada em kg (12,5) — nunca em gramas.
 */

export interface StockLike {
  quantity?: number | string | null;
  unit?: string | null;
  track_stock?: boolean | null;
  min_quantity?: number | string | null;
}

/** Quantidade que a venda baixa do estoque, na unidade do estoque. */
export function stockQtyNeeded(params: {
  quantity: number;
  weightGrams?: number | null;
  stockUnit?: string | null;
  hasRecipe?: boolean;
}): number {
  const qty = Math.abs(Number(params.quantity) || 0);
  const grams = Number(params.weightGrams) || 0;
  if (grams <= 0) return qty;
  const totalGrams = grams * qty;
  if (params.hasRecipe) return totalGrams / 1000;
  if ((params.stockUnit || "").toLowerCase() === "g") return totalGrams;
  // "kg", "un" ou ausente: a quantidade do estoque de produto por peso
  // está em kg — converte gramas para kg.
  return totalGrams / 1000;
}

/** Estoque disponível convertido para kg (produto por peso). */
export function stockAvailableKg(stock: StockLike | null | undefined): number | null {
  if (!stock || stock.track_stock !== true) return null;
  const qty = Number(stock.quantity);
  if (!Number.isFinite(qty)) return null;
  return (stock.unit || "").toLowerCase() === "g" ? qty / 1000 : qty;
}

/** "12,5 kg" / "11,75 kg" / "0,75 kg" — até 3 casas, sem zero à direita. */
export function formatKg(kg: number): string {
  const rounded = Math.round((Number(kg) || 0) * 1000) / 1000;
  return `${rounded.toLocaleString("pt-BR", { maximumFractionDigits: 3 })} kg`;
}

/**
 * Rótulo de estoque do card/busca: produto por peso mostra kg
 * ("12,5 kg"), nunca "12.5 un".
 */
export function formatStockLabel(
  product: { sold_by_weight?: boolean | null },
  stock: StockLike | null | undefined,
): string {
  if (!stock || stock.track_stock !== true) return "";
  const qty = Number(stock.quantity);
  if (!Number.isFinite(qty) || qty <= 0) return "esgotado";
  if (product?.sold_by_weight) {
    const kg = stockAvailableKg(stock);
    return kg === null ? "" : formatKg(kg);
  }
  return `${qty} un`;
}

/** Estoque baixo: respeita o mínimo cadastrado; sem mínimo, ≤ 5 (un ou kg). */
export function isLowStock(
  product: { sold_by_weight?: boolean | null },
  stock: StockLike | null | undefined,
): boolean {
  if (!stock || stock.track_stock !== true) return false;
  const qty = product?.sold_by_weight
    ? stockAvailableKg(stock)
    : Number(stock.quantity);
  if (qty === null || !Number.isFinite(qty) || qty <= 0) return false;
  const min = Number(stock.min_quantity);
  if (Number.isFinite(min) && min > 0) {
    const minInUnit =
      product?.sold_by_weight && (stock.unit || "").toLowerCase() === "g"
        ? min / 1000
        : min;
    return qty <= minInUnit;
  }
  return qty <= 5;
}
