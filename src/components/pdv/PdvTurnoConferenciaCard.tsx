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
  calcPdvTurnoReconciliacao,
  formatPdvDateTime,
} from "./usePdvTurnoResumo";
import { PDV_FRESH_QUERY_OPTIONS, pdvFreshGateAll } from "@/lib/pdvFreshData";
import { closingDispositionLabel } from "@/pages/pdv/fechamentoCego";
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
  valeEmitidoCents,
  valeResgatadoCents,
}: {
  sessionId: string;
  operatorName?: string | null;
  valeEmitidoCents?: number | null;
  valeResgatadoCents?: number | null;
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

  // Item 3: vendas fechadas do turno + parciais de mesas ainda
  // abertas, para o resumo reconciliar sem diferença órfã.
  const reconQuery = useQuery({
    queryKey: ["pdv-conferencia-recon", sessionId],
    queryFn: async () => {
      const [ordersRes, partialsRes] = await Promise.all([
        (supabase as any).from("orders")
          .select("id, subtotal, pdv_discount, total_price, status, metadata")
          .eq("pdv_session_id", sessionId),
        (supabase as any).from("pdv_tab_payments")
          .select("amount")
          .eq("session_id", sessionId)
          .is("voided_at", null)
          .is("order_id", null),
      ]);
      return {
        orders: (ordersRes.data || []) as any[],
        parciaisAbertas: ((partialsRes.data || []) as any[])
          .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0),
      };
    },
    enabled: !!sessionId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });

  // Item 1: conferência só pinta com sessão/movimentos desta abertura —
  // cache de antes da venda/fechamento vira skeleton, não número velho.
  const fresh = pdvFreshGateAll([sessionQuery, movementsQuery, canceledQuery, reconQuery]);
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

              {/* Item 3 (23/12/2026): conta inteira do turno, sem
                  diferença sem linha. Recebido por forma inclui
                  parcial de mesa ainda aberta; faturamento é só
                  venda fechada menos devoluções. */}
              {devolucoesCents != null && reconQuery.data ? (
                (() => {
                  const rec = calcPdvTurnoReconciliacao({
                    orders: reconQuery.data.orders,
                    recebidoPorForma: resumo.totalVendido,
                    parciaisMesasAbertas: reconQuery.data.parciaisAbertas,
                    devolucoesCents,
                    valeEmitidoCents,
                    valeResgatadoCents,
                  });
                  const line = (label: string, value: string, strong = false) => (
                    <div className="flex items-center justify-between text-xs">
                      <span className={strong ? "font-bold text-foreground" : "text-muted-foreground"}>{label}</span>
                      <span className={`tabular-nums text-sm ${strong ? "font-black text-primary" : "font-bold"}`}>{value}</span>
                    </div>
                  );
                  return (
                    <div className="space-y-1.5 border-t border-border/50 pt-1.5">
                      {line("Vendas brutas (fechadas)", formatBRL(rec.vendasBrutas))}
                      {line("Descontos", `−${formatBRL(rec.descontos)}`)}
                      {line("Taxa de serviço", `+${formatBRL(rec.taxaServico)}`)}
                      {line("Total das vendas fechadas", formatBRL(rec.totalVendasFechadas), true)}
                      {line("Devoluções/trocas", `−${formatBRL(rec.devolucoes)}`)}
                      {line("Faturamento líquido", formatBRL(rec.faturamentoLiquido), true)}
                      {line("Vale-crédito emitido (passivo, fora do faturamento)", formatBRL(rec.valeEmitido))}
                      {line("Vale-crédito resgatado (já dentro das vendas)", formatBRL(rec.valeResgatado))}
                      <div className="border-t border-border/50 pt-1.5 space-y-1.5">
                        {line("Recebido por forma de pagamento", formatBRL(rec.recebidoPorForma), true)}
                        {line("= vendas fechadas", formatBRL(rec.totalVendasFechadas))}
                        {line("+ parciais de mesas ainda abertas", formatBRL(rec.parciaisMesasAbertas))}
                        {rec.residualRecebido !== 0 && line(
                          rec.residualRecebido > 0
                            ? "+ outros recebimentos do turno (ex.: parcial de turno anterior)"
                            : "− recebido em turno anterior de venda fechada neste turno",
                          formatBRL(Math.abs(rec.residualRecebido)),
                        )}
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

              {/* Gaveta é só dinheiro físico: Pix/cartão/vale/fiado
                  aparecem nos recebimentos, nunca no esperado. */}
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground pl-5">
                  Dinheiro físico recebido (entra na gaveta)
                </span>
                <span className="font-bold tabular-nums text-sm">
                  {formatBRL(resumo.dinheiro)}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground pl-5">
                  Pix/cartão/vale/fiado (fora da gaveta)
                </span>
                <span className="tabular-nums text-sm text-muted-foreground">
                  {formatBRL(Math.max(0, resumo.totalVendido - resumo.dinheiro))}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <Banknote className="h-3 w-3 text-primary" />
                  Saldo esperado na gaveta
                  <span className="text-muted-foreground">(abertura + dinheiro físico + suprimentos − sangrias − reembolsos em dinheiro)</span>
                </span>
                <span className="font-bold tabular-nums text-sm text-primary">
                  {formatBRL(resumo.saldoEsperado)}
                </span>
              </div>
              {resumo.diff !== null && !resumo.isOk && (
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Diferença explicada: contado {formatBRL(resumo.closing)}{" "}
                  contra esperado {formatBRL(resumo.saldoEsperado)} ={" "}
                  {resumo.diff > 0 ? "sobra" : "falta"} de{" "}
                  {formatBRL(Math.abs(resumo.diff))}. O esperado já
                  desconta sangrias ({formatBRL(resumo.totalSangrias)}),
                  reembolsos em dinheiro (
                  {formatBRL(resumo.totalReembolsosDinheiro)}) e soma
                  suprimentos ({formatBRL(resumo.totalSuprimentos)});
                  Pix/cartão/vale não entram na gaveta.
                </p>
              )}

              {!isOpen && (
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">Valor contado no fechamento</span>
                  <span className="font-bold tabular-nums text-sm">{formatBRL(resumo.closing)}</span>
                </div>
              )}
              {/* Correção pós-teste PR 3: Z em tela mostra destino e
                  justificativa sempre que houve divergência. */}
              {!isOpen && resumo.diff !== null && !resumo.isOk && (
                <>
                  {closingDispositionLabel(session?.closing_disposition) && (
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">Destino da diferença</span>
                      <span className="font-bold text-sm">
                        {closingDispositionLabel(session?.closing_disposition)}
                      </span>
                    </div>
                  )}
                  {session?.closing_justification && (
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <span className="text-muted-foreground shrink-0">Justificativa</span>
                      <span className="font-bold text-sm text-right">
                        {session.closing_justification}
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
