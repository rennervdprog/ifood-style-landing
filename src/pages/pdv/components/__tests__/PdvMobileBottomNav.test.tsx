import { describe, it, expect } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvMobileBottomNav } from "../PdvMobileBottomNav";

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderNav(isPdvOnlyStore = false) {
  return render(
    <MemoryRouter initialEntries={["/admin/pdv"]}>
      <Routes>
        <Route
          path="/admin/pdv"
          element={<PdvMobileBottomNav tab="venda" onChange={() => {}} isPdvOnlyStore={isPdvOnlyStore} />}
        />
        <Route path="/admin/cardapio" element={<LocationProbe />} />
        <Route path="/admin/pdv/kds" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("PdvMobileBottomNav — Cardápio no mobile", () => {
  it("mostra 'Cardápio' no sheet 'Mais' e navega para /admin/cardapio", async () => {
    // Regressão: no PDV mobile não havia como criar cardápio — o FAB de
    // gerenciar cardápio é `hidden md:flex` (só desktop) e nem o menu ☰ da
    // topbar nem o "Mais" da barra inferior tinham o atalho, apesar de o
    // comentário do FAB afirmar que tinham. Lojas pdv_only (sem painel do
    // lojista) ficavam sem nenhum caminho para o cardápio no celular.
    const user = userEvent.setup();
    renderNav();

    // Antes de abrir o "Mais", o Cardápio não está visível.
    expect(screen.queryByRole("button", { name: "Cardápio" })).not.toBeInTheDocument();

    // Os botões da barra têm role="tab" (dentro do tablist) — o "Mais" é
    // um deles; os itens do sheet são <button> comuns.
    await user.click(screen.getByRole("tab", { name: "Mais opções" }));
    const cardapio = await screen.findByRole("button", { name: "Cardápio" });
    await user.click(cardapio);

    expect(await screen.findByTestId("location")).toHaveTextContent("/admin/cardapio");
  });
});

describe("PdvMobileBottomNav — Cozinha (KDS) no mobile (item 2.15)", () => {
  it("mostra 'Cozinha (KDS)' no sheet 'Mais' e navega para /admin/pdv/kds", async () => {
    // Regressão: o KDS era órfão — zero links no app, só por URL digitada.
    // Mesmo padrão do teste do Cardápio acima: o link vive no sheet "Mais".
    const user = userEvent.setup();
    renderNav();

    expect(screen.queryByRole("button", { name: "Cozinha (KDS)" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Mais opções" }));
    const kds = await screen.findByRole("button", { name: "Cozinha (KDS)" });
    await user.click(kds);

    expect(await screen.findByTestId("location")).toHaveTextContent("/admin/pdv/kds");
  });
});

describe("PdvMobileBottomNav — Somente PDV", () => {
  it("mostra 'Produtos' (não 'Cardápio') no sheet 'Mais' e navega igual", async () => {
    const user = userEvent.setup();
    renderNav(true);
    await user.click(screen.getByRole("tab", { name: "Mais opções" }));
    expect(screen.queryByRole("button", { name: "Cardápio" })).not.toBeInTheDocument();
    const produtos = await screen.findByRole("button", { name: "Produtos" });
    await user.click(produtos);
    expect(await screen.findByTestId("location")).toHaveTextContent("/admin/cardapio");
  });
});

describe("PdvMobileBottomNav — Mesas no Somente PDV (modo garçom)", () => {
  it("mostra Mesas na barra inferior e mantém Estoque no sheet Mais", async () => {
    const user = userEvent.setup();
    renderNav(true);
    expect(screen.getByRole("tab", { name: "Mesas" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Vender" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Histórico" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Estoque" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Mais opções" }));
    expect(await screen.findByRole("button", { name: "Estoque" })).toBeInTheDocument();
  });
});
