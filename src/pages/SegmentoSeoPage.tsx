import { Helmet } from "react-helmet-async";
import { Link } from "react-router-dom";
import { ArrowRight, Check, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  PRECO_MENSAL,
  SEGMENTOS_SEO,
  WHATSAPP_URL,
  segmentoPorSlug,
} from "@/pages/seo/segmentosSeo";
import "./seo-segmentos.css";

const SITE = "https://www.itasuper.com.br";

/**
 * Página pública de segmento (SEO), orientada pelos dados de
 * src/pages/seo/segmentosSeo.ts. Uma página por segmento forte do PDV,
 * sem tocar em sistema, trial, cobrança ou banco.
 */
export default function SegmentoSeoPage({ slug }: { slug: string }) {
  const segmento = segmentoPorSlug(slug);
  const url = `${SITE}${segmento.path}`;
  const ogImage = `${SITE}${segmento.ogImage}`;
  const whatsapp = `${WHATSAPP_URL}?text=${encodeURIComponent(segmento.whatsappTexto)}`;
  const outros = SEGMENTOS_SEO.filter((s) => s.slug !== segmento.slug);

  const softwareLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "ItaSuper PDV",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url,
    description: segmento.description,
    offers: {
      "@type": "Offer",
      price: String(PRECO_MENSAL),
      priceCurrency: "BRL",
      description: `R$ ${PRECO_MENSAL}/mês fixos, sem taxa por venda e sem fidelidade`,
    },
  };
  const faqLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: segmento.faqs.map((faq) => ({
      "@type": "Question",
      name: faq.pergunta,
      acceptedAnswer: { "@type": "Answer", text: faq.resposta },
    })),
  };

  return (
    <div className="seo-segmento min-h-screen bg-white text-neutral-900 antialiased">
      <Helmet>
        <title>{segmento.title}</title>
        <meta name="description" content={segmento.description} />
        <link rel="canonical" href={url} />
        <meta property="og:type" content="website" />
        <meta property="og:locale" content="pt_BR" />
        <meta property="og:site_name" content="ItaSuper" />
        <meta property="og:title" content={segmento.title} />
        <meta property="og:description" content={segmento.description} />
        <meta property="og:url" content={url} />
        <meta property="og:image" content={ogImage} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={segmento.title} />
        <meta name="twitter:description" content={segmento.description} />
        <meta name="twitter:url" content={url} />
        <meta name="twitter:image" content={ogImage} />
        <script type="application/ld+json">{JSON.stringify(softwareLd)}</script>
        <script type="application/ld+json">{JSON.stringify(faqLd)}</script>
      </Helmet>

      <header className="sticky top-0 z-50 border-b border-neutral-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <Link to="/" aria-label="ItaSuper — página inicial" className="seo-foco shrink-0">
            <img
              src="/itasuper-logo-horizontal.webp?v=2"
              alt="ItaSuper"
              className="h-9 w-auto"
              width={150}
              height={36}
            />
          </Link>
          <nav aria-label="Atalhos" className="flex items-center gap-2 sm:gap-3">
            <Link to="/planos" className="seo-foco hidden rounded-full px-3 py-2 text-sm font-bold text-neutral-700 hover:text-primary sm:inline-flex">
              Planos
            </Link>
            <Link to="/cadastro-lojista" className="seo-foco rounded-full">
              <Button size="sm">Testar 7 dias grátis</Button>
            </Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-10 sm:px-6 md:grid-cols-2 md:gap-14 md:py-16">
          <div className="seo-sobe text-center md:text-left">
            <ul className="mb-5 flex flex-wrap justify-center gap-2 md:justify-start" aria-label="Destaques">
              {segmento.selos.map((selo) => (
                <li
                  key={selo}
                  className="inline-flex items-center gap-1.5 rounded-full border border-orange-200 bg-white px-3 py-1.5 text-xs font-bold text-neutral-800"
                >
                  <Check className="h-3.5 w-3.5 text-primary" strokeWidth={3} aria-hidden />
                  {selo}
                </li>
              ))}
            </ul>
            <h1 className="mb-4 text-[30px] font-black leading-[1.12] tracking-tight sm:text-4xl md:text-[42px]">
              {segmento.h1}
            </h1>
            {segmento.abertura.map((paragrafo) => (
              <p key={paragrafo.slice(0, 32)} className="mx-auto mb-4 max-w-xl text-base leading-relaxed text-neutral-600 md:mx-0 sm:text-lg">
                {paragrafo}
              </p>
            ))}
            <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row md:justify-start">
              <a href={whatsapp} target="_blank" rel="noreferrer" className="seo-foco rounded-full">
                <Button size="lg" className="w-full px-7 text-base sm:w-auto">
                  <MessageCircle className="mr-2 h-5 w-5" aria-hidden />
                  Pedir demonstração no WhatsApp
                </Button>
              </a>
              <Link to="/cadastro-lojista" className="seo-foco rounded-full">
                <Button size="lg" variant="outline" className="w-full px-7 text-base sm:w-auto">
                  Testar 7 dias grátis
                  <ArrowRight className="ml-2 h-4 w-4" aria-hidden />
                </Button>
              </Link>
            </div>
            <p className="mt-3 text-sm font-semibold text-neutral-500">
              R$ {PRECO_MENSAL}/mês fixos · sem taxa por venda · sem fidelidade · sem cartão no teste
            </p>
          </div>

          <figure className="seo-sobe seo-atraso mx-auto w-full max-w-md">
            <div
              role="img"
              aria-label={segmento.demoAlt}
              className="overflow-hidden rounded-3xl border border-neutral-200 bg-white shadow-[0_4px_24px_rgba(0,0,0,0.08)]"
            >
              <div className="bg-primary px-5 py-4 text-white">
                <p className="text-xs font-bold uppercase tracking-wide opacity-90">ItaSuper PDV</p>
                <p className="text-lg font-extrabold">{segmento.demoTitulo}</p>
              </div>
              <dl className="space-y-2.5 bg-neutral-50 p-4">
                {segmento.demoLinhas.map((linha) => (
                  <div
                    key={linha.rotulo}
                    className="flex items-center justify-between gap-3 rounded-xl bg-white px-3.5 py-3 text-sm shadow-sm"
                  >
                    <dt className="font-medium text-neutral-700">{linha.rotulo}</dt>
                    <dd className="shrink-0 font-extrabold">{linha.valor}</dd>
                  </div>
                ))}
              </dl>
              <p className="px-5 py-4 text-sm font-semibold text-neutral-600">{segmento.demoRodape}</p>
            </div>
            <figcaption className="mt-3 text-center text-xs font-medium text-neutral-500">
              Tela de demonstração com dados de exemplo. Não é print de cliente.
            </figcaption>
          </figure>
        </section>

        <section className="border-y border-neutral-200 bg-neutral-50 py-12 md:py-16" aria-labelledby="como-funciona">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <h2 id="como-funciona" className="mb-8 text-center text-2xl font-extrabold tracking-tight sm:text-3xl">
              {segmento.passosTitulo}
            </h2>
            <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {segmento.passos.map((passo, indice) => (
                <li key={passo.titulo} className="rounded-2xl border border-neutral-200 bg-white p-5">
                  <span className="mb-3 flex h-9 w-9 items-center justify-center rounded-full bg-primary text-sm font-black text-white" aria-hidden>
                    {indice + 1}
                  </span>
                  <h3 className="mb-2 font-extrabold">{passo.titulo}</h3>
                  <p className="text-sm leading-relaxed text-neutral-600">{passo.texto}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6 md:py-16" aria-labelledby="recursos">
          <h2 id="recursos" className="mb-8 text-center text-2xl font-extrabold tracking-tight sm:text-3xl">
            {segmento.recursosTitulo}
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {segmento.recursos.map((recurso) => (
              <article key={recurso.titulo} className="seo-card rounded-2xl border border-neutral-200 bg-white p-5">
                <h3 className="mb-2 flex items-start gap-2 font-extrabold">
                  <Check className="mt-0.5 h-5 w-5 shrink-0 text-primary" strokeWidth={3} aria-hidden />
                  {recurso.titulo}
                </h3>
                <p className="text-sm leading-relaxed text-neutral-600">{recurso.texto}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="border-y border-neutral-200 bg-neutral-50 py-12 md:py-16" aria-labelledby="preco">
          <div className="mx-auto grid max-w-6xl items-start gap-6 px-4 sm:px-6 lg:grid-cols-2">
            <article className="rounded-3xl border-2 border-primary bg-white p-6 sm:p-8">
              <h2 id="preco" className="text-2xl font-extrabold tracking-tight">Preço fechado, sem letra miúda</h2>
              <p className="mt-4 flex items-end gap-2">
                <span className="text-5xl font-black tracking-tight text-primary">R$ {PRECO_MENSAL}</span>
                <span className="pb-1.5 font-bold text-neutral-500">/mês</span>
              </p>
              <p className="mt-2 font-semibold text-neutral-600">
                Teste 7 dias grátis, sem cartão. Depois, R$ {PRECO_MENSAL}/mês fixos, sem taxa por venda e sem fidelidade.
              </p>
              <h3 className="mb-3 mt-6 font-extrabold">O que está incluído</h3>
              <ul className="space-y-2.5">
                {segmento.incluido.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-sm font-medium text-neutral-700">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={3} aria-hidden />
                    {item}
                  </li>
                ))}
              </ul>
              <div className="mt-7 flex flex-col gap-3 sm:flex-row">
                <Link to="/cadastro-lojista" className="seo-foco rounded-full">
                  <Button size="lg" className="w-full px-6 sm:w-auto">Começar teste grátis</Button>
                </Link>
                <Link to="/planos" className="seo-foco rounded-full">
                  <Button size="lg" variant="outline" className="w-full px-6 sm:w-auto">Ver planos</Button>
                </Link>
              </div>
            </article>

            <article className="rounded-3xl border border-neutral-200 bg-white p-6 sm:p-8">
              <h2 className="text-2xl font-extrabold tracking-tight">O que ele ainda não faz</h2>
              <p className="mt-3 font-medium text-neutral-600">
                Melhor saber antes de assinar do que descobrir depois:
              </p>
              <ul className="mt-5 space-y-4">
                {segmento.naoFaz.map((item) => (
                  <li key={item.slice(0, 40)} className="flex items-start gap-3 text-sm leading-relaxed text-neutral-700">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden />
                    {item}
                  </li>
                ))}
              </ul>
            </article>
          </div>
        </section>

        <section className="mx-auto max-w-3xl px-4 py-12 sm:px-6 md:py-16" aria-labelledby="perguntas">
          <h2 id="perguntas" className="mb-8 text-center text-2xl font-extrabold tracking-tight sm:text-3xl">
            Perguntas frequentes
          </h2>
          <div className="space-y-3">
            {segmento.faqs.map((faq) => (
              <details key={faq.pergunta} className="seo-faq rounded-2xl border border-neutral-200 bg-white px-5 py-4">
                <summary className="seo-foco cursor-pointer list-none rounded-lg font-extrabold">
                  {faq.pergunta}
                </summary>
                <p className="mt-3 text-sm leading-relaxed text-neutral-600">{faq.resposta}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="border-t border-neutral-200 bg-neutral-50 py-12" aria-labelledby="outros-segmentos">
          <div className="mx-auto max-w-6xl px-4 text-center sm:px-6">
            <h2 id="outros-segmentos" className="text-2xl font-extrabold tracking-tight">
              Quer ver funcionando na sua loja?
            </h2>
            <p className="mx-auto mt-3 max-w-xl font-medium text-neutral-600">
              Chame no WhatsApp, peça uma demonstração e teste 7 dias grátis, sem cartão. Se não servir, você para sem dever nada.
            </p>
            <a href={whatsapp} target="_blank" rel="noreferrer" className="seo-foco mt-6 inline-block rounded-full">
              <Button size="lg" className="px-8 text-base">
                <MessageCircle className="mr-2 h-5 w-5" aria-hidden />
                Falar no WhatsApp
              </Button>
            </a>
            <nav aria-label="Outros segmentos" className="mt-10">
              <p className="mb-3 text-sm font-bold uppercase tracking-wide text-neutral-500">Veja também</p>
              <ul className="flex flex-wrap justify-center gap-2">
                <li>
                  <Link to="/" className="seo-foco inline-flex rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm font-bold hover:border-primary hover:text-primary">
                    Página inicial
                  </Link>
                </li>
                {outros.map((outro) => (
                  <li key={outro.slug}>
                    <Link
                      to={outro.path}
                      className="seo-foco inline-flex rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm font-bold hover:border-primary hover:text-primary"
                    >
                      {outro.nome}
                    </Link>
                  </li>
                ))}
                <li>
                  <Link to="/planos" className="seo-foco inline-flex rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm font-bold hover:border-primary hover:text-primary">
                    Planos e preços
                  </Link>
                </li>
              </ul>
            </nav>
          </div>
        </section>
      </main>

      <footer className="border-t border-neutral-200 py-8">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 text-sm font-medium text-neutral-500 sm:flex-row sm:px-6">
          <p>ItaSuper PDV — caixa, estoque e fechamento para loja pequena.</p>
          <nav aria-label="Rodapé" className="flex gap-5">
            <Link to="/termos-de-uso" className="seo-foco rounded hover:text-primary">Termos de Uso</Link>
            <Link to="/politica-de-privacidade" className="seo-foco rounded hover:text-primary">Privacidade</Link>
            <Link to="/planos" className="seo-foco rounded hover:text-primary">Planos</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
