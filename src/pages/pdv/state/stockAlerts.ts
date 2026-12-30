/**
 * Alertas da lista de estoque (pacote P0, PR 1 — 30/12/2026).
 *
 * Fonte única da derivação dos 3 alertas que a tela de Estoque
 * mostra em chips filtráveis:
 * - baixo: controle ligado e quantidade <= mínimo (mesma regra da
 *   RPC get_low_stock_products);
 * - vencendo: validade simples do produto dentro da janela
 *   escolhida na tela (7/15/30 dias, sem persistir) ou já vencida.
 *   Vencido só alerta, nunca bloqueia a venda;
 * - sem custo: produto vendável ativo sem linha em product_costs
 *   (decisão aprovada: conta todos os vendáveis ativos, com ou sem
 *   controle de estoque; insumo não é vendável e fica fora).
 *
 * Datas são comparadas por dia civil local (YYYY-MM-DD), sem hora:
 * "vence hoje" é 0, ontem é -1, daqui a 7 dias é 7.
 */

export type StockAlertFilter = "todos" | "baixo" | "vencendo" | "sem_custo";

export const EXPIRY_WINDOWS = [7, 15, 30] as const;
export type ExpiryWindow = (typeof EXPIRY_WINDOWS)[number];

export interface StockAlertItem {
  product_id: string;
  track_stock: boolean;
  quantity: number;
  min_quantity: number;
  expiry_date?: string | null;
  is_ingredient?: boolean;
}

/** Dia civil local de uma data, como YYYY-MM-DD comparável. */
export function localDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Dias até a validade (negativo = vencido), ou null sem validade
 * válida. Aceita "YYYY-MM-DD" e timestamps ISO (usa o dia civil
 * gravado, sem converter fuso: a coluna é date).
 */
export function daysUntilExpiry(
  expiryDate: string | null | undefined,
  today: Date = new Date(),
): number | null {
  if (!expiryDate) return null;
  const day = String(expiryDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [y, m, d] = day.split("-").map(Number);
  const target = Date.UTC(y, m - 1, d);
  const [ty, tm, td] = localDayKey(today).split("-").map(Number);
  const base = Date.UTC(ty, tm - 1, td);
  return Math.round((target - base) / 86_400_000);
}

export function isLowStock(item: StockAlertItem): boolean {
  return item.track_stock && Number(item.quantity) <= Number(item.min_quantity);
}

export function isExpiring(
  item: StockAlertItem,
  windowDays: number,
  today: Date = new Date(),
): boolean {
  const days = daysUntilExpiry(item.expiry_date, today);
  return days !== null && days <= windowDays;
}

export function hasNoCost(
  item: StockAlertItem,
  costMap: Map<string, number> | undefined,
): boolean {
  if (item.is_ingredient) return false;
  // Sem mapa lido (erro/carregando) não inventa alerta: a tela
  // mostra o erro de custo no resumo em vez de marcar tudo.
  if (!costMap) return false;
  return !costMap.has(item.product_id);
}

export function matchesAlertFilter(
  item: StockAlertItem,
  filter: StockAlertFilter,
  ctx: {
    windowDays: number;
    costMap: Map<string, number> | undefined;
    today?: Date;
  },
): boolean {
  switch (filter) {
    case "baixo":
      return isLowStock(item);
    case "vencendo":
      return isExpiring(item, ctx.windowDays, ctx.today);
    case "sem_custo":
      return hasNoCost(item, ctx.costMap);
    default:
      return true;
  }
}

export interface StockAlertCounts {
  todos: number;
  baixo: number;
  vencendo: number;
  semCusto: number;
}

/**
 * Contagens dos chips sobre os itens do segmento atual. `baixo`
 * aceita o total já recortado pela tela (produtos + variantes
 * boutique), porque variante não é StockAlertItem.
 */
export function countStockAlerts(
  items: StockAlertItem[],
  ctx: {
    windowDays: number;
    costMap: Map<string, number> | undefined;
    today?: Date;
    lowOverride?: number;
  },
): StockAlertCounts {
  return {
    todos: items.length,
    baixo:
      ctx.lowOverride ??
      items.filter((i) => isLowStock(i)).length,
    vencendo: items.filter((i) => isExpiring(i, ctx.windowDays, ctx.today)).length,
    semCusto: items.filter((i) => hasNoCost(i, ctx.costMap)).length,
  };
}

/** Rótulo do selo de validade: vencido, hoje, amanhã ou em X dias. */
export function expiryBadgeLabel(daysLeft: number): string {
  if (daysLeft < 0) {
    const n = Math.abs(daysLeft);
    return n === 1 ? "Vencido ontem" : `Vencido há ${n} dias`;
  }
  if (daysLeft === 0) return "Vence hoje";
  if (daysLeft === 1) return "Vence amanhã";
  return `Vence em ${daysLeft} dias`;
}

/** "2027-01-05" -> "05/01/2027" para exibição; inválido devolve "". */
export function formatExpiryDate(expiryDate: string | null | undefined): string {
  if (!expiryDate) return "";
  const day = String(expiryDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "";
  const [y, m, d] = day.split("-");
  return `${d}/${m}/${y}`;
}
