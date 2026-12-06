import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PdvQuickGridEditor } from "../PdvQuickGridEditor";

// (j) Fase 3 — gap 6: com 0 seções e 0 produtos, os blocos
// "Cor das categorias" e "Produtos" do editor de teclas renderizavam
// vazios, sem dizer nada. Agora mostram "Nenhuma categoria" e
// "Nenhum produto".

const resultsByTable: Record<string, { data: any[] }> = {
  menu_sections: { data: [] },
  products: { data: [] },
};

function makeChain(table: string) {
  const chain: any = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.order = () => chain;
  // O `await` das queryFns resolve a cadeia como thenable.
  chain.then = (resolve: any, reject: any) =>
    Promise.resolve(resultsByTable[table] ?? { data: [] }).then(resolve, reject);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => makeChain(table),
  },
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

function renderEditor() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PdvQuickGridEditor storeId="store-teste" />
    </QueryClientProvider>
  );
}

describe("PdvQuickGridEditor — estados vazios (gap 6)", () => {
  it("com 0 seções e 0 produtos, mostra 'Nenhuma categoria' e 'Nenhum produto'", async () => {
    const user = userEvent.setup();
    renderEditor();

    await user.click(screen.getByRole("button", { name: /Teclas rápidas do PDV/ }));

    expect(await screen.findByText("Nenhuma categoria")).toBeInTheDocument();
    expect(screen.getByText("Nenhum produto")).toBeInTheDocument();
  });
});
