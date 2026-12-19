/**
 * Reconciliação do PDV (item 5 do teste do operador, 19/12/2026).
 *
 * Fonte única das contas que precisam bater centavo a centavo entre
 * Histórico, Relatórios, Financeiro e fechamento:
 *
 * - Venda dividida gera UM movimento por forma de pagamento, mas é UMA
 *   venda. Contagem (cabeçalho, lista, hora/pico, produtividade) é por
 *   pedido distinto (+ movimentos sem pedido, legado/offline).
 * - Detalhamento por pagamento soma exatamente o total: usa as pernas
 *   (`payments`) quando elas fecham o total do pedido; senão cai na
 *   forma principal com o total inteiro (nunca omite método nem duplica).
 * - Lucro abate o desconto: o desconto do pedido é rateado entre os
 *   itens pela participação na receita. Item sem custo fica fora do
 *   lucro e entra no aviso (`qtyWithoutCost`). Produto por peso: custo
 *   cadastrado é por kg e a baixa é `weight_grams/1000` kg.
 */

export const roundCents = (v: number): number =>
  Math.round((Number(v) || 0) * 100) / 100;

/** Movimentos de venda de uma lista (exclui cancelados quando informado). */
export function saleMovements(
  movements: any[],
  canceledOrderIds?: Set<string> | null,
): any[] {
  return (movements || []).filter(
    (m: any) =>
      m?.type === "sale" &&
      !(m.order_id && canceledOrderIds?.has(m.order_id)),
  );
}

/** Conta VENDAS (pedidos distintos), não pernas de pagamento. */
export function countSales(movements: any[]): number {
  const ids = new Set<string>();
  let semPedido = 0;
  (movements || []).forEach((m: any) => {
    if (m?.order_id) ids.add(m.order_id);
    else semPedido += 1;
  });
  return ids.size + semPedido;
}

/**
 * Vendas por hora contando cada pedido uma vez (na hora do primeiro
 * movimento dele). Aceita movimentos ou pedidos (sem order_id, cada
 * linha é uma venda).
 */
export function countSalesByHour(rows: any[]): Record<number, number> {
  const byHour: Record<number, number> = {};
  const seen = new Set<string>();
  (rows || []).forEach((r: any) => {
    if (r?.order_id) {
      if (seen.has(r.order_id)) return;
      seen.add(r.order_id);
    }
    const h = new Date(r.created_at).getHours();
    if (Number.isNaN(h)) return;
    byHour[h] = (byHour[h] || 0) + 1;
  });
  return byHour;
}

/**
 * Junta as pernas de pagamento da mesma venda numa linha só (lista do
 * Histórico): valor somado e `legs` com cada forma. Movimentos que não
 * são venda (ou sem pedido) passam intactos, na ordem original.
 */
export function mergeSaleMovements(movements: any[]): any[] {
  const merged: any[] = [];
  const byOrder = new Map<string, any>();
  (movements || []).forEach((m: any) => {
    if (m?.type !== "sale" || !m.order_id) {
      merged.push(m);
      return;
    }
    const prev = byOrder.get(m.order_id);
    if (!prev) {
      const row = {
        ...m,
        amount: Number(m.amount || 0),
        legs: [{ method: m.payment_method || "outros", amount: Number(m.amount || 0) }],
      };
      byOrder.set(m.order_id, row);
      merged.push(row);
      return;
    }
    prev.amount = roundCents(prev.amount + Number(m.amount || 0));
    prev.legs.push({
      method: m.payment_method || "outros",
      amount: Number(m.amount || 0),
    });
  });
  return merged;
}

/** Detalhamento por forma a partir dos movimentos (soma = total dos movimentos). */
export function byPaymentFromMovements(movements: any[]): Record<string, number> {
  const byPayment: Record<string, number> = {};
  (movements || []).forEach((m: any) => {
    const k = m.payment_method || "outros";
    byPayment[k] = roundCents((byPayment[k] || 0) + Number(m.amount || 0));
  });
  return byPayment;
}

/**
 * Detalhamento por forma a partir dos pedidos — soma exatamente
 * `sum(total_price)`: pernas só valem quando fecham o total do pedido
 * (tolerância de 1 centavo, com o resíduo ajustado na maior perna);
 * pedido legado sem pernas (ou pernas que não fecham) entra inteiro na
 * forma principal.
 */
export function byPaymentFromOrders(orders: any[]): Record<string, number> {
  const byPayment: Record<string, number> = {};
  const add = (method: string, amount: number) => {
    byPayment[method] = roundCents((byPayment[method] || 0) + amount);
  };
  (orders || []).forEach((o: any) => {
    const total = roundCents(Number(o.total_price || 0));
    const legs = Array.isArray(o.payments)
      ? o.payments.filter((p: any) => Number(p?.amount || 0) !== 0)
      : [];
    const legsSum = roundCents(
      legs.reduce((s: number, p: any) => s + Number(p.amount || 0), 0),
    );
    if (legs.length > 0 && Math.abs(legsSum - total) <= 0.01) {
      const residue = roundCents(total - legsSum);
      let adjusted = false;
      const biggest = legs.reduce(
        (best: any, p: any) =>
          Math.abs(Number(p.amount || 0)) > Math.abs(Number(best?.amount || 0)) ? p : best,
        legs[0],
      );
      legs.forEach((p: any) => {
        let amount = Number(p.amount || 0);
        if (!adjusted && residue !== 0 && p === biggest) {
          amount = roundCents(amount + residue);
          adjusted = true;
        }
        add(p?.method || "outros", amount);
      });
    } else {
      add(o.payment_method || "outros", total);
    }
  });
  return byPayment;
}

export interface PdvProdutoLucro {
  name: string;
  /** Quantidade vendida: unidades, ou kg quando o produto é por peso. */
  qty: number;
  soldByWeight: boolean;
  /** Receita líquida (já abatido o rateio do desconto do pedido). */
  revenue: number;
  cost: number;
  profit: number;
  hasCost: boolean;
}

export interface PdvLucro {
  totalCost: number;
  /** Receita líquida só dos itens com custo conhecido. */
  revenueWithCost: number;
  grossProfit: number;
  /** Itens vendidos sem custo cadastrado (fora do lucro, com aviso). */
  qtyWithoutCost: number;
  products: PdvProdutoLucro[];
}

/**
 * Lucro bruto abatendo desconto. O desconto de cada pedido é rateado
 * entre os itens proporcionalmente à receita bruta de cada um; assim
 * `revenueWithCost - totalCost` já é o lucro depois do desconto, e a
 * soma das receitas líquidas de todos os itens fecha com
 * `subtotal - desconto` (centavo a centavo, resíduo na maior linha).
 */
export function calcPdvLucro(
  orders: any[],
  costMap: Map<string, number> | undefined | null,
): PdvLucro {
  const productMap = new Map<string, PdvProdutoLucro>();
  let totalCost = 0;
  let revenueWithCost = 0;
  let qtyWithoutCost = 0;

  (orders || []).forEach((o: any) => {
    const items = (o.order_items || []) as any[];
    const lines = items.map((item: any) => {
      const qty = Number(item.quantity || 1);
      const grams = Number(item.metadata?.weight_grams) || 0;
      const soldByWeight = grams > 0;
      // Por peso: unit_price já é o total da pesagem; quantidade da
      // linha é o nº de pesagens. Custo cadastrado é por kg.
      const gross = roundCents(Number(item.unit_price || 0) * qty);
      const costQty = soldByWeight ? (grams / 1000) * qty : qty;
      const displayQty = soldByWeight ? (grams / 1000) * qty : qty;
      return { item, qty, gross, costQty, displayQty, soldByWeight };
    });
    const subtotalLines = roundCents(lines.reduce((s, l) => s + l.gross, 0));
    const discount = Math.min(
      Math.max(Number(o.pdv_discount || 0), 0),
      subtotalLines,
    );
    // Rateio do desconto com resíduo de centavo na maior linha, para a
    // soma líquida fechar exatamente com subtotal - desconto.
    const shares = lines.map((l) =>
      subtotalLines > 0 ? roundCents((discount * l.gross) / subtotalLines) : 0,
    );
    const shareSum = roundCents(shares.reduce((s, v) => s + v, 0));
    const residue = roundCents(discount - shareSum);
    if (residue !== 0 && lines.length > 0) {
      let biggest = 0;
      lines.forEach((l, i) => {
        if (l.gross > lines[biggest].gross) biggest = i;
      });
      shares[biggest] = roundCents(shares[biggest] + residue);
    }

    lines.forEach((l, i) => {
      const name = l.item.products?.name || "Item";
      const key = `${name}|${l.soldByWeight ? "kg" : "un"}`;
      if (!productMap.has(key)) {
        productMap.set(key, {
          name,
          qty: 0,
          soldByWeight: l.soldByWeight,
          revenue: 0,
          cost: 0,
          profit: 0,
          hasCost: false,
        });
      }
      const entry = productMap.get(key)!;
      const net = roundCents(l.gross - shares[i]);
      entry.qty = Math.round((entry.qty + l.displayQty) * 1000) / 1000;
      entry.revenue = roundCents(entry.revenue + net);

      const unitCost = l.item.product_id
        ? costMap?.get(l.item.product_id)
        : undefined;
      if (unitCost === undefined) {
        qtyWithoutCost += l.qty;
      } else {
        const cost = roundCents(unitCost * l.costQty);
        entry.hasCost = true;
        entry.cost = roundCents(entry.cost + cost);
        entry.profit = roundCents(entry.profit + net - cost);
        totalCost = roundCents(totalCost + cost);
        revenueWithCost = roundCents(revenueWithCost + net);
      }
    });
  });

  return {
    totalCost,
    revenueWithCost,
    grossProfit: roundCents(revenueWithCost - totalCost),
    qtyWithoutCost,
    products: Array.from(productMap.values()).sort((a, b) => b.revenue - a.revenue),
  };
}
