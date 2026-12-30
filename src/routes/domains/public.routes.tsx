import { Route, Navigate, useLocation } from "react-router-dom";
import { RouteMeta } from "@/routes/meta";
import { ROUTES } from "@/routes/manifest";
import {
  // StoreDirectory (home anterior, delivery/Essencial) segue guardado e
  // intacto em src/pages/StoreDirectory.tsx — ver comentário na rota "/".
  PdvHomePage,
  CityStoresPage,
  TermosDeUso,
  PoliticaPrivacidade,
  PoliticaCookies,
  PlanosPage,
  LinksPage,
  DownloadApp,
  SejaRevendedor,
  PdvLandingPage,
  SegmentoSeoPage,
  BlogIndex,
  BlogPost,
  KdsPage,
  GarcomPage,
} from "@/routes/lazyPages";


/** Link antigo /cadastro cai no cadastro real, preservando query e hash. */
const CadastroRedirect = () => {
  const { search, hash } = useLocation();
  return <Navigate to={`/cadastro-lojista${search}${hash}`} replace />;
};

/**
 * Rotas públicas de baixa autenticação (landing, blog, docs legais, promo).
 * Retorna um fragmento — React Router 6 achata Fragments dentro de <Routes>.
 */
export const publicRoutes = (
  <>
    {/*
      Home dedicada do PDV (estratégia PDV primeiro, aprovada em 14/12/2026).
      A home anterior (delivery/Essencial) está GUARDADA e intacta em
      src/pages/StoreDirectory.tsx (export em src/routes/lazyPages.ts).
      Quando o Essencial voltar, a volta é trocar <PdvHomePage /> por
      <StoreDirectory /> aqui e restaurar o import — nada foi apagado.
    */}
    <Route
      path="/"
      element={
        <>
          <RouteMeta path={ROUTES.public.home} />
          <PdvHomePage />
        </>
      }
    />
    <Route path="/cadastro" element={<CadastroRedirect />} />
    <Route path="/lojas" element={<Navigate to="/" replace />} />
    <Route path="/lojas/:cidade" element={<CityStoresPage />} />
    <Route path="/termos-de-uso" element={<><RouteMeta path={ROUTES.public.termos} /><TermosDeUso /></>} />
    <Route path="/politica-de-privacidade" element={<><RouteMeta path={ROUTES.public.privacidade} /><PoliticaPrivacidade /></>} />
    <Route path="/cookies" element={<><RouteMeta path="/cookies" /><PoliticaCookies /></>} />
    <Route path="/politica-de-cookies" element={<Navigate to="/cookies" replace />} />
    <Route path="/termos" element={<Navigate to="/termos-de-uso" replace />} />
    <Route path="/privacidade" element={<Navigate to="/politica-de-privacidade" replace />} />
    {/* Redirects de typos comuns (antes caíam em 404 global). */}
    <Route path="/politica-privacidade" element={<Navigate to="/politica-de-privacidade" replace />} />
    <Route path="/politica-de-privacidad" element={<Navigate to="/politica-de-privacidade" replace />} />
    <Route path="/termo" element={<Navigate to="/termos-de-uso" replace />} />
    <Route path="/baixar-app" element={<Navigate to="/download" replace />} />
    <Route path="/app" element={<Navigate to="/download" replace />} />
    <Route path="/lp" element={<Navigate to="/" replace />} />
    <Route path="/home" element={<Navigate to="/" replace />} />
    <Route path="/index" element={<Navigate to="/" replace />} />
    <Route path="/landing" element={<Navigate to="/" replace />} />
    <Route
      path="/planos"
      element={
        <>
          <RouteMeta path={ROUTES.public.planos} />
          <PlanosPage />
        </>
      }
    />
    <Route path="/links" element={<><RouteMeta path={ROUTES.public.links} /><LinksPage /></>} />
    <Route path="/download" element={<DownloadApp />} />
    <Route
      path="/seja-revendedor"
      element={
        <>
          <RouteMeta path={ROUTES.public.sejaRevendedor} />
          <SejaRevendedor />
        </>
      }
    />
    {/* /vaga/:cidade saiu do ar em 18/12/2026 (oferta morta do Essencial
        grátis); link antigo cai no cadastro do PDV. */}
    <Route path="/vaga/:cidade" element={<Navigate to="/cadastro-lojista" replace />} />
    <Route
      path="/pdv"
      element={
        <>
          <RouteMeta path={ROUTES.public.pdv} />
          <PdvLandingPage />
        </>
      }
    />
    {/* Paginas publicas de segmento (SEO 21/12/2026): conteudo unico por
        segmento em src/pages/seo/segmentosSeo.ts, preco R$ 120/mes. */}
    <Route
      path={ROUTES.public.pdvLojaDeRoupa}
      element={<><RouteMeta path={ROUTES.public.pdvLojaDeRoupa} /><SegmentoSeoPage slug="sistema-pdv-para-loja-de-roupa" /></>}
    />
    <Route
      path={ROUTES.public.pdvMarmitaria}
      element={<><RouteMeta path={ROUTES.public.pdvMarmitaria} /><SegmentoSeoPage slug="sistema-pdv-para-marmitaria" /></>}
    />
    <Route
      path={ROUTES.public.pdvVarejo}
      element={<><RouteMeta path={ROUTES.public.pdvVarejo} /><SegmentoSeoPage slug="sistema-pdv-para-varejo" /></>}
    />
    {/* Paginas de dor (SEO 29/12/2026): mesmo modelo das de segmento. */}
    <Route
      path={ROUTES.public.fechamentoCaixaCego}
      element={<><RouteMeta path={ROUTES.public.fechamentoCaixaCego} /><SegmentoSeoPage slug="fechamento-de-caixa-cego" /></>}
    />
    <Route
      path={ROUTES.public.controleGrade}
      element={<><RouteMeta path={ROUTES.public.controleGrade} /><SegmentoSeoPage slug="controle-de-grade-tamanho-cor" /></>}
    />
    <Route
      path={ROUTES.public.pdvSemNotaFiscal}
      element={<><RouteMeta path={ROUTES.public.pdvSemNotaFiscal} /><SegmentoSeoPage slug="pdv-sem-nota-fiscal" /></>}
    />
    <Route path="/blog" element={<><RouteMeta path={ROUTES.public.blog} /><BlogIndex /></>} />
    <Route path="/blog/:slug" element={<BlogPost />} />
    <Route path="/kds/:token" element={<KdsPage />} />
    <Route path="/garcom/:storeKey" element={<GarcomPage />} />
  </>
);
