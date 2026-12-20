import { useState, type ReactNode } from "react";
import { ShieldCheck } from "lucide-react";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import type { PdvOperator } from "@/hooks/usePdvOperator";
import {
  canAccessArea,
  pdvProfileOf,
  type PdvArea,
} from "@/pages/pdv/permissions";
import { useManagerSession } from "@/pages/pdv/managerSession";
import { PdvManagerSessionBanner } from "@/pages/pdv/components/PdvManagerSessionBanner";
import { logPdvAuditEvent } from "@/pages/pdv/auditLog";

interface Props {
  storeId: string;
  area: PdvArea;
  /** Nome da área para a tela de bloqueio (ex.: "Financeiro"). */
  title: string;
  /** Operador selecionado por PIN (null = ninguém selecionado). */
  operator: PdvOperator | null;
  children: ReactNode;
}

/**
 * Item 1 — portão do backoffice. Operador comum (e terminal sem
 * operador selecionado) NÃO vê a área: o conteúdo nem é renderizado
 * (nenhuma query sensível dispara) até um gerente digitar o PIN.
 * Gerente autenticado por PIN passa direto.
 *
 * Item 6 — o PIN abre uma sessão curta de gerente da loja inteira
 * (padrão 5 min, configurável no banner): navegar entre Financeiro,
 * Relatórios, Estoque, Operadores, Auditoria etc. dentro da janela
 * não pede PIN de novo. Expirar ou "Bloquear agora" volta a pedir.
 * Ações críticas dentro das áreas continuam pedindo PIN na hora —
 * a sessão só cobre a navegação (ver managerSession.ts).
 */
export function PdvManagerGate({ storeId, area, title, operator, children }: Props) {
  const profile = pdvProfileOf(operator);
  const { session, valid, start, lock, setTtlMinutes } = useManagerSession(
    storeId,
    operator?.id ?? null,
  );
  const [showGate, setShowGate] = useState(true);

  if (canAccessArea(profile, area)) return <>{children}</>;
  if (valid && session) {
    return (
      <>
        <div className="px-4 pt-4 max-w-2xl mx-auto w-full">
          <PdvManagerSessionBanner
            session={session}
            onLock={lock}
            onTtlChange={setTtlMinutes}
          />
        </div>
        {children}
      </>
    );
  }

  return (
    <>
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="text-center space-y-3 max-w-xs">
          <div className="w-14 h-14 rounded-2xl bg-primary/10 flex items-center justify-center mx-auto">
            <ShieldCheck className="h-7 w-7 text-primary" />
          </div>
          <p className="text-sm font-black">{title} — área do gerente</p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {operator
              ? "Operador comum não acessa esta área. Um gerente precisa autorizar com o PIN."
              : "Selecione um operador ou autorize com o PIN de um gerente para abrir esta área."}
          </p>
          <button
            onClick={() => setShowGate(true)}
            className="h-11 px-6 bg-primary text-primary-foreground rounded-xl text-sm font-black"
          >
            Autorizar com PIN do gerente
          </button>
        </div>
      </div>
      <PdvOperatorLoginDialog
        open={showGate}
        storeId={storeId}
        requiredRole="gerente"
        title={`Gerente: abrir ${title}`}
        onClose={() => setShowGate(false)}
        onLogin={(mgr) => {
          start({ id: mgr.id, name: mgr.name });
          setShowGate(false);
          void logPdvAuditEvent({
            storeId,
            eventType: "backoffice_liberado",
            operatorId: operator?.id ?? null,
            operatorName: operator?.name ?? null,
            authorizedById: mgr.id,
            authorizedByName: mgr.name,
            detail: `Área liberada: ${title}`,
          });
        }}
      />
    </>
  );
}
