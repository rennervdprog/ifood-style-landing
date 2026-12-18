import { fireEvent, render, screen } from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BlogIndex from "../BlogIndex";

const mocks = vi.hoisted(() => ({
  result: { data: null, error: new Error("banco fora") } as any,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          lte: () => ({
            order: () => ({
              order: () => ({
                limit: () => Promise.resolve(mocks.result),
              }),
            }),
          }),
        }),
      }),
    }),
  },
}));

describe("BlogIndex", () => {
  beforeEach(() => {
    mocks.result = { data: null, error: new Error("banco fora") };
  });

  it("distingue falha de carregamento de blog realmente vazio", async () => {
    render(
      <HelmetProvider>
        <MemoryRouter>
          <BlogIndex />
        </MemoryRouter>
      </HelmetProvider>,
    );

    expect(
      await screen.findByText("Não foi possível carregar os artigos"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Nenhum artigo encontrado/i)).not.toBeInTheDocument();

    mocks.result = { data: [], error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));

    expect(await screen.findByText(/Nenhum artigo encontrado/i)).toBeInTheDocument();
  });
});
