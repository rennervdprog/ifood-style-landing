import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { startOfMonth, endOfMonth } from "date-fns";
import { PDV_FRESH_QUERY_OPTIONS } from "@/lib/pdvFreshData";

/**
 * Saldo do mês do balcão — fonte única do Financeiro do PDV.
 *
 * Resultado do mês = vendas finalizadas do balcão no mês.
 * Sangria não é despesa e suprimento/troco não são receita: são
 * movimento de gaveta e ficam fora do resultado (só aparecem na
 * conta da gaveta).
 * Fonte: pdv_movements do mês, com a venda cruzada com orders.status —
 * só conta o pedido `finalizado` do balcão (venda cancelada fica fora;
 * movimento `cancellation` não é somado). Sangria/suprimento não têm
 * pedido e entram direto.
 *
 * Atenção: saldo do mês NÃO é o dinheiro da gaveta. A gaveta é do turno
 * aberto (troco inicial + vendas em dinheiro − sangrias + suprimentos,
 * ver PdvGavetaCard / calcPdvTurnoResumo).
 */
export function usePdvSaldoMes(storeId: string) {
  return useQuery({
    queryKey: ["pdv-financeiro-fluxo-mes", storeId],
    queryFn: async () => {
      const start = startOfMonth(new Date()).toISOString();
      const end = endOfMonth(new Date()).toISOString();
      const { data, error } = await (supabase.from("pdv_movements" as any) as any)
        .select("amount, type, orders(status, order_source)")
        .eq("store_id", storeId)
        .in("type", ["sale", "sangria", "suprimento"])
        .gte("created_at", start)
        .lte("created_at", end);
      if (error) throw error;
      let vendas = 0;
      let sangrias = 0;
      let suprimentos = 0;
      const rows = (data ?? []) as any[];
      rows.forEach((m) => {
        const v = Number(m.amount ?? 0);
        if (m.type === "sale") {
          const order = m.orders as { status?: string; order_source?: string } | null;
          // Item 5 (19/12): só venda cancelada fica fora. Sem pedido
          // vinculado ou status diferente de "finalizado" não some do
          // resultado (senão diverge do Recebido no mês/Relatórios).
          if (order?.status === "cancelado") return;
          if (order && order.order_source && order.order_source !== "pdv") return;
          vendas += v;
        } else if (m.type === "sangria") sangrias += v;
        else if (m.type === "suprimento") suprimentos += v;
      });
      return { vendas, sangrias, suprimentos, entradas: vendas, saidas: 0, saldo: vendas };
    },
    enabled: !!storeId,
    // Item 1 (19/12): abrir o Financeiro sempre busca de novo e a tela
    // só pinta depois deste fetch (pdvFreshGate) — nada de saldo velho.
    ...PDV_FRESH_QUERY_OPTIONS,
    refetchInterval: 30_000,
  });
}
