// Prerender de SEO/IA (21/12/2026) — roda DEPOIS do `vite build`.
//
// Problema que resolve: o site é SPA e toda rota servia o mesmo
// index.html (canonical da home, sem FAQ no HTML). Buscador que
// renderiza JS até lia, mas crawler de IA e robô sem JS viam as
// páginas de segmento e /planos como cópia da home.
//
// O que faz: para home, /planos, /pdv, /blog, as 3 páginas de
// segmento e as 3 páginas de dor, gera
// dist/<rota>/index.html a partir do shell buildado, com title,
// description, canonical, Open Graph/Twitter e JSON-LD da própria
// rota no HTML inicial, mais um <noscript> semântico com o mesmo
// conteúdo visível da página (H1, preço, limites, FAQ e links
// internos) para quem lê sem JavaScript. O React monta por cima
// normalmente; nada muda para o visitante com JS.
//
// Fonte do conteúdo: segmentos vêm de src/pages/seo/segmentosSeo.ts
// (fonte única das páginas); FAQ de /planos vem de PlanosPage.tsx e
// o da home de PdvHomePage.tsx — schema só com o que está visível.
// Se uma fonte mudar de formato e a extração falhar, o build quebra
// aqui com erro claro em vez de publicar meta errada em silêncio.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const SITE = "https://www.itasuper.com.br";
const DIST = "dist";

function fail(msg) {
  throw new Error(`[prerender-seo] ${msg}`);
}

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function norm(s) {
  return String(s).replace(/\s+/g, " ").trim();
}

// Extrai o valor de `campo: "..."` (aspas duplas, pode quebrar linha
// antes do valor) dentro de um trecho de fonte.
function campo(trecho, nome) {
  const m = trecho.match(new RegExp(`${nome}:\\s*"([^"]*)"`));
  return m ? norm(m[1]) : null;
}

// Extrai array de strings `campo: [ "a", "b" ]`.
function lista(trecho, nome) {
  const m = trecho.match(new RegExp(`${nome}:\\s*\\[([\\s\\S]*?)\\]`));
  if (!m) return [];
  return [...m[1].matchAll(/"([^"]*)"/g)].map((x) => norm(x[1]));
}

// ---------- segmentos: fonte única segmentosSeo.ts ----------
function lerSegmentos() {
  const fonte = readFileSync("src/pages/seo/segmentosSeo.ts", "utf8");
  const slugs = [
    "sistema-pdv-para-loja-de-roupa",
    "sistema-pdv-para-marmitaria",
    "sistema-pdv-para-varejo",
    "fechamento-de-caixa-cego",
    "controle-de-grade-tamanho-cor",
    "pdv-sem-nota-fiscal",
  ];
  return slugs.map((slug, i) => {
    const ini = fonte.indexOf(`slug: "${slug}"`);
    if (ini < 0) fail(`segmento ${slug} não encontrado em segmentosSeo.ts`);
    const prox = slugs[i + 1]
      ? fonte.indexOf(`slug: "${slugs[i + 1]}"`)
      : fonte.length;
    const trecho = fonte.slice(ini, prox);
    const faqs = [...trecho.matchAll(/pergunta:\s*"([^"]*)",\s*resposta:\s*"([^"]*)"/g)].map(
      (m) => ({ q: norm(m[1]), a: norm(m[2]) }),
    );
    // Passos, blocos e guia compartilham titulo/texto: viram as
    // seções do <noscript>, com o mesmo conteúdo visível da página.
    const secoes = [...trecho.matchAll(/titulo:\s*"([^"]*)",\s*texto:\s*"([^"]*)"/g)].map(
      (m) => ({ titulo: norm(m[1]), texto: norm(m[2]) }),
    );
    const seg = {
      path: `/${slug}`,
      nome: campo(trecho, "nome"),
      title: campo(trecho, "title"),
      description: campo(trecho, "description"),
      h1: campo(trecho, "h1"),
      intro: campo(trecho, "heroSub"),
      ogImage: campo(trecho, "ogImage"),
      incluido: lista(trecho, "incluido"),
      naoFaz: lista(trecho, "naoFaz"),
      secoes,
      faqs,
    };
    for (const k of ["nome", "title", "description", "h1", "intro", "ogImage"]) {
      if (!seg[k]) fail(`segmento ${slug}: campo ${k} não extraído`);
    }
    if (faqs.length < 6) fail(`segmento ${slug}: só ${faqs.length} FAQs extraídas`);
    if (secoes.length < 8) fail(`segmento ${slug}: só ${secoes.length} seções extraídas`);
    if (!seg.incluido.length || !seg.naoFaz.length) {
      fail(`segmento ${slug}: incluido/naoFaz vazios`);
    }
    return seg;
  });
}

// ---------- FAQ de /planos: PlanosPage.tsx ----------
function lerFaqPlanos() {
  const fonte = readFileSync("src/pages/PlanosPage.tsx", "utf8");
  const faqs = [...fonte.matchAll(/\{\s*q:\s*"([^"]*)",\s*a:\s*"([^"]*)"\s*\}/g)].map((m) => ({
    q: norm(m[1]),
    a: norm(m[2]),
  }));
  if (faqs.length < 6) fail(`/planos: só ${faqs.length} FAQs extraídas de PlanosPage.tsx`);
  return faqs;
}

// ---------- FAQ da home: PdvHomePage.tsx (respostas em JSX) ----------
function lerFaqHome() {
  const fonte = readFileSync("src/pages/PdvHomePage.tsx", "utf8");
  const ini = fonte.indexOf("const FAQ_GROUPS");
  const fim = fonte.indexOf("/* ----------", ini + 10);
  if (ini < 0) fail("FAQ_GROUPS não encontrado em PdvHomePage.tsx");
  const trecho = fonte.slice(ini, fim > ini ? fim : undefined);
  const faqs = [];
  // a: "..." simples ou a: (<> ... </>) com tags <b> dentro.
  const re = /q:\s*"([^"]*)",\s*a:\s*(?:"([^"]*)"|\(\s*<>([\s\S]*?)<\/>\s*\))/g;
  for (const m of trecho.matchAll(re)) {
    const bruto =
      m[2] ?? m[3].replace(/\{\s*" "\s*\}/g, " ").replace(/<[^>]+>/g, " ");
    faqs.push({ q: norm(m[1]), a: norm(bruto) });
  }
  if (faqs.length < 15) fail(`home: só ${faqs.length} FAQs extraídas de PdvHomePage.tsx`);
  for (const f of faqs) {
    if (!f.a || f.a.includes("{") || f.a.includes("}")) {
      fail(`home: FAQ "${f.q}" extraída com resíduo de JSX`);
    }
  }
  return faqs;
}

// ---------- FAQ de /pdv: PdvLandingPage.tsx ----------
function lerFaqPdv() {
  const fonte = readFileSync("src/pages/PdvLandingPage.tsx", "utf8");
  const faqs = [...fonte.matchAll(/q:\s*"([^"]*)",\s*a:\s*"([^"]*)"/g)].map((m) => ({
    q: norm(m[1]),
    a: norm(m[2].replace(/\*\*/g, "")),
  }));
  if (faqs.length < 6) fail(`/pdv: só ${faqs.length} FAQs extraídas de PdvLandingPage.tsx`);
  return faqs;
}

// ---------- posts do blog: slugs do sitemap gerado ----------
function lerPostsBlog() {
  const sitemap = readFileSync("public/sitemap.xml", "utf8");
  const posts = [...sitemap.matchAll(/<loc>https:\/\/www\.itasuper\.com\.br(\/blog\/[^<]+)<\/loc>/g)].map(
    (m) => ({
      href: m[1],
      rotulo: m[1]
        .replace("/blog/", "")
        .replace(/-/g, " ")
        .replace(/^./, (c) => c.toUpperCase()),
    }),
  );
  if (posts.length < 1) fail("/blog: nenhum post no sitemap para o prerender");
  return posts;
}

// ---------- rotas ----------
function rotas() {
  const segmentos = lerSegmentos();
  const linksSegmentos = segmentos.map((s) => ({
    href: s.path,
    rotulo: s.path.startsWith("/sistema-") ? `PDV para ${s.nome.toLowerCase()}` : s.nome,
  }));
  const home = {
    path: "/",
    nome: "ItaSuper PDV",
    // Espelha ROUTE_META da home em src/routes/meta.tsx.
    title: "ItaSuper PDV — Sistema de frente de caixa para sua loja | R$ 120/mês",
    description:
      "PDV online para restaurante, lanchonete e loja física: frente de caixa no navegador, estoque que baixa sozinho e fechamento de caixa anti-desvio. R$ 120/mês fixos, sem taxa por venda. Delivery (plano Essencial) em breve.",
    h1: "Vendeu. Registrou. O caixa bateu.",
    intro:
      "Frente de caixa no navegador para restaurante, lanchonete, adega, mercado e loja física: vendeu, o estoque baixa sozinho e o fechamento aponta a diferença. R$ 120/mês fixos, sem taxa por venda, com 7 dias grátis e sem cartão para testar.",
    ogImage: "/og-cover.webp",
    incluido: [
      "Frente de caixa no navegador, no celular, tablet ou PC",
      "Estoque que baixa na venda, inclusive por peso e código de barras",
      "Operadores com PIN e permissões de gerente",
      "Abertura, sangria, suprimento e fechamento de caixa com diferença",
      "Segmentos de lanches, pizzaria, pastelaria, boutique e varejo",
      "Suporte em português, direto com quem desenvolve",
    ],
    naoFaz: [
      "Não emite nota fiscal nem NFC-e: o cupom é não fiscal.",
      "Pix e cartão são manuais, na conta e na maquininha da loja; o PDV registra a forma de pagamento, sem conciliação automática.",
      "Fiado ainda não tem na tela e a venda 100% offline ainda não existe.",
      "O delivery (plano Essencial) está em breve, com lista de espera.",
    ],
    faqs: lerFaqHome(),
    links: [{ href: "/planos", rotulo: "Planos e preços" }, ...linksSegmentos],
  };
  const planos = {
    path: "/planos",
    nome: "Planos e preços",
    // Espelha ROUTE_META de /planos em src/routes/meta.tsx.
    title: "Planos e Preços — ItaSuper",
    description:
      "PDV ItaSuper com 7 dias grátis sem cartão, depois R$ 120/mês fixos, sem taxa por venda. Plano Essencial (delivery) em breve — entre na lista de espera.",
    h1: "Planos e preços do ItaSuper",
    intro:
      "O plano disponível hoje é o PDV ItaSuper: 7 dias grátis sem cartão, depois R$ 120/mês fixos, sem taxa por venda e sem fidelidade. O plano Essencial, de delivery, está em breve, com lista de espera.",
    ogImage: "/og-cover.webp",
    incluido: [
      "PDV ItaSuper: frente de caixa, estoque e fechamento por R$ 120/mês fixos",
      "7 dias grátis, sem cadastrar cartão",
      "Sem taxa por venda e sem multa para cancelar",
      "Essencial (delivery) em breve: preço de referência de R$ 89,90/mês mais R$ 0,99 por entrega, com lista de espera",
    ],
    naoFaz: [
      "Não emite nota fiscal nem NFC-e: o cupom é não fiscal.",
      "No balcão, Pix e cartão são manuais, na conta e na maquininha da loja.",
      "O ItaSuper não traz cliente novo nem motoboy: a entrega é sempre própria da loja.",
    ],
    faqs: lerFaqPlanos(),
    links: [{ href: "/", rotulo: "ItaSuper PDV" }, ...linksSegmentos],
  };
  const segs = segmentos.map((s) => ({
    ...s,
    links: [
      { href: "/", rotulo: "ItaSuper PDV" },
      { href: "/planos", rotulo: "Planos e preços" },
      ...linksSegmentos.filter((o) => o.href !== s.path),
    ],
  }));
  const pdv = {
    path: "/pdv",
    nome: "Sistema PDV",
    // Espelha ROUTE_META de /pdv em src/routes/meta.tsx.
    title: "Sistema PDV para Restaurante e Comércio | R$ 120/mês",
    description:
      "PDV online para restaurante, lanchonete e loja: frente de caixa no navegador, estoque automático e fechamento de caixa em 1 clique. R$ 120/mês fixos, sem taxa por venda. 7 dias grátis, sem cartão.",
    h1: "O caixa da sua loja sob controle por R$ 120/mês. Sem taxa por venda: vendeu R$ 100, fica R$ 100.",
    intro:
      "Frente de caixa no navegador, estoque que baixa sozinho e fechamento de caixa à prova de desvio. Venda em segundos, do jeito que o balcão pede, com 7 dias grátis e sem cartão para testar.",
    ogImage: "/og-cover.webp",
    incluido: [
      "Frente de caixa completa no navegador",
      "Estoque com baixa automática e ficha técnica de ingredientes",
      "Fechamento de caixa cego, com diferença apontada",
      "Operadores com PIN e auditoria",
      "Mesas e comandas",
      "Relatórios de venda por operador e forma de pagamento",
    ],
    naoFaz: [
      "Não emite nota fiscal nem NFC-e: o cupom é não fiscal.",
      "Pix e cartão são manuais, na conta e na maquininha da loja, sem conciliação automática.",
      "Fiado ainda não tem na tela e a venda 100% offline ainda não existe.",
      "Hoje é um turno de caixa por vez, com revezamento de operadores por PIN.",
    ],
    faqs: lerFaqPdv(),
    links: [{ href: "/", rotulo: "ItaSuper PDV" }, { href: "/planos", rotulo: "Planos e preços" }, ...linksSegmentos],
  };
  const blog = {
    path: "/blog",
    nome: "Blog",
    // Espelha ROUTE_META de /blog e o Helmet de BlogIndex.tsx.
    title: "Blog ItaSuper — gestão, PDV e delivery para lojistas",
    description:
      "Guias e dicas para restaurantes, lanchonetes e lojas organizarem caixa, vendas e delivery.",
    h1: "Ideias práticas pra sua loja vender mais — sem enrolação.",
    intro:
      "Guias, comparativos honestos e bastidores de quem vende comida de bairro, escritos pra quem tem pouco tempo e muito boleto.",
    ogImage: "/og-cover.webp",
    incluido: [],
    naoFaz: [],
    faqs: [],
    preco: false,
    posts: lerPostsBlog(),
    links: [{ href: "/", rotulo: "ItaSuper PDV" }, { href: "/planos", rotulo: "Planos e preços" }, ...linksSegmentos],
  };
  return [home, planos, pdv, blog, ...segs];
}

// ---------- JSON-LD ----------
function jsonLd(rota) {
  const url = SITE + rota.path;
  const graph = [
    {
      "@type": "Organization",
      "@id": `${SITE}/#organization`,
      name: "ItaSuper",
      url: SITE,
      logo: `${SITE}/icon-512x512.png`,
      description:
        "PDV no navegador para loja física: caixa, estoque e fechamento por R$ 120/mês fixos, sem taxa por venda, com 7 dias grátis sem cartão.",
    },
    {
      "@type": "WebSite",
      "@id": `${SITE}/#website`,
      name: "ItaSuper",
      url: SITE,
      inLanguage: "pt-BR",
      publisher: { "@id": `${SITE}/#organization` },
    },
    {
      "@type": "WebPage",
      "@id": `${url}#webpage`,
      url,
      name: rota.title,
      description: rota.description,
      inLanguage: "pt-BR",
      isPartOf: { "@id": `${SITE}/#website` },
      about: { "@id": `${SITE}/#software` },
      primaryImageOfPage: SITE + rota.ogImage,
    },
    {
      "@type": "SoftwareApplication",
      "@id": `${SITE}/#software`,
      name: "ItaSuper PDV",
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web",
      url: SITE,
      description:
        "Frente de caixa no navegador com estoque, operadores com PIN e fechamento de caixa. Teste grátis por 7 dias, sem cartão; depois R$ 120/mês fixos, sem taxa por venda. Não emite nota fiscal nem NFC-e.",
      featureList: rota.incluido,
      offers: {
        "@type": "Offer",
        price: "120",
        priceCurrency: "BRL",
        url: `${SITE}/planos`,
        description:
          "PDV ItaSuper: 7 dias grátis sem cartão, depois R$ 120/mês fixos, sem taxa por venda e sem fidelidade.",
      },
      publisher: { "@id": `${SITE}/#organization` },
    },
  ];
  if (rota.faqs.length) {
    graph.push({
      "@type": "FAQPage",
      "@id": `${url}#faq`,
      isPartOf: { "@id": `${url}#webpage` },
      mainEntity: rota.faqs.map((f) => ({
        "@type": "Question",
        name: f.q,
        acceptedAnswer: { "@type": "Answer", text: f.a },
      })),
    });
  }
  if (rota.path !== "/") {
    graph.push({
      "@type": "BreadcrumbList",
      "@id": `${url}#breadcrumb`,
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Início", item: SITE },
        { "@type": "ListItem", position: 2, name: rota.nome, item: url },
      ],
    });
  }
  return JSON.stringify({ "@context": "https://schema.org", "@graph": graph }, null, 2);
}

// ---------- <noscript> semântico (mesmo conteúdo visível) ----------
function noscript(rota) {
  const li = (itens) => itens.map((i) => `<li>${esc(i)}</li>`).join("");
  const faq = rota.faqs
    .map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`)
    .join("");
  const links = rota.links
    .map((l) => `<li><a href="${esc(l.href)}">${esc(l.rotulo)}</a></li>`)
    .join("");
  const secoes = (rota.secoes ?? [])
    .map((sec) => `<h2>${esc(sec.titulo)}</h2><p>${esc(sec.texto)}</p>`)
    .join("");
  const posts = (rota.posts ?? [])
    .map((post) => `<li><a href="${esc(post.href)}">${esc(post.rotulo)}</a></li>`)
    .join("");
  return [
    `<noscript><main style="background:#ffffff;color:#1c1c21;font-family:system-ui,sans-serif;max-width:44rem;margin:0 auto;padding:2rem 1.25rem;line-height:1.55">`,
    `<p><img src="/itasuper-logo-horizontal.webp" alt="ItaSuper" width="160" /></p>`,
    `<h1>${esc(rota.h1)}</h1>`,
    `<p>${esc(rota.intro)}</p>`,
    rota.preco === false
      ? ""
      : `<p><strong>R$ 120/mês fixos, sem taxa por venda. Teste 7 dias grátis, sem cartão.</strong></p>` +
        `<p><a href="/cadastro-lojista">Testar 7 dias grátis</a> · <a href="/planos">Ver planos e preços</a></p>`,
    secoes,
    posts ? `<h2>Artigos do blog</h2><ul>${posts}</ul>` : "",
    rota.incluido.length ? `<h2>O que está incluído</h2><ul>${li(rota.incluido)}</ul>` : "",
    rota.naoFaz.length ? `<h2>O que ele ainda não faz</h2><ul>${li(rota.naoFaz)}</ul>` : "",
    rota.faqs.length ? `<h2>Perguntas frequentes</h2>${faq}` : "",
    `<nav aria-label="Páginas relacionadas"><h2>Veja também</h2><ul>${links}</ul></nav>`,
    `</main></noscript>`,
  ].join("");
}

// ---------- transformação do shell ----------
function aplicarRota(shell, rota) {
  const url = SITE + rota.path;
  const imagem = SITE + rota.ogImage;
  let html = shell;

  const trocar = (re, novo, rotulo) => {
    if (!re.test(html)) fail(`${rota.path}: ${rotulo} não encontrado no shell`);
    html = html.replace(re, novo);
  };

  trocar(/<title>[\s\S]*?<\/title>/, `<title>${esc(rota.title)}</title>`, "title");
  trocar(
    /<meta name="title" content="[^"]*"\s*\/?>/,
    `<meta name="title" content="${esc(rota.title)}" />`,
    "meta title",
  );
  trocar(
    /<meta name="description" content="[^"]*"\s*\/?>/,
    `<meta name="description" content="${esc(rota.description)}" />`,
    "meta description",
  );
  trocar(
    /<link rel="canonical" href="[^"]*"\s*\/?>/,
    `<link rel="canonical" href="${url}" />`,
    "canonical",
  );
  trocar(
    /<meta property="og:url" content="[^"]*"\s*\/?>/,
    `<meta property="og:url" content="${url}" />`,
    "og:url",
  );
  trocar(
    /<meta property="og:image" content="[^"]*"\s*\/?>/,
    `<meta property="og:image" content="${imagem}" />`,
    "og:image",
  );
  trocar(
    /<meta property="og:title" content="[^"]*"\s*\/?>/,
    `<meta property="og:title" content="${esc(rota.title)}" />`,
    "og:title",
  );
  trocar(
    /<meta property="og:description" content="[^"]*"\s*\/?>/,
    `<meta property="og:description" content="${esc(rota.description)}" />`,
    "og:description",
  );
  trocar(
    /<meta name="twitter:url" content="[^"]*"\s*\/?>/,
    `<meta name="twitter:url" content="${url}" />`,
    "twitter:url",
  );
  trocar(
    /<meta name="twitter:image" content="[^"]*"\s*\/?>/,
    `<meta name="twitter:image" content="${imagem}" />`,
    "twitter:image",
  );
  trocar(
    /<meta name="twitter:title" content="[^"]*"\s*\/?>/,
    `<meta name="twitter:title" content="${esc(rota.title)}" />`,
    "twitter:title",
  );
  trocar(
    /<meta name="twitter:description" content="[^"]*"\s*\/?>/,
    `<meta name="twitter:description" content="${esc(rota.description)}" />`,
    "twitter:description",
  );

  // JSON-LD: troca todos os blocos do shell por um @graph da rota.
  const ld = `<script type="application/ld+json">\n${jsonLd(rota)}\n</script>`;
  let trocouLd = false;
  html = html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, () => {
    if (trocouLd) return "";
    trocouLd = true;
    return ld;
  });
  if (!trocouLd) fail(`${rota.path}: nenhum JSON-LD no shell para substituir`);

  if (!html.includes("</body>")) fail(`${rota.path}: shell sem </body>`);
  html = html.replace("</body>", `${noscript(rota)}</body>`);
  return html;
}

function main() {
  const shell = readFileSync(join(DIST, "index.html"), "utf8");
  for (const rota of rotas()) {
    const html = aplicarRota(shell, rota);
    const destino =
      rota.path === "/"
        ? join(DIST, "index.html")
        : join(DIST, rota.path.slice(1), "index.html");
    mkdirSync(dirname(destino), { recursive: true });
    writeFileSync(destino, html);
    console.log(
      `[prerender-seo] ${rota.path} -> ${destino} (${html.length} bytes, ${rota.faqs.length} FAQs)`,
    );
  }
}

main();
