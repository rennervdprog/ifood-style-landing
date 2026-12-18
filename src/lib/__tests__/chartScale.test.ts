import { describe, it, expect } from "vitest";
import { computeBarChartYMax, formatAxisValue } from "@/lib/chartScale";

describe("computeBarChartYMax (escala do Faturamento por dia)", () => {
  it("teto fica acima do maior dia, sem cortar o pico", () => {
    expect(computeBarChartYMax([100, 978.98, 0, 368.78])).toBe(1250);
    expect(computeBarChartYMax([350])).toBe(400);
  });

  it("valor pequeno não infla a escala (barra não some)", () => {
    expect(computeBarChartYMax([12, 0, 3])).toBe(15);
    expect(computeBarChartYMax([5, 1])).toBe(6);
    expect(computeBarChartYMax([1])).toBe(2);
  });

  it("dia sem venda é 0 e não muda o teto", () => {
    expect(computeBarChartYMax([0, 0, 200, 0])).toBe(250);
  });

  it("tudo zero / vazio → 100 (nunca teto 0)", () => {
    expect(computeBarChartYMax([])).toBe(100);
    expect(computeBarChartYMax([0, 0])).toBe(100);
  });

  it("proporcional: dobrar o pico dobra (aprox.) o teto", () => {
    const a = computeBarChartYMax([400]);
    const b = computeBarChartYMax([800]);
    expect(b).toBeGreaterThan(a);
    expect(b / a).toBeLessThanOrEqual(2.5);
  });
});

describe("formatAxisValue", () => {
  it("rótulos curtos e legíveis", () => {
    expect(formatAxisValue(0)).toBe("0");
    expect(formatAxisValue(250)).toBe("250");
    expect(formatAxisValue(1000)).toBe("1k");
    expect(formatAxisValue(1500)).toBe("1,5k");
  });
});
