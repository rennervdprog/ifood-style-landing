/**
 * Lazy-loaded page components + prefetch registrations, centralizados.
 *
 * Antes: tudo vivia em `src/App.tsx` misturado com Providers e efeitos de
 * bootstrap. Agora cada domínio de rota (`src/routes/domains/*.routes.tsx`)
 * importa daqui — App.tsx só cuida do shell + providers.
 */
import { lazy } from "react";
import { registerRoutePrefetch } from "@/lib/prefetchRoute";
import { ROUTES } from "@/routes/manifest";
import { loadLazyOnce } from "@/routes/lazyLoadOnce";

export const Index = lazy(() => import("@/pages/Index"));
export const StoreDirectory = lazy(() => import("@/pages/StoreDirectory"));
export const CityStoresPage = lazy(() => import("@/pages/CityStoresPage"));
export const ClientHome = lazy(() => import("@/pages/ClientHome"));
export const ClientBuscaPage = lazy(() => import("@/pages/cliente/busca/ClientBuscaPage"));
export const StorePage = lazy(() => import("@/pages/StorePage"));
export const CartPage = lazy(() => import("@/pages/CartPage"));
export const CheckoutPage = lazy(() => import("@/pages/CheckoutPage"));
export const GuestCheckoutPage = lazy(() => import("@/pages/GuestCheckoutPage"));
export const PixDiretoPaymentPage = lazy(() => import("@/pages/PixDiretoPaymentPage"));
export const PublicOrderTracking = lazy(() => import("@/pages/PublicOrderTracking"));
export const PedidosPage = lazy(() => import("@/pages/PedidosPage"));
export const PerfilPage = lazy(() => import("@/pages/PerfilPage"));
export const AuthPage = lazy(() => import("@/pages/AuthPage"));
export const PartnerLogin = lazy(() => import("@/pages/PartnerLogin"));
export const AdminDashboardV2 = lazy(() => import("@/pages/AdminDashboardV2"));
export const AdminDashboardV2Teste = lazy(() => import("@/pages/AdminDashboardV2Teste"));
export const AdminDashboardReorg = lazy(() => import("@/pages/AdminDashboardReorg"));
export const MatrizDashboard = lazy(() => import("@/pages/MatrizDashboard"));
export const MatrizDashboardV2 = lazy(() => import("@/pages/MatrizDashboardV2"));
export const ConviteRede = lazy(() => import("@/pages/ConviteRede"));
export const PdvPageTeste = lazy(() => import("@/pages/PdvPageTeste"));
export const PdvKdsPage = lazy(() => import("@/pages/PdvKdsPage"));
export const PdvCardapioPage = lazy(() => import("@/pages/PdvCardapioPage"));
export const DriverDashboardV2 = lazy(() => import("@/pages/DriverDashboardV2"));
// O carregamento usa loadLazyOnce (UMA recarga; na 2ª falha mostra a tela
// de erro com botão — nunca loop infinito; ver src/routes/lazyLoadOnce.tsx).
export const SuperAdminDashboardV2 = loadLazyOnce("super-admin", () =>
  import("@/pages/SuperAdminDashboardV2"),
);
export const SuperAdminDashboardV2Teste = loadLazyOnce("super-admin-teste", () =>
  import("@/pages/SuperAdminDashboardV2Teste"),
);
export const PartnerOnboarding = lazy(() => import("@/pages/PartnerOnboarding"));
export const CadastroLojista = lazy(() => import("@/pages/CadastroLojista"));
export const CadastroMotoboyLoja = lazy(() => import("@/pages/CadastroMotoboyLoja"));
export const TermosDeUso = lazy(() => import("@/pages/TermosDeUso"));
export const PoliticaPrivacidade = lazy(() => import("@/pages/PoliticaPrivacidade"));
export const PoliticaCookies = lazy(() => import("@/pages/PoliticaCookies"));
export const PlanosPage = lazy(() => import("@/pages/PlanosPage"));
export const ModeradorDashboard = lazy(() => import("@/pages/ModeradorDashboard"));
export const ResellerDashboard = lazy(() => import("@/pages/ResellerDashboard"));
export const SejaRevendedor = lazy(() => import("@/pages/SejaRevendedor"));
export const ResellerAuth = lazy(() => import("@/pages/ResellerAuth"));
export const AfiliadoDashboard = lazy(() => import("@/pages/AfiliadoDashboard"));
export const SupportAgentDashboard = lazy(() => import("@/pages/SupportAgentDashboard"));
export const LinksPage = lazy(() => import("@/pages/LinksPage"));
export const DownloadApp = lazy(() => import("@/pages/DownloadApp"));
export const NotFound = lazy(() => import("@/pages/NotFound"));
export const KdsPage = lazy(() => import("@/pages/KdsPage"));
export const GarcomPage = lazy(() => import("@/pages/GarcomPage"));
export const SandboxTestsPage = lazy(() => import("@/pages/SandboxTestsPage"));
export const BlogIndex = lazy(() => import("@/pages/blog/BlogIndex"));
export const BlogPost = lazy(() => import("@/pages/blog/BlogPost"));
export const BlogAdmin = lazy(() => import("@/pages/admin/BlogAdmin"));
export const BlogAdminEditor = lazy(() => import("@/pages/admin/BlogAdminEditor"));
export const PdvLandingPage = lazy(() => import("@/pages/PdvLandingPage"));
export const SegmentoSeoPage = lazy(() => import("@/pages/SegmentoSeoPage"));
// Home dedicada do PDV (14/12/2026). A home anterior segue guardada em
// StoreDirectory (export acima) para voltar quando o Essencial liberar.
export const PdvHomePage = lazy(() => import("@/pages/PdvHomePage"));

// Fase 6 — prefetch tipado pelo manifest (paths não são mais strings mágicas).
const PREFETCH_MAP: Record<string, () => Promise<unknown>> = {
  [ROUTES.admin.superAdmin]: () => import("@/pages/SuperAdminDashboardV2"),
  [ROUTES.admin.superAdminTeste]: () => import("@/pages/SuperAdminDashboardV2Teste"),
  [ROUTES.lojista.admin]: () => import("@/pages/AdminDashboardReorg"),
  [ROUTES.lojista.pdv]: () => import("@/pages/PdvPageTeste"),
  [ROUTES.lojista.matriz]: () => import("@/pages/MatrizDashboard"),
  [ROUTES.lojista.matrizV2]: () => import("@/pages/MatrizDashboardV2"),
  [ROUTES.entregador.home]: () => import("@/pages/DriverDashboardV2"),
  [ROUTES.revendedor.home]: () => import("@/pages/ResellerDashboard"),
  [ROUTES.revendedor.entrar]: () => import("@/pages/ResellerAuth"),
  [ROUTES.auth.portalParceiro]: () => import("@/pages/PartnerLogin"),
  [ROUTES.public.planos]: () => import("@/pages/PlanosPage"),
  [ROUTES.public.pdv]: () => import("@/pages/PdvLandingPage"),
  [ROUTES.cliente.home]: () => import("@/pages/ClientHome"),
  [ROUTES.cliente.busca]: () => import("@/pages/cliente/busca/ClientBuscaPage"),
  [ROUTES.lojista.cadastroLojista]: () => import("@/pages/CadastroLojista"),
};
for (const [path, loader] of Object.entries(PREFETCH_MAP)) {
  registerRoutePrefetch(path, loader);
}

