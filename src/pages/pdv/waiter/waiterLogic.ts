export interface WaiterAddonItem {
  id: string;
  group_id: string;
  name: string;
  price: number;
  sort_order: number;
}

export interface WaiterAddonGroup {
  id: string;
  product_id: string;
  name: string;
  min_select: number;
  max_select: number;
  sort_order: number;
  price_replaces_base?: boolean;
  items: WaiterAddonItem[];
}

export interface WaiterProduct {
  id: string;
  name: string;
  price: number;
  printer_target?: string | null;
  sort_order?: number;
}

export interface WaiterDraftItem {
  key: string;
  product: WaiterProduct;
  quantity: number;
  addons: WaiterAddonItem[];
  observations: string;
}

export function waiterGroupsForProduct(
  groups: WaiterAddonGroup[],
  productId: string,
): WaiterAddonGroup[] {
  const seen = new Set<string>();
  return groups
    .filter((group) => group.product_id === productId)
    .filter((group) => {
      if (seen.has(group.id)) return false;
      seen.add(group.id);
      return true;
    })
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
}

export function waiterDraftUnitPrice(
  product: WaiterProduct,
  groups: WaiterAddonGroup[],
  selected: WaiterAddonItem[],
): number {
  const groupById = new Map(groups.map((group) => [group.id, group]));
  let replaces: number | null = null;
  let extras = 0;
  for (const addon of selected) {
    if (groupById.get(addon.group_id)?.price_replaces_base) {
      replaces = replaces === null
        ? Number(addon.price)
        : Math.min(replaces, Number(addon.price));
    } else {
      extras += Number(addon.price);
    }
  }
  return Math.round(((replaces ?? Number(product.price)) + extras) * 100) / 100;
}

export function waiterMissingRequiredGroup(
  groups: WaiterAddonGroup[],
  selected: WaiterAddonItem[],
): WaiterAddonGroup | null {
  for (const group of groups) {
    const count = selected.filter((addon) => addon.group_id === group.id).length;
    if (count < Math.max(0, group.min_select || 0)) return group;
  }
  return null;
}

export interface PdvServiceFeeConfig {
  enabled?: boolean;
  percent?: number;
}

export interface PdvTabTotals {
  subtotal: number;
  discount: number;
  serviceFeeEnabled: boolean;
  serviceFeePercent: number;
  serviceFee: number;
  total: number;
}

const roundCents = (value: number) => Math.round(value * 100) / 100;

/**
 * Fonte única da conta da comanda (caixa, garçom, fechamento):
 * total = subtotal − desconto + taxa sobre (subtotal − desconto),
 * idêntico ao servidor. A taxa vale a da ABERTURA da comanda
 * (snapshot em pdv_tabs.service_fee_*; decisão do Renner em
 * 23/12/2026): mudar a configuração da loja só afeta comandas
 * novas, nunca recalcula silenciosamente uma comanda aberta.
 */
export function pdvTabTotals(
  subtotal: number,
  config: PdvServiceFeeConfig | null | undefined,
  discount = 0,
): PdvTabTotals {
  const cleanSubtotal = roundCents(Math.max(0, Number(subtotal) || 0));
  const cleanDiscount = roundCents(
    Math.min(cleanSubtotal, Math.max(0, Number(discount) || 0)),
  );
  const serviceFeeEnabled = config?.enabled === true;
  const serviceFeePercent = Math.min(
    30,
    Math.max(0, Number(config?.percent ?? 10) || 0),
  );
  const serviceFee = serviceFeeEnabled
    ? roundCents(
        Math.max(0, cleanSubtotal - cleanDiscount) * serviceFeePercent / 100,
      )
    : 0;
  return {
    subtotal: cleanSubtotal,
    discount: cleanDiscount,
    serviceFeeEnabled,
    serviceFeePercent,
    serviceFee,
    total: roundCents(cleanSubtotal - cleanDiscount + serviceFee),
  };
}

/**
 * Configuração de taxa que vale para ESTA comanda: o snapshot da
 * abertura quando existe; sem snapshot (comanda anterior à
 * migration / front novo com banco antigo), a configuração atual
 * da loja — o mesmo fallback do servidor.
 */
export function tabServiceFeeConfig(
  tab: {
    service_fee_enabled?: boolean | null;
    service_fee_percent?: number | string | null;
  } | null | undefined,
  storeConfig: PdvServiceFeeConfig | null | undefined,
): PdvServiceFeeConfig {
  if (tab && tab.service_fee_enabled != null) {
    return {
      enabled: tab.service_fee_enabled === true,
      percent: Number(tab.service_fee_percent ?? 0) || 0,
    };
  }
  return storeConfig ?? {};
}

export function waiterServiceFee(
  subtotal: number,
  config: PdvServiceFeeConfig | null | undefined,
): number {
  return pdvTabTotals(subtotal, config).serviceFee;
}

export function waiterTabTotal(
  items: Array<{ quantity: number; unit_price: number }>,
  config: PdvServiceFeeConfig | null | undefined,
  discount = 0,
): { subtotal: number; serviceFee: number; total: number } {
  const subtotal = items.reduce(
    (sum, item) => sum + Number(item.quantity) * Number(item.unit_price),
    0,
  );
  const totals = pdvTabTotals(subtotal, config, discount);
  return {
    subtotal: totals.subtotal,
    serviceFee: totals.serviceFee,
    total: totals.total,
  };
}

export function newWaiterKey(prefix = "waiter"): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}:${random}`;
}

/** Busca sem acento, igual ao caixa: "joao" acha "João". */
export function normalizeWaiterSearch(value: string | null | undefined): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function waiterMatchesSearch(
  query: string,
  ...values: Array<string | null | undefined>
): boolean {
  const needle = normalizeWaiterSearch(query);
  if (!needle) return true;
  return values.some((value) => normalizeWaiterSearch(value).includes(needle));
}

export interface WaiterNamedTabRef {
  id: string;
  table_id: string | null;
  code: string | null;
  customer_name: string | null;
}

/** Comandas abertas com o mesmo nome: avisa, nunca junta sozinho. */
export function waiterSameNameTabs<T extends WaiterNamedTabRef>(
  tabs: T[],
  customerName: string,
): T[] {
  const needle = normalizeWaiterSearch(customerName);
  if (needle.length < 2) return [];
  return tabs.filter(
    (tab) => normalizeWaiterSearch(tab.customer_name) === needle,
  );
}

/** Título único nas duas telas: "Mesa 5" ou "João · #042". */
export function waiterTabTitle(
  tab: WaiterNamedTabRef,
  tableLabel: string | null | undefined,
): string {
  if (tab.table_id) return tableLabel || "Mesa";
  const name = (tab.customer_name ?? "").trim() || "Comanda no nome";
  return tab.code ? `${name} · #${tab.code}` : name;
}

/** Divisão por pessoas em centavos: resto explícito nas primeiras
 * parcelas (100,00 em 3 = 33,34 + 33,33 + 33,33; 64,79 em 2 =
 * 32,40 + 32,39). Soma sempre igual ao saldo dividido. */
export function splitPeopleAmounts(balance: number, people: number): number[] {
  const cents = Math.round(Math.max(0, Number(balance) || 0) * 100);
  const n = Math.max(1, Math.floor(Number(people) || 1));
  const base = Math.floor(cents / n);
  const rest = cents - base * n;
  return Array.from({ length: n }, (_, i) => (base + (i < rest ? 1 : 0)) / 100);
}

/**
 * Cotas restantes da divisão por pessoas, CONGELADAS no total da
 * comanda: as cotas originais são splitPeopleAmounts(total, pessoas)
 * e o já pago consome as cotas em ordem. Pagar a 1ª cota de
 * R$ 40,59 em 4 (10,15/10,15/10,15/10,14) deixa 10,15 + 10,15 +
 * 10,14 — nunca recalcula saldo/4 (P2 reteste 23/12/2026).
 * Soma das restantes = saldo, no centavo.
 */
export function remainingPeopleQuotas(
  total: number,
  paid: number,
  people: number,
): number[] {
  const quotas = splitPeopleAmounts(total, people);
  let paidCents = Math.round(Math.max(0, Number(paid) || 0) * 100);
  const remaining: number[] = [];
  for (const quota of quotas) {
    const quotaCents = Math.round(quota * 100);
    const covered = Math.min(quotaCents, paidCents);
    paidCents -= covered;
    const left = quotaCents - covered;
    if (left > 0) remaining.push(left / 100);
  }
  return remaining;
}

export interface TabItemShare {
  tabItemId: string;
  /** Parte do item no total (taxa/desconto proporcionais). */
  share: number;
  /** Já alocado em pagamentos parciais ativos. */
  paid: number;
  /** Saldo do item ainda cobrável. */
  remaining: number;
}

/** Saldo por item para "pagar itens selecionados": item pago não
 * pode ser cobrado duas vezes; soma dos shares fecha o total. */
export function tabItemShares(
  items: Array<{ id: string; quantity: number; unit_price: number }>,
  totals: { subtotal: number; total: number; balance?: number },
  payments: Array<{ allocations?: Array<{ tab_item_id: string; amount: number }> | null; voided_at?: string | null }>,
): TabItemShare[] {
  const paidByItem = new Map<string, number>();
  for (const payment of payments) {
    if (payment.voided_at) continue;
    for (const alloc of payment.allocations ?? []) {
      paidByItem.set(
        alloc.tab_item_id,
        roundCents((paidByItem.get(alloc.tab_item_id) ?? 0) + Number(alloc.amount || 0)),
      );
    }
  }
  const shares = items.map((item) => {
    const line = Number(item.quantity) * Number(item.unit_price);
    const share = totals.subtotal > 0
      ? roundCents((line / totals.subtotal) * totals.total)
      : 0;
    const paid = paidByItem.get(item.id) ?? 0;
    return {
      tabItemId: item.id,
      share,
      paid,
      remaining: roundCents(Math.max(0, share - paid)),
    };
  });
  // Ajuste de centavo do arredondamento proporcional no último item
  // com saldo, para a soma dos shares fechar o total.
  const diff = roundCents(totals.total - shares.reduce((s, x) => s + x.share, 0));
  if (diff !== 0 && shares.length > 0) {
    const idx = shares.length - 1;
    shares[idx] = {
      ...shares[idx],
      share: roundCents(shares[idx].share + diff),
      remaining: roundCents(Math.max(0, shares[idx].share + diff - shares[idx].paid)),
    };
  }
  // Parcial sem alocação (por pessoas/misto) já pagou parte da conta
  // sem marcar item: o saldo cobrável por item é proporcional ao
  // saldo real da comanda — selecionado/aplicado nunca passa do
  // saldo e o item aparece coberto parcialmente.
  const balance = totals.balance === undefined
    ? null
    : roundCents(Math.max(0, Number(totals.balance) || 0));
  const remainingSum = roundCents(shares.reduce((s, x) => s + x.remaining, 0));
  if (balance !== null && remainingSum > balance) {
    let assigned = 0;
    shares.forEach((share, idx) => {
      const remaining = idx === shares.length - 1
        ? roundCents(Math.max(0, balance - assigned))
        : roundCents(remainingSum > 0 ? (share.remaining / remainingSum) * balance : 0);
      assigned = roundCents(assigned + remaining);
      shares[idx] = {
        ...share,
        paid: roundCents(Math.max(0, share.share - remaining)),
        remaining,
      };
    });
  }
  return shares;
}
