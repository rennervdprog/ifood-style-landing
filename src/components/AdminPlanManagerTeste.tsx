// AdminPlanManagerTeste — Fase 7: Planos das lojas redesenhado.
// Cópia do AdminPlanManager original com as mudanças visuais do protótipo
// aprovado (~/workspace/your_files/prototipo-financeiro-fase7-planos-lojas.html).
// Decisão do Renner (28/10 ~07:33): o Somente PDV entra como plano de
// primeira classe (cartão, selo com nome, botão de troca). O original fica
// intacto; o comportamento das ações é EXATAMENTE o de hoje (o Teste
// compartilha o mesmo banco — trocar plano aqui muda de verdade).
// Diferenças vs. original:
//  - herói "Receita mensal" + contexto (exato, sem teste) no lugar do KPI;
//  - "Precisa de atenção" (solicitação pendente, lojas sem plano);
//  - distribuição por plano com Somente PDV e Sem plano;
//  - cartão "Somente PDV" (NOVO, R$ 120/mês) nos planos disponíveis;
//  - selo com nome "Somente PDV" nas lojas pdv_only (antes sem nome);
//  - botão de troca para Somente PDV (mesmo comportamento dos outros:
//    aplica na hora, sem confirmação, vencimento +30 dias se fee > 0);
//  - lista agrupada (Pagantes / Gratuitos / Sem plano), ordenada por
//    mensalidade desc + nome, com a próxima cobrança em cada linha e sem
//    a cidade (como no protótipo).
// Divergência deliberada do protótipo: o item de atenção "Somente PDV sem
// cartão nem selo" NÃO aparece aqui — o problema foi resolvido por esta
// própria fase (o cartão/selo/botão agora existem). A descrição e os
// recursos do cartão Somente PDV usam o texto do protótipo, não o do
// template (a descrição do template está defasada: "R$ 69,00/mês..." e
// contradiz o preço de R$ 120/mês do próprio template).
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { AdminStoreAddonsPanel } from "@/components/admin/AdminStoreAddonsPanel";
import {
  computePlanosStats,
  computeDistributionExtras,
  buildStorePlanRow,
  groupStorePlanRows,
  resolveDisplayPlanTeste,
  formatShortDate,
  daysSince,
  formatBRL,
  PDV_ONLY_FEE,
  PDV_ONLY_DESCRIPTION,
  PDV_ONLY_FEATURES,
  type StorePlanRow,
} from "@/lib/superAdminPlanosLojas";
import {
  Store, Crown, Search, Loader2, Check, X,
  CreditCard, TrendingUp, Zap, Truck, Heart,
  Image, Clock, BarChart3, Ticket, ChevronDown, ChevronUp,
  AlertCircle, CheckCircle2, XCircle, ArrowRight,
  Calendar, Pause, Play, Receipt, Send, History, Settings2
} from "lucide-react";

type PlanType = "fixed" | "hybrid" | "commission_only" | "autonomy" | "pdv_only";
type DisplayPlan = PlanType | "supporter";

const SUPPORTER_FEE = 75;
const SUPPORTER_LIMIT = 10;

// Fallback estático — usado apenas se a tabela plan_templates falhar/estiver vazia.
// Mantido para garantir que o painel nunca quebre.
const FALLBACK_LABELS: Record<DisplayPlan, string> = {
  supporter: "Apoiadores",
  fixed: "Essencial",
  hybrid: "Crescimento",
  commission_only: "Comissão",
  autonomy: "Autonomia",
  pdv_only: "Somente PDV",
};

const FALLBACK_DESCRIPTIONS: Record<DisplayPlan, string> = {
  supporter: "R$ 75/mês vitalício • Apenas 10 vagas • Todas as funcionalidades",
  fixed: "Mensalidade fixa, sem comissão, funcionalidades básicas",
  hybrid: "Mensalidade + taxa por pedido, todas funcionalidades",
  commission_only: "Apenas comissão por pedido, todas funcionalidades",
  autonomy: "Mensalidade fixa, sem taxa de R$2 da plataforma para o cliente",
  pdv_only: PDV_ONLY_DESCRIPTION,
};

const FALLBACK_DEFAULTS: Record<DisplayPlan, { monthly_fee: number; commission_rate: number }> = {
  supporter: { monthly_fee: SUPPORTER_FEE, commission_rate: 0 },
  fixed: { monthly_fee: 89.90, commission_rate: 0 },
  hybrid: { monthly_fee: 50, commission_rate: 2.5 },
  commission_only: { monthly_fee: 0, commission_rate: 6 },
  autonomy: { monthly_fee: 199.90, commission_rate: 0 },
  pdv_only: { monthly_fee: PDV_ONLY_FEE, commission_rate: 0 },
};

const FALLBACK_FEATURES: Record<DisplayPlan, string[]> = {
  supporter: ["Preço vitalício R$75", "Sem comissão", "Tudo incluso", "PIX, Fidelidade, Banners", "Apenas 10 vagas"],
  fixed: ["Cardápio digital", "Pedidos online", "Dinheiro/Cartão", "Até 3 cupons"],
  hybrid: ["Tudo do Fixo +", "PIX Online", "Entrega plataforma*", "Fidelidade", "Banners", "Relatórios completos", "Cupons ilimitados"],
  commission_only: ["Tudo do Híbrido", "Sem mensalidade"],
  autonomy: ["Tudo do Essencial", "Sem taxa R$2 da plataforma", "Cliente paga a taxa exata"],
  pdv_only: PDV_ONLY_FEATURES,
};

const planColors: Record<DisplayPlan, string> = {
  supporter: "bg-pink-500/10 text-pink-700 dark:text-pink-400 border-pink-500/30",
  fixed: "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30",
  hybrid: "bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/30",
  commission_only: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
  autonomy: "bg-purple-500/10 text-purple-700 dark:text-purple-400 border-purple-500/30",
  pdv_only: "bg-orange-500/10 text-orange-700 dark:text-orange-400 border-orange-500/30",
};

function resolveDisplayPlan(
  plan: { plan_type: string; monthly_fee: number } | null | undefined,
  supporterFee?: number,
): DisplayPlan | null {
  return resolveDisplayPlanTeste(plan, supporterFee) as DisplayPlan | null;
}

export default function AdminPlanManagerTeste() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [expandedStore, setExpandedStore] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  // Buscar plan_templates do banco (com fallback para constantes locais se falhar)
  const { data: planTemplates } = useQuery({
    queryKey: ["plan-templates"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("plan_templates" as any)
        .select("*")
        .eq("is_active", true)
        .order("sort_order");
      if (error) throw error;
      return (data || []) as any[];
    },
    staleTime: 5 * 60 * 1000,
  });

  // Helpers que leem do banco com fallback seguro
  const getTemplate = (key: DisplayPlan) =>
    (planTemplates || []).find((t: any) => t.plan_key === key);

  const planLabels: Record<DisplayPlan, string> = {
    supporter: getTemplate("supporter")?.label || FALLBACK_LABELS.supporter,
    fixed: getTemplate("fixed")?.label || FALLBACK_LABELS.fixed,
    hybrid: getTemplate("hybrid")?.label || FALLBACK_LABELS.hybrid,
    commission_only: getTemplate("commission_only")?.label || FALLBACK_LABELS.commission_only,
    autonomy: getTemplate("autonomy")?.label || FALLBACK_LABELS.autonomy,
    pdv_only: getTemplate("pdv_only")?.label || FALLBACK_LABELS.pdv_only,
  };

  // A descrição do template pdv_only está defasada ("R$ 69,00/mês...") e
  // contradiz o preço de R$ 120/mês do próprio template — usa o texto do
  // protótipo aprovado. O mesmo vale para os recursos abaixo.
  const planDescriptions: Record<DisplayPlan, string> = {
    supporter: getTemplate("supporter")?.description || FALLBACK_DESCRIPTIONS.supporter,
    fixed: getTemplate("fixed")?.description || FALLBACK_DESCRIPTIONS.fixed,
    hybrid: getTemplate("hybrid")?.description || FALLBACK_DESCRIPTIONS.hybrid,
    commission_only: getTemplate("commission_only")?.description || FALLBACK_DESCRIPTIONS.commission_only,
    autonomy: getTemplate("autonomy")?.description || FALLBACK_DESCRIPTIONS.autonomy,
    pdv_only: FALLBACK_DESCRIPTIONS.pdv_only,
  };

  const planDefaults: Record<DisplayPlan, { monthly_fee: number; commission_rate: number }> = {
    supporter: {
      monthly_fee: Number(getTemplate("supporter")?.monthly_fee ?? FALLBACK_DEFAULTS.supporter.monthly_fee),
      commission_rate: Number(getTemplate("supporter")?.commission_rate ?? FALLBACK_DEFAULTS.supporter.commission_rate),
    },
    fixed: {
      monthly_fee: Number(getTemplate("fixed")?.monthly_fee ?? FALLBACK_DEFAULTS.fixed.monthly_fee),
      commission_rate: Number(getTemplate("fixed")?.commission_rate ?? FALLBACK_DEFAULTS.fixed.commission_rate),
    },
    hybrid: {
      monthly_fee: Number(getTemplate("hybrid")?.monthly_fee ?? FALLBACK_DEFAULTS.hybrid.monthly_fee),
      commission_rate: Number(getTemplate("hybrid")?.commission_rate ?? FALLBACK_DEFAULTS.hybrid.commission_rate),
    },
    commission_only: {
      monthly_fee: Number(getTemplate("commission_only")?.monthly_fee ?? FALLBACK_DEFAULTS.commission_only.monthly_fee),
      commission_rate: Number(getTemplate("commission_only")?.commission_rate ?? FALLBACK_DEFAULTS.commission_only.commission_rate),
    },
    autonomy: {
      monthly_fee: Number(getTemplate("autonomy")?.monthly_fee ?? FALLBACK_DEFAULTS.autonomy.monthly_fee),
      commission_rate: Number(getTemplate("autonomy")?.commission_rate ?? FALLBACK_DEFAULTS.autonomy.commission_rate),
    },
    pdv_only: {
      monthly_fee: Number(getTemplate("pdv_only")?.monthly_fee ?? FALLBACK_DEFAULTS.pdv_only.monthly_fee),
      commission_rate: Number(getTemplate("pdv_only")?.commission_rate ?? FALLBACK_DEFAULTS.pdv_only.commission_rate),
    },
  };

  const featuresByPlan: Record<DisplayPlan, string[]> = {
    supporter: getTemplate("supporter")?.features || FALLBACK_FEATURES.supporter,
    fixed: getTemplate("fixed")?.features || FALLBACK_FEATURES.fixed,
    hybrid: getTemplate("hybrid")?.features || FALLBACK_FEATURES.hybrid,
    commission_only: getTemplate("commission_only")?.features || FALLBACK_FEATURES.commission_only,
    autonomy: getTemplate("autonomy")?.features || FALLBACK_FEATURES.autonomy,
    pdv_only: FALLBACK_FEATURES.pdv_only,
  };

  const { data: stores } = useQuery({
    queryKey: ["admin-all-stores"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("stores")
        .select("id, name, status, address_city, is_test");
      if (error) throw error;
      return data;
    },
  });

  const { data: storePlans, isLoading } = useQuery({
    queryKey: ["admin-store-plans"],
    queryFn: async () => {
      const { data, error } = await supabase.from("store_plans").select("*").eq("is_active", true);
      if (error) throw error;
      return data;
    },
  });

  // Fetch plan change requests
  const { data: planRequests } = useQuery({
    queryKey: ["admin-plan-requests"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("plan_change_requests" as any)
        .select("*")
        .order("requested_at", { ascending: false });
      if (error) throw error;
      return (data || []) as any[];
    },
  });

  const pendingRequests = (planRequests || []).filter((r: any) => r.status === "pending");

  // Lojas com o add-on PDV ativo — só para o item de atenção "sem plano".
  const { data: pdvAddonStores } = useQuery({
    queryKey: ["admin-pdv-addon-enabled"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("store_addons" as any)
        .select("store_id")
        .eq("addon_code", "pdv")
        .eq("enabled", true);
      if (error) throw error;
      return (data || []) as any[];
    },
  });
  const pdvAddonStoreIds = new Set((pdvAddonStores || []).map((r: any) => r.store_id));

  const getStorePlan = (storeId: string) => {
    return storePlans?.find(p => p.store_id === storeId);
  };

  const handleSetPlan = async (storeId: string, planType: PlanType, monthlyFee: number, commissionRate: number) => {
    setSaving(storeId);
    try {
      // Preserva overrides VIP, PDV e trial — UPDATE quando já existe, INSERT caso contrário.
      const { data: existing } = await supabase
        .from("store_plans")
        .select("id")
        .eq("store_id", storeId)
        .maybeSingle();

      const nextBilling = monthlyFee > 0
        ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
        : null;

      if (existing) {
        const { error } = await supabase
          .from("store_plans")
          .update({
            plan_type: planType,
            monthly_fee: monthlyFee,
            commission_rate: commissionRate,
            is_active: true,
            next_billing_date: nextBilling,
          } as any)
          .eq("store_id", storeId);
        if (error) throw error;
      } else {
        const { error } = await supabase
          .from("store_plans")
          .insert({
            store_id: storeId,
            plan_type: planType,
            monthly_fee: monthlyFee,
            commission_rate: commissionRate,
            is_active: true,
            started_at: new Date().toISOString(),
            next_billing_date: nextBilling,
            pdv_enabled: false,
            pdv_commission_rate: planType === "fixed" ? 0 : planType === "hybrid" ? 1.0 : 2.0,
            pdv_commission_pending: 0,
            pdv_fixed_fee_per_sale: planType === "fixed" ? 1.0 : 0,
            // Cast localizado (Teste): o types.ts gerado não inclui
            // "pdv_only" no enum de plan_type — o banco aceita o valor.
          } as any);
        if (error) throw error;
      }

      // Also update the store's commission_rate for backward compatibility
      await supabase
        .from("stores")
        .update({ commission_rate: commissionRate } as any)
        .eq("id", storeId);

      toast.success(`Plano atualizado com sucesso!`);
      queryClient.invalidateQueries({ queryKey: ["admin-store-plans"] });
      queryClient.invalidateQueries({ queryKey: ["admin-all-stores"] });
    } catch (err: any) {
      toast.error(err.message || "Erro ao atualizar plano.");
    } finally {
      setSaving(null);
    }
  };

  // Toggle PDV ativo/inativo para uma loja
  const handleTogglePdv = async (storeId: string, currentEnabled: boolean) => {
    setSaving(storeId);
    try {
      const { error } = await supabase
        .from("store_plans")
        .update({ pdv_enabled: !currentEnabled } as any)
        .eq("store_id", storeId)
        .eq("is_active", true);
      if (error) throw error;
      toast.success(!currentEnabled ? "PDV ativado!" : "PDV desativado.");
      queryClient.invalidateQueries({ queryKey: ["admin-store-plans"] });
    } catch (err: any) {
      toast.error(err.message || "Erro ao alterar PDV.");
    } finally {
      setSaving(null);
    }
  };

  // Atualizar taxa PDV de uma loja
  const handleSetPdvRate = async (storeId: string, rate: number) => {
    setSaving(storeId);
    try {
      const { error } = await supabase
        .from("store_plans")
        .update({ pdv_commission_rate: rate } as any)
        .eq("store_id", storeId)
        .eq("is_active", true);
      if (error) throw error;
      toast.success("Taxa PDV atualizada!");
      queryClient.invalidateQueries({ queryKey: ["admin-store-plans"] });
    } catch (err: any) {
      toast.error(err.message || "Erro ao atualizar taxa PDV.");
    } finally {
      setSaving(null);
    }
  };

  // Estatísticas e linhas via lib (Fase 7) — mesma contagem de hoje, agora
  // com o pdv_only incluído e com a receita sem as lojas de teste.
  const planosStats = computePlanosStats(
    (stores || []) as any,
    (storePlans || []) as any,
    planDefaults.supporter.monthly_fee,
  );
  const planStats = planosStats.distribution;
  const supporterUsed = planosStats.supporterUsed;
  const supporterAvailable = planosStats.supporterAvailable;
  const totalRevenue = planosStats.totalRevenue;
  const distributionExtras = computeDistributionExtras(
    (storePlans || []) as any,
    planDefaults.supporter.monthly_fee,
    planDefaults.fixed.monthly_fee,
  );

  const pendingStoreIds = new Set(pendingRequests.map((r: any) => r.store_id));
  const storeRows = (stores || []).map((s: any) =>
    buildStorePlanRow(s, getStorePlan(s.id), planDefaults.supporter.monthly_fee, pendingStoreIds),
  );
  const searchedRows = storeRows.filter(r =>
    !search.trim() || r.name.toLowerCase().includes(search.toLowerCase()),
  );
  const groupedRows = groupStorePlanRows(searchedRows);
  const payingTotal = groupedRows.paying.reduce((s, r) => s + r.monthly, 0);

  // Taxa fixa PDV padrão por plano — mesmo mapa do CustomPlanEditor abaixo.
  const PDV_FIXED_DEFAULT: Record<DisplayPlan, number> = {
    supporter: 0,
    fixed: 1,
    autonomy: 1,
    hybrid: 0,
    commission_only: 0,
    pdv_only: 0,
  };

  // "Personalizado" na linha — mesma detecção do CustomPlanEditor.
  const isVipRow = (row: StorePlanRow) => {
    const plan: any = getStorePlan(row.store_id);
    if (!plan || !row.display) return false;
    const d = planDefaults[row.display];
    return (
      Number(plan.monthly_fee) !== Number(d.monthly_fee) ||
      Number(plan.commission_rate) !== Number(d.commission_rate) ||
      (plan as any).pix_operational_fee_override != null ||
      (plan as any).platform_delivery_split_override != null ||
      ((plan as any).pdv_fixed_fee_per_sale != null &&
        Number((plan as any).pdv_fixed_fee_per_sale) !== PDV_FIXED_DEFAULT[row.display])
    );
  };

  // Itens da lista agrupada (protótipo Fase 7): Pagantes / Gratuitos / Sem plano.
  const listItems: ({ kind: "header"; label: string } | { kind: "row"; row: StorePlanRow })[] = [];
  if (groupedRows.paying.length > 0) {
    listItems.push({ kind: "header", label: `Pagantes · ${groupedRows.paying.length} lojas · ${formatBRL(payingTotal)}/mês` });
    groupedRows.paying.forEach(row => listItems.push({ kind: "row", row }));
  }
  if (groupedRows.free.length > 0) {
    listItems.push({ kind: "header", label: `Gratuitos · ${groupedRows.free.length} lojas · R$ 0/mês` });
    groupedRows.free.forEach(row => listItems.push({ kind: "row", row }));
  }
  if (groupedRows.noPlan.length > 0) {
    listItems.push({ kind: "header", label: `Sem plano · ${groupedRows.noPlan.length} lojas` });
    groupedRows.noPlan.forEach(row => listItems.push({ kind: "row", row }));
  }

  // Linha da loja — layout do protótipo: nome + plano no subtítulo (sem a
  // cidade), mensalidade + próxima cobrança à direita. O conteúdo expandido
  // (Controle Total, Alterar plano, VIP, PDV) é o mesmo do original.
  const renderStoreRow = (row: StorePlanRow) => {
    const plan = getStorePlan(row.store_id);
    const isExpanded = expandedStore === row.store_id;
    const currentDisplay = row.display;
    const trialActive = !!row.trialEnds && new Date(row.trialEnds) > new Date();
    const pendingReq = row.hasPendingRequest
      ? pendingRequests.find((r: any) => r.store_id === row.store_id)
      : null;

    return (
      <div key={row.store_id} className="bg-card rounded-2xl border border-border overflow-hidden">
        <button
          onClick={() => setExpandedStore(isExpanded ? null : row.store_id)}
          className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-muted/30 transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
              {currentDisplay === "supporter"
                ? <Heart className="h-4 w-4 text-pink-500" />
                : <Store className="h-4 w-4 text-primary" />}
            </div>
            <div className="text-left min-w-0">
              <p className="text-sm font-bold text-foreground truncate">{row.name}</p>
              <p className="text-[10px] text-muted-foreground">
                {row.status === "ativo" ? "Ativa" : row.status}
                {currentDisplay ? (
                  <>
                    {" · "}
                    <span className={currentDisplay === "pdv_only" ? "font-bold text-primary" : ""}>
                      {planLabels[currentDisplay]}
                    </span>
                  </>
                ) : " · Sem plano"}
                {currentDisplay === "commission_only" && row.commissionRate > 0 && ` · ${Number(row.commissionRate)}%`}
                {trialActive && ` · Trial até ${formatShortDate(row.trialEnds)}`}
                {row.lifetimeFree && " · Vitalício"}
                {row.isTest && " · loja de teste"}
                {pendingReq && ` · troca pendente p/ ${planLabels[pendingReq.requested_plan_type as DisplayPlan]}`}
                {!currentDisplay && pdvAddonStoreIds.has(row.store_id) && " · add-on PDV ativo"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div className="text-right">
              {currentDisplay ? (
                <>
                  <p className="text-sm font-black text-foreground">{formatBRL(row.monthly)}</p>
                  <p className="text-[10px] text-muted-foreground">
                    {row.nextBilling ? `Próx. ${formatShortDate(row.nextBilling)}` : "Sem vencimento"}
                    {isVipRow(row) ? " · Personalizado" : ""}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-black text-muted-foreground">—</p>
                  <p className="text-[10px] text-muted-foreground">Sem mensalidade</p>
                </>
              )}
            </div>
            {isExpanded ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
          </div>
        </button>

        {isExpanded && (
          <div className="border-t border-border p-4 space-y-4">
            {/* Controle Total: datas, pause, gerar cobrança, histórico */}
            {plan && currentDisplay && (
              <FullControlPanel
                plan={plan}
                storeName={row.name}
                currentDisplay={currentDisplay}
                onChange={() => {
                  queryClient.invalidateQueries({ queryKey: ["admin-store-plans"] });
                }}
              />
            )}

            {/* Plan selection buttons */}
            <div className="space-y-2">
              <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest">
                {plan ? "Alterar plano" : "Definir plano"}
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {(["supporter", "fixed", "hybrid", "commission_only", "pdv_only"] as DisplayPlan[]).map(pt => {
                  const isCurrentPlan = currentDisplay === pt;
                  const defaults = planDefaults[pt];
                  const isSupporterFull = pt === "supporter" && !isCurrentPlan && supporterAvailable <= 0;
                  return (
                    <button
                      key={pt}
                      onClick={() => {
                        if (isCurrentPlan || isSupporterFull) return;
                        // Supporter is stored as fixed plan with fee=130
                        const dbPlanType: PlanType = pt === "supporter" ? "fixed" : pt;
                        handleSetPlan(row.store_id, dbPlanType, defaults.monthly_fee, defaults.commission_rate);
                      }}
                      disabled={saving === row.store_id || isCurrentPlan || isSupporterFull}
                      className={`p-3 rounded-xl border-2 text-left transition-all ${
                        isCurrentPlan
                          ? "border-primary bg-primary/5 opacity-80"
                          : pt === "supporter"
                            ? "border-pink-500/30 hover:border-pink-500 hover:bg-pink-500/5"
                            : pt === "pdv_only"
                              ? "border-orange-500/30 hover:border-orange-500 hover:bg-orange-500/5"
                              : "border-border hover:border-primary/50 hover:bg-primary/5"
                      } disabled:opacity-50`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-xs font-bold text-foreground flex items-center gap-1">
                          {pt === "supporter" && <Heart className="h-3 w-3 text-pink-500" />}
                          {planLabels[pt]}
                        </span>
                        {isCurrentPlan && <Check className="h-3.5 w-3.5 text-primary" />}
                      </div>
                      <p className="text-lg font-black text-foreground">
                        {defaults.monthly_fee > 0 ? `R$ ${defaults.monthly_fee}` : "R$ 0"}
                        <span className="text-[10px] text-muted-foreground font-normal">/mês</span>
                      </p>
                      {defaults.commission_rate > 0 && (
                        <p className="text-[10px] text-muted-foreground">+ {defaults.commission_rate}% por pedido</p>
                      )}
                      {pt === "supporter" && (
                        <p className="text-[10px] text-pink-600 font-semibold mt-0.5">
                          {isSupporterFull ? "Esgotado" : `${supporterAvailable}/${SUPPORTER_LIMIT} vagas`}
                        </p>
                      )}
                      {saving === row.store_id && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-primary mt-1" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Custom values */}
            {plan && (
              <CustomPlanEditor
                storeId={row.store_id}
                currentFee={plan.monthly_fee}
                currentRate={plan.commission_rate}
                currentPixOverride={(plan as any).pix_operational_fee_override}
                currentDeliveryOverride={(plan as any).platform_delivery_split_override}
                currentPdvFixedFee={(plan as any).pdv_fixed_fee_per_sale}
                currentLifetimeFree={!!(plan as any).essencial_lifetime_free}
                currentAutonomyLifetime={!!(plan as any).autonomy_lifetime_free}
                displayPlan={currentDisplay ?? (plan.plan_type as PlanType)}
                planDefault={
                  planDefaults[currentDisplay ?? (plan.plan_type as DisplayPlan)] ??
                  { monthly_fee: Number(plan.monthly_fee ?? 0), commission_rate: Number(plan.commission_rate ?? 0) }
                }
                onSave={() => {
                  queryClient.invalidateQueries({ queryKey: ["admin-store-plans"] });
                  queryClient.invalidateQueries({ queryKey: ["admin-all-stores"] });
                }}
              />
            )}

            {/* PDV Config */}
            {plan && (
              <div className="mt-3 pt-3 border-t border-border/30">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold text-foreground flex items-center gap-1.5">
                      🖥️ Módulo PDV
                    </p>
                    <p className="text-[10px] text-muted-foreground">Lojista controla pelo painel dele</p>
                  </div>
                  <button
                    onClick={() => handleTogglePdv(row.store_id, !!(plan as any).pdv_enabled)}
                    disabled={saving === row.store_id}
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                      (plan as any).pdv_enabled !== false ? "bg-primary" : "bg-muted-foreground/30"
                    }`}
                  >
                    <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                      (plan as any).pdv_enabled !== false ? "translate-x-6" : "translate-x-1"
                    }`} />
                  </button>
                </div>

                {(plan as any).pdv_enabled && (
                  <div className="mt-2 flex items-center gap-2">
                    <p className="text-[10px] text-muted-foreground whitespace-nowrap">Comissão PDV:</p>
                    <div className="flex items-center gap-1 bg-muted/40 rounded-lg px-2 py-1">
                      <input
                        type="number"
                        min="0"
                        max="10"
                        step="0.5"
                        defaultValue={(plan as any).pdv_commission_rate ?? 0}
                        onBlur={(e) => {
                          const val = parseFloat(e.target.value);
                          if (!isNaN(val) && val !== (plan as any).pdv_commission_rate) {
                            handleSetPdvRate(row.store_id, val);
                          }
                        }}
                        className="w-12 bg-transparent text-xs font-bold text-foreground text-center focus:outline-none"
                      />
                      <span className="text-[10px] text-muted-foreground">%</span>
                    </div>
                    {(plan as any).pdv_commission_pending > 0 && (
                      <span className="text-[10px] text-amber-500 font-semibold">
                        Pendente: R$ {Number((plan as any).pdv_commission_pending).toFixed(2)}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Herói — Receita mensal (protótipo Fase 7) */}
      <div className="bg-card rounded-2xl border border-border p-4 space-y-1">
        <p className="text-[10px] uppercase tracking-widest text-muted-foreground font-semibold">Receita mensal · todos os planos ativos</p>
        <p className="text-3xl font-black text-primary">R$ {totalRevenue.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}</p>
        <p className="text-xs text-muted-foreground">{planosStats.withPlan} planos ativos · {planosStats.withoutPlan} lojas sem plano · {planosStats.paying} pagantes</p>
        <p className="text-xs text-muted-foreground pt-2 mt-2 border-t border-border/50">
          Valor exato: <span className="font-bold text-foreground">{formatBRL(totalRevenue)}/mês</span>
          {" · "}sem as lojas de teste: <span className="font-bold text-foreground">{formatBRL(planosStats.revenueExcludingTest)}</span>
          {" "}(igual ao MRR do Consolidado e do Mensalidades)
        </p>
      </div>

      {/* Precisa de atenção */}
      <div className="space-y-2">
        <h3 className="font-bold text-foreground text-sm">Precisa de atenção</h3>
        {pendingRequests.map((req: any) => {
          const storeName = stores?.find(s => s.id === req.store_id)?.name || "Loja";
          const fromLabel = FALLBACK_LABELS[req.current_plan_type as PlanType] || req.current_plan_type;
          const toLabel = FALLBACK_LABELS[req.requested_plan_type as PlanType] || req.requested_plan_type;
          return (
            <div key={req.id} className="bg-card rounded-2xl border border-amber-500/40 p-4 flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/10 flex items-center justify-center shrink-0">
                <AlertCircle className="h-5 w-5 text-amber-500" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-foreground">
                  Solicitação de troca pendente <span className="text-xs font-bold text-amber-600">· há {daysSince(req.requested_at, new Date())} dias</span>
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {storeName} quer sair de {fromLabel} (R$ {Number(req.current_monthly_fee).toFixed(0)}) para {toLabel} (R$ {Number(req.requested_monthly_fee).toFixed(0)}). Pedida em {new Date(req.requested_at).toLocaleDateString("pt-BR")}.
                </p>
              </div>
            </div>
          );
        })}
        {planosStats.withoutPlan > 0 && (
          <div className="bg-card rounded-2xl border border-amber-500/40 p-4 flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/10 flex items-center justify-center shrink-0">
              <AlertCircle className="h-5 w-5 text-amber-500" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold text-foreground">{planosStats.withoutPlan} lojas sem plano</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {storeRows.filter(r => !r.display).map(r => r.name).join(" · ")}
                {storeRows.filter(r => !r.display).length > 0 &&
                  storeRows.filter(r => !r.display).every(r => pdvAddonStoreIds.has(r.store_id)) &&
                  " — sem plano ativo, mas com o add-on PDV ativado."}
              </p>
            </div>
          </div>
        )}
        {pendingRequests.length === 0 && planosStats.withoutPlan === 0 && (
          <div className="bg-card rounded-2xl border border-border p-4 flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/10 flex items-center justify-center shrink-0">
              <CheckCircle2 className="h-5 w-5 text-emerald-600" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold text-foreground">Nada pendente</p>
              <p className="text-xs text-muted-foreground mt-0.5">Nenhuma solicitação de troca e nenhuma loja sem plano.</p>
            </div>
          </div>
        )}
      </div>

      {/* Distribuição por plano */}
      <div>
        <h3 className="font-bold text-foreground text-sm mb-2">
          Distribuição
          <span className="block text-xs font-normal text-muted-foreground">Lojas por plano — contagem da própria tela</span>
        </h3>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-card rounded-2xl p-4 border border-border">
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground font-semibold">Essencial</p>
            <p className="text-2xl font-black text-foreground mt-0.5">{planStats.fixed}</p>
            <p className="text-[10px] text-muted-foreground">{formatBRL(planDefaults.fixed.monthly_fee)}/mês · {distributionExtras.fixedFullPrice} pagando o valor cheio</p>
          </div>
          <div className="bg-card rounded-2xl p-4 border border-border">
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground font-semibold">Comissão</p>
            <p className="text-2xl font-black text-foreground mt-0.5">{planStats.commission_only}</p>
            <p className="text-[10px] text-muted-foreground">R$ 0 + 6% por pedido · {distributionExtras.commissionAt6} com 6%</p>
          </div>
          <div className="bg-card rounded-2xl p-4 border border-border">
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground font-semibold">Somente PDV</p>
            <p className="text-2xl font-black text-primary mt-0.5">{planStats.pdv_only}</p>
            <p className="text-[10px] text-muted-foreground">{formatBRL(planDefaults.pdv_only.monthly_fee)}/mês · {formatBRL(distributionExtras.pdvTotal)} no total</p>
          </div>
          <div className="bg-card rounded-2xl p-4 border border-border">
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground font-semibold">Sem plano</p>
            <p className="text-2xl font-black text-foreground mt-0.5">{planStats.no_plan}</p>
            <p className="text-[10px] text-muted-foreground">De {(stores || []).length} lojas no total</p>
          </div>
        </div>
      </div>

      {/* Plan Overview Cards */}
      <div className="grid lg:grid-cols-3 gap-3">
        {(["supporter", "fixed", "hybrid", "commission_only", "autonomy", "pdv_only"] as DisplayPlan[]).map(pt => (
          <div key={pt} className={`bg-card rounded-2xl border-2 p-4 space-y-3 ${
            pt === "supporter" ? "border-pink-500/30" :
            pt === "fixed" ? "border-amber-500/20" :
            pt === "hybrid" ? "border-blue-500/20" :
            pt === "autonomy" ? "border-purple-500/30" :
            pt === "pdv_only" ? "border-orange-500/60" : "border-emerald-500/20"
          }`}>
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-foreground text-sm flex items-center gap-1">
                {pt === "supporter" && <Heart className="h-3.5 w-3.5 text-pink-500" />}
                {planLabels[pt]}
              </h3>
              <Badge className={`border text-xs ${planColors[pt]}`}>
                {pt === "supporter"
                  ? `${supporterAvailable} vagas`
                  : pt === "pdv_only"
                    ? `NOVO · ${planStats.pdv_only} lojas`
                    : `${planStats[pt]} lojas`}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">{planDescriptions[pt]}</p>
            <div className="flex items-baseline gap-1">
              <span className="text-2xl font-black text-foreground">
                {planDefaults[pt].monthly_fee > 0 ? `R$ ${planDefaults[pt].monthly_fee}` : "R$ 0"}
              </span>
              <span className="text-xs text-muted-foreground">/mês</span>
              {planDefaults[pt].commission_rate > 0 && (
                <span className="text-xs text-muted-foreground ml-2">+ {planDefaults[pt].commission_rate}%</span>
              )}
            </div>
            <div className="space-y-1.5">
              {featuresByPlan[pt].map(f => (
                <div key={f} className="flex items-center gap-2 text-xs text-foreground">
                  <Check className="h-3 w-3 text-primary shrink-0" />
                  {f}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Solicitações de troca pendentes */}
      {pendingRequests.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-5 w-5 text-amber-500" />
            <h3 className="font-bold text-foreground">
              Solicitações de Troca ({pendingRequests.length})
            </h3>
          </div>
          {pendingRequests.map((req: any) => {
            const storeName = stores?.find(s => s.id === req.store_id)?.name || "Loja";
            return (
              <PlanChangeRequestCard
                key={req.id}
                request={req}
                storeName={storeName}
                onProcessed={() => {
                  queryClient.invalidateQueries({ queryKey: ["admin-plan-requests"] });
                  queryClient.invalidateQueries({ queryKey: ["admin-store-plans"] });
                }}
              />
            );
          })}
        </div>
      )}

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Buscar loja..."
          className="w-full pl-10 pr-4 py-3 rounded-xl border border-border bg-background text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50"
        />
      </div>

      {/* Store List — agrupada por mensalidade (protótipo Fase 7) */}
      <div className="space-y-2">
        {listItems.map(item => item.kind === "header" ? (
          <p key={item.label} className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground pt-3">
            {item.label}
          </p>
        ) : (
          renderStoreRow(item.row)
        ))}
      </div>
    </div>
  );
}

function CustomPlanEditor({ storeId, currentFee, currentRate, currentPixOverride, currentDeliveryOverride, currentPdvFixedFee, currentLifetimeFree, currentAutonomyLifetime, displayPlan, planDefault, onSave }: {
  storeId: string;
  currentFee: number;
  currentRate: number;
  currentPixOverride: number | null | undefined;
  currentDeliveryOverride: number | null | undefined;
  currentPdvFixedFee: number | null | undefined;
  currentLifetimeFree?: boolean;
  currentAutonomyLifetime?: boolean;
  displayPlan: DisplayPlan;
  planDefault: { monthly_fee: number; commission_rate: number };
  onSave: () => void;
}) {
  // supporter é gravado no banco como plan_type='fixed'
  const dbPlanType: PlanType = displayPlan === "supporter" ? "fixed" : displayPlan;
  // Default da taxa fixa PDV por plano (planos com cobrança fixa por venda).
  const DEFAULT_PDV_FIXED_BY_PLAN: Record<DisplayPlan, number> = {
    supporter: 0,
    fixed: 1,
    autonomy: 1,
    hybrid: 0,
    commission_only: 0,
    pdv_only: 0,
  };
  const defaultPdvFixed = DEFAULT_PDV_FIXED_BY_PLAN[displayPlan] ?? (dbPlanType === "fixed" ? 1 : 0);
  const [fee, setFee] = useState(currentFee);
  const [rate, setRate] = useState(currentRate);
  const [pdvFixedFee, setPdvFixedFee] = useState(currentPdvFixedFee ?? 0);
  const [pdvCommRate, setPdvCommRate] = useState(0);
  const [lifetimeFree, setLifetimeFree] = useState(!!currentLifetimeFree);
  const [autonomyLifetime, setAutonomyLifetime] = useState(!!currentAutonomyLifetime);
  const [lifetimeSaving, setLifetimeSaving] = useState(false);
  const [pixOverrideEnabled, setPixOverrideEnabled] = useState(currentPixOverride != null);
  const logVip = async (action: string, details: any) => {
    try {
      const { data: u } = await supabase.auth.getUser();
      if (!u.user) return;
      await supabase.from("admin_logs" as any).insert({
        admin_user_id: u.user.id,
        action,
        target_type: "store_plan_vip",
        target_id: storeId,
        details,
      } as any);
    } catch (err) { console.warn("admin_logs insert failed:", err); }
  };
  const toggleLifetimeFree = async () => {
    setLifetimeSaving(true);
    try {
      const target = !lifetimeFree;
      const { error } = await supabase
        .from("store_plans" as any)
        .update({
          essencial_lifetime_free: target,
          ...(target ? { essencial_upgrade_scheduled_at: null } : {}),
        } as any)
        .eq("store_id", storeId)
        .eq("is_active", true);
      if (error) throw error;
      setLifetimeFree(target);
      await logVip("vip_essencial_lifetime_toggled", { enabled: target });
      toast.success(target ? "Essencial vitalício ativado — nunca sofrerá upgrade automático." : "Vitalício removido.");
      onSave();
    } catch (e: any) {
      toast.error(e?.message || "Erro ao alterar vitalício.");
    } finally { setLifetimeSaving(false); }
  };

  const toggleAutonomyLifetime = async () => {
    setLifetimeSaving(true);
    try {
      const target = !autonomyLifetime;
      const { error } = await supabase
        .from("store_plans" as any)
        .update({
          autonomy_lifetime_free: target,
          ...(target ? { essencial_upgrade_scheduled_at: null } : {}),
        } as any)
        .eq("store_id", storeId)
        .eq("is_active", true);
      if (error) throw error;
      setAutonomyLifetime(target);
      await logVip("vip_autonomy_lifetime_toggled", { enabled: target });
      toast.success(target ? "Autonomia vitalícia ativada — não será forçada a upgrade ao passar de R$ 2.500." : "Vitalício de Autonomia removido.");
      onSave();
    } catch (e: any) {
      toast.error(e?.message || "Erro ao alterar vitalício de Autonomia.");
    } finally { setLifetimeSaving(false); }
  };

  const [pixOverride, setPixOverride] = useState(currentPixOverride ?? 1.99);
  const [deliveryOverrideEnabled, setDeliveryOverrideEnabled] = useState(currentDeliveryOverride != null);
  const [deliveryOverride, setDeliveryOverride] = useState(currentDeliveryOverride ?? 0.99);
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState(false);

  // Toggle operacional: preenchimento automático do PIN de entrega (por loja)
  const { data: storeFlags, refetch: refetchStoreFlags } = useQuery({
    queryKey: ["admin-store-flags", storeId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("stores")
        .select("driver_pin_autofill" as any)
        .eq("id", storeId)
        .maybeSingle();
      if (error) throw error;
      return (data as any) as { driver_pin_autofill: boolean | null } | null;
    },
    enabled: expanded,
  });
  const pinAutofill = !!storeFlags?.driver_pin_autofill;
  const [pinAutofillSaving, setPinAutofillSaving] = useState(false);
  const togglePinAutofill = async () => {
    setPinAutofillSaving(true);
    try {
      const target = !pinAutofill;
      const { data, error } = await supabase.functions.invoke("admin-set-pin-autofill", {
        body: { store_id: storeId, enabled: target },
      });
      if (error) throw error;
      if ((data as any)?.error) throw new Error((data as any).error);
      const persisted = (data as any)?.driver_pin_autofill;
      if (persisted !== target) throw new Error("Alteração não persistida.");
      await refetchStoreFlags();
      toast.success(target ? "Auto-PIN ativado para esta loja." : "Auto-PIN desativado.");
    } catch (e: any) {
      toast.error(e?.message || "Erro ao atualizar auto-PIN.");
    } finally {
      setPinAutofillSaving(false);
    }
  };

  const finalPix = pixOverrideEnabled ? pixOverride : null;
  const finalDelivery = deliveryOverrideEnabled ? deliveryOverride : null;

  const hasCustom =
    fee !== currentFee || rate !== currentRate ||
    pdvFixedFee !== (currentPdvFixedFee ?? 0) ||
    finalPix !== (currentPixOverride ?? null) ||
    finalDelivery !== (currentDeliveryOverride ?? null);

  // Detectar valores VIP comparando com o default REAL do plano (vindo de plan_templates).
  const isVip =
    Number(currentFee) !== Number(planDefault.monthly_fee) ||
    Number(currentRate) !== Number(planDefault.commission_rate) ||
    currentPixOverride != null ||
    currentDeliveryOverride != null ||
    (currentPdvFixedFee != null && Number(currentPdvFixedFee) !== defaultPdvFixed);

  const handleSave = async () => {
    setSaving(true);
    try {
      const { error } = await supabase
        .from("store_plans")
        .update({
          monthly_fee: fee,
          commission_rate: rate,
          pdv_fixed_fee_per_sale: pdvFixedFee,
          pix_operational_fee_override: finalPix,
          platform_delivery_split_override: finalDelivery,
        } as any)
        .eq("store_id", storeId)
        .eq("is_active", true);
      if (error) throw error;
      await supabase.from("stores").update({ commission_rate: rate } as any).eq("id", storeId);
      await logVip("vip_settings_saved", {
        before: {
          monthly_fee: currentFee, commission_rate: currentRate,
          pdv_fixed_fee_per_sale: currentPdvFixedFee,
          pix_operational_fee_override: currentPixOverride,
          platform_delivery_split_override: currentDeliveryOverride,
        },
        after: {
          monthly_fee: fee, commission_rate: rate,
          pdv_fixed_fee_per_sale: pdvFixedFee,
          pix_operational_fee_override: finalPix,
          platform_delivery_split_override: finalDelivery,
        },
      });
      toast.success("Configuração VIP salva!");
      onSave();
    } catch {
      toast.error("Erro ao salvar.");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    // Usa o default REAL do plano (plan_templates) e respeita supporter.
    const d = { fee: Number(planDefault.monthly_fee), rate: Number(planDefault.commission_rate) };
    setSaving(true);
    try {
      await supabase.from("store_plans").update({
        monthly_fee: d.fee, commission_rate: d.rate, pdv_fixed_fee_per_sale: defaultPdvFixed,
        pix_operational_fee_override: null, platform_delivery_split_override: null,
      } as any).eq("store_id", storeId).eq("is_active", true);
      setFee(d.fee); setRate(d.rate);
      setPdvFixedFee(defaultPdvFixed);
      setPixOverrideEnabled(false); setDeliveryOverrideEnabled(false);
      await logVip("vip_settings_reset", { defaults: d });
      toast.success("Valores resetados para o padrão do plano.");
      onSave();
    } catch { toast.error("Erro ao resetar."); }
    finally { setSaving(false); }
  };

  return (
    <div className="rounded-2xl border border-border overflow-hidden">
      {/* Header clicável */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between px-4 py-3 bg-muted/30 hover:bg-muted/50 transition-colors"
      >
        <div className="flex items-center gap-2">
          <Crown className="h-4 w-4 text-amber-500" />
          <span className="text-xs font-black text-foreground">Configuração VIP</span>
          {isVip && (
            <span className="text-[10px] font-black bg-amber-500/15 text-amber-600 border border-amber-500/25 px-1.5 py-0.5 rounded-full">
              Personalizado
            </span>
          )}
        </div>
        <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`} />
      </button>

      {expanded && (
        <div className="p-4 space-y-4">

          {/* Seção 1: Cobrança mensal */}
          <div>
            <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-2">💰 Cobrança mensal</p>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] text-muted-foreground font-semibold block mb-1">Mensalidade (R$)</label>
                <div className="flex items-center gap-1 bg-muted/40 border border-border rounded-xl px-3 py-2">
                  <span className="text-xs text-muted-foreground">R$</span>
                  <input type="number" min="0" step="10" value={fee}
                    onChange={e => setFee(Number(e.target.value))}
                    className="flex-1 bg-transparent text-sm font-bold text-foreground focus:outline-none min-w-0" />
                </div>
                {fee === 0 && <p className="text-[10px] text-emerald-500 mt-1">✓ Isento</p>}
              </div>
              <div>
                <label className="text-[11px] text-muted-foreground font-semibold block mb-1">Comissão delivery (%)</label>
                <div className="flex items-center gap-1 bg-muted/40 border border-border rounded-xl px-3 py-2">
                  <input type="number" min="0" max="30" step="0.5" value={rate}
                    onChange={e => setRate(Number(e.target.value))}
                    className="flex-1 bg-transparent text-sm font-bold text-foreground focus:outline-none min-w-0" />
                  <span className="text-xs text-muted-foreground">%</span>
                </div>
                {rate === 0 && <p className="text-[10px] text-emerald-500 mt-1">✓ Isento</p>}
              </div>
            </div>
          </div>

          {/* Seção 2: PDV */}
          <div>
            <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-2">🖥️ PDV Presencial</p>
            <div>
              <label className="text-[11px] text-muted-foreground font-semibold block mb-1">Taxa fixa por venda PDV (R$)</label>
              <div className="flex items-center gap-1 bg-muted/40 border border-border rounded-xl px-3 py-2">
                <span className="text-xs text-muted-foreground">R$</span>
                <input type="number" min="0" step="0.10" value={pdvFixedFee}
                  onChange={e => setPdvFixedFee(Number(e.target.value))}
                  className="flex-1 bg-transparent text-sm font-bold text-foreground focus:outline-none min-w-0" />
                <span className="text-[10px] text-muted-foreground">por venda</span>
              </div>
              <p className="text-[10px] text-muted-foreground mt-1">Padrão: R$ 1,00. Use 0 para isentar.</p>
            </div>
          </div>

          {/* Seção 2b: Operacional — Auto-PIN por loja */}
          <div>
            <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-2">🔐 Operacional</p>
            <div className="bg-muted/20 rounded-xl p-3 space-y-3">
              <label className="flex items-center justify-between cursor-pointer gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-foreground">Auto-preencher PIN de entrega</p>
                  <p className="text-[10px] text-muted-foreground">Quando ativo, o entregador vê o PIN já preenchido ao finalizar a entrega desta loja.</p>
                </div>
                <button
                  onClick={togglePinAutofill}
                  disabled={pinAutofillSaving}
                  className={`relative w-10 h-5 rounded-full transition-colors shrink-0 ${pinAutofill ? "bg-primary" : "bg-muted-foreground/30"} ${pinAutofillSaving ? "opacity-50" : ""}`}
                >
                  <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${pinAutofill ? "left-5" : "left-0.5"}`} />
                </button>
              </label>
              {displayPlan === "fixed" && (
                <label className="flex items-center justify-between cursor-pointer gap-3 pt-3 border-t border-border/40">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-foreground flex items-center gap-1.5">
                      <Crown className="h-3 w-3 text-amber-500" />
                      Essencial vitalício R$ 0
                    </p>
                    <p className="text-[10px] text-muted-foreground">Bloqueia o upgrade automático para R$ 89,90 ao atingir R$ 5.000 em vendas. Nenhuma cobrança será gerada.</p>
                  </div>
                  <button
                    onClick={toggleLifetimeFree}
                    disabled={lifetimeSaving}
                    className={`relative w-10 h-5 rounded-full transition-colors shrink-0 ${lifetimeFree ? "bg-amber-500" : "bg-muted-foreground/30"} ${lifetimeSaving ? "opacity-50" : ""}`}
                  >
                    <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${lifetimeFree ? "left-5" : "left-0.5"}`} />
                  </button>
                </label>
              )}
              {displayPlan === "autonomy" && (
                <label className="flex items-center justify-between cursor-pointer gap-3 pt-3 border-t border-border/40">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-foreground flex items-center gap-1.5">
                      <Crown className="h-3 w-3 text-purple-500" />
                      Autonomia vitalícia R$ 0
                    </p>
                    <p className="text-[10px] text-muted-foreground">Bloqueia o upgrade automático para R$ 199,90 ao atingir R$ 2.500 em vendas. Nenhuma cobrança será gerada.</p>
                  </div>
                  <button
                    onClick={toggleAutonomyLifetime}
                    disabled={lifetimeSaving}
                    className={`relative w-10 h-5 rounded-full transition-colors shrink-0 ${autonomyLifetime ? "bg-purple-500" : "bg-muted-foreground/30"} ${lifetimeSaving ? "opacity-50" : ""}`}
                  >
                    <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${autonomyLifetime ? "left-5" : "left-0.5"}`} />
                  </button>
                </label>
              )}
            </div>
          </div>

          {/* Seção 3: Taxas por transação */}
          <div>
            <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-2">⚡ Taxas por transação</p>
            <div className="space-y-3">
              {/* PIX */}
              <div className="bg-muted/20 rounded-xl p-3 space-y-2">
                <label className="flex items-center justify-between cursor-pointer">
                  <div>
                    <p className="text-xs font-bold text-foreground">Taxa PIX personalizada</p>
                    <p className="text-[10px] text-muted-foreground">Padrão: R$ 1,99 por transação</p>
                  </div>
                  <button
                    onClick={() => setPixOverrideEnabled(!pixOverrideEnabled)}
                    className={`relative w-10 h-5 rounded-full transition-colors ${pixOverrideEnabled ? "bg-primary" : "bg-muted-foreground/30"}`}
                  >
                    <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${pixOverrideEnabled ? "left-5" : "left-0.5"}`} />
                  </button>
                </label>
                {pixOverrideEnabled && (
                  <div className="flex items-center gap-2 bg-muted/40 rounded-lg px-3 py-2">
                    <span className="text-xs text-muted-foreground">R$</span>
                    <input type="number" min="0" step="0.10" value={pixOverride}
                      onChange={e => setPixOverride(Number(e.target.value))}
                      className="flex-1 bg-transparent text-sm font-bold text-foreground focus:outline-none" />
                    <span className="text-[10px] text-muted-foreground">por transação</span>
                  </div>
                )}
                {pixOverrideEnabled && pixOverride === 0 && (
                  <p className="text-[10px] text-emerald-500">✓ PIX isento para esta loja</p>
                )}
              </div>

              {/* Taxa de entrega */}
              <div className="bg-muted/20 rounded-xl p-3 space-y-2">
                <label className="flex items-center justify-between cursor-pointer">
                  <div>
                    <p className="text-xs font-bold text-foreground">Taxa de entrega personalizada</p>
                    <p className="text-[10px] text-muted-foreground">Padrão: R$ 0,99 por entrega — só cobrada quando a loja absorve a taxa (split ≠ cliente)</p>
                  </div>
                  <button
                    onClick={() => setDeliveryOverrideEnabled(!deliveryOverrideEnabled)}
                    className={`relative w-10 h-5 rounded-full transition-colors ${deliveryOverrideEnabled ? "bg-primary" : "bg-muted-foreground/30"}`}
                  >
                    <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${deliveryOverrideEnabled ? "left-5" : "left-0.5"}`} />
                  </button>
                </label>
                {deliveryOverrideEnabled && (
                  <div className="flex items-center gap-2 bg-muted/40 rounded-lg px-3 py-2">
                    <span className="text-xs text-muted-foreground">R$</span>
                    <input type="number" min="0" step="0.50" value={deliveryOverride}
                      onChange={e => setDeliveryOverride(Number(e.target.value))}
                      className="flex-1 bg-transparent text-sm font-bold text-foreground focus:outline-none" />
                    <span className="text-[10px] text-muted-foreground">por entrega</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Preview */}
          <div className="bg-card border border-border/50 rounded-2xl p-3 space-y-2">
            <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest">📊 Resumo desta configuração</p>
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Mensalidade</span>
                <span className={`font-bold ${fee === 0 ? "text-emerald-500" : "text-foreground"}`}>
                  {fee === 0 ? "Isento" : `R$ ${fee.toFixed(2).replace(".", ",")}/mês`}
                </span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Comissão delivery</span>
                <span className={`font-bold ${rate === 0 ? "text-emerald-500" : "text-foreground"}`}>
                  {rate === 0 ? "Isento" : `${rate}%`}
                </span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Taxa fixa PDV</span>
                <span className={`font-bold ${pdvFixedFee === 0 ? "text-emerald-500" : "text-foreground"}`}>
                  {pdvFixedFee === 0 ? "Isento" : `R$ ${pdvFixedFee.toFixed(2).replace(".", ",")} /venda`}
                </span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Taxa PIX</span>
                <span className="font-bold text-foreground">
                  {finalPix === null ? "R$ 1,99 (padrão)" : finalPix === 0 ? <span className="text-emerald-500">Isento</span> : `R$ ${Number(finalPix).toFixed(2).replace(".", ",")}`}
                </span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Taxa entrega</span>
                <span className="font-bold text-foreground">
                  {finalDelivery === null ? "R$ 0,99 (padrão)" : `R$ ${Number(finalDelivery).toFixed(2).replace(".", ",")}`}
                </span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Auto-PIN entrega</span>
                <span className={`font-bold ${pinAutofill ? "text-emerald-500" : "text-foreground"}`}>
                  {pinAutofill ? "Ativado" : "Desativado"}
                </span>
              </div>
              <p className="text-[10px] text-muted-foreground italic">
                ℹ️ Taxa de entrega só é cobrada da loja quando o split de plataforma é "loja". Se o cliente paga a taxa, este valor não é debitado.
              </p>
            </div>
          </div>

          {/* Botões */}
          <div className="flex gap-2">
            {isVip && (
              <button onClick={handleReset} disabled={saving}
                className="flex-1 py-2.5 rounded-xl border border-border text-xs font-bold text-muted-foreground hover:bg-muted/40 transition-colors disabled:opacity-50">
                Resetar padrão
              </button>
            )}
            <button onClick={handleSave} disabled={saving || !hasCustom}
              className="flex-1 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-black disabled:opacity-40 active:scale-[0.98] transition-all flex items-center justify-center gap-1.5">
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Crown className="h-3.5 w-3.5" />}
              {saving ? "Salvando..." : "Salvar Configuração VIP"}
            </button>
          </div>
          <AdminStoreAddonsPanel storeId={storeId} />
          <VipHistoryPanel storeId={storeId} />
        </div>
      )}
    </div>
  );
}

function VipHistoryPanel({ storeId }: { storeId: string }) {
  const [open, setOpen] = useState(false);
  const { data: logs, isLoading, refetch } = useQuery({
    queryKey: ["vip-history", storeId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("admin_logs" as any)
        .select("id, action, details, created_at, admin_user_id")
        .eq("target_id", storeId)
        .in("action", [
          "vip_settings_saved",
          "vip_settings_reset",
          "vip_essencial_lifetime_toggled",
          "vip_autonomy_lifetime_toggled",
        ])
        .order("created_at", { ascending: false })
        .limit(30);
      if (error) throw error;
      return (data || []) as any[];
    },
    enabled: open,
  });
  const fmt = (v: any) =>
    v === null || v === undefined ? "—" : typeof v === "number" ? v.toString() : String(v);
  return (
    <div className="rounded-2xl border border-border overflow-hidden mt-3">
      <button
        onClick={() => { setOpen(o => !o); if (!open) refetch(); }}
        className="w-full flex items-center justify-between px-4 py-3 bg-muted/30 hover:bg-muted/50 transition-colors"
      >
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-muted-foreground" />
          <span className="text-xs font-black text-foreground">Histórico VIP</span>
        </div>
        <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="p-3 space-y-2 max-h-72 overflow-y-auto">
          {isLoading && <p className="text-[11px] text-muted-foreground">Carregando…</p>}
          {!isLoading && (logs || []).length === 0 && (
            <p className="text-[11px] text-muted-foreground">Nenhuma alteração VIP registrada.</p>
          )}
          {(logs || []).map((l: any) => (
            <div key={l.id} className="rounded-xl border border-border/50 p-2.5 bg-card/50">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-foreground">
                  {l.action === "vip_settings_saved" && "Configuração VIP salva"}
                  {l.action === "vip_settings_reset" && "Resetado ao padrão"}
                  {l.action === "vip_essencial_lifetime_toggled" && `Essencial vitalício ${l.details?.enabled ? "ativado" : "removido"}`}
                  {l.action === "vip_autonomy_lifetime_toggled" && `Autonomia vitalícia ${l.details?.enabled ? "ativada" : "removida"}`}
                </span>
                <span className="text-[10px] text-muted-foreground shrink-0">
                  {new Date(l.created_at).toLocaleString("pt-BR")}
                </span>
              </div>
              {l.details?.before && l.details?.after && (
                <div className="mt-1.5 text-[10px] text-muted-foreground space-y-0.5">
                  {Object.keys(l.details.after).map((k) => {
                    const b = l.details.before?.[k];
                    const a = l.details.after?.[k];
                    if (fmt(b) === fmt(a)) return null;
                    return (
                      <div key={k}>
                        <span className="font-semibold">{k}:</span> {fmt(b)} → <span className="text-foreground font-bold">{fmt(a)}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}


function FullControlPanel({ plan, storeName, currentDisplay, onChange }: {
  plan: any;
  storeName: string;
  currentDisplay: DisplayPlan;
  onChange: () => void;
}) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [savingDates, setSavingDates] = useState(false);
  const [extendingTrial, setExtendingTrial] = useState(false);

  const toDateInput = (iso: string | null | undefined) => {
    if (!iso) return "";
    return new Date(iso).toISOString().slice(0, 10);
  };

  const [trialEnds, setTrialEnds] = useState(toDateInput(plan.trial_ends_at));
  const [nextBilling, setNextBilling] = useState(toDateInput(plan.next_billing_date));
  const [lastBilled, setLastBilled] = useState(toDateInput(plan.last_billed_at));
  const [startedAt, setStartedAt] = useState(toDateInput(plan.started_at));

  const isPaused = plan.is_active === false;

  const logAdmin = async (action: string, details: any) => {
    try {
      const { data: u } = await supabase.auth.getUser();
      if (!u.user) return;
      await supabase.from("admin_logs" as any).insert({
        admin_user_id: u.user.id,
        action,
        target_type: "store_plan",
        target_id: plan.store_id,
        details,
      } as any);
    } catch (err) {
      console.warn("admin_logs insert failed:", err);
    }
  };

  const handleSaveDates = async () => {
    setSavingDates(true);
    try {
      const patch: any = {
        trial_ends_at: trialEnds ? new Date(trialEnds).toISOString() : null,
        next_billing_date: nextBilling ? new Date(nextBilling).toISOString() : null,
        last_billed_at: lastBilled ? new Date(lastBilled).toISOString() : null,
        started_at: startedAt ? new Date(startedAt).toISOString() : plan.started_at || new Date().toISOString(),
      };
      const { error } = await supabase
        .from("store_plans")
        .update(patch)
        .eq("id", plan.id);
      if (error) throw error;

      await logAdmin("plan_dates_updated", {
        store_name: storeName,
        before: {
          trial_ends_at: plan.trial_ends_at,
          next_billing_date: plan.next_billing_date,
          last_billed_at: plan.last_billed_at,
          started_at: plan.started_at,
        },
        after: patch,
      });

      toast.success("Datas atualizadas e registradas no log.");
      setEditing(false);
      onChange();
    } catch (err: any) {
      toast.error(err.message || "Erro ao salvar datas.");
    } finally {
      setSavingDates(false);
    }
  };

  // Extensão manual do teste grátis (só Super Admin, com confirmação):
  // soma 7 dias a partir do fim atual do trial — ou de hoje, se já expirou.
  const handleExtendTrial = async () => {
    const base = plan.trial_ends_at && new Date(plan.trial_ends_at) > new Date()
      ? new Date(plan.trial_ends_at)
      : new Date();
    const newEnd = new Date(base.getTime() + 7 * 24 * 60 * 60 * 1000);
    if (!confirm(`Estender o teste grátis de "${storeName}" em +7 dias (até ${newEnd.toLocaleDateString("pt-BR")})?`)) return;
    setExtendingTrial(true);
    try {
      const { error } = await supabase
        .from("store_plans")
        .update({ trial_ends_at: newEnd.toISOString() })
        .eq("id", plan.id);
      if (error) throw error;
      await logAdmin("trial_extended_7d", {
        store_name: storeName,
        before: { trial_ends_at: plan.trial_ends_at },
        after: { trial_ends_at: newEnd.toISOString() },
      });
      setTrialEnds(toDateInput(newEnd.toISOString()));
      toast.success(`Teste grátis estendido até ${newEnd.toLocaleDateString("pt-BR")}.`);
      onChange();
    } catch (err: any) {
      toast.error(err.message || "Erro ao estender o teste grátis.");
    } finally {
      setExtendingTrial(false);
    }
  };

  const handleTogglePause = async () => {
    setPausing(true);
    try {
      const newActive = !plan.is_active === false ? false : !plan.is_active; // toggle
      const target = !plan.is_active; // if currently inactive -> reactivate
      const { error } = await supabase
        .from("store_plans")
        .update({ is_active: target })
        .eq("id", plan.id);
      if (error) throw error;

      await logAdmin(target ? "plan_reactivated" : "plan_paused", {
        store_name: storeName,
      });

      toast.success(target ? "Cobrança reativada." : "Cobrança pausada.");
      onChange();
    } catch (err: any) {
      toast.error(err.message || "Erro ao alterar status.");
    } finally {
      setPausing(false);
    }
  };

  const handleGenerateCharge = async () => {
    if (!confirm(`Gerar cobrança imediata de R$ ${Number(plan.monthly_fee).toFixed(2)} para "${storeName}"?`)) return;
    setGenerating(true);
    try {
      const { data, error } = await supabase.functions.invoke("monthly-billing", {
        body: { store_id: plan.store_id, force: true },
      });
      if (error) throw error;
      const billed = (data as any)?.billed ?? 0;
      if (billed > 0) {
        toast.success(`Cobrança gerada para "${storeName}"!`);
        await logAdmin("manual_charge_generated", {
          store_name: storeName,
          amount: plan.monthly_fee,
          response: data,
        });
        onChange();
      } else {
        toast.warning((data as any)?.message || "Nenhuma cobrança gerada. Verifique se a loja está ativa e tem subconta Asaas.");
      }
    } catch (err: any) {
      toast.error(err.message || "Erro ao gerar cobrança.");
    } finally {
      setGenerating(false);
    }
  };

  const fmtDate = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleDateString("pt-BR") : "—";

  return (
    <div className="bg-muted/30 rounded-xl p-3 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Settings2 className="h-4 w-4 text-primary" />
          <p className="text-xs font-bold text-foreground uppercase tracking-widest">Controle Total</p>
        </div>
        {isPaused ? (
          <Badge className="bg-destructive/10 text-destructive border-destructive/30 border text-[10px]">
            ⏸ Cobrança pausada
          </Badge>
        ) : (
          <Badge className="bg-emerald-500/10 text-emerald-600 border-emerald-500/30 border text-[10px]">
            ▶ Ativa
          </Badge>
        )}
      </div>

      {/* Datas (read-only ou edit) */}
      {!editing ? (
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="bg-background rounded-lg p-2">
            <p className="text-[9px] uppercase text-muted-foreground font-semibold">Início</p>
            <p className="font-bold text-foreground">{fmtDate(plan.started_at)}</p>
          </div>
          <div className="bg-background rounded-lg p-2">
            <p className="text-[9px] uppercase text-muted-foreground font-semibold">Fim do trial</p>
            <p className="font-bold text-foreground">{fmtDate(plan.trial_ends_at)}</p>
          </div>
          <div className="bg-background rounded-lg p-2">
            <p className="text-[9px] uppercase text-muted-foreground font-semibold">Última cobrança</p>
            <p className="font-bold text-foreground">{fmtDate(plan.last_billed_at)}</p>
          </div>
          <div className="bg-background rounded-lg p-2">
            <p className="text-[9px] uppercase text-muted-foreground font-semibold">Próxima cobrança</p>
            <p className="font-bold text-primary">{fmtDate(plan.next_billing_date)}</p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div>
            <label className="text-[9px] uppercase text-muted-foreground font-semibold">Início</label>
            <input
              type="date"
              value={startedAt}
              onChange={(e) => setStartedAt(e.target.value)}
              className="w-full bg-background border border-border rounded-lg px-2 py-1.5 text-xs text-foreground mt-1"
            />
          </div>
          <div>
            <label className="text-[9px] uppercase text-muted-foreground font-semibold">Fim do trial</label>
            <input
              type="date"
              value={trialEnds}
              onChange={(e) => setTrialEnds(e.target.value)}
              className="w-full bg-background border border-border rounded-lg px-2 py-1.5 text-xs text-foreground mt-1"
            />
          </div>
          <div>
            <label className="text-[9px] uppercase text-muted-foreground font-semibold">Última cobrança</label>
            <input
              type="date"
              value={lastBilled}
              onChange={(e) => setLastBilled(e.target.value)}
              className="w-full bg-background border border-border rounded-lg px-2 py-1.5 text-xs text-foreground mt-1"
            />
          </div>
          <div>
            <label className="text-[9px] uppercase text-muted-foreground font-semibold">Próxima cobrança</label>
            <input
              type="date"
              value={nextBilling}
              onChange={(e) => setNextBilling(e.target.value)}
              className="w-full bg-background border border-border rounded-lg px-2 py-1.5 text-xs text-foreground mt-1"
            />
          </div>
        </div>
      )}

      {currentDisplay === "supporter" && (
        <p className="text-[10px] text-pink-600 font-semibold">
          ⭐ Plano vitalício • Preço travado em R$ {SUPPORTER_FEE}
        </p>
      )}

      {/* Action buttons */}
      <div className="grid grid-cols-2 gap-2">
        {editing ? (
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setEditing(false);
                setTrialEnds(toDateInput(plan.trial_ends_at));
                setNextBilling(toDateInput(plan.next_billing_date));
                setLastBilled(toDateInput(plan.last_billed_at));
                setStartedAt(toDateInput(plan.started_at));
              }}
              disabled={savingDates}
              className="text-xs"
            >
              Cancelar
            </Button>
            <Button
              size="sm"
              onClick={handleSaveDates}
              disabled={savingDates}
              className="text-xs"
            >
              {savingDates ? <Loader2 className="h-3 w-3 animate-spin" /> : "Salvar datas"}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditing(true)}
              className="text-xs"
            >
              <Calendar className="h-3 w-3 mr-1" /> Editar datas
            </Button>
            <Button
              size="sm"
              variant={isPaused ? "default" : "outline"}
              onClick={handleTogglePause}
              disabled={pausing}
              className={`text-xs ${!isPaused ? "border-amber-500/40 text-amber-600 hover:bg-amber-500/10" : ""}`}
            >
              {pausing ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : isPaused ? (
                <><Play className="h-3 w-3 mr-1" /> Reativar</>
              ) : (
                <><Pause className="h-3 w-3 mr-1" /> Pausar</>
              )}
            </Button>
          </>
        )}
      </div>

      {!editing && (
        <Button
          size="sm"
          variant="outline"
          onClick={handleExtendTrial}
          disabled={extendingTrial}
          className="w-full text-xs"
        >
          {extendingTrial ? (
            <><Loader2 className="h-3 w-3 animate-spin mr-1" /> Estendendo...</>
          ) : (
            <><Clock className="h-3 w-3 mr-1" /> Estender teste grátis +7 dias</>
          )}
        </Button>
      )}

      {!editing && Number(plan.monthly_fee) > 0 && (
        <Button
          size="sm"
          onClick={handleGenerateCharge}
          disabled={generating || isPaused}
          className="w-full text-xs bg-primary"
        >
          {generating ? (
            <><Loader2 className="h-3 w-3 animate-spin mr-1" /> Gerando...</>
          ) : (
            <><Send className="h-3 w-3 mr-1" /> Gerar cobrança agora (R$ {Number(plan.monthly_fee).toFixed(0)})</>
          )}
        </Button>
      )}

      {/* Billing history */}
      <div>
        <button
          onClick={() => setShowHistory((s) => !s)}
          className="w-full flex items-center justify-between text-xs font-bold text-muted-foreground py-2 hover:text-foreground"
        >
          <span className="flex items-center gap-1">
            <History className="h-3 w-3" /> Histórico de cobranças
          </span>
          {showHistory ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
        {showHistory && <BillingHistoryInline storeId={plan.store_id} />}
      </div>
    </div>
  );
}

function BillingHistoryInline({ storeId }: { storeId: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ["store-billing-history", storeId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("financial_transactions")
        .select("id, reference_code, amount, status, created_at, settled_at, transaction_kind, metadata")
        .eq("store_id", storeId)
        .eq("transaction_kind", "commission_charge")
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      return data || [];
    },
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-3">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!data || data.length === 0) {
    return <p className="text-[11px] text-muted-foreground py-2 text-center">Nenhuma cobrança registrada.</p>;
  }

  const statusColor = (s: string) =>
    s === "paid" || s === "settled" || s === "confirmed"
      ? "text-emerald-600 bg-emerald-500/10 border-emerald-500/30"
      : s === "pending"
        ? "text-amber-600 bg-amber-500/10 border-amber-500/30"
        : s === "overdue" || s === "failed" || s === "cancelled"
          ? "text-destructive bg-destructive/10 border-destructive/30"
          : "text-muted-foreground bg-muted border-border";

  return (
    <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
      {data.map((row: any) => (
        <div key={row.id} className="flex items-center justify-between bg-background rounded-lg p-2 border border-border/50">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold text-foreground truncate">{row.reference_code}</p>
            <p className="text-[10px] text-muted-foreground">
              {new Date(row.created_at).toLocaleDateString("pt-BR")}
              {row.settled_at && ` • pago ${new Date(row.settled_at).toLocaleDateString("pt-BR")}`}
            </p>
          </div>
          <div className="text-right">
            <p className="text-xs font-bold text-foreground">R$ {Number(row.amount).toFixed(2)}</p>
            <Badge className={`border text-[9px] ${statusColor(row.status)}`}>{row.status}</Badge>
          </div>
        </div>
      ))}
    </div>
  );
}

function PlanChangeRequestCard({ request, storeName, onProcessed }: {
  request: any; storeName: string; onProcessed: () => void;
}) {
  const [processing, setProcessing] = useState(false);
  const [notes, setNotes] = useState("");
  const [showNotes, setShowNotes] = useState(false);

  const handleApprove = async () => {
    setProcessing(true);
    try {
      const { error } = await supabase.rpc("approve_plan_change", {
        _request_id: request.id,
        _admin_notes: notes || null,
      });
      if (error) throw error;
      toast.success(`Plano de "${storeName}" alterado com sucesso!`);
      onProcessed();
    } catch (err: any) {
      toast.error(err.message || "Erro ao aprovar.");
    } finally {
      setProcessing(false);
    }
  };

  const handleReject = async () => {
    if (!notes.trim()) {
      toast.error("Informe o motivo da recusa.");
      setShowNotes(true);
      return;
    }
    setProcessing(true);
    try {
      const { error } = await supabase.rpc("reject_plan_change", {
        _request_id: request.id,
        _admin_notes: notes,
      });
      if (error) throw error;
      toast.success(`Solicitação de "${storeName}" recusada.`);
      onProcessed();
    } catch (err: any) {
      toast.error(err.message || "Erro ao recusar.");
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div className="bg-card rounded-2xl border-2 border-amber-500/20 p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-amber-500/10 flex items-center justify-center">
            <Store className="h-4 w-4 text-amber-500" />
          </div>
          <div>
            <p className="text-sm font-bold text-foreground">{storeName}</p>
            <p className="text-[10px] text-muted-foreground">
              Solicitado em {new Date(request.requested_at).toLocaleDateString("pt-BR")}
            </p>
          </div>
        </div>
        <Badge className="bg-amber-500/10 text-amber-600 border-amber-500/30 border">
          Pendente
        </Badge>
      </div>

      <div className="flex items-center gap-3 bg-muted/30 rounded-xl p-3">
        <div className="flex-1 text-center">
          <p className="text-[10px] text-muted-foreground uppercase font-semibold">Plano Atual</p>
          <p className="text-sm font-bold text-foreground">{FALLBACK_LABELS[request.current_plan_type as PlanType]}</p>
          <p className="text-xs text-muted-foreground">R$ {Number(request.current_monthly_fee).toFixed(0)}/mês</p>
        </div>
        <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />
        <div className="flex-1 text-center">
          <p className="text-[10px] text-muted-foreground uppercase font-semibold">Novo Plano</p>
          <p className="text-sm font-bold text-primary">{FALLBACK_LABELS[request.requested_plan_type as PlanType]}</p>
          <p className="text-xs text-muted-foreground">
            R$ {Number(request.requested_monthly_fee).toFixed(0)}/mês
            {request.requested_commission_rate > 0 && ` + ${request.requested_commission_rate}%`}
          </p>
        </div>
      </div>

      {showNotes && (
        <Textarea
          placeholder="Observações (obrigatório para recusa)..."
          value={notes}
          onChange={e => setNotes(e.target.value)}
          className="text-sm"
          rows={2}
        />
      )}

      {!showNotes && (
        <button
          onClick={() => setShowNotes(true)}
          className="text-xs text-primary font-semibold"
        >
          + Adicionar observação
        </button>
      )}

      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          className="flex-1 text-destructive border-destructive/30 hover:bg-destructive/10"
          disabled={processing}
          onClick={handleReject}
        >
          <XCircle className="h-4 w-4 mr-1" />
          Recusar
        </Button>
        <Button
          size="sm"
          className="flex-1"
          disabled={processing}
          onClick={handleApprove}
        >
          {processing ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <CheckCircle2 className="h-4 w-4 mr-1" />}
          Aprovar e Aplicar
        </Button>
      </div>
    </div>
  );
}
