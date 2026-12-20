import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { count as outboxCount } from "@/pages/pdv/state/pdvOutbox";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Estados visuais do dado fresco (item 1, 19/12/2026): enquanto a tela
 * não confirmou o dado desta abertura, skeleton no lugar dos números;
 * com dado na tela e refetch rodando, aviso discreto "Atualizando…"
 * para o valor antigo nunca parecer definitivo sem aviso.
 * A decisão de quando mostrar cada um vive em `@/lib/pdvFreshData`.
 */

export function PdvUpdatingBadge({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <span
      className="inline-flex items-center gap-1 text-xs font-bold text-primary"
      role="status"
      aria-live="polite"
    >
      <Loader2 className="h-3 w-3 animate-spin" />
      Atualizando…
    </span>
  );
}

/** Skeleton de valores de um card/tela enquanto o dado fresco não chega. */
export function PdvFreshSkeleton({
  lines = 2,
  label = "Carregando valores atualizados…",
}: {
  lines?: number;
  label?: string;
}) {
  return (
    <div className="space-y-2" role="status" aria-label={label}>
      <Skeleton className="h-9 w-40 max-w-full" />
      {Array.from({ length: Math.max(0, lines - 1) }).map((_, i) => (
        <Skeleton key={i} className="h-3.5 w-56 max-w-full" />
      ))}
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

/**
 * Aviso de venda na fila offline: ela ainda não está no banco, então
 * Relatórios/Financeiro/Estoque não a incluem. Sem este aviso, o
 * valor da tela pareceria completo sendo que falta a venda da fila —
 * é o mesmo defeito do dado velho, só que do lado offline.
 */
export function PdvPendingSyncNotice({ storeId }: { storeId: string }) {
  const [pending, setPending] = useState(() =>
    storeId ? outboxCount(storeId) : 0,
  );
  useEffect(() => {
    if (!storeId) return;
    const refresh = () => setPending(outboxCount(storeId));
    refresh();
    window.addEventListener("pdv-outbox-changed", refresh);
    const timer = window.setInterval(refresh, 15_000);
    return () => {
      window.removeEventListener("pdv-outbox-changed", refresh);
      window.clearInterval(timer);
    };
  }, [storeId]);
  if (pending <= 0) return null;
  return (
    <p
      className="rounded-none border-0 border-l-4 border-l-primary bg-card px-4 py-3 text-xs font-bold text-foreground"
      role="status"
    >
      {pending === 1
        ? "1 venda na fila offline ainda não entrou nestes valores — ela entra sozinha quando a internet voltar."
        : `${pending} vendas na fila offline ainda não entraram nestes valores — elas entram sozinhas quando a internet voltar.`}
    </p>
  );
}
