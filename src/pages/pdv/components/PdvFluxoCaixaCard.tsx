import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowDownLeft, ArrowUpRight, Wallet } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { startOfMonth, endOfMonth } from "date-fns";
import QueryErrorState from "@/components/QueryErrorState";

/**
 * Fluxo de caixa — PDV (mês corrente).
 * Entradas = vendas do balcão + suprimentos · Saídas = sangrias.
 * Fonte: pdv_movements por tipo (movimentos do PDV, não transações
 * financeiras), com a venda cruzada com orders.status — só conta o
 * pedido `finalizado` do balcão (mesma base do Recebido,
 * `PdvRecebidoMesCard`). Venda cancelada fica fora do fluxo; movimento
 * `cancellation` não é somado.
 */
export default function PdvFluxoCaixaCard({ storeId }: { storeId: string }) {
  const { data, isLoading, isSuccess, refetch } = useQuery({
    queryKey: ["pdv-financeiro-fluxo-mes", storeId],
    queryFn: async () => {
      const start = startOfMonth(new Date()).toISOString();
      const end = endOfMonth(new Date()).toISOString();
      // D3 (2026-12-04): o fluxo somava todo movimento `sale` e ainda
      // somava `cancellation` como venda — mês com R$ 100 válida +
      // R$ 80 cancelada mostrava R$ 180, enquanto o Recebido (mesma aba)
      // mostrava R$ 100. A causa real: o movimento `sale` do pedido
      // cancelado continua em pdv_movements (nenhum código do repo cria
      // movimento `cancellation` — D2), então somar por tipo não basta.
      // A correção usa a mesma base do Recebido (`PdvRecebidoMesCard`):
      // cruza o movimento com `orders.status` e só conta a venda quando
      // o pedido segue `finalizado` no balcão. `cancellation` sai da
      // consulta e da soma: a venda cancelada já fica fora pelo status
      // do pedido. Sangria/suprimento não têm pedido e entram direto.
      // Nada aqui toca nos cálculos da taxa Pix (item 22, decisões pendentes).
      const { data, error } = await (supabase.from("pdv_movements" as any) as any)
        .select("amount, type, orders(status, order_source)")
        .eq("store_id", storeId)
        .in("type", ["sale", "sangria", "suprimento"])
        .gte("created_at", start)
        .lte("created_at", end);
      if (error) throw error;
      let vendas = 0;
      let sangrias = 0;
      let suprimentos = 0;
      const rows = (data ?? []) as any[];
      rows.forEach((m) => {
        const v = Number(m.amount ?? 0);
        if (m.type === "sale") {
          const order = m.orders as { status?: string; order_source?: string } | null;
          if (order?.status !== "finalizado" || order?.order_source !== "pdv") return;
          vendas += v;
        } else if (m.type === "sangria") sangrias += v;
        else if (m.type === "suprimento") suprimentos += v;
      });
      const entradas = vendas + suprimentos;
      const saidas = sangrias;
      return { vendas, sangrias, suprimentos, entradas, saidas, saldo: entradas - saidas };
    },
  });

  return (
    <Card className="rounded-none border-0 border-l-4 border-l-primary bg-card shadow-none">
      <CardContent className="space-y-2 px-4 pb-4 pt-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs uppercase tracking-widest font-semibold text-muted-foreground">
              Fluxo de caixa — PDV
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Movimentos do PDV no mês: vendas, sangrias e suprimentos
            </p>
          </div>
          <Wallet className="h-4 w-4 text-primary" />
        </div>
        {isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-9 w-40" />
            <Skeleton className="h-3.5 w-56" />
          </div>
        ) : isSuccess ? (
          <>
            <div className="flex items-baseline gap-2">
              <span className="text-xs text-muted-foreground">Saldo do mês</span>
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
                  Entradas
                  <span className="text-muted-foreground">(vendas + suprimentos)</span>
                </span>
                <span className="font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                  {formatBRL(data?.entradas ?? 0)}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <ArrowUpRight className="h-3 w-3 text-red-500" />
                  Saídas
                  <span className="text-muted-foreground">(sangrias)</span>
                </span>
                <span className="font-bold tabular-nums text-red-500">
                  {formatBRL(data?.saidas ?? 0)}
                </span>
              </div>
            </div>
          </>
        ) : (
          <QueryErrorState
            title="Não foi possível carregar o fluxo de caixa"
            onRetry={() => refetch()}
          />
        )}
      </CardContent>
    </Card>
  );
}
