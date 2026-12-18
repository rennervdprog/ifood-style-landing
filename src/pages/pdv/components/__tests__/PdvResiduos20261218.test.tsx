import { describe, it, expect } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvTabs } from "../PdvTabs";
import { PdvMobileBottomNav } from "../PdvMobileBottomNav";
import { VariationBadge } from "@/components/pdv/PdvRelatorios";
import { formatBRL } from "@/lib/utils";

describe("Resíduos 18/12 — Somente PDV sem linguagem de restaurante", () => {
  it("abas desktop: pdv_only esconde Mesas e Cozinha (KDS)", () => {
    render(
      <MemoryRouter>
        <PdvTabs tab="venda" onChange={() => {}} showMeuPlano isPdvOnlyStore />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("tab", { name: "Mesas" })).not.toBeInTheDocument();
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

  it("mobile pdv_only: sem Mesas, com Estoque; Mais sem Cozinha (KDS), com Produtos", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <PdvMobileBottomNav tab="venda" onChange={() => {}} showMeuPlano isPdvOnlyStore />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("tab", { name: "Mesas" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Estoque" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Mais opções" }));
    expect(await screen.findByRole("button", { name: "Produtos" })).toBeInTheDocument();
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
