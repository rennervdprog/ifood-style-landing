import { useEffect, useState } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import {
  MANAGER_SESSION_TTL_OPTIONS_MIN,
  formatManagerSessionRemaining,
  managerSessionRemainingMs,
  type ManagerSession,
} from "@/pages/pdv/managerSession";

interface Props {
  session: ManagerSession;
  onLock: () => void;
  onTtlChange: (minutes: number) => void;
}

/**
 * Item 6 — expiração visível da sessão de gerente + "Bloquear agora".
 * Aparece no topo de cada área do backoffice liberada pela sessão
 * (não aparece para o gerente autenticado como operador: ele já está
 * identificado pelo próprio PIN). Branco/laranja da marca, sem âmbar.
 */
export function PdvManagerSessionBanner({ session, onLock, onTtlChange }: Props) {
  const [, setTick] = useState(0);

  // Contagem regressiva de 1 em 1 segundo enquanto a sessão vive.
  useEffect(() => {
    const t = setInterval(() => setTick((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const remaining = managerSessionRemainingMs(session);

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-primary/30 bg-card px-4 py-3">
      <ShieldCheck className="h-5 w-5 text-primary shrink-0" />
      <p className="text-xs font-bold text-foreground flex-1 min-w-[180px]">
        Gerente liberado por {session.authorizedByName}
        <span className="block font-semibold text-muted-foreground">
          Vale para as áreas do gerente e expira em{" "}
          <span className="font-black text-primary">
            {formatManagerSessionRemaining(remaining)}
          </span>
          . Ações críticas (sangria, desconto acima do limite, fechar com
          diferença, mexer em operador) continuam pedindo PIN na hora.
        </span>
      </p>
      <label className="flex items-center gap-1.5 text-xs font-bold text-muted-foreground">
        Tempo
        <select
          aria-label="Tempo da sessão de gerente"
          value={session.ttlMinutes}
          onChange={(e) => onTtlChange(Number(e.target.value))}
          className="h-9 rounded-lg border border-border bg-muted/40 px-2 text-xs font-black text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
        >
          {MANAGER_SESSION_TTL_OPTIONS_MIN.map((min) => (
            <option key={min} value={min}>
              {min} min
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        onClick={onLock}
        className="h-9 px-3 rounded-lg bg-primary text-primary-foreground text-xs font-black flex items-center gap-1.5 active:scale-[0.98] transition-all"
      >
        <Lock className="h-3.5 w-3.5" /> Bloquear agora
      </button>
    </div>
  );
}
