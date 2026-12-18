import { describe, it, expect, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvTabs } from "../PdvTabs";

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderTabs(onChange = () => {}) {
  return render(
    <MemoryRouter initialEntries={["/admin/pdv"]}>
      <Routes>
        <Route
          path="/admin/pdv"
          element={<PdvTabs tab="venda" onChange={onChange} />}
        />
        <Route path="/admin/pdv/kds" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("PdvTabs — link para o KDS no desktop (item 2.15)", () => {
  it("mostra 'Cozinha (KDS)' ao lado das abas e navega para /admin/pdv/kds ao clicar", async () => {
    // Regressão: o KDS era órfão — zero links no app, só por URL digitada.
    // O botão não é uma aba (não troca `tab`): navega para a rota do KDS.
    const user = userEvent.setup();
    renderTabs();

    const kds = screen.getByRole("button", { name: "Cozinha (KDS)" });
    await user.click(kds);

    expect(await screen.findByTestId("location")).toHaveTextContent("/admin/pdv/kds");
  });

  it("não troca a aba ao clicar no KDS — navega, sem chamar onChange", async () => {
    // O botão do KDS não é uma aba: clicar nele navega para a rota e não
    // dispara a troca de aba do PDV.
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderTabs(onChange);

    await user.click(screen.getByRole("button", { name: "Cozinha (KDS)" }));
    expect(await screen.findByTestId("location")).toHaveTextContent("/admin/pdv/kds");
    expect(onChange).not.toHaveBeenCalled();
  });
});
