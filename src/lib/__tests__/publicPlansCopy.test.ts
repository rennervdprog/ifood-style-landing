/**
 * Guarda de copy pública dos planos (auditoria 15/12/2026, itens P1 5–9).
 * A vitrine vende o PDV ItaSuper agora; o Essencial fica em breve, sem
 * simulador comparativo, sem módulo PDV e sem promessa de divisão do Pix.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (...parts: string[]) =>
  readFileSync(join(process.cwd(), ...parts), "utf8");

const planos = read("src", "pages", "PlanosPage.tsx");
const plansInfo = read("src", "lib", "plansInfo.ts");
const llms = read("public", "llms.txt");
const llmsFull = read("public", "llms-full.txt");

describe("copy pública dos planos", () => {
  it("não recomenda plano em breve em simulador comparativo", () => {
    expect(planos).not.toContain("ROICalculator");
    expect(planos).not.toContain("Faça as contas");
    expect(planos).not.toContain("AddonsSection");
    expect(planos).not.toContain("+ R$ 49/mês");
  });

  it("explica o fluxo completo dos R$ 0,99 com exemplo numérico", () => {
    expect(planos).toContain('id="taxa-entrega"');
    expect(planos).toContain("20 entregas por dia, durante 30 dias, faz 600 entregas");
    expect(planos).toContain("R$ 594 acumulados no mês");
    expect(planos).toContain("segunda de manhã quando o saldo passa de R$ 150");
    expect(planos).toContain("saldo de R$ 500 ou mais");
    expect(planos).toContain("mais de 30 dias sem pagar, bloqueia novos pedidos");
  });

  it("mantém Pix Direto sem divisão automática", () => {
    expect(planos).toContain("O cliente paga 100% à loja");
    expect(planos).toContain("sem taxa e sem divisão automática");
    expect(llmsFull).not.toContain("subconta");
    expect(llmsFull).not.toContain("Split automático");
    expect(llms).not.toContain("repasse rápido");
  });

  it("Essencial público é em breve e sem módulo PDV no card", () => {
    const fixed = plansInfo.slice(
      plansInfo.indexOf("const fixed: PlanInfo"),
      plansInfo.indexOf("const supporter: PlanInfo"),
    );
    expect(fixed).toContain('badge: "Em breve"');
    expect(fixed).not.toContain("PDV: módulo opcional");
    expect(fixed).not.toContain("Grátis na análise");
  });
});

describe("card do PDV ItaSuper sem linguagem de delivery", () => {
  const cadastro = read("src", "pages", "CadastroLojista.tsx");

  it("cadastro: selos e exemplo de pedido online só no Essencial", () => {
    expect(cadastro).toContain("Recebe na sua maquininha ou Pix");
    expect(cadastro).toContain(
      "Você recebe na sua maquininha ou no seu Pix — o PDV registra a forma de pagamento e fecha o caixa. Sem taxa por venda.",
    );
    // PlanFeeBreakdown (exemplo "Pedido via PIX") nunca para o pdv_only
    expect(cadastro).toContain('id === "pdv_only" ? (');
    expect(cadastro).not.toContain(
      "<PlanFeeBreakdown planId={id} orderValue={50} viaPix={true} />\n\n                          {id !== \"pdv_only\"",
    );
  });

  it("/planos: linhas do PDV são taxa por venda e mensalidade", () => {
    expect(planos).toContain("Taxa por venda");
    expect(planos).toContain("R$ 120 fixos após os 7 dias grátis");
    expect(planos).toContain(
      "Você recebe na sua maquininha ou no seu Pix — o PDV registra a forma de pagamento e fecha o caixa.",
    );
  });

  it("plansInfo: example do pdv_only explica o caixa, sem pedido online", () => {
    const pdv = plansInfo.slice(plansInfo.indexOf("const pdv_only: PlanInfo"));
    expect(pdv).toContain("maquininha ou no seu Pix");
    expect(pdv).not.toContain("Sem pedidos online");
  });
});

describe("nova home do PDV (aprovada em 17/12/2026)", () => {
  const home = read("src", "pages", "PdvHomePage.tsx");

  it("vende o PDV ItaSuper com preço, trial e sem taxa por venda", () => {
    expect(home).toContain("R$ 120/mês fixos, sem taxa por venda");
    expect(home).toContain("Testar 7 dias grátis");
    expect(home).toContain("Sem cartão");
    expect(home).toContain(
      "Você recebe na sua maquininha ou no seu Pix, direto.",
    );
    expect(home).toContain('to="/cadastro-lojista"');
  });

  it("Essencial em breve com Pix Direto só na seção do delivery", () => {
    expect(home).toContain("Essencial — delivery");
    expect(home).toContain("Pix Direto: 100% na conta da loja");
    expect(home).toContain("R$ 89,90/mês");
    expect(home).toContain("R$ 0,99 por entrega");
    expect(home).toContain("Entrar na lista de espera");
    // Pix Direto aparece uma única vez: no card do Essencial em breve
    expect(home.split("Pix Direto").length - 1).toBe(1);
  });

  it("sem linguagem de delivery no PDV, sem concorrente, sem Araruama", () => {
    expect(home).not.toContain("Pix 100% seu");
    expect(home).not.toContain("Comissão 0%");
    expect(home).not.toContain("Feito em Araruama");
    expect(home.toLowerCase()).not.toContain("ifood");
    expect(home.toLowerCase()).not.toContain("99food");
  });

  it("renderiza sem spinner bloqueante e home logada sem redirecionar", () => {
    // Aprovado pelo Renner em 20/12/2026: logado ve a home com
    // "Acessar painel" + "Sair", sem redirecionamento automatico.
    expect(home).not.toContain("animate-spin");
    expect(home).not.toContain('navigate("/admin", { replace: true })');
    expect(home).not.toContain('navigate("/entregador", { replace: true })');
    expect(home).not.toContain('navigate("/cliente", { replace: true })');
    expect(home).not.toContain("PartnerClientView");
    expect(home).toContain("Acessar painel");
    expect(home).toContain("Sair");
  });
});

describe("sem nome de concorrente na copy pública (regra permanente)", () => {
  const concorrentes = [
    "ifood",
    "99food",
    "anota ai",
    "anota aí",
    "brendi",
    "rappi",
    "uber eats",
    "goomer",
    "menudino",
    "cardápio web",
    "cardapioweb",
    "aiqfome",
    "cplug",
    "accon",
  ];
  const arquivosPublicos: Array<[string, string]> = [
    ["index.html (meta/keywords/OG/Twitter/JSON-LD)", read("index.html")],
    [
      "PizzaSizesCatalogManager (painel do lojista)",
      read("src", "components", "pizza", "PizzaSizesCatalogManager.tsx"),
    ],
    ["CouponManager (painel do lojista)", read("src", "components", "CouponManager.tsx")],
    [
      "CouponManagerReorg (painel do lojista)",
      read("src", "components", "CouponManagerReorg.tsx"),
    ],
    ["llms.txt", llms],
    ["llms-full.txt", llmsFull],
    ["sitemap.xml", read("public", "sitemap.xml")],
    ["feed.xml", read("public", "feed.xml")],
    ["robots.txt", read("public", "robots.txt")],
  ];

  it("nenhum arquivo público cita concorrente pelo nome", () => {
    for (const [nome, conteudo] of arquivosPublicos) {
      const lower = conteudo.toLowerCase();
      for (const concorrente of concorrentes) {
        expect(lower, `${nome} cita "${concorrente}"`).not.toContain(concorrente);
      }
    }
  });
});

describe("ajustes finais 30/12/2026 — nome público e /cadastro", () => {
  const nomeAntigo = ["Somente", "PDV"].join(" ");
  const publicos: Array<[string, string]> = [
    ["index.html (JSON-LD)", read("index.html")],
    ["meta das rotas", read("src", "routes", "meta.tsx")],
    ["prerender SEO", read("scripts", "prerender-seo.mjs")],
    ["tabela comparativa", read("src", "components", "PlansComparisonTable.tsx")],
    ["páginas de segmento/dor", read("src", "pages", "SegmentoSeoPage.tsx")],
    ["home guardada", read("src", "pages", "Index.tsx")],
    ["cadastro", read("src", "pages", "CadastroLojista.tsx")],
    ["termos vigentes", read("src", "content", "legal", "terms_v7_0.md")],
    ["llms.txt", llms],
    ["llms-full.txt", llmsFull],
  ];

  it("zero nome antigo do plano nas superfícies públicas", () => {
    for (const [nome, conteudo] of publicos) {
      expect(conteudo, `${nome} ainda cita o nome antigo`).not.toContain(nomeAntigo);
    }
  });

  it("/cadastro redireciona permanente e a SPA preserva query/hash", () => {
    const vercel = read("vercel.json");
    expect(vercel).toContain(
      '{ "source": "/cadastro", "destination": "/cadastro-lojista", "permanent": true }',
    );
    const rotas = read("src", "routes", "domains", "public.routes.tsx");
    expect(rotas).toContain('path="/cadastro"');
    expect(rotas).toContain("`/cadastro-lojista${search}${hash}`");
    const sitemap = read("public", "sitemap.xml");
    expect(sitemap).not.toContain("itasuper.com.br/cadastro</loc>");
    expect(sitemap).not.toContain("itasuper.com.br/cadastro?");
  });
});
