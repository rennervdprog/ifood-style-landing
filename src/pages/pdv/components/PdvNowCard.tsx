import { useQuery } from "@tanstack/react-query";
import { Activity, TrendingUp, Clock } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { chunk } from "@/lib/batch";
import { formatBRL } from "@/lib/utils";

/** Fase 4 item 4.8 (F6-estática): resumo do turno, sem atualização agressiva. */
const NOW_REFETCH_MS = 60_000;
const NOW_ORDERS_LIMIT = 200;

interface Props {
  sessionId?: string | null;
  vendasTotal: number;
  vendasCount: number;
  ticketMedio: number;
  /** Item 1: operador comum não vê faturamento do turno. */
  hideSensitive?: boolean;
}

/**
 * Dashboard "Agora" — visão em tempo real do turno atual: totais, ticket médio,
 * top 3 produtos e últimas 5 vendas. Fica acima do catálogo na tela de venda.
 */
export const PdvNowCard = ({ sessionId, vendasTotal, vendasCount, ticketMedio, hideSensitive }: Props) => {
  const { data } = useQuery({
    queryKey: ["pdv-now", sessionId],
    enabled: !!sessionId && !hideSensitive,
    // 60s: o card é resumo do turno, não precisa de atualização agressiva.
    refetchInterval: NOW_REFETCH_MS,
    queryFn: async () => {
      const { data: orders } = await supabase
        .from("orders")
        .select("id, total_price, created_at, status")
        .eq("pdv_session_id", sessionId)
        .order("created_at", { ascending: false })
        .limit(NOW_ORDERS_LIMIT);
      const ok = (orders || []).filter((o: any) => o.status !== "cancelado");
      const ids = ok.map((o: any) => o.id);
      let topProducts: { name: string; qty: number }[] = [];
      if (ids.length) {
        const batches = await Promise.all(
          chunk(ids, 100).map(async (orderIds) => {
            const { data, error } = await supabase
              .from("order_items")
              .select("product_id, quantity, products(name)")
              .in("order_id", orderIds);
            if (error) throw error;
            return data ?? [];
          }),
        );
        const map = new Map<string, { name: string; qty: number }>();
        batches.flat().forEach((it: any) => {
          const name = it.products?.name || "Produto";
          const cur = map.get(it.product_id) || { name, qty: 0 };
          cur.qty += Number(it.quantity || 0);
          map.set(it.product_id, cur);
        });
        topProducts = Array.from(map.values()).sort((a, b) => b.qty - a.qty).slice(0, 3);
      }
      return {
        lastSales: ok.slice(0, 5).map((o: any) => ({
          id: o.id,
          total: Number(o.total_price || 0),
          at: o.created_at as string,
        })),
        topProducts,
      };
    },
  });

  const lastSales = data?.lastSales ?? [];
  const topProducts = data?.topProducts ?? [];

  if (hideSensitive) {
    return (
      <div className="border-b border-border bg-background px-3 py-2 shrink-0 flex items-center gap-2">
        <Activity className="h-3.5 w-3.5 text-primary" />
        <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Agora</span>
        <span className="ml-auto text-xs text-muted-foreground">{vendasCount} venda(s) neste turno</span>
      </div>
    );
  }

  return (
    <div className="border-b border-border bg-background px-3 py-2 shrink-0">
      <div className="flex items-center gap-2 mb-2">
        <Activity className="h-3.5 w-3.5 text-primary" />
        <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Agora</span>
        <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> ao vivo
        </span>
      </div>
      <div className="grid grid-cols-3 gap-2 mb-2">
        <Stat label="Faturamento" value={formatBRL(vendasTotal)} />
        <Stat label="Vendas" value={String(vendasCount)} />
        <Stat label="Valor médio por venda" value={formatBRL(ticketMedio)} />
      </div>
      {(topProducts.length > 0 || lastSales.length > 0) && (
        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-border/60">
          <div>
            <div className="flex items-center gap-1 mb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <TrendingUp className="h-3 w-3" /> Top 3
            </div>
            {topProducts.length === 0 ? (
              <div className="text-xs text-muted-foreground">—</div>
            ) : topProducts.map((p, i) => (
              <div key={i} className="flex justify-between text-xs">
                <span className="truncate text-foreground/80">{i + 1}. {p.name}</span>
                <span className="pdv-mono font-semibold text-foreground">{p.qty}x</span>
              </div>
            ))}
          </div>
          <div>
            <div className="flex items-center gap-1 mb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <Clock className="h-3 w-3" /> Últimas
            </div>
            {lastSales.length === 0 ? (
              <div className="text-xs text-muted-foreground">—</div>
            ) : lastSales.map((s) => (
              <div key={s.id} className="flex justify-between text-xs">
                <span className="text-foreground/80">{new Date(s.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span>
                <span className="pdv-mono font-semibold text-emerald-600">{formatBRL(s.total)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="min-w-0 overflow-hidden bg-card border border-border rounded-md px-2 py-1.5">
    <div className="text-[10px] leading-tight font-bold uppercase tracking-normal text-muted-foreground break-words sm:text-xs sm:tracking-wider">{label}</div>
    <div className="text-[13px] leading-tight font-black pdv-mono text-foreground truncate sm:text-sm">{value}</div>
  </div>
);