// Routing Middleware da Vercel (SEO 02/01/2027) — mata o soft-404.
//
// Problema: o rewrite catch-all do vercel.json servia a home com
// HTTP 200 para qualquer URL inventada, cadastro e post do blog
// (para leitor sem JavaScript). Rota inexistente agora responde
// 404 de verdade, com página própria e noindex; rota transacional,
// de token ou de loja responde X-Robots-Tag: noindex.
//
// Regras de segurança deste arquivo:
// - Allowlist = união das rotas reais de src/routes/domains/*
//   (manifest.ts e reservedSlugs.ts têm furos conhecidos; não são
//   fonte suficiente sozinhos).
// - Slug único é vitrine de loja: só é 404 com prova de
//   inexistência (RPC store_bootstrap, a mesma da api/og.ts, que
//   já exclui loja de teste/invisível do catálogo público).
// - Fail-open: erro/timeout do Supabase serve a SPA normalmente,
//   nunca 404 — banco lento não pode derrubar loja real.
// - Não intercepta /api/*, assets nem arquivos com extensão.

export const config = {
  matcher: [
    "/((?!api/|assets/|apps/|downloads/|icon-|favicon|robots|sitemap|feed|llms|manifest|sw\\.js|registerSW\\.js|firebase-messaging-sw\\.js).*)",
  ],
};

const SITE = "https://www.itasuper.com.br";
const SUPABASE_URL = "https://qkjhguziuchqsbxzruea.supabase.co";
// Chave anon pública, a mesma já exposta no front e em api/og*.ts.
const SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFramhndXppdWNocXNieHpydWVhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUwNDg4NTUsImV4cCI6MjA5MDYyNDg1NX0.2sTeKchqAEN2gCqnH1_Zn9cJmUSmZgryt05A66tgm2Y";

// Rotas exatas que existem (públicas, redirects e áreas logadas).
const ROTAS_EXATAS = new Set([
  "/",
  "/planos",
  "/pdv",
  "/blog",
  "/sistema-pdv-para-loja-de-roupa",
  "/sistema-pdv-para-marmitaria",
  "/sistema-pdv-para-varejo",
  "/fechamento-de-caixa-cego",
  "/controle-de-grade-tamanho-cor",
  "/pdv-sem-nota-fiscal",
  "/termos-de-uso",
  "/politica-de-privacidade",
  "/cookies",
  "/links",
  "/download",
  "/seja-revendedor",
  "/cadastro",
  "/cadastro-lojista",
  "/cadastro-motoboy-loja",
  "/cadastro-entregador",
  "/lojas",
  "/auth",
  "/portal-parceiro",
  "/parceiro",
  "/cliente",
  "/cliente/busca",
  "/carrinho",
  "/checkout",
  "/checkout-rapido",
  "/pedidos",
  "/perfil",
  "/admin",
  "/admin-teste",
  "/admin/pdv",
  "/admin-teste/pdv",
  "/admin/pdv/kds",
  "/admin/cardapio",
  "/admin/blog",
  "/admin/blog/novo",
  "/matriz",
  "/matriz-v2",
  "/painel",
  "/super-admin",
  "/super-admin-teste",
  "/super-admin/sandbox-tests",
  "/moderador",
  "/suporte",
  "/entregador",
  "/revendedor",
  "/revendedor/entrar",
  "/revendedor/cadastro",
  "/afiliado",
  // Redirects/aliases legados da SPA.
  "/politica-de-cookies",
  "/termos",
  "/privacidade",
  "/politica-privacidade",
  "/politica-privacidad",
  "/termo",
  "/baixar-app",
  "/app",
  "/lp",
  "/home",
  "/index",
  "/landing",
  "/admin2",
  "/entregador1",
  "/entregador2",
  "/super-admin1",
  "/super-admin2",
]);

// Prefixos dinâmicos que sempre passam (token/id no caminho; a
// própria tela trata inexistência e o noindex vai no header).
const PREFIXOS_DINAMICOS = [
  "/kds/",
  "/garcom/",
  "/p/",
  "/pix-direto/",
  "/convite-rede/",
  "/vaga/",
  "/admin/blog/",
];

// Noindex por header: transacional, token, cadastro e loja/cidade
// (delivery em breve; loja de teste nem chega aqui, cai no 404).
const PREFIXOS_NOINDEX = [
  "/cadastro-lojista",
  "/cadastro-motoboy-loja",
  "/auth",
  "/portal-parceiro",
  "/parceiro",
  "/cliente",
  "/carrinho",
  "/checkout",
  "/pedidos",
  "/perfil",
  "/kds/",
  "/garcom/",
  "/p/",
  "/pix-direto/",
  "/convite-rede/",
  "/lojas",
  "/loja/",
  "/links",
  "/download",
  "/admin",
  "/super-admin",
  "/painel",
  "/entregador",
  "/revendedor",
  "/afiliado",
  "/matriz",
  "/moderador",
  "/suporte",
];

function continuar(noindex: boolean): Response {
  const headers: Record<string, string> = { "x-middleware-next": "1" };
  if (noindex) headers["X-Robots-Tag"] = "noindex, follow";
  return new Response(null, { headers });
}

function naoEncontrado(): Response {
  const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Página não encontrada | ItaSuper</title>
<meta name="robots" content="noindex, follow">
</head>
<body style="background:#ffffff;color:#1c1c21;font-family:system-ui,sans-serif;max-width:44rem;margin:0 auto;padding:2rem 1.25rem;line-height:1.55">
<p><img src="/itasuper-logo-horizontal.webp" alt="ItaSuper" width="160"></p>
<h1>Página não encontrada</h1>
<p>Este endereço não existe ou saiu do ar. Veja o <a href="${SITE}/">ItaSuper PDV</a> ou os <a href="${SITE}/planos">planos e preços</a>.</p>
</body>
</html>`;
  return new Response(html, {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Robots-Tag": "noindex, follow",
      "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=600",
    },
  });
}

async function supabase(path: string, init?: RequestInit): Promise<unknown | null> {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// true = existe, false = provado que não existe, null = não sei
// (fail-open: quem chama serve a SPA).
async function lojaExiste(slug: string): Promise<boolean | null> {
  const data = (await supabase("rpc/store_bootstrap", {
    method: "POST",
    body: JSON.stringify({ _slug: slug }),
  })) as { store?: { name?: string } | null } | null;
  if (data === null) return null;
  return Boolean(data.store?.name);
}

async function lojaPorIdExiste(id: string): Promise<boolean | null> {
  const rows = (await supabase(
    `stores_public?select=id&id=eq.${encodeURIComponent(id)}&limit=1`,
  )) as unknown[] | null;
  if (rows === null) return null;
  return rows.length > 0;
}

async function postExiste(slug: string): Promise<boolean | null> {
  const agora = encodeURIComponent(new Date().toISOString());
  const rows = (await supabase(
    `blog_posts?select=slug&slug=eq.${encodeURIComponent(slug)}&published=eq.true&published_at=lte.${agora}&limit=1`,
  )) as unknown[] | null;
  if (rows === null) return null;
  return rows.length > 0;
}

export default async function middleware(request: Request): Promise<Response> {
  if (!["GET", "HEAD"].includes(request.method)) return continuar(false);
  const url = new URL(request.url);
  let path = url.pathname;
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);

  // Arquivo com extensão, api e assets: nunca interceptar.
  if (
    path.startsWith("/api/") ||
    path.startsWith("/assets/") ||
    /\.[a-z0-9]+$/i.test(path)
  ) {
    return continuar(false);
  }

  const noindex = PREFIXOS_NOINDEX.some(
    (prefixo) => path === prefixo || path.startsWith(prefixo),
  );

  if (ROTAS_EXATAS.has(path)) return continuar(noindex);
  if (PREFIXOS_DINAMICOS.some((prefixo) => path.startsWith(prefixo))) {
    return continuar(true);
  }

  const segmentos = path.split("/").filter(Boolean);

  if (segmentos.length === 2 && segmentos[0] === "blog") {
    const existe = await postExiste(segmentos[1]);
    return existe === false ? naoEncontrado() : continuar(false);
  }
  if (segmentos.length === 2 && segmentos[0] === "lojas") {
    // Cidade: listagem pública fora do sitemap, noindex enquanto o
    // delivery está em breve. Loja de teste não entra na lista
    // (stores_public exclui is_test).
    return continuar(true);
  }
  if (segmentos.length === 2 && segmentos[0] === "loja") {
    const existe = await lojaPorIdExiste(segmentos[1]);
    return existe === false ? naoEncontrado() : continuar(true);
  }

  if (segmentos.length === 1) {
    const slug = segmentos[0].toLowerCase();
    // Reservados sem rota (sobre/contato/site) são 404 de propósito.
    if (["sobre", "contato", "site"].includes(slug)) return naoEncontrado();
    if (!/^[a-z0-9-]+$/.test(slug)) return naoEncontrado();
    const existe = await lojaExiste(slug);
    // Loja real: passa, mas noindex enquanto o delivery está em
    // breve e a vitrine não está no sitemap. Demo/teste e slug
    // inventado: store_bootstrap não devolve, 404 de verdade.
    return existe === false ? naoEncontrado() : continuar(true);
  }

  return naoEncontrado();
}
