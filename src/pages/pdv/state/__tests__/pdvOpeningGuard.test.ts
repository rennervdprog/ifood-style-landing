import { describe, it, expect } from "vitest";
import {
  DEFAULT_OPENING_AMOUNT_LIMIT,
  openingGuard,
  openingGuardWarning,
  parseOpeningLimit,
} from "../pdvOpeningGuard";

// Item 3 (reteste 19/12/2026 22h): abrir com R$ 999.999,99 de troco
// era aceito sem aviso. Agora valor muito alto ou muito acima do
// último fechamento pede confirmação extra + PIN do gerente, com
// limite configurável sem travar a loja legítima.

describe("parseOpeningLimit (config em stores.settings)", () => {
  it("ausente/inválido volta ao padrão de R$ 1.000, nunca sem limite", () => {
    expect(parseOpeningLimit(null)).toBe(DEFAULT_OPENING_AMOUNT_LIMIT);
    expect(parseOpeningLimit({})).toBe(1000);
    expect(parseOpeningLimit({ pdv_opening_amount_limit: null })).toBe(1000);
    expect(parseOpeningLimit({ pdv_opening_amount_limit: 0 })).toBe(1000);
    expect(parseOpeningLimit({ pdv_opening_amount_limit: -5 })).toBe(1000);
    expect(parseOpeningLimit({ pdv_opening_amount_limit: "abc" })).toBe(1000);
  });
  it("configurado vale (loja que abre com mais troco)", () => {
    expect(parseOpeningLimit({ pdv_opening_amount_limit: 2500 })).toBe(2500);
    expect(parseOpeningLimit({ pdv_opening_amount_limit: "500" })).toBe(500);
  });
});

describe("openingGuard", () => {
  it("abertura normal continua rápida: sem PIN", () => {
    expect(
      openingGuard({ openingAmount: 0, limit: 1000, lastClosingAmount: 800 }),
    ).toEqual({ needsManagerPin: false, reasons: [], invalid: false });
    expect(
      openingGuard({ openingAmount: 200, limit: 1000, lastClosingAmount: 150 }),
    ).toEqual({ needsManagerPin: false, reasons: [], invalid: false });
    // Exatamente no limite abre normal.
    expect(
      openingGuard({ openingAmount: 1000, limit: 1000, lastClosingAmount: null })
        .needsManagerPin,
    ).toBe(false);
  });

  it("aceite: R$ 999.999,99 pede confirmação extra + PIN", () => {
    const r = openingGuard({
      openingAmount: 999999.99,
      limit: 1000,
      lastClosingAmount: null,
    });
    expect(r.needsManagerPin).toBe(true);
    expect(r.reasons).toContain("valor_alto");
  });

  it("um centavo acima do limite já pede", () => {
    expect(
      openingGuard({ openingAmount: 1000.01, limit: 1000, lastClosingAmount: null })
        .needsManagerPin,
    ).toBe(true);
  });

  it("muito acima do último fechamento pede, mesmo abaixo do limite", () => {
    // Último fechamento R$ 100: salto tolerado até R$ 600.
    expect(
      openingGuard({ openingAmount: 600, limit: 1000, lastClosingAmount: 100 })
        .needsManagerPin,
    ).toBe(false);
    const r = openingGuard({
      openingAmount: 600.01,
      limit: 1000,
      lastClosingAmount: 100,
    });
    expect(r.needsManagerPin).toBe(true);
    expect(r.reasons).toEqual(["acima_do_ultimo_fechamento"]);
  });

  it("abrir com menos que o fechamento é rotina: sem PIN", () => {
    expect(
      openingGuard({ openingAmount: 100, limit: 1000, lastClosingAmount: 5000 })
        .needsManagerPin,
    ).toBe(false);
  });

  it("limite configurado maior libera a loja legítima", () => {
    expect(
      openingGuard({ openingAmount: 2000, limit: 2500, lastClosingAmount: 1800 })
        .needsManagerPin,
    ).toBe(false);
  });

  it("aviso não revela o valor do último fechamento", () => {
    const text = openingGuardWarning(
      ["acima_do_ultimo_fechamento"],
      "R$ 900,00",
    );
    expect(text).toContain("R$ 900,00");
    expect(text).not.toContain("100");
  });
});
