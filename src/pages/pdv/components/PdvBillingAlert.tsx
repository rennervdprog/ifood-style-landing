import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { usePendingRepasse } from "@/hooks/usePendingRepasse";

/** Fase 4 item 4.8 (F6-estática). */
const MONTHLY_CHARGES_LIMIT = 50;
const BILLING_REFETCH_MS = 60_000;

interface Props {
  storeId: string;
  onOpenFinanceiro: () => void;
}

/**
 * Faixa de alerta "cobrança em aberto" no topo do PDV.
 * Operacional via hook canônico `usePendingRepasse` (filtra por tipo de plano);
 * mensalidade via query própria. Não renderiza nada quando não há pendência.
 */
export default function PdvBillingAlert({ storeId, onOpenFinanceiro }: Props) {
  const { total: operationalTotal, isLoading: repasseLoading } = usePendingRepasse(storeId);
  const { data: mensalidadeData, isLoading: mensalidadeLoading } = useQuery({
    queryKey: ["valor-a-pagar-mensalidade", storeId],
    queryFn: async () => {
      const { data: monthlyCharges } = await (supabase as any).from("financial_transactions").select("amount").eq("store_id", storeId).eq("transaction_kind", "commission_charge").or("reference_code.like.#MENS-*,reference_code.like.#ASSIN-*").eq("status", "pending").limit(MONTHLY_CHARGES_LIMIT);
      return (monthlyCharges || []).reduce((sum: number, charge: any) => sum + Number(charge.amount || 0), 0);
    },
    refetchInterval: BILLING_REFETCH_MS,
  });

  // Enquanto qualquer fonte carrega, o hook devolve totais parciais (plano
  // presumido "commission_only" = 0) e o banner piscava um valor errado/
  // contradizia o card "A pagar". Só renderiza com as duas fontes prontas —
  // mesma regra do ValorAPagarCard.
  if (repasseLoading || mensalidadeLoading) return null;

  const total = operationalTotal + (mensalidadeData ?? 0);
  if (total <= 0) return null;

  return (
    <button
      onClick={onOpenFinanceiro}
      className="shrink-0 w-full flex items-center gap-2.5 px-3 sm:px-4 py-2 bg-primary/10 border-b border-primary/30 text-left hover:bg-primary/15 transition-colors"
      aria-label={`Cobrança em aberto de ${formatBRL(total)}. Ver financeiro.`}
    >
      <AlertTriangle className="h-4 w-4 text-primary shrink-0" />
      <span className="flex-1 min-w-0 text-xs font-semibold text-primary truncate">
        Cobrança em aberto: <span className="font-black">{formatBRL(total)}</span>
      </span>
      <span className="flex items-center gap-1 text-xs font-bold text-primary shrink-0">
        Ver financeiro <ArrowRight className="h-3.5 w-3.5" />
      </span>
    </button>
  );
}
