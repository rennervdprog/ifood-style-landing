import { fireEvent, render, screen } from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CityStoresPage from "../CityStoresPage";

const mocks = vi.hoisted(() => ({
  storesResult: { data: null, error: new Error("banco fora") } as any,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => ({
      select: () => {
        if (table === "stores_public") {
          return {
            eq: () => ({
              limit: () => Promise.resolve(mocks.storesResult),
            }),
          };
        }
        return {
          in: () => Promise.resolve({ data: [], error: null }),
        };
      },
    }),
  },
}));

function renderCity(path = "/lojas/itatinga-sp") {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/lojas/:cidade" element={<CityStoresPage />} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>,
  );
}

describe("CityStoresPage", () => {
  beforeEach(() => {
    mocks.storesResult = { data: null, error: new Error("banco fora") };
  });

  it("mostra erro com retry e depois o vazio real, sem fingir zero lojas", async () => {
    renderCity();

    expect(
      await screen.findByText("Não foi possível carregar as lojas"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/0 estabelecimentos/i)).not.toBeInTheDocument();

    mocks.storesResult = { data: [], error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));

    expect(
      await screen.findByText("Nenhuma loja ativa em Itatinga - SP"),
    ).toBeInTheDocument();
  });

  it("aceita slug com UF usando address_state", async () => {
    mocks.storesResult = {
      data: [
        {
          id: "store-1",
          name: "Loja da Cidade",
          slug: "loja-da-cidade",
          image_url: null,
          category: "Lanches",
          is_open: true,
          force_closed: false,
          rating: null,
          address_city: "Itatinga",
          address_state: "SP",
          address_neighborhood: "Centro",
        },
      ],
      error: null,
    };

    renderCity();

    expect(await screen.findByText("Loja da Cidade")).toBeInTheDocument();
    expect(screen.getByText("Lojas em Itatinga - SP")).toBeInTheDocument();
  });
});
