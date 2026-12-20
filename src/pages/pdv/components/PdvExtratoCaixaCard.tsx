import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Receipt, ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { paymentMethodLabel } from "@/lib/orderLabels";
import { startOfMonth, endOfMonth } from "date-fns";
import QueryErrorState from "@/components/QueryErrorState";
import { PDV_FRESH_QUERY_OPTIONS, pdvFreshGate } from "@/lib/pdvFreshData";
import { PdvUpdatingBadge } from "@/components/pdv/PdvFreshState";

const TYPE_LABELS: Record<string, string> = {
  sale: "Venda",
  troco_inicial: "Troco inicial",
  sangria: "Sangria",
  suprimento: "Suprimento",
  refund: "Reembolso",
  cancellation: "Cancelamento",
};

/** Motivos de sangria/suprimento (slug gravado -> rotulo). Item 6:
 * lancamento de troco aparecia sem rotulo no extrato. */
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

function movementLabel(m: any): string {
  const base = TYPE_LABELS[m.type as string] ?? m.type;
  const reason = m.reason_category ? REASON_LABELS[m.reason_category] : null;
  if (reason && m.type !== "sale") return `${base} · ${reason}`;
  const desc = typeof m.description === "string" ? m.description.trim() : "";
  if (desc && REASON_LABELS[desc] && m.type !== "sale") return `${base} · ${REASON_LABELS[desc]}`;
  return base;
}

/** Tipos que representam entrada de caixa (verde). */
const INFLOW_TYPES = new Set(["sale", "suprimento", "troco_inicial"]);

/** Limite de linhas do extrato do mês — Fase 4 item 4.8. */
const EXTRATO_LIMIT = 100;

const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * Extrato do caixa (PDV) — mês corrente.
 * Lista as movimentações de caixa (vendas, sangrias, suprimentos)
 * a partir de pdv_movements, ordenadas da mais recente para a mais antiga.
 */
export default function PdvExtratoCaixaCard({ storeId }: { storeId: string }) {
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const query = useQuery({
    queryKey: ["pdv-financeiro-extrato-mes", storeId],
    queryFn: async () => {
      const start = startOfMonth(new Date()).toISOString();
      const end = endOfMonth(new Date()).toISOString();
      const [{ data, error }, { data: sessions }] = await Promise.all([
        supabase
          .from("pdv_movements")
          .select("id, type, amount, payment_method, description, reason_category, created_at, operator_id")
          .eq("store_id", storeId)
          .in("type", ["sale", "sangria", "suprimento", "refund", "cancellation"])
          .gte("created_at", start)
          .lte("created_at", end)
          .order("created_at", { ascending: false })
          .limit(EXTRATO_LIMIT),
        (supabase.from("pdv_sessions" as any) as any)
          .select("id, opening_amount, opened_at, opened_by_operator_id")
          .eq("store_id", storeId)
          .gte("opened_at", start)
          .lte("opened_at", end),
      ]);
      if (error) throw error;
      const opIds = [...new Set([...(data || []), ...(sessions || [])]
        .map((m: any) => m.operator_id || m.opened_by_operator_id).filter(Boolean))];
      const opNames: Record<string, string> = {};
      if (opIds.length) {
        const { data: ops } = await (supabase.from("pdv_operators" as any) as any)
          .select("id, name").in("id", opIds);
        (ops || []).forEach((o: any) => { opNames[o.id] = o.name; });
      }
      const trocoInicial = (sessions || []).map((sess: any) => ({
        id: `troco-${sess.id}`,
        type: "troco_inicial",
        amount: sess.opening_amount,
        payment_method: null,
        description: null,
        created_at: sess.opened_at,
        operator_name: opNames[sess.opened_by_operator_id] || null,
      }));
      return [...(data || []).map((m: any) => ({ ...m, operator_name: opNames[m.operator_id] || null })), ...trocoInicial]
        .sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)));
    },
    ...PDV_FRESH_QUERY_OPTIONS,
    refetchInterval: 30_000,
  });
  const { data, isSuccess, refetch } = query;
  // Item 1: skeleton até o dado desta abertura; refetch posterior avisa.
  const fresh = pdvFreshGate(query);
  const isLoading = fresh.showSkeleton;
  const visible = (data || []).filter((m: any) => typeFilter === "all" || m.type === typeFilter);

  return (
    <Card className="rounded-none border-0 border-l-4 border-l-violet-500 bg-card shadow-none">
      <CardContent className="space-y-2 px-4 pb-4 pt-4">
        <div className="flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest font-semibold text-muted-foreground">
            Extrato do caixa (PDV)
          </div>
          <span className="flex items-center gap-2">
            <PdvUpdatingBadge show={fresh.showUpdating} />
            <Receipt className="h-4 w-4 text-violet-500" />
          </span>
        </div>
        <div className="flex gap-1.5 flex-wrap">
          {[["all", "Todos"], ["sale", "Vendas"], ["sangria", "Sangrias"], ["suprimento", "Suprimentos"], ["troco_inicial", "Troco inicial"]].map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setTypeFilter(value)}
              className={`px-2.5 py-1 rounded-full text-xs font-bold border ${typeFilter === value ? "bg-primary text-primary-foreground border-primary" : "bg-muted/50 text-muted-foreground border-border"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-3/4" />
          </div>
        ) : isSuccess ? (
          visible.length === 0 ? (
            <div className="text-xs text-muted-foreground py-2">
              Nenhuma movimentação de caixa neste mês.
            </div>
          ) : (
            <ul className="divide-y divide-border/50 max-h-72 overflow-y-auto">
              {visible.map((m: any) => {
                const inflow = INFLOW_TYPES.has(m.type as string);
                const Icon = inflow ? ArrowDownLeft : ArrowUpRight;
                return (
                  <li key={m.id} className="flex items-center justify-between gap-2 py-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          inflow ? "text-emerald-500" : "text-red-500"
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold break-words">
                          {movementLabel(m)}
                          {m.payment_method && (
                            <span className="font-normal text-muted-foreground">
                              {" · "}
                              {paymentMethodLabel(m.payment_method as string)}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground tabular-nums break-words">
                          {formatDateTime(m.created_at as string)}
                          {m.operator_name ? ` · Operador: ${m.operator_name}` : ""}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`text-sm font-bold tabular-nums shrink-0 ${
                        inflow
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-red-500"
                      }`}
                    >
                      {inflow ? "+" : "−"}
                      {formatBRL(Math.abs(Number(m.amount ?? 0)))}
                    </span>
                  </li>
                );
              })}
            </ul>
          )
        ) : (
          <QueryErrorState
            title="Não foi possível carregar o extrato do caixa"
            onRetry={() => refetch()}
          />
        )}
      </CardContent>
    </Card>
  );
}
