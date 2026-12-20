import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowDownLeft, ArrowUpRight, Wallet } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import QueryErrorState from "@/components/QueryErrorState";
import { usePdvSaldoMes } from "@/pages/pdv/components/usePdvSaldoMes";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { startOfMonth, endOfMonth } from "date-fns";
import { calcPdvLucro } from "@/lib/pdvReconciliacao";
import { PDV_FRESH_QUERY_OPTIONS, pdvFreshGateAll } from "@/lib/pdvFreshData";
import { PdvUpdatingBadge } from "@/components/pdv/PdvFreshState";

/**
 * Resultado do mês (mês corrente).
 * Entradas = vendas do balcão + suprimentos · Saídas = sangrias.
 * A conta e a fonte (pdv_movements cruzado com orders.status, venda
 * cancelada fora — D3) vivem em usePdvSaldoMes, compartilhadas com o
 * card "Em gaveta agora" para o saldo do mês ser um número só.
 * Saldo do mês não é o dinheiro da gaveta (esse é do turno aberto).
 */
export default function PdvFluxoCaixaCard({ storeId }: { storeId: string }) {
  const saldoQuery = usePdvSaldoMes(storeId);
  const { data, isSuccess, refetch } = saldoQuery;
  // Custo da mercadoria vendida no mês (product_costs). Sem custo
  // cadastrado, o item fica fora do lucro e entra no aviso — nunca
  // inventa margem.
  const lucroQuery = useQuery({
    queryKey: ["pdv-financeiro-lucro-mes", storeId],
    queryFn: async () => {
      const start = startOfMonth(new Date()).toISOString();
      const end = endOfMonth(new Date()).toISOString();
      const [{ data: orders }, { data: costs }] = await Promise.all([
        (supabase.from("orders" as any) as any)
          .select("id, subtotal, pdv_discount, total_price, order_items(product_id, quantity, unit_price, metadata)")
          .eq("store_id", storeId).eq("order_source", "pdv").eq("status", "finalizado")
          .gte("created_at", start).lte("created_at", end),
        (supabase.from("product_costs" as any) as any)
          .select("product_id, cost_price").eq("store_id", storeId),
      ]);
      const costMap = new Map<string, number>((costs || []).map((c: any) => [c.product_id, Number(c.cost_price)]));
      // Item 5 (19/12): lucro abatendo o desconto (rateado por item),
      // custo de produto por peso por kg, sem custo fora com aviso —
      // mesma conta dos Relatórios (calcPdvLucro).
      const lucro = calcPdvLucro(orders || [], costMap);
      return {
        custo: lucro.totalCost,
        lucroBruto: lucro.grossProfit,
        receitaComCusto: lucro.revenueWithCost,
        semCusto: lucro.qtyWithoutCost,
      };
    },
    enabled: !!storeId,
    ...PDV_FRESH_QUERY_OPTIONS,
    refetchInterval: 30_000,
  });
  const lucro = lucroQuery.data;
  // Item 1: resultado e lucro só pintam com dado desta abertura; o
  // lucro antigo também não aparece enquanto o novo não chega.
  const fresh = pdvFreshGateAll([saldoQuery, lucroQuery]);
  const isLoading = fresh.showSkeleton;

  return (
    <Card className="rounded-none border-0 border-l-4 border-l-primary bg-card shadow-none">
      <CardContent className="space-y-2 px-4 pb-4 pt-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs uppercase tracking-widest font-semibold text-muted-foreground">
              Resultado do mês
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Recebido em vendas no balcão. Troco, sangria e suprimento não entram aqui.
            </p>
          </div>
          <span className="flex items-center gap-2">
            <PdvUpdatingBadge show={fresh.showUpdating} />
            <Wallet className="h-4 w-4 text-primary" />
          </span>
        </div>
        {isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-9 w-40" />
            <Skeleton className="h-3.5 w-56" />
          </div>
        ) : isSuccess ? (
          <>
            <div className="flex items-baseline gap-2">
              <span className="text-xs text-muted-foreground">Recebido em vendas</span>
              <span
                className={`text-3xl font-black tabular-nums ${
                  (data?.saldo ?? 0) >= 0
                    ? "text-foreground"
                    : "text-red-500"
                }`}
              >
                {formatBRL(data?.saldo ?? 0)}
              </span>
            </div>
            <div className="pt-1 space-y-1.5 border-t border-border/50">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <ArrowDownLeft className="h-3 w-3 text-emerald-500" />
                  Vendas do mês
                </span>
                <span className="font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                  {formatBRL(data?.entradas ?? 0)}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <ArrowUpRight className="h-3 w-3 text-red-500" />
                  Sangrias (gaveta, não é despesa)
                </span>
                <span className="font-bold tabular-nums text-red-500">
                  {formatBRL(data?.sangrias ?? 0)}
                </span>
              </div>
            </div>
            {lucro && (
              <div className="pt-1 space-y-1.5 border-t border-border/50">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">Custo da mercadoria vendida</span>
                  <span className="font-bold tabular-nums">{formatBRL(lucro.custo)}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">Lucro bruto (já abatido o desconto)</span>
                  <span className="font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                    {formatBRL(lucro.lucroBruto)}
                    {lucro.receitaComCusto > 0 ? ` (${Math.round((lucro.lucroBruto / lucro.receitaComCusto) * 100)}%)` : ""}
                  </span>
                </div>
                {lucro.semCusto > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {lucro.semCusto} item(ns) vendido(s) sem custo cadastrado — fora do lucro.
                  </p>
                )}
              </div>
            )}
          </>
        ) : (
          <QueryErrorState
            title="Não foi possível carregar o resultado do mês"
            onRetry={() => refetch()}
          />
        )}
      </CardContent>
    </Card>
  );
}
