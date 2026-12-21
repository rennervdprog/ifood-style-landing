import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Scale, ArrowDownLeft, ArrowUpRight, Wallet, Banknote, CheckCircle2 } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import QueryErrorState from "@/components/QueryErrorState";
import {
  usePdvSession,
  usePdvSessionMovements,
  calcPdvTurnoResumo,
  calcPdvTurnoFaturamento,
  formatPdvDateTime,
} from "./usePdvTurnoResumo";
import { PDV_FRESH_QUERY_OPTIONS, pdvFreshGateAll } from "@/lib/pdvFreshData";
import { PdvUpdatingBadge } from "@/components/pdv/PdvFreshState";

const PAYMENT_LABELS: Record<string, string> = {
  dinheiro: "Dinheiro",
  maquininha_credito: "Crédito",
  cartao_credito: "Crédito",
  maquininha_debito: "Débito",
  cartao_debito: "Débito",
  maquininha_pix: "Pix manual",
  pix_manual: "Pix manual",
  pix_machine: "Pix manual",
  vale_credito: "Vale-crédito",
  fiado: "Fiado",
};

/**
 * Conferência de caixa de um turno (drill-down do relatório).
 * Cabeçalho do turno + abertura, vendas por pagamento, suprimentos,
 * sangrias, saldo esperado, valor contado e diferença.
 */
export default function PdvTurnoConferenciaCard({
  sessionId,
  operatorName,
  devolucoesCents,
}: {
  sessionId: string;
  operatorName?: string | null;
  /**
   * Devoluções/trocas do turno em centavos (returns_cents da RPC do
   * fechamento). null/undefined = não carregado: o card não afirma
   * faturamento líquido sem deduzir.
   */
  devolucoesCents?: number | null;
}) {
  const queryClient = useQueryClient();
  const sessionQuery = usePdvSession(sessionId);
  const movementsQuery = usePdvSessionMovements(sessionId);
  const { data: session, isError: sessE, refetch: refetchSess } = sessionQuery;
  const { isError: movE, refetch: refetchMov } = movementsQuery;
  const movements = movementsQuery.data ?? [];

  // Ids de pedidos cancelados da sessão — vendas canceladas continuam com
  // type='sale' no movimento e precisam ser excluídas dos totais.
  const orderIds = useMemo(
    () => movements.filter((m: any) => m.order_id).map((m: any) => m.order_id),
    [movements]
  );
  const canceledQuery = useQuery({
    queryKey: ["pdv-conferencia-canceled", sessionId, orderIds.slice().sort().join(",")],
    queryFn: async () => {
      if (!orderIds.length) return new Set<string>();
      const { data } = await (supabase as any)
        .from("orders")
        .select("id")
        .in("id", orderIds)
        .eq("status", "cancelado");
      return new Set<string>((data || []).map((o: any) => o.id));
    },
    enabled: !!sessionId && orderIds.length > 0,
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const canceledOrderIds = canceledQuery.data;

  // Item 1: conferência só pinta com sessão/movimentos desta abertura —
  // cache de antes da venda/fechamento vira skeleton, não número velho.
  const fresh = pdvFreshGateAll([sessionQuery, movementsQuery, canceledQuery]);
  const isLoading = fresh.showSkeleton;
  const isError = sessE || movE;
  const refetch = () => {
    refetchSess();
    refetchMov();
  };

  const resumo = !isLoading && !isError && session ? calcPdvTurnoResumo(session, movements, canceledOrderIds ?? null) : null;
  const isOpen = session?.status === "open";
  const payEntries = resumo ? Object.entries(resumo.byPayment).sort((a, b) => b[1] - a[1]) : [];

  return (
    <Card className="rounded-none border-0 border-l-4 border-l-primary bg-card shadow-none">
      <CardContent className="space-y-2 px-4 pb-4 pt-4">
        <div className="flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest font-semibold text-muted-foreground">
            Relatório do turno
          </div>
          <span className="flex items-center gap-2">
            <PdvUpdatingBadge show={fresh.showUpdating} />
            <Scale className="h-4 w-4 text-primary" />
          </span>
        </div>

        {isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-9 w-40" />
            <Skeleton className="h-3.5 w-56" />
            <Skeleton className="h-3.5 w-48" />
          </div>
        ) : isError || !resumo || !session ? (
          <QueryErrorState
            title="Não foi possível carregar a conferência do turno"
            onRetry={() => {
              refetch();
              queryClient.invalidateQueries({ queryKey: ["pdv-session", sessionId] });
              queryClient.invalidateQueries({ queryKey: ["pdv-session-mov", sessionId] });
            }}
          />
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {operatorName || "Operador"} · {formatPdvDateTime(session.opened_at)}
              {" → "}
              {isOpen ? "agora" : formatPdvDateTime(session.closed_at)}{" "}
              <span
                className={`text-xs font-black px-1.5 py-0.5 rounded-full ml-1 ${
                  isOpen ? "bg-emerald-500/10 text-emerald-600" : "bg-muted/60 text-muted-foreground"
                }`}
              >
                {isOpen ? "● Aberto" : "Fechado"}
              </span>
            </p>

            <div className="flex items-baseline gap-2 flex-wrap">
              <span className="text-xs text-muted-foreground">
                {resumo.diff !== null ? "Diferença" : "Saldo esperado"}
              </span>
              {resumo.diff !== null ? (
                <span
                  className={`text-3xl font-black tabular-nums ${
                    resumo.isOk
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-red-500"
                  }`}
                >
                  {resumo.isOk
                    ? (<span className="inline-flex items-center gap-2"><CheckCircle2 className="h-7 w-7" />Conferido {formatBRL(0)}</span>)
                    : resumo.diff > 0
                      ? `Divergência — sobra +${formatBRL(resumo.diff)}`
                      : `Divergência — falta −${formatBRL(Math.abs(resumo.diff))}`}
                </span>
              ) : (
                <span className="text-3xl font-black tabular-nums text-primary">
                  {formatBRL(resumo.saldoEsperado)}
                </span>
              )}
            </div>

            <div className="pt-1 space-y-1.5 border-t border-border/50">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <Wallet className="h-3 w-3 text-muted-foreground" />
                  Troco inicial
                </span>
                <span className="font-bold tabular-nums text-sm">{formatBRL(resumo.opening)}</span>
              </div>

              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <ArrowDownLeft className="h-3 w-3 text-emerald-500" />
                  Vendas
                  <span className="text-muted-foreground">
                    ({resumo.salesCount} venda{resumo.salesCount !== 1 ? "s" : ""})
                  </span>
                </span>
                <span className="font-bold tabular-nums text-sm text-emerald-600 dark:text-emerald-400">
                  +{formatBRL(resumo.totalVendido)}
                </span>
              </div>
              {payEntries.map(([method, value]) => (
                <div key={method} className="flex items-center justify-between text-xs pl-5">
                  <span className="text-muted-foreground">{PAYMENT_LABELS[method] || method}</span>
                  <span className="tabular-nums text-sm text-muted-foreground">{formatBRL(value)}</span>
                </div>
              ))}

              {/* Item 5 (limpeza boutique): faturamento do turno com
                  devolução deduzida, bruto/devolução/líquido
                  separados. Não mexe no saldo esperado abaixo:
                  devolução em vale não é dinheiro da gaveta. */}
              {devolucoesCents != null ? (
                (() => {
                  const fat = calcPdvTurnoFaturamento(
                    resumo.totalVendido,
                    devolucoesCents,
                  );
                  return (
                    <div className="space-y-1.5 border-t border-border/50 pt-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">Faturamento bruto</span>
                        <span className="font-bold tabular-nums text-sm">{formatBRL(fat.bruto)}</span>
                      </div>
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">Devoluções/trocas</span>
                        <span className="font-bold tabular-nums text-sm text-red-500">
                          −{formatBRL(fat.devolucoes)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-foreground">Faturamento líquido</span>
                        <span className="font-black tabular-nums text-sm text-primary">
                          {formatBRL(fat.liquido)}
                        </span>
                      </div>
                    </div>
                  );
                })()
              ) : (
                <p className="text-xs text-muted-foreground border-t border-border/50 pt-1.5">
                  Devoluções do turno não carregadas — faturamento
                  líquido não exibido sem deduzir.
                </p>
              )}

              {resumo.totalReembolsosDinheiro !== 0 && (
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <ArrowUpRight className="h-3 w-3 text-red-500" />
                    Reembolsos em dinheiro
                  </span>
                  <span className="font-bold tabular-nums text-sm text-red-500">
                    −{formatBRL(resumo.totalReembolsosDinheiro)}
                  </span>
                </div>
              )}

              {resumo.totalSuprimentos > 0 && (
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <ArrowDownLeft className="h-3 w-3 text-blue-500" />
                    Suprimentos
                  </span>
                  <span className="font-bold tabular-nums text-sm text-blue-600 dark:text-blue-400">
                    +{formatBRL(resumo.totalSuprimentos)}
                  </span>
                </div>
              )}

              {resumo.totalSangrias > 0 && (
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <ArrowUpRight className="h-3 w-3 text-red-500" />
                    Sangrias
                  </span>
                  <span className="font-bold tabular-nums text-sm text-red-500">
                    −{formatBRL(resumo.totalSangrias)}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <Banknote className="h-3 w-3 text-primary" />
                  Saldo esperado
                  <span className="text-muted-foreground">(abertura + dinheiro + suprimentos − sangrias − reembolsos em dinheiro)</span>
                </span>
                <span className="font-bold tabular-nums text-sm text-primary">
                  {formatBRL(resumo.saldoEsperado)}
                </span>
              </div>

              {!isOpen && (
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">Valor contado no fechamento</span>
                  <span className="font-bold tabular-nums text-sm">{formatBRL(resumo.closing)}</span>
                </div>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
