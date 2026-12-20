import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Archive } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import QueryErrorState from "@/components/QueryErrorState";
import { calcPdvTurnoResumo, getCanceledOrderIds } from "@/components/pdv/usePdvTurnoResumo";
import { usePdvSaldoMes } from "@/pages/pdv/components/usePdvSaldoMes";
import { PDV_FRESH_QUERY_OPTIONS, pdvFreshGateAll } from "@/lib/pdvFreshData";
import { PdvUpdatingBadge } from "@/components/pdv/PdvFreshState";
import {
  parseDrawerLimit,
  drawerLimitState,
} from "@/pages/pdv/state/pdvDrawerLimit";

/**
 * "Em gaveta agora" × "Saldo do mês" × "Troco inicial" — três contas
 * diferentes, mostradas separadas para não confundir (item 4):
 *
 * - Em gaveta agora (turno aberto): troco inicial + vendas em dinheiro
 *   do turno − sangrias + suprimentos. É o `saldoEsperado` de
 *   calcPdvTurnoResumo (mesma conta da conferência/fechamento), com
 *   venda cancelada fora dos totais. Sem turno aberto, mostra "Caixa
 *   fechado" — nunca um número inventado.
 * - Saldo do mês: vendas do balcão no mês + suprimentos − sangrias
 *   (usePdvSaldoMes, mesma fonte do card de fluxo). É resultado do mês,
 *   não é o dinheiro que está na gaveta.
 * - Troco inicial: opening_amount da sessão aberta — o valor que estava
 *   na gaveta quando o caixa foi aberto.
 */
export default function PdvGavetaCard({ storeId }: { storeId: string }) {
  const saldoMes = usePdvSaldoMes(storeId);

  const gaveta = useQuery({
    queryKey: ["pdv-financeiro-gaveta", storeId],
    queryFn: async () => {
      const { data: session, error } = await (supabase.from("pdv_sessions" as any) as any)
        .select("id, opening_amount, opened_at, status")
        .eq("store_id", storeId)
        .eq("status", "open")
        .order("opened_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      if (!session) return { open: false as const };

      const [{ data: movements }, { data: orders }, { data: storeRow }] = await Promise.all([
        (supabase.from("pdv_movements" as any) as any)
          .select("*")
          .eq("session_id", session.id),
        (supabase.from("orders" as any) as any)
          .select("id, status")
          .eq("pdv_session_id", session.id),
        (supabase.from("stores" as any) as any)
          .select("settings")
          .eq("id", storeId)
          .maybeSingle(),
      ]);
      const resumo = calcPdvTurnoResumo(
        session,
        (movements ?? []) as any[],
        getCanceledOrderIds((movements ?? []) as any[], (orders ?? []) as any[]),
      );
      return {
        open: true as const,
        emGaveta: resumo.saldoEsperado,
        trocoInicial: resumo.opening,
        dinheiroTurno: resumo.dinheiro,
        sangrias: resumo.totalSangrias,
        suprimentos: resumo.totalSuprimentos,
        // Item 7: teto de gaveta configurado (null = desligado).
        tetoGaveta: parseDrawerLimit((storeRow as any)?.settings),
      };
    },
    enabled: !!storeId,
    // Item 1 (19/12): estado do caixa sempre fresco ao abrir — era este
    // cache que dizia "Caixa fechado" com o caixa aberto.
    ...PDV_FRESH_QUERY_OPTIONS,
    refetchInterval: 30_000,
  });

  // Item 1: skeleton até o dado DESTA abertura chegar (o cache pode ser
  // de antes da abertura/venda); depois, refetch só avisa "Atualizando…".
  const fresh = pdvFreshGateAll([gaveta, saldoMes]);
  const isLoading = fresh.showSkeleton;
  const isError = gaveta.isError || saldoMes.isError;

  return (
    <Card className="rounded-none border-0 border-l-4 border-l-primary bg-card shadow-none">
      <CardContent className="space-y-3 px-4 pb-4 pt-4">
        <div className="flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest font-semibold text-muted-foreground">
            Dinheiro da gaveta × Resultado do mês
          </div>
          <span className="flex items-center gap-2">
            <PdvUpdatingBadge show={fresh.showUpdating} />
            <Archive className="h-4 w-4 text-primary" />
          </span>
        </div>

        {isLoading ? (
          <div className="grid gap-3 sm:grid-cols-3" role="status" aria-label="Carregando caixa atualizado">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : isError ? (
          <QueryErrorState
            title="Não foi possível carregar o caixa"
            onRetry={() => {
              gaveta.refetch();
              saldoMes.refetch();
            }}
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                Dinheiro da gaveta
              </p>
              {gaveta.data?.open === true ? (
                <>
                  <p className="text-2xl font-black tabular-nums text-foreground">
                    {formatBRL(gaveta.data.emGaveta)}
                  </p>
                  <p className="text-xs leading-snug text-muted-foreground">
                    Conta aberta: troco inicial {formatBRL(gaveta.data.trocoInicial)} +{" "}
                    {formatBRL(gaveta.data.dinheiroTurno)} de vendas em dinheiro −{" "}
                    {formatBRL(gaveta.data.sangrias)} de sangrias +{" "}
                    {formatBRL(gaveta.data.suprimentos)} de suprimentos = esperado em gaveta.
                  </p>
                  {gaveta.data.tetoGaveta !== null && (
                    <p className="text-xs font-bold leading-snug text-foreground">
                      Teto de gaveta: {formatBRL(gaveta.data.tetoGaveta)}
                      {drawerLimitState(gaveta.data.emGaveta, gaveta.data.tetoGaveta) === "bloqueio"
                        ? " — acima do dobro do teto: venda em dinheiro bloqueada até sangria ou liberação do gerente."
                        : drawerLimitState(gaveta.data.emGaveta, gaveta.data.tetoGaveta) === "alerta"
                          ? " — gaveta acima do limite, faça sangria."
                          : " — dentro do limite."}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <p className="text-2xl font-black text-foreground">Caixa fechado</p>
                  <p className="text-xs leading-snug text-muted-foreground">
                    Sem turno aberto, não há dinheiro de gaveta pra mostrar. Abra o caixa
                    pra começar o turno.
                  </p>
                </>
              )}
            </div>

            <div className="space-y-1">
              <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                Resultado do mês
              </p>
              <p
                className={`text-2xl font-black tabular-nums ${
                  (saldoMes.data?.saldo ?? 0) >= 0 ? "text-foreground" : "text-red-500"
                }`}
              >
                {formatBRL(saldoMes.data?.saldo ?? 0)}
              </p>
              <p className="text-xs leading-snug text-muted-foreground">
                Só vendas do balcão no mês. Troco inicial, sangria e suprimento são
                movimento de gaveta — não são receita nem despesa aqui.
              </p>
            </div>

            <div className="space-y-1">
              <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                Troco inicial
              </p>
              {gaveta.data?.open === true ? (
                <>
                  <p className="text-2xl font-black tabular-nums text-foreground">
                    {formatBRL(gaveta.data.trocoInicial)}
                  </p>
                  <p className="text-xs leading-snug text-muted-foreground">
                    Valor que estava na gaveta quando este caixa foi aberto. Já está
                    contado no “Em gaveta agora”.
                  </p>
                </>
              ) : (
                <>
                  <p className="text-2xl font-black text-muted-foreground">—</p>
                  <p className="text-xs leading-snug text-muted-foreground">
                    Aparece quando o caixa é aberto, com o valor informado na abertura.
                  </p>
                </>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
