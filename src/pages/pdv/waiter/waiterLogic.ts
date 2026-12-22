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

export function waiterServiceFee(
  subtotal: number,
  config: { enabled?: boolean; percent?: number } | null | undefined,
): number {
  if (!config?.enabled) return 0;
  const percent = Math.min(30, Math.max(0, Number(config.percent ?? 10)));
  return Math.round(Math.max(0, subtotal) * percent) / 100;
}

export function waiterTabTotal(
  items: Array<{ quantity: number; unit_price: number }>,
  config: { enabled?: boolean; percent?: number } | null | undefined,
): { subtotal: number; serviceFee: number; total: number } {
  const subtotal = Math.round(
    items.reduce(
      (sum, item) => sum + Number(item.quantity) * Number(item.unit_price),
      0,
    ) * 100,
  ) / 100;
  const serviceFee = waiterServiceFee(subtotal, config);
  return { subtotal, serviceFee, total: Math.round((subtotal + serviceFee) * 100) / 100 };
}

export function newWaiterKey(prefix = "waiter"): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}:${random}`;
}
