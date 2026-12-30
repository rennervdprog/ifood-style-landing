import { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/utils";
import {
  Receipt, Banknote, CreditCard, Smartphone, Loader2,
  Clock, ArrowDownCircle, ArrowUpCircle, ChevronRight,
  ChevronDown, Package, Lock, Unlock, BarChart3,
  Ban, XCircle, Search, Undo2, CheckCircle2, Info, Ticket,
} from "lucide-react";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";
import { PdvCancelSaleDialog } from "./PdvCancelSaleDialog";
import { managerPinRequired } from "@/pages/pdv/state/pdvManagerPinActions";
import { discountDetailText } from "@/pages/pdv/state/pdvDiscountReason";
import { PdvRefundItemsDialog } from "./PdvRefundItemsDialog";
import { ApparelReturnDialog } from "@/pages/pdv/apparel/ApparelReturnDialog";
import { apparelLineLabel, apparelVariantFromLine, apparelVariantLabel, apparelColorDot } from "@/pages/pdv/apparel/apparelVariant";
import {
  usePdvSessionMovements,
  calcPdvTurnoResumo,
} from "./usePdvTurnoResumo";
import {
  countSales,
  mergeSaleMovements,
} from "@/lib/pdvReconciliacao";
import { formatKg } from "@/lib/pdvPesoEstoque";
import {
  PDV_FRESH_QUERY_OPTIONS,
  invalidatePdvFreshData,
  pdvFreshGate,
  pdvFreshGateAll,
} from "@/lib/pdvFreshData";
import { PdvUpdatingBadge } from "@/components/pdv/PdvFreshState";
import { tabSaleContextLabel } from "@/lib/pdvOperatorAttribution";
import {
  closingDispositionLabel,
  closingPendencyCents,
  isOpenClosingPendency,
} from "@/pages/pdv/fechamentoCego";

const PAYMENT_LABELS: Record<string, { label: string; icon: any; color: string }> = {
  dinheiro:           { label: "Dinheiro",       icon: Banknote,   color: "text-emerald-500" },
  maquininha_credito: { label: "Crédito",        icon: CreditCard, color: "text-blue-500" },
  maquininha_debito:  { label: "Débito",         icon: CreditCard, color: "text-indigo-500" },
  // Item 6: Pix do PDV e manual (sem QR/chave do sistema).
  maquininha_pix:     { label: "Pix manual",     icon: Smartphone, color: "text-primary" },
  pix_manual:         { label: "Pix manual",     icon: Smartphone, color: "text-primary" },
  pix:                { label: "Pix manual",     icon: Smartphone, color: "text-primary" },
  vale_credito:       { label: "Vale-crédito",   icon: Ticket,     color: "text-primary" },
};

const VOUCHER_EVENT_LABELS: Record<string, string> = {
  issue: "Vale emitido",
  redeem: "Vale resgatado",
  refund: "Saldo devolvido ao vale",
  expire: "Vale expirado",
  cancel: "Vale cancelado",
};

/** Motivos de sangria/suprimento em portugues (slug gravado -> rotulo). */
const REASON_LABELS: Record<string, string> = {
  cofre: "Cofre",
  despesa: "Despesa",
  fornecedor: "Pagamento a fornecedor",
  retirada_dono: "Retirada do dono",
  troco_inicial: "Troco inicial",
  reforco_troco: "Troco",
  deposito: "Depósito",
  outro: "Outro",
};

/** Descricao legivel: "reforco_troco — obs" vira "Troco — obs". */
function movementDetail(m: any): string | null {
  const reason = m?.reason_category ? REASON_LABELS[m.reason_category] : null;
  const desc = typeof m?.description === "string" ? m.description.trim() : "";
  if (reason && desc) {
    const rest = desc.startsWith(m.reason_category)
      ? desc.slice(m.reason_category.length).replace(/^\s*[—-]\s*/, "")
      : desc === m.reason_category ? "" : desc;
    return rest ? `${reason} — ${rest}` : reason;
  }
  if (reason) return reason;
  if (desc && REASON_LABELS[desc]) return REASON_LABELS[desc];
  return desc || null;
}

/** Nomes dos operadores da loja (id -> nome), 1 query compartilhada. */
function useOperatorNames(storeId?: string) {
  const { data } = useQuery<Record<string, string>>({
    queryKey: ["pdv-operator-names", storeId],
    queryFn: async () => {
      const { data } = await (supabase.from("pdv_operators" as any) as any)
        .select("id, name").eq("store_id", storeId);
      const map: Record<string, string> = {};
      (data || []).forEach((o: any) => { if (o?.id) map[o.id] = o.name || "Operador"; });
      return map;
    },
    enabled: !!storeId,
    staleTime: 5 * 60_000,
  });
  return data || {};
}

/**
 * Quem autorizou o desconto de cada venda (order_id -> nome), lido do
 * evento de Auditoria gravado pelo servidor na transação da venda
 * (desconto_venda/desconto_acima_limite, reference_id = venda). Sem
 * PIN não há autorizador e o mapa fica sem a venda.
 */
function useDiscountAuthorizers(orderIds: string[]) {
  const key = orderIds.slice().sort().join(",");
  const { data } = useQuery<Record<string, string>>({
    queryKey: ["pdv-discount-authorizers", key],
    queryFn: async () => {
      if (!orderIds.length) return {};
      const { data } = await (supabase as any).from("pdv_audit_events")
        .select("reference_id, authorized_by_name")
        .in("event_type", ["desconto_venda", "desconto_acima_limite"])
        .in("reference_id", orderIds)
        .not("authorized_by_name", "is", null);
      const map: Record<string, string> = {};
      (data || []).forEach((e: any) => {
        if (e?.reference_id && e?.authorized_by_name) {
          map[e.reference_id] = e.authorized_by_name;
        }
      });
      return map;
    },
    enabled: orderIds.length > 0,
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  return data ?? {};
}

/** Fase 4 item 4.8 (F6-estática): defaults antes hardcoded. */
const HISTORICO_DEFAULT_LIMIT = 100;
const HISTORICO_REFETCH_MS = 30_000;
const SESSIONS_LIST_DEFAULT_LIMIT = 30;

const formatTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

// ─── Histórico de movimentações ──────────────────────────────────────────────

type FilterType = "all" | "sale" | "sangria" | "suprimento" | "canceladas" | "vales";

interface HistoricoProps {
  storeId?: string;
  sessionId?: string;
  session?: { opened_at?: string; opening_amount?: number | string } | null;
  operatorName?: string | null;
  /** Operador ativo no terminal — autoria da devolução na Auditoria. */
  operatorId?: string | null;
  limit?: number;
  onViewTurnos?: () => void;
  /** Quando true, exibe botão de troca/devolução do PDV Boutique. */
  isApparel?: boolean;
}

export const PdvHistorico = ({
  storeId, sessionId, session, operatorName, operatorId, limit = HISTORICO_DEFAULT_LIMIT, onViewTurnos, isApparel = false,
}: HistoricoProps) => {
  const queryClient = useQueryClient();
  const operatorNames = useOperatorNames(storeId);
  // Aba do gerente: cancelar/reembolsar pedem PIN conforme a loja.
  const { data: managerPinSettings } = useQuery({
    queryKey: ["pdv-manager-pin-settings", storeId],
    enabled: !!storeId,
    queryFn: async () => {
      const { data } = await supabase.from("stores").select("settings").eq("id", storeId!).maybeSingle();
      return (data as any)?.settings || null;
    },
  });
  const [filter, setFilter] = useState<FilterType>("all");
  const [methodFilter, setMethodFilter] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<{ id: string; total: number } | null>(null);
  const [returnOrderId, setReturnOrderId] = useState<string | null>(null);
  const [refundOrderId, setRefundOrderId] = useState<string | null>(null);
  const [voucherOpen, setVoucherOpen] = useState(true);

  const movementsQuery = useQuery({
    queryKey: ["pdv-historico", storeId, sessionId, limit],
    queryFn: async () => {
      let q = (supabase.from("pdv_movements" as any) as any)
        .select("*").order("created_at", { ascending: false }).limit(limit);
      if (sessionId) q = q.eq("session_id", sessionId);
      else if (storeId) q = q.eq("store_id", storeId);
      const { data } = await q;
      return (data || []) as any[];
    },
    enabled: !!(storeId || sessionId),
    ...PDV_FRESH_QUERY_OPTIONS,
    refetchInterval: HISTORICO_REFETCH_MS,
  });
  const movements = movementsQuery.data ?? [];

  // Item 4: eventos de vale (emitido/resgatado/estornado/expirado/
  // cancelado) no histórico. Troca/devolução aparecem na Auditoria
  // e o vale gerado/resgatado aqui, com saldo antes/depois.
  const voucherHistoryQuery = useQuery({
    queryKey: ["pdv-voucher-history", storeId],
    enabled: !!storeId,
    ...PDV_FRESH_QUERY_OPTIONS,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc(
        "pdv_voucher_history",
        { _store_id: storeId, _limit: 30 },
      );
      if (error) {
        if (isMissingRpcError(error)) return { pendingMigration: true, rows: [] as any[] };
        throw error;
      }
      return { pendingMigration: false, rows: (data || []) as any[] };
    },
  });
  const voucherEvents = voucherHistoryQuery.data?.rows ?? [];

  // Reembolsos do turno (parcial por item + boutique): líquido do
  // cabeçalho = vendas − reembolsos. Pré-migration: zero, sem quebrar.
  const refundsQuery = useQuery({
    queryKey: ["pdv-historico-refunds", storeId, sessionId],
    enabled: !!storeId,
    ...PDV_FRESH_QUERY_OPTIONS,
    queryFn: async () => {
      let totalCents = 0;
      for (const table of ["pdv_sale_refunds", "apparel_refunds"]) {
        let q = (supabase as any).from(table)
          .select("total_cents").eq("store_id", storeId).eq("status", "active");
        if (sessionId) q = q.eq("session_id", sessionId);
        const { data, error } = await q;
        if (!error) {
          totalCents += (data || []).reduce(
            (sum: number, r: any) => sum + Number(r.total_cents || 0), 0);
        }
      }
      return totalCents / 100;
    },
  });
  const refundsTotal = refundsQuery.data ?? 0;

  const orderIds = useMemo(
    () => movements.filter((m: any) => m.order_id).map((m: any) => m.order_id),
    [movements]
  );

  const ordersMapQuery = useQuery<Record<string, any>>({
    queryKey: ["pdv-historico-orders", orderIds.slice().sort().join(",")],
    queryFn: async () => {
      if (!orderIds.length) return {};
      const { data } = await (supabase as any).from("orders")
        .select("id,status,metadata,subtotal,pdv_discount,pdv_discount_reason_category,pdv_discount_reason_text,total_price,payment_method,payments,table_identifier,pdv_tab_id,order_items(quantity,unit_price,addons,observations,metadata,variant_id,products(name),product_variants(size,color,sku))")
        .in("id", orderIds);
      const map: Record<string, any> = {};
      (data || []).forEach((o: any) => { map[o.id] = o; });
      return map;
    },
    enabled: orderIds.length > 0,
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const ordersMap = ordersMapQuery.data ?? {};
  const discountAuthorizers = useDiscountAuthorizers(orderIds);
  // Item 1: KPI e lista só pintam com dado desta abertura (cache de
  // antes da venda/cancelamento vira skeleton, não número velho).
  const fresh = pdvFreshGateAll([movementsQuery, ordersMapQuery]);
  const isLoading = fresh.showSkeleton;

  const kpis = useMemo(() => {
    // Exclui vendas canceladas (continuam com type='sale' no movimento).
    const sales = movements.filter(
      (m: any) => m.type === "sale" && ordersMap[m.order_id]?.status !== "cancelado"
    );
    const total = sales.reduce((s: number, m: any) => s + Number(m.amount), 0);
    const cash = sales.filter((m: any) => m.payment_method === "dinheiro")
      .reduce((s: number, m: any) => s + Number(m.amount), 0);
    const sangria = movements.filter((m: any) => m.type === "sangria")
      .reduce((s: number, m: any) => s + Number(m.amount), 0);
    const suprimento = movements.filter((m: any) => m.type === "suprimento")
      .reduce((s: number, m: any) => s + Number(m.amount), 0);
    // Vendas = pedidos distintos, não movimentos (venda dividida gera um
    // movimento por forma de pagamento, mas é uma venda só).
    const salesCount = countSales(sales);
    // Item 6: bruto/desconto por PEDIDO distinto (perna dividida não
    // duplica) e vale resgatado separado do dinheiro — vale/Pix/
    // cartão nunca entram no KPI Dinheiro nem no esperado da gaveta.
    const seenOrders = new Set<string>();
    let gross = 0;
    let discount = 0;
    let serviceFee = 0;
    for (const m of sales) {
      const oid = m.order_id ? String(m.order_id) : null;
      if (!oid || seenOrders.has(oid)) continue;
      seenOrders.add(oid);
      const order = ordersMap[oid];
      if (!order) continue;
      gross += Number(order.subtotal ?? order.total_price ?? 0);
      discount += Number(order.pdv_discount ?? 0);
      // QA8: taxa de serviço por pedido distinto (perna dividida não
      // duplica), pra equação fechar: bruto − desconto + taxa = total.
      serviceFee += Number(order.metadata?.service_fee ?? 0) || 0;
    }
    const voucherRedeemed = sales
      .filter((m: any) => m.payment_method === "vale_credito")
      .reduce((sum: number, m: any) => sum + Number(m.amount), 0);
    const nonCash = sales
      .filter((m: any) => m.payment_method !== "dinheiro")
      .reduce((sum: number, m: any) => sum + Number(m.amount), 0);
    return {
      count: salesCount, total, avg: salesCount ? total / salesCount : 0,
      cash, sangria, suprimento, gross, discount, serviceFee, voucherRedeemed, nonCash,
    };
  }, [movements, ordersMap]);

  const openedAt = session?.opened_at ? new Date(session.opened_at) : null;
  const durMin = openedAt ? Math.max(0, Math.round((Date.now() - openedAt.getTime()) / 60000)) : 0;
  const durStr = durMin < 60 ? `${durMin}min` : `${Math.floor(durMin / 60)}h ${durMin % 60}min`;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return movements.filter((m: any) => {
      if (filter === "vales") return false;
      if (filter === "sale" && m.type !== "sale") return false;
      if (filter === "sangria" && m.type !== "sangria") return false;
      if (filter === "suprimento" && m.type !== "suprimento") return false;
      if (filter === "canceladas") {
        if (m.type !== "sale") return false;
        const o = ordersMap[m.order_id];
        if (!o || o.status !== "cancelado") return false;
      }
      if (methodFilter && m.type === "sale" && m.payment_method !== methodFilter) return false;
      if (q) {
        const items = (ordersMap[m.order_id]?.order_items || [])
          .map((it: any) => it.products?.name || "").join(" ");
        const hay = [String(m.amount ?? ""), m.description || "", m.payment_method || "", items,
          tabSaleContextLabel(ordersMap[m.order_id]) || ""]
          .join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [movements, filter, methodFilter, search, ordersMap]);

  const groups = useMemo(() => {
    // Item 5 (19/12): a lista mostra a VENDA uma vez (pernas da
    // dividida juntas, com o total), igual ao cabeçalho. Com filtro
    // por forma de pagamento, cada perna aparece (é o recorte pedido).
    const rows = methodFilter ? filtered : mergeSaleMovements(filtered);
    const g = new Map<string, any[]>();
    rows.forEach((m: any) => {
      const h = String(new Date(m.created_at).getHours()).padStart(2, "0") + ":00";
      if (!g.has(h)) g.set(h, []);
      g.get(h)!.push(m);
    });
    return Array.from(g.entries());
  }, [filtered, methodFilter]);

  return (
    <div className="flex flex-col h-full">
      <div className="sticky top-0 z-10 bg-background border-b border-border">
        <div className="p-3 space-y-2">
          {session && (
            <div className="flex items-center gap-2">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/10 flex items-center justify-center shrink-0">
                <Unlock className="h-4 w-4 text-emerald-500" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs text-muted-foreground uppercase font-bold tracking-wider">Turno atual</p>
                <p className="text-sm font-bold text-foreground break-words">
                  Operador: {operatorName || "Operador"} · aberto há {durStr}
                </p>
              </div>
              {onViewTurnos && (
                <button onClick={onViewTurnos}
                  className="shrink-0 text-xs font-bold text-primary bg-primary/10 hover:bg-primary/15 px-2 py-1 rounded-lg">
                  Turnos anteriores
                </button>
              )}
            </div>
          )}

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar -mx-3 px-3 pb-0.5">
            {isLoading ? (
              <>
                {[0, 1, 2, 3].map(i => (
                  <div key={i} className="shrink-0 bg-card border border-border/50 rounded-xl px-2.5 py-1.5 min-w-20 animate-pulse">
                    <div className="h-2 w-10 rounded bg-muted/60" />
                    <div className="h-3.5 w-14 rounded bg-muted/60 mt-1.5" />
                  </div>
                ))}
              </>
            ) : (
              <>
                <Kpi label="Vendas" value={String(kpis.count)} />
                <Kpi label="Total" value={formatBRL(kpis.total)} tone="emerald" />
                <Kpi label="Ticket" value={formatBRL(kpis.avg)} />
                <Kpi label="Dinheiro" value={formatBRL(kpis.cash)} />
                {kpis.gross > 0 && <Kpi label="Bruto" value={formatBRL(kpis.gross)} />}
                {kpis.discount > 0 && <Kpi label="Desconto" value={`−${formatBRL(kpis.discount)}`} tone="red" />}
                {/* QA8: depois do desconto, na ordem da equação
                    bruto − desconto + taxa de serviço = total. */}
                {kpis.serviceFee > 0 && <Kpi label="Taxa serviço" value={`+${formatBRL(kpis.serviceFee)}`} />}
                {kpis.voucherRedeemed > 0 && <Kpi label="Vale resgatado" value={formatBRL(kpis.voucherRedeemed)} />}
                {kpis.nonCash > 0 && <Kpi label="Pix/cartão/vale" value={formatBRL(kpis.nonCash)} />}
                {refundsTotal > 0 && <Kpi label="Reembolsos" value={`−${formatBRL(refundsTotal)}`} tone="red" />}
                {refundsTotal > 0 && <Kpi label="Líquido" value={formatBRL(kpis.total - refundsTotal)} tone="emerald" />}
                {kpis.sangria > 0 && <Kpi label="Sangria" value={`−${formatBRL(kpis.sangria)}`} tone="red" />}
                {kpis.suprimento > 0 && <Kpi label="Supr." value={`+${formatBRL(kpis.suprimento)}`} tone="blue" />}
              </>
            )}
          </div>

          {/* D7: os KPIs acima são calculados sobre a lista truncada em
              `limit` — quando a lista enche, avisar que pode haver mais
              movimentos fora da conta. */}
          <PdvUpdatingBadge show={fresh.showUpdating} />
          {!isLoading && movements.length === limit && (
            <p className="flex items-center gap-1.5 text-xs text-foreground bg-card border border-border/50 rounded-lg px-2.5 py-1.5">
              <Info className="h-3.5 w-3.5 shrink-0 text-primary" />
              {`Exibindo os ${limit} mais recentes — os KPIs acima consideram só estes.`}
            </p>
          )}
        </div>

        <div className="px-3 pb-2 space-y-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar item, valor, descrição..."
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg bg-muted/40 border border-border/50 focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {([
              { id: "all", label: "Tudo" },
              { id: "sale", label: "Vendas" },
              { id: "sangria", label: "Sangrias" },
              { id: "suprimento", label: "Suprimentos" },
              { id: "canceladas", label: "Canceladas" },
              { id: "vales", label: "Vales" },
            ] as { id: FilterType; label: string }[]).map(f => (
              <button key={f.id} onClick={() => { setFilter(f.id); if (f.id !== "all" && f.id !== "sale") setMethodFilter(null); }}
                className={`shrink-0 text-xs font-bold px-2.5 py-1 rounded-full border transition-colors ${
                  filter === f.id
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-card text-muted-foreground border-border/50 hover:text-foreground"
                }`}>{f.label}</button>
            ))}
            <span className="w-px h-4 bg-border/50 mx-1 shrink-0" />
            {Object.entries(PAYMENT_LABELS)
              .filter(([id]) => ["dinheiro", "maquininha_credito", "maquininha_debito", "maquininha_pix", "vale_credito"].includes(id))
              .map(([id, pm]) => {
              const active = methodFilter === id;
              const Icon = pm.icon;
              return (
                <button key={id} onClick={() => setMethodFilter(active ? null : id)}
                  className={`shrink-0 text-xs font-bold px-2 py-1 rounded-full border inline-flex items-center gap-1 transition-colors ${
                    active
                      ? "bg-primary/15 text-primary border-primary/30"
                      : "bg-card text-muted-foreground border-border/50 hover:text-foreground"
                  }`}>
                  <Icon className={`h-3 w-3 ${pm.color}`} />{pm.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {isLoading ? (
          <div className="space-y-2">
            {[0, 1, 2].map(i => <div key={i} className="h-16 rounded-xl bg-muted/40 animate-pulse" />)}
          </div>
        ) : movements.length === 0 ? (
          <div className="text-center py-10 text-muted-foreground">
            <Receipt className="h-10 w-10 mx-auto mb-2 opacity-30" />
            <p className="text-sm font-medium">Nenhuma movimentação</p>
            <p className="text-xs mt-1">Vendas, sangrias e suprimentos aparecem aqui</p>
          </div>
        ) : filter === "vales" ? (
          <p className="text-xs text-muted-foreground px-1">
            Eventos de vale-crédito abaixo. Vendas ficam nas outras abas.
          </p>
        ) : filtered.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">
            <p className="text-xs">Nenhum resultado para os filtros aplicados.</p>
          </div>
        ) : (
          <>
          {filter === "canceladas" && (
            <p className="text-xs font-bold text-muted-foreground px-1" role="status">
              {countSales(filtered)} venda{countSales(filtered) !== 1 ? "s" : ""} cancelada{countSales(filtered) !== 1 ? "s" : ""} · {formatBRL(filtered.reduce((sum: number, m: any) => sum + Number(m.amount || 0), 0))}
            </p>
          )}
          {groups.map(([hour, items]) => {
            const hourSales = items.filter((m: any) => m.type === "sale");
            const hourTotal = hourSales.reduce((s: number, m: any) => s + Number(m.amount), 0);
            const hourCount = countSales(hourSales);
            return (
              <div key={hour} className="space-y-1.5">
                <div className="flex items-center gap-2 px-1">
                  <span className="text-xs font-black text-muted-foreground uppercase tracking-wider tabular-nums">{hour}</span>
                  <span className="h-px flex-1 bg-border/40" />
                  {hourSales.length > 0 && (
                    <span className="text-xs font-bold text-muted-foreground">
                      {hourCount} venda{hourCount !== 1 ? "s" : ""} · {formatBRL(hourTotal)}
                    </span>
                  )}
                </div>
                {items.map((m: any) => (
                  <MovementRow
                    key={m.id}
                    m={m}
                    operatorName={(m.operator_id ? operatorNames[m.operator_id] : undefined) || ordersMap[m.order_id]?.metadata?.cashier_operator_name || undefined}
                    order={ordersMap[m.order_id]}
                    discountAuthorizerName={m.order_id ? discountAuthorizers[m.order_id] : undefined}
                    expanded={expandedId === m.id}
                    onToggle={() => setExpandedId(expandedId === m.id ? null : m.id)}
                    onCancel={(id: string, total: number) => setCancelTarget({ id, total })}
                    onReturn={isApparel ? (id: string) => setReturnOrderId(id) : undefined}
                    onRefund={(id: string) => setRefundOrderId(id)}
                  />
                ))}
              </div>
            );
          })}
          </>
        )}
      </div>

      {filter === "vales" && (voucherEvents.length > 0 || voucherHistoryQuery.data?.pendingMigration) && (
        <div className="border-t border-border/50 p-3 space-y-2 shrink-0">
          <button
            type="button"
            onClick={() => setVoucherOpen((v) => !v)}
            aria-expanded={voucherOpen}
            className="flex min-h-11 w-full items-center gap-1.5 text-xs font-black uppercase tracking-wider text-muted-foreground"
          >
            <Ticket className="h-3.5 w-3.5 text-primary" /> Vale-crédito ({voucherEvents.length})
            <ChevronDown className={`ml-auto h-4 w-4 transition-transform ${voucherOpen ? "rotate-180" : ""}`} />
          </button>
          {voucherOpen && (<>
          {voucherHistoryQuery.data?.pendingMigration ? (
            <p className="text-xs text-muted-foreground">
              Histórico do vale aguarda a atualização do banco.
            </p>
          ) : (
            <div className="space-y-1.5 max-h-[38dvh] overflow-y-auto pr-0.5">
              {voucherEvents.map((e: any) => (
                <div
                  key={e.id}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border/50 bg-card px-3 py-2"
                >
                  <div className="min-w-0 text-xs">
                    <p className="font-bold break-words">
                      {VOUCHER_EVENT_LABELS[e.type] || e.type} · {e.code}
                    </p>
                    <p className="text-muted-foreground">
                      {formatDateTime(e.created_at)}
                      {e.balance_before_cents != null && e.balance_after_cents != null
                        ? ` · saldo ${formatBRL(Number(e.balance_before_cents) / 100)} → ${formatBRL(Number(e.balance_after_cents) / 100)}`
                        : ""}
                    </p>
                  </div>
                  <span className="text-sm font-black tabular-nums">
                    {formatBRL(Number(e.amount_cents || 0) / 100)}
                  </span>
                </div>
              ))}
            </div>
          )}
          </>)}
        </div>
      )}

      <PdvCancelSaleDialog
        open={!!cancelTarget}
        orderId={cancelTarget?.id ?? null}
        orderTotal={cancelTarget?.total ?? 0}
        operatorId={operatorId ?? null}
        operatorName={operatorName ?? null}
        managerPinRequired={managerPinRequired(managerPinSettings, "cancelar_venda")}
        onClose={() => setCancelTarget(null)}
        onDone={() => {
          queryClient.invalidateQueries({ queryKey: ["pdv-historico"] });
          queryClient.invalidateQueries({ queryKey: ["pdv-historico-orders"] });
          queryClient.invalidateQueries({ queryKey: ["pdv-movements"] });
          invalidatePdvFreshData(queryClient);
        }}
      />
      <PdvRefundItemsDialog
        open={!!refundOrderId}
        orderId={refundOrderId}
        operatorId={operatorId ?? null}
        operatorName={operatorId ? operatorName ?? null : null}
        managerPinRequired={managerPinRequired(managerPinSettings, "reembolso")}
        onClose={() => setRefundOrderId(null)}
        onDone={() => {
          queryClient.invalidateQueries({ queryKey: ["pdv-historico"] });
          queryClient.invalidateQueries({ queryKey: ["pdv-historico-orders"] });
          queryClient.invalidateQueries({ queryKey: ["pdv-historico-refunds"] });
          queryClient.invalidateQueries({ queryKey: ["pdv-movements"] });
          invalidatePdvFreshData(queryClient);
        }}
      />
      <ApparelReturnDialog
        open={!!returnOrderId}
        orderId={returnOrderId}
        operatorId={operatorId ?? null}
        operatorName={operatorId ? operatorName ?? null : null}
        onClose={() => setReturnOrderId(null)}
        onDone={() => {
          queryClient.invalidateQueries({ queryKey: ["pdv-historico"] });
          queryClient.invalidateQueries({ queryKey: ["pdv-historico-orders"] });
          queryClient.invalidateQueries({ queryKey: ["apparel-variants", storeId] });
          invalidatePdvFreshData(queryClient);
        }}
      />
    </div>
  );
};

// ─── Chip de KPI ────────────────────────────────────────────────────────────

const Kpi = ({
  label, value, tone = "neutral",
}: {
  label: string; value: string; tone?: "neutral" | "emerald" | "red" | "blue";
}) => {
  const cls =
    tone === "emerald" ? "text-emerald-500"
    : tone === "red" ? "text-red-500"
    : tone === "blue" ? "text-blue-500"
    : "text-foreground";
  return (
    <div className="shrink-0 bg-card border border-border/50 rounded-xl px-2.5 py-1.5 min-w-20">
      <p className="text-xs text-muted-foreground uppercase font-bold leading-none">{label}</p>
      <p className={`text-xs font-black tabular-nums mt-0.5 ${cls}`}>{value}</p>
    </div>
  );
};

// ─── Linha de movimentação ──────────────────────────────────────────────────

const MovementRow = ({
  m, order, expanded, onToggle, onCancel, onReturn, onRefund, operatorName,
  discountAuthorizerName,
}: {
  m: any; order: any; expanded: boolean; onToggle: () => void;
  onCancel: (id: string, total: number) => void;
  onReturn?: (id: string) => void;
  onRefund?: (id: string) => void;
  operatorName?: string;
  /** Gerente que autorizou o desconto (evento de Auditoria da venda). */
  discountAuthorizerName?: string;
}) => {
  const isSale = m.type === "sale";
  const isSangria = m.type === "sangria";
  // Retorno de dinheiro NUNCA é suprimento: reembolso e cancelamento
  // têm rótulo próprio (item 2, 20/12).
  const movementLabel =
    m.type === "refund" ? "Reembolso"
    : m.type === "refund_cancel" ? "Cancelamento de reembolso"
    : m.type === "cancellation" ? "Cancelamento de venda"
    : isSangria ? "Sangria"
    : "Suprimento";
  const canceled = isSale && order?.status === "cancelado";
  const legs: { method: string; amount: number }[] =
    Array.isArray(m.legs) && m.legs.length > 0
      ? m.legs
      : isSale
        ? [{ method: m.payment_method, amount: Number(m.amount || 0) }]
        : [];
  const isSplit = legs.length > 1;
  const pm = isSale
    ? isSplit
      ? { label: "Dividido", icon: Receipt, color: "text-muted-foreground" }
      : (PAYMENT_LABELS[m.payment_method] || { label: m.payment_method || "—", icon: Receipt, color: "text-muted-foreground" })
    : null;
  const MethodIcon = pm?.icon;
  const LeftIcon = isSale ? Receipt : m.type === "refund" || m.type === "cancellation" ? Undo2 : isSangria ? ArrowDownCircle : ArrowUpCircle;
  const borderColor = canceled
    ? "border-l-muted-foreground/40"
    : isSale ? "border-l-emerald-500"
    : isSangria ? "border-l-red-500"
    : "border-l-blue-500";
  const iconBg = canceled
    ? "bg-muted/40"
    : isSale ? "bg-emerald-500/10"
    : isSangria ? "bg-red-500/10"
    : "bg-blue-500/10";
  const iconColor = canceled
    ? "text-muted-foreground"
    : isSale ? "text-emerald-500"
    : isSangria ? "text-red-500"
    : "text-blue-500";
  const amountColor = canceled
    ? "text-muted-foreground line-through"
    : isSale ? "text-emerald-500"
    : isSangria ? "text-red-500"
    : "text-blue-500";
  const amountPrefix = isSangria || m.type === "refund" ? "−" : isSale || m.type === "cancellation" ? "" : "+";

  const itemQtyLabel = (it: any) => {
    const grams = Number(it.metadata?.weight_grams) || 0;
    return grams > 0 ? formatKg((grams / 1000) * Number(it.quantity || 1)) : `${it.quantity}x`;
  };
  const tabContext = isSale ? tabSaleContextLabel(order) : null;
  const discountDetail = discountDetailText(
    order?.pdv_discount_reason_category,
    order?.pdv_discount_reason_text,
    discountAuthorizerName,
  );
  const itemsPreview = order?.order_items?.length
    ? order.order_items.slice(0, 3)
        .map((it: any) => `${itemQtyLabel(it)} ${apparelLineLabel(it)}`).join(", ")
      + (order.order_items.length > 3 ? "…" : "")
    : null;

  // QA9b: movimento que não é venda (sangria/suprimento/reembolso/
  // cancelamento) também expande, com o detalhe completo — antes a
  // linha era morta e o motivo/operador só apareciam truncados.
  const rawDescription =
    typeof m.description === "string" ? m.description.trim() : "";
  // Legado: motivo gravado como slug prefixando a descrição
  // ("reforco_troco — obs"), sem reason_category separado.
  const slugPrefix = Object.keys(REASON_LABELS).find(
    (slug) =>
      rawDescription === slug ||
      rawDescription.startsWith(`${slug} — `) ||
      rawDescription.startsWith(`${slug} - `),
  );
  const reasonLabel = m.reason_category
    ? REASON_LABELS[m.reason_category] || m.reason_category
    : slugPrefix
      ? REASON_LABELS[slugPrefix]
      : null;
  const descriptionText = (() => {
    if (!rawDescription) return null;
    const prefix = m.reason_category || slugPrefix;
    if (prefix && rawDescription.startsWith(prefix)) {
      const rest = rawDescription
        .slice(prefix.length)
        .replace(/^\s*[—-]\s*/, "")
        .trim();
      return rest || null;
    }
    return rawDescription;
  })();
  const movementDetailRows: [string, string][] = isSale
    ? []
    : (
        [
          ["Motivo", reasonLabel],
          ["Descrição", descriptionText],
          ["Operador", operatorName || "Não informado"],
          ["Data", m.created_at ? formatDateTime(m.created_at) : null],
          ["Valor", `${amountPrefix}${formatBRL(Number(m.amount || 0))}`],
        ] as [string, string | null][]
      ).filter((row): row is [string, string] => !!row[1]);

  return (
    <div className={`rounded-xl bg-card border border-border/50 border-l-4 ${borderColor} ${canceled ? "opacity-70" : ""}`}>
      <button
        onClick={onToggle}
        aria-expanded={expanded}
        className="w-full flex items-center gap-3 p-3 text-left"
      >
        <div className={`w-9 h-9 rounded-xl ${iconBg} flex items-center justify-center shrink-0`}>
          <LeftIcon className={`h-4 w-4 ${iconColor}`} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <p className="text-sm font-bold text-foreground">
              {isSale ? "Venda" : movementLabel}
            </p>
            {canceled && (
              <span className="inline-flex items-center gap-1 text-xs font-black text-red-500 bg-red-500/10 px-1.5 py-0.5 rounded">
                <Ban className="h-2.5 w-2.5" />CANCELADA
              </span>
            )}
            {pm && MethodIcon && (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-muted-foreground bg-muted/50 px-1.5 py-0.5 rounded">
                <MethodIcon className={`h-2.5 w-2.5 ${pm.color}`} />{pm.label}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5 flex items-start gap-1">
            <Clock className="h-3 w-3 shrink-0 mt-0.5" />
            <span className="break-words">
              {formatTime(m.created_at)}
              {tabContext ? ` · ${tabContext}` : ""}{operatorName ? ` · Operador: ${operatorName}` : ""}
              {itemsPreview ? ` · ${itemsPreview}` : ""}
              {!itemsPreview && movementDetail(m) ? ` · ${movementDetail(m)}` : ""}
            </span>
          </p>
        </div>
        <div className="flex flex-col items-end gap-0.5 shrink-0">
          <p className={`text-sm font-black tabular-nums ${amountColor}`}>
            {amountPrefix}{formatBRL(Number(m.amount))}
          </p>
          <ChevronDown className={`h-3 w-3 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`} />
        </div>
      </button>

      {isSale && expanded && (
        <div className="border-t border-border/30 px-3 py-2.5 space-y-2">
          {order?.order_items?.length ? (
            <ul className="space-y-1">
              {order.order_items.map((it: any, i: number) => (
                <li key={i} className="flex items-center gap-2 text-xs">
                  <span className="font-bold text-muted-foreground min-w-6 tabular-nums">{itemQtyLabel(it)}</span>
                  <span className="flex-1 min-w-0 break-words text-foreground">
                    {it.products?.name || it.metadata?.combo_name || "Item"}
                    {Array.isArray(it.addons) && it.addons.length > 0 && (
                      <span className="block text-[11px] font-normal text-muted-foreground">
                        {it.addons
                          .map((a: any) =>
                            Number(a?.price) > 0
                              ? `${a.name} (+${formatBRL(Number(a.price))})`
                              : a?.name,
                          )
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                    {Array.isArray(it.metadata?.combo_choices) &&
                      it.metadata.combo_choices.length > 0 && (
                        <span className="block text-[11px] font-normal text-muted-foreground">
                          {it.metadata.combo_choices
                            .map((c: any) => c?.product)
                            .filter(Boolean)
                            .join(" + ")}
                        </span>
                      )}
                    {it.observations && (
                      <span className="block text-[11px] font-normal italic text-muted-foreground">
                        Obs.: {it.observations}
                      </span>
                    )}
                    {it.metadata?.operator_name && (
                      <span className="block text-[11px] font-normal text-muted-foreground">
                        lançado por {it.metadata.operator_name}
                      </span>
                    )}
                    {apparelVariantLabel(apparelVariantFromLine(it)) && (
                      <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1 font-bold [overflow-wrap:anywhere]">
                        {apparelVariantFromLine(it)?.color && (
                          <span
                            aria-hidden
                            className="inline-block h-3 w-3 shrink-0 rounded-full border border-border"
                            style={{ backgroundColor: apparelColorDot(apparelVariantFromLine(it)?.color) }}
                          />
                        )}
                        {apparelVariantLabel(apparelVariantFromLine(it))}
                      </span>
                    )}
                  </span>
                  {it.unit_price != null && (
                    <span className="text-muted-foreground tabular-nums">{formatBRL(Number(it.unit_price) * Number(it.quantity || 1))}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground italic">Sem itens registrados nesta venda.</p>
          )}
          {order && (
            <div className="border-t border-border/30 pt-2 space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Subtotal</span>
                <span className="tabular-nums">{formatBRL(Number(order.subtotal ?? m.amount ?? 0))}</span>
              </div>
              {Number(order.pdv_discount) > 0 && (
                <div className="flex justify-between gap-3 text-emerald-600">
                  <span className="break-words">
                    Desconto
                    {discountDetail ? ` · ${discountDetail}` : ""}
                  </span>
                  <span className="tabular-nums shrink-0">−{formatBRL(Number(order.pdv_discount))}</span>
                </div>
              )}
              {Number(order.metadata?.service_fee) > 0 && (
                <div className="flex justify-between text-muted-foreground">
                  <span>
                    Taxa de serviço
                    {order.metadata?.service_fee_percent
                      ? ` (${Number(order.metadata.service_fee_percent)}%)`
                      : ""}
                  </span>
                  <span className="tabular-nums">+{formatBRL(Number(order.metadata.service_fee))}</span>
                </div>
              )}
              <div className="flex justify-between font-black">
                <span>Total</span>
                <span className="tabular-nums">{formatBRL(Number(order.total_price ?? m.amount ?? 0))}</span>
              </div>
              {legs.map((leg, i) => (
                <div key={i} className="flex justify-between text-muted-foreground">
                  <span>{PAYMENT_LABELS[leg.method]?.label || leg.method || "Pagamento"}</span>
                  <span className="tabular-nums">{formatBRL(Number(leg.amount || 0))}</span>
                </div>
              ))}
            </div>
          )}
          {canceled && order?.metadata?.canceled_reason && (
            <p className="text-xs text-red-500">
              Motivo: {order.metadata.canceled_reason}
              {order.metadata.canceled_by_operator ? ` · ${order.metadata.canceled_by_operator}` : ""}
            </p>
          )}
          {!canceled && m.order_id && (
            <div className="flex justify-end gap-2">
              {onReturn && (
                <button
                  onClick={(e) => { e.stopPropagation(); onReturn(m.order_id); }}
                  className="inline-flex items-center gap-1 text-xs font-bold text-primary bg-primary/10 hover:bg-primary/15 px-2 py-1 rounded-lg"
                >
                  <Undo2 className="h-3 w-3" /> Trocar/Devolver
                </button>
              )}
              {onRefund && (
                <button
                  onClick={(e) => { e.stopPropagation(); onRefund(m.order_id); }}
                  className="inline-flex items-center gap-1 text-xs font-bold text-primary bg-primary/10 hover:bg-primary/15 px-2 py-1 rounded-lg"
                >
                  <Undo2 className="h-3 w-3" /> Reembolsar itens
                </button>
              )}
              <button
                onClick={(e) => { e.stopPropagation(); onCancel(m.order_id, Number(m.amount)); }}
                className="inline-flex items-center gap-1 text-xs font-bold text-red-500 bg-red-500/10 hover:bg-red-500/15 px-2 py-1 rounded-lg"
              >
                <XCircle className="h-3 w-3" /> Cancelar venda
              </button>
            </div>
          )}
        </div>
      )}

      {!isSale && expanded && (
        <div className="border-t border-border/30 px-3 py-2.5 space-y-1 text-xs">
          {movementDetailRows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3">
              <span className="text-muted-foreground shrink-0">{label}</span>
              <span
                className={`text-right break-words ${
                  label === "Valor"
                    ? `font-black tabular-nums ${amountColor}`
                    : "font-semibold text-foreground"
                }`}
              >
                {value}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// ─── Detalhe completo de um turno ────────────────────────────────────────────

const PdvSessionDetail = ({ session, storeId, operatorId, operatorName }: { session: any; storeId: string; operatorId?: string | null; operatorName?: string | null }) => {
  const queryClient = useQueryClient();
  const [cancelTarget, setCancelTarget] = useState<{ id: string; total: number; number?: string | number | null } | null>(null);
  // Aba do gerente: cancelar pelo detalhe do turno respeita o mesmo
  // interruptor do histórico principal (P0 PR2).
  const { data: managerPinSettings } = useQuery({
    queryKey: ["pdv-manager-pin-settings", storeId],
    enabled: !!storeId,
    queryFn: async () => {
      const { data } = await supabase.from("stores").select("settings").eq("id", storeId!).maybeSingle();
      return (data as any)?.settings || null;
    },
  });

  const movementsQuery = usePdvSessionMovements(session.id);
  const movements = movementsQuery.data ?? [];

  const ordersQuery = useQuery({
    queryKey: ["pdv-session-orders", session.id],
    queryFn: async () => {
       const { data } = await (supabase as any).from("orders")
        .select("id, order_number, total_price, subtotal, pdv_discount, pdv_discount_reason_category, pdv_discount_reason_text, payment_method, payments, created_at, status, metadata, table_identifier, pdv_tab_id, order_items(quantity, unit_price, addons, observations, metadata, variant_id, products(name), product_variants(size,color,sku))")
        .eq("pdv_session_id" as any, session.id).in("status", ["finalizado", "cancelado"])
        .order("created_at", { ascending: false });
      return (data || []) as any[];
    },
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const orders = ordersQuery.data ?? [];
  const discountAuthorizers = useDiscountAuthorizers(
    orders.map((o: any) => o.id).filter(Boolean),
  );

  // Conferência de caixa — mesma lógica do relatório do turno (usePdvTurnoResumo).
  // Vendas canceladas: excluídas dos totais (continuam com type='sale' no movimento).
  const canceledOrderIds = useMemo(
    () => new Set((orders || []).filter((o: any) => o.status === "cancelado").map((o: any) => o.id)),
    [orders]
  );

  if (pdvFreshGateAll([movementsQuery, ordersQuery]).showSkeleton) return <div className="flex items-center justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-primary" /></div>;
  const {
    opening,
    totalVendido,
    salesCount,
    totalSangrias,
    totalSuprimentos,
    saldoEsperado,
    diff,
    isOk,
    byPayment,
  } = calcPdvTurnoResumo(session, movements, canceledOrderIds);
  // Produtos (só de pedidos não cancelados)
  const productMap: Record<string, { name: string; qty: number; revenue: number }> = {};
  orders.forEach((o: any) => {
    if (o.status === "cancelado") return;
    (o.order_items || []).forEach((item: any) => {
      const name = item.products?.name || "Item";
      const grams = Number(item.metadata?.weight_grams) || 0;
      const key = grams > 0 ? `${name}|kg` : name;
      if (!productMap[key]) productMap[key] = { name, qty: 0, revenue: 0, soldByWeight: grams > 0 } as any;
      productMap[key].qty += grams > 0 ? (grams / 1000) * Number(item.quantity || 1) : Number(item.quantity || 1);
      productMap[key].revenue += Number(item.unit_price || 0) * Number(item.quantity || 1);
    });
  });
  const topProducts = Object.values(productMap).sort((a, b) => b.revenue - a.revenue);

  return (
    <div className="space-y-4 pt-3">
      {/* KPIs */}
      <div className="grid grid-cols-2 gap-2">
        <div className="bg-emerald-500/8 border border-emerald-500/15 rounded-xl p-3">
          <p className="text-xs text-muted-foreground uppercase font-bold">Total vendido</p>
          <p className="text-lg font-black text-emerald-500">{formatBRL(totalVendido)}</p>
          <p className="text-xs text-muted-foreground">{salesCount} venda{salesCount !== 1 ? "s" : ""}</p>
        </div>
        <div className="bg-muted/40 rounded-xl p-3">
          <p className="text-xs text-muted-foreground uppercase font-bold">Ticket médio</p>
          <p className="text-lg font-black text-foreground">{formatBRL(salesCount > 0 ? totalVendido / salesCount : 0)}</p>
        </div>
        {totalSangrias > 0 && (
          <div className="bg-red-500/8 border border-red-500/15 rounded-xl p-3">
            <p className="text-xs text-muted-foreground uppercase font-bold">Sangrias</p>
            <p className="text-lg font-black text-red-500">−{formatBRL(totalSangrias)}</p>
          </div>
        )}
        {totalSuprimentos > 0 && (
          <div className="bg-blue-500/8 border border-blue-500/15 rounded-xl p-3">
            <p className="text-xs text-muted-foreground uppercase font-bold">Suprimentos</p>
            <p className="text-lg font-black text-blue-500">+{formatBRL(totalSuprimentos)}</p>
          </div>
        )}
        <div className="bg-card border border-border rounded-xl p-3">
          <p className="text-xs text-muted-foreground uppercase font-bold">Saldo esperado</p>
          <p className="text-lg font-black text-primary">{formatBRL(saldoEsperado)}</p>
        </div>
        {diff !== null && (
          <div className={`rounded-xl p-3 border ${isOk ? "bg-emerald-500/8 border-emerald-500/15" : "bg-red-500/8 border-red-500/15"}`}>
            <p className="text-xs text-muted-foreground uppercase font-bold">Conferência</p>
            <p className={`text-lg font-black ${isOk ? "text-emerald-500" : "text-red-500"}`}>
              {isOk ? (<span className="inline-flex items-center gap-1.5"><CheckCircle2 className="h-5 w-5" />Conferido {formatBRL(0)}</span>) : diff > 0 ? `Divergência — sobra +${formatBRL(diff)}` : `Divergência — falta −${formatBRL(Math.abs(diff))}`}
            </p>
          </div>
        )}
      </div>

      {/* PR 3 do P0: destino da divergência, ajuste e pendência */}
      {(session.closing_disposition ||
        Number(session.closing_adjustment_cents) !== 0 ||
        session.closing_disposition_resolved_at ||
        session.closing_justification ||
        session.closed_by_name) && (
        <div className="bg-card border border-border border-l-4 border-l-primary rounded-xl p-3 space-y-1.5">
          <p className="text-xs font-black text-muted-foreground uppercase tracking-wider">
            Fechamento
          </p>
          {session.closed_by_name && (
            <p className="text-xs text-foreground">
              Fechado por <b>{session.closed_by_name}</b>
            </p>
          )}
          {closingDispositionLabel(session.closing_disposition) && (
            <p className="text-xs text-foreground">
              Destino da diferença:{" "}
              <b>{closingDispositionLabel(session.closing_disposition)}</b>
            </p>
          )}
          {session.closing_justification && (
            <p className="text-xs text-muted-foreground">
              Justificativa: {session.closing_justification}
            </p>
          )}
          {Number(session.closing_adjustment_cents) !== 0 && (
            <p className="text-xs text-foreground">
              Ajuste pós-fechamento:{" "}
              <b>
                {Number(session.closing_adjustment_cents) > 0 ? "+" : "−"}
                {formatBRL(Math.abs(Number(session.closing_adjustment_cents)) / 100)}
              </b>{" "}
              (cancelamento depois do fechamento, sem reescrever o turno)
            </p>
          )}
          {isOpenClosingPendency(session) && (
            <p className="text-xs font-bold text-foreground">
              Pendência aberta: {closingPendencyCents(session) < 0 ? "falta" : "sobra"} de{" "}
              {formatBRL(Math.abs(closingPendencyCents(session)) / 100)} — ao lado
              da conta, sem entrar no esperado do próximo caixa.
            </p>
          )}
          {session.closing_disposition_resolved_at && (
            <p className="text-xs text-muted-foreground">
              Pendência resolvida em{" "}
              {formatDateTime(session.closing_disposition_resolved_at)}
              {session.closing_disposition_resolved_by_name
                ? ` por ${session.closing_disposition_resolved_by_name}`
                : ""}
              {session.closing_disposition_resolution_reason
                ? `: ${session.closing_disposition_resolution_reason}`
                : ""}
            </p>
          )}
        </div>
      )}

      {/* Por pagamento */}
      {Object.keys(byPayment).length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-black text-muted-foreground uppercase tracking-wider">Por pagamento</p>
          {Object.entries(byPayment).sort((a, b) => b[1] - a[1]).map(([method, amount]) => {
            const pm = PAYMENT_LABELS[method] || { label: method, icon: Receipt, color: "text-muted-foreground" };
            const Icon = pm.icon;
            const pct = totalVendido > 0 ? (amount / totalVendido) * 100 : 0;
            return (
              <div key={method}>
                <div className="flex items-center gap-2 mb-1">
                  <Icon className={`h-3.5 w-3.5 ${pm.color}`} />
                  <span className="text-xs text-foreground flex-1">{pm.label}</span>
                  <span className="text-xs font-black">{formatBRL(amount)}</span>
                  <span className="text-xs text-muted-foreground w-8 text-right">{pct.toFixed(0)}%</span>
                </div>
                <div className="h-1.5 bg-muted/40 rounded-full overflow-hidden">
                  <div className="h-full bg-primary/60 rounded-full" style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Produtos do turno */}
      {topProducts.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-black text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
            <Package className="h-3 w-3" /> Produtos vendidos
          </p>
          {topProducts.map((p, i) => (
            <div key={p.name} className="flex items-center gap-2 bg-card border border-border/50 rounded-xl px-3 py-2">
              <span className="text-xs font-black text-muted-foreground w-4">{i + 1}</span>
              <p className="flex-1 text-xs font-semibold text-foreground truncate">{p.name}</p>
              <span className="text-xs text-muted-foreground">{(p as any).soldByWeight ? formatKg(p.qty) : `${p.qty}x`}</span>
              <span className="text-xs font-black text-foreground">{formatBRL(p.revenue)}</span>
            </div>
          ))}
        </div>
      )}

      {/* Vendas individuais */}
      {orders.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-black text-muted-foreground uppercase tracking-wider">Vendas</p>
          {orders.map((o: any) => {
            const pm = PAYMENT_LABELS[o.payment_method] || { label: o.payment_method || "—", icon: Receipt, color: "text-muted-foreground" };
            const Icon = pm.icon;
            const itemNames = (o.order_items || []).map((it: any) => `${it.quantity}x ${it.products?.name || "—"}`).join(", ");
            const canceled = o.status === "cancelado";
            return (
              <div key={o.id} className={`bg-card border rounded-xl px-3 py-2.5 ${canceled ? "border-red-500/30 opacity-70" : "border-border/50"}`}>
                <div className="flex items-center gap-2">
                  <Icon className={`h-3.5 w-3.5 ${pm.color} shrink-0`} />
                  <p className={`flex-1 text-xs truncate ${canceled ? "line-through text-muted-foreground" : "text-muted-foreground"}`}>{itemNames || "Sem itens"}</p>
                  <span className="text-xs text-muted-foreground">{formatTime(o.created_at)}</span>
                  <p className={`text-xs font-black shrink-0 ${canceled ? "text-muted-foreground line-through" : "text-foreground"}`}>{formatBRL(Number(o.total_price))}</p>
                  {canceled ? (
                    <span className="inline-flex items-center gap-1 text-xs font-black text-red-500 bg-red-500/10 px-1.5 py-0.5 rounded"><Ban className="h-2.5 w-2.5" />CANCELADA</span>
                  ) : (
                    <button onClick={() => setCancelTarget({ id: o.id, total: Number(o.total_price), number: o.order_number ?? null })}
                      className="p-1 rounded hover:bg-red-500/10 text-red-500" title="Cancelar venda">
                      <XCircle className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                {tabSaleContextLabel(o) && (
                  <p className="text-xs font-semibold text-foreground mt-0.5 ml-5 break-words">
                    {tabSaleContextLabel(o)}
                  </p>
                )}
                <p className="text-xs text-muted-foreground mt-0.5 ml-5">
                  Subtotal {formatBRL(Number(o.subtotal ?? o.total_price ?? 0))}
                  {Number(o.pdv_discount) > 0 && (
                    <span className="text-emerald-600"> · Desconto −{formatBRL(Number(o.pdv_discount))}{discountDetailText(o.pdv_discount_reason_category, o.pdv_discount_reason_text, discountAuthorizers[o.id]) ? ` (${discountDetailText(o.pdv_discount_reason_category, o.pdv_discount_reason_text, discountAuthorizers[o.id])})` : ""}</span>
                  )}
                  {Number(o.metadata?.service_fee) > 0 && (
                    <span> · Taxa de serviço +{formatBRL(Number(o.metadata.service_fee))}</span>
                  )}
                  {" "}· Total {formatBRL(Number(o.total_price ?? 0))}
                  {" "}· {(Array.isArray(o.payments) && o.payments.length > 0
                    ? o.payments.map((leg: any) => `${PAYMENT_LABELS[leg.method]?.label || leg.method} ${formatBRL(Number(leg.amount || 0))}`).join(" + ")
                    : pm.label)}
                </p>
                {canceled && o.metadata?.canceled_reason && (
                  <p className="text-xs text-red-500 mt-1 ml-5">
                    Motivo: {o.metadata.canceled_reason}{o.metadata.canceled_by_operator ? ` · ${o.metadata.canceled_by_operator}` : ""}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      <PdvCancelSaleDialog
        open={!!cancelTarget}
        orderId={cancelTarget?.id ?? null}
        orderTotal={cancelTarget?.total ?? 0}
        orderNumber={cancelTarget?.number ?? null}
        operatorId={operatorId ?? null}
        operatorName={operatorName ?? null}
        managerPinRequired={managerPinRequired(managerPinSettings, "cancelar_venda")}
        onClose={() => setCancelTarget(null)}
        onDone={() => {
          queryClient.invalidateQueries({ queryKey: ["pdv-session-orders", session.id] });
          queryClient.invalidateQueries({ queryKey: ["pdv-session-mov", session.id] });
          queryClient.invalidateQueries({ queryKey: ["pdv-historico"] });
          queryClient.invalidateQueries({ queryKey: ["pdv-movements"] });
          invalidatePdvFreshData(queryClient);
        }}
      />
    </div>
  );
};

// ─── Lista de turnos com drill-down ──────────────────────────────────────────

export const PdvSessionsList = ({
  storeId,
  limit = SESSIONS_LIST_DEFAULT_LIMIT,
  onViewRelatorio,
  operatorId,
  operatorName,
}: {
  storeId: string;
  limit?: number;
  onViewRelatorio?: (sessionId: string) => void;
  operatorId?: string | null;
  operatorName?: string | null;
}) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const operatorNames = useOperatorNames(storeId);

  const sessionsQuery = useQuery({
    queryKey: ["pdv-sessions-list", storeId, limit],
    queryFn: async () => {
      const { data } = await supabase.from("pdv_sessions" as any).select("*")
        .eq("store_id", storeId).order("opened_at", { ascending: false }).limit(limit);
      return (data || []) as any[];
    },
    enabled: !!storeId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const sessions = sessionsQuery.data ?? [];

  // Item 1: turno aberto/fechado só com dado confirmado desta abertura.
  const sessionsFresh = pdvFreshGate(sessionsQuery);
  if (sessionsFresh.showSkeleton) return <div className="flex items-center justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>;
  if (sessions.length === 0) return (
    <div className="text-center py-10 text-muted-foreground">
      <Receipt className="h-10 w-10 mx-auto mb-2 opacity-30" />
      <p className="text-sm font-medium">Nenhum turno ainda</p>
    </div>
  );

  return (
    <div className="space-y-2">
      <PdvUpdatingBadge show={sessionsFresh.showUpdating} />
      {sessions.map((s: any) => {
        const isOpen = s.status === "open";
        const isExpanded = expandedId === s.id;
        const opened = formatDateTime(s.opened_at);
        const closed = s.closed_at ? formatDateTime(s.closed_at) : null;
        const durMin = Math.round((new Date(s.closed_at || Date.now()).getTime() - new Date(s.opened_at).getTime()) / 60000);
        const durStr = durMin < 60 ? `${durMin}min` : `${Math.floor(durMin / 60)}h${durMin % 60 > 0 ? `${durMin % 60}min` : ""}`;

        return (
          <div key={s.id} className={`rounded-2xl border transition-colors ${isExpanded ? "border-primary/30" : "border-border/50 bg-card"}`}>
            <div className="flex items-center">
              <button className="flex-1 text-left p-3.5 flex items-center gap-3" onClick={() => setExpandedId(isExpanded ? null : s.id)}>
              <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${isOpen ? "bg-emerald-500/10" : "bg-muted/40"}`}>
                {isOpen ? <Unlock className="h-4 w-4 text-emerald-500" /> : <Lock className="h-4 w-4 text-muted-foreground" />}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-bold text-foreground">{opened}</p>
                  <span className={`text-xs font-black px-1.5 py-0.5 rounded-full ${isOpen ? "bg-emerald-500/10 text-emerald-600" : "bg-muted/60 text-muted-foreground"}`}>
                    {isOpen ? "● Aberto" : "Fechado"}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5 break-words">
                  {(() => {
                    const opId = s.opened_by_operator_id || s.operator_id;
                    const opName = opId ? operatorNames[opId] : null;
                    return opName ? `Operador: ${opName} · ` : "";
                  })()}
                  Abertura: {formatBRL(Number(s.opening_amount || 0))} · {durStr}
                  {closed && ` · Fechado: ${closed}`}
                </p>
              </div>
                {isExpanded ? <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" /> : <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />}
              </button>
              {onViewRelatorio && (
                <button
                  onClick={(e) => { e.stopPropagation(); onViewRelatorio(s.id); }}
                  className="p-3.5 text-primary hover:bg-primary/5 rounded-r-2xl transition-colors shrink-0 flex flex-col items-center gap-0.5"
                  title="Ver relatório deste turno"
                >
                  <BarChart3 className="h-4 w-4" />
                  <span className="text-xs font-bold">Relatório</span>
                </button>
              )}
            </div>
            {isExpanded && (
              <div className="px-3.5 pb-4 border-t border-border/30">
                <PdvSessionDetail session={s} storeId={storeId} operatorId={operatorId} operatorName={operatorName} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
