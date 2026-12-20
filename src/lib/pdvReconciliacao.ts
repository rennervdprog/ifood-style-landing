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
 *
 * REGRA ÚNICA DE CENTAVOS (item 5, teste do operador 19/12/2026):
 * 1. Valor gravado da venda (total, perna de pagamento, desconto) já é
 *    centavo exato — soma exato, sem arredondar de novo.
 * 2. Valor DERIVADO com fração de centavo (custo por kg × peso vendido,
 *    custo × quantidade, rateio do desconto, quantidade em estoque ×
 *    preço/custo) NUNCA arredonda por venda, por item nem por produto.
 *    Acumula o valor bruto e arredonda UMA vez, no total exibido.
 *    Era o arredondamento por venda de peso (e por produto no estoque)
 *    que fazia lucro/custo e valor em estoque diferirem R$ 0,01 entre
 *    telas conforme o caminho da soma.
 * 3. Linha de detalhe (produto no ranking) recebe o centavo por maior
 *    resto (`allocateCents`), para a soma das linhas bater com o total
 *    exibido — detalhe e total nunca divergem R$ 0,01 sem explicação.
 * 4. Lucro exibido = receita líquida exibida − custo exibido (centavos
 *    exatos), e a soma do lucro dos produtos é esse mesmo lucro.
 * 5. Valor em estoque é sempre rotulado: a preço de venda e a custo
 *    são contas diferentes (`calcStockValues` devolve as duas).
 */

export const roundCents = (v: number): number => {
  const n = Number(v) || 0;
  // O epsilon corrige o erro de ponto flutuante de um valor que é
  // exatamente meio centavo (ex.: custo/kg × peso = R$ 1,005 gravado
  // como 1.0049999…): meio centavo arredonda para cima, sempre igual
  // em todas as telas.
  return (Math.sign(n) * Math.round(Math.abs(n) * 100 + 1e-7)) / 100;
};

/**
 * Reparte um total já arredondado (em reais, centavo exato) entre
 * linhas de valores brutos, pelo maior resto: cada linha fica a no
 * máximo R$ 0,01 do seu valor bruto e a soma das linhas é EXATAMENTE
 * o total. É o que faz o detalhe por produto bater com o total sem
 * arredondar cada linha por conta própria (regra 3 dos centavos).
 */
export function allocateCents(rawValues: number[], total: number): number[] {
  if (rawValues.length === 0) return [];
  const totalCents = Math.round((Number(total) || 0) * 100);
  const floors = rawValues.map((v) => Math.floor((Number(v) || 0) * 100 + 1e-7));
  let remaining = totalCents - floors.reduce((s, v) => s + v, 0);
  const byRemainder = rawValues
    .map((v, i) => ({ i, rest: (Number(v) || 0) * 100 - floors[i] }))
    .sort((a, b) => b.rest - a.rest);
  const cents = [...floors];
  // remaining fica entre 0 e o nº de linhas quando o total é o
  // arredondamento da soma bruta; o laço também cobre total forçado.
  let cursor = 0;
  while (remaining > 0 && byRemainder.length > 0) {
    cents[byRemainder[cursor % byRemainder.length].i] += 1;
    remaining -= 1;
    cursor += 1;
  }
  while (remaining < 0 && byRemainder.length > 0) {
    cents[byRemainder[byRemainder.length - 1 - (cursor % byRemainder.length)].i] -= 1;
    remaining += 1;
    cursor += 1;
  }
  return cents.map((c) => c / 100);
}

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
 * `revenueWithCost - totalCost` já é o lucro depois do desconto.
 *
 * Centavos (regra única no topo do arquivo): custo de peso
 * (custo/kg × kg), rateio do desconto e receita líquida acumulam
 * BRUTOS, sem arredondar por venda/item. Só o total exibido
 * arredonda, e as linhas de produto recebem o centavo por maior
 * resto — soma do custo/lucro/receita dos produtos = total da tela,
 * igual em Relatórios e no Financeiro (mesma função).
 */
export function calcPdvLucro(
  orders: any[],
  costMap: Map<string, number> | undefined | null,
): PdvLucro {
  interface RawEntry extends PdvProdutoLucro {
    rawRevenue: number;
    rawCost: number;
    rawProfit: number;
  }
  const productMap = new Map<string, RawEntry>();
  let rawTotalCost = 0;
  let rawRevenueWithCost = 0;
  let qtyWithoutCost = 0;

  (orders || []).forEach((o: any) => {
    const items = (o.order_items || []) as any[];
    const lines = items.map((item: any) => {
      const qty = Number(item.quantity || 1);
      const grams = Number(item.metadata?.weight_grams) || 0;
      const soldByWeight = grams > 0;
      // Por peso: unit_price já é o total da pesagem; quantidade da
      // linha é o nº de pesagens. Custo cadastrado é por kg.
      const gross = Number(item.unit_price || 0) * qty;
      const costQty = soldByWeight ? (grams / 1000) * qty : qty;
      const displayQty = soldByWeight ? (grams / 1000) * qty : qty;
      return { item, qty, gross, costQty, displayQty, soldByWeight };
    });
    const subtotalLines = lines.reduce((sum, l) => sum + l.gross, 0);
    const discount = Math.min(
      Math.max(Number(o.pdv_discount || 0), 0),
      Math.max(subtotalLines, 0),
    );
    // Rateio do desconto BRUTO (sem centavo por linha): a soma líquida
    // fecha com subtotal - desconto no agregado, e o arredondamento
    // acontece uma vez só, na exibição.
    const shares = lines.map((l) =>
      subtotalLines > 0 ? (discount * l.gross) / subtotalLines : 0,
    );

    lines.forEach((l, i) => {
      // Item 4 (boutique 20/12): variante separa a linha do
      // relatório — M Preto e G Preto não somam como um produto só.
      // Snapshot do metadata cobre vendas anteriores ao variant_id.
      const md = l.item.metadata || {};
      const variantParts = [
        l.item.product_variants?.size ?? md.apparel_size,
        l.item.product_variants?.color ?? md.apparel_color,
      ].filter(Boolean);
      const variantSku = l.item.product_variants?.sku ?? md.apparel_sku;
      const variantLabel = variantParts.length
        ? ` (${variantParts.join(" · ")}${variantSku ? ` · SKU ${variantSku}` : ""})`
        : variantSku
          ? ` (SKU ${variantSku})`
          : "";
      const name = `${l.item.products?.name || "Item"}${variantLabel}`;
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
          rawRevenue: 0,
          rawCost: 0,
          rawProfit: 0,
        });
      }
      const entry = productMap.get(key)!;
      const net = l.gross - shares[i];
      entry.qty = Math.round((entry.qty + l.displayQty) * 1000) / 1000;
      entry.rawRevenue += net;

      const unitCost = l.item.product_id
        ? costMap?.get(l.item.product_id)
        : undefined;
      if (unitCost === undefined) {
        qtyWithoutCost += l.qty;
      } else {
        // Custo BRUTO da linha (peso gera fração de centavo): somar
        // arredondado por venda era o R$ 0,01 que divergia entre telas.
        const cost = unitCost * l.costQty;
        entry.hasCost = true;
        entry.rawCost += cost;
        entry.rawProfit += net - cost;
        rawTotalCost += cost;
        rawRevenueWithCost += net;
      }
    });
  });

  const totalCost = roundCents(rawTotalCost);
  const revenueWithCost = roundCents(rawRevenueWithCost);
  const grossProfit = roundCents(revenueWithCost - totalCost);

  const entries = Array.from(productMap.values());
  // Detalhe por produto fechando com os totais exibidos (maior resto):
  // receita de todos os produtos, custo e lucro só dos que têm custo.
  const revenueLines = allocateCents(
    entries.map((e) => e.rawRevenue),
    roundCents(entries.reduce((sum, e) => sum + e.rawRevenue, 0)),
  );
  const withCost = entries.filter((e) => e.hasCost);
  const costLines = allocateCents(
    withCost.map((e) => e.rawCost),
    totalCost,
  );
  const profitLines = allocateCents(
    withCost.map((e) => e.rawProfit),
    grossProfit,
  );
  entries.forEach((entry, i) => {
    entry.revenue = revenueLines[i];
    const costIdx = withCost.indexOf(entry);
    entry.cost = costIdx >= 0 ? costLines[costIdx] : 0;
    entry.profit = costIdx >= 0 ? profitLines[costIdx] : 0;
  });

  return {
    totalCost,
    revenueWithCost,
    grossProfit,
    qtyWithoutCost,
    products: entries
      .map(({ rawRevenue, rawCost, rawProfit, ...product }) => product)
      .sort((a, b) => b.revenue - a.revenue),
  };
}

export interface PdvStockValueItem {
  /** Quantidade em estoque na unidade do preço (unidades ou kg). */
  quantity: number;
  /** Preço de venda (por unidade ou por kg). */
  salePrice: number;
  /** Custo cadastrado (por unidade ou por kg); ausente = sem custo. */
  costPrice?: number | null;
}

export interface PdvStockValues {
  /** Valor em estoque a PREÇO DE VENDA (todos os itens controlados). */
  saleValue: number;
  /**
   * Valor em estoque a CUSTO, só dos itens com custo cadastrado.
   * null quando nenhum item tem custo — nunca estima.
   */
  costValue: number | null;
  itemsWithCost: number;
  itemsWithoutCost: number;
}

/**
 * Valor em estoque nas duas bases, rotuladas (item 5): preço de venda
 * e custo são números diferentes e a tela mostra os dois. Mesma regra
 * de centavos do lucro: quantidade × preço/custo acumula bruto (peso
 * gera fração de centavo) e arredonda uma vez no total — somar produto
 * a produto já arredondado era o R$ 0,01 de diferença no estoque.
 */
export function calcStockValues(items: PdvStockValueItem[]): PdvStockValues {
  let rawSale = 0;
  let rawCost = 0;
  let itemsWithCost = 0;
  let itemsWithoutCost = 0;
  (items || []).forEach((item) => {
    const qty = Number(item.quantity) || 0;
    rawSale += qty * (Number(item.salePrice) || 0);
    if (item.costPrice === undefined || item.costPrice === null) {
      itemsWithoutCost += 1;
    } else {
      itemsWithCost += 1;
      rawCost += qty * (Number(item.costPrice) || 0);
    }
  });
  return {
    saleValue: roundCents(rawSale),
    costValue: itemsWithCost > 0 ? roundCents(rawCost) : null,
    itemsWithCost,
    itemsWithoutCost,
  };
}
