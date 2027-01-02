import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PAGINAS_DOR_SEO, SEGMENTOS_SEO } from "@/pages/seo/segmentosSeo";
import { ROUTE_META } from "@/routes/meta";
import { isReservedSlug } from "@/routes/reservedSlugs";

/**
 * Guarda da correção de SEO de 02/01/2027: soft-404 morto
 * (middleware com 404 real), cadastro noindex com título próprio,
 * posts do blog prerenderizados com conteúdo próprio, metas
 * únicas de 140–160 chars e loja demo/teste fora da indexação.
 */
const ler = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("SEO 02/01/2027 — soft-404, blog e metas", () => {
  it("middleware responde 404 real e fail-open para loja", () => {
    const mw = ler("middleware.ts");
    expect(mw).toContain("status: 404");
    expect(mw).toContain("Página não encontrada");
    expect(mw).toContain("noindex, follow");
    expect(mw).toContain("store_bootstrap");
    // Fail-open: só 404 com prova de inexistência.
    expect(mw).toContain("existe === false");
    expect(mw).not.toContain("existe !== true");
    for (const rota of ["/cadastro-lojista", "/blog", "/admin/pdv", "/garcom/"]) {
      expect(mw).toContain(rota);
    }
  });

  it("prerender cobre posts, termos, privacidade e cadastro noindex", () => {
    const script = ler("scripts/prerender-seo.mjs");
    for (const rota of [
      "/termos-de-uso",
      "/politica-de-privacidade",
      "/cadastro-lojista",
    ]) {
      expect(script).toContain(`path: "${rota}"`);
    }
    expect(script).toContain('robots: "noindex, follow"');
    expect(script).toContain("blog_posts?select=");
    expect(script).toContain('"@type": "Article"');
    expect(script).toContain("conteudoHtml");
    // Índice do blog linka com título editorial, não slug.
    expect(script).toContain("rotulo: post.title");
    expect(script).not.toContain('.replace(/-/g, " ")');
  });

  it("vercel serve prerender novo e mantém /cadastro 308", () => {
    const vercel = JSON.parse(ler("vercel.json"));
    for (const rota of ["/termos-de-uso", "/politica-de-privacidade", "/cadastro-lojista"]) {
      expect(
        vercel.rewrites.some(
          (r: { source: string; destination: string }) =>
            r.source === rota && r.destination === `${rota}/index.html`,
        ),
      ).toBe(true);
    }
    // Sem rewrite explícito de post: filesystem serve o prerender
    // e post novo sem deploy segue na SPA/edge, sem 404 para humano.
    expect(
      vercel.rewrites.some(
        (r: { source: string; destination: string }) =>
          r.source === "/blog/:slug" && r.destination === "/blog/:slug/index.html",
      ),
    ).toBe(false);
    expect(
      vercel.redirects.some(
        (r: { source: string; destination: string; permanent: boolean }) =>
          r.source === "/cadastro" &&
          r.destination === "/cadastro-lojista" &&
          r.permanent === true,
      ),
    ).toBe(true);
    const cadastro = vercel.headers.find(
      (h: { source: string }) => h.source === "/cadastro-lojista",
    );
    expect(JSON.stringify(cadastro)).toContain("X-Robots-Tag");
    expect(JSON.stringify(cadastro)).toContain("noindex");
  });

  it("metas públicas únicas entre 140 e 160 caracteres", () => {
    const rotas = [
      "/",
      "/pdv",
      "/planos",
      "/blog",
      "/termos-de-uso",
      "/politica-de-privacidade",
      ...SEGMENTOS_SEO.map((s) => s.path),
      ...PAGINAS_DOR_SEO.map((p) => p.path),
    ];
    const descricoes = rotas.map((r) => ROUTE_META[r]?.description);
    expect(descricoes.every(Boolean)).toBe(true);
    expect(new Set(descricoes).size).toBe(rotas.length);
    for (const descricao of descricoes) {
      expect(descricao.length).toBeGreaterThanOrEqual(140);
      expect(descricao.length).toBeLessThanOrEqual(160);
    }
    for (const pagina of [...SEGMENTOS_SEO, ...PAGINAS_DOR_SEO]) {
      expect(ROUTE_META[pagina.path]).toEqual({
        title: pagina.title,
        description: pagina.description,
      });
    }
  });

  it("robots bloqueia loja/cidade/token em todo grupo de robô", () => {
    const robots = ler("public/robots.txt");
    expect(robots).not.toContain("Allow: /loja/");
    const grupos = robots.split(/\n(?=User-agent: )/);
    for (const grupo of grupos) {
      if (!grupo.startsWith("User-agent:")) continue;
      for (const bloqueado of ["/loja/", "/lojas/", "/garcom/", "/convite-rede/"]) {
        expect(grupo).toContain(`Disallow: ${bloqueado}`);
      }
    }
    // Cadastro segue rastreável para o noindex ser lido.
    expect(robots).not.toContain("Disallow: /cadastro-lojista");
  });

  it("slug reservado cobre os primeiros segmentos reais", () => {
    for (const slug of [
      "admin-teste",
      "afiliado",
      "cadastro",
      "convite-rede",
      "cookies",
      "matriz-v2",
      "politica-de-cookies",
      "super-admin-teste",
    ]) {
      expect(isReservedSlug(slug)).toBe(true);
    }
  });

  it("preview de loja inexistente responde 404, não OG genérico", () => {
    const og = ler("api/og.ts");
    expect(og).toContain("status: 404");
    expect(og).toContain("Loja não encontrada");
  });
});
