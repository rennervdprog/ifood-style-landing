import { describe, it, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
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

// Correção mobile dos modais (preview aprovado pelo Renner em
// 30/12/2026): folha de baixo até 92% da altura visível, título
// fixo, miolo rolando, botões fixos no rodapé, campos de 52px com
// fonte de 16px e checklist no fluxo, sem rolagem interna.
// Comportamento e textos iguais aos do PR 4.
describe("correção mobile — estrutura da folha e do checklist", () => {
  const renderModal = (isBoutique = false) =>
    render(
      <PdvOnboardingModal
        storeName="Coxinharia da Ana"
        isBoutique={isBoutique}
        loading={false}
        error={null}
        onSubmit={vi.fn()}
        onSkip={vi.fn()}
      />,
    );

  it("folha largura toda até 92dvh, alça, título fixo, miolo rolando, rodapé fixo", () => {
    renderModal();
    const dialog = screen.getByRole("dialog");
    // Mobile encostado embaixo sem respiro lateral; PC centrado.
    expect(dialog.classList.contains("items-end")).toBe(true);
    expect(dialog.classList.contains("sm:items-center")).toBe(true);
    expect(dialog.classList.contains("p-4")).toBe(false);

    const sheet = screen.getByTestId("onboarding-sheet");
    for (const cls of [
      "w-full",
      "max-h-[92dvh]",
      "rounded-t-3xl",
      "flex",
      "flex-col",
      "sm:max-w-md",
      "sm:rounded-3xl",
    ]) {
      expect(sheet.classList.contains(cls), cls).toBe(true);
    }
    // Sem o cartão antigo que estourava a tela.
    expect(sheet.classList.contains("max-w-sm")).toBe(false);

    const handle = screen.getByTestId("onboarding-handle");
    expect(handle.classList.contains("sm:hidden")).toBe(true);

    // Título e ícone numa linha, fora do miolo que rola.
    const title = screen.getByText("Começar a vender agora");
    const scroll = screen.getByTestId("onboarding-scroll");
    expect(scroll.contains(title)).toBe(false);
    expect(scroll.classList.contains("overflow-y-auto")).toBe(true);
    expect(scroll.classList.contains("min-h-0")).toBe(true);
    expect(scroll.classList.contains("flex-1")).toBe(true);
    // Respiro final do miolo.
    expect(scroll.classList.contains("pb-6")).toBe(true);

    // Botões no rodapé fixo (fundo do cartão + borda superior),
    // fora do miolo: nunca cobrem campo.
    const footer = screen.getByTestId("onboarding-footer");
    expect(footer.classList.contains("shrink-0")).toBe(true);
    expect(footer.classList.contains("border-t")).toBe(true);
    expect(footer.classList.contains("bg-card")).toBe(true);
    const comecar = screen.getByRole("button", { name: "Começar a vender" });
    const pular = screen.getByRole("button", { name: "Pular por agora" });
    expect(footer.contains(comecar)).toBe(true);
    expect(footer.contains(pular)).toBe(true);
    expect(scroll.contains(comecar)).toBe(false);
    // Campos dentro do miolo rolável.
    expect(scroll.contains(screen.getByLabelText("Nome da loja"))).toBe(true);
    expect(scroll.contains(screen.getByLabelText("Produto que mais vende"))).toBe(true);
    expect(scroll.contains(screen.getByLabelText("Preço do produto"))).toBe(true);
  });

  it("campos empilhados 52px, fonte 16px (sem zoom), R$ dentro do preço", () => {
    renderModal();
    for (const label of [
      "Nome da loja",
      "Produto que mais vende",
      "Preço do produto",
    ]) {
      const input = screen.getByLabelText(label);
      expect(input.classList.contains("text-base"), label).toBe(true);
      expect(input.classList.contains("text-sm"), label).toBe(false);
      // Campo de 52px: no próprio input ou na caixa que o envolve.
      const box = input.closest("label")!;
      expect(box.innerHTML).toContain("h-[52px]");
    }
    expect(screen.getByText("R$")).toBeTruthy();
    // 16px entre grupos de campos.
    const groups = screen.getByLabelText("Nome da loja").closest("div.space-y-4");
    expect(groups).toBeTruthy();
  });

  it("teclado aberto: folha encolhe para a área visível (visualViewport)", () => {
    const listeners: Record<string, Array<() => void>> = {};
    const vv = {
      height: 740,
      offsetTop: 0,
      addEventListener: (type: string, fn: () => void) => {
        (listeners[type] ??= []).push(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners[type] = (listeners[type] ?? []).filter((f) => f !== fn);
      },
    };
    Object.defineProperty(window, "visualViewport", {
      value: vv,
      configurable: true,
    });
    try {
      renderModal();
      const dialog = screen.getByRole("dialog") as HTMLElement;
      const sheet = screen.getByTestId("onboarding-sheet") as HTMLElement;
      expect(dialog.style.height).toBe("740px");
      expect(sheet.style.maxHeight).toBe("681px"); // 92% de 740

      // Teclado abre: área visível cai, folha acompanha e o rodapé
      // (botão principal) continua dentro dela.
      act(() => {
        vv.height = 420;
        listeners["resize"]?.forEach((fn) => fn());
      });
      expect(dialog.style.height).toBe("420px");
      expect(sheet.style.maxHeight).toBe("386px"); // 92% de 420
      expect(
        screen
          .getByTestId("onboarding-footer")
          .contains(screen.getByRole("button", { name: "Começar a vender" })),
      ).toBe(true);
    } finally {
      Object.defineProperty(window, "visualViewport", {
        value: undefined,
        configurable: true,
      });
    }
  });

  it("validações intactas e pular nunca trava", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onSkip = vi.fn();
    render(
      <PdvOnboardingModal
        storeName="Ab"
        isBoutique={false}
        loading={false}
        error={null}
        onSubmit={onSubmit}
        onSkip={onSkip}
      />,
    );
    const comecar = screen.getByRole("button", { name: "Começar a vender" });
    const pular = screen.getByRole("button", { name: "Pular por agora" });
    // Nome < 3: não começa, mas pular está livre.
    expect(comecar).toHaveProperty("disabled", true);
    expect(pular).toHaveProperty("disabled", false);

    const nome = screen.getByLabelText("Nome da loja");
    await user.clear(nome);
    await user.type(nome, "Coxinharia da Ana");
    // Produto < 2 e preço 0: ainda não começa.
    await user.type(screen.getByLabelText("Produto que mais vende"), "C");
    expect(comecar).toHaveProperty("disabled", true);
    await user.type(screen.getByLabelText("Produto que mais vende"), "oxinha");
    expect(comecar).toHaveProperty("disabled", true); // preço segue 0
    await user.type(screen.getByLabelText("Preço do produto"), "750");
    expect(comecar).toHaveProperty("disabled", false);
    await user.click(comecar);
    expect(onSubmit).toHaveBeenCalledWith({
      storeName: "Coxinharia da Ana",
      productName: "Coxinha",
      price: 7.5,
    });
    await user.click(pular);
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it("boutique: mesma folha, sem produto/preço, rodapé fixo", () => {
    renderModal(true);
    expect(screen.queryByLabelText("Produto que mais vende")).toBeNull();
    expect(screen.queryByLabelText("Preço do produto")).toBeNull();
    const footer = screen.getByTestId("onboarding-footer");
    expect(
      footer.contains(screen.getByRole("button", { name: "Começar a vender" })),
    ).toBe(true);
    expect(
      screen.getByTestId("onboarding-sheet").classList.contains("max-h-[92dvh]"),
    ).toBe(true);
    const nome = screen.getByLabelText("Nome da loja");
    expect(nome.classList.contains("text-base")).toBe(true);
  });

  it("checklist no fluxo: sem altura máxima nem rolagem interna, alvo 44px", () => {
    const items = buildImplantacaoChecklist(
      { productCount: 1, hasPixKey: false, hasOperator: false, hasFirstSale: false },
      {},
    );
    render(
      <PdvImplantacaoChecklist
        items={items}
        onToggle={vi.fn()}
        onAction={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    const section = screen.getByLabelText("Checklist de implantação");
    expect(section.className).not.toMatch(/max-h-|overflow-y-auto/);
    // Título, selo com contador e fechar numa linha só.
    const title = screen.getByText("Primeiros passos da sua loja");
    const header = title.parentElement!;
    expect(header.classList.contains("flex")).toBe(true);
    expect(header.contains(screen.getByText("0/4"))).toBe(true);
    expect(header.contains(screen.getByLabelText("Esconder checklist"))).toBe(true);
    // Alvo de toque de 44px no marcar e no fechar.
    for (const name of [
      "Marcar: Cadastrar mais produtos",
      "Marcar: Conferir o Pix da loja",
      "Esconder checklist",
    ]) {
      const btn = screen.getByLabelText(name);
      expect(btn.classList.contains("h-11"), name).toBe(true);
      expect(btn.classList.contains("w-11"), name).toBe(true);
    }
  });
});
