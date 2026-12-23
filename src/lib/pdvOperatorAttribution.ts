/**
 * Atribuição da venda de comanda/mesa (P0 reteste garçom 22/12/2026).
 *
 * O fechamento grava em `orders.metadata.waiter_breakdown` quanto cada
 * garçom lançou na comanda (soma dos itens dele). A Produtividade por
 * Operador rateia cada movimento de venda por essa proporção — dois
 * garçons na mesma mesa não colapsam num só nem caem em "Sem operador".
 * Sem breakdown (venda de balcão ou comanda antiga), vale o operador do
 * movimento / quem criou, como antes.
 */
export interface WaiterBreakdownEntry {
  operator_id: string;
  operator_name?: string | null;
  amount: number;
}

export interface OperatorSaleShare {
  key: string;
  operatorId: string | null;
  userId: string | null;
  name: string | null;
  amount: number;
}

export function waiterBreakdownOf(order: any): WaiterBreakdownEntry[] {
  const raw = order?.metadata?.waiter_breakdown;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((e: any) => ({
      operator_id: String(e?.operator_id ?? ""),
      operator_name: e?.operator_name ?? null,
      amount: Number(e?.amount ?? 0),
    }))
    .filter((e) => e.operator_id && e.amount > 0);
}

/** Rateia um movimento de venda entre os garçons da comanda. */
export function allocateOperatorSale(movement: any): OperatorSaleShare[] {
  const amount = Number(movement?.amount ?? 0);
  const breakdown = waiterBreakdownOf(movement?.orders);
  const breakdownTotal = breakdown.reduce((s, e) => s + e.amount, 0);
  if (breakdown.length > 0 && breakdownTotal > 0) {
    return breakdown.map((e) => ({
      key: e.operator_id,
      operatorId: e.operator_id,
      userId: null,
      name: e.operator_name ?? null,
      amount: (amount * e.amount) / breakdownTotal,
    }));
  }
  const meta = movement?.orders?.metadata ?? {};
  const operatorId =
    movement?.operator_id ??
    meta.waiter_operator_id ??
    meta.opened_by_operator_id ??
    meta.cashier_operator_id ??
    null;
  const userId = operatorId ? null : (movement?.created_by ?? null);
  const name =
    meta.waiter_operator_name ??
    meta.opened_by_operator_name ??
    meta.cashier_operator_name ??
    null;
  return [
    {
      key: operatorId || userId || (name ? `nome:${name}` : "sem-operador"),
      operatorId,
      userId,
      name,
      amount,
    },
  ];
}

/** Linha de contexto da venda de comanda para o Histórico. */
export function tabSaleContextLabel(order: any): string | null {
  if (!order) return null;
  const meta = order.metadata ?? {};
  const parts: string[] = [];
  const tableLabel = meta.table_label || order.table_identifier;
  if (tableLabel) parts.push(String(tableLabel));
  else if (meta.tab_code) parts.push(`Comanda #${meta.tab_code}`);
  else if (order.pdv_tab_id || meta.tab_id) parts.push("Comanda");
  if (meta.customer_name) parts.push(`cliente ${meta.customer_name}`);
  const waiterNames = waiterBreakdownOf(order)
    .map((e) => e.operator_name)
    .filter(Boolean) as string[];
  const waiter =
    waiterNames.length > 0
      ? [...new Set(waiterNames)].join(" + ")
      : meta.waiter_operator_name || meta.opened_by_operator_name;
  if (waiter) parts.push(`garçom ${waiter}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}
