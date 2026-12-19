import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { productViewStorageKey, readProductViewMode } from "../productViewMode";
import { ProductViewToggle } from "@/components/ProductViewToggle";
import { SectionNav } from "@/components/menu/SectionNav";

describe("Lista | Cards (19/12/2026)", () => {
  beforeEach(() => localStorage.clear());

  it("padrão é Lista nas duas telas", () => {
    expect(readProductViewMode("produtos", "loja-1")).toBe("lista");
    expect(readProductViewMode("venda", "loja-1")).toBe("lista");
  });

  it("escolha é por loja e por tela", () => {
    localStorage.setItem(productViewStorageKey("produtos", "loja-1"), "cards");
    expect(readProductViewMode("produtos", "loja-1")).toBe("cards");
    expect(readProductViewMode("venda", "loja-1")).toBe("lista");
    expect(readProductViewMode("produtos", "loja-2")).toBe("lista");
  });

  it("seletor visível com estado claro", () => {
    const onChange = (m: string) => { (window as any).__mode = m; };
    render(<ProductViewToggle mode="lista" onChange={onChange as any} />);
    expect(screen.getByRole("button", { name: /Lista/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Cards/ }));
    expect((window as any).__mode).toBe("cards");
  });
});

describe("Categoria única no Somente PDV", () => {
  const base = {
    items: [{ id: "s1", name: "Mercearia", count: 2 }],
    activeId: "all" as const,
    onSelect: () => {},
    onManage: () => {},
    onNewSection: () => {},
    totalProducts: 3,
    unsectionedCount: 1,
  };
  it("pdv_only fala Categorias/Sem categoria/Nova categoria", () => {
    render(<SectionNav {...base} isPdvOnlyStore />);
    expect(screen.getAllByText("Categorias").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Sem categoria").length).toBeGreaterThan(0);
    expect(screen.queryByText("Seções")).toBeNull();
    expect(screen.queryByText("Sem seção")).toBeNull();
  });
  it("delivery mantém Seções", () => {
    render(<SectionNav {...base} />);
    expect(screen.getAllByText("Seções").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Sem seção").length).toBeGreaterThan(0);
  });
});
