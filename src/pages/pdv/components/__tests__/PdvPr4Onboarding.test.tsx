import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildImplantacaoChecklist,
  claimOnboardingSeed,
  onboardingErrorMessage,
  parsePdvOnboarding,
  shouldShowImplantacaoChecklist,
  shouldShowPdvOnboarding,
} from "@/pages/pdv/onboarding";
import { auditEventLabel } from "@/pages/pdv/auditLog";
import { PdvOnboardingModal } from "../PdvOnboardingModal";
import { PdvImplantacaoChecklist } from "../PdvImplantacaoChecklist";

// PR 4 do pacote P0 (30/12/2026): onboarding de uma tela já
// vendendo + checklist de implantação. Telas reais renderizadas,
// regra pura e teste estático da migration.

const NOVA = {
  pdvSource: "pdv_only",
  fresh: true,
  productCount: 0,
  hasAnySession: false,
  onboarding: {},
};

describe("PR 4 — condição de exibição do modal", () => {
  it("loja nova Somente PDV vê; antiga, dispensada e Essencial não", () => {
    expect(shouldShowPdvOnboarding(NOVA)).toBe(true);
    // Loja antiga: produto ou sessão prévia escondem o modal.
    expect(shouldShowPdvOnboarding({ ...NOVA, productCount: 5 })).toBe(false);
    expect(shouldShowPdvOnboarding({ ...NOVA, hasAnySession: true })).toBe(false);
    // Pular e concluir escondem para sempre.
    expect(
      shouldShowPdvOnboarding({
        ...NOVA,
        onboarding: { dismissed_at: "2026-12-30T20:00:00Z" },
      }),
    ).toBe(false);
    expect(
      shouldShowPdvOnboarding({
        ...NOVA,
        onboarding: { completed_at: "2026-12-30T20:00:00Z" },
      }),
    ).toBe(false);
    // Fora do Somente PDV nunca aparece.
    expect(shouldShowPdvOnboarding({ ...NOVA, pdvSource: "addon" })).toBe(false);
    expect(shouldShowPdvOnboarding({ ...NOVA, pdvSource: "legacy" })).toBe(false);
    // Sem dado fresco (cache velho) não pinta modal.
    expect(shouldShowPdvOnboarding({ ...NOVA, fresh: false })).toBe(false);
    expect(shouldShowPdvOnboarding({ ...NOVA, productCount: null })).toBe(false);
    expect(shouldShowPdvOnboarding({ ...NOVA, hasAnySession: null })).toBe(false);
  });

  it("parse do settings tolera formato inesperado", () => {
    expect(parsePdvOnboarding(null)).toEqual({});
    expect(parsePdvOnboarding({ pdv_onboarding: "x" })).toEqual({});
    expect(
      parsePdvOnboarding({ pdv_onboarding: { completed_at: "2026-12-30" } }),
    ).toEqual({ completed_at: "2026-12-30" });
  });
});

describe("PR 4 — checklist derivado + manual", () => {
  it("deriva dos sinais reais e a marcação manual é override", () => {
    const items = buildImplantacaoChecklist(
      { productCount: 1, hasPixKey: false, hasOperator: false, hasFirstSale: false },
      { checklist: { pix_loja: true } },
    );
    expect(items.map((i) => [i.id, i.done])).toEqual([
      ["mais_produtos", false],
      ["pix_loja", true],
      ["operador", false],
      ["primeira_venda", false],
    ]);
    const depois = buildImplantacaoChecklist(
      { productCount: 3, hasPixKey: true, hasOperator: true, hasFirstSale: true },
      {},
    );
    expect(depois.every((i) => i.done && i.derivedDone)).toBe(true);
  });

  it("copy do Pix é honesta: conferido no app do banco, sem promessa de QR", () => {
    const pix = buildImplantacaoChecklist(
      { productCount: 1, hasPixKey: false, hasOperator: false, hasFirstSale: false },
      {},
    ).find((i) => i.id === "pix_loja")!;
    expect(pix.description).toContain("confere no app do banco");
    expect(pix.description).not.toMatch(/QR|ItaSuper/);
  });

  it("checklist só depois de concluir, até dispensar ou fechar tudo", () => {
    const pendentes = buildImplantacaoChecklist(
      { productCount: 1, hasPixKey: false, hasOperator: false, hasFirstSale: false },
      {},
    );
    const feitos = buildImplantacaoChecklist(
      { productCount: 3, hasPixKey: true, hasOperator: true, hasFirstSale: true },
      {},
    );
    expect(shouldShowImplantacaoChecklist({}, pendentes)).toBe(false);
    expect(
      shouldShowImplantacaoChecklist({ completed_at: "2026-12-30" }, pendentes),
    ).toBe(true);
    expect(
      shouldShowImplantacaoChecklist(
        { completed_at: "2026-12-30", checklist_dismissed_at: "2026-12-30" },
        pendentes,
      ),
    ).toBe(false);
    expect(
      shouldShowImplantacaoChecklist({ completed_at: "2026-12-30" }, feitos),
    ).toBe(false);
  });

  it("semeadura única por loja:sessão, reload não duplica", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    };
    expect(claimOnboardingSeed(storage, "loja-1", "sessao-1")).toBe(true);
    expect(claimOnboardingSeed(storage, "loja-1", "sessao-1")).toBe(false);
    expect(claimOnboardingSeed(storage, "loja-1", "sessao-2")).toBe(true);
    expect(claimOnboardingSeed(storage, "loja-2", "sessao-1")).toBe(true);
  });

  it("sem trial: mensagem manda assinar sem fingir caixa", () => {
    expect(onboardingErrorMessage("trial_expired")).toContain("R$ 120/mês");
    expect(onboardingErrorMessage("invalid_price")).toContain("preço válido");
  });
});

describe("PR 4 — telas reais", () => {
  it("modal varejo: produto + preço em centavos, começar a vender", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onSkip = vi.fn();
    render(
      <PdvOnboardingModal
        storeName="Coxinharia da Ana"
        isBoutique={false}
        loading={false}
        error={null}
        onSubmit={onSubmit}
        onSkip={onSkip}
      />,
    );
    expect(screen.getByText("Começar a vender agora")).toBeTruthy();
    expect(screen.getByLabelText("Nome da loja")).toHaveProperty(
      "value",
      "Coxinharia da Ana",
    );
    const comecar = screen.getByRole("button", { name: "Começar a vender" });
    expect(comecar).toHaveProperty("disabled", true);
    await user.type(screen.getByLabelText("Produto que mais vende"), "Coxinha");
    await user.type(screen.getByLabelText("Preço do produto"), "750");
    expect(screen.getByLabelText("Preço do produto")).toHaveProperty(
      "value",
      "7,50",
    );
    await user.click(comecar);
    expect(onSubmit).toHaveBeenCalledWith({
      storeName: "Coxinharia da Ana",
      productName: "Coxinha",
      price: 7.5,
    });
    await user.click(screen.getByRole("button", { name: "Pular por agora" }));
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it("modal boutique pula a semeadura e fala da grade", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <PdvOnboardingModal
        storeName="Boutique da Ana"
        isBoutique
        loading={false}
        error={null}
        onSubmit={onSubmit}
        onSkip={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText("Produto que mais vende")).toBeNull();
    expect(screen.queryByLabelText("Preço do produto")).toBeNull();
    expect(screen.getByText(/grade/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Começar a vender" }));
    expect(onSubmit).toHaveBeenCalledWith({
      storeName: "Boutique da Ana",
      productName: null,
      price: null,
    });
  });

  it("checklist renderiza, marca manual, derivado travado, ação e dispensa", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    const items = buildImplantacaoChecklist(
      { productCount: 3, hasPixKey: false, hasOperator: false, hasFirstSale: false },
      {},
    );
    render(
      <PdvImplantacaoChecklist
        items={items}
        onToggle={onToggle}
        onAction={onAction}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByText("1 de 4 feitos. Nada é obrigatório — faça no seu ritmo, sem travar o caixa.")).toBeTruthy();
    // Derivado (mais produtos) já nasce marcado e não desmarca na mão.
    const derivado = screen.getByRole("checkbox", {
      name: "Marcar: Cadastrar mais produtos",
    });
    expect(derivado.getAttribute("aria-checked")).toBe("true");
    expect(derivado).toHaveProperty("disabled", true);
    await user.click(
      screen.getByRole("checkbox", { name: "Marcar: Conferir o Pix da loja" }),
    );
    expect(onToggle).toHaveBeenCalledWith("pix_loja", true);
    await user.click(screen.getByText("Cadastrar operador"));
    expect(onAction).toHaveBeenCalledWith("operador");
    await user.click(screen.getByLabelText("Esconder checklist"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe("PR 4 — migration e gates da Auditoria (estático)", () => {
  const migration = readFileSync(
    join(
      process.cwd(),
      "supabase/migrations/20261230180000_pdv_onboarding_uma_tela.sql",
    ),
    "utf8",
  );

  it("2 RPCs novas, 0 tabelas, estado em settings, caixa pela lógica de sempre", () => {
    expect(migration).toContain("CREATE OR REPLACE FUNCTION public.pdv_onboarding_complete");
    expect(migration).toContain("CREATE OR REPLACE FUNCTION public.pdv_onboarding_set_step");
    expect(migration).not.toMatch(/CREATE TABLE/i);
    expect(migration).toContain("pdv_onboarding");
    expect(migration).toContain("public.pdv_open_session(_store_id, 0, NULL, NULL)");
    expect(migration).toContain("'cash_blocked'");
    expect(migration).toContain("'trial_expired'");
    expect(migration).toContain("products_store_onboarding_uidx");
    expect(migration).toContain("REVOKE ALL ON FUNCTION public.pdv_onboarding_complete");
    expect(migration).toContain("FROM PUBLIC, anon");
  });

  it("evento onboarding_concluido atravessa CHECK, whitelist, rótulo e filtro", () => {
    expect(migration).toContain("'recontagem_caixa','onboarding_concluido'");
    expect(migration).toContain("'onboarding_concluido'\n  ) THEN");
    expect(auditEventLabel("onboarding_concluido")).toBe("Loja começou a vender");
    const report = readFileSync(
      join(process.cwd(), "src/pages/pdv/components/PdvAuditReport.tsx"),
      "utf8",
    );
    expect(report).toContain('"onboarding_concluido"');
  });

  it("telas novas sem âmbar/amarelo, fundo tingido ou nome concorrente", () => {
    for (const file of [
      "src/pages/pdv/components/PdvOnboardingModal.tsx",
      "src/pages/pdv/components/PdvImplantacaoChecklist.tsx",
      "src/pages/pdv/onboarding.ts",
    ]) {
      const src = readFileSync(join(process.cwd(), file), "utf8");
      expect(src).not.toMatch(/amber|yellow|orange-50|bg-primary\/10/i);
      expect(src).not.toMatch(/iFood|99Food|Anota|Brendi/i);
    }
  });
});
