import { ArrowLeft, Monitor, Keyboard, ArrowUpCircle, ArrowDownCircle, Lock, Loader2, User, Wifi, WifiOff, RefreshCw, Menu, LogOut, CreditCard, Settings } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useEffect, useState } from "react";
import { formatBRL } from "@/lib/utils";
import { plural } from "@/lib/plural";
import { supabase } from "@/integrations/supabase/client";
import SignOutConfirm from "@/components/SignOutConfirm";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

interface Props {
  storeName?: string;
  operatorName?: string;
  turnoVendasCount: number;
  turnoVendido: number;
  ticketMedio: number;
  loading: boolean;
  onShowShortcuts: () => void;
  onSuprimento: () => void;
  onSangria: () => void;
  onFechar: () => void;
  /** Fase 3 — vendas na fila offline aguardando sync. */
  outboxCount?: number;
  outboxFlushing?: boolean;
  onSyncOutbox?: () => void;
  /** Quando true, esconde o "voltar ao painel" e mostra menu enxuto (Perfil/Plano/Sair). */
  isPdvOnly?: boolean;
  /** Quando fornecido (PDV Only), o item "Meu Plano" do menu troca para a aba interna
   *  em vez de navegar para /perfil?tab=plano. */
  onOpenMeuPlano?: () => void;
  /** Quando fornecido (PDV Only), o item "Configurações" do menu abre a aba interna
   *  de configurações da loja em vez de navegar para /perfil (página do cliente). */
  onOpenConfiguracoes?: () => void;
  /** Selo discreto do trial (19/12): dias restantes da mesma regra do Meu Plano. */
  trialDaysLeft?: number | null;
  trialIsLastDay?: boolean;
  /** Fim da sessao do operador (ms) — mostrado no titulo do chip. */
  operatorExpiresAt?: number | null;
  /** Item 1: operador comum vê só a contagem de vendas, sem faturamento. */
  hideSensitive?: boolean;
}

export const PdvTopbar = ({
  storeName, operatorName, turnoVendasCount, turnoVendido, ticketMedio,
  loading, onShowShortcuts, onSuprimento, onSangria, onFechar,
  outboxCount = 0, outboxFlushing = false, onSyncOutbox, isPdvOnly = false,
  onOpenMeuPlano, onOpenConfiguracoes, trialDaysLeft, trialIsLastDay = false,
  operatorExpiresAt,
  hideSensitive = false,
}: Props) => {
  const navigate = useNavigate();
  const initial = (operatorName || "").trim().charAt(0).toUpperCase() || "?";
  const [signOutOpen, setSignOutOpen] = useState(false);
  // Indicador de sincronização — Fase 7
  const [online, setOnline] = useState<boolean>(
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return (
    <header className="min-h-14 sm:h-12 border-b border-border bg-card flex flex-wrap sm:flex-nowrap items-center px-3 py-1.5 sm:py-0 gap-x-2 gap-y-1.5 shrink-0">
      {isPdvOnly ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button className="p-1.5 rounded-lg hover:bg-muted transition-colors" title="Menu">
              <Menu className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64 max-w-[calc(100vw-2rem)]">
            {/* Telas menores (pedido do Renner 19/12 17:44): nome da loja
                e operador moram no menu, legiveis e sem truncar letra a
                letra; a topbar mobile fica so com as acoes essenciais. */}
            <DropdownMenuLabel className="whitespace-normal">
              <span className="block text-sm font-bold text-foreground">{storeName || "Menu"}</span>
              {operatorName && (
                <span className="mt-0.5 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                  <User className="h-3.5 w-3.5 shrink-0" />
                  Operador: {operatorName}
                </span>
              )}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                if (onOpenConfiguracoes) onOpenConfiguracoes();
                else navigate("/perfil");
              }}
            >
              <Settings className="h-4 w-4 mr-2" /> Configurações
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                if (onOpenMeuPlano) onOpenMeuPlano();
                else navigate("/perfil?tab=plano");
              }}
            >
              <CreditCard className="h-4 w-4 mr-2" /> Meu Plano
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {/* Mobile: fechar caixa mora no menu (1 toque, mesmo fluxo de
                fechamento cego); no PC o botao da topbar segue visivel. */}
            <DropdownMenuItem
              className="sm:hidden"
              disabled={loading}
              onClick={onFechar}
            >
              <Lock className="h-4 w-4 mr-2" /> Fechar caixa
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-red-600 focus:text-red-600"
              onSelect={(e) => { e.preventDefault(); setSignOutOpen(true); }}
            >
              <LogOut className="h-4 w-4 mr-2" /> Sair
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <button onClick={() => navigate("/admin")} className="p-1.5 rounded-lg hover:bg-muted transition-colors">
          <ArrowLeft className="h-4 w-4" />
        </button>
      )}
      <div className="w-px h-5 bg-border hidden sm:block" />
      <Monitor className="h-4 w-4 text-primary shrink-0 hidden sm:block" />
      {/* Mobile Somente PDV: loja/operador no menu (acima); bloco so no
          sm+. Loja delivery nao tem menu hamburguer, entao mantem o
          bloco truncado tambem no mobile. */}
      <div className={`${isPdvOnly ? "hidden sm:block" : ""} flex-1 min-w-[7.5rem]`}>
        <span className="block text-xs font-bold text-foreground truncate">{storeName}</span>
        {/* Item 6 (loja delivery, sem menu): operador no mobile truncado
            com reticencias, nome inteiro no title. */}
        {operatorName && (
          <span
            title={`Operador: ${operatorName}`}
            className="block text-xs font-semibold text-foreground truncate sm:hidden"
          >
            Operador: {operatorName}
          </span>
        )}
        <span className="text-xs text-emerald-500 font-semibold ml-2 hidden sm:inline">
          ● {plural(turnoVendasCount, "venda")}
          {!hideSensitive && <> · <span className="pdv-mono">{formatBRL(turnoVendido)}</span>
          {ticketMedio > 0 && <span className="text-muted-foreground ml-1.5">· Valor médio por venda <span className="pdv-mono">{formatBRL(ticketMedio)}</span></span>}</>}
        </span>
      </div>

      {trialDaysLeft != null && trialDaysLeft > 0 && (
        <button
          type="button"
          onClick={onOpenMeuPlano}
          title="Ver meu plano"
          aria-label={`Trial, faltam ${trialDaysLeft} dias. Abrir Meu Plano`}
          className={`shrink-0 rounded-full border px-2 py-1 text-[11px] font-bold leading-none focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
            trialIsLastDay
              ? "border-red-600 bg-red-600 text-white"
              : trialDaysLeft <= 2
                ? "border-yellow-500 bg-yellow-100 text-yellow-900"
                : "border-border bg-muted text-muted-foreground"
          }`}
        >
          Trial · {trialDaysLeft} {trialDaysLeft === 1 ? "dia" : "dias"}
        </button>
      )}
      <div className="flex flex-wrap items-center justify-end gap-0.5 sm:gap-1 shrink-0 ml-auto">
        <div
          title={
            !online
              ? "Offline — sem conexão. As vendas vão para a fila e sincronizam quando voltar."
              : outboxCount > 0
                ? `Online — ${outboxCount} venda(s) na fila aguardando sincronização.`
                : "Online — tudo sincronizado."
          }
          className={`flex items-center gap-1 px-1.5 py-1 rounded-lg border text-[11px] font-bold ${
            online
              ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-600"
              : "bg-red-500/10 border-red-500/30 text-red-600 animate-pulse"
          }`}
        >
          {online ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
          <span>{online ? "Online" : "Offline"}</span>
        </div>
        {outboxCount > 0 && (
          <button
            type="button"
            onClick={onSyncOutbox}
            disabled={outboxFlushing || !online}
            title={
              outboxFlushing
                ? "Sincronizando a fila — aguarde, ela termina sozinha."
                : !online
                  ? "Sem conexão — sincroniza sozinho quando a internet voltar."
                  : `${outboxCount} venda(s) na fila — toque para sincronizar agora.`
            }
            className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-bold text-primary bg-primary/10 hover:bg-primary/15 transition-colors border border-primary/30"
          >
            {outboxFlushing
              ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
              : <RefreshCw className="h-3.5 w-3.5" />}
            <span>{outboxFlushing ? `Sincronizando (${outboxCount})` : `Sincronizar (${outboxCount})`}</span>
          </button>
        )}
        {operatorName && (
          <div
            title={
              operatorExpiresAt
                ? `Operador: ${operatorName} · sessão até ${new Date(operatorExpiresAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })} ou até fechar o caixa`
                : `Operador: ${operatorName}`
            }
            className="hidden sm:flex items-center gap-1.5 pl-1.5 pr-2 py-1 rounded-lg bg-muted/40 border border-border"
          >
            <span className="w-5 h-5 rounded-full bg-primary text-primary-foreground text-xs font-black flex items-center justify-center shrink-0">
              {initial}
            </span>
            <span className="text-xs font-bold text-foreground truncate max-w-40">{operatorName}</span>
          </div>
        )}
        <button
          onClick={onShowShortcuts}
          title="Atalhos de teclado"
          className="hidden md:flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-bold text-muted-foreground bg-muted/50 hover:bg-muted transition-colors border border-border"
        >
          <Keyboard className="h-3.5 w-3.5" />
        </button>
        {/* Rótulo sempre visível: no mobile fica embaixo do ícone (texto
            curto), no sm+ ao lado. Antes era hidden no mobile e o operador
            tinha que adivinhar o ícone. */}
        <button
          onClick={onSuprimento}
          title="Suprimento"
          aria-label="Suprimento"
          className="flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 px-1 sm:px-2 py-1 rounded-lg text-[10px] sm:text-xs font-bold leading-none whitespace-nowrap text-primary bg-primary/10 hover:bg-primary/15 transition-colors border border-primary/30"
        >
          <ArrowUpCircle className="h-3.5 w-3.5" />
          <span>Suprimento</span>
        </button>
        <button
          onClick={onSangria}
          title="Sangria"
          aria-label="Sangria"
          className="flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 px-1 sm:px-2 py-1 rounded-lg text-[10px] sm:text-xs font-bold leading-none whitespace-nowrap text-primary bg-primary/10 hover:bg-primary/15 transition-colors border border-primary/30"
        >
          <ArrowDownCircle className="h-3.5 w-3.5" />
          <span>Sangria</span>
        </button>
        <button
          onClick={onFechar} disabled={loading}
          title="Fechar caixa"
          aria-label="Fechar caixa"
          className={`${isPdvOnly ? "hidden sm:flex" : "flex"} flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 px-1 sm:px-2 py-1 rounded-lg text-[10px] sm:text-xs font-bold leading-none whitespace-nowrap text-muted-foreground bg-muted hover:bg-muted/80 transition-colors border border-border`}
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Lock className="h-3.5 w-3.5" />}
          <span>Fechar caixa</span>
        </button>
        {isPdvOnly && (
          <SignOutConfirm redirectTo="/portal-parceiro">
            <button
              title="Sair da conta"
              aria-label="Sair"
              className="hidden sm:flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 px-1 sm:px-2 py-1 rounded-lg text-[10px] sm:text-xs font-bold leading-none whitespace-nowrap text-red-600 bg-red-500/8 hover:bg-red-500/15 transition-colors border border-red-500/20"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sair</span>
            </button>
          </SignOutConfirm>
        )}
      </div>
      <SignOutConfirm
        open={signOutOpen}
        onOpenChange={setSignOutOpen}
        hideTrigger
        redirectTo="/portal-parceiro"
      />
    </header>
  );
};