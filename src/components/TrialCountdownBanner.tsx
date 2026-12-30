import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Clock, Copy, CreditCard, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { formatBRL } from "@/lib/utils";
import type { StorePlanFeatures } from "@/hooks/useStorePlan";
import { getPlanBillingDisplay } from "@/lib/planBillingDisplay";

/**
 * Contagem do teste grátis de 7 dias do Somente PDV no painel.
 *
 * Só aparece para loja pdv_only com trial ativo (trial_ends_at no futuro):
 * - faltam mais de 2 dias: banner calmo, sem botão;
 * - faltam 2 dias ou menos (sem ser o último dia): banner com
 *   "Assinar por Pix";
 * - último dia: banner escuro "Seu teste termina hoje" com botão Pix.
 *
 * O Pix é o MESMO fluxo do TrialExpiredGuard (edge
 * subscribe-plan-payment, mesma chave de localStorage), para o lojista
 * poder assinar antes de expirar sem criar um fluxo de pagamento novo.
 */

export type TrialBannerState = "calm" | "ending" | "last_day" | "expired" | "pending_subscription" | null;

export function trialBannerState(
  plan: Pick<StorePlanFeatures, "planType" | "trialEndsAt" | "isInTrial" | "trialDaysLeft" | "monthlyFee" | "lastBilledAt">,
  now: Date = new Date(),
): TrialBannerState {
  if (plan.planType !== "pdv_only") return null;
  // Já assinou (inclusive antecipado, ainda no trial): nada de
  // oferecer "Assinar por Pix" de novo e gerar 2ª cobrança do ciclo.
  if (plan.lastBilledAt) return null;
  // Sem trial e sem pagamento (documento já usou o teste): pendente.
  if (!plan.isInTrial && plan.monthlyFee > 0 && !plan.lastBilledAt && !plan.trialEndsAt) {
    return "pending_subscription";
  }
  if (!plan.trialEndsAt) return null;
  const end = new Date(plan.trialEndsAt);
  if (Number.isNaN(end.getTime())) return null;
  // Correção pós-teste PR 3: vencido com turno aberto avisava nada e
  // o bloqueio caía de surpresa no fechamento. O relógio manda antes
  // do isInTrial em cache: passou do fim, o estado é expirado.
  if (end <= now) return plan.monthlyFee > 0 ? "expired" : null;
  if (!plan.isInTrial) return null;
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  if (end <= endOfToday) return "last_day";
  if (plan.trialDaysLeft <= 2) return "ending";
  return "calm";
}

interface TrialCountdownBannerProps {
  storePlan: StorePlanFeatures;
  storeId: string;
  /** Turno aberto: o aviso diz que este caixa termina e fecha normal. */
  openShift?: boolean;
}

export default function TrialCountdownBanner({ storePlan, storeId, openShift = false }: TrialCountdownBannerProps) {
  // Relógio próprio: a virada do vencimento aparece na hora, sem
  // depender de re-render/refetch do pai com a página parada aberta.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(interval);
  }, []);
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pixData, setPixData] = useState<{
    qr_code: string | null;
    qr_code_base64: string | null;
    reference_code: string;
    amount: number;
  } | null>(() => {
    try {
      const saved = localStorage.getItem(`trial-pix-${storeId}`);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  // Mesmo polling do TrialExpiredGuard: confirma o Pix e libera o plano.
  useEffect(() => {
    const refCode = pixData?.reference_code;
    if (!refCode) return;
    const interval = setInterval(async () => {
      const { data } = await supabase
        .from("financial_transactions")
        .select("status")
        .eq("reference_code", refCode)
        .single();
      if (data?.status === "paid") {
        setPixData(null);
        try {
          localStorage.removeItem(`trial-pix-${storeId}`);
        } catch {}
        toast.success("Pagamento confirmado! Plano Somente PDV ativo.");
        queryClient.invalidateQueries({ queryKey: ["store-plan", storeId] });
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [pixData, storeId, queryClient]);

  const state = trialBannerState(storePlan, now);
  // 19/12: aviso grande só nos últimos 2 dias; antes, selo discreto na topbar.
  if (!state || state === "calm") return null;

  const isExpired = state === "expired";
  const isLastDay = state === "last_day" || isExpired;
  // "Teste grátis até DD/MM, faltam X dias" — mesma leitura do Financeiro
  // e do Meu Plano (item 5); o next_billing_date não entra durante o teste.
  const billing = getPlanBillingDisplay({
    trialEndsAt: storePlan.trialEndsAt,
    nextBillingDate: storePlan.nextBillingDate,
    monthlyFee: storePlan.monthlyFee,
    planType: storePlan.planType,
    lastBilledAt: storePlan.lastBilledAt,
  });
  const isPendingSubscription = state === "pending_subscription";

  const handleGeneratePix = async () => {
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        toast.error("Sessão expirada. Faça login novamente.");
        return;
      }
      const res = await supabase.functions.invoke("subscribe-plan-payment", {
        body: { store_id: storeId },
      });
      if (res.error) {
        toast.error(res.error.message || "Erro ao gerar pagamento.");
        return;
      }
      setPixData(res.data);
      try {
        localStorage.setItem(`trial-pix-${storeId}`, JSON.stringify(res.data));
      } catch {}
    } catch {
      toast.error("Erro ao gerar PIX. Tente novamente.");
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = () => {
    if (pixData?.qr_code) {
      navigator.clipboard.writeText(pixData.qr_code);
      setCopied(true);
      toast.success("Código PIX copiado!");
      setTimeout(() => setCopied(false), 3000);
    }
  };

  return (
    <div
      className={
        isLastDay
          ? "bg-neutral-900 text-white px-4 py-3"
          : "bg-card border-b border-border px-4 py-3"
      }
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold ${
            isLastDay ? "bg-primary text-white" : "bg-neutral-900 text-white"
          }`}
        >
          <Clock className="h-3.5 w-3.5" />
          {isPendingSubscription ? "Assinatura pendente" : isExpired ? "Teste encerrado" : "Teste grátis"}
        </span>
        <p className={`text-sm font-semibold ${isLastDay ? "text-white" : "text-foreground"}`}>
          {isExpired
            ? openShift
              ? "Seu teste grátis terminou. Este caixa pode terminar e fechar normalmente; para abrir o próximo, assine por Pix."
              : "Seu teste grátis terminou. Assine por Pix para abrir o próximo caixa."
            : isLastDay
              ? "Hoje você decide: assina por Pix para continuar ou para sem dever nada."
              : billing.headline}
          {!isPendingSubscription && !isExpired && (
            <span className={`font-normal ${isLastDay ? "text-neutral-300" : "text-muted-foreground"}`}>
              {" "}
              Sem taxa por venda e sem cartão cadastrado — você decide no fim.
            </span>
          )}
        </p>
        {!pixData && (
          <Button
            size="sm"
            onClick={handleGeneratePix}
            disabled={loading}
            className="ml-auto font-bold"
          >
            {loading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Gerando PIX...
              </>
            ) : (
              <>
                <CreditCard className="mr-2 h-4 w-4" />
                Assinar por Pix
              </>
            )}
          </Button>
        )}
      </div>

      {pixData && (
        <div className="mx-auto mt-3 flex max-w-6xl flex-wrap items-center gap-4">
          <p className={`text-lg font-black ${isLastDay ? "text-white" : "text-primary"}`}>
            {formatBRL(pixData.amount)}
          </p>
          {pixData.qr_code_base64 && (
            <img
              src={`data:image/png;base64,${pixData.qr_code_base64}`}
              alt="QR Code PIX"
              className="h-28 w-28 rounded-xl border border-border bg-white"
            />
          )}
          <div className="space-y-2">
            <Button onClick={handleCopy} variant="outline" size="sm" className="rounded-xl">
              {copied ? (
                <>
                  <CheckCircle2 className="mr-2 h-4 w-4 text-emerald-500" />
                  Copiado!
                </>
              ) : (
                <>
                  <Copy className="mr-2 h-4 w-4" />
                  Copiar código PIX
                </>
              )}
            </Button>
            <div
              className={`flex items-center gap-2 text-xs ${
                isLastDay ? "text-neutral-300" : "text-muted-foreground"
              }`}
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Aguardando confirmação do pagamento...
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
