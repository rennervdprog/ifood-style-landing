import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_OPENING_AMOUNT,
  openingAmountInvalidWarning,
  openingGuard,
  openingGuardWarning,
} from "@/pages/pdv/state/pdvOpeningGuard";
import { pdvErrorMessage } from "@/lib/pdvError";
import {
  isServiceWorkerUpdateApplied,
  setPdvSaleState,
  shouldRetryServiceWorkerUpdate,
  updateClickDecision,
} from "@/lib/pdvUpdateGate";

// Resíduos do reteste de 19/12/2026 23h — itens 1 a 4.
// Regras puras exercitadas de verdade + guardas de fonte das
// ligações que só a tela/servidor provam (mesmo padrão do
// PdvRegressaoReteste22h). A prova final é o aparelho do Renner,
// com caixa fechado e teto desligado ao terminar.
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("item 2 — troco inicial: limite é limiar do PIN, máximo não abre", () => {
  it("R$ 999.999,99 pede PIN; acima de R$ 1.000.000 é inválido", () => {
    const alto = openingGuard({
      openingAmount: 999999.99,
      limit: 1000,
      lastClosingAmount: null,
    });
    expect(alto.needsManagerPin).toBe(true);
    expect(alto.invalid).toBe(false);

    const invalido = openingGuard({
      openingAmount: MAX_OPENING_AMOUNT + 0.01,
      limit: 1000,
      lastClosingAmount: null,
    });
    expect(invalido.invalid).toBe(true);
    // Sem fluxo de PIN para o que não abre nem com PIN.
    expect(invalido.needsManagerPin).toBe(false);

    expect(
      openingGuard({
        openingAmount: MAX_OPENING_AMOUNT,
        limit: 1000,
        lastClosingAmount: null,
      }).invalid,
    ).toBe(false);
  });

  it("aviso do valor alto cita o limite formatado da loja", () => {
    const text = openingGuardWarning(
      ["valor_alto"],
      "R$ 5.000,00",
      "R$ 1.000,00",
    );
    expect(text).toContain("R$ 5.000,00");
    expect(text).toContain("limite de R$ 1.000,00");
    expect(text).toContain("PIN");
  });

  it("frase completa do inválido: valor, máximo, limite e PIN", () => {
    const text = openingAmountInvalidWarning({
      formattedAmount: "R$ 2.000.000,00",
      formattedLimit: "R$ 1.000,00",
      formattedMax: "R$ 1.000.000,00",
    });
    expect(text).toContain("R$ 2.000.000,00");
    expect(text).toContain("máximo de R$ 1.000.000,00");
    expect(text).toContain("nem com PIN de gerente");
    expect(text).toContain("limite de R$ 1.000,00");
  });

  it("pdvError traduz invalid_opening_amount com a frase completa", () => {
    const generica = pdvErrorMessage("invalid_opening_amount");
    expect(generica).toContain("máximo de R$ 1.000.000,00");
    expect(generica).toContain("nem com PIN de gerente");
    expect(generica).toContain("limite da loja");
    // Detalhe do servidor com os valores reais vence a genérica.
    const doServidor = pdvErrorMessage(
      "invalid_opening_amount: troco inicial de R$ 2.000.000,00 acima do máximo de R$ 1.000.000,00; o caixa não abre com esse valor, nem com PIN de gerente — confira a contagem, acima do limite de R$ 1.000,00 a abertura já pede confirmação extra e PIN de gerente",
    );
    expect(doServidor).toContain("R$ 2.000.000,00");
    expect(doServidor).toContain("limite de R$ 1.000,00");
  });

  it("tela de abertura: alerta inline e botão desabilitado acima do máximo", () => {
    const abertura = read("src/pages/pdv/components/PdvAberturaScreen.tsx");
    expect(abertura).toContain("guard.invalid");
    expect(abertura).toContain("openingAmountInvalidWarning");
    expect(abertura).toContain("MAX_OPENING_AMOUNT");
    const card = read("src/pages/pdv/components/PdvOpeningLimitCard.tsx");
    expect(card).toContain("teto duro");
    expect(card).toContain("MAX_OPENING_AMOUNT");
  });
});

describe("item 1 — recebido alto: códigos e ligações", () => {
  it("pdvError traduz os códigos do recebido sem cair no genérico", () => {
    expect(pdvErrorMessage("cash_manager_pin_required")).toContain(
      "autorizar o recebimento com o PIN",
    );
    expect(pdvErrorMessage("cash_manager_pin_invalid")).toContain(
      "valor recebido alto",
    );
    expect(pdvErrorMessage("cash_received_too_high")).toContain(
      "máximo de R$ 1.000.000,00",
    );
    expect(pdvErrorMessage("cash_received_below_total")).toContain(
      // Resíduos boutique item 1: falta é sobre o que falta pagar (vale abate)
      "menor que o que falta pagar",
    );
    const detalhe = pdvErrorMessage(
      "cash_manager_pin_required: valor recebido de R$ 10.000,00 muito alto para o total de R$ 52,13 e acima do limite de R$ 1.000,00 da loja; um gerente precisa autorizar o recebimento com o PIN",
    );
    expect(detalhe).toContain("R$ 10.000,00");
    expect(detalhe).toContain("R$ 52,13");
  });

  it("checkout manda recebido/PIN separados e faixa B não enfileira", () => {
    const checkout = read("src/pages/pdv/state/usePdvCheckout.ts");
    expect(checkout).toContain("cash_received:");
    expect(checkout).toContain("cash_manager_pin:");
    expect(checkout).toContain("RPC_CASH_RECEIVED");
    // Erro específico antes do genérico de desconto.
    expect(checkout.indexOf("RPC_CASH_RECEIVED.test")).toBeLessThan(
      checkout.indexOf("/manager_pin/i.test"),
    );
    expect(checkout).toContain("cashGuard?.needsManagerPin");
    expect(checkout).toContain("não foi registrada nem ficou na fila");
  });

  it("balcão e comanda usam a mesma guarda e o gate do gerente", () => {
    const page = read("src/pages/PdvPageTeste.tsx");
    expect(page).toContain("cashReceivedGuard");
    expect(page).toContain("Gerente: valor recebido alto");
    expect(page).toContain("cashManagerPinRef");
    // Divisão pelo Vender (22/12/2026): o fechamento da comanda saiu
    // de Mesas para o modo comanda da aba Vender — a mesma guarda e o
    // mesmo gate moram lá agora.
    const checkout = read("src/pages/pdv/components/PdvTabCheckoutView.tsx");
    expect(checkout).toContain("cashReceivedGuard");
    expect(checkout).toContain("Gerente: valor recebido alto");
    const tables = read("src/pages/pdv/state/usePdvTables.ts");
    expect(tables).toContain("_cash_received");
    expect(tables).toContain("_cash_manager_pin");
    expect(tables).toContain("PGRST202");
  });

  it("migration arquivo: helper, finalize, close_tab, CHECK e whitelist", () => {
    const migration = read(
      "supabase/migrations/20261220000000_pdv_recebido_alto_e_troco_maximo.sql",
    );
    expect(migration).toContain("pdv_assert_cash_received");
    expect(migration).toContain("'recebido_acima_limite'");
    expect(migration).toContain("pdv_cash_received_limit");
    expect(migration).toContain("DROP FUNCTION IF EXISTS public.pdv_close_tab");
    expect(migration).toContain("invalid_opening_amount: troco inicial de R$ %s acima do máximo");
    expect(migration).toContain("NAO APLICADA pelo merge");
  });
});

describe("item 3 — adicionar sem esperar rede", () => {
  it("catálogo carrega o conjunto uma vez; clique é síncrono", () => {
    const catalog = read("src/pages/pdv/state/usePdvCatalog.ts");
    expect(catalog).toContain("addonProductIds");
    expect(catalog).toContain('collect("addon_groups")');
    expect(catalog).toContain('collect("product_addon_groups")');
    const page = read("src/pages/PdvPageTeste.tsx");
    expect(page).toContain("resolvePdvAddAction");
    expect(page).toContain("createAddonFetchQueue");
    // addItem não é mais async esperando fetch por clique.
    expect(page).not.toContain("const addItem = async");
  });
});

describe("item 4 — atualizar sem tiro único, preservando o #977", () => {
  afterEach(() => setPdvSaleState(null));

  it("gate re-checado no clique: venda iniciada guarda, liberada aplica", () => {
    // Toast apareceu com carrinho vazio; venda começou depois.
    expect(
      updateClickDecision("/admin/pdv", { cashOpen: true, cartItemCount: 0 }),
    ).toBe("apply");
    expect(
      updateClickDecision("/admin/pdv", { cashOpen: true, cartItemCount: 2 }),
    ).toBe("hold");
    // Venda terminou: reapresenta e o clique aplica.
    expect(
      updateClickDecision("/admin/pdv", { cashOpen: true, cartItemCount: 0 }),
    ).toBe("apply");
    // #977: caixa fechado aplica na hora, mesmo com itens esquecidos.
    expect(
      updateClickDecision("/admin/pdv", { cashOpen: false, cartItemCount: 3 }),
    ).toBe("apply");
    expect(updateClickDecision("/checkout", null)).toBe("hold");
  });

  it("retry de 1 ciclo só nas falhas transitórias", () => {
    expect(shouldRetryServiceWorkerUpdate("still-waiting", 0)).toBe(true);
    expect(shouldRetryServiceWorkerUpdate("no-registration", 0)).toBe(true);
    expect(shouldRetryServiceWorkerUpdate("still-waiting", 1)).toBe(false);
    expect(shouldRetryServiceWorkerUpdate("activated", 0)).toBe(false);
    expect(shouldRetryServiceWorkerUpdate("already-active", 0)).toBe(false);
    expect(isServiceWorkerUpdateApplied("activated")).toBe(true);
    expect(isServiceWorkerUpdateApplied("already-active")).toBe(true);
    expect(isServiceWorkerUpdateApplied("still-waiting")).toBe(false);
    expect(isServiceWorkerUpdateApplied("no-registration")).toBe(false);
  });

  it("watcher: sem supressão de sessão, ids estáveis, Recarregar agora", () => {
    const watcher = read("src/lib/versionWatcher.ts");
    expect(watcher).not.toContain("updateSuppressedFor");
    expect(watcher).toContain("updateClickDecision");
    expect(watcher).toContain("pendingBuildId = remoteId");
    expect(watcher).toContain("shouldRetryServiceWorkerUpdate");
    expect(watcher).toContain("Recarregar agora");
    expect(watcher).toContain("version-update-available");
    const register = read("src/lib/registerPWA.ts");
    expect(register).toContain("getAppRegistration");
    expect(register).toContain("already-active");
    expect(register).toContain("still-waiting");
    expect(register).toContain("no-registration");
  });
});
