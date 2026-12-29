import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SEGMENTOS_SEO } from "@/pages/seo/segmentosSeo";
import { ROUTE_META } from "@/routes/meta";

/**
 * Guarda do prerender de SEO/IA (21/12/2026): home, /planos e as 3
 * páginas de segmento servem title/description/canonical/OG/JSON-LD
 * da própria rota no HTML inicial (scripts/prerender-seo.mjs, rodado
 * depois do vite build), sem depender de JavaScript. Este teste
 * amarra script, build, Vercel, robots e llms.txt para a árvore não
 * desmontar em silêncio.
 */
const ler = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const ROTAS = [
  "/planos",
  "/pdv",
  "/blog",
  "/sistema-pdv-para-loja-de-roupa",
  "/sistema-pdv-para-marmitaria",
  "/sistema-pdv-para-varejo",
  "/fechamento-de-caixa-cego",
  "/controle-de-grade-tamanho-cor",
  "/pdv-sem-nota-fiscal",
];

describe("prerender SEO/IA", () => {
  it("build roda o prerender depois do vite build", () => {
    const pkg = JSON.parse(ler("package.json"));
    expect(pkg.scripts.build).toContain("vite build && node scripts/prerender-seo.mjs");
  });

  it("script cobre home, planos e os 3 segmentos da fonte única", () => {
    const script = ler("scripts/prerender-seo.mjs");
    for (const segmento of SEGMENTOS_SEO) {
      expect(script).toContain(segmento.slug);
    }
    expect(script).toContain('path: "/"');
    expect(script).toContain('path: "/planos"');
    // Conteúdo sai das fontes das páginas, não de cópia solta.
    expect(script).toContain("src/pages/seo/segmentosSeo.ts");
    expect(script).toContain("src/pages/PlanosPage.tsx");
    expect(script).toContain("src/pages/PdvHomePage.tsx");
  });

  it("title/description de home e planos espelham o ROUTE_META", () => {
    const script = ler("scripts/prerender-seo.mjs");
    expect(script).toContain(ROUTE_META["/"].title);
    expect(script).toContain(ROUTE_META["/planos"].title);
    expect(script).toContain(ROUTE_META["/planos"].description);
  });

  it("schema completo, preço verdadeiro e limites honestos", () => {
    const script = ler("scripts/prerender-seo.mjs");
    for (const tipo of ["Organization", "WebSite", "WebPage", "SoftwareApplication", "FAQPage"]) {
      expect(script).toContain(`"@type": "${tipo}"`);
    }
    expect(script).toContain('price: "120"');
    expect(script).toContain('priceCurrency: "BRL"');
    expect(script).toContain("7 dias grátis");
    expect(script).toContain("Não emite nota fiscal nem NFC-e");
    expect(script).not.toContain("99,90");
    expect(script.toLowerCase()).not.toContain("fundador");
  });

  it("Vercel serve o HTML prerenderizado de cada rota, sem cache velho", () => {
    const vercel = JSON.parse(ler("vercel.json"));
    for (const rota of ROTAS) {
      expect(
        vercel.rewrites.some(
          (r: { source: string; destination: string }) =>
            r.source === rota && r.destination === `${rota}/index.html`,
        ),
      ).toBe(true);
      expect(
        vercel.redirects.some(
          (r: { source: string; destination: string }) =>
            r.source === `${rota}/` && r.destination === rota,
        ),
      ).toBe(true);
      const header = vercel.headers.find(
        (h: { source: string }) => h.source === rota,
      );
      expect(JSON.stringify(header)).toContain("no-cache");
    }
    // Rewrite explícito vem antes do catch-all da SPA.
    const fontes = vercel.rewrites.map((r: { source: string }) => r.source);
    expect(fontes.indexOf("/planos")).toBeLessThan(fontes.length - 1);
  });

  it("robots: grupo de robô de IA/buscador não libera área logada", () => {
    const robots = ler("public/robots.txt");
    const grupos = robots.split(/\n(?=User-agent: )/);
    for (const grupo of grupos) {
      if (!grupo.startsWith("User-agent:")) continue;
      expect(grupo).toContain("Allow: /");
      for (const bloqueado of ["/admin", "/super-admin", "/painel", "/auth", "/kds/"]) {
        expect(grupo).toContain(`Disallow: ${bloqueado}`);
      }
    }
    expect(robots).toContain("Sitemap: https://www.itasuper.com.br/sitemap.xml");
  });

  it("llms.txt e llms-full.txt apontam os segmentos e os limites", () => {
    for (const arquivo of ["public/llms.txt", "public/llms-full.txt"]) {
      const texto = ler(arquivo);
      for (const segmento of SEGMENTOS_SEO) {
        expect(texto).toContain(segmento.path);
      }
      expect(texto).toContain("R$ 120/mês");
      expect(texto.toLowerCase()).toContain("não emite nota fiscal");
    }
  });

  it("sitemap gerador mantém home, planos, segmentos, dor e blog", () => {
    const gerador = ler("scripts/generate-sitemap.mjs");
    for (const rota of ["/", ...ROTAS.filter((r) => r !== "/blog")]) {
      expect(gerador).toContain(`"${rota}"`);
    }
    expect(gerador).toContain("${SITE}/blog");
  });

  it("shell sem keyword stuffing nem geo local indevida", () => {
    const shell = ler("index.html");
    expect(shell).not.toContain('name="keywords"');
    expect(shell).not.toContain('name="geo.');
    expect(shell).toContain(ROUTE_META["/"].title);
  });
});
