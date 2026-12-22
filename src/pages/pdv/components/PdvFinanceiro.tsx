import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import ValorAPagarCard from "@/components/finance/ValorAPagarCard";
import PlanSummaryCard from "@/components/finance/PlanSummaryCard";
import FinancialStatement from "@/components/FinancialStatement";
import PdvRecebidoMesCard from "@/pages/pdv/components/PdvRecebidoMesCard";
import PdvFluxoCaixaCard from "@/pages/pdv/components/PdvFluxoCaixaCard";
import PdvTicketMedioPdvCard from "@/pages/pdv/components/PdvTicketMedioPdvCard";
import PdvExtratoCaixaCard from "@/pages/pdv/components/PdvExtratoCaixaCard";
import PdvGavetaCard from "@/pages/pdv/components/PdvGavetaCard";
import { PDV_FRESH_QUERY_OPTIONS, pdvFreshGate } from "@/lib/pdvFreshData";
import { formatBRL } from "@/lib/utils";
import { PdvFreshSkeleton, PdvPendingSyncNotice } from "@/components/pdv/PdvFreshState";

interface Props {
  storeId: string;
  storeName?: string;
  /** Para onde ir ao clicar em "Ver cobranças PIX" (ex.: aba "Meu Plano"). */
  onPayClick?: () => void;
}

/**
 * Aba "Financeiro" do PDV — controle financeiro visível para o lojista
 * direto no caixa, inclusive no plano Somente PDV (que não acessa o
 * painel /admin).
 *
 * O PDV é independente do delivery: os cards de resultado (recebido,
 * fluxo de caixa, ticket médio, extrato do caixa) são nativos do balcão —
 * somem apenas vendas com order_source='pdv' e movimentações de caixa.
 * Os cards de cobrança da plataforma (valor a pagar, plano) são mantidos
 * porque independem do canal de venda. O extrato da plataforma só aparece
 * quando há transações — para não exibir uma seção toda zerada que
 * confunde o lojista Somente PDV.
 */
export default function PdvFinanceiro({ storeId, storeName, onPayClick }: Props) {
  // O extrato da plataforma lê financial_transactions (cobrança). Se a loja
  // não tem nenhuma transação, a seção ficaria toda zerada — melhor ocultar.
  const platformTxQuery = useQuery({
    queryKey: ["pdv-financeiro-platform-tx-exists", storeId],
    queryFn: async () => {
      const { count, error } = await supabase
        .from("financial_transactions")
        .select("id", { count: "exact", head: true })
        .eq("store_id", storeId);
      if (error) throw error;
      return count ?? 0;
    },
    enabled: !!storeId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const platformTxCount = platformTxQuery.data;

  // Taxa de serviço do mês separada do consumo (metadata da venda de
  // comanda). Só aparece quando houve taxa — sem seção zerada.
  const serviceFeeQuery = useQuery({
    queryKey: ["pdv-financeiro-service-fee-month", storeId],
    queryFn: async () => {
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
      const { data, error } = await (supabase as any)
        .from("orders")
        .select("subtotal, pdv_discount, total_price, metadata")
        .eq("store_id", storeId)
        .eq("order_source", "pdv")
        .eq("status", "finalizado")
        .gte("created_at", start);
      if (error) throw error;
      const rows = ((data || []) as any[]).filter(
        (o) => Number(o.metadata?.service_fee) > 0,
      );
      return {
        fee: rows.reduce((sum, o) => sum + Number(o.metadata.service_fee), 0),
        consumption: rows.reduce((sum, o) => sum + Number(o.subtotal || 0), 0),
        discount: rows.reduce((sum, o) => sum + Number(o.pdv_discount || 0), 0),
        total: rows.reduce((sum, o) => sum + Number(o.total_price || 0), 0),
        count: rows.length,
      };
    },
    enabled: !!storeId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const serviceFeeMonth = serviceFeeQuery.data;
  // Item 1: o extrato da plataforma só entra/sai com a contagem desta
  // abertura — cache velho não esconde nem mostra a seção errada.
  const platformTxFresh = pdvFreshGate(platformTxQuery);

  return (
    <div className="p-3 sm:p-4 space-y-3 max-w-3xl mx-auto w-full">
      <PdvPendingSyncNotice storeId={storeId} />
      {/* Gaveta do turno × saldo do mês × troco inicial, separados (item 4). */}
      <PdvGavetaCard storeId={storeId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <ValorAPagarCard storeId={storeId} onPayClick={onPayClick} />
        <PdvRecebidoMesCard storeId={storeId} />
        <PdvFluxoCaixaCard storeId={storeId} />
        <PdvTicketMedioPdvCard storeId={storeId} />
      </div>
      {serviceFeeMonth && serviceFeeMonth.fee > 0 && (
        <div className="rounded-2xl border border-border bg-card p-4">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Taxa de serviço no mês
          </p>
          <p className="mt-1 text-xl font-black tabular-nums">
            {formatBRL(serviceFeeMonth.fee)}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
            {serviceFeeMonth.count} comanda(s) · consumo {formatBRL(serviceFeeMonth.consumption)}
            {serviceFeeMonth.discount > 0
              ? ` · desconto −${formatBRL(serviceFeeMonth.discount)}`
              : ""}
            {" "}· total recebido {formatBRL(serviceFeeMonth.total)}
          </p>
        </div>
      )}
      <PdvExtratoCaixaCard storeId={storeId} />
      <PlanSummaryCard storeId={storeId} />
      {platformTxFresh.showSkeleton ? (
        <PdvFreshSkeleton lines={2} />
      ) : (
        (platformTxCount ?? 0) > 0 && (
          <FinancialStatement storeId={storeId} storeName={storeName} />
        )
      )}
    </div>
  );
}
