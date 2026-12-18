/**
 * Teste-guarda do BLOCO 5 (textos de gravidade alta, E2E PDV 18/12/2026).
 * Trava as promessas que enganavam o lojista pra não voltarem:
 * offline garantido, concorrente em copy pública, "emissão de nota",
 * oferta morta (/vaga, promo Essencial R$ 0), meta vendendo delivery
 * a preço 0, card de migração executando Essencial "em breve" e
 * prompt do sales-coach com preço errado.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const read = (...parts: string[]) =>
  readFileSync(join(process.cwd(), ...parts), "utf8");

const PUBLIC_COPY_FILES = [
  ["src", "pages", "PdvHomePage.tsx"],
  ["src", "pages", "PdvLandingPage.tsx"],
  ["src", "pages", "PartnerOnboarding.tsx"],
  ["src", "pages", "PlanosPage.tsx"],
  ["src", "pages", "CadastroLojista.tsx"],
  ["src", "pages", "Index.tsx"],
  ["src", "components", "MenuImportCSV.tsx"],
  ["index.html"],
] as const;

const BANNED: Array<[RegExp, string]> = [
  [/nenhuma venda se perde/i, "offline garantido"],
  [/offline de verdade|modo offline real/i, "offline absoluto"],
  [/vende até sem internet/i, "offline garantido no título"],
  [/emissão de nota/i, "lê como nota fiscal"],
  [/cupom fiscal/i, "não emitimos cupom fiscal"],
  [/pix automático|pix automatico/i, "Pix automático não existe"],
  [/grátis para sempre|gratis para sempre/i, "Essencial grátis pra sempre não existe"],
  [/\+50 lojistas|10k\+/i, "número inventado"],
  [/anota aí|anota ai|ifood|99food|brendi|goomer|menudino|rappi/i, "concorrente em copy pública"],
  [/amarelo|yellow-|amber-/i, "nunca amarelo/âmbar em layout"],
];

describe("copy pública — promessas proibidas não voltam (bloco 5)", () => {
  for (const parts of PUBLIC_COPY_FILES) {
    it(parts.join("/"), () => {
      const src = read(...parts);
      for (const [re, why] of BANNED) {
        expect(src, `${parts.join("/")}: ${why}`).not.toMatch(re);
      }
    });
  }

  it("home e /pdv qualificam a fila offline sem garantia", () => {
    expect(read("src", "pages", "PdvHomePage.tsx")).toMatch(/fila no aparelho/i);
    expect(read("src", "pages", "PdvHomePage.tsx")).toMatch(/não uma garantia/i);
    expect(read("src", "pages", "PdvLandingPage.tsx")).toMatch(/fila no aparelho/i);
    expect(read("src", "pages", "PdvLandingPage.tsx")).toMatch(/não uma garantia/i);
  });

  it("/vaga saiu do ar e redireciona pro cadastro do PDV", () => {
    expect(existsSync(join(process.cwd(), "src", "pages", "VagaPromoPage.tsx"))).toBe(false);
    const routes = read("src", "routes", "domains", "public.routes.tsx");
    expect(routes).toMatch(/path="\/vaga\/:cidade" element=\{<Navigate to="\/cadastro-lojista"/);
  });

  it("cadastro não força Essencial R$ 0 por promo", () => {
    const src = read("src", "pages", "CadastroLojista.tsx");
    expect(src).not.toMatch(/apply_promo_to_store/);
    expect(src).not.toMatch(/promoCode/);
  });

  it("/parceiro vende o PDV real e o Essencial como em breve", () => {
    const src = read("src", "pages", "PartnerOnboarding.tsx");
    expect(src).toMatch(/R\$ 120\/mês fixos, sem taxa por venda/);
    expect(src).toMatch(/7 dias/);
    expect(src).toMatch(/Essencial \(delivery\) está em breve|Essencial \(delivery\) — em breve|em breve — R\$ 89,90/);
    expect(src).not.toMatch(/R\$ ?90(?![\d,])|6% por pedido/);
  });

  it("meta/OG/JSON-LD vendem o PDV com preço real, não delivery a 0", () => {
    const html = read("index.html");
    expect(html).toMatch(/ItaSuper PDV/);
    expect(html).not.toMatch(/"price": "0"/);
    expect(html).toMatch(/"price": "120"/);
    expect(html).not.toMatch(/Sistema de delivery e cardápio digital/);
  });

  it("card do Essencial no PDV é lista de espera, sem executar migração", () => {
    const src = read("src", "pages", "pdv", "components", "PdvMigratePlanCard.tsx");
    expect(src).not.toMatch(/migrate_to_essencial/);
    expect(src).toMatch(/em breve/i);
    expect(src).toMatch(/lista de espera/i);
    expect(src).toMatch(/30 dias de aviso/);
  });

  it("cupom impresso diz sem valor fiscal", () => {
    expect(read("src", "lib", "thermalPrint.ts")).toMatch(/sem valor fiscal/i);
  });

  it("prompt do sales-coach com preços reais e só 'marketplace'", () => {
    const src = read("supabase", "functions", "sales-coach", "index.ts");
    expect(src).toMatch(/R\$ 120\/mês fixos, sem taxa por venda/);
    expect(src).toMatch(/7 dias, sem cadastrar cartão/);
    expect(src).toMatch(/R\$ 89,90\/mês \+ R\$ 0,99 por entrega/);
    expect(src).toMatch(/EM BREVE/);
    expect(src).not.toMatch(/R\$ ?180|R\$ ?2,00\/entrega|6% por pedido|cupom fiscal|repasse PIX automático/i);
    expect(src).not.toMatch(/ifood|rappi|goomer|anota|menudino/i);
  });
});
