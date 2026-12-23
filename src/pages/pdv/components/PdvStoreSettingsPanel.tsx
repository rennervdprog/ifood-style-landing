import { useQuery } from "@tanstack/react-query";
import { Loader2, Settings } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import StoreSettings from "@/components/StoreSettings";
import { PdvDrawerLimitCard } from "@/pages/pdv/components/PdvDrawerLimitCard";
import { PdvDiscountLimitCard } from "@/pages/pdv/components/PdvDiscountLimitCard";
import { PdvOpeningLimitCard } from "@/pages/pdv/components/PdvOpeningLimitCard";
import { PdvCashReceivedLimitCard } from "@/pages/pdv/components/PdvCashReceivedLimitCard";
import { PdvSegmentCard } from "@/pages/pdv/components/PdvSegmentCard";
import { PdvManagerPinCard } from "@/pages/pdv/components/PdvManagerPinCard";
import { resolvePdvSegment } from "@/pages/pdv/state/pdvSegment";
import { APP_VERSION } from "@/lib/appVersion";
import { BUILD_ID, BUILT_AT } from "@/lib/buildInfo";

/**
 * Wrapper que carrega o registro completo da loja e renderiza o
 * componente reutilizável `StoreSettings` dentro da aba do PDV.
 * Usado principalmente por lojas PDV Only, que não têm acesso ao
 * painel `/admin` completo.
 */
export function PdvStoreSettingsPanel({
  storeId,
  cashOpen = false,
  cartItemCount = 0,
  outboxCount = 0,
}: {
  storeId: string;
  /** Bloqueios da troca de segmento (caixa/carrinho/fila offline). */
  cashOpen?: boolean;
  cartItemCount?: number;
  outboxCount?: number;
}) {
  const { data: store, isLoading } = useQuery({
    queryKey: ["pdv-store-full", storeId],
    enabled: !!storeId,
    queryFn: async () => {
      const { data } = await supabase
        .from("stores")
        .select("*")
        .eq("id", storeId)
        .maybeSingle();
      return data as any;
    },
  });

  if (isLoading || !store) {
    return (
      <div className="flex-1 flex items-center justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="p-3">
      <div className="flex items-center gap-2 mb-3">
        <Settings className="h-4 w-4 text-primary" />
        <h2 className="text-sm font-black">Configurações da loja</h2>
      </div>
      {/* Segmento da loja (20/12): boutique/lanches/restaurante/
          pizzaria/pastelaria/varejo, com PIN e categoria da vitrine
          acompanhando. Caixa fechado também chega aqui pela tela de
          abertura (atalho Configurações). */}
      {/* Aba do gerente (22/12): quais ações pedem PIN nesta loja. */}
      <PdvManagerPinCard storeId={store.id} storeSettings={store.settings || null} />
      <PdvSegmentCard
        storeId={store.id}
        store={store}
        cashOpen={cashOpen}
        cartItemCount={cartItemCount}
        outboxCount={outboxCount}
      />
      {/* Item 7: teto de gaveta (alerta de sangria) — config da loja. */}
      <PdvDrawerLimitCard storeId={store.id} storeSettings={store.settings || null} />
      {/* Item 2 (reteste): limite de desconto sem PIN — mesma fonte
          lida pelo caixa, comandas, pedido manual e Auditoria. */}
      <PdvDiscountLimitCard storeId={store.id} storeSettings={store.settings || null} />
      {/* Item 3 (reteste 22h): limite de troco inicial da abertura. */}
      <PdvOpeningLimitCard storeId={store.id} storeSettings={store.settings || null} />
      {/* Item 1 (resíduos 23h): limite do valor recebido em dinheiro. */}
      <PdvCashReceivedLimitCard storeId={store.id} storeSettings={store.settings || null} />
      <StoreSettings
        storeId={store.id}
        pdvOnly
        segment={resolvePdvSegment(store).segment}
        storeName={store.name}
        storeCategory={store.category}
        storeCategories={store.categories || null}
        storeImageUrl={store.image_url}
        storeIsOpen={store.is_open}
        forceClosed={store.force_closed || false}
        storeSlug={store.slug || null}
        storeAddressStreet={store.address_street || null}
        storeAddressNumber={store.address_number || null}
        storeAddressComplement={store.address_complement || null}
        storeAddressNeighborhood={store.address_neighborhood || null}
        storeAddressReference={store.address_reference || null}
        storeAddressCity={store.address_city || null}
        storeAddressState={store.address_state || null}
        storeAddressCep={store.address_cep || null}
        storeDeliveryMode={store.delivery_mode || "platform"}
        storeOwnDeliveryFee={store.own_delivery_fee || 0}
        storeDeliveryFeeType={store.delivery_fee_type || "fixed"}
        storeDeliveryBaseKm={store.delivery_base_km || 0}
        storeDeliveryFeeBase={store.delivery_fee_base || 0}
        storeDeliveryFeePerKm={store.delivery_fee_per_km || 0}
        storeMinimumOrderValue={store.minimum_order_value || 0}
        storeEstimatedDeliveryTime={store.estimated_delivery_time || null}
        storeSettings={store.settings || null}
      />
      {/* Item 6 (23/12/2026): versão/build identificável para
          suporte e reteste, discreto no rodapé de Configurações. */}
      <p className="mt-4 pb-2 text-center text-[11px] text-muted-foreground tabular-nums">
        ItaSuper PDV · versão {APP_VERSION} · build {BUILD_ID}
        {BUILT_AT && BUILT_AT !== "dev" ? ` · ${BUILT_AT}` : ""}
      </p>
    </div>
  );
}