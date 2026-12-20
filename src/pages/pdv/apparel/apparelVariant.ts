// Helpers puros da boutique (correção 20/12/2026, itens 2/4/5/7).
// Fonte única para: rótulo da variante (tamanho/cor/SKU), bolinha de
// cor, valor realmente pago por item (desconto rateado) e validação
// de SKU duplicado. Sem React/Supabase — testável isolado.

export interface ApparelVariantLike {
  size?: string | null;
  color?: string | null;
  sku?: string | null;
}

/** "M · Preto · SKU CAM-M-PRE" — só as partes que existem. */
export function apparelVariantLabel(v: ApparelVariantLike | null | undefined): string {
  if (!v) return "";
  const parts = [v.size, v.color].map((s) => (s || "").trim()).filter(Boolean);
  const sku = (v.sku || "").trim();
  if (sku) parts.push(`SKU ${sku}`);
  return parts.join(" · ");
}

/**
 * Variante de uma linha de venda, de qualquer fonte que exista:
 * embed product_variants (variant_id gravado), snapshot no metadata
 * (apparel_size/color/sku — vendas anteriores à correção só têm o
 * metadata) ou o próprio metadata do carrinho.
 */
export function apparelVariantFromLine(line: any): ApparelVariantLike | null {
  if (!line) return null;
  const embed = line.product_variants;
  if (embed && (embed.size || embed.color || embed.sku)) {
    return { size: embed.size ?? null, color: embed.color ?? null, sku: embed.sku ?? null };
  }
  const md = line.metadata || {};
  if (md.apparel_variant_id || md.apparel_size || md.apparel_color || md.apparel_sku) {
    return {
      size: md.apparel_size ?? null,
      color: md.apparel_color ?? null,
      sku: md.apparel_sku ?? null,
    };
  }
  return null;
}

/** Nome + variante numa linha só (histórico, relatório, troca). */
export function apparelLineLabel(line: any, fallbackName = "Item"): string {
  const name = line?.products?.name || line?.name || fallbackName;
  const variant = apparelVariantLabel(apparelVariantFromLine(line));
  return variant ? `${name} (${variant})` : name;
}

// Bolinha de cor: nome em português -> cor real. Cor desconhecida
// (ex.: "Estampado") ganha bolinha neutra com borda — nunca some.
const COLOR_DOTS: Record<string, string> = {
  preto: "#111111",
  branco: "#ffffff",
  azul: "#2563eb",
  "azul marinho": "#1e3a5f",
  vermelho: "#dc2626",
  verde: "#16a34a",
  rosa: "#ec4899",
  roxo: "#7c3aed",
  lilás: "#c4b5fd",
  lilas: "#c4b5fd",
  cinza: "#6b7280",
  marrom: "#92400e",
  bege: "#d6c7a8",
  laranja: "#ff6a00",
  vinho: "#7f1d2d",
  mostarda: "#b45309",
  turquesa: "#0d9488",
  dourado: "#b8860b",
  prateado: "#9ca3af",
  nude: "#e3c2a8",
  off: "#f5f0e6",
  "off white": "#f5f0e6",
};

export function apparelColorDot(color: string | null | undefined): string {
  const key = (color || "").trim().toLowerCase();
  return COLOR_DOTS[key] ?? "#d4d4d8";
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Valor realmente pago por UNIDADE de uma linha, com o desconto da
 * venda rateado proporcionalmente ao subtotal (item 2: peça de
 * R$ 100 vendida por R$ 85 devolve R$ 85, nunca R$ 100).
 * Espelho da conta do servidor (apparel_return_items).
 */
export function apparelPaidUnitPrice(args: {
  unitPrice: number;
  orderSubtotal: number;
  orderDiscount: number;
}): number {
  const unit = Math.max(0, Number(args.unitPrice) || 0);
  const subtotal = Math.max(0, Number(args.orderSubtotal) || 0);
  const discount = Math.min(Math.max(0, Number(args.orderDiscount) || 0), subtotal);
  if (unit === 0 || subtotal === 0 || discount === 0) return round2(unit);
  return round2(unit * (1 - discount / subtotal));
}

/** Total a devolver/creditar por linhas selecionadas (valor pago). */
export function apparelReturnTotal(
  lines: { unitPrice: number; qty: number }[],
  orderSubtotal: number,
  orderDiscount: number,
): number {
  return round2(
    lines.reduce(
      (sum, l) =>
        sum +
        apparelPaidUnitPrice({ unitPrice: l.unitPrice, orderSubtotal, orderDiscount }) *
          Math.max(0, Number(l.qty) || 0),
      0,
    ),
  );
}

/**
 * Diferença da troca: peça nova − crédito da devolução.
 * > 0 cliente paga a diferença; < 0 sobra vira vale-crédito.
 */
export function apparelExchangeDifference(replacementTotal: number, returnCredit: number): number {
  return round2((Number(replacementTotal) || 0) - (Number(returnCredit) || 0));
}

/** SKUs repetidos (case-insensitive, ignorando vazios) dentro da grade. */
export function apparelDuplicateSkus(skus: (string | null | undefined)[]): string[] {
  const seen = new Map<string, number>();
  for (const raw of skus) {
    const sku = (raw || "").trim().toUpperCase();
    if (!sku) continue;
    seen.set(sku, (seen.get(sku) || 0) + 1);
  }
  return [...seen.entries()].filter(([, n]) => n > 1).map(([sku]) => sku);
}

/** SKU já usado em outro modelo da loja (comparação normalizada). */
export function apparelSkuTaken(
  sku: string | null | undefined,
  existingSkus: (string | null | undefined)[],
): boolean {
  const target = (sku || "").trim().toUpperCase();
  if (!target) return false;
  return existingSkus.some((s) => (s || "").trim().toUpperCase() === target);
}
