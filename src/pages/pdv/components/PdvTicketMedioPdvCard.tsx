import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Receipt } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { startOfMonth, endOfMonth } from "date-fns";
import QueryErrorState from "@/components/QueryErrorState";
import { PDV_FRESH_QUERY_OPTIONS, pdvFreshGate } from "@/lib/pdvFreshData";
import { PdvUpdatingBadge } from "@/components/pdv/PdvFreshState";
import { plural } from "@/lib/plural";

/**
 * Valor médio por venda — mês corrente, só vendas do balcão.
 */
export default function PdvTicketMedioPdvCard({ storeId }: { storeId: string }) {
  const query = useQuery({
    queryKey: ["pdv-financeiro-ticket-mes", storeId],
    queryFn: async () => {
      const start = startOfMonth(new Date()).toISOString();
      const end = endOfMonth(new Date()).toISOString();
      const { data, error } = await supabase
        .from("orders")
        .select("total_price")
        .eq("store_id", storeId)
        .eq("order_source", "pdv")
        .eq("status", "finalizado")
        .gte("created_at", start)
        .lte("created_at", end);
      if (error) throw error;
      const orders = data ?? [];
      const total = orders.reduce((s, o) => s + Number(o.total_price ?? 0), 0);
      return { avg: orders.length > 0 ? total / orders.length : 0, count: orders.length };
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
            Valor médio por venda
          </div>
          <span className="flex items-center gap-2">
            <PdvUpdatingBadge show={fresh.showUpdating} />

            <Receipt className="h-4 w-4 text-primary" />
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
              {formatBRL(data?.avg ?? 0)}
            </div>
            <div className="text-xs text-muted-foreground">
              por venda no balcão · {plural(data?.count ?? 0, "venda no mês", "vendas no mês")}
            </div>
          </>
        ) : (
          <QueryErrorState
            title="Não foi possível carregar o valor médio por venda"
            onRetry={() => refetch()}
          />
        )}
      </CardContent>
    </Card>
  );
}
