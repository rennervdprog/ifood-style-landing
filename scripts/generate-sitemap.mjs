// Gera public/sitemap.xml e public/feed.xml a partir do banco (Fase 4 SEO/blog).
// Roda antes do vite build (script "build" do package.json).
// Defensivo: em qualquer falha, mantém os arquivos commitados e sai com 0 —
// um soluço de rede nunca pode derrubar o deploy.
import { readFileSync, writeFileSync } from "node:fs";

const SITE = "https://www.itasuper.com.br";
// SEO 29/12/2026: sitemap só com página comercial/legal e post real
// do blog. Fora: lojas e cidades (delivery em breve; loja demo/teste
// nunca entra como cliente), cadastro, /download e /links.
// lastmod é a data real da última alteração do conteúdo da página
// (não data de build): ao mexer no conteúdo de uma rota, atualize a
// data dela aqui. /blog usa o updated_at mais recente dos posts.
const STATIC_PATHS = [
  { path: "/", lastmod: "2026-12-29" },
  { path: "/pdv", lastmod: "2026-12-20" },
  { path: "/sistema-pdv-para-loja-de-roupa", lastmod: "2026-12-29" },
  { path: "/sistema-pdv-para-marmitaria", lastmod: "2026-12-29" },
  { path: "/sistema-pdv-para-varejo", lastmod: "2026-12-29" },
  { path: "/fechamento-de-caixa-cego", lastmod: "2026-12-29" },
  { path: "/controle-de-grade-tamanho-cor", lastmod: "2026-12-29" },
  { path: "/pdv-sem-nota-fiscal", lastmod: "2026-12-29" },
  { path: "/planos", lastmod: "2026-12-20" },
  { path: "/termos-de-uso", lastmod: "2026-12-20" },
  { path: "/politica-de-privacidade", lastmod: "2026-12-20" },
];

function xmlEscape(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function excerpt(md, max = 200) {
  const text = String(md ?? "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*`_~-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

async function main() {
  const client = readFileSync("src/integrations/supabase/client.ts", "utf8");
  const url = client.match(/"(https:\/\/[a-z0-9]+\.supabase\.co)"/)?.[1];
  const anon = client.match(/"(eyJ[A-Za-z0-9_.-]+)"/)?.[1];
  if (!url || !anon) throw new Error("URL/anon key nao encontrados em client.ts");

  const headers = { apikey: anon, Authorization: `Bearer ${anon}` };
  const get = async (path) => {
    const res = await fetch(`${url}/rest/v1/${path}`, { headers });
    if (!res.ok) throw new Error(`REST ${res.status} em ${path.split("?")[0]}`);
    return res.json();
  };

  const nowIso = new Date().toISOString();
  const posts = await get(
    "blog_posts?select=slug,title,seo_description,content_md,published_at,updated_at" +
      `&published=eq.true&published_at=lte.${encodeURIComponent(nowIso)}&order=published_at.desc&limit=500`,
  );
  if (!Array.isArray(posts) || posts.length === 0) throw new Error("0 posts — abortando");

  // ---------- sitemap.xml ----------
  const urls = [];
  for (const p of STATIC_PATHS) urls.push({ loc: SITE + p.path, lastmod: p.lastmod });
  const blogLastmod = posts
    .map((p) => (p.updated_at || p.published_at || "").slice(0, 10))
    .filter(Boolean)
    .sort()
    .at(-1);
  urls.push({ loc: `${SITE}/blog`, lastmod: blogLastmod });
  for (const p of posts) {
    const lastmod = (p.updated_at || p.published_at || "").slice(0, 10);
    urls.push({ loc: `${SITE}/blog/${p.slug}`, lastmod: lastmod || undefined });
  }
  const sitemap =
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls
      .map(
        (u) =>
          `  <url>\n    <loc>${xmlEscape(u.loc)}</loc>${u.lastmod ? `\n    <lastmod>${u.lastmod}</lastmod>` : ""}\n  </url>`,
      )
      .join("\n") +
    `\n</urlset>\n`;
  writeFileSync("public/sitemap.xml", sitemap);

  // ---------- feed.xml (RSS do blog, 20 posts mais recentes) ----------
  const items = posts.slice(0, 20);
  const feed =
    `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n  <channel>\n` +
    `    <title>Blog ItaSuper — delivery, lojistas e gestão</title>\n` +
    `    <link>${SITE}/blog</link>\n` +
    `    <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml" />\n` +
    `    <description>Conteúdo prático do ItaSuper para restaurantes e lojistas: delivery próprio, cardápio, PDV, entregas e gestão.</description>\n` +
    `    <language>pt-BR</language>\n` +
    `    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>\n` +
    items
      .map((p) => {
        const link = `${SITE}/blog/${p.slug}`;
        const desc = p.seo_description?.trim() || excerpt(p.content_md);
        return (
          `    <item>\n      <title>${xmlEscape(p.title)}</title>\n      <link>${link}</link>\n` +
          `      <guid isPermaLink="true">${link}</guid>\n` +
          `      <pubDate>${new Date(p.published_at).toUTCString()}</pubDate>\n` +
          `      <description>${xmlEscape(desc)}</description>\n    </item>`
        );
      })
      .join("\n") +
    `\n  </channel>\n</rss>\n`;
  writeFileSync("public/feed.xml", feed);

  console.log(
    `[sitemap] gerados: ${urls.length} URLs (${posts.length} posts) + feed com ${items.length} itens`,
  );
}

main().catch((e) => {
  console.warn(`[sitemap] FALHA (${e.message}) — mantendo os arquivos commitados.`);
  process.exit(0);
});
