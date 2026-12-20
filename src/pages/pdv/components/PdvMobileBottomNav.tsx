import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ShoppingCart, LayoutGrid, History, BarChart3, MoreHorizontal,
  Receipt, CreditCard, Settings, Wallet, Package,
  Users, FileText, UtensilsCrossed, ChefHat, Shirt
} from "lucide-react";
import type { PdvTab } from "@/pages/pdv/types";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";

interface Props {
  tab: PdvTab;
  onChange: (t: PdvTab) => void;
  showMeuPlano?: boolean;
  isPdvOnlyStore?: boolean;
  isBoutique?: boolean;
}

const PRIMARY: { id: PdvTab; label: string; icon: any }[] = [
  { id: "venda", label: "Vender", icon: ShoppingCart },
  { id: "mesas", label: "Mesas", icon: LayoutGrid },
  { id: "historico", label: "Histórico", icon: History },
  { id: "relatorios", label: "Relatórios", icon: BarChart3 },
];

/**
 * Barra de navegação inferior estilo nativo, exclusiva para mobile.
 * Mostra 4 abas principais + botão "Mais" que abre bottom sheet
 * com as secundárias (Produtos/Cardápio, Turnos, Estoque, Financeiro,
 * Operadores, Auditoria, Meu Plano, Configurações).
 */
export const PdvMobileBottomNav = ({ tab, onChange, showMeuPlano, isPdvOnlyStore, isBoutique }: Props) => {
  const [moreOpen, setMoreOpen] = useState(false);
  const navigate = useNavigate();

  // "Produtos"/"Cardápio" não é uma aba do PDV (PdvTab) — é a página /admin/cardapio,
  // que existe justamente para lojas pdv_only (sem painel do lojista).
  // Por isso o item carrega `href` e navega em vez de trocar de aba.
  const secondary: { id: PdvTab; label: string; icon: any; href?: string }[] = [
    { id: "cardapio" as PdvTab, label: isBoutique ? "Modelos" : isPdvOnlyStore ? "Produtos" : "Cardápio", icon: isBoutique ? Shirt : UtensilsCrossed, href: "/admin/cardapio" },
    // Item 2.15: o KDS era órfão — zero links no app, só por URL digitada.
    // Mesmo padrão do item acima: não é aba do PDV, carrega `href` e navega.
    ...(isPdvOnlyStore || isBoutique ? [] : [{ id: "kds" as PdvTab, label: "Cozinha (KDS)", icon: ChefHat, href: "/admin/pdv/kds" }]),
    { id: "turnos", label: "Turnos", icon: Receipt },
    { id: "estoque" as PdvTab, label: "Estoque", icon: Package },
    { id: "financeiro" as PdvTab, label: "Financeiro", icon: Wallet },
    { id: "operadores" as PdvTab, label: "Operadores", icon: Users },
    { id: "auditoria" as PdvTab, label: "Auditoria", icon: FileText },
    ...(showMeuPlano
      ? [
          { id: "meu_plano" as PdvTab, label: "Meu Plano", icon: CreditCard },
          { id: "configuracoes" as PdvTab, label: "Configurações", icon: Settings },
        ]
      : []),
  ];

  const moreActive = secondary.some((s) => s.id === tab);

  const pick = (t: PdvTab) => {
    onChange(t);
    try { (navigator as any).vibrate?.(10); } catch {}
  };

  return (
    <>
      <nav
        role="tablist"
        aria-label="Navegação do PDV"
        className="md:hidden shrink-0 border-t border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80 pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-5">
          {(isPdvOnlyStore || isBoutique ? PRIMARY.map((t) => t.id === "mesas" ? { id: "estoque" as PdvTab, label: "Estoque", icon: Package } : t) : PRIMARY).map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                role="tab"
                aria-selected={active}
                aria-current={active ? "page" : undefined}
                aria-label={label}
                onClick={() => pick(id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 py-2 min-h-14 transition-all active:scale-95 ${
                  active ? "text-primary" : "text-muted-foreground"
                }`}
              >
                {active && (
                  <span className="absolute top-0 left-1/2 -translate-x-1/2 h-0.5 w-8 rounded-b-full bg-primary" />
                )}
                <Icon className={`h-6 w-6 ${active ? "stroke-[2.5]" : ""}`} />
                <span className={`text-xs leading-none ${active ? "font-black" : "font-semibold"}`}>
                  {label}
                </span>
              </button>
            );
          })}
          <button
            role="tab"
            aria-label="Mais opções"
            onClick={() => setMoreOpen(true)}
            className={`relative flex flex-col items-center justify-center gap-0.5 py-2 min-h-14 transition-all active:scale-95 ${
              moreActive ? "text-primary" : "text-muted-foreground"
            }`}
          >
            {moreActive && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 h-0.5 w-8 rounded-b-full bg-primary" />
            )}
            <MoreHorizontal className="h-6 w-6" />
            <span className={`text-xs leading-none ${moreActive ? "font-black" : "font-semibold"}`}>
              Mais
            </span>
          </button>
        </div>
      </nav>

      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent
          side="bottom"
          className="rounded-t-2xl border-t p-0 pb-[env(safe-area-inset-bottom)]"
        >
          {/* Sem X próprio aqui: o SheetContent já traz o botão de fechar
              (com sr-only "Fechar") no canto — dois X ficavam sobrepostos. */}
          <SheetHeader className="px-4 pt-4 pb-2 flex-row items-center justify-between">
            <SheetTitle className="text-base font-black">Mais opções</SheetTitle>
          </SheetHeader>
          <div className="grid grid-cols-2 gap-2 p-4 pt-2">
            {secondary.map(({ id, label, icon: Icon, href }) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  onClick={() => {
                    if (href) {
                      navigate(href);
                      try { (navigator as any).vibrate?.(10); } catch {}
                    } else {
                      pick(id);
                    }
                    setMoreOpen(false);
                  }}
                  className={`min-h-24 rounded-xl border p-3 flex flex-col items-center justify-center gap-1.5 transition-all active:scale-95 ${
                    active
                      ? "bg-primary/10 border-primary/40 text-primary"
                      : "bg-card border-border text-foreground hover:bg-muted/50"
                  }`}
                >
                  <Icon className="h-6 w-6" />
                  <span className="text-xs font-bold">{label}</span>
                </button>
              );
            })}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
};