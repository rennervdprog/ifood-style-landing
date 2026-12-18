import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowDownLeft, ArrowUpRight, Wallet } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import QueryErrorState from "@/components/QueryErrorState";
import { usePdvSaldoMes } from "@/pages/pdv/components/usePdvSaldoMes";

/**
 * Fluxo de caixa — PDV (mês corrente).
 * Entradas = vendas do balcão + suprimentos · Saídas = sangrias.
 * A conta e a fonte (pdv_movements cruzado com orders.status, venda
 * cancelada fora — D3) vivem em usePdvSaldoMes, compartilhadas com o
 * card "Em gaveta agora" para o saldo do mês ser um número só.
 * Saldo do mês não é o dinheiro da gaveta (esse é do turno aberto).
 */
export default function PdvFluxoCaixaCard({ storeId }: { storeId: string }) {
  const { data, isLoading, isSuccess, refetch } = usePdvSaldoMes(storeId);

  return (
    <Card className="rounded-none border-0 border-l-4 border-l-primary bg-card shadow-none">
      <CardContent className="space-y-2 px-4 pb-4 pt-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs uppercase tracking-widest font-semibold text-muted-foreground">
              Fluxo de caixa — PDV
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Vendas do mês + suprimentos − sangrias. Não é o dinheiro da gaveta.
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
