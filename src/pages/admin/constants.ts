import {
  Clock, ChefHat, Truck, CheckCircle2, Package,
  LayoutDashboard, ListOrdered, Users, UtensilsCrossed,
  Plus, CircleDot, Coins, BarChart3, CreditCard, Star,
  Bike, AlertTriangle, GraduationCap, Settings,
  MessageCircle, ShoppingCart, Headphones, Tag, Flame,
  Bell, Banknote,
  MapPin,
} from "lucide-react";
import type { DashboardTab, OrderStatus } from "./types";

export const ALERT_SOUND_URL = "/sounds/new-order-bell-v2.mp3";
export const CASH_REGISTER_SOUND_URL = "https://actions.google.com/sounds/v1/office/cash_register.ogg";

export const statusColors: Record<string, { bg: string; text: string; border: string; label: string }> = {
  pendente: { bg: "bg-amber-500/10", text: "text-amber-600 dark:text-amber-400", border: "border-amber-500/30", label: "Novo Pedido" },
  preparando: { bg: "bg-amber-500/10", text: "text-amber-600 dark:text-amber-400", border: "border-amber-500/30", label: "Em Preparo" },
  pronto_para_entrega: { bg: "bg-blue-500/10", text: "text-blue-600 dark:text-blue-400", border: "border-blue-500/30", label: "Pronto" },
  saiu_entrega: { bg: "bg-blue-500/10", text: "text-blue-600 dark:text-blue-400", border: "border-blue-500/30", label: "Saiu Entrega" },
  em_transito: { bg: "bg-blue-500/10", text: "text-blue-600 dark:text-blue-400", border: "border-blue-500/30", label: "Em Trânsito" },
  entregue: { bg: "bg-emerald-500/10", text: "text-emerald-600 dark:text-emerald-400", border: "border-emerald-500/30", label: "Entregue" },
  finalizado: { bg: "bg-emerald-500/10", text: "text-emerald-600 dark:text-emerald-400", border: "border-emerald-500/30", label: "Finalizado" },
  cancelado: { bg: "bg-red-500/10", text: "text-red-600 dark:text-red-400", border: "border-red-500/30", label: "Cancelado" },
};

export const orderTabs: { status: OrderStatus | "delivery"; label: string; icon: React.ElementType; mergedStatuses?: OrderStatus[] }[] = [
  { status: "pendente", label: "Novos", icon: Clock },
  { status: "preparando", label: "Preparando", icon: ChefHat },
  { status: "pronto_para_entrega", label: "Pronto", icon: Package },
  { status: "delivery" as any, label: "Entregando", icon: Truck, mergedStatuses: ["saiu_entrega", "em_transito"] },
  { status: "entregue", label: "Entregue", icon: CheckCircle2 },
  { status: "finalizado", label: "Finalizados", icon: CheckCircle2 },
];

// Métodos de pagamento exibidos em TODOS os contextos (delivery + PDV)
export const paymentLabels: Record<string, string> = {
  pix: "PIX Online",
  pix_direto: "PIX Direto",
  pix_machine: "PIX Maquininha",
  cartao: "Cartão na Entrega",
  card: "Cartão",
  cartao_credito: "Crédito",
  cartao_debito: "Débito",
  dinheiro: "Dinheiro",
  cash: "Dinheiro",
  // PDV — nunca aparecem no checkout do cliente
  maquininha_credito: "Crédito",
  maquininha_debito: "Débito",
  maquininha_pix: "PIX Maquininha",
};
export const paymentIcons: Record<string, string> = {
  pix: "⚡",
  cartao: "💳",
  dinheiro: "💵",
  // PDV
  maquininha_credito: "💳",
  maquininha_debito: "💳",
  maquininha_pix: "📱",
};

// Métodos visíveis APENAS no PDV (nunca no checkout do cliente)
export const pdvPaymentMethods = [
  { id: "dinheiro",            label: "Dinheiro",        icon: "💵" },
  { id: "maquininha_credito",  label: "Crédito",         icon: "💳" },
  { id: "maquininha_debito",   label: "Débito",          icon: "💳" },
  { id: "maquininha_pix",      label: "PIX Maquininha",  icon: "📱" },
  // PIX Online (Asaas, R$1,99) NÃO aparece no PDV — sem taxa no presencial
] as const;

// ─────────────────────────────────────────────────────────────
// NOVA NAVEGAÇÃO AGRUPADA — 7 grupos com sub-tabs
// Mesma ideia da aba Pizzaria (pills horizontais).
// ─────────────────────────────────────────────────────────────
export type DashboardGroupKey =
  | "inicio"
  | "pedidos"
  | "cardapio"
  | "clientes"
  | "operacao"
  | "financeiro"
  | "configuracoes";

export type DashboardSubTab = {
  key: DashboardTab;
  label: string;
  icon: React.ElementType;
  pizzaOnly?: boolean;
  requiresFullReports?: boolean;
  /** Ocultar quando o plano da loja é PDV Standalone (sem delivery/vitrine) */
  hideOnPdvOnly?: boolean;
  /** Label alternativo exibido quando o plano é PDV Standalone. */
  pdvLabel?: string;
};

export type DashboardGroup = {
  key: DashboardGroupKey;
  label: string;
  icon: React.ElementType;
  subTabs: DashboardSubTab[];
  /** Label alternativo exibido quando o plano é PDV Standalone. */
  pdvLabel?: string;
};

export const dashboardGroups: DashboardGroup[] = [
  {
    key: "inicio",
    label: "Início",
    icon: LayoutDashboard,
    subTabs: [
      { key: "dashboard", label: "Visão Geral", icon: LayoutDashboard, hideOnPdvOnly: true },
      { key: "avisos", label: "Avisos", icon: Bell },
      { key: "repasse", label: "Repasse", icon: Banknote, hideOnPdvOnly: true },
    ],
  },
  {
    key: "pedidos",
    label: "Pedidos",
    pdvLabel: "PDV",
    icon: ListOrdered,
    subTabs: [
      { key: "orders", label: "Pedidos", icon: ListOrdered, hideOnPdvOnly: true },
      { key: "cash_register", label: "PDV / Caixa", icon: ShoppingCart, pdvLabel: "Caixa" },
      { key: "refunds", label: "Reembolsos", icon: AlertTriangle, hideOnPdvOnly: true },
    ],
  },
  {
    key: "cardapio",
    label: "Cardápio",
    pdvLabel: "Produtos",
    icon: UtensilsCrossed,
    subTabs: [
      { key: "menu", label: "Produtos", icon: UtensilsCrossed },
      { key: "stock", label: "Estoque", icon: Package },
      { key: "addons", label: "Adicionais", icon: Plus },
      { key: "promotions", label: "Promoções", icon: Flame, hideOnPdvOnly: true },
      { key: "bordas", label: "Pizzaria/Pastel", icon: CircleDot, pizzaOnly: true },
    ],
  },
  {
    key: "clientes",
    label: "Clientes",
    icon: Users,
    subTabs: [
      { key: "clients", label: "Clientes", icon: Users, requiresFullReports: true, hideOnPdvOnly: true },
      { key: "reviews", label: "Avaliações", icon: MessageCircle, hideOnPdvOnly: true },
      { key: "loyalty", label: "Fidelidade", icon: Star, hideOnPdvOnly: true },
      { key: "coupons", label: "Cupons", icon: Tag, hideOnPdvOnly: true },
    ],
  },
  {
    key: "operacao",
    label: "Operação",
    icon: Clock,
    subTabs: [
      { key: "hours", label: "Horários", icon: Clock, hideOnPdvOnly: true },
      { key: "drivers", label: "Motoboys", icon: Bike, hideOnPdvOnly: true },
      { key: "motoboys_map", label: "Onde Estão Meus Motoboys", icon: MapPin, hideOnPdvOnly: true },
    ],
  },
  {
    key: "financeiro",
    label: "Financeiro",
    icon: Coins,
    subTabs: [
      { key: "finance", label: "Resumo", icon: Coins },
      { key: "repasse", label: "Repasse", icon: Banknote, hideOnPdvOnly: true },
      { key: "reports", label: "Relatórios", icon: BarChart3, requiresFullReports: true, hideOnPdvOnly: true },
      { key: "subscription", label: "Meu Plano", icon: CreditCard },
    ],
  },
  {
    key: "configuracoes",
    label: "Configurações",
    icon: Settings,
    subTabs: [
      { key: "settings", label: "Geral", icon: Settings },
      { key: "tutoriais", label: "Tutoriais", icon: GraduationCap },
      { key: "suporte", label: "Suporte", icon: Headphones },
    ],
  },
];

// Quais grupos aparecem fixos no bottom nav (mobile)
export const bottomNavGroupKeys: DashboardGroupKey[] = [
  "inicio",
  "pedidos",
  "cardapio",
  "clientes",
];

// Quais grupos aparecem no sheet "Mais" (mobile)
export const moreSheetGroupKeys: DashboardGroupKey[] = [
  "operacao",
  "financeiro",
  "configuracoes",
];

export function filterSubTab(
  sub: DashboardSubTab,
  ctx: { isPizza: boolean; allowFullReports: boolean; isPdvOnly?: boolean },
): boolean {
  if (sub.pizzaOnly && !ctx.isPizza) return false;
  if (sub.requiresFullReports && !ctx.allowFullReports) return false;
  if (ctx.isPdvOnly && sub.hideOnPdvOnly) return false;
  return true;
}

export function getGroupForTab(tab: DashboardTab): DashboardGroup | undefined {
  return dashboardGroups.find((g) => g.subTabs.some((s) => s.key === tab));
}