import { ShoppingCart, History, Receipt, BarChart3, LayoutGrid, CreditCard, Settings, Wallet, Package, Users, FileText, ChefHat, UtensilsCrossed, Shirt } from "lucide-react";
import { useNavigate } from "react-router-dom";
import type { PdvTab } from "@/pages/pdv/types";

interface Props {
  tab: PdvTab;
  onChange: (t: PdvTab) => void;
  /** Mostra as abas "Meu Plano" e "Configurações" (apenas lojas PDV Only,
   *  que não têm acesso ao painel `/admin` completo). */
  showMeuPlano?: boolean;
  /** Somente PDV: sem Mesas nem Cozinha (KDS) — linguagem de restaurante. */
  isPdvOnlyStore?: boolean;
  /** Boutique: Modelos com camiseta, sem Mesas/Cozinha/talheres. */
  isBoutique?: boolean;
}

const BASE_TABS: { id: PdvTab; label: string; icon: any }[] = [
  { id: "venda", label: "Vender", icon: ShoppingCart },
  { id: "mesas", label: "Mesas", icon: LayoutGrid },
  { id: "historico", label: "Histórico", icon: History },
  { id: "turnos", label: "Turnos", icon: Receipt },
  { id: "estoque" as PdvTab, label: "Estoque", icon: Package },
  { id: "relatorios", label: "Relatórios", icon: BarChart3 },
  { id: "financeiro", label: "Financeiro", icon: Wallet },
  { id: "operadores" as PdvTab, label: "Operadores", icon: Users },
  { id: "auditoria" as PdvTab, label: "Auditoria", icon: FileText },
];

export const PdvTabs = ({ tab, onChange, showMeuPlano, isPdvOnlyStore, isBoutique }: Props) => {
  const navigate = useNavigate();
  const baseTabs = isPdvOnlyStore || isBoutique ? BASE_TABS.filter((t) => t.id !== "mesas") : BASE_TABS;
  const tabs = showMeuPlano
    ? [
        ...baseTabs,
        { id: "meu_plano" as PdvTab, label: "Meu Plano", icon: CreditCard },
        { id: "configuracoes" as PdvTab, label: "Configurações", icon: Settings },
      ]
    : baseTabs;
  return (
  <div
    role="tablist"
    aria-label="Seções do PDV"
    className="hidden md:flex border-b border-border bg-card shrink-0 overflow-x-auto no-scrollbar"
  >
    {tabs.map(({ id, label, icon: Icon }) => (
      <button
        key={id}
        role="tab"
        aria-selected={tab === id}
        aria-label={label}
        onClick={() => onChange(id)}
        className={`flex-1 sm:flex-initial min-w-0 px-2 sm:px-4 py-2 text-xs sm:text-xs font-bold flex items-center justify-center gap-1 sm:gap-1.5 border-b-2 transition-colors whitespace-nowrap ${
          tab === id
            ? "border-primary text-primary"
            : "border-transparent text-muted-foreground hover:text-foreground"
        }`}
      >
        <Icon className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">{label}</span>
      </button>
    ))}
    {/* KDS não é uma aba do PDV (PdvTab) — é a rota /admin/pdv/kds.
        Item 2.15: antes só chegava lá digitando a URL; o botão navega
        em vez de trocar de aba, mesmo padrão do "Cardápio" no mobile. */}
    {/* Produtos/Cardápio é rota (/admin/cardapio), não aba: botão de
        navegação visível no PC, mesmo padrão do KDS abaixo. */}
    <span className="w-px self-stretch my-2 bg-border shrink-0" aria-hidden="true" />
    <button
      type="button"
      aria-label={isBoutique ? "Modelos" : isPdvOnlyStore ? "Produtos" : "Cardápio"}
      title={isBoutique ? "Modelos" : isPdvOnlyStore ? "Produtos" : "Cardápio"}
      onClick={() => navigate("/admin/cardapio")}
      className="flex-1 sm:flex-initial min-w-0 px-2 sm:px-4 py-2 text-xs font-bold flex items-center justify-center gap-1 sm:gap-1.5 border-b-2 border-transparent text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
    >
      {isBoutique ? <Shirt className="h-3.5 w-3.5 shrink-0" /> : <UtensilsCrossed className="h-3.5 w-3.5 shrink-0" />} <span className="truncate">{isBoutique ? "Modelos" : isPdvOnlyStore ? "Produtos" : "Cardápio"}</span>
    </button>
    {!isPdvOnlyStore && !isBoutique && (<>
    <span className="w-px self-stretch my-2 bg-border shrink-0" aria-hidden="true" />
    <button
      type="button"
      aria-label="Cozinha (KDS)"
      title="Cozinha (KDS)"
      onClick={() => navigate("/admin/pdv/kds")}
      className="flex-1 sm:flex-initial min-w-0 px-2 sm:px-4 py-2 text-xs font-bold flex items-center justify-center gap-1 sm:gap-1.5 border-b-2 border-transparent text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap"
    >
      <ChefHat className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">Cozinha</span>
    </button>
    </>)}
  </div>
  );
};