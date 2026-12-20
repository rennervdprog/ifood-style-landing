import { describe, it, expect, vi } from "vitest";
import {
  CASH_BLOCKED_MESSAGE,
  parseDrawerLimit,
  drawerLimitState,
  drawerCashBlocked,
  cashPortionOfSale,
  cashSaleBlocked,
  isManagerReleaseValid,
  resolveDrawerReleasedAt,
  sangriaNeedsManagerPin,
  recordDrawerEvent,
} from "../pdvDrawerLimit";

// Item 7 (19/12/2026) — teto de gaveta e alerta de sangria.
// Aceite do Renner, reproduzido aqui na regra pura:
//   teto R$ 150, caixa abre com R$ 100, vende R$ 60 em dinheiro
//   → gaveta R$ 160 → alerta (continua vendendo, sangria pede PIN);
//   sangra com PIN → gaveta volta abaixo do teto → alerta some;
//   gaveta passa de R$ 300 (2× o teto) → bloqueia só dinheiro
//   até sangria ou liberação do gerente; Pix/cartão continua.

describe("parseDrawerLimit (config em stores.settings)", () => {
  it("lê o teto configurado", () => {
    expect(parseDrawerLimit({ pdv_drawer_limit: 150 })).toBe(150);
    expect(parseDrawerLimit({ pdv_drawer_limit: "300" })).toBe(300);
  });
  it("ausente/null/zero/inválido = desligado", () => {
    expect(parseDrawerLimit(null)).toBeNull();
    expect(parseDrawerLimit({})).toBeNull();
    expect(parseDrawerLimit({ pdv_drawer_limit: null })).toBeNull();
    expect(parseDrawerLimit({ pdv_drawer_limit: 0 })).toBeNull();
    expect(parseDrawerLimit({ pdv_drawer_limit: -50 })).toBeNull();
    expect(parseDrawerLimit({ pdv_drawer_limit: "abc" })).toBeNull();
  });
});

describe("aceite: teto 150, abertura 100, venda 60 em dinheiro", () => {
  const limit = 150;
  it("caixa com R$ 100 está ok; após vender R$ 60 em dinheiro, alerta", () => {
    expect(drawerLimitState(100, limit)).toBe("ok");
    const gaveta = 100 + 60;
    expect(drawerLimitState(gaveta, limit)).toBe("alerta");
  });
  it("no alerta o operador continua vendendo em dinheiro", () => {
    expect(
      cashSaleBlocked({ state: "alerta", cashPortion: 60, managerReleased: false }),
    ).toBe(false);
  });
  it("no alerta a sangria pede PIN de gerente", () => {
    expect(sangriaNeedsManagerPin("alerta")).toBe(true);
    expect(sangriaNeedsManagerPin("bloqueio")).toBe(true);
    expect(sangriaNeedsManagerPin("ok")).toBe(false);
    expect(sangriaNeedsManagerPin("off")).toBe(false);
  });
  it("sangria de R$ 60 (com PIN) volta a gaveta a R$ 100 e o alerta some", () => {
    const gaveta = 160 - 60;
    expect(drawerLimitState(gaveta, limit)).toBe("ok");
  });
  it("exatamente no teto não alerta; um centavo acima, alerta", () => {
    expect(drawerLimitState(150, limit)).toBe("ok");
    expect(drawerLimitState(150.01, limit)).toBe("alerta");
  });
});

describe("aceite: passar de R$ 300 (2× o teto) bloqueia só dinheiro", () => {
  const limit = 150;
  it("gaveta R$ 300 ainda vende; R$ 300,01 bloqueia", () => {
    expect(drawerLimitState(300, limit)).toBe("alerta");
    expect(drawerLimitState(300.01, limit)).toBe("bloqueio");
  });
  it("bloqueio barra venda em dinheiro sem liberação", () => {
    expect(
      cashSaleBlocked({ state: "bloqueio", cashPortion: 50, managerReleased: false }),
    ).toBe(true);
  });
  it("Pix/cartão continua: parte em dinheiro zero nunca bloqueia", () => {
    expect(
      cashSaleBlocked({ state: "bloqueio", cashPortion: 0, managerReleased: false }),
    ).toBe(false);
  });
  it("venda dividida com parcela em dinheiro bloqueia; sem dinheiro, passa", () => {
    const comDinheiro = cashPortionOfSale({
      splitMode: true,
      splitPayments: [
        { method: "dinheiro", amount: 20 },
        { method: "maquininha_pix", amount: 80 },
      ],
      paymentMethod: "",
      finalTotal: 100,
    });
    expect(comDinheiro).toBe(20);
    expect(
      cashSaleBlocked({ state: "bloqueio", cashPortion: comDinheiro, managerReleased: false }),
    ).toBe(true);

    const semDinheiro = cashPortionOfSale({
      splitMode: true,
      splitPayments: [
        { method: "maquininha_pix", amount: 60 },
        { method: "maquininha_credito", amount: 40 },
      ],
      paymentMethod: "",
      finalTotal: 100,
    });
    expect(semDinheiro).toBe(0);
    expect(
      cashSaleBlocked({ state: "bloqueio", cashPortion: semDinheiro, managerReleased: false }),
    ).toBe(false);
  });
  it("liberação do gerente destrava o dinheiro", () => {
    expect(
      cashSaleBlocked({ state: "bloqueio", cashPortion: 50, managerReleased: true }),
    ).toBe(false);
  });
  it("sangria que baixa de 2× destrava sozinha (volta a alerta/ok)", () => {
    expect(drawerLimitState(350 - 100, limit)).toBe("alerta");
    expect(drawerLimitState(350 - 250, limit)).toBe("ok");
  });
  it("teto desligado nunca alerta nem bloqueia", () => {
    expect(drawerLimitState(9999, null)).toBe("off");
    expect(
      cashSaleBlocked({ state: "off", cashPortion: 9999, managerReleased: false }),
    ).toBe(false);
  });
});

describe("cashPortionOfSale (venda simples)", () => {
  it("dinheiro = total; Pix/cartão = zero", () => {
    expect(cashPortionOfSale({ splitMode: false, splitPayments: [], paymentMethod: "dinheiro", finalTotal: 60 })).toBe(60);
    expect(cashPortionOfSale({ splitMode: false, splitPayments: [], paymentMethod: "maquininha_pix", finalTotal: 60 })).toBe(0);
    expect(cashPortionOfSale({ splitMode: false, splitPayments: [], paymentMethod: "maquininha_credito", finalTotal: 60 })).toBe(0);
  });
});

describe("isManagerReleaseValid (liberação vale até a próxima sangria)", () => {
  it("sem liberação, inválida", () => {
    expect(isManagerReleaseValid({ releasedAt: null, lastSangriaAt: null })).toBe(false);
  });
  it("liberação sem sangria no turno vale", () => {
    expect(isManagerReleaseValid({ releasedAt: "2026-12-19T15:00:00Z", lastSangriaAt: null })).toBe(true);
  });
  it("liberação depois da última sangria vale", () => {
    expect(isManagerReleaseValid({
      releasedAt: "2026-12-19T16:00:00Z",
      lastSangriaAt: "2026-12-19T15:00:00Z",
    })).toBe(true);
  });
  it("sangria depois da liberação encerra o episódio: bloqueia de novo", () => {
    expect(isManagerReleaseValid({
      releasedAt: "2026-12-19T15:00:00Z",
      lastSangriaAt: "2026-12-19T16:00:00Z",
    })).toBe(false);
  });
});

describe("recordDrawerEvent (front tolerante sem a migration)", () => {
  const input = {
    storeId: "store-1",
    sessionId: "session-1",
    kind: "liberacao_gerente" as const,
    drawerBalance: 350,
    drawerLimit: 150,
    operatorId: "op-1",
    managerPin: "1234",
  };
  it("registra e devolve o id quando a RPC existe", async () => {
    const rpc = vi.fn(async (_p: any) => ({ data: { event_id: "ev-1" }, error: null }));
    const r = await recordDrawerEvent(rpc, input);
    expect(r).toEqual({ recorded: true, eventId: "ev-1" });
    expect(rpc.mock.calls[0]![0]).toMatchObject({
      kind: "liberacao_gerente",
      drawer_balance: 350,
      drawer_limit: 150,
      manager_pin: "1234",
    });
  });
  it("RPC inexistente (migration não aplicada) não lança: recorded=false", async () => {
    const rpc = vi.fn(async (_p: any) => ({
      data: null,
      error: { message: "function public.pdv_record_drawer_event(jsonb) does not exist" },
    }));
    await expect(recordDrawerEvent(rpc, input)).resolves.toEqual({
      recorded: false,
      eventId: null,
    });
  });
  it("exceção de rede também não lança", async () => {
    const rpc = vi.fn(async (_p: any) => { throw new Error("offline"); });
    await expect(recordDrawerEvent(rpc, input)).resolves.toEqual({
      recorded: false,
      eventId: null,
    });
  });
});

describe("resolveDrawerReleasedAt (hotfix 19/12: tela de erro ao abrir o PDV)", () => {
  it("local null + sessão null (primeiro render) não estoura: null", () => {
    expect(
      resolveDrawerReleasedAt({ local: null, sessionId: null, persisted: null }),
    ).toBeNull();
    expect(
      resolveDrawerReleasedAt({ local: null, sessionId: undefined, persisted: undefined }),
    ).toBeNull();
  });
  it("local null com sessão aberta e sem persistida: null", () => {
    expect(
      resolveDrawerReleasedAt({ local: null, sessionId: "s1", persisted: null }),
    ).toBeNull();
  });
  it("liberação local de outro turno não vale", () => {
    expect(
      resolveDrawerReleasedAt({
        local: { sessionId: "s-antiga", at: "2026-12-19T15:00:00Z" },
        sessionId: "s1",
        persisted: null,
      }),
    ).toBeNull();
  });
  it("liberação local do turno atual vale", () => {
    expect(
      resolveDrawerReleasedAt({
        local: { sessionId: "s1", at: "2026-12-19T15:00:00Z" },
        sessionId: "s1",
        persisted: null,
      }),
    ).toBe("2026-12-19T15:00:00Z");
  });
  it("persistida vale sem local; entre as duas, a mais recente", () => {
    expect(
      resolveDrawerReleasedAt({
        local: null,
        sessionId: "s1",
        persisted: "2026-12-19T14:00:00Z",
      }),
    ).toBe("2026-12-19T14:00:00Z");
    expect(
      resolveDrawerReleasedAt({
        local: { sessionId: "s1", at: "2026-12-19T16:00:00Z" },
        sessionId: "s1",
        persisted: "2026-12-19T14:00:00Z",
      }),
    ).toBe("2026-12-19T16:00:00Z");
  });
});

describe("aceite reteste 22h: teto R$ 50, gaveta R$ 120", () => {
  it("gaveta acima do dobro bloqueia dinheiro e dividido com dinheiro", () => {
    const state = drawerLimitState(120, 50);
    expect(state).toBe("bloqueio");
    expect(drawerCashBlocked(state, false)).toBe(true);
    expect(
      cashSaleBlocked({ state, cashPortion: 80, managerReleased: false }),
    ).toBe(true);
    const dividido = cashPortionOfSale({
      splitMode: true,
      splitPayments: [
        { method: "dinheiro", amount: 30 },
        { method: "maquininha_pix", amount: 50 },
      ],
      paymentMethod: "",
      finalTotal: 80,
    });
    expect(
      cashSaleBlocked({ state, cashPortion: dividido, managerReleased: false }),
    ).toBe(true);
  });
  it("Pix/cartão passa; sangria que baixa de R$ 100 destrava; liberação destrava", () => {
    const state = drawerLimitState(120, 50);
    expect(
      cashSaleBlocked({ state, cashPortion: 0, managerReleased: false }),
    ).toBe(false);
    expect(drawerLimitState(120 - 30, 50)).toBe("alerta");
    expect(drawerCashBlocked(drawerLimitState(90, 50), false)).toBe(false);
    expect(drawerCashBlocked(state, true)).toBe(false);
  });
  it("motivo único do bloqueio (banner = recebimento = Auditoria)", () => {
    expect(CASH_BLOCKED_MESSAGE).toContain("acima do dobro do teto");
    expect(CASH_BLOCKED_MESSAGE).toContain("Pix e cartão continuam");
  });
  it("liberação leva o motivo para a Auditoria", async () => {
    const rpc = vi.fn(async (_p: any) => ({ data: { event_id: "ev-2" }, error: null }));
    await recordDrawerEvent(rpc, {
      storeId: "store-1",
      sessionId: "session-1",
      kind: "liberacao_gerente",
      drawerBalance: 120,
      drawerLimit: 50,
      operatorId: "op-1",
      managerPin: "1234",
      reason: "sangria só no fim do turno",
    });
    expect(rpc.mock.calls[0]![0]).toMatchObject({
      kind: "liberacao_gerente",
      reason: "sangria só no fim do turno",
    });
  });
});
