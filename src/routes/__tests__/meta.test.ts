import { describe, it, expect } from "vitest";
import { ROUTE_META } from "@/routes/meta";
import { ROUTES } from "@/routes/manifest";

// Auditoria 15/12/2026, item 14: título/descrição únicos por página
// pública e verdadeiros ao estado atual (PDV primeiro, Essencial em
// breve). Este guarda impede rota pública sem meta e promessa de
// delivery aberto na descrição.
const PUBLIC_PATHS = [
  ROUTES.public.home,
  ROUTES.public.pdv,
  ROUTES.public.planos,
  ROUTES.lojista.cadastroLojista,
  ROUTES.public.blog,
  ROUTES.public.links,
  ROUTES.public.termos,
  ROUTES.public.privacidade,
  "/cookies",
  ROUTES.cliente.home,
];

describe("ROUTE_META — páginas públicas", () => {
  it("toda página pública tem título e descrição próprios", () => {
    for (const path of PUBLIC_PATHS) {
      const entry = ROUTE_META[path];
      expect(entry, `sem meta para ${path}`).toBeTruthy();
      expect(entry.title.length).toBeGreaterThan(10);
      expect(entry.description.length).toBeGreaterThan(30);
    }
    const titles = PUBLIC_PATHS.map((p) => ROUTE_META[p].title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("nenhuma descrição promete delivery aberto nem repete o título genérico antigo", () => {
    for (const path of PUBLIC_PATHS) {
      const { title, description } = ROUTE_META[path];
      expect(title).not.toContain("Sistema de delivery e cardápio digital");
      expect(description.toLowerCase()).not.toContain("peça delivery");
      expect(description.toLowerCase()).not.toContain("entrega rápida");
    }
  });

  it("planos e cadastro citam os 7 dias grátis e o Essencial em breve", () => {
    for (const path of [ROUTES.public.planos, ROUTES.lojista.cadastroLojista]) {
      expect(ROUTE_META[path].description).toContain("7 dias grátis");
      expect(ROUTE_META[path].description).toContain("R$ 120/mês");
      expect(ROUTE_META[path].description.toLowerCase()).toContain("em breve");
    }
  });
});
