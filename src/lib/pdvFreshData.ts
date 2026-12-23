/**
 * Dado fresco na primeira pintura (item 1, teste do operador 19/12/2026).
 *
 * Sintoma: Relatórios, Financeiro e Estoque abriam com a linha de base
 * antiga — o Financeiro dizia "Caixa fechado" com o caixa aberto e
 * corrigia segundos depois.
 *
 * Causa: o cache global tem staleTime de 60s e, mesmo invalidada, a
 * query do React Query pinta o dado em cache na hora (isLoading=false)
 * enquanto o refetch roda em segundo plano. Invalidar sozinho não
 * impede a pintura velha; é preciso (a) refetch sempre ao montar e
 * (b) não pintar valor nenhum até o primeiro fetch DESTA montagem
 * terminar (skeleton), ou avisar "Atualizando…" quando já há dado
 * fresco na tela e um refetch posterior está rodando.
 *
 * Uso:
 * - Toda query de Relatórios/Financeiro/Estoque (e do estado do caixa)
 *   espalha PDV_FRESH_QUERY_OPTIONS.
 * - A tela usa pdvFreshGate(resultado) (ou vários, via
 *   pdvFreshGateAll): `showSkeleton` enquanto não houve fetch após a
 *   montagem; `showUpdating` quando há dado na tela e um refetch está
 *   em andamento (o valor pode mudar — nunca aparece como definitivo
 *   sem aviso).
 * - Venda, sangria, suprimento, abertura e fechamento chamam
 *   invalidatePdvFreshData(queryClient): marca TODAS as chaves dessas
 *   telas como velhas de uma vez (antes cada caminho invalidava um
 *   subconjunto — ticket médio, extrato, lucro, operadores e insumos
 *   ficavam de fora e só corrigiam no refetch de 30s/60s).
 */

export const PDV_FRESH_QUERY_OPTIONS = {
  // Sem janela de "ainda vale": abrir a tela sempre busca de novo.
  staleTime: 0,
  refetchOnMount: "always",
  refetchOnWindowFocus: "always",
  refetchOnReconnect: "always",
} as const;

/**
 * Prefixos de queryKey que leem venda/caixa/estoque. A invalidação do
 * React Query casa por prefixo, então ["pdv-relatorio-orders"] cobre
 * ["pdv-relatorio-orders", storeId, sessionId, start, end].
 */
export const PDV_FRESH_QUERY_PREFIXES = [
  // Financeiro
  "pdv-financeiro-gaveta",
  "pdv-financeiro-fluxo-mes",
  "pdv-financeiro-lucro-mes",
  "pdv-financeiro-recebido-mes",
  "pdv-financeiro-ticket-mes",
  "pdv-financeiro-extrato-mes",
  "pdv-financeiro-platform-tx-exists",
  "financial-statement",
  "financial-statement-orders",
  // Relatórios (período, turno, comparativo, custos e operadores)
  "pdv-relatorio-orders",
  "pdv-relatorio-movements",
  "pdv-relatorio-operators",
  "pdv-relatorio-prev",
  "pdv-relatorio-custos",
  // Estado do caixa / turno (PDV, conferência e drill-down)
  "pdv-session",
  "pdv-session-mov",
  "pdv-session-orders",
  "pdv-movements",
  "pdv-now",
  "pdv-conferencia-canceled",
  "pdv-historico",
  "pdv-historico-orders",
  "pdv-sessions-list",
  // Estoque (aba do PDV/admin, catálogo do caixa e contagem)
  "stock-list",
  "stock-insumos",
  "stock-costs",
  "stock-history",
  "low-stock",
  "inventory-items",
  "pdv-stock",
  "pdv-products",
  "pdv-favorites",
  "product-stock",
  "store-products",
  // Boutique (itens 2/4): grade, Modelos & Grade, Estoque de
  // variantes e vale leem a MESMA fonte (product_variants.stock_qty
  // / customer_credits) — venda/troca/vale/ajuste invalida tudo de
  // uma vez, sem tela mostrando 12 onde outra mostra 11.
  "apparel-variants",
  "apparel-products",
  "stock-variants",
  "pdv-voucher-history",
  "pdv-closing-voucher",
  // Mesas/comandas: card, KPI, banner e saldo decidem do mesmo dado.
  "pdv-tables",
  "pdv-tabs-open",
  "pdv-tabs-totals",
  "pdv-tabs-paid",
  "pdv-tab-items",
  "pdv-tab-payments",
] as const;

interface QueryClientLike {
  invalidateQueries: (filters: { queryKey: readonly unknown[] }) => unknown;
}

/**
 * Invalida de uma vez tudo que Relatórios/Financeiro/Estoque leem.
 * Chamar depois de venda (inclusive comanda e sincronização offline),
 * sangria, suprimento, abertura e fechamento de caixa. Query ativa
 * refaz na hora; query inativa fica marcada e a próxima abertura
 * mostra skeleton até o dado novo chegar (pdvFreshGate).
 */
export function invalidatePdvFreshData(queryClient: QueryClientLike): void {
  PDV_FRESH_QUERY_PREFIXES.forEach((prefix) => {
    void queryClient.invalidateQueries({ queryKey: [prefix] });
  });
}

export interface PdvFreshQueryState {
  isLoading?: boolean;
  isFetching?: boolean;
  isFetchedAfterMount?: boolean;
  isError?: boolean;
  fetchStatus?: string;
  data?: unknown;
}

export interface PdvFreshGate {
  /** Pintar skeleton no lugar dos valores (nenhum número velho). */
  showSkeleton: boolean;
  /** Há valor na tela, mas um refetch está rodando: avisar. */
  showUpdating: boolean;
}

/**
 * Decide a pintura de uma query de tela do PDV.
 *
 * - Antes do primeiro fetch desta montagem terminar
 *   (!isFetchedAfterMount), o que está em cache pode ser de antes da
 *   última venda/abertura — skeleton, nunca o valor velho. Isso vale
 *   mesmo com data em cache (isLoading=false), que era exatamente a
 *   pintura antiga do Financeiro/Relatórios/Estoque.
 * - Depois de fresco, um refetch (invalidação, intervalo de 30s,
 *   foco) mantém o valor na tela COM o aviso "Atualizando…".
 * - Erro sem dado não vira skeleton eterno: a tela mostra o erro.
 */
export function pdvFreshGate(query: PdvFreshQueryState): PdvFreshGate {
  const hasData = query.data !== undefined && query.data !== null;
  if (query.isError && !hasData) {
    return { showSkeleton: false, showUpdating: false };
  }
  // Query desligada (enabled=false, ex.: comparativo no drill-down de
  // turno): não vai buscar nesta montagem — não trava a tela em skeleton.
  if (
    !query.isFetchedAfterMount &&
    !query.isFetching &&
    query.fetchStatus === "idle"
  ) {
    return { showSkeleton: false, showUpdating: false };
  }
  if (!query.isFetchedAfterMount) {
    return { showSkeleton: true, showUpdating: false };
  }
  return {
    showSkeleton: false,
    showUpdating: !!query.isFetching,
  };
}

/** Gate de uma tela que depende de várias queries ao mesmo tempo. */
export function pdvFreshGateAll(queries: PdvFreshQueryState[]): PdvFreshGate {
  const gates = queries.map(pdvFreshGate);
  return {
    showSkeleton: gates.some((g) => g.showSkeleton),
    showUpdating:
      !gates.some((g) => g.showSkeleton) && gates.some((g) => g.showUpdating),
  };
}
