import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Crown, Calendar, Percent, Truck, ShoppingCart, Smartphone } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";

interface Props { storeId: string }

const PLAN_LABEL: Record<string, string> = {
  fixed: "Essencial (mensalidade fixa)",
  commission_only: "Comissão (sem mensalidade)",
  autonomy: "Autonomia (sem taxa por entrega)",
  supporter: "Apoiador",
  pdv_only: "Somente PDV",
};

export default function PlanSummaryCard({ storeId }: Props) {
  const { data: plan } = useQuery({
    queryKey: ["plan-summary-card", storeId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("store_plans")
        .select("plan_type, monthly_fee, commission_rate, pdv_enabled, pdv_fixed_fee_per_sale, next_billing_date, trial_ends_at, platform_delivery_split_override")
        .eq("store_id", storeId)
        .eq("is_active", true)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const { data: globalSplit } = useQuery({
    queryKey: ["global-delivery-split"],
    queryFn: async () => {
      const { data } = await supabase.from("admin_settings").select("value").eq("key", "delivery_fee_config").maybeSingle();
      const v: any = data?.value;
      return Number(v?.platform_split ?? 0.99);
    },
  });

  if (!plan) return null;

  // Durante o período grátis, a próxima cobrança real é o fim do trial
  // (o next_billing_date cru pode estar desatualizado — mesma regra do Meu Plano).
  const inTrial = !!(plan as any).trial_ends_at && new Date((plan as any).trial_ends_at).getTime() > Date.now();
  const effectiveNextBilling = inTrial ? (plan as any).trial_ends_at : plan.next_billing_date;
  const deliverySplit = plan.platform_delivery_split_override ?? globalSplit ?? 0.99;
  const showDelivery = plan.plan_type !== "autonomy" && (plan.plan_type as string) !== "pdv_only";
  // C4: Pix online não existe mais — só Pix Direto, sem taxa por pedido.
  // O Financeiro exibia R$ 1,99 enquanto o Meu Plano mostra "Grátis"
  // (pix_operational_fee_override ?? 0). Valor zerado: a linha some
  // pelo padrão do componente (só renderiza quando > 0).
  const pixFeePerOrder = 0;

  return (
    <Card className="rounded-none border-0 border-l-4 border-l-primary bg-card shadow-none">
      <CardContent className="space-y-4 px-4 pb-4 pt-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Crown className="h-5 w-5 text-primary" />
            <span className="font-bold">{PLAN_LABEL[plan.plan_type] ?? plan.plan_type}</span>
          </div>
          <Badge variant="outline" className="text-[10px]">Plano ativo</Badge>
        </div>

        <div className="grid grid-cols-2 gap-3 text-sm">
          <Row icon={<Calendar className="h-3.5 w-3.5" />} label="Mensalidade" value={Number(plan.monthly_fee) > 0 ? `${formatBRL(Number(plan.monthly_fee))}/mês` : "Grátis"} />
          {Number(plan.commission_rate) > 0 && (
            <Row icon={<Percent className="h-3.5 w-3.5" />} label="Comissão" value={`${Number(plan.commission_rate)}% por pedido`} />
          )}
          {showDelivery && (
            <Row icon={<Truck className="h-3.5 w-3.5" />} label="Taxa de plataforma / entrega" value={`${formatBRL(Number(deliverySplit))}`} hint="Paga pelo cliente. Ex.: você cobra R$ 5 de entrega, o cliente paga R$ 5,99." />
          )}
          {pixFeePerOrder > 0 && (
            <Row icon={<Smartphone className="h-3.5 w-3.5" />} label="Taxa PIX / pedido" value={`${formatBRL(pixFeePerOrder)}`} />
          )}
          {plan.pdv_enabled && Number(plan.pdv_fixed_fee_per_sale) > 0 && (
            <Row icon={<ShoppingCart className="h-3.5 w-3.5" />} label="Taxa PDV" value={`${formatBRL(Number(plan.pdv_fixed_fee_per_sale))}/venda`} />
          )}
        </div>

        {effectiveNextBilling && Number(plan.monthly_fee) > 0 && (
          <div className="text-[11px] text-muted-foreground border-t pt-2">
            {inTrial ? "Primeira cobrança (fim do período grátis): " : "Próximo vencimento: "}
            <strong className="text-foreground">{format(new Date(effectiveNextBilling), "dd 'de' MMMM", { locale: ptBR })}</strong>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Row({ icon, label, value, hint }: { icon: React.ReactNode; label: string; value: string; hint?: string }) {
  return (
    <div className="space-y-0.5">
      <div className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">{icon}{label}</div>
      <div className="font-bold text-foreground">{value}</div>
      {hint && <div className="text-[10px] leading-snug text-muted-foreground">{hint}</div>}
    </div>
  );
}