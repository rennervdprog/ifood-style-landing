// Item 3 (19/12/2026, resíduos 23h) — atraso ao adicionar produto.
//
// Causa: o clique no produto esperava `fetchProductAddons` (2 queries
// ao banco) só para descobrir se o produto tinha adicionais — o cache
// de productAddons só valia offline. Em rede lenta, cada clique
// demorava o round-trip inteiro, mesmo em produto simples.
//
// Correção: o catálogo carrega UMA vez por loja o conjunto de
// produtos que têm adicionais (`addonProductIds`, usePdvCatalog — 2
// queries por carga, não por clique). Com o conjunto conhecido, o
// clique é síncrono: produto simples entra no carrinho na hora e
// produto com adicionais abre o modal na hora. Sem o conjunto
// (null: ainda carregando ou a busca falhou), vale o caminho antigo
// — busca por produto — mas com dedupe em voo e fila de contagem:
// 10 cliques rápidos viram 1 busca e 10 itens, não 10 buscas.
//
// Vestuário: o id do card é composto (`produto::variante`); quem tem
// adicionais é o produto pai — a consulta usa
// `metadata.apparel_parent_product_id` (splitCartItemId), nunca o id
// composto (que nem uuid é).
//
// Este módulo é a regra pura + a fila do fallback (testável sem rede).

import { hasPizzaCatalog, readPizzaCatalogConfig } from "@/types/pizza";
import { splitCartItemId } from "../splitCartItemId";

export type PdvAddAction = "weight" | "modal" | "add" | "fetch-addons";

export interface PdvAddProductLike {
  id: string;
  sold_by_weight?: boolean | null;
  metadata?: Record<string, any> | null;
}

/** Id do produto pai para consultar adicionais (vestuário incluso). */
export function addonLookupProductId(product: PdvAddProductLike): string {
  return splitCartItemId(product).productId;
}

/**
 * O que o clique neste produto faz, sem esperar rede:
 * - "weight": abre o diálogo de peso;
 * - "modal": tamanhos/pizza/pastel ou adicionais conhecidos — modal
 *   abre na hora;
 * - "add": simples conhecido — entra no carrinho na hora;
 * - "fetch-addons": conjunto de adicionais desconhecido (null) —
 *   fallback busca este produto (com dedupe/fila abaixo).
 *
 * Varejo (QA 30/12): produto com adicionais/tamanhos/pastel/pizza
 * legados (grupo montado quando a loja era de outro segmento) entra
 * DIRETO, sem modal e sem fetch — no varejo não há montagem. O grupo
 * legado continua guardado no cadastro (nada é apagado aqui); se a
 * loja voltar ao segmento de origem, o modal volta a abrir. Peso
 * continua abrindo o diálogo de peso (varejo por peso é legítimo) e
 * combo já entrava direto. Boutique ("roupas"), lanches e os demais
 * segmentos não mudam.
 */
export function resolvePdvAddAction(input: {
  product: PdvAddProductLike;
  /** Produtos da loja com adicionais; null = ainda não sabe. */
  addonProductIds: ReadonlySet<string> | null;
  /** Settings da LOJA (catálogo de tamanhos mora aqui, não no produto). */
  storeSettings?: Record<string, any> | null;
  /** Segmento resolvido da loja (pdvSegment). */
  segment?: string | null;
}): PdvAddAction {
  const { product, addonProductIds } = input;
  if (product.sold_by_weight) return "weight";
  // Varejo: adicionais/tamanhos/pastel/pizza legados não abrem modal
  // nem disparam fetch — entra direto pelo preço do produto (o grupo
  // legado fica guardado, só não é consultado neste segmento).
  if (input.segment === "varejo") return "add";
  const meta: any = product.metadata || {};
  // Combo: preço fechado, entra direto (metadata preservado no carrinho).
  if (meta.combo_id || String(product.id).startsWith("combo:")) return "add";
  const hasSizes = Array.isArray(meta.sizes) && meta.sizes.length > 0;
  // Ajuste 21/12: o catálogo profissional (tamanhos/matriz) vive em
  // stores.settings — detectar no metadata do produto (código
  // antigo) nunca achava e a pizza avulsa vendia sem tamanho.
  const catalogActive = hasPizzaCatalog(
    readPizzaCatalogConfig(input.storeSettings || {}),
  );
  const isPizzaFlavor =
    !meta.is_beverage &&
    (meta.is_pizza_flavor === true ||
      meta.product_category === "pizzas" ||
      (input.segment === "pizzaria" && meta.is_pizza_flavor !== false && hasSizes));
  const hasPizza =
    catalogActive && isPizzaFlavor && !input.storeSettings?.pizza_single_size;
  const hasPastel = !!meta.pastel_builder || meta.builder_type === "pastel";
  if (hasSizes || hasPizza || hasPastel) return "modal";
  if (addonProductIds === null) return "fetch-addons";
  return addonProductIds.has(addonLookupProductId(product))
    ? "modal"
    : "add";
}

export interface AddonFetchQueue<P extends PdvAddProductLike> {
  /** Registra um clique; cliques repetidos contam, não re-buscam. */
  click: (product: P) => void;
  /** Buscas em voo (diagnóstico/teste). */
  pendingCount: () => number;
}

/**
 * Fila do fallback (conjunto desconhecido): a primeira vez que um
 * produto é clicado, dispara a busca dos adicionais dele; cliques
 * seguintes enquanto ela voa só contam. Quando volta:
 * - com adicionais: abre o modal UMA vez (a quantidade se escolhe
 *   lá; 10 cliques não abrem 10 modais);
 * - sem adicionais: adiciona o produto uma vez por clique contado
 *   (10 cliques = 10 itens, igual ao caminho síncrono);
 * - erro na busca: abre o modal uma vez (comportamento antigo,
 *   seguro — nunca adiciona sem saber se há adicional obrigatório).
 */
export function createAddonFetchQueue<P extends PdvAddProductLike>(deps: {
  fetchHasAddons: (productId: string) => Promise<boolean>;
  onAdd: (product: P) => void;
  onOpenModal: (product: P) => void;
}): AddonFetchQueue<P> {
  const pending = new Map<string, { product: P; clicks: number }>();

  const click = (product: P) => {
    const key = addonLookupProductId(product);
    const existing = pending.get(key);
    if (existing) {
      existing.clicks += 1;
      return;
    }
    const entry = { product, clicks: 1 };
    pending.set(key, entry);
    deps
      .fetchHasAddons(key)
      .then((hasAddons) => {
        pending.delete(key);
        if (hasAddons) {
          deps.onOpenModal(entry.product);
          return;
        }
        for (let i = 0; i < entry.clicks; i += 1) {
          deps.onAdd(entry.product);
        }
      })
      .catch(() => {
        pending.delete(key);
        deps.onOpenModal(entry.product);
      });
  };

  return { click, pendingCount: () => pending.size };
}
