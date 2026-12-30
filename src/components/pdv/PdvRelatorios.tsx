import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/utils";
import { plural } from "@/lib/plural";
import { computeBarChartYMax, formatAxisValue } from "@/lib/chartScale";
import {
  TrendingUp, TrendingDown, ShoppingBag, BarChart3, Clock,
  Banknote, CreditCard, Smartphone, Loader2,
  Trophy, ChevronDown, ChevronUp,
  ArrowUpRight, Percent, Receipt, Download, Users, Printer, Ticket,
} from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, PieChart, Pie, Cell,
} from "recharts";
// A pilha de PDF (jspdf + autotable + pako, ~650KB) NÃO é importada
// estaticamente: ela só é usada no clique de "Exportar PDF" e entra via
// import() dinâmico nesse clique (ver handleExportPdf). Com o import
// estático, ela inchava o chunk compartilhado das páginas do PDV
// (varredura de desempenho 2026-11-09, item 2). Os tipos seguem import
// type (apagados na compilação, custo zero).
import type { PdvReportStats, PdvReportOperator } from "@/lib/pdvReportPdf";
import { allocateOperatorSale, allocateWaiterSale } from "@/lib/pdvOperatorAttribution";
import PdvTurnoConferenciaCard from "@/components/pdv/PdvTurnoConferenciaCard";
import { useIsPdvOnlyStore } from "@/hooks/useIsPdvOnlyStore";
import {
  byPaymentFromMovements,
  byPaymentFromOrders,
  calcPdvLucro,
  countSales,
  countSalesByHour,
  roundCents,
} from "@/lib/pdvReconciliacao";
import { formatKg } from "@/lib/pdvPesoEstoque";
import { closingDispositionLabel } from "@/pages/pdv/fechamentoCego";
import { PDV_FRESH_QUERY_OPTIONS, pdvFreshGateAll } from "@/lib/pdvFreshData";
import { PdvFreshSkeleton, PdvPendingSyncNotice, PdvUpdatingBadge } from "@/components/pdv/PdvFreshState";
import {
  usePdvSession,
  usePdvSessionMovements,
  usePdvTurnoDevolucoes,
  calcPdvTurnoResumo,
  calcPdvTurnoFaturamento,
  formatPdvDateTime,
} from "@/components/pdv/usePdvTurnoResumo";

// ─── tipos ────────────────────────────────────────────────────────────────────

type Period = "today" | "yesterday" | "week" | "month" | "custom";

interface Props {
  storeId: string;
  sessionId?: string; // se passado, filtra por turno específico
  /** Turno aberto agora: resumo gerencial sem precisar fechar. */
  currentSessionId?: string | null;
}

// ─── helpers ──────────────────────────────────────────────────────────────────

const PAYMENT_LABELS: Record<string, { label: string; icon: any; color: string }> = {
  dinheiro:           { label: "Dinheiro",       icon: Banknote,   color: "text-emerald-500 bg-emerald-500/10" },
  maquininha_credito: { label: "Crédito",        icon: CreditCard, color: "text-blue-500 bg-blue-500/10" },
  maquininha_debito:  { label: "Débito",         icon: CreditCard, color: "text-indigo-500 bg-indigo-500/10" },
  // Item 6: Pix do PDV e manual (sem QR/chave do sistema).
  maquininha_pix:     { label: "Pix manual",     icon: Smartphone, color: "text-primary bg-primary/10" },
  pix_manual:         { label: "Pix manual",     icon: Smartphone, color: "text-primary bg-primary/10" },
  pix_machine:        { label: "Pix manual",     icon: Smartphone, color: "text-primary bg-primary/10" },
  cartao_credito:     { label: "Crédito",        icon: CreditCard, color: "text-blue-500 bg-blue-500/10" },
  cartao_debito:      { label: "Débito",         icon: CreditCard, color: "text-indigo-500 bg-indigo-500/10" },
  // Nunca o slug cru no gráfico/CSV: vale é forma de pagamento.
  vale_credito:       { label: "Vale-crédito",   icon: Ticket,     color: "text-primary bg-primary/10" },
  fiado:              { label: "Fiado",          icon: Receipt,    color: "text-muted-foreground bg-muted/50" },
};

const PAYMENT_COLORS: Record<string, string> = {
  dinheiro: "#10b981",
  maquininha_credito: "#3b82f6",
  maquininha_debito: "#6366f1",
  maquininha_pix: "#FF6A00",
};
const PAYMENT_FALLBACK_COLORS = ["#6b7280", "#737373", "#ec4899", "#14b8a6", "#FF6A00"];

const getDateRange = (period: Period, custom?: { start: string; end: string }) => {
  const now = new Date();
  // Converte limites do dia LOCAL para ISO em UTC (evita cortar vendas por diferença de fuso).
  const startOfLocalDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).toISOString();
  const endOfLocalDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).toISOString();
  const parseLocalDate = (s: string) => {
    const [y, m, day] = s.split("-").map(Number);
    return new Date(y, (m || 1) - 1, day || 1);
  };

  if (period === "today") {
    return { start: startOfLocalDay(now), end: endOfLocalDay(now) };
  }
  if (period === "yesterday") {
    const d = new Date(now); d.setDate(d.getDate() - 1);
    return { start: startOfLocalDay(d), end: endOfLocalDay(d) };
  }
  if (period === "week") {
    const d = new Date(now); d.setDate(d.getDate() - 6);
    return { start: startOfLocalDay(d), end: endOfLocalDay(now) };
  }
  if (period === "month") {
    const d = new Date(now.getFullYear(), now.getMonth(), 1);
    return { start: startOfLocalDay(d), end: endOfLocalDay(now) };
  }
  if (period === "custom" && custom && custom.start && custom.end) {
    return {
      start: startOfLocalDay(parseLocalDate(custom.start)),
      end: endOfLocalDay(parseLocalDate(custom.end)),
    };
  }
  return { start: startOfLocalDay(now), end: endOfLocalDay(now) };
};

/** Badge de variação % vs período anterior (verde = alta, vermelho = queda). */
export function VariationBadge({ current, previous, formatDelta }: {
  current: number;
  previous: number;
  formatDelta?: (delta: number) => string;
}) {
  // Período anterior zerado: aviso claro, nunca divisão por zero nem % inventado.
  if (!previous || previous <= 0) {
    return (
      <span className="inline-flex max-w-full flex-wrap items-center justify-center text-center leading-tight text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">
        sem dados no período anterior
      </span>
    );
  }
  const delta = current - previous;
  const pct = (delta / previous) * 100;
  const up = pct >= 0;
  const Icon = up ? TrendingUp : TrendingDown;
  const deltaLabel = formatDelta
    ? formatDelta(Math.abs(delta))
    : Math.abs(delta).toLocaleString("pt-BR", { maximumFractionDigits: 0 });
  return (
    <span
      className={`inline-flex max-w-full flex-wrap items-center justify-center text-center leading-tight gap-x-1 gap-y-0.5 text-xs font-black px-1.5 py-0.5 rounded-full tabular-nums ${
        up
          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
          : "bg-red-500/10 text-red-500"
      }`}
      title={`Período anterior: ${previous.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}`}
    >
      <Icon className="h-2.5 w-2.5" />
      {up ? "+" : "−"}{deltaLabel} ({Math.abs(pct).toFixed(1)}%)
    </span>
  );
}

interface ChartTooltipEntry {
  name: string;
  value: number | string;
  color?: string;
  payload?: { fill?: string };
}

/** Tooltip padronizado dos gráficos do relatório. */
function PdvChartTooltip({ active, payload, label, formatter }: {
  active?: boolean;
  payload?: ChartTooltipEntry[];
  label?: string | number;
  formatter?: (v: number) => string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="bg-card border border-border rounded-xl shadow-xl px-3 py-2 min-w-32">
      {label !== undefined && label !== "" && (
        <p className="text-xs text-muted-foreground font-semibold mb-1">{label}</p>
      )}
      {payload.map((entry, i) => (
        <div key={i} className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: entry.color ?? entry.payload?.fill ?? "#3b82f6" }}
            />
            {entry.name}
          </span>
          <span className="text-sm font-black tabular-nums text-foreground">
            {formatter ? formatter(Number(entry.value)) : entry.value}
          </span>
        </div>
      ))}
    </div>
  );
}

// ─── componente principal ──────────────────────────────────────────────────────

export const PdvRelatorios = ({ storeId, sessionId, currentSessionId }: Props) => {
  const isPdvOnlyStore = useIsPdvOnlyStore(storeId);
  const [period, setPeriod] = useState<Period>("week");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [expandProducts, setExpandProducts] = useState(false);
  const [rankingSort, setRankingSort] = useState<"revenue" | "qty" | "profit">("revenue");

  // Drill-down de turno: a sessão já delimita os dados — o filtro de data não se aplica.
  const isDrillDown = !!sessionId;

  const dateRange = useMemo(() =>
    getDateRange(period, period === "custom" ? { start: customStart, end: customEnd } : undefined),
    [period, customStart, customEnd]
  );

  // 4.9: datas personalizadas invertidas (início > fim) — inputs type="date" usam yyyy-MM-dd,
  // então a comparação lexicográfica equivale à cronológica.
  const customDatesInverted =
    period === "custom" && !!customStart && !!customEnd && customStart > customEnd;

  // Período anterior com a mesma duração (para comparativo). Sem sentido no drill-down de turno.
  const prevRange = useMemo(() => {
    const startMs = new Date(dateRange.start).getTime();
    const endMs = new Date(dateRange.end).getTime();
    const dur = Math.max(endMs - startMs, 1);
    return {
      start: new Date(startMs - dur).toISOString(),
      end: new Date(startMs - 1).toISOString(),
    };
  }, [dateRange]);

  // ── Produtividade por operador ──
  const operatorStatsQuery = useQuery({
    queryKey: ["pdv-relatorio-operators", storeId, sessionId, dateRange.start, dateRange.end],
    queryFn: async () => {
      let q = (supabase.from("pdv_movements" as any) as any)
        .select("amount, created_by, operator_id, order_id, orders(status, metadata)")
        .eq("store_id", storeId)
        .eq("type", "sale");
      // No drill-down de turno a sessão delimita os dados — sem filtro de data.
      if (!sessionId) q = q.gte("created_at", dateRange.start).lte("created_at", dateRange.end);
      if (sessionId) q = q.eq("session_id", sessionId);
      const { data } = await q;
      // Item 5 (19/12): sem !inner — venda sem pedido vinculado ou com
      // status diferente de "finalizado" sumia da produtividade (a
      // venda do tomate). Só cancelada fica fora.
      const rows = ((data || []) as any[]).filter(
        (m) => m.orders?.status !== "cancelado",
      );
      const map: Record<string, { key: string; operator_id: string | null; user_id: string | null; name: string | null; total: number; orderIds: Set<string>; semPedido: number }> = {};
      rows.forEach((m) => {
        // P0 garçom (22/12): venda de mesa/comanda rateia entre os
        // garçons que lançaram (waiter_breakdown do fechamento) em vez
        // de cair em "Sem operador". Balcão segue pelo operador do
        // movimento. D8: conta PEDIDOS, não pernas de pagamento.
        for (const share of allocateOperatorSale(m)) {
          const key = share.key;
          if (!map[key]) map[key] = {
            key,
            operator_id: share.operatorId,
            user_id: share.userId,
            name: share.name,
            total: 0, orderIds: new Set<string>(), semPedido: 0,
          };
          if (!map[key].name && share.name) map[key].name = share.name;
          map[key].total += share.amount;
          if (m.order_id) map[key].orderIds.add(m.order_id);
          else map[key].semPedido += 1;
        }
      });
      const opIds = Object.values(map).map((o) => o.operator_id).filter(Boolean) as string[];
      const userIds = Object.values(map).map((o) => o.user_id).filter(Boolean) as string[];
      const names: Record<string, string> = {};
      if (opIds.length) {
        const { data: ops } = await (supabase as any)
          .from("pdv_operators").select("id, name").in("id", opIds);
        (ops || []).forEach((p: any) => { names[p.id] = p.name || "Operador"; });
      }
      if (userIds.length) {
        const { data: profs } = await (supabase as any)
          .from("profiles").select("user_id, full_name, email").in("user_id", userIds);
        (profs || []).forEach((p: any) => {
          names[p.user_id] = p.full_name || p.email || "Dono da loja";
        });
      }
      return Object.values(map)
        .map((o) => ({
          user_id: o.key,
          total: o.total,
          count: o.orderIds.size + o.semPedido,
          // Venda nova sempre tem caixa gravado; "Sem operador" só
          // para legado sem nenhuma autoria (nunca nome da loja).
          name: o.name || names[o.operator_id || o.user_id || ""]
            || (o.user_id ? "Dono da loja" : "Sem operador (legado)"),
        }))
        .sort((a, b) => b.total - a.total);
    },
    enabled: !!storeId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });

  // ── Pedidos PDV do período ──
  const ordersQuery = useQuery({
    queryKey: ["pdv-relatorio-orders", storeId, sessionId, dateRange.start, dateRange.end],
    queryFn: async () => {
       let q = (supabase as any)
        .from("orders")
        .select("id, subtotal, total_price, pdv_discount, payment_method, payments, created_at, commission_rate, pdv_session_id, status, metadata, order_items(product_id, quantity, unit_price, metadata, products(name))")
        .eq("store_id", storeId)
        .eq("order_source" as any, "pdv")
        .order("created_at", { ascending: false });

      if (sessionId) {
        // Mesmo critério do detalhe inline do histórico (inclui canceladas).
        q = q.in("status", ["finalizado", "cancelado"]).eq("pdv_session_id" as any, sessionId);
      } else {
        q = q.eq("status", "finalizado").gte("created_at", dateRange.start).lte("created_at", dateRange.end);
      }

      const { data } = await q;
      return (data || []) as any[];
    },
    enabled: !!storeId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });

  // ── Movimentações PDV do período (fonte confiável para totais) ──
  const movementsQuery = useQuery({
    queryKey: ["pdv-relatorio-movements", storeId, sessionId, dateRange.start, dateRange.end],
    queryFn: async () => {
      let q = (supabase.from("pdv_movements" as any) as any)
        .select("*, orders(status)")
        .eq("store_id", storeId)
        .eq("type", "sale")
        .order("created_at", { ascending: false });
      // No drill-down de turno a sessão delimita os dados — sem filtro de data.
      if (!sessionId) q = q.gte("created_at", dateRange.start).lte("created_at", dateRange.end);
      if (sessionId) q = q.eq("session_id", sessionId);
      const { data } = await q;
      return (data || []) as any[];
    },
    enabled: !!storeId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });

  // ── Período anterior (comparativo dos KPIs) ──
  const prevQuery = useQuery({
    queryKey: ["pdv-relatorio-prev", storeId, prevRange.start, prevRange.end],
    queryFn: async () => {
      const { data } = await (supabase.from("pdv_movements" as any) as any)
        .select("amount, order_id, orders(status)")
        .eq("store_id", storeId)
        .eq("type", "sale")
        .gte("created_at", prevRange.start)
        .lte("created_at", prevRange.end);
      const rows = ((data || []) as any[]).filter(
        (r) => r.orders?.status !== "cancelado",
      );
      const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
      // Vendas = pedidos distintos (venda dividida tem 1 movimento por forma).
      const count = countSales(rows);
      return { total, count, avg: count > 0 ? total / count : 0 };
    },
    enabled: !!storeId && !sessionId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });

  // ── Custos (lucro bruto; sem custo = fora do lucro, com aviso) ──
  const costQuery = useQuery({
    queryKey: ["pdv-relatorio-custos", storeId],
    queryFn: async () => {
      const { data } = await (supabase.from("product_costs" as any) as any)
        .select("product_id, cost_price").eq("store_id", storeId);
      return new Map<string, number>((data || []).map((c: any) => [c.product_id, Number(c.cost_price)]));
    },
    enabled: !!storeId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });

  // ── Nome da loja (cabeçalho do PDF exportado) ──
  const storeNameQuery = useQuery({
    queryKey: ["pdv-print-store-name", storeId],
    queryFn: async () => {
      const { data } = await supabase
        .from("stores")
        .select("name")
        .eq("id", storeId)
        .maybeSingle();
      return data?.name ?? "Loja";
    },
    enabled: !!storeId,
    ...PDV_FRESH_QUERY_OPTIONS,
  });

  const operatorStats = operatorStatsQuery.data ?? [];
  const orders = ordersQuery.data ?? [];
  // Garçom é visão separada do caixa que fechou: rateia o total das
  // vendas de comanda entre quem lançou, sem dupla contagem.
  const waiterStats = useMemo(() => {
    const map: Record<string, { key: string; name: string; total: number; count: number }> = {};
    for (const o of orders as any[]) {
      if (o.status === "cancelado") continue;
      for (const share of allocateWaiterSale(o)) {
        const cur = map[share.key] ?? { key: share.key, name: share.name || "Garçom", total: 0, count: 0 };
        cur.total = Math.round((cur.total + share.amount) * 100) / 100;
        cur.count += 1;
        map[share.key] = cur;
      }
    }
    return Object.values(map).sort((a, b) => b.total - a.total);
  }, [orders]);
  const waiterStatsTotal = waiterStats.reduce((s, w) => s + w.total, 0);
  const movements = movementsQuery.data ?? [];
  const prevData = prevQuery.data;
  const costMap = costQuery.data;
  const storeName = storeNameQuery.data;

  // ── Cálculos principais ──
  const stats = useMemo(() => {
    // Vendas canceladas continuam com type='sale' no movimento — excluir dos totais.
    // (No modo período, orders já vem só com 'finalizado', então o set fica vazio.)
    const canceledIds = new Set(
      (orders || []).filter((o: any) => o.status === "cancelado").map((o: any) => o.id)
    );
    const validMovements = movements.filter(
      (m: any) => !canceledIds.has(m.order_id) && m.orders?.status !== "cancelado",
    );
    const validOrders = (orders || []).filter((o: any) => o.status !== "cancelado");
    if (validMovements.length === 0 && validOrders.length === 0) return null;

    // Item 5 (19/12): fonte única reconciliada. Pedido é a venda;
    // movimento cuja venda não está nos pedidos (sem order_id, offline
    // legado ou fora do recorte de pedidos) entra uma vez só, sem
    // duplicar quem já está. Assim total, contagem, pagamento, pico e
    // produtos falam da MESMA lista de vendas.
    const validOrderIds = new Set(validOrders.map((o: any) => o.id));
    const extraMovements = validMovements.filter(
      (m: any) => !m.order_id || !validOrderIds.has(m.order_id),
    );
    const extraTotal = extraMovements.reduce(
      (sum: number, m: any) => sum + Number(m.amount || 0), 0,
    );
    const totalSales = roundCents(
      validOrders.reduce((sum: number, o: any) => sum + Number(o.total_price || 0), 0) +
        extraTotal,
    );
    const count = validOrders.length + countSales(extraMovements);

    const totalSubtotal = validOrders.reduce((s, o) => s + Number(o.subtotal || 0), 0);
    const totalDiscount = validOrders.reduce((s, o) => s + Number(o.pdv_discount || 0), 0);
    // Taxa de serviço separada do consumo (metadata do fechamento).
    const totalServiceFee = roundCents(validOrders.reduce(
      (sum: number, o: any) => sum + Number(o.metadata?.service_fee || 0), 0,
    ));
    const totalCommission = validOrders.reduce((s, o) =>
      s + (Number(o.subtotal || 0) * (Number(o.commission_rate || 0) / 100)), 0
    );
    const avgTicket = count > 0 ? totalSales / count : 0;
    const discountRate = totalSubtotal > 0 ? (totalDiscount / totalSubtotal) * 100 : 0;

    // Por método de pagamento: pernas dos pedidos (fecham o total) +
    // movimentos avulsos. A soma é exatamente totalSales — nenhum
    // método omitido (o débito de R$ 10) nem venda duplicada.
    const byPayment = byPaymentFromOrders(validOrders);
    Object.entries(byPaymentFromMovements(extraMovements)).forEach(([k, v]) => {
      byPayment[k] = roundCents((byPayment[k] || 0) + v);
    });

    // Produtos + lucro abatendo desconto (rateio por item; sem custo
    // fica fora do lucro com aviso; peso usa custo por kg).
    const lucro = calcPdvLucro(validOrders, costMap);
    const topProducts = lucro.products;

    // Curva ABC — A = top 80% da receita líquida
    let cumRevenue = 0;
    const totalRevenue = topProducts.reduce((s, p) => s + p.revenue, 0);
    const productsWithABC = topProducts.map(p => {
      cumRevenue += p.revenue;
      const pct = totalRevenue > 0 ? cumRevenue / totalRevenue : 0;
      return { ...p, abc: pct <= 0.8 ? "A" : pct <= 0.95 ? "B" : "C" };
    });

    // Vendas por hora: cada venda uma vez (dividida não conta 2 no pico).
    const byHour = countSalesByHour([
      ...validOrders.map((o: any) => ({ created_at: o.created_at })),
      ...extraMovements,
    ]);
    const peakHour = Object.entries(byHour).sort((a, b) => Number(b[1]) - Number(a[1]))[0];

    return {
      totalSales, totalSubtotal, totalDiscount, totalServiceFee, totalCommission,
      totalCost: lucro.totalCost, grossProfit: lucro.grossProfit,
      revenueWithCost: lucro.revenueWithCost, qtyWithoutCost: lucro.qtyWithoutCost,
      avgTicket, discountRate, count,
      byPayment, topProducts: productsWithABC,
      byHour,
      peakHour: peakHour ? { hour: Number(peakHour[0]), count: Number(peakHour[1]) } : null,
      dailyRows: [
        ...validOrders.map((o: any) => ({ created_at: o.created_at, amount: Number(o.total_price || 0) })),
        ...extraMovements.map((m: any) => ({ created_at: m.created_at, amount: Number(m.amount || 0) })),
      ],
    };
  }, [orders, movements, costMap]);

  // ── Faturamento por dia (gráfico) ──
  const dailyRevenue = useMemo(() => {
    if (!stats) return [];
    const rows = stats.dailyRows as any[];
    const start = new Date(dateRange.start); start.setHours(0, 0, 0, 0);
    const end = new Date(dateRange.end); end.setHours(0, 0, 0, 0);
    const days: { label: string; total: number }[] = [];
    const index = new Map<string, number>();
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      index.set(key, days.length);
      days.push({
        label: d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }),
        total: 0,
      });
    }
    rows.forEach((r: any) => {
      const d = new Date(r.created_at);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      const i = index.get(key);
      if (i !== undefined) days[i].total += Number(r.amount ?? r.total_price ?? 0);
    });
    return days;
  }, [stats, movements, orders, dateRange]);

  const periodLabels: Record<Period, string> = {
    today: "Hoje",
    yesterday: "Ontem",
    week: "Esta semana",
    month: "Este mês",
    custom: "Personalizado",
  };

  const dateRangeLabel = useMemo(() =>
    `${new Date(dateRange.start).toLocaleDateString("pt-BR")} – ${new Date(dateRange.end).toLocaleDateString("pt-BR")}`,
    [dateRange]
  );

  // ── Drill-down de turno: sessão + todas as movimentações (para conferência/impressão) ──
  // Usa as mesmas queryKeys do card de conferência — um único fetch compartilhado.
  const drillSessionQuery = usePdvSession(isDrillDown ? sessionId : undefined);
  const drillMovementsQuery = usePdvSessionMovements(isDrillDown ? sessionId : undefined);
  const drillSession = drillSessionQuery.data;
  const drillMovements = drillMovementsQuery.data ?? [];
  const drillResumo = useMemo(() => {
    if (!isDrillDown || !drillSession) return null;
    // Exclui vendas canceladas dos totais (continuam com type='sale' no movimento).
    const canceledIds = new Set(
      (orders || []).filter((o: any) => o.status === "cancelado").map((o: any) => o.id)
    );
    return calcPdvTurnoResumo(drillSession, drillMovements, canceledIds);
  }, [isDrillDown, drillSession, drillMovements, orders]);
  // Item 5 (limpeza boutique): devoluções do turno (returns_cents da
  // mesma RPC do fechamento) para o faturamento líquido deduzir a
  // devolução. Só no drill-down; relatório de período segue como está.
  const devolucoesQuery = usePdvTurnoDevolucoes(
    isDrillDown ? storeId : null,
    isDrillDown ? sessionId : null,
  );
  // P0 reteste 23/12/2026: conferir o resumo gerencial do turno
  // ABERTO não pode exigir fechar o turno. Mesmo card/RPC do
  // drill-down, apontado para a sessão aberta.
  const openTurnoQuery = usePdvTurnoDevolucoes(
    !isDrillDown && currentSessionId ? storeId : null,
    !isDrillDown && currentSessionId ? currentSessionId : null,
  );
  const devolucoesCents =
    devolucoesQuery.data?.returns_cents == null
      ? null
      : Math.round(Number(devolucoesQuery.data.returns_cents) || 0);
  const turnoFaturamento =
    isDrillDown && stats && devolucoesCents != null
      ? calcPdvTurnoFaturamento(stats.totalSubtotal, devolucoesCents, {
          descontosReais: stats.totalDiscount,
          taxaServicoReais: stats.totalServiceFee,
        })
      : null;
  const drillPeriodLabel = useMemo(() => {
    if (!isDrillDown || !drillSession) return dateRangeLabel;
    const fim = drillSession.status === "open" ? "agora" : formatPdvDateTime(drillSession.closed_at);
    return `${formatPdvDateTime(drillSession.opened_at)} → ${fim}`;
  }, [isDrillDown, drillSession, dateRangeLabel]);

  const exportCsv = () => {
    if (!stats) return;
    const lines: string[] = [];
    lines.push(`Relatório PDV;${isDrillDown ? "Relatório do turno" : periodLabels[period]}`);
    lines.push(`Período;${isDrillDown ? drillPeriodLabel : `${new Date(dateRange.start).toLocaleString("pt-BR")};${new Date(dateRange.end).toLocaleString("pt-BR")}`}`);
    lines.push("");
    if (isDrillDown && drillResumo) {
      lines.push("CONFERÊNCIA DE CAIXA");
      lines.push(`Operador;${operatorStats[0]?.name || "Operador"}`);
      lines.push(`Abertura;${drillResumo.opening.toFixed(2)}`);
      lines.push(`Vendas (${drillResumo.salesCount});${drillResumo.totalVendido.toFixed(2)}`);
      lines.push(`Suprimentos;${drillResumo.totalSuprimentos.toFixed(2)}`);
      lines.push(`Sangrias;${drillResumo.totalSangrias.toFixed(2)}`);
      lines.push(`Saldo esperado;${drillResumo.saldoEsperado.toFixed(2)}`);
      if (drillResumo.closing > 0) lines.push(`Valor contado;${drillResumo.closing.toFixed(2)}`);
      if (drillResumo.diff !== null)
        lines.push(`Diferença;${drillResumo.isOk ? "0,00 (conferido)" : drillResumo.diff.toFixed(2)}`);
      if (drillResumo.diff !== null && !drillResumo.isOk) {
        const destino = closingDispositionLabel(drillSession?.closing_disposition);
        if (destino) lines.push(`Destino da diferença;${destino}`);
        if (drillSession?.closing_justification)
          lines.push(`Justificativa;${drillSession.closing_justification}`);
      }
      lines.push("");
    }
    lines.push("RESUMO");
    if (turnoFaturamento) {
      // Turno: bruto/devolução/líquido separados (item 5).
      lines.push(`Faturamento bruto;${turnoFaturamento.bruto.toFixed(2)}`);
      lines.push(`Devoluções/trocas;${(-turnoFaturamento.devolucoes).toFixed(2)}`);
      lines.push(`Faturamento líquido;${turnoFaturamento.liquido.toFixed(2)}`);
    } else {
      lines.push(`Faturamento;${stats.totalSales.toFixed(2)}`);
      if (isDrillDown)
        lines.push("Devoluções/trocas;não carregadas (líquido não calculado)");
    }
    lines.push(`Vendas;${stats.count}`);
    lines.push(`Valor médio por venda;${stats.avgTicket.toFixed(2)}`);
    lines.push(`Consumo (subtotal);${stats.totalSubtotal.toFixed(2)}`);
    lines.push(`Descontos;${stats.totalDiscount.toFixed(2)}`);
    lines.push(`Taxa de serviço;${stats.totalServiceFee.toFixed(2)}`);
    lines.push(`Taxa de desconto;${stats.discountRate.toFixed(1)}%`);
    if (!isPdvOnlyStore) lines.push(`Comissão da plataforma;${stats.totalCommission.toFixed(2)}`);
    lines.push("");
    // 4.7: comparativo vs período anterior (só no modo período, onde prevData existe)
    if (!isDrillDown && prevData) {
      const varPct = (cur: number, prev: number) =>
        prev > 0 ? `${(((cur - prev) / prev) * 100).toFixed(1)}%` : "—";
      lines.push("COMPARATIVO (período anterior)");
      lines.push(`Faturamento anterior;${prevData.total.toFixed(2)}`);
      lines.push(`Variação faturamento;${varPct(stats.totalSales, prevData.total)}`);
      lines.push(`Vendas anteriores;${prevData.count}`);
      lines.push(`Variação vendas;${varPct(stats.count, prevData.count)}`);
      lines.push(`Valor médio anterior;${prevData.avg.toFixed(2)}`);
      lines.push(`Variação valor médio;${varPct(stats.avgTicket, prevData.avg)}`);
      lines.push("");
    }
    lines.push("PAGAMENTOS");
    lines.push("Método;Valor");
    Object.entries(stats.byPayment).forEach(([k, v]) => {
      lines.push(`${(PAYMENT_LABELS[k]?.label || k)};${v.toFixed(2)}`);
    });
    lines.push("");
    lines.push("PRODUTOS (Curva ABC)");
    lines.push("Ranking;Produto;Qtd;Receita;Classe");
    stats.topProducts.forEach((p, i) => {
      lines.push(`${i + 1};${p.name.replace(/;/g, ",")};${p.qty};${p.revenue.toFixed(2)};${p.abc}`);
    });
    if (operatorStats.length) {
      lines.push("");
      lines.push("OPERADORES");
      lines.push("Ranking;Operador;Vendas;Faturamento");
      operatorStats.forEach((o, i) => {
        lines.push(`${i + 1};${o.name.replace(/;/g, ",")};${o.count};${o.total.toFixed(2)}`);
      });
    }
    // 4.7: seções que faltavam no CSV
    if (dailyRevenue.length) {
      lines.push("");
      lines.push("FATURAMENTO POR DIA");
      lines.push("Data;Faturamento");
      dailyRevenue.forEach((d) => {
        lines.push(`${d.label};${d.total.toFixed(2)}`);
      });
    }
    const hoursSorted = Object.entries(stats.byHour)
      .map(([h, c]) => ({ hour: Number(h), count: Number(c) }))
      .sort((a, b) => a.hour - b.hour);
    if (hoursSorted.length) {
      lines.push("");
      lines.push("HORÁRIO DE PICO");
      lines.push("Hora;Vendas");
      hoursSorted.forEach(({ hour, count }) => {
        lines.push(`${String(hour).padStart(2, "0")}:00;${count}`);
      });
      if (stats.peakHour) {
        lines.push(`Pico;${String(stats.peakHour.hour).padStart(2, "0")}:00 (${plural(stats.peakHour.count, "venda")})`);
      }
    }
    const csv = "\uFEFF" + lines.join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pdv-relatorio-${period}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Item 1 (19/12): nenhum número do relatório pinta a partir do cache
  // de antes da última venda — skeleton até pedidos, movimentos,
  // operadores, comparativo, custos (e o turno, no drill-down)
  // confirmarem o dado desta abertura. Trocar de período idem.
  const fresh = pdvFreshGateAll([
    ordersQuery,
    movementsQuery,
    operatorStatsQuery,
    prevQuery,
    costQuery,
    drillSessionQuery,
    drillMovementsQuery,
    devolucoesQuery,
  ]);
  if (fresh.showSkeleton) {
    return (
      <div className="p-3 space-y-3" aria-busy="true">
        <div className="flex items-center gap-2 text-sm font-bold text-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          Carregando relatório atualizado…
        </div>
        <div className="grid grid-cols-2 gap-2">
          <PdvFreshSkeleton lines={2} label="Atualizando valores…" />
          <PdvFreshSkeleton lines={2} label="Atualizando valores…" />
        </div>
        <PdvFreshSkeleton lines={3} label="Atualizando valores…" />
      </div>
    );
  }

  // Dados derivados para os gráficos (só quando há stats)
  const paymentData = stats
    ? Object.entries(stats.byPayment)
        .sort((a, b) => b[1] - a[1])
        .map(([method, value], i) => ({
          name: PAYMENT_LABELS[method]?.label || method,
          value,
          color: PAYMENT_COLORS[method] || PAYMENT_FALLBACK_COLORS[i % PAYMENT_FALLBACK_COLORS.length],
        }))
    : [];
  const hourData = stats
    ? Array.from({ length: 24 }, (_, h) => ({
        hour: `${String(h).padStart(2, "0")}h`,
        vendas: stats.byHour[h] || 0,
      }))
    : [];

  const printStats: PdvReportStats | null = stats
    ? {
        totalSales: stats.totalSales,
        // Turno: PDF mostra bruto/devolução/líquido (item 5).
        faturamentoBruto: turnoFaturamento?.bruto ?? null,
        devolucoes: turnoFaturamento?.devolucoes ?? null,
        faturamentoLiquido: turnoFaturamento?.liquido ?? null,
        totalDiscount: stats.totalDiscount,
        totalCommission: stats.totalCommission,
        hideCommission: isPdvOnlyStore,
        avgTicket: stats.avgTicket,
        count: stats.count,
        byPayment: stats.byPayment,
        topProducts: stats.topProducts,
        peakHour: stats.peakHour,
        conferencia:
          isDrillDown && drillResumo
            ? {
                operador: operatorStats[0]?.name || "Operador",
                periodo: drillPeriodLabel,
                abertura: drillResumo.opening,
                vendas: drillResumo.totalVendido,
                vendasQtd: drillResumo.salesCount,
                vendasPorPagamento: drillResumo.byPayment,
                suprimentos: drillResumo.totalSuprimentos,
                sangrias: drillResumo.totalSangrias,
                saldoEsperado: drillResumo.saldoEsperado,
                valorContado: drillResumo.closing > 0 ? drillResumo.closing : null,
                diferenca: drillResumo.diff,
                destinoDiferenca: closingDispositionLabel(drillSession?.closing_disposition),
                justificativaDiferenca: drillSession?.closing_justification ?? null,
              }
            : null,
      }
    : null;
  const printOperators: PdvReportOperator[] = operatorStats.map((o) => ({
    user_id: o.user_id,
    name: o.name,
    count: o.count,
    total: o.total,
  }));

  /**
   * Exportar PDF (item 13): gera o arquivo de verdade e baixa via Blob —
   * mesmo padrão do CSV. O caminho antigo usava a impressão do navegador,
   * cujo preview é um modal que prendia a página (e paginava o relatório
   * A4 na largura térmica de 80mm da sessão). Ver `@/lib/pdvReportPdf`.
   */
  const handleExportPdf = async () => {
    if (!printStats) return;
    const { downloadPdvReportPdf } = await import("@/lib/pdvReportPdf");
    downloadPdvReportPdf({
      storeName: storeName ?? "Loja",
      periodLabel: sessionId ? "Relatório do turno" : periodLabels[period],
      dateRangeLabel: drillPeriodLabel,
      stats: printStats,
      operators: printOperators,
      filename: `pdv-relatorio-${period}-${new Date().toISOString().slice(0, 10)}.pdf`,
    });
  };

  return (
    <>
      <div className="p-3 space-y-4 pb-6">
        <PdvPendingSyncNotice storeId={storeId} />
        {/* Seletor de período — oculto no drill-down de turno (a sessão delimita os dados) */}
        <div className="space-y-2">
          <div className="flex gap-1.5 flex-wrap items-center">
            {!isDrillDown && (["today", "yesterday", "week", "month", "custom"] as Period[]).map(p => (
              <button key={p} onClick={() => setPeriod(p)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${period === p ? "bg-primary text-primary-foreground border-primary" : "bg-muted/50 text-muted-foreground border-border hover:bg-muted"}`}>
                {periodLabels[p]}
              </button>
            ))}
            {stats && (
              <div className="ml-auto flex gap-1.5">
                <button
                  onClick={handleExportPdf}
                  className="px-3 py-1.5 rounded-full text-xs font-bold border border-border bg-muted/50 text-muted-foreground hover:bg-muted transition-colors flex items-center gap-1"
                  title="Exportar PDF"
                >
                  <Printer className="h-3 w-3" /> PDF
                </button>
                <button
                  onClick={exportCsv}
                  className="px-3 py-1.5 rounded-full text-xs font-bold border border-primary/40 bg-primary/10 text-primary hover:bg-primary/20 transition-colors flex items-center gap-1"
                  title="Exportar CSV"
                >
                  <Download className="h-3 w-3" /> CSV
                </button>
              </div>
            )}
          </div>
          {!isDrillDown && (
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>
                Período: <b className="text-foreground">{dateRangeLabel}</b>
                {prevData ? " · comparação com o período anterior" : ""}
              </span>
              <PdvUpdatingBadge show={fresh.showUpdating} />
            </p>
          )}
          {isDrillDown && <PdvUpdatingBadge show={fresh.showUpdating} />}
          {period === "custom" && !isDrillDown && (
            <div className="space-y-1.5">
              <div className="flex gap-2">
                <input type="date" value={customStart} onChange={e => setCustomStart(e.target.value)}
                  className="flex-1 px-3 py-2 bg-muted/40 rounded-xl text-xs border border-border/50 focus:outline-none focus:ring-2 focus:ring-primary/30" />
                <input type="date" value={customEnd} onChange={e => setCustomEnd(e.target.value)}
                  className="flex-1 px-3 py-2 bg-muted/40 rounded-xl text-xs border border-border/50 focus:outline-none focus:ring-2 focus:ring-primary/30" />
              </div>
              {customDatesInverted && (
                <p className="text-xs font-bold text-red-500">Data inicial maior que a final.</p>
              )}
              {period === "custom" && (!customStart || !customEnd) && (
                <p className="text-xs font-bold text-primary">Selecione as duas datas — sem elas, são exibidos os dados de hoje.</p>
              )}
            </div>
          )}
        </div>

        {/* Conferência de caixa do turno (drill-down) */}
        {isDrillDown && sessionId && (
          <PdvTurnoConferenciaCard
            sessionId={sessionId}
            operatorName={operatorStats[0]?.name}
            devolucoesCents={devolucoesCents}
            valeEmitidoCents={devolucoesQuery.data?.voucher_issued_cents ?? null}
            valeResgatadoCents={devolucoesQuery.data?.voucher_redeemed_cents ?? null}
          />
        )}

        {/* Resumo do turno aberto — conferir sem fechar o caixa */}
        {!isDrillDown && currentSessionId && (
          <div className="space-y-1.5">
            <p className="text-xs font-bold text-muted-foreground">
              Resumo do turno aberto (conferência gerencial — não
              precisa fechar o turno para conferir)
            </p>
            <PdvTurnoConferenciaCard
              sessionId={currentSessionId}
              operatorName={operatorStats[0]?.name}
              devolucoesCents={
                openTurnoQuery.data?.returns_cents == null
                  ? null
                  : Math.round(Number(openTurnoQuery.data.returns_cents) || 0)
              }
              valeEmitidoCents={openTurnoQuery.data?.voucher_issued_cents ?? null}
              valeResgatadoCents={openTurnoQuery.data?.voucher_redeemed_cents ?? null}
            />
          </div>
        )}

        {!stats ? (
          <div className="text-center py-12 text-muted-foreground">
            <BarChart3 className="h-10 w-10 mx-auto mb-2 opacity-20" />
            <p className="text-sm font-medium">
              {customDatesInverted
                ? "Data inicial maior que a final"
                : isDrillDown ? "Nenhuma venda neste turno" : "Nenhuma venda no período"}
            </p>
            {!customDatesInverted && (
              <p className="text-xs mt-1">Faça vendas no PDV para ver os relatórios</p>
            )}
          </div>
        ) : (
          <>
            {/* ── Resumo geral (com comparativo) ── */}
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-card border border-border rounded-2xl p-3.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-1">
                  <TrendingUp className="h-3.5 w-3.5 text-primary" />
                  <p className="text-xs text-muted-foreground uppercase font-bold tracking-wider">{turnoFaturamento ? "Faturamento líquido" : "Faturamento"}</p>
                  {!sessionId && (
                    <span className="ml-auto">
                      <VariationBadge current={stats.totalSales} previous={prevData?.total ?? 0} formatDelta={(d) => formatBRL(d)} />
                    </span>
                  )}
                </div>
                <p className="text-xl font-black tabular-nums text-primary">{formatBRL(turnoFaturamento ? turnoFaturamento.liquido : stats.totalSales)}</p>
                {turnoFaturamento ? (
                  <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                    Bruto {formatBRL(turnoFaturamento.bruto)} · Descontos −{formatBRL(stats.totalDiscount)} · Taxa +{formatBRL(stats.totalServiceFee)} · Devoluções −{formatBRL(turnoFaturamento.devolucoes)}
                  </p>
                ) : isDrillDown ? (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Devoluções não carregadas — valor sem deduzir devolução.
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                  {plural(stats.count, "venda")}
                  {!sessionId && (
                    <VariationBadge current={stats.count} previous={prevData?.count ?? 0} />
                  )}
                </p>
              </div>

              <div className="bg-card border border-border rounded-2xl p-3.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-1">
                  <Receipt className="h-3.5 w-3.5 text-primary" />
                  <p className="text-xs text-muted-foreground uppercase font-bold tracking-wider">Valor médio por venda</p>
                  {!sessionId && (
                    <span className="ml-auto">
                      <VariationBadge current={stats.avgTicket} previous={prevData?.avg ?? 0} formatDelta={(d) => formatBRL(d)} />
                    </span>
                  )}
                </div>
                <p className="text-xl font-black tabular-nums text-foreground">{formatBRL(stats.avgTicket)}</p>
                <p className="text-xs text-muted-foreground mt-0.5">por venda</p>
              </div>

              <div className="bg-card border border-border rounded-2xl p-3.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-1">
                  <Percent className="h-3.5 w-3.5 text-muted-foreground" />
                  <p className="text-xs text-muted-foreground uppercase font-bold tracking-wider">Descontos</p>
                </div>
                <p className="text-xl font-black tabular-nums text-foreground">{formatBRL(stats.totalDiscount)}</p>
                <p className="text-xs text-muted-foreground mt-0.5">{stats.discountRate.toFixed(1)}% do total</p>
              </div>

              {stats.totalServiceFee > 0 && (
              <div className="bg-card border border-border rounded-2xl p-3.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-1">
                  <Percent className="h-3.5 w-3.5 text-muted-foreground" />
                  <p className="text-xs text-muted-foreground uppercase font-bold tracking-wider">Taxa de serviço</p>
                </div>
                <p className="text-xl font-black tabular-nums text-foreground">{formatBRL(stats.totalServiceFee)}</p>
                <p className="text-xs text-muted-foreground mt-0.5">separada do consumo de {formatBRL(stats.totalSubtotal)}</p>
              </div>
              )}

              {!isPdvOnlyStore && (
              <div className="bg-card border border-border rounded-2xl p-3.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-1">
                  <ArrowUpRight className="h-3.5 w-3.5 text-primary" />
                  <p className="text-xs text-muted-foreground uppercase font-bold tracking-wider">Comissão da plataforma</p>
                </div>
                <p className="text-xl font-black tabular-nums text-foreground">{formatBRL(stats.totalCommission)}</p>
              </div>
              )}

              <div className="bg-card border border-border rounded-2xl p-3.5 col-span-2">
                <p className="text-xs text-muted-foreground uppercase font-bold tracking-wider mb-1">Lucro bruto</p>
                {stats.revenueWithCost > 0 ? (
                  <>
                    <p className="text-xl font-black tabular-nums text-emerald-600 dark:text-emerald-400">
                      {formatBRL(stats.grossProfit)}
                      <span className="text-xs font-bold text-muted-foreground"> · margem {Math.round((stats.grossProfit / stats.revenueWithCost) * 100)}%</span>
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Custo da mercadoria: {formatBRL(stats.totalCost)} · já abatido o desconto
                      {stats.qtyWithoutCost > 0 ? ` · ${stats.qtyWithoutCost} item(ns) sem custo cadastrado, fora do lucro` : ""}
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Sem custo cadastrado nos produtos vendidos — cadastre o custo no produto para ver o lucro. Nada é estimado.
                  </p>
                )}
              </div>
            </div>

            {/* ── Faturamento por dia (oculto no drill-down: buckets vazios) ── */}
            {!isDrillDown && (
            <div className="bg-card border border-border rounded-2xl p-4">
              <div className="flex items-center gap-2 mb-3">
                <BarChart3 className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-black">Faturamento por Dia</h3>
              </div>
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={dailyRevenue} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" opacity={0.5} />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 8, fill: "hsl(var(--muted-foreground))" }}
                      tickLine={false}
                      axisLine={false}
                      minTickGap={24}
                    />
                    <YAxis
                      tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }}
                      tickLine={false}
                      axisLine={false}
                      width={40}
                      // Escala proporcional ao maior dia (item 6): base 0,
                      // teto com folga legível — sem cortar o pico nem
                      // inflar dia fraco. Dia sem venda entra como 0.
                      domain={[0, computeBarChartYMax(dailyRevenue.map((d) => d.total))]}
                      tickCount={5}
                      tickFormatter={(v: number) => formatAxisValue(v)}
                    />
                    <Tooltip
                      content={<PdvChartTooltip formatter={(v) => formatBRL(v)} />}
                      cursor={{ fill: "hsl(var(--muted))", opacity: 0.35 }}
                    />
                    <Bar dataKey="total" name="Faturamento" fill="hsl(var(--primary))" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            )}

            {/* ── Por forma de pagamento ── */}
            <div className="bg-card border border-border rounded-2xl p-4">
              <div className="flex items-center gap-2 mb-1">
                <Banknote className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-black">Formas de Pagamento</h3>
              </div>
              <div className="relative h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={paymentData}
                      dataKey="value"
                      nameKey="name"
                      innerRadius="62%"
                      outerRadius="88%"
                      paddingAngle={2}
                      strokeWidth={0}
                    >
                      {paymentData.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip content={<PdvChartTooltip formatter={(v) => formatBRL(v)} />} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <p className="text-xs text-muted-foreground uppercase font-bold tracking-wider">Total</p>
                  <p className="text-base font-black tabular-nums">{formatBRL(stats.totalSales)}</p>
                </div>
              </div>
              <div className="space-y-2.5 mt-2">
                {paymentData.map((entry) => {
                  const pct = stats.totalSales > 0 ? (entry.value / stats.totalSales) * 100 : 0;
                  const methodKey = Object.keys(PAYMENT_LABELS).find(
                    (k) => PAYMENT_LABELS[k].label === entry.name
                  );
                  const pm = methodKey ? PAYMENT_LABELS[methodKey] : null;
                  const Icon = pm?.icon || Receipt;
                  return (
                    <div key={entry.name}>
                      <div className="flex items-center gap-2 mb-1">
                        <div
                          className="w-6 h-6 rounded-lg flex items-center justify-center"
                          style={{ backgroundColor: `${entry.color}1a`, color: entry.color }}
                        >
                          <Icon className="h-3 w-3" />
                        </div>
                        <span className="text-xs font-semibold text-foreground flex-1">{entry.name}</span>
                        <span className="text-xs font-black tabular-nums text-foreground">{formatBRL(entry.value)}</span>
                        <span className="text-xs text-muted-foreground w-8 text-right tabular-nums">{pct.toFixed(0)}%</span>
                      </div>
                      <div className="h-1.5 bg-muted/40 rounded-full overflow-hidden ml-8">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${pct}%`, backgroundColor: entry.color }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* ── Horário de pico ── */}
            {stats.peakHour && (
              <div className="bg-card border border-border rounded-2xl p-4">
                <div className="flex items-center gap-2 mb-3">
                  <Clock className="h-4 w-4 text-primary" />
                  <h3 className="text-sm font-black">Horário de Pico</h3>
                  <span className="text-xs bg-primary/10 text-primary font-bold px-2 py-0.5 rounded-full ml-auto tabular-nums">
                    {String(stats.peakHour.hour).padStart(2, "0")}:00 — {plural(stats.peakHour.count, "venda")}
                  </span>
                </div>
                <div className="h-36">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={hourData} margin={{ top: 4, right: 4, bottom: 0, left: -20 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" opacity={0.5} />
                      <XAxis
                        dataKey="hour"
                        tick={{ fontSize: 8, fill: "hsl(var(--muted-foreground))" }}
                        interval={5}
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        tick={{ fontSize: 8, fill: "hsl(var(--muted-foreground))" }}
                        tickLine={false}
                        axisLine={false}
                        allowDecimals={false}
                        domain={[0, computeBarChartYMax(hourData.map((d) => d.vendas))]}
                        width={28}
                      />
                      <Tooltip
                        content={<PdvChartTooltip />}
                        cursor={{ fill: "hsl(var(--muted))", opacity: 0.35 }}
                      />
                      <Bar dataKey="vendas" name="Vendas" radius={[3, 3, 0, 0]}>
                        {hourData.map((d, i) => (
                          <Cell
                            key={i}
                            fill={d.hour === `${String(stats.peakHour.hour).padStart(2, "0")}h` ? "hsl(var(--primary))" : "hsl(var(--primary) / 0.25)"}
                          />
                        ))}
                      </Bar>
                    </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
            )}

            {/* ── Produtos mais vendidos (Curva ABC) ── */}
            {stats.topProducts.length > 0 && (
              <div className="bg-card border border-border rounded-2xl p-4">
                <div className="flex items-center gap-2 mb-1">
                  <Trophy className="h-4 w-4 text-primary" />
                  <h3 className="text-sm font-black">Ranking de Produtos</h3>
                  <span className="text-xs text-muted-foreground ml-auto">Curva ABC</span>
                </div>
                <div className="flex gap-1.5 mb-2">
                  {([["revenue", "Faturamento"], ["qty", "Quantidade"], ["profit", "Lucro"]] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setRankingSort(value)}
                      className={`px-2.5 py-1 rounded-full text-xs font-bold border ${rankingSort === value ? "bg-primary text-primary-foreground border-primary" : "bg-muted/50 text-muted-foreground border-border"}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground mb-3">
                  <span className="text-emerald-600 font-bold">A</span> = 80% da receita ·{" "}
                  <span className="text-foreground font-bold">B</span> = 15% ·{" "}
                  <span className="text-red-400 font-bold">C</span> = 5%
                </p>

                <div className="space-y-2">
                  {(expandProducts ? [...stats.topProducts].sort((a, b) => b[rankingSort] - a[rankingSort]) : [...stats.topProducts].sort((a, b) => b[rankingSort] - a[rankingSort]).slice(0, 5)).map((p, i) => {
                    const abcColors: Record<string, string> = {
                      A: "bg-emerald-500/15 text-emerald-600 border-emerald-500/30",
                      B: "bg-muted text-foreground border-border",
                      C: "bg-red-400/15 text-red-500 border-red-400/30",
                    };
                    const maxRevenue = stats.topProducts[0]?.revenue || 1;
                    const pct = (p.revenue / maxRevenue) * 100;

                    return (
                      <div key={p.name} className="flex items-center gap-2">
                        <span className="text-xs font-black text-muted-foreground w-4 tabular-nums">{i + 1}</span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 mb-0.5">
                            <p className="text-xs font-semibold text-foreground truncate">{p.name}</p>
                            <span className={`text-xs font-black px-1 py-0.5 rounded border ${abcColors[p.abc]}`}>{p.abc}</span>
                          </div>
                          <div className="h-1.5 bg-muted/40 rounded-full overflow-hidden">
                            <div className="h-full bg-primary/70 rounded-full" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-black tabular-nums text-foreground">{formatBRL(p.revenue)}</p>
                          <p className="text-xs text-muted-foreground tabular-nums">
                            {p.soldByWeight ? formatKg(p.qty) : `${p.qty}x`}{p.hasCost ? ` · lucro ${formatBRL(p.profit)}` : " · sem custo"}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {stats.topProducts.length > 5 && (
                  <button
                    onClick={() => setExpandProducts(!expandProducts)}
                    className="w-full mt-3 py-2 text-xs font-bold text-muted-foreground hover:text-foreground transition-colors flex items-center justify-center gap-1"
                  >
                    {expandProducts ? <><ChevronUp className="h-3 w-3" /> Mostrar menos</> : <><ChevronDown className="h-3 w-3" /> Ver todos ({stats.topProducts.length})</>}
                  </button>
                )}
              </div>
            )}

            {/* ── Produtividade por operador ── */}
            {operatorStats.length > 0 && (
              <div className="bg-card border border-border rounded-2xl p-4">
                <div className="flex items-center gap-2 mb-3">
                  <Users className="h-4 w-4 text-primary" />
                  <h3 className="text-sm font-black">Produtividade por Operador</h3>
                </div>
                <div className="space-y-2">
                  {operatorStats.map((o, i) => {
                    const max = operatorStats[0]?.total || 1;
                    const pct = (o.total / max) * 100;
                    const share = stats.totalSales > 0 ? (o.total / stats.totalSales) * 100 : 0;
                    return (
                      <div key={o.user_id} className="flex items-center gap-2">
                        <span className="text-xs font-black text-muted-foreground w-4 tabular-nums">{i + 1}</span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 mb-0.5">
                            <p className="text-xs font-semibold text-foreground truncate">{o.name}</p>
                            <span className="text-xs font-bold text-muted-foreground tabular-nums">{plural(o.count, "venda")}</span>
                          </div>
                          <div className="h-1.5 bg-muted/40 rounded-full overflow-hidden">
                            <div className="h-full bg-primary/70 rounded-full" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-black tabular-nums text-foreground">{formatBRL(o.total)}</p>
                          <p className="text-xs text-muted-foreground tabular-nums">{share.toFixed(0)}%</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Caixa que fechou a venda. Garçom e autorizador ficam separados, abaixo e no Histórico.
                </p>
              </div>
            )}

            {waiterStats.length > 0 && (
              <div className="bg-card border border-border rounded-2xl p-4">
                <div className="flex items-center gap-2 mb-3">
                  <Users className="h-4 w-4 text-primary" />
                  <h3 className="text-sm font-black">Produtividade por Garçom</h3>
                </div>
                <div className="space-y-2">
                  {waiterStats.map((w, i) => {
                    const max = waiterStats[0]?.total || 1;
                    const pct = (w.total / max) * 100;
                    const share = waiterStatsTotal > 0 ? (w.total / waiterStatsTotal) * 100 : 0;
                    return (
                      <div key={w.key} className="flex items-center gap-2">
                        <span className="text-xs font-black text-muted-foreground w-4 tabular-nums">{i + 1}</span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 mb-0.5">
                            <p className="text-xs font-semibold text-foreground truncate">{w.name}</p>
                            <span className="text-xs font-bold text-muted-foreground tabular-nums">{plural(w.count, "comanda")}</span>
                          </div>
                          <div className="h-1.5 bg-muted/40 rounded-full overflow-hidden">
                            <div className="h-full bg-primary/70 rounded-full" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-black tabular-nums text-foreground">{formatBRL(w.total)}</p>
                          <p className="text-xs text-muted-foreground tabular-nums">{share.toFixed(0)}%</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Total das comandas {formatBRL(waiterStatsTotal)} — quem lançou, separado de quem fechou no caixa.
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
};

