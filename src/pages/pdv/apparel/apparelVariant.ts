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

// ── Finalização boutique 20/12/2026 (itens 2–5) ────────────────────

/**
 * Valor pago por unidade em CENTAVOS, desconto rateado — mesma conta
 * do servidor (apparel_return_items) e da prévia da devolução.
 * Peça de R$ 50 com desconto de R$ 5 na venda devolve 4500 centavos
 * (R$ 45), nunca 5000. A prévia antiga mostrava R$ 50 porque lia
 * colunas inexistentes do pedido e caía em subtotal/desconto zero.
 */
export function apparelPaidUnitCents(args: {
  unitPriceCents: number;
  orderSubtotalCents: number;
  orderDiscountCents: number;
}): number {
  const unit = Math.max(0, Math.round(args.unitPriceCents));
  const subtotal = Math.max(0, Math.round(args.orderSubtotalCents));
  const discount = Math.min(
    Math.max(0, Math.round(args.orderDiscountCents)),
    subtotal,
  );
  if (unit === 0 || subtotal === 0 || discount === 0) return unit;
  return Math.round((unit * (subtotal - discount)) / subtotal);
}

export function apparelReturnTotalCents(
  lines: { unitPriceCents: number; qty: number }[],
  orderSubtotalCents: number,
  orderDiscountCents: number,
): number {
  return lines.reduce(
    (sum, l) =>
      sum +
      apparelPaidUnitCents({
        unitPriceCents: l.unitPriceCents,
        orderSubtotalCents,
        orderDiscountCents,
      }) *
        Math.max(0, Number(l.qty) || 0),
    0,
  );
}

// Ordem determinística de tamanhos/cores (item 5): a grade não pode
// mudar de ordem entre telas/reloads. Tamanhos de letra na ordem do
// vestuário, numéricos crescentes, resto alfabético estável.
const SIZE_ORDER = [
  "PP", "P", "M", "G", "GG", "GGG", "XG", "XXG", "ÚNICO", "UNICO",
];

export function apparelSizeRank(size: string | null | undefined): number {
  const s = (size || "").trim().toUpperCase();
  const idx = SIZE_ORDER.indexOf(s);
  if (idx >= 0) return idx;
  const num = Number(s.replace(",", "."));
  if (Number.isFinite(num) && s !== "") return 100 + num;
  return 1000;
}

export function compareApparelSizes(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  const d = apparelSizeRank(a) - apparelSizeRank(b);
  if (d !== 0) return d;
  return (a || "").localeCompare(b || "", "pt-BR");
}

export function compareApparelColors(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  return (a || "").localeCompare(b || "", "pt-BR", { sensitivity: "base" });
}

/** Variantes ordenadas tamanho→cor→SKU, igual em grade/Estoque/lista. */
export function sortApparelVariants<T extends ApparelVariantLike>(list: T[]): T[] {
  return [...list].sort(
    (a, b) =>
      compareApparelSizes(a.size, b.size) ||
      compareApparelColors(a.color, b.color) ||
      (a.sku || "").localeCompare(b.sku || "", "pt-BR"),
  );
}

export type PdvProductType = "simple" | "variant_model";

/**
 * Tipo do produto (item 3): coluna pdv_product_type quando existe,
 * senão metadata, senão derivado de ter variantes. Legado sem nada
 * disso é "simple" — produto simples guardado nunca vira modelo, e
 * modelo com grade nunca vende como simples no segmento comum.
 */
export function pdvProductType(args: {
  pdv_product_type?: string | null;
  metadata?: Record<string, unknown> | null;
  hasVariants?: boolean | null;
}): PdvProductType {
  const declared =
    args.pdv_product_type ||
    (args.metadata?.pdv_product_type as string | undefined) ||
    (args.metadata?.product_type as string | undefined);
  if (declared === "variant_model" || declared === "apparel") {
    return "variant_model";
  }
  if (declared === "simple") return "simple";
  return args.hasVariants ? "variant_model" : "simple";
}

/** Pode vender neste segmento? Boutique só modelo; comum só simples. */
export function productSellableInSegment(
  type: PdvProductType,
  isApparel: boolean,
): boolean {
  return isApparel ? type === "variant_model" : type === "simple";
}
