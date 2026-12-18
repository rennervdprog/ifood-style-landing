import { useQuery } from "@tanstack/react-query";
import { Truck, Check, MessageCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

// Lista de espera do Essencial (mesmo canal do cadastro de lojista).
const WAITLIST_WHATSAPP_URL =
  "https://wa.me/5522992796291?text=" +
  encodeURIComponent("Olá! Uso o PDV do ItaSuper e quero entrar na lista de espera do plano Essencial (delivery). Me avisa quando liberar?");

/**
 * Card do Essencial (delivery) na aba "Meu Plano" do PDV.
 * O Essencial está EM BREVE (estratégia PDV primeiro, 14/12/2026):
 * este card NÃO executa migração nenhuma — só explica a regra e leva
 * pra lista de espera. Quando o delivery abrir, a migração volta a ser
 * desenhada aqui com a regra completa.
 */
export default function PdvMigratePlanCard({ storeId }: { storeId: string }) {
  const { data: plan } = useQuery({
    queryKey: ["pdv-migrate-plan", storeId],
    queryFn: async () => {
      const { data } = await supabase
        .from("store_plans")
        .select("plan_type, monthly_fee")
        .eq("store_id", storeId)
        .eq("is_active", true)
        .maybeSingle();
      return data as { plan_type: string; monthly_fee: number } | null;
    },
  });

  if (!plan || plan.plan_type !== "pdv_only") return null;

  return (
    <div className="p-4 pb-0">
      <div className="rounded-2xl border-2 border-primary/60 bg-card p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
            <Truck className="h-6 w-6 text-primary" />
          </div>
          <div>
            <h3 className="font-black text-lg leading-tight">
              Delivery pelo ItaSuper: em breve
            </h3>
            <p className="text-sm text-muted-foreground mt-1">
              O plano <b className="text-foreground">Essencial</b> ainda não abriu pra
              novas lojas. Seu PDV segue funcionando do mesmo jeito — quando o
              delivery liberar, a gente te avisa e você decide se quer entrar.
            </p>
          </div>
        </div>

        <ul className="space-y-1.5 text-sm">
          {[
            "Essencial: R$ 89,90/mês + R$ 0,99 por entrega",
            "Grátis enquanto o GMV de 60 dias estiver abaixo de R$ 5.000",
            "Virar pago exige 30 dias de aviso e o aceite da loja — nada muda sem você confirmar",
            "A entrega é da loja, com o entregador de vocês; o cliente paga 100% pra loja",
          ].map((t) => (
            <li key={t} className="flex gap-2 items-start">
              <Check className="h-4 w-4 text-green-600 shrink-0 mt-0.5" strokeWidth={3} />
              <span>{t}</span>
            </li>
          ))}
        </ul>

        <a
          href={WAITLIST_WHATSAPP_URL}
          target="_blank"
          rel="noreferrer"
          className="w-full bg-primary text-primary-foreground font-bold rounded-xl py-3 text-base hover:bg-primary/90 transition-colors flex items-center justify-center gap-2"
        >
          <MessageCircle className="h-5 w-5" />
          Entrar na lista de espera do Essencial
        </a>
      </div>
    </div>
  );
}
