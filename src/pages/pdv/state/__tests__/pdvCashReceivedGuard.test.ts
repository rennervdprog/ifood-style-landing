import { describe, it, expect } from "vitest";
import {
  DEFAULT_CASH_RECEIVED_LIMIT,
  MAX_CASH_RECEIVED,
  cashReceivedFooterReason,
  cashReceivedGuard,
  cashReceivedWarning,
  parseCashReceivedLimit,
} from "../pdvCashReceivedGuard";

// Item 1 (resíduos 19/12/2026 23h): venda de R$ 52,13 com recebido
// absurdo confirmava direto e o recebido nem ia ao servidor.
describe("parseCashReceivedLimit (config em stores.settings)", () => {
  it("ausente/inválido volta ao padrão de R$ 1.000, nunca sem limite", () => {
    expect(parseCashReceivedLimit(null)).toBe(DEFAULT_CASH_RECEIVED_LIMIT);
    expect(parseCashReceivedLimit({})).toBe(1000);
    expect(parseCashReceivedLimit({ pdv_cash_received_limit: null })).toBe(1000);
    expect(parseCashReceivedLimit({ pdv_cash_received_limit: 0 })).toBe(1000);
    expect(parseCashReceivedLimit({ pdv_cash_received_limit: -5 })).toBe(1000);
    expect(parseCashReceivedLimit({ pdv_cash_received_limit: "abc" })).toBe(1000);
  });
  it("configurado vale", () => {
    expect(parseCashReceivedLimit({ pdv_cash_received_limit: 2500 })).toBe(2500);
    expect(parseCashReceivedLimit({ pdv_cash_received_limit: "500" })).toBe(500);
  });
});

describe("cashReceivedGuard — aceite R$ 52,13", () => {
  it("recebido R$ 100 passa direto, troco R$ 47,87", () => {
    const r = cashReceivedGuard({ total: 52.13, cashReceived: 100, limit: 1000 });
    expect(r.tier).toBe("ok");
    expect(r.needsConfirmation).toBe(false);
    expect(r.needsManagerPin).toBe(false);
    expect(r.troco).toBe(47.87);
  });

  it("recebido R$ 600 é faixa A: confirmação extra, sem PIN", () => {
    const r = cashReceivedGuard({ total: 52.13, cashReceived: 600, limit: 1000 });
    expect(r.tier).toBe("confirm");
    expect(r.needsConfirmation).toBe(true);
    expect(r.needsManagerPin).toBe(false);
    expect(r.troco).toBe(547.87);
  });

  it("recebido R$ 10.000 é faixa B: confirmação + PIN + Auditoria", () => {
    const r = cashReceivedGuard({ total: 52.13, cashReceived: 10000, limit: 1000 });
    expect(r.tier).toBe("manager");
    expect(r.needsConfirmation).toBe(true);
    expect(r.needsManagerPin).toBe(true);
  });

  it("recebido R$ 999.999 continua faixa B (abaixo do teto duro)", () => {
    const r = cashReceivedGuard({ total: 52.13, cashReceived: 999999, limit: 1000 });
    expect(r.tier).toBe("manager");
    expect(r.invalid).toBe(false);
  });

  it("acima de R$ 1.000.000 é inválido: nem com PIN", () => {
    const r = cashReceivedGuard({
      total: 52.13,
      cashReceived: MAX_CASH_RECEIVED + 0.01,
      limit: 1000,
    });
    expect(r.tier).toBe("invalid");
    expect(r.invalid).toBe(true);
    expect(r.needsManagerPin).toBe(false);
  });
});

describe("cashReceivedGuard — fronteiras", () => {
  it("exatamente 10× o total não sobe de faixa", () => {
    expect(
      cashReceivedGuard({ total: 30, cashReceived: 300, limit: 1000 }).tier,
    ).toBe("ok");
    expect(
      cashReceivedGuard({ total: 30, cashReceived: 300.01, limit: 1000 }).tier,
    ).toBe("confirm");
  });

  it("piso de R$ 200 protege venda pequena", () => {
    // 10× de R$ 15 é R$ 150, mas abaixo do piso não trava.
    expect(
      cashReceivedGuard({ total: 15, cashReceived: 150, limit: 1000 }).tier,
    ).toBe("ok");
    expect(
      cashReceivedGuard({ total: 15, cashReceived: 200, limit: 1000 }).tier,
    ).toBe("ok");
    expect(
      cashReceivedGuard({ total: 15, cashReceived: 200.01, limit: 1000 }).tier,
    ).toBe("confirm");
  });

  it("exatamente no limite da loja é faixa A; um centavo acima, B", () => {
    expect(
      cashReceivedGuard({ total: 52.13, cashReceived: 1000, limit: 1000 }).tier,
    ).toBe("confirm");
    expect(
      cashReceivedGuard({ total: 52.13, cashReceived: 1000.01, limit: 1000 }).tier,
    ).toBe("manager");
  });

  it("limite configurado maior libera a loja legítima", () => {
    expect(
      cashReceivedGuard({ total: 52.13, cashReceived: 2000, limit: 2500 }).tier,
    ).toBe("confirm");
  });

  it("recebido vazio/exato/menor que o total não é desta guarda", () => {
    expect(cashReceivedGuard({ total: 52.13, cashReceived: null, limit: 1000 }).tier).toBe("ok");
    expect(cashReceivedGuard({ total: 52.13, cashReceived: 0, limit: 1000 }).tier).toBe("ok");
    expect(cashReceivedGuard({ total: 52.13, cashReceived: 52.13, limit: 1000 }).troco).toBe(0);
    expect(cashReceivedGuard({ total: 52.13, cashReceived: 50, limit: 1000 }).tier).toBe("ok");
  });

  it("venda grande com recebido proporcional não trava", () => {
    // Total R$ 900, recebido R$ 1.000: não é 10×, passa direto mesmo
    // no limite — a faixa B exige a faixa A antes.
    expect(
      cashReceivedGuard({ total: 900, cashReceived: 1000, limit: 1000 }).tier,
    ).toBe("ok");
    expect(
      cashReceivedGuard({ total: 900, cashReceived: 10000, limit: 1000 }).tier,
    ).toBe("manager");
  });
});

describe("textos da guarda", () => {
  const base = {
    formattedTotal: "R$ 52,13",
    formattedReceived: "R$ 10.000,00",
    formattedTroco: "R$ 9.947,87",
    formattedLimit: "R$ 1.000,00",
    formattedMax: "R$ 1.000.000,00",
  };
  it("faixa B mostra total/recebido/troco, limite, PIN e Auditoria", () => {
    const text = cashReceivedWarning({ tier: "manager", ...base });
    expect(text).toContain("R$ 52,13");
    expect(text).toContain("R$ 10.000,00");
    expect(text).toContain("R$ 9.947,87");
    expect(text).toContain("R$ 1.000,00");
    expect(text).toContain("PIN");
    expect(text).toContain("Auditoria");
  });
  it("inválido diz o máximo e que nem com PIN confirma", () => {
    const text = cashReceivedWarning({ tier: "invalid", ...base });
    expect(text).toContain("R$ 1.000.000,00");
    expect(text).toContain("nem com PIN");
  });
  it("motivo do rodapé acompanha a faixa e a confirmação", () => {
    expect(
      cashReceivedFooterReason({ tier: "confirm", confirmed: false, formattedMax: base.formattedMax }),
    ).toContain("Confirme o valor recebido");
    expect(
      cashReceivedFooterReason({ tier: "confirm", confirmed: true, formattedMax: base.formattedMax }),
    ).toBeNull();
    expect(
      cashReceivedFooterReason({ tier: "manager", confirmed: true, formattedMax: base.formattedMax }),
    ).toContain("gerente autoriza com o PIN");
    expect(
      cashReceivedFooterReason({ tier: "invalid", confirmed: true, formattedMax: base.formattedMax }),
    ).toContain("R$ 1.000.000,00");
    expect(
      cashReceivedFooterReason({ tier: "ok", confirmed: false, formattedMax: base.formattedMax }),
    ).toBeNull();
  });
});
