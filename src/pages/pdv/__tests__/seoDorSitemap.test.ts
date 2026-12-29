import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PAGINAS_DOR_SEO, SEGMENTOS_SEO } from "@/pages/seo/segmentosSeo";
import { ROUTE_META } from "@/routes/meta";
import { ROUTES } from "@/routes/manifest";
import { isReservedSlug } from "@/routes/reservedSlugs";

/**
 * Guarda da correção de SEO de 29/12/2026: páginas de dor, sitemap
 * sem loja/cadastro, titles únicos nas rotas comerciais e prerender
 * de /pdv e /blog (que antes serviam o shell da home).
 */
const ler = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const DOR_PATHS = [
  ROUTES.public.fechamentoCaixaCego,
  ROUTES.public.controleGrade,
  ROUTES.public.pdvSemNotaFiscal,
];

describe("SEO 29/12/2026 — dor, sitemap e titles", () => {
  it("páginas de dor: URLs combinadas, reservadas, meta espelhada e guia/FAQ próprios", () => {
    expect(PAGINAS_DOR_SEO.map((p) => p.path)).toEqual(DOR_PATHS);
    for (const pagina of PAGINAS_DOR_SEO) {
      expect(isReservedSlug(pagina.slug)).toBe(true);
      expect(pagina.title.length).toBeLessThanOrEqual(60);
      expect(pagina.description.length).toBeLessThanOrEqual(155);
      expect(ROUTE_META[pagina.path]).toEqual({
        title: pagina.title,
        description: pagina.description,
      });
      expect(pagina.guia.length).toBe(3);
      expect(pagina.faqs.length).toBe(6);
      expect(pagina.naoFaz.join(" ")).toContain("Não emite nota fiscal nem NFC-e");
      const texto = JSON.stringify(pagina).toLowerCase();
      expect(texto).not.toContain("99,90");
      expect(texto).not.toContain("fundador");
    }
    expect(isReservedSlug("pdv")).toBe(true);
  });

  it("segmentos engrossados: guia de 3 seções e 6 FAQs por página", () => {
    for (const segmento of SEGMENTOS_SEO) {
      expect(segmento.guia.length).toBe(3);
      expect(segmento.faqs.length).toBe(6);
      const palavras = JSON.stringify(segmento).split(/\s+/).length;
      expect(palavras).toBeGreaterThan(1000);
    }
    for (const pagina of PAGINAS_DOR_SEO) {
      const palavras = JSON.stringify(pagina).split(/\s+/).length;
      expect(palavras).toBeGreaterThan(800);
    }
  });

  it("titles únicos nas rotas comerciais públicas", () => {
    const rotas = [
      "/",
      "/pdv",
      "/planos",
      "/blog",
      "/termos-de-uso",
      "/politica-de-privacidade",
      ...SEGMENTOS_SEO.map((s) => s.path),
      ...DOR_PATHS,
    ];
    const titles = rotas.map((r) => ROUTE_META[r]?.title);
    expect(titles.every(Boolean)).toBe(true);
    expect(new Set(titles).size).toBe(rotas.length);
  });

  it("sitemap commitado: só comercial/legal/blog, com lastmod, sem loja nem cadastro", () => {
    const sitemap = ler("public/sitemap.xml");
    const urls = [...sitemap.matchAll(/<loc>https:\/\/www\.itasuper\.com\.br([^<]*)<\/loc>/g)].map(
      (m) => m[1] || "/",
    );
    const lastmods = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)];
    expect(lastmods.length).toBe(urls.length);
    for (const proibida of [
      "/cadastro-lojista",
      "/cadastro-entregador",
      "/cadastro-motoboy-loja",
      "/download",
      "/links",
    ]) {
      expect(urls).not.toContain(proibida);
    }
    expect(urls.some((u) => u.startsWith("/lojas/"))).toBe(false);
    const permitidas = new Set([
      "/",
      "/pdv",
      "/planos",
      "/blog",
      "/termos-de-uso",
      "/politica-de-privacidade",
      ...SEGMENTOS_SEO.map((s) => s.path),
      ...DOR_PATHS,
    ]);
    for (const url of urls) {
      expect(permitidas.has(url) || url.startsWith("/blog/")).toBe(true);
    }
    for (const rota of permitidas) expect(urls).toContain(rota);
  });

  it("gerador do sitemap não puxa lojas do banco", () => {
    const gerador = ler("scripts/generate-sitemap.mjs");
    expect(gerador).not.toContain("stores_public");
    expect(gerador).not.toContain("/lojas/");
    expect(gerador).not.toContain('"/cadastro-lojista"');
    expect(gerador).not.toContain('"/download"');
    expect(gerador).not.toContain('"/links"');
  });

  it("prerender cobre /pdv, /blog e as páginas de dor com BreadcrumbList", () => {
    const script = ler("scripts/prerender-seo.mjs");
    for (const pagina of PAGINAS_DOR_SEO) expect(script).toContain(pagina.slug);
    expect(script).toContain('path: "/pdv"');
    expect(script).toContain('path: "/blog"');
    expect(script).toContain('"@type": "BreadcrumbList"');
    const pagina = ler("src/pages/SegmentoSeoPage.tsx");
    expect(pagina).toContain('"BreadcrumbList"');
    expect(pagina).toContain("segmento.guia");
  });

  it("home linka as páginas de dor com âncora descritiva", () => {
    const home = ler("src/pages/PdvHomePage.tsx");
    for (const path of DOR_PATHS) expect(home).toContain(`to="${path}"`);
  });
});
