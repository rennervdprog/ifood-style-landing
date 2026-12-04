import { Navigate, Outlet } from "react-router-dom";
import { useUserRouting } from "@/hooks/useUserRouting";
import { useStorePdvAccess } from "@/hooks/useStorePdvAccess";
import { Loader2 } from "lucide-react";

/**
 * Spinner de tela cheia enquanto o roteamento/plano carrega.
 * (PageLoader de App.tsx não é exportado; usa-se o mesmo padrão
 * de Loader2 + animate-spin dos demais fallbacks do app.)
 */
function PdvLoadingFallback() {
  return (
    <div className="min-h-screen bg-background flex items-center justify-center">
      <Loader2 className="h-8 w-8 animate-spin text-primary" />
    </div>
  );
}

/**
 * Gate do módulo PDV (add-on pago).
 * Libera /admin/pdv* e /admin/cardapio com o MESMO critério da página
 * (useStorePdvAccess): `legacy_pdv`, add-on `pdv` ativo ou plano
 * `pdv_only`. Antes a rota lia `store_plans.pdv_enabled`, que divergia
 * da página — loja com add-on ativo era barrada na rota e liberada na
 * página (e vice-versa). Admin da plataforma passa direto.
 */
export function PdvAccessLayout() {
  const { loading, isAdmin, isPdvOnly, storeId } = useUserRouting();
  const pdvAccess = useStorePdvAccess(storeId);

  if (isAdmin) return <Outlet />;
  if (loading || pdvAccess.isLoading) return <PdvLoadingFallback />;
  if (isPdvOnly || pdvAccess.enabled) return <Outlet />;
  return <Navigate to="/admin" replace />;
}

export default PdvAccessLayout;
