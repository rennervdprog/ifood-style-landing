import { describe, it, expect } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvTabs } from "../PdvTabs";
import { PdvMobileBottomNav } from "../PdvMobileBottomNav";
import { VariationBadge } from "@/components/pdv/PdvRelatorios";
import { formatBRL } from "@/lib/utils";

describe("Resíduos 18/12 — Somente PDV sem linguagem de restaurante", () => {
  it("abas desktop: pdv_only mostra Mesas (garçom) e esconde Cozinha (KDS)", () => {
    render(
      <MemoryRouter>
        <PdvTabs tab="venda" onChange={() => {}} showMeuPlano isPdvOnlyStore />
      </MemoryRouter>,
    );
    expect(screen.getByRole("tab", { name: "Mesas" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cozinha (KDS)" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Vender" })).toBeInTheDocument();
  });

  it("abas desktop: delivery continua vendo Mesas e Cozinha (KDS)", () => {
    render(
      <MemoryRouter>
        <PdvTabs tab="venda" onChange={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("tab", { name: "Mesas" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cozinha (KDS)" })).toBeInTheDocument();
  });

  it("mobile pdv_only: Mesas na barra, Estoque no Mais; Mais sem Cozinha (KDS), com Produtos", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <PdvMobileBottomNav tab="venda" onChange={() => {}} showMeuPlano isPdvOnlyStore />
      </MemoryRouter>,
    );
    expect(screen.getByRole("tab", { name: "Mesas" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Estoque" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Mais opções" }));
    expect(await screen.findByRole("button", { name: "Produtos" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Estoque" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cozinha (KDS)" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cardápio" })).not.toBeInTheDocument();
  });
});

describe("Resíduos 18/12 — delta vs período anterior", () => {
  it("mostra variação em R$ e % (conta manual: 120 vs 100 = +R$ 20, 20%)", () => {
    render(<VariationBadge current={120} previous={100} formatDelta={(d) => formatBRL(d)} />);
    expect(screen.getByText(/\+R\$\s?20,00 \(20\.0%\)/)).toBeInTheDocument();
  });

  it("queda em quantidade (3 vs 4 = −1, 25%)", () => {
    render(<VariationBadge current={3} previous={4} />);
    expect(screen.getByText(/−1 \(25\.0%\)/)).toBeInTheDocument();
  });

  it("período anterior zerado: aviso, sem percentual inventado", () => {
    render(<VariationBadge current={50} previous={0} formatDelta={(d) => formatBRL(d)} />);
    expect(screen.getByText("sem dados no período anterior")).toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });
});

describe("Resíduos 18/12 noite — varejo sem restaurante no Somente PDV", () => {
  const fs = require("fs") as typeof import("fs");
  const path = require("path") as typeof import("path");
  const src = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

  it("Produtos (/admin/cardapio): abas por segmento (21/12), varejo sem restaurante", () => {
    // Ajuste 21/12 substitui a regra de 18/12: Adicionais/Combos/
    // Pizza não somem mais do pdv_only — quem manda é o segmento
    // (Lanches/Pizzaria/Pastelaria têm as abas; varejo, só Produtos).
    const s = src("src/pages/PdvCardapioPage.tsx");
    expect(s).toContain("segmentProductSubTabs(segment.segment)");
    expect(s).toContain('allowedSubTabs.includes("adicionais")');
    expect(s).toContain('allowedSubTabs.includes("combos")');
    expect(s).not.toContain("isSnackBar && !isPdvOnlyStore");
  });

  it("Builders: sem Fichas técnicas e com Categoria no pdv_only", () => {
    for (const f of [
      "src/pages/admin/sections/MenuBuilderReorg.tsx",
      "src/pages/admin/sections/MenuBuilderTeste.tsx",
    ]) {
      const s = src(f);
      expect(s).toContain('cardapioView === "fichas" && !isPdvOnlyStore');
      expect(s).toContain('"Sem categoria"');
    }
  });

  it("Card do produto: sem Adicionais e com Categoria no pdv_only", () => {
    for (const f of [
      "src/pages/admin/components/teste/ProductCardReorg.tsx",
      "src/pages/admin/components/teste/ProductCardTeste.tsx",
    ]) {
      const s = src(f);
      expect(s).toContain("!isPdvOnlyStore && hasAnyAddons");
      expect(s).toContain('isPdvOnlyStore ? "Categoria:" : "Seção:"');
    }
  });

  it("Estoque: sem Insumos no pdv_only e contagem segue o filtro", () => {
    const s = src("src/pages/admin/tabs/StockTab.tsx");
    // Resíduos boutique item 3: insumos também somem em boutique/guardados
    expect(s).toContain('{stockView === "atual" && !isPdvOnlyStore && !isApparel && (');
    expect(s).toContain("filtered.filter((i) => i.track_stock).length");
    expect(s).toContain("filtered.filter((i) => !i.track_stock).length");
  });

  it("Relatórios/Financeiro: sem comissão nem 'A pagar à plataforma' no pdv_only", () => {
    const rel = src("src/components/pdv/PdvRelatorios.tsx");
    expect(rel).toContain("{!isPdvOnlyStore && (");
    expect(rel).toContain("hideCommission: isPdvOnlyStore");
    const pdf = src("src/lib/pdvReportPdf.ts");
    expect(pdf).toContain("stats.hideCommission");
    const card = src("src/components/finance/ValorAPagarCard.tsx");
    expect(card).toContain('"Mensalidade do plano"');
    expect(card).toContain("!isPdvOnlyStore && data.comissao > 0");
  });

  it("selo de delta quebra linha sem sobrepor no mobile", () => {
    const { container } = render(
      <VariationBadge current={120} previous={100} formatDelta={(d) => formatBRL(d)} />,
    );
    const badge = container.querySelector("span");
    expect(badge?.className).toContain("flex-wrap");
    expect(badge?.className).toContain("max-w-full");
  });
});
