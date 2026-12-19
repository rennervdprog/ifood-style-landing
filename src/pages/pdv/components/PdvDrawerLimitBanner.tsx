import { AlertTriangle, ArrowDownCircle, KeyRound } from "lucide-react";
import type { DrawerLimitState } from "@/pages/pdv/state/pdvDrawerLimit";

interface Props {
  state: DrawerLimitState;
  /** Gerente já liberou o dinheiro neste episódio (bloqueio suspenso). */
  managerReleased: boolean;
  onSangria: () => void;
  onManagerRelease: () => void;
}

/**
 * Item 7 — alerta de teto de gaveta.
 * Faixa NO FLUXO da tela (shrink-0, empurra o conteúdo): nunca overlay,
 * para não cobrir busca/carrinho/finalizar no mobile. Sem valores: o
 * operador comum não vê o esperado da gaveta (fechamento cego).
 * Branco/laranja da marca, sem âmbar/amarelo.
 */
export function PdvDrawerLimitBanner({
  state,
  managerReleased,
  onSangria,
  onManagerRelease,
}: Props) {
  if (state !== "alerta" && state !== "bloqueio") return null;
  const blocked = state === "bloqueio" && !managerReleased;

  return (
    <div
      role="alert"
      className="shrink-0 border-b border-border border-l-4 border-l-primary bg-card px-3 py-2.5"
    >
      <div className="flex items-center gap-2.5">
        <AlertTriangle className="h-5 w-5 shrink-0 text-primary" />
        <p className="min-w-0 flex-1 text-sm font-black leading-snug text-foreground">
          {blocked
            ? "Gaveta acima do limite: venda em dinheiro bloqueada. Faça sangria ou peça a liberação do gerente. Pix e cartão continuam."
            : state === "bloqueio"
              ? "Gaveta acima do limite, faça sangria. O gerente liberou a venda em dinheiro por enquanto."
              : "Gaveta acima do limite, faça sangria."}
        </p>
      </div>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={onSangria}
          className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary text-sm font-black text-primary-foreground transition-opacity hover:opacity-90"
        >
          <ArrowDownCircle className="h-4 w-4" />
          Fazer sangria
        </button>
        {blocked && (
          <button
            type="button"
            onClick={onManagerRelease}
            className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-border bg-card text-sm font-black text-foreground transition-colors hover:bg-muted/50"
          >
            <KeyRound className="h-4 w-4 text-primary" />
            Liberar com PIN do gerente
          </button>
        )}
      </div>
    </div>
  );
}
