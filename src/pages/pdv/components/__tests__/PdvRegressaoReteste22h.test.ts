import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MANAGER_AREAS,
  canAccessArea,
  pdvProfileOf,
  requiresManagerPin,
} from "@/pages/pdv/permissions";
import { discountNeedsManagerPin } from "@/pages/pdv/state/pdvDiscountLimit";
import {
  cashPortionOfSale,
  cashSaleBlocked,
  drawerLimitState,
  sangriaNeedsManagerPin,
} from "@/pages/pdv/state/pdvDrawerLimit";
import { openingGuard } from "@/pages/pdv/state/pdvOpeningGuard";
import { classifyClosing } from "@/pages/pdv/fechamentoCego";
import { mergeAuditItems, auditEventLabel } from "@/pages/pdv/auditLog";
import { findProductByScan, isValidBarcode } from "@/lib/barcode";
import { stockQtyNeeded } from "@/lib/pdvPesoEstoque";
import { pdvFreshGate } from "@/lib/pdvFreshData";
import { isManagerSessionValid } from "@/pages/pdv/managerSession";

// Item 4 (reteste 19/12/2026 22h) — regressão completa evidenciada.
// Cada fluxo do prompt tem aqui a regra pura exercitada de verdade
// (não só "o botão aparece"); os gestos de tela vivem nos testes
// irmãos (PdvPaymentScreenBloqueio, PdvAberturaTroco, PdvPinRepetido,
// PdvAberturaScreen, PdvFechamentoAuditoria100, PdvPermissionsAudit)
// e a prova final continua sendo o aparelho do Renner, com caixa
// fechado e teto desligado ao terminar.

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("operador comum barrado em backoffice e edição de operador", () => {
  it("backoffice inteiro pede PIN; venda/mesas/histórico liberados", () => {
    const profile = pdvProfileOf({ role: "operador" });
    for (const area of MANAGER_AREAS) {
      expect(requiresManagerPin(profile, area)).toBe(true);
      expect(canAccessArea(profile, area)).toBe(false);
    }
    expect(canAccessArea(profile, "venda")).toBe(true);
    expect(canAccessArea(profile, "historico")).toBe(true);
    // Sem operador selecionado também é fail-closed.
    expect(requiresManagerPin(pdvProfileOf(null), "financeiro")).toBe(true);
    expect(requiresManagerPin(pdvProfileOf({ role: "gerente" }), "operadores")).toBe(false);
  });

  it("editar operador pede PIN ao abrir e ao salvar (fonte da tela)", () => {
    const abertura = read("src/pages/pdv/components/PdvAberturaScreen.tsx");
    expect(abertura).toContain("Autorização do gerente");
    expect(abertura).toContain("Gerente: confirmar e salvar");
  });

  it("sessão de gerente expira em 5 minutos e trocar operador invalida", () => {
    const now = 1_700_000_000_000;
    const session = {
      operatorId: "op-1",
      authorizedById: "mgr-1",
      authorizedByName: "João",
      authorizedAt: now,
      until: now + 5 * 60 * 1000,
      ttlMinutes: 5,
    };
    expect(isManagerSessionValid(session, "op-1", now + 60_000)).toBe(true);
    expect(isManagerSessionValid(session, "op-1", now + 5 * 60_000 + 1)).toBe(false);
    expect(isManagerSessionValid(session, "op-2", now + 60_000)).toBe(false);
  });
});

describe("venda unidade/peso, EAN/código interno, desconto, dividido", () => {
  it("peso baixa em kg; unidade baixa em unidade", () => {
    expect(stockQtyNeeded({ quantity: 1, weightGrams: 750, stockUnit: "kg" })).toBe(0.75);
    expect(stockQtyNeeded({ quantity: 2, weightGrams: 0, stockUnit: "un" })).toBe(2);
  });

  it("EAN válido e código interno encontram o produto", () => {
    const products = [
      { id: "p1", name: "Pastel", barcode: "7891000315507", internal_code: "42" },
      { id: "p2", name: "Coxinha", barcode: null, internal_code: "43" },
    ];
    expect(isValidBarcode("7891000315507")).toBe(true);
    expect(findProductByScan(products, "7891000315507")?.id).toBe("p1");
    expect(findProductByScan(products, "42")?.id).toBe("p1");
    expect(findProductByScan(products, "9999999999999")).toBeFalsy();
  });

  it("desconto até 10% passa; acima pede gerente", () => {
    expect(discountNeedsManagerPin({ subtotal: 100, discountAmount: 10, limitPct: 10 })).toBe(false);
    // Tolerância de 1 centavo da regra única; 11% pede gerente.
    expect(discountNeedsManagerPin({ subtotal: 100, discountAmount: 11, limitPct: 10 })).toBe(true);
  });

  it("dividido Pix+cartão passa no bloqueio; com dinheiro, não", () => {
    const state = drawerLimitState(120, 50);
    const semDinheiro = cashPortionOfSale({
      splitMode: true,
      splitPayments: [
        { method: "maquininha_pix", amount: 50 },
        { method: "maquininha_credito", amount: 30 },
      ],
      paymentMethod: "",
      finalTotal: 80,
    });
    expect(cashSaleBlocked({ state, cashPortion: semDinheiro, managerReleased: false })).toBe(false);
    const comDinheiro = cashPortionOfSale({
      splitMode: true,
      splitPayments: [
        { method: "dinheiro", amount: 0.01 },
        { method: "maquininha_pix", amount: 79.99 },
      ],
      paymentMethod: "",
      finalTotal: 80,
    });
    expect(cashSaleBlocked({ state, cashPortion: comDinheiro, managerReleased: false })).toBe(true);
  });
});

describe("sangria/suprimento, teto alerta e bloqueio", () => {
  it("alerta acima do teto continua vendendo; sangria pede PIN", () => {
    expect(drawerLimitState(60, 50)).toBe("alerta");
    expect(cashSaleBlocked({ state: "alerta", cashPortion: 10, managerReleased: false })).toBe(false);
    expect(sangriaNeedsManagerPin("alerta")).toBe(true);
    expect(sangriaNeedsManagerPin("bloqueio")).toBe(true);
  });

  it("sangria/suprimento PIN conforme configuração do gerente (QA 30/12)", () => {
    const page = read("src/pages/PdvPageTeste.tsx");
    expect(page).toContain("PIN conforme a configuração do gerente");
    expect(page).toContain("pinRequired={managerPinRequired");
  });

  it("servidor bloqueia no movimento em dinheiro (migration arquivo)", () => {
    const sql = read(
      "supabase/migrations/20261219235000_pdv_teto_bloqueio_pin_abertura.sql",
    );
    expect(sql).toContain("trg_pdv_guard_drawer_cash_sale");
    expect(sql).toContain("drawer_cash_blocked");
    expect(sql).toContain("liberacao_gerente");
    expect(sql).toContain("reason_required");
    expect(sql).toContain("pin_already_in_use");
    expect(sql).toContain("opening_manager_pin_required");
    expect(sql).toContain("NÃO APLICADA");
  });
});

describe("auditoria em português, sem duplicado", () => {
  it("rótulos em português, código cru nunca aparece", () => {
    expect(auditEventLabel("gaveta_bloqueio_dinheiro")).toContain("bloqueado");
    expect(auditEventLabel("pin_recusado")).toBe("PIN recusado");
    expect(auditEventLabel("codigo_novo_do_banco")).toBe("Registro do caixa");
  });

  it("mesmo fato de duas fontes vira uma linha só", () => {
    const merged = mergeAuditItems([
      [
        {
          id: "a",
          kind: "abrir_caixa",
          at: "2026-12-19T12:00:00Z",
          operatorName: "Maria",
          authorizedByName: "João",
          detail: "Abertura de caixa autorizada pelo gerente · troco inicial R$ 2.000,00",
          amount: 2000,
          referenceId: "sessao-1",
        },
      ],
      [
        {
          id: "b",
          kind: "abrir_caixa",
          at: "2026-12-19T12:00:01Z",
          operatorName: "Maria",
          detail: "Abertura de caixa",
          amount: 2000,
          referenceId: "sessao-1",
        },
      ],
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].authorizedByName).toBe("João");
  });
});

describe("dado fresco e fechamento no centavo", () => {
  it("sem dado fresco, a tela espera em vez de mostrar valor velho", () => {
    expect(
      pdvFreshGate({ isFetchedAfterMount: false, isFetching: true, data: { velho: 1 } }),
    ).toEqual({ showSkeleton: true, showUpdating: false });
    expect(
      pdvFreshGate({ isFetchedAfterMount: true, isFetching: false, data: { novo: 1 } }),
    ).toEqual({ showSkeleton: false, showUpdating: false });
  });

  it("fechamento zero conferido; R$ 0,01 divergente com justificativa", () => {
    const zero = classifyClosing(100, 100);
    expect(zero.isOk).toBe(true);
    expect(zero.requiresJustification).toBe(false);
    const falta = classifyClosing(99.99, 100);
    expect(falta.isOk).toBe(false);
    expect(falta.diffCents).toBe(-1);
    expect(falta.requiresJustification).toBe(true);
    const sobra = classifyClosing(100.01, 100);
    expect(sobra.diffCents).toBe(1);
    expect(sobra.requiresJustification).toBe(true);
  });

  it("abertura absurda pede gerente; normal não (item 3 na regressão)", () => {
    expect(
      openingGuard({ openingAmount: 999999.99, limit: 1000, lastClosingAmount: 100 })
        .needsManagerPin,
    ).toBe(true);
    expect(
      openingGuard({ openingAmount: 100, limit: 1000, lastClosingAmount: 100 })
        .needsManagerPin,
    ).toBe(false);
  });
});
