import { describe, it, expect } from "vitest";
import { getCanceledOrderIds } from "@/components/pdv/usePdvTurnoResumo";

const SALE = (order_id: string) => ({ type: "sale", amount: 100, order_id });
const CANCELLATION = (order_id: string) => ({ type: "cancellation", amount: -100, order_id });
const ORDER = (id: string, status: string) => ({ id, status });

describe("getCanceledOrderIds (D2)", () => {
  it("movimento 'cancellation' marca o pedido como cancelado", () => {
    const ids = getCanceledOrderIds([SALE("a"), CANCELLATION("a"), SALE("b")], []);
    expect([...ids].sort()).toEqual(["a"]);
  });

  it("orders.status='cancelado' marca o pedido mesmo sem movimento (RPC sem o movimento)", () => {
    const ids = getCanceledOrderIds([SALE("a"), SALE("b")], [ORDER("a", "cancelado"), ORDER("b", "finalizado")]);
    expect([...ids].sort()).toEqual(["a"]);
  });

  it("união das duas fontes: cancelado por um lado ou pelo outro", () => {
    const ids = getCanceledOrderIds(
      [SALE("a"), CANCELLATION("a"), SALE("b"), SALE("c")],
      [ORDER("b", "cancelado"), ORDER("c", "finalizado")]
    );
    expect([...ids].sort()).toEqual(["a", "b"]);
  });

  it("sem cancelamento → conjunto vazio; movimento 'sale' nunca marca", () => {
    expect([...getCanceledOrderIds([SALE("a")], [ORDER("a", "finalizado")])]).toEqual([]);
    expect([...getCanceledOrderIds([], [])]).toEqual([]);
  });

  it("tolerante a entradas ausentes ou sem order_id", () => {
    const ids = getCanceledOrderIds(
      [{ type: "cancellation" }, { type: "cancellation", order_id: null }] as any[],
      null
    );
    expect([...ids]).toEqual([]);
    expect([...getCanceledOrderIds(undefined as any, undefined)]).toEqual([]);
  });
});
