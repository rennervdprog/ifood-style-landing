import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PRECO_MENSAL, SEGMENTOS_SEO, WHATSAPP_URL } from "@/pages/seo/segmentosSeo";
import { ROUTE_META } from "@/routes/meta";
import { ROUTES } from "@/routes/manifest";
import { isReservedSlug } from "@/routes/reservedSlugs";

/**
 * Guarda das páginas públicas de segmento (SEO 21/12/2026).
 * Preço só R$ 120/mês (sem oferta de fundador), sem promessa de
 * fiscal/delivery/comanda/meio a meio/ficha técnica, meta e sitemap
 * alinhados com o conteúdo.
 */
const PATHS = [
  ROUTES.public.pdvLojaDeRoupa,
  ROUTES.public.pdvMarmitaria,
  ROUTES.public.pdvVarejo,
];

describe("páginas SEO de segmento", () => {
  it("são exatamente as 3 URLs combinadas, reservadas do catch-all de loja", () => {
    expect(SEGMENTOS_SEO.map((s) => s.path)).toEqual(PATHS);
    for (const segmento of SEGMENTOS_SEO) {
      expect(isReservedSlug(segmento.slug)).toBe(true);
      expect(segmento.ogImage).toMatch(/^\/seo\/pdv-[a-z-]+\.png$/);
    }
  });

  it("title até 60 e description até 155, únicos e iguais ao ROUTE_META", () => {
    const titles = new Set<string>();
    const descriptions = new Set<string>();
    for (const segmento of SEGMENTOS_SEO) {
      expect(segmento.title.length).toBeLessThanOrEqual(60);
      expect(segmento.description.length).toBeLessThanOrEqual(155);
      titles.add(segmento.title);
      descriptions.add(segmento.description);
      expect(ROUTE_META[segmento.path]).toEqual({
        title: segmento.title,
        description: segmento.description,
      });
    }
    expect(titles.size).toBe(3);
    expect(descriptions.size).toBe(3);
  });

  it("preço é só R$ 120/mês, sem oferta de fundador em nenhum lugar", () => {
    expect(PRECO_MENSAL).toBe(120);
    const tudo = JSON.stringify(SEGMENTOS_SEO);
    expect(tudo).not.toContain("99,90");
    expect(tudo.toLowerCase()).not.toContain("fundador");
    for (const segmento of SEGMENTOS_SEO) {
      expect(segmento.description).toContain("R$ 120/mês");
    }
  });

  it("não promete fiscal, delivery, comanda, meio a meio nem ficha técnica", () => {
    for (const segmento of SEGMENTOS_SEO) {
      const texto = JSON.stringify(segmento).toLowerCase();
      expect(texto).not.toContain("meio a meio");
      expect(texto).not.toContain("ficha técnica");
      expect(texto).not.toContain("emitimos nota");
      expect(texto).not.toContain("emite nota fiscal.");
      // Limites ditos na própria página:
      expect(segmento.naoFaz.join(" ")).toContain("Não emite nota fiscal nem NFC-e");
      expect(segmento.naoFaz.join(" ")).toContain("Delivery e cardápio digital não fazem parte");
    }
    const marmitaria = SEGMENTOS_SEO[1];
    expect(marmitaria.naoFaz.join(" ")).toContain("Não é comanda de mesa");
  });

  it("estrutura completa: passos, recursos, incluído, limites e 4-6 FAQs", () => {
    for (const segmento of SEGMENTOS_SEO) {
      expect(segmento.h1.length).toBeGreaterThan(20);
      expect(segmento.abertura.length).toBeGreaterThanOrEqual(2);
      expect(segmento.passos.length).toBeGreaterThanOrEqual(3);
      expect(segmento.recursos.length).toBeGreaterThanOrEqual(4);
      expect(segmento.incluido.length).toBeGreaterThanOrEqual(4);
      expect(segmento.naoFaz.length).toBeGreaterThanOrEqual(3);
      expect(segmento.faqs.length).toBeGreaterThanOrEqual(4);
      expect(segmento.faqs.length).toBeLessThanOrEqual(6);
      expect(segmento.demoAlt.length).toBeGreaterThan(40);
    }
  });

  it("CTA usa o WhatsApp público que já existe no site", () => {
    expect(WHATSAPP_URL).toBe("https://wa.me/5522992796291");
  });

  it("sitemap commitado e gerador incluem as 3 páginas; robots não bloqueia", () => {
    const raiz = process.cwd();
    const sitemap = readFileSync(join(raiz, "public/sitemap.xml"), "utf8");
    const gerador = readFileSync(join(raiz, "scripts/generate-sitemap.mjs"), "utf8");
    const robots = readFileSync(join(raiz, "public/robots.txt"), "utf8");
    for (const path of PATHS) {
      expect(sitemap).toContain(`https://www.itasuper.com.br${path}`);
      expect(gerador).toContain(`"${path}"`);
      expect(robots).not.toContain(`Disallow: ${path}`);
    }
  });

  it("página declara canonical, OG/Twitter e schema SoftwareApplication + FAQPage", () => {
    const fonte = readFileSync(join(process.cwd(), "src/pages/SegmentoSeoPage.tsx"), "utf8");
    expect(fonte).toContain('rel="canonical"');
    expect(fonte).toContain('property="og:image"');
    expect(fonte).toContain('name="twitter:card"');
    expect(fonte).toContain('"SoftwareApplication"');
    expect(fonte).toContain('"BusinessApplication"');
    expect(fonte).toContain('"FAQPage"');
    expect(fonte).toContain("priceCurrency");
    expect(fonte).not.toContain("99,90");
  });
});
