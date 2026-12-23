/**
 * Atribuição da venda de comanda/mesa — regra única (23/12/2026):
 * caixa que fechou, garçom da comanda e gerente autorizador são
 * campos separados, sem um sobrescrever o outro.
 * - Produtividade por Operador = caixa que fechou
 *   (metadata.cashier_operator_*); venda antiga sem esse campo cai
 *   no operador do movimento, como antes.
 * - Produtividade por Garçom = waiter_breakdown (quanto cada garçom
 *   lançou), rateado sobre o total da venda.
 * As duas visões fecham cada uma com o seu total, sem dupla contagem
 * dentro da mesma visão.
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
  const meta = movement?.orders?.metadata ?? {};
  // Caixa que fechou manda; garçom não sobrescreve o operador.
  const operatorId =
    meta.cashier_operator_id ??
    movement?.operator_id ??
    meta.waiter_operator_id ??
    meta.opened_by_operator_id ??
    null;
  const userId = operatorId ? null : (movement?.created_by ?? null);
  const name =
    meta.cashier_operator_name ??
    (meta.cashier_operator_id ? null : meta.waiter_operator_name) ??
    meta.opened_by_operator_name ??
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
  if (meta.cashier_operator_name) {
    parts.push(`caixa ${meta.cashier_operator_name}`);
  }
  const authorizer = meta.authorized_by_name
    || meta.discount_authorized_by_name;
  if (authorizer) parts.push(`autorizado por ${authorizer}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Rateia o total de uma venda de comanda entre os garçons que
 * lançaram. O breakdown guarda o valor PRÉ-desconto lançado por
 * cada garçom; a parte de cada um no total cobrado é proporcional
 * ao subtotal (desconto e taxa acompanham a proporção) — item
 * lançado no caixa não vira venda do garçom. Sem breakdown
 * (comanda aberta pelo garçom e itens lançados no caixa, ou venda
 * anterior ao breakdown), a comanda é do garçom que abriu: total
 * inteiro para ele, contando a comanda (P0 reteste 23/12/2026 —
 * o relatório subcontava comandas e valor).
 */
export function allocateWaiterSale(order: any): OperatorSaleShare[] {
  const total = Number(order?.total_price ?? 0);
  if (total <= 0) return [];
  const breakdown = waiterBreakdownOf(order);
  const breakdownTotal = breakdown.reduce((s, e) => s + e.amount, 0);
  if (breakdown.length === 0 || breakdownTotal <= 0) {
    const meta = order?.metadata ?? {};
    const waiterId = meta.waiter_operator_id ?? meta.opened_by_operator_id ?? null;
    const waiterName = meta.waiter_operator_name ?? meta.opened_by_operator_name ?? null;
    if (!waiterId && !waiterName) return [];
    return [{
      key: waiterId || `nome:${waiterName}`,
      operatorId: waiterId,
      userId: null,
      name: waiterName,
      amount: Math.round(total * 100) / 100,
    }];
  }
  const subtotal = Number(order?.subtotal ?? 0);
  const base = subtotal > breakdownTotal ? subtotal : breakdownTotal;
  const coversAll = base === breakdownTotal;
  let allocated = 0;
  return breakdown.map((e, i) => {
    const amount = coversAll && i === breakdown.length - 1
      ? Math.round((total - allocated) * 100) / 100
      : Math.round((total * e.amount / base) * 100) / 100;
    allocated = Math.round((allocated + amount) * 100) / 100;
    return {
      key: e.operator_id,
      operatorId: e.operator_id,
      userId: null,
      name: e.operator_name ?? null,
      amount,
    };
  });
}
