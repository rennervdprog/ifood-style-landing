// Seletor de segmento da loja (20/12/2026) — fonte única de leitura.
//
// Antes, PdvPageTeste e PdvCardapioPage repetiam a leitura com
// fallback por categoria sem regra de precedência: loja boutique
// (store_type='apparel') com categoria legada 'lanches' ligava a
// barra de combos por baixo da grade de modelos (segmento fantasma).
//
// Regra única, nesta ordem:
//   1. store_type específico manda: apparel/snack_bar/restaurant/
//      pizzeria definem o segmento sozinhos, categoria não religa
//      outro segmento por cima.
//   2. Escolha explícita do seletor (settings.pdv_segment, gravada
//      só pela RPC pdv_set_store_segment e protegida no guard):
//      distingue varejo de pastelaria, que são os dois
//      store_type='food' — e permite varejo manter a categoria
//      principal atual (ex.: Lanches na vitrine) sem religar combos.
//   3. Legado food sem escolha explícita: a categoria decide, como
//      sempre foi — as lojas de lanches/restaurante/pizzas/pastéis
//      que nunca trocaram de segmento não perdem nada. A principal
//      define o segmento; secundárias de comida continuam ligando
//      seus builders (loja pizzas+pastéis segue com os dois).
//   4. Sem nada disso: varejo/genérico (mercado, padaria, farmácia…).
//
// Pastelaria não tem valor próprio no enum store_type: é
// store_type='food' + categoria principal 'pasteis' (+ a escolha
// explícita acima quando veio pelo seletor).
// Boutique é store_type='apparel' + categoria principal 'roupas'
// (valor que já existe no enum store_category; rótulo
// "Boutique/Roupas" — não existe categoria 'boutique').

export type PdvSegment =
  | "boutique"
  | "lanches"
  | "restaurante"
  | "pizzaria"
  | "pastelaria"
  | "varejo";

export interface PdvSegmentInfo {
  segment: PdvSegment;
  label: string;
  /** Uma frase do que o segmento mostra na tela de venda. */
  description: string;
  /** store_type gravado pela RPC ao trocar para este segmento. */
  storeType: string;
  /**
   * Categoria principal que acompanha a troca. null = mantém a
   * principal atual (varejo não tem categoria única: farmácia,
   * adega, mercado… a tela de consequências avisa que ela fica).
   */
  primaryCategory: string | null;
}

export const PDV_SEGMENTS: PdvSegmentInfo[] = [
  {
    segment: "boutique",
    label: "Boutique/Roupas",
    description: "Grade de modelos com tamanho e cor, vale-crédito e etiqueta.",
    storeType: "apparel",
    primaryCategory: "roupas",
  },
  {
    segment: "lanches",
    label: "Lanches",
    description: "Combos e adicionais na tela de venda.",
    storeType: "snack_bar",
    primaryCategory: "lanches",
  },
  {
    segment: "restaurante",
    label: "Restaurante",
    description: "Prato do dia/marmitex, adicionais e comandas.",
    storeType: "restaurant",
    primaryCategory: "restaurante",
  },
  {
    segment: "pizzaria",
    label: "Pizzaria",
    description: "Monte a Pizza meio a meio, bordas e adicionais.",
    storeType: "pizzeria",
    primaryCategory: "pizzas",
  },
  {
    segment: "pastelaria",
    label: "Pastelaria",
    description: "Monte o Pastel meio a meio e adicionais.",
    storeType: "food",
    primaryCategory: "pasteis",
  },
  {
    segment: "varejo",
    label: "Varejo",
    description: "Mercado, padaria, farmácia, pet, oficina — grade comum, código de barras e produto por peso.",
    storeType: "food",
    primaryCategory: null,
  },
];

export const pdvSegmentInfo = (segment: PdvSegment): PdvSegmentInfo =>
  PDV_SEGMENTS.find((s) => s.segment === segment) ?? PDV_SEGMENTS[5];

/** Categorias que apontam para um segmento (religariam o antigo). */
export const SEGMENT_CATEGORIES = [
  "lanches",
  "restaurante",
  "pizzas",
  "pasteis",
  "roupas",
] as const;

const CATEGORY_SEGMENT: Record<string, PdvSegment> = {
  lanches: "lanches",
  restaurante: "restaurante",
  pizzas: "pizzaria",
  pasteis: "pastelaria",
  roupas: "boutique",
};

/** Rótulo da categoria na vitrine (principal/secundárias). */
export const STORE_CATEGORY_LABELS: Record<string, string> = {
  lanches: "Lanches",
  pizzas: "Pizzas",
  pasteis: "Pastéis",
  restaurante: "Restaurante",
  roupas: "Boutique/Roupas",
  adegas: "Adegas",
  japonesa: "Japonesa",
  saudavel: "Saudável",
  sobremesas: "Sobremesas",
  cafeteria: "Cafeteria",
  churrasco: "Churrasco",
  farmacias: "Farmácias",
  docerias: "Docerias",
  esfihas: "Esfihas",
};

export const storeCategoryLabel = (category: string | null | undefined): string =>
  (category && STORE_CATEGORY_LABELS[category]) || category || "—";

export interface PdvStoreSegmentInput {
  store_type?: string | null;
  category?: string | null;
  categories?: string[] | null;
  settings?: Record<string, unknown> | null;
}

export interface ResolvedPdvSegment {
  segment: PdvSegment;
  isApparel: boolean;
  isSnackBar: boolean;
  isRestaurant: boolean;
  isPizzeria: boolean;
  isPastelaria: boolean;
  /** [principal, ...secundárias] sem repetir, como as telas leem. */
  storeCats: string[];
}

const isPdvSegment = (value: unknown): value is PdvSegment =>
  typeof value === "string" &&
  PDV_SEGMENTS.some((s) => s.segment === value);

export function resolvePdvSegment(
  store: PdvStoreSegmentInput | null | undefined,
): ResolvedPdvSegment {
  const storeCats = Array.from(
    new Set(
      [store?.category, ...((store?.categories as string[] | null) || [])].filter(
        (c): c is string => Boolean(c),
      ),
    ),
  );
  const none = {
    isApparel: false,
    isSnackBar: false,
    isRestaurant: false,
    isPizzeria: false,
    isPastelaria: false,
  };

  // 1. store_type específico manda — categoria legada não religa.
  switch (store?.store_type) {
    case "apparel":
      return { segment: "boutique", ...none, isApparel: true, storeCats };
    case "snack_bar":
      return { segment: "lanches", ...none, isSnackBar: true, storeCats };
    case "restaurant":
      return { segment: "restaurante", ...none, isRestaurant: true, storeCats };
    case "pizzeria":
      return { segment: "pizzaria", ...none, isPizzeria: true, storeCats };
    default:
      break;
  }

  // 2. Escolha explícita do seletor (varejo × pastelaria, ambos food).
  const explicit = store?.settings?.pdv_segment;
  if (isPdvSegment(explicit)) {
    return {
      segment: explicit,
      ...none,
      isApparel: explicit === "boutique",
      isSnackBar: explicit === "lanches",
      isRestaurant: explicit === "restaurante",
      isPizzeria: explicit === "pizzaria",
      isPastelaria: explicit === "pastelaria",
      storeCats,
    };
  }

  // 3. Legado food: categoria decide (principal define o segmento;
  // secundárias de comida seguem ligando combos/prato/builders).
  const primarySegment = store?.category
    ? CATEGORY_SEGMENT[store.category]
    : undefined;
  const segment: PdvSegment =
    primarySegment ??
    (storeCats.includes("lanches")
      ? "lanches"
      : storeCats.includes("restaurante")
        ? "restaurante"
        : storeCats.includes("pizzas")
          ? "pizzaria"
          : storeCats.includes("pasteis")
            ? "pastelaria"
            : "varejo");
  // Boutique legada só pela principal 'roupas' (cadastro antigo):
  // secundária 'roupas' numa loja de comida não vira boutique, e
  // secundária de comida não religa combo dentro da boutique.
  if (store?.category === "roupas") {
    return { segment, ...none, isApparel: true, storeCats };
  }
  return {
    segment,
    isApparel: false,
    isSnackBar: storeCats.includes("lanches"),
    isRestaurant: storeCats.includes("restaurante"),
    isPizzeria: storeCats.includes("pizzas"),
    isPastelaria: storeCats.includes("pasteis"),
    storeCats,
  };
}

/** Resultado da RPC pdv_set_store_segment (campos que a tela pinta). */
export interface PdvSegmentChangeResult {
  segment?: string | null;
  store_type?: string | null;
  category?: string | null;
  categories?: string[] | null;
}

/**
 * Caches da loja que precisam pintar o segmento novo NA HORA
 * (limpeza 20/12, item 7). O cartão lê a loja de
 * ["pdv-store-full", storeId] (PdvStoreSettingsPanel); gravar só
 * em ["pdv-store"] não alcançava essa chave (o primeiro elemento
 * difere) e o cartão só mudava quando o refetch voltava — no
 * banco lento, parecia que precisava recarregar a página.
 */
export function segmentStoreQueryKeys(storeId: string): string[][] {
  return [
    ["pdv-store"],
    ["pdv-store-full", storeId],
    ["pdv-cardapio-store"],
    ["my-store"],
  ];
}

/**
 * Aplica o resultado da troca numa linha de loja em cache, sem
 * esperar refetch. Loja diferente ou cache vazio: devolve como
 * estava (nunca pinta segmento de outra loja).
 */
export function applySegmentResultToStore<
  T extends { id?: unknown; settings?: Record<string, unknown> | null },
>(old: T | null | undefined, storeId: string, result: PdvSegmentChangeResult | null | undefined): T | null | undefined {
  if (!old || old.id !== storeId || !result) return old;
  return {
    ...old,
    store_type: result.store_type ?? (old as PdvStoreSegmentInput).store_type,
    category: result.category ?? (old as PdvStoreSegmentInput).category,
    categories: result.categories ?? (old as PdvStoreSegmentInput).categories,
    settings: {
      ...(old.settings || {}),
      pdv_segment: result.segment ?? old.settings?.pdv_segment,
    },
  };
}

/**
 * Categorias secundárias que a troca remove: as que religariam um
 * segmento diferente do destino. A principal nova (ou a mantida, no
 * varejo) fica; secundária neutra (adegas, sobremesas…) fica.
 * Espelha a limpeza da RPC pdv_set_store_segment.
 */
export function segmentCategoriesRemoved(
  store: PdvStoreSegmentInput,
  target: PdvSegment,
): string[] {
  const info = pdvSegmentInfo(target);
  const newPrimary = info.primaryCategory ?? store.category ?? null;
  const cats = Array.from(
    new Set(
      [store.category, ...((store.categories as string[] | null) || [])].filter(
        (c): c is string => Boolean(c),
      ),
    ),
  );
  return cats.filter(
    (c) =>
      c !== newPrimary &&
      (SEGMENT_CATEGORIES as readonly string[]).includes(c),
  );
}
