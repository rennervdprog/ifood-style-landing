import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import LinksPage from "../LinksPage";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          // Banco pendurado: o fallback precisa aparecer sem esperar isto.
          order: () => new Promise(() => {}),
        }),
      }),
    }),
  },
}));

describe("LinksPage", () => {
  it("mostra botões estáticos imediatamente, sem Carregando infinito", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <LinksPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText("Conhecer o PDV ItaSuper")).toBeInTheDocument();
    expect(screen.getByText("Teste grátis de 7 dias")).toBeInTheDocument();
    expect(screen.queryByText(/Carregando/i)).not.toBeInTheDocument();
  });
});
