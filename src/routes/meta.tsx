import { Helmet } from "react-helmet-async";
import { ROUTES } from "@/routes/manifest";

/**
 * Fase 6 — SEO declarativo por rota.
 *
 * Fonte única de `<title>` / `<meta description>` para as rotas de maior
 * tráfego. Páginas com Helmet próprio (blog, termos, LP) continuam
 * sobrescrevendo — `react-helmet-async` faz merge por deepest-child-wins.
 */
export interface RouteMetaEntry {
  title: string;
  description: string;
}

export const ROUTE_META: Record<string, RouteMetaEntry> = {
  [ROUTES.public.home]: {
    // Home dedicada do PDV (14/12/2026). Ao voltar a home anterior
    // (StoreDirectory), restaurar título/descrição de delivery aqui.
    title: "ItaSuper PDV — Sistema de frente de caixa para sua loja | R$ 120/mês",
    description:
      "PDV online para restaurante, lanchonete e loja: frente de caixa no navegador, estoque que baixa sozinho e fechamento anti-desvio. R$ 120/mês, 7 dias grátis.",
  },
  [ROUTES.cliente.home]: {
    title: "Início — ItaSuper",
    description: "Sua conta ItaSuper: lojas parceiras, pedidos e favoritos num lugar só.",
  },
  [ROUTES.cliente.busca]: {
    title: "Buscar lojas — ItaSuper",
    description: "Busque restaurantes, mercados e lojas próximos por nome, categoria ou distância.",
  },
  [ROUTES.cliente.carrinho]: {
    title: "Carrinho — ItaSuper",
    description: "Revise seu pedido antes de finalizar a compra.",
  },
  [ROUTES.cliente.checkout]: {
    title: "Finalizar pedido — ItaSuper",
    description: "Confirme endereço, forma de pagamento e finalize seu pedido.",
  },
  [ROUTES.auth.login]: {
    title: "Entrar — ItaSuper",
    description: "Acesse sua conta ItaSuper para acompanhar pedidos e favoritos.",
  },
  [ROUTES.auth.portalParceiro]: {
    title: "Portal Parceiro — ItaSuper",
    description: "Acesso para lojistas, entregadores e revendedores parceiros ItaSuper.",
  },
  [ROUTES.public.planos]: {
    title: "Planos e Preços — ItaSuper",
    description:
      "PDV ItaSuper com 7 dias grátis sem cartão, depois R$ 120/mês fixos, sem taxa por venda. Plano Essencial (delivery) em breve — entre na lista de espera.",
  },
  [ROUTES.lojista.cadastroLojista]: {
    title: "Cadastro de lojista — ItaSuper PDV",
    description:
      "Cadastre sua loja no ItaSuper: PDV com 7 dias grátis sem cartão, depois R$ 120/mês fixos. O delivery (plano Essencial) está em breve, com lista de espera.",
  },
  [ROUTES.public.blog]: {
    title: "Blog ItaSuper — gestão, PDV e delivery para lojistas",
    description:
      "Guias práticos do Blog ItaSuper para lojistas organizarem caixa, estoque, vendas e delivery próprio, com contas claras e sem promessa milagrosa toda semana.",
  },
  [ROUTES.public.links]: {
    title: "ItaSuper · Todos os Links",
    description:
      "ItaSuper: PDV para sua loja com 7 dias grátis, planos, blog e contato no WhatsApp.",
  },
  [ROUTES.public.termos]: {
    title: "Termos de Uso — ItaSuper",
    description:
      "Termos de Uso do ItaSuper: planos, mensalidade, trial, Pix Direto, limites do PDV e responsabilidades de lojistas, clientes e entregadores na plataforma.",
  },
  [ROUTES.public.privacidade]: {
    title: "Política de Privacidade — ItaSuper",
    description:
      "Política de Privacidade do ItaSuper: quais dados pessoais são tratados, para quê, por quanto tempo ficam guardados e como exercer seus direitos de titular.",
  },
  "/cookies": {
    title: "Política de Cookies — ItaSuper",
    description:
      "Quais cookies o ItaSuper usa, para quê, e como você controla suas preferências.",
  },
  [ROUTES.public.sejaRevendedor]: {
    title: "Seja Revendedor — ItaSuper",
    description: "Ganhe comissão indicando lojistas para o ItaSuper. Programa oficial de revenda.",
  },
  [ROUTES.public.pdv]: {
    title: "Sistema PDV para Restaurante e Comércio | R$ 120/mês",
    description:
      "Sistema PDV para restaurante e comércio no navegador: venda rápida, estoque automático, operadores com PIN e fechamento cego. R$ 120/mês, sem taxa por venda.",
  },
  // Paginas de segmento (SEO 21/12/2026). Title/description espelham
  // src/pages/seo/segmentosSeo.ts — o teste-guarda confere os dois lados.
  [ROUTES.public.pdvLojaDeRoupa]: {
    title: "Sistema PDV para loja de roupa | ItaSuper",
    description:
      "PDV para boutique no navegador: grade tamanho e cor, etiqueta, troca, vale-crédito e fechamento de caixa. R$ 120/mês, sem taxa por venda, 7 dias grátis.",
  },
  [ROUTES.public.pdvMarmitaria]: {
    title: "Sistema PDV para marmitaria | ItaSuper",
    description:
      "PDV para marmitaria e restaurante de balcão: venda rápida, troco automático e fechamento por forma de pagamento. R$ 120/mês fixos, 7 dias grátis sem cartão.",
  },
  [ROUTES.public.pdvVarejo]: {
    title: "Sistema PDV para loja pequena | ItaSuper",
    description:
      "PDV para varejo no navegador: venda, estoque e fechamento de caixa num lugar só, sem instalar programa. R$ 120/mês, sem taxa por venda, 7 dias grátis.",
  },
  // Paginas de dor (SEO 29/12/2026). Title/description espelham
  // src/pages/seo/segmentosSeo.ts — o teste-guarda confere os dois lados.
  [ROUTES.public.fechamentoCaixaCego]: {
    title: "Fechamento de caixa cego: como funciona | ItaSuper",
    description:
      "Fechamento de caixa cego no PDV: conte a gaveta sem ver o esperado, registre a diferença e feche com PIN do gerente. R$ 120/mês, 7 dias grátis.",
  },
  [ROUTES.public.controleGrade]: {
    title: "Controle de grade tamanho e cor | ItaSuper PDV",
    description:
      "Grade tamanho e cor com estoque por variante, etiqueta, troca e vale-crédito para boutique e loja de roupa. R$ 120/mês, 7 dias grátis sem cartão.",
  },
  [ROUTES.public.pdvSemNotaFiscal]: {
    title: "PDV sem nota fiscal: cupom não fiscal | ItaSuper",
    description:
      "PDV com cupom não fiscal para quem não emite NFC-e: entenda o limite, confirme com seu contador e teste 7 dias grátis. R$ 120/mês fixos, sem taxa por venda.",
  },
};

interface Props {
  path: keyof typeof ROUTE_META | string;
  /** Override manual (ex.: título dinâmico de loja/pedido). */
  title?: string;
  description?: string;
}

export function RouteMeta({ path, title, description }: Props) {
  const entry = ROUTE_META[path];
  const finalTitle = title ?? entry?.title;
  const finalDesc = description ?? entry?.description;
  if (!finalTitle && !finalDesc) return null;
  return (
    <Helmet>
      {finalTitle && <title>{finalTitle}</title>}
      {finalDesc && <meta name="description" content={finalDesc} />}
      {finalTitle && <meta property="og:title" content={finalTitle} />}
      {finalDesc && <meta property="og:description" content={finalDesc} />}
    </Helmet>
  );
}

export default RouteMeta;