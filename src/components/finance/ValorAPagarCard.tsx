import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertTriangle, ArrowRight, CheckCircle2, Lock } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { REPASSE_RULES } from "@/lib/repasseRules";
import { FINANCE_COPY } from "@/lib/financeCommunication";
import QueryErrorState from "@/components/QueryErrorState";
import { usePendingRepasse } from "@/hooks/usePendingRepasse";
import { useIsPdvOnlyStore } from "@/hooks/useIsPdvOnlyStore";

interface Props {
  storeId: string;
  onPayClick?: () => void;
}

export default function ValorAPagarCard({ storeId, onPayClick }: Props) {
  const isPdvOnlyStore = useIsPdvOnlyStore(storeId);
  const cardTitle = isPdvOnlyStore ? "Mensalidade do plano" : FINANCE_COPY.outstandingShortTitle;
  // Operacional (repasse/comissão/PDV) via hook canônico — filtra por tipo de plano.
  const { total: operationalTotal, breakdown, isLoading: repasseLoading } = usePendingRepasse(storeId);
  const { data: mensalidadeData, isLoading: mensalidadeLoading, isSuccess, refetch } = useQuery({
    queryKey: ["valor-a-pagar-mensalidade", storeId],
    queryFn: async () => {
      const { data: monthlyCharges } = await (supabase as any).from("financial_transactions").select("amount").eq("store_id", storeId).eq("transaction_kind", "commission_charge").or("reference_code.like.#MENS-*,reference_code.like.#ASSIN-*").eq("status", "pending").limit(50);
      const mensalidade = (monthlyCharges || []).reduce((sum: number, charge: any) => sum + Number(charge.amount || 0), 0);
      return { mensalidade };
    },
    refetchInterval: 60_000,
  });

  const { data: storeStatus } = useQuery({
    queryKey: ["valor-a-pagar-store-status", storeId],
    queryFn: async () => {
      const { data } = await supabase.from("stores").select("status").eq("id", storeId).maybeSingle();
      return data?.status as string | undefined;
    },
    enabled: !!storeId,
    refetchInterval: 60_000,
  });

  const isLoading = repasseLoading || mensalidadeLoading;
  const data = mensalidadeData ? {
    repasse: breakdown.splitEntrega,
    comissao: breakdown.comissao,
    pdv: breakdown.pdv,
    mensalidade: mensalidadeData.mensalidade,
    operationalTotal,
    total: operationalTotal + mensalidadeData.mensalidade,
  } : undefined;

  if (isLoading) {
    return (
      <Card className="rounded-none border-0 border-l-4 border-l-border bg-card shadow-none">
        <CardContent className="space-y-3 px-4 pb-4 pt-4">
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-9 w-40" />
          <Skeleton className="h-8 w-full" />
        </CardContent>
      </Card>
    );
  }

  // Erro: card NEUTRO com retry. Nunca verde, nunca "Tudo em dia" — R$ 0,00
  // em erro seria uma decisão financeira sobre dado ausente.
  if (!isSuccess) {
    return (
      <Card className="rounded-none border-0 border-l-4 border-l-primary bg-card shadow-none">
        <CardContent className="space-y-3 px-4 pb-4 pt-4">
          <div className="text-xs uppercase tracking-widest font-semibold text-muted-foreground">{cardTitle}</div>
          <QueryErrorState
            title="Não foi possível carregar os valores a pagar"
            message="Os dados não foram carregados — não assumimos que está tudo em dia. Tente novamente."
            onRetry={() => refetch()}
          />
        </CardContent>
      </Card>
    );
  }

  const total = data?.total ?? 0;
  const isZero = total === 0;
  // Bloqueio de verdade é o status no banco; saldo >= teto é risco, não bloqueio.
  const blocked = storeStatus === "bloqueado";
  const aboveCeiling = !blocked && (data?.operationalTotal ?? 0) >= REPASSE_RULES.BLOCK_THRESHOLD_BRL;

  return (
    <Card className={blocked ? "rounded-none border-0 border-l-4 border-l-destructive bg-card shadow-none" : isZero ? "rounded-none border-0 border-l-4 border-l-emerald-500 bg-card shadow-none" : "rounded-none border-0 border-l-4 border-l-primary bg-card shadow-none"}>
      <CardContent className="space-y-3 px-4 pb-4 pt-4">
        <div className="flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest font-semibold text-muted-foreground">{cardTitle}</div>
          {blocked ? <AlertTriangle className="h-4 w-4 text-destructive" /> : isZero ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : null}
        </div>
        <div className={`text-3xl font-black ${blocked ? "text-destructive" : isZero ? "text-emerald-500" : "text-foreground"}`}>{formatBRL(total)}</div>

        {!isZero && data && (
          <div className="space-y-1 text-xs border-t pt-2">
            {data.mensalidade > 0 && <Line label="Mensalidade pendente" value={data.mensalidade} />}
            {!isPdvOnlyStore && data.repasse > 0 && <Line label="Taxa de plataforma nas entregas" value={data.repasse} />}
            {!isPdvOnlyStore && data.comissao > 0 && <Line label="Comissão da plataforma" value={data.comissao} />}
            {!isPdvOnlyStore && data.pdv > 0 && <Line label="Taxa PDV por venda" value={data.pdv} />}
            {!isPdvOnlyStore && data.repasse > 0 && (
              <p className="text-[11px] leading-relaxed text-muted-foreground pt-1">
                Por padrão, a taxa da plataforma nas entregas é paga pelo cliente e não sai do seu caixa (dá pra dividir ou absorver). Ex.: você cobra R$ 5 de entrega, o cliente paga R$ 5,99.
              </p>
            )}
          </div>
        )}

        {blocked && (
          <div className="text-xs text-destructive font-semibold border-t border-destructive/30 pt-2 flex items-start gap-1.5">
            <Lock className="h-3.5 w-3.5 shrink-0 mt-px" />
            <span>Loja bloqueada: as vendas estão pausadas até quitar os valores. A reativação é automática após o pagamento.</span>
          </div>
        )}

        {aboveCeiling && (
          <div className="text-xs font-semibold border-t pt-2 text-foreground flex items-start gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />
            <span>Repasse acima do teto de {formatBRL(REPASSE_RULES.BLOCK_THRESHOLD_BRL)}: se continuar assim na segunda-feira, as vendas pausam até quitar.</span>
          </div>
        )}

        {isZero ? (
          <div className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">Tudo em dia. Nenhum valor pendente.</div>
        ) : onPayClick ? (
          <Button onClick={onPayClick} className="w-full font-bold gap-2" size="sm">
            Ver cobranças PIX <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

function Line({ label, value }: { label: string; value: number }) {
  return <div className="flex justify-between gap-2"><span className="text-muted-foreground">{label}</span><span className="font-bold">{formatBRL(value)}</span></div>;
}
