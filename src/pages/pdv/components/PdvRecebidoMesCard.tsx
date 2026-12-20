import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ShoppingBag } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { paymentMethodLabel } from "@/lib/orderLabels";
import { startOfMonth, endOfMonth } from "date-fns";
import QueryErrorState from "@/components/QueryErrorState";
import { PDV_FRESH_QUERY_OPTIONS, pdvFreshGate } from "@/lib/pdvFreshData";
import { PdvUpdatingBadge } from "@/components/pdv/PdvFreshState";
import { plural } from "@/lib/plural";
import { byPaymentFromOrders } from "@/lib/pdvReconciliacao";

/**
 * Recebido no mês (bruto) — soma das vendas do balcão no mês corrente.
 * Nativo do PDV: usa orders com order_source='pdv' (não inclui delivery),
 * ao contrário do RecebidoNoMesCard do dashboard, que conta só delivery.
 */
export default function PdvRecebidoMesCard({ storeId }: { storeId: string }) {
  const query = useQuery({
    queryKey: ["pdv-financeiro-recebido-mes", storeId],
    queryFn: async () => {
      const start = startOfMonth(new Date()).toISOString();
      const end = endOfMonth(new Date()).toISOString();
      const { data, error } = await supabase
        .from("orders")
        .select("total_price, payment_method, payments")
        .eq("store_id", storeId)
        .eq("order_source", "pdv")
        .eq("status", "finalizado")
        .gte("created_at", start)
        .lte("created_at", end);
      if (error) throw error;
      const orders = data ?? [];
      const total = orders.reduce((s, o) => s + Number(o.total_price ?? 0), 0);
      // Item 5 (19/12): detalhamento COMPLETO por forma, somando
      // exatamente o total — antes só os 3 maiores métodos apareciam
      // e o débito de R$ 10 sumia da soma. Pernas da venda dividida
      // entram repartidas (byPaymentFromOrders), igual aos Relatórios.
      const byPayment = byPaymentFromOrders(orders as any[]);
      const top = Object.entries(byPayment).sort((a, b) => b[1] - a[1]);
      return { total, count: orders.length, top };
    },
    ...PDV_FRESH_QUERY_OPTIONS,
    refetchInterval: 30_000,
  });
  const { data, isSuccess, refetch } = query;
  // Item 1: skeleton até o dado desta abertura; refetch posterior avisa.
  const fresh = pdvFreshGate(query);
  const isLoading = fresh.showSkeleton;

  return (
    <Card className="rounded-none border-0 border-l-4 border-l-primary bg-card shadow-none">
      <CardContent className="space-y-2 px-4 pb-4 pt-4">
        <div className="flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest font-semibold text-muted-foreground">
            Recebido no mês (bruto)
          </div>
          <span className="flex items-center gap-2">
            <PdvUpdatingBadge show={fresh.showUpdating} />

            <ShoppingBag className="h-4 w-4 text-primary" />
          </span>
        </div>
        {isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-9 w-40" />
            <Skeleton className="h-3.5 w-56" />
          </div>
        ) : isSuccess ? (
          <>
            <div className="text-3xl font-black tabular-nums text-foreground">
              {formatBRL(data?.total ?? 0)}
            </div>
            <div className="text-xs text-muted-foreground">
              {plural(data?.count ?? 0, "venda no balcão", "vendas no balcão")} · valores brutos
            </div>
            {(data?.top?.length ?? 0) > 0 && (
              <div className="pt-1 space-y-1 border-t border-border/50">
                {data.top.map(([method, value]) => (
                  <div key={method} className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">
                      {paymentMethodLabel(method)}
                    </span>
                    <span className="font-bold tabular-nums text-foreground">
                      {formatBRL(value)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <QueryErrorState
            title="Não foi possível carregar o recebido do mês"
            onRetry={() => refetch()}
          />
        )}
      </CardContent>
    </Card>
  );
}
