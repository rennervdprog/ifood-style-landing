import { Rocket, TrendingUp, Crown, Sparkles, CreditCard, type LucideIcon } from "lucide-react";
import type { StorePlanType } from "@/hooks/useStorePlan";

/**
 * Fonte ÚNICA de verdade dos planos.
 * Use esses dados em TODAS as telas (PlanosPage, CadastroLojista,
 * StoreSubscription, etc) para manter linguagem e valores consistentes.
 */
export interface PlanInfo {
  id: StorePlanType;
  name: string;          // "Essencial", "Crescimento"...
  tagline: string;       // 1 frase curta
  forWho: string;        // "Pra quem..."
  monthlyFee: number;    // R$/mês
  commissionRate: number;// % por pedido (0–100)
  pixFee: number;        // legado: taxa do Pix online (caminho extinto) — manter 0
  deliveryFee: number;   // R$ por entrega plataforma (cliente paga, somado à taxa do lojista)
  icon: LucideIcon;
  accent: string;        // tailwind text color
  accentBg: string;      // tailwind bg color
  badge: string | null;
  highlight: boolean;
  /** Bullets curtos exibidos no card (4–5 itens). */
  features: string[];
  /** Frase de exemplo prática: "Em um pedido de R$50 via PIX, você fica com R$X". */
  example: (orderValue: number) => string;
}

/** Calcula quanto o lojista recebe líquido em 1 pedido (sem custo de produto). */
export function netPerOrder(plan: PlanInfo, orderValue: number, viaPix = true): number {
  const commission = orderValue * (plan.commissionRate / 100);
  const pix = viaPix ? plan.pixFee : 0;
  return Math.max(0, orderValue - commission - pix);
}

const exampleText = (plan: Omit<PlanInfo, "example">) => (orderValue: number) => {
  const net = netPerOrder(plan as PlanInfo, orderValue, true);
  return `Em um pedido de R$ ${orderValue} via PIX, você fica com R$ ${net.toFixed(2).replace(".", ",")}`;
};

/* ─── definições ─── */

const commission_only: PlanInfo = {
  id: "commission_only",
  name: "Comissão",
  tagline: "Plano legado — não aceita novos cadastros",
  forWho: "Plano descontinuado. Mantido apenas para lojas que já estavam ativas.",
  monthlyFee: 0,
  commissionRate: 6,
  pixFee: 0,
  deliveryFee: 0.99,
  icon: Rocket,
  accent: "text-emerald-600 dark:text-emerald-400",
  accentBg: "bg-emerald-500/10",
  badge: null,
  highlight: false,
  features: [
    "Plano legado (descontinuado)",
    "Novas lojas não podem selecionar",
  ],
  example: (_: number) => "",
};
commission_only.example = exampleText(commission_only);

const hybrid: PlanInfo = {
  id: "hybrid",
  name: "Crescimento",
  tagline: "Comece por R$50 — cresce junto com você",
  forWho: "Pra lojas com volume médio que querem pagar menos por venda",
  monthlyFee: 50,
  commissionRate: 2.5,
  pixFee: 0,
  deliveryFee: 0.99,
  icon: TrendingUp,
  accent: "text-blue-600 dark:text-blue-400",
  accentBg: "bg-blue-500/10",
  badge: "⭐ Popular",
  highlight: false,
  features: [
    "Comissão reduzida (2,5%)",
    "Relatórios financeiros completos",
    "Destaque na vitrine + banners",
  ],
  example: (_: number) => "",
};
hybrid.example = exampleText(hybrid);

const fixed: PlanInfo = {
  id: "fixed",
  name: "Essencial",
  tagline: "Delivery próprio — em breve, com lista de espera aberta",
  forWho: "Para delivery próprio quando o Essencial for liberado; hoje, entre na lista de espera",
  monthlyFee: 89.90,
  commissionRate: 0,
  pixFee: 0,
  deliveryFee: 0.99,
  icon: Crown,
  accent: "text-primary",
  accentBg: "bg-primary/10",
  badge: "Em breve",
  highlight: false,
  features: [
    "Sem comissão por pedido",
    "Você contrata e paga o seu motoboy — a entrega é organizada pela sua loja",
    "Pix Direto 100% para a loja, sem taxa no pedido",
    "Suporte incluído no plano",
  ],
  example: (_: number) => "",
};
fixed.example = (_orderValue: number) =>
  "Sem comissão sobre o pedido; a taxa de plataforma, quando aplicável, é informada junto da entrega";

const supporter: PlanInfo = {
  id: "supporter",
  name: "Apoiador",
  tagline: "R$75 travado para sempre · Só 10 vagas",
  forWho: "Edição de lançamento — só 10 vagas, preço fixo pra sempre",
  monthlyFee: 75,
  commissionRate: 0,
  pixFee: 0,
  deliveryFee: 0.99,
  icon: Sparkles,
  accent: "text-amber-600 dark:text-amber-400",
  accentBg: "bg-amber-500/10",
  badge: "🚀 10 vagas",
  highlight: false,
  features: [
    "Mesmos benefícios do Essencial",
    "Preço de R$75 congelado pra sempre",
    "Selo de Apoiador na sua loja",
    "Suporte VIP prioritário",
  ],
  example: (_: number) => "",
};
supporter.example = exampleText(supporter);

/**
 * Plano legado: mantido para leitura, cálculo e operação de lojas já vinculadas.
 * Não deve ser incluído em fluxos de aquisição ou migração voluntária.
 */
const autonomy: PlanInfo = {
  id: "autonomy",
  name: "Autonomia",
  tagline: "Grátis até R$ 2.500 em vendas — depois R$ 199,90/mês",
  forWho: "Para quem quer máxima autonomia e fica com 100% da taxa de entrega que cobra",
  monthlyFee: 199.90,
  commissionRate: 0,
  pixFee: 0,
  deliveryFee: 0,
  icon: Crown,
  accent: "text-primary",
  accentBg: "bg-primary/10",
  badge: "Grátis pra começar",
  highlight: false,
  features: [
    "Grátis até atingir R$ 2.500 em vendas no período de análise",
    "R$ 199,90/mês após o gatilho, com aviso prévio de 30 dias",
    "Sem comissão por pedido",
    "Sem taxa de R$ 0,99 da plataforma na entrega",
    "Você fica com 100% da taxa que cobra",
    "PDV: módulo opcional (+ R$ 49/mês)",
  ],
  example: (_: number) => "",
};
autonomy.example = exampleText(autonomy);

const pdv_only: PlanInfo = {
  id: "pdv_only",
  name: "PDV ItaSuper — frente de caixa completa",
  tagline: "R$ 120/mês — só o caixa, sem delivery",
  forWho: "Pra quem já tem clientela na loja física e quer só a frente de caixa",
  monthlyFee: 120,
  commissionRate: 0,
  pixFee: 0,
  deliveryFee: 0,
  icon: CreditCard,
  accent: "text-primary",
  accentBg: "bg-primary/10",
  badge: "Balcão",
  highlight: false,
  features: [
    "PDV completo (vendas, sangria, fechamento)",
    "Cadastro de produtos ilimitado",
    "Relatórios financeiros do caixa",
    "Pix manual e cartão manual — sem conciliação automática",
    "Cupom não fiscal (sem nota fiscal nem NFC-e)",
    "Sem vitrine pública, sem delivery",
  ],
  example: (_: number) =>
    "Você recebe na sua maquininha ou no seu Pix — o PDV registra a forma de pagamento e fecha o caixa. Sem taxa por venda. Pix e cartão são manuais, sem conciliação automática, e o cupom é não fiscal.",
};

export const PLANS: Record<StorePlanType, PlanInfo> = {
  commission_only,
  hybrid,
  fixed,
  supporter,
  autonomy,
  pdv_only,
};

/** Ordem padrão para exibição (do mais barato pro mais completo). */
/** Plano "supporter" (Apoiador) está desativado para novos cadastros — oculto em toda a UI pública. */
/** Plano "hybrid" (Crescimento) descontinuado para novos cadastros — oculto na UI pública.
 *  Lojas já vinculadas ao Crescimento continuam funcionando normalmente. */
/** Plano "commission_only" descontinuado para novos cadastros — oculto na UI pública.
 *  Lojas legado continuam funcionando com as regras antigas. */
/** Plano "autonomy" descontinuado para novos cadastros e migrações voluntárias.
 *  A definição permanece para que lojas legadas mantenham regras, cálculos e histórico. */
/** PDV primeiro (estratégia 14/12/2026): esta ordem vale para /planos e para o cadastro. */
export const NEW_STORE_PLAN_TYPES = ["pdv_only", "fixed"] as const satisfies readonly StorePlanType[];
export const PLANS_ORDER: StorePlanType[] = [...NEW_STORE_PLAN_TYPES];

/** Linha única de explicação da taxa de entrega para as ofertas vigentes. */
export const DELIVERY_FEE_NOTE =
  "No Essencial, a taxa é de R$ 0,99 por entrega. Por padrão, ela é somada à taxa de entrega da loja e paga pelo cliente: se a loja cobra R$ 5, o cliente paga R$ 5,99 e os R$ 5 da entrega continuam da loja. A loja pode configurar meio a meio ou absorver os R$ 0,99. O valor acumula no repasse e é cobrado por Pix na segunda de manhã quando o saldo passa de R$ 150; saldo de R$ 500 ou mais, ou mais de 30 dias sem pagar, bloqueia novos pedidos.";

/**
 * Label canônico do plano. Use SEMPRE isto em vez de strings soltas
 * ("Fixo Mensal", "Comissão", "Só Comissão", etc.) para garantir
 * consistência em todo o painel Super Admin e telas do lojista.
 */
export function planLabel(planType?: string | null): string {
  if (!planType) return "—";
  return PLANS[planType as StorePlanType]?.name ?? planType;
}
