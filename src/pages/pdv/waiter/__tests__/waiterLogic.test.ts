import { describe, expect, it } from "vitest";
import {
  waiterDraftUnitPrice,
  waiterGroupsForProduct,
  waiterMissingRequiredGroup,
  waiterServiceFee,
  waiterTabTotal,
  type WaiterAddonGroup,
} from "@/pages/pdv/waiter/waiterLogic";

const groups: WaiterAddonGroup[] = [
  {
    id: "g1",
    product_id: "p1",
    name: "Ponto",
    min_select: 1,
    max_select: 1,
    sort_order: 1,
    items: [
      { id: "a1", group_id: "g1", name: "Ao ponto", price: 0, sort_order: 1 },
    ],
  },
  {
    id: "g2",
    product_id: "p1",
    name: "Extras",
    min_select: 0,
    max_select: 3,
    sort_order: 2,
    items: [
      { id: "a2", group_id: "g2", name: "Queijo extra", price: 6, sort_order: 1 },
    ],
  },
  {
    id: "g3",
    product_id: "p2",
    name: "Outro produto",
    min_select: 0,
    max_select: 1,
    sort_order: 1,
    items: [],
  },
];

describe("modo garçom", () => {
  it("só oferece grupos do produto, sem duplicar", () => {
    expect(waiterGroupsForProduct([...groups, groups[0]], "p1").map((g) => g.id))
      .toEqual(["g1", "g2"]);
  });

  it("exige grupo obrigatório e soma adicional", () => {
    const productGroups = waiterGroupsForProduct(groups, "p1");
    expect(waiterMissingRequiredGroup(productGroups, [])?.name).toBe("Ponto");
    expect(waiterMissingRequiredGroup(productGroups, [groups[0].items[0]])).toBeNull();
    expect(
      waiterDraftUnitPrice(
        { id: "p1", name: "Filé", price: 49.9 },
        productGroups,
        [groups[0].items[0], groups[1].items[0]],
      ),
    ).toBe(55.9);
  });

  it("taxa de serviço nasce desligada e só entra quando ligada", () => {
    expect(waiterServiceFee(100, null)).toBe(0);
    expect(waiterServiceFee(100, { enabled: false, percent: 10 })).toBe(0);
    expect(waiterServiceFee(55.9, { enabled: true, percent: 10 })).toBe(5.59);
    expect(waiterTabTotal(
      [{ quantity: 1, unit_price: 55.9 }],
      { enabled: true, percent: 10 },
    )).toEqual({ subtotal: 55.9, serviceFee: 5.59, total: 61.49 });
  });
});
