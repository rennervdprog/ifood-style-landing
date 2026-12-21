// Ajuste de segmentos Lanches/Pizzaria/Varejo (21/12/2026).
//
// O formulário de produto lia a categoria principal CRUA da loja
// (store.category) e as secundárias sem filtro: loja pdv_only em
// Varejo herdando category='pasteis' abria "Tamanhos do Pastel", e
// Lanches/Pizzaria nem ofereciam a categoria principal no seletor
// quando ela não estava nas secundárias.
//
// Aqui mora a regra pura do formulário do PDV (metadata.
// product_category — texto livre, NÃO o enum store_category da
// vitrine): categorias oferecidas por segmento, principal padrão do
// produto novo e o remapeamento de categoria legada de outro
// segmento. A vitrine/delivery não lê este módulo: trocar de
// segmento continua sem reescrever a categoria principal de loja
// delivery, e o enum não tem 'mercado'/'varejo' — por isso a
// principal do varejo no FORMULÁRIO é 'mercado' (rótulo já existente
// no formulário) e a da vitrine segue a que a loja já tinha, dito
// na prévia da troca.

import type { PdvSegment } from "./pdvSegment";

export const SEGMENT_FORM_CATEGORIES: Record<PdvSegment, string[]> = {
  lanches: ["lanches", "bebidas", "acompanhamentos", "sobremesas", "doces"],
  pizzaria: ["pizzas", "bebidas", "sobremesas", "doces"],
  pastelaria: ["pasteis", "bebidas", "sobremesas", "doces"],
  restaurante: ["restaurante", "bebidas", "sobremesas", "doces"],
  boutique: ["roupas"],
  varejo: [
    "mercado",
    "bebidas",
    "padaria",
    "hortifruti",
    "petshop",
    "farmacias",
    "adegas",
  ],
};

/** Categoria principal do formulário (produto novo nasce nela). */
export const segmentPrimaryFormCategory = (segment: PdvSegment): string =>
  SEGMENT_FORM_CATEGORIES[segment][0];

/**
 * Categorias do formulário para o segmento: principal primeiro,
 * depois as do segmento que a loja já tinha (secundárias neutras
 * ficam), nunca categoria de outro segmento (pasteis em varejo,
 * pizzas em lanches…). O restante das categorias do segmento entra
 * no fim para o lojista poder classificar bebida/sobremesa etc.
 */
export function segmentFormCategories(
  segment: PdvSegment,
  storeCats: string[] | null | undefined,
): string[] {
  const allowed = SEGMENT_FORM_CATEGORIES[segment];
  const existing = (storeCats || []).filter((c) => allowed.includes(c));
  return Array.from(
    new Set([segmentPrimaryFormCategory(segment), ...existing, ...allowed]),
  );
}

/**
 * Categoria efetiva dos campos do formulário: a gravada no produto
 * só vale se pertence ao segmento atual; legada de outro segmento
 * (ex.: 'pasteis' aberta no varejo) cai na principal do segmento —
 * sem resíduo, inclusive após recarregar.
 */
export function effectiveFormCategory(
  segment: PdvSegment,
  productCategory: string | null | undefined,
): string {
  if (productCategory && SEGMENT_FORM_CATEGORIES[segment].includes(productCategory)) {
    return productCategory;
  }
  return segmentPrimaryFormCategory(segment);
}

/** Sub-abas de Produtos liberadas por segmento (gate de gerente já existe). */
export function segmentProductSubTabs(segment: PdvSegment): string[] {
  switch (segment) {
    case "lanches":
      return ["cardapio", "adicionais", "combos"];
    case "pizzaria":
      return ["cardapio", "adicionais", "pizza_pastel"];
    case "pastelaria":
      return ["cardapio", "adicionais", "pizza_pastel"];
    case "restaurante":
      return ["cardapio", "adicionais", "daily_menu"];
    case "boutique":
      return ["boutique", "cardapio"];
    case "varejo":
      return ["cardapio"];
  }
}

/** Rótulo da regra meio a meio mostrada na tela de venda antes de confirmar. */
export function pizzaPriceRuleLabel(mode: string | null | undefined): string {
  if (mode === "media") return "Meio a meio: média dos dois sabores.";
  if (mode === "soma") return "Meio a meio: soma dividida (fração de cada sabor).";
  return "Meio a meio: vale o sabor mais caro.";
}

/**
 * Item de combo pronto para o carrinho/payload: preço fechado (não
 * soma os componentes), id sintético só de carrinho e metadata com
 * combo_id + escolhas (com product_id) para o servidor baixar o
 * estoque dos componentes uma vez. O payload manda product_id null.
 */
export interface ComboChoice {
  slot: string;
  product: string;
  product_id: string;
  quantity?: number;
}

export function comboCartMetadata(
  combo: { id: string; name: string },
  choices: ComboChoice[],
): Record<string, any> {
  return {
    combo_id: combo.id,
    combo_name: combo.name,
    combo_choices: choices.map((c) => ({
      slot: c.slot,
      product: c.product,
      product_id: c.product_id,
      quantity: c.quantity && c.quantity > 0 ? c.quantity : 1,
    })),
  };
}

export const isComboCartId = (id: string | null | undefined): boolean =>
  typeof id === "string" && id.startsWith("combo:");
