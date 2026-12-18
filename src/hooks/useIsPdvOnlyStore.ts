import { useQuery } from "@tanstack/react-query";
import { fetchStorePlanRow, storePlanRowQueryKey } from "@/hooks/storePlanRow";

/**
 * true quando o plano ativo da loja é "Somente PDV" (pdv_only, sem
 * delivery/vitrine). Leitura leve: reaproveita a linha crua de
 * `store_plans` já compartilhada por useStorePlan/usePendingRepasse
 * (mesma queryKey — nas cascas do painel não gera busca nova).
 * Enquanto o plano não carrega, devolve false (textos de delivery).
 */
export function useIsPdvOnlyStore(storeId: string | undefined | null): boolean {
  const { data } = useQuery({
    queryKey: storePlanRowQueryKey(storeId),
    queryFn: () => fetchStorePlanRow(storeId!),
    enabled: !!storeId,
    staleTime: 1000 * 60 * 5,
  });
  return (data as any)?.plan_type === "pdv_only";
}
