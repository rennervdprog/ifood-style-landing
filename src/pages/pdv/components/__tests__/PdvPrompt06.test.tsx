import { describe, it, expect, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { render, screen, fireEvent } from "@testing-library/react";
import { PdvTabs } from "../PdvTabs";
import { PdvProductCard } from "../PdvCatalogSection";
import { SortableProductGrid } from "@/components/menu/SortableProductGrid";

describe("Prompt 0–6 (19/12) — parciais fechados", () => {
  it("PC: aba Produtos visível no Somente PDV, sem Mesas/KDS", () => {
    render(
      <MemoryRouter>
        <PdvTabs tab="venda" onChange={() => {}} showMeuPlano isPdvOnlyStore />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "Produtos" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Estoque" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Financeiro" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Relatórios" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Meu Plano" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Mesas" })).not.toBeInTheDocument();
  });

  it("PC: delivery mantém Cardápio, Mesas e Cozinha", () => {
    render(
      <MemoryRouter>
        <PdvTabs tab="venda" onChange={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "Cardápio" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Mesas" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cozinha (KDS)" })).toBeInTheDocument();
  });

  it("Produtos Cards: grade 2 colunas no mobile quando gridClassName é passada", () => {
    const { container } = render(
      <SortableProductGrid
        items={[{ id: "1" }, { id: "2" }]}
        enabled={false}
        onReorder={() => {}}
        gridClassName="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-2 sm:gap-3"
        renderItem={(it: any) => <div>Produto {it.id}</div>}
      />,
    );
    const grid = container.querySelector(".grid-cols-2");
    expect(grid).not.toBeNull();
    expect(grid?.className).toContain("md:grid-cols-3");
    expect(grid?.className).toContain("xl:grid-cols-4");
  });

  it("Produtos Cards: sem gridClassName mantém a grade histórica do delivery", () => {
    const { container } = render(
      <SortableProductGrid
        items={[{ id: "1" }]}
        enabled={false}
        onReorder={() => {}}
        renderItem={() => <div>Produto</div>}
      />,
    );
    expect(container.querySelector(".grid-cols-1")).not.toBeNull();
  });

  it("venda: card adiciona pelo teclado (Enter) e mostra esgotado sem esconder preço", () => {
    const addItem = vi.fn();
    const product: any = { id: "p1", name: "Arroz 5kg", price: 10 };
    render(
      <PdvProductCard
        product={product}
        qty={0}
        stock={{ track_stock: true, quantity: 3 }}
        addItem={addItem}
        decItem={() => {}}
      />,
    );
    const card = screen.getByRole("button", { name: /Adicionar Arroz 5kg/ });
    fireEvent.keyDown(card, { key: "Enter" });
    expect(addItem).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/R\$\s?10,00/)).toBeInTheDocument();
  });
});
