import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvTableSelector } from "../PdvTableSelector";

// (j) Fase 3 — gap 5: sem mesas nem comandas, o popover do seletor
// mostrava só "Balcão / Venda avulsa" + "Nova comanda no nome", sem
// dizer que não há mesa cadastrada (a mensagem já existia no
// PdvMesasView). Agora o popover mostra "Nenhuma mesa cadastrada".

const tablesState = vi.hoisted(() => ({ tables: [] as any[], tabs: [] as any[] }));

vi.mock("@/pages/pdv/state/usePdvTables", () => ({
  usePdvTables: () => ({
    tables: tablesState.tables,
    tabs: tablesState.tabs,
    refresh: vi.fn(),
  }),
  rpcOpenTab: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const renderSelector = () =>
  render(
    <PdvTableSelector
      storeId="store-teste"
      tableId=""
      setTableId={vi.fn()}
      selectedTable={null}
      setSelectedTable={vi.fn()}
      selectedTabId={null}
      setSelectedTabId={vi.fn()}
    />
  );

describe("PdvTableSelector — sem mesas nem comandas (gap 5)", () => {
  it("mostra 'Nenhuma mesa cadastrada' no popover", async () => {
    const user = userEvent.setup();
    tablesState.tables = [];
    tablesState.tabs = [];
    renderSelector();

    await user.click(screen.getByRole("button", { name: /Balcão/ }));

    expect(await screen.findByText("Nenhuma mesa cadastrada")).toBeInTheDocument();
    // As outras opções seguem lá: balcão e nova comanda no nome.
    expect(screen.getByText("Balcão / Venda avulsa")).toBeInTheDocument();
    expect(screen.getByText("Nova comanda no nome")).toBeInTheDocument();
  });

  it("com mesas cadastradas, a mensagem não aparece", async () => {
    const user = userEvent.setup();
    tablesState.tables = [{ id: "t1", label: "1", seats: 4, status: "free" }];
    tablesState.tabs = [];
    renderSelector();

    await user.click(screen.getByRole("button", { name: /Balcão/ }));

    expect(await screen.findByText("Mesas")).toBeInTheDocument();
    expect(screen.queryByText("Nenhuma mesa cadastrada")).not.toBeInTheDocument();
  });
});
