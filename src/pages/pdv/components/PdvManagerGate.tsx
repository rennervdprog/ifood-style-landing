import { useEffect, useState, type ReactNode } from "react";
import { ShieldCheck } from "lucide-react";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import type { PdvOperator } from "@/hooks/usePdvOperator";
import {
  canAccessArea,
  isGrantValid,
  pdvProfileOf,
  MANAGER_GRANT_TTL_MS,
  type ManagerGrant,
  type PdvArea,
} from "@/pages/pdv/permissions";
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

const grantKey = (storeId: string, area: PdvArea) =>
  `pdv:manager-grant:${storeId}:${area}`;

function readGrant(storeId: string, area: PdvArea): ManagerGrant | null {
  try {
    const raw = sessionStorage.getItem(grantKey(storeId, area));
    return raw ? (JSON.parse(raw) as ManagerGrant) : null;
  } catch {
    return null;
  }
}

/**
 * Item 1 — portão do backoffice. Operador comum (e terminal sem
 * operador selecionado) NÃO vê a área: o conteúdo nem é renderizado
 * (nenhuma query sensível dispara) até um gerente digitar o PIN.
 * Gerente autenticado por PIN passa direto. A liberação vale 5 min,
 * só nesta área e só enquanto o mesmo operador estiver ativo.
 */
export function PdvManagerGate({ storeId, area, title, operator, children }: Props) {
  const profile = pdvProfileOf(operator);
  const [grant, setGrant] = useState<ManagerGrant | null>(() =>
    readGrant(storeId, area),
  );
  const [showGate, setShowGate] = useState(true);
  const [, setTick] = useState(0);

  // Revalida a expiração da liberação sem precisar remontar a aba.
  useEffect(() => {
    if (!grant) return;
    const ms = grant.until - Date.now();
    if (ms <= 0) return;
    const t = setTimeout(() => setTick((v) => v + 1), ms + 50);
    return () => clearTimeout(t);
  }, [grant]);

  if (canAccessArea(profile, area)) return <>{children}</>;
  if (isGrantValid(grant, area, operator?.id ?? null)) return <>{children}</>;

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
          const g: ManagerGrant = {
            area,
            operatorId: operator?.id ?? null,
            authorizedById: mgr.id,
            authorizedByName: mgr.name,
            until: Date.now() + MANAGER_GRANT_TTL_MS,
          };
          try {
            sessionStorage.setItem(grantKey(storeId, area), JSON.stringify(g));
          } catch {}
          setGrant(g);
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
