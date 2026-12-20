// Aba Produtos em boutique (resíduo 20/12/2026, item 5).
// Causa do sintoma "clicar em Produtos simples não troca a tela":
// o efeito antigo forçava boutique sempre que sub==="cardapio" em
// segmento boutique — o clique era desfeito no mesmo tick.
// Regra única: a aba padrão só é aplicada quando o SEGMENTO muda
// (ou na primeira leitura da loja). Clique do usuário dentro do
// mesmo segmento nunca é sobrescrito: ida/volta quantas vezes for.

export type PdvProductsSubTab =
  | "cardapio"
  | "adicionais"
  | "pizza_pastel"
  | "boutique"
  | "combos"
  | "daily_menu";

/** Aba padrão ao entrar/trocar de segmento. */
export function defaultProductsSubTab(isApparel: boolean): PdvProductsSubTab {
  return isApparel ? "boutique" : "cardapio";
}

/**
 * Próxima aba dado o segmento anterior (null = primeira leitura,
 * loja ainda carregando) e o atual.
 * - Segmento igual ao anterior: mantém a aba atual (clique vale).
 * - Boutique -> comum com aba boutique: volta para Produtos
 *   (nunca branco: a tela boutique só renderiza em boutique).
 * - Comum -> boutique: abre Modelos & Grade.
 */
export function nextProductsSubTab(args: {
  current: PdvProductsSubTab;
  prevIsApparel: boolean | null;
  isApparel: boolean;
}): PdvProductsSubTab {
  const { current, prevIsApparel, isApparel } = args;
  if (prevIsApparel === isApparel) return current;
  if (isApparel) return "boutique";
  return current === "boutique" ? "cardapio" : current;
}

/**
 * Em boutique, produto simples (sem grade) é GUARDADO: continua
 * existindo e editável, fora da venda. Modelo com grade não entra
 * na lista de simples. ids null = ainda não sabe (carregando/erro):
 * nada é dado como guardado sem prova.
 */
/** Rótulos da aba de simples guardados (limpeza 20/12, item 6). */
export const GUARDED_ALL_LABEL = "Todos os simples guardados";
export const GUARDED_FILTER_ALL_LABEL = "Todos os simples";

/**
 * Quem entra nas CONTAGENS da tela (limpeza 20/12, item 6).
 * Causa do sintoma: em boutique a lista mostra só simples
 * guardados, mas "Todos/Ativos/categorias" contavam modelos +
 * simples — o número não batia com a lista e parecia erro.
 * Agora a contagem é do mesmo conjunto da lista: em boutique,
 * só simples sem grade (modelo com grade conta em Modelos &
 * Grade); fora da boutique, todos os produtos, como sempre.
 * Sem a prova das variantes (carregando/erro) conta zero —
 * nunca um total misturado que a lista não mostra.
 */
export function countedProductsForList<T extends { id: unknown }>(
  products: readonly T[],
  guardedBoutique: boolean,
  variantProductIds: ReadonlySet<string> | null | undefined,
): T[] {
  if (!guardedBoutique) return [...products];
  if (!variantProductIds) return [];
  return products.filter((p) => !variantProductIds.has(String(p.id)));
}

export function isGuardedSimpleProduct(
  productId: string,
  variantProductIds: ReadonlySet<string> | null | undefined,
): boolean {
  if (!variantProductIds) return false;
  return !variantProductIds.has(productId);
}
