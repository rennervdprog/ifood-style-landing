import { useEffect, useMemo, useState, lazy, Suspense } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Loader2, BookOpen, Layers, Pizza, Shirt, Package2, UtensilsCrossed } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useStorePdvAccess } from "@/hooks/useStorePdvAccess";
import { toast } from "sonner";
import MenuBuilder from "@/pages/admin/sections/MenuBuilderReorg";
import { PdvQuickGridEditor } from "@/pages/pdv/components/PdvQuickGridEditor";
import { usePdvOperator } from "@/hooks/usePdvOperator";
import { PdvManagerGate } from "@/pages/pdv/components/PdvManagerGate";
import { resolvePdvSegment } from "@/pages/pdv/state/pdvSegment";

// Sub-tabs pesadas — lazy para não pesar no primeiro paint do PDV.
const AddonManager = lazy(() => import("@/components/AddonManager"));
const BordasTab = lazy(() => import("@/pages/admin/tabs/BordasTab"));
const ApparelProductForm = lazy(() => import("@/pages/pdv/apparel/ApparelProductForm"));
const SnackBarCombosManager = lazy(() => import("@/pages/pdv/snackbar/SnackBarCombosManager"));
const RestaurantDailyMenuManager = lazy(() => import("@/pages/pdv/restaurant/RestaurantDailyMenuManager"));

type SubTab = "cardapio" | "adicionais" | "pizza_pastel" | "boutique" | "combos" | "daily_menu";

/** Cardápio standalone acessível a partir do PDV (principalmente pra lojas pdv_only,
 *  que não têm painel do lojista). Renderiza o mesmo MenuBuilder do painel. */
const PdvCardapioPage = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const urlStoreId = searchParams.get("storeId");

  const ADMIN_STORE_KEY = "pdv_admin_selected_store";
  const [adminStoreId, setAdminStoreId] = useState<string | null>(() => {
    try { return urlStoreId || localStorage.getItem(ADMIN_STORE_KEY); } catch { return urlStoreId || null; }
  });

  // Super-admin vindo de /admin/cardapio?storeId=...: a loja da URL deve
  // vencer qualquer seleção anterior, senão abre o cardápio da última
  // loja operada (mesmo padrão do /admin/pdv).
  useEffect(() => {
    if (!urlStoreId) return;
    try {
      localStorage.setItem(ADMIN_STORE_KEY, urlStoreId);
      localStorage.removeItem("pdv_store_v1");
    } catch {}
    setAdminStoreId((prev) => (prev === urlStoreId ? prev : urlStoreId));
  }, [urlStoreId]);

  const { data: store, isFetched, isError: storeError, refetch: refetchStore } = useQuery({
    retry: 1,
    queryKey: ["pdv-cardapio-store", user?.id, adminStoreId],
    enabled: !!user?.id,
    queryFn: async () => {
      const { data: adminRole } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id)
        .eq("role", "admin")
        .maybeSingle();

      // 1) Super-admin: loja da URL (?storeId=) ou seleção do PDV.
      if (adminRole) {
        try {
          if (adminStoreId) {
            const { data } = await supabase
              .from("stores").select("id, name, category, categories, store_type, settings")
              .eq("id", adminStoreId).maybeSingle();
            if (data) return data;
          }
        } catch {}
      }

      // 2) Loja do próprio usuário logado — fonte da verdade pra lojistas
      const { data: owned } = await supabase
        .from("stores")
        .select("id, name, category, categories, store_type, settings")
        .eq("owner_id", user.id)
        .maybeSingle();
      if (owned) return owned;

      try {
        const raw = localStorage.getItem("pdv_store_v1");
        if (raw) {
          const cached = JSON.parse(raw);
          if (cached?.id) return cached;
        }
      } catch {}
      return null;
    },
  });

  const pdvAccess = useStorePdvAccess(store?.id);
  // Item 1: Produtos é backoffice (criar/editar/excluir, preço, custo,
  // promoção, estoque). Operador comum — e terminal sem operador
  // selecionado — só entra com PIN de gerente, antes de qualquer dado.
  const { operator: pdvOperator } = usePdvOperator(store?.id);
  const isPdvOnlyStore = pdvAccess.source === "pdv_only";

  // Fonte única de segmento (pdvSegment): store_type manda, categoria
  // só decide no legado food — mesma leitura da tela de venda.
  const segment = useMemo(() => resolvePdvSegment(store as any), [store]);
  const cats = segment.storeCats;
  const showPizzaPastel = segment.isPizzeria || segment.isPastelaria;
  const isApparel = segment.isApparel;
  const isSnackBar = segment.isSnackBar;
  const isRestaurant = segment.isRestaurant;

  const [sub, setSub] = useState<SubTab>("cardapio");

  // Item 3: a sub-aba acompanha o segmento nos DOIS sentidos.
  // Voltar de Boutique para Lanches mantinha sub="boutique", mas a
  // tela só renderiza boutique se isApparel — Produtos ficava
  // branco para sempre (>15s no E2E). Agora volta para Produtos.
  useEffect(() => {
    if (isApparel && sub === "cardapio") setSub("boutique");
    if (!isApparel && sub === "boutique") setSub("cardapio");
  }, [isApparel, sub]);

  useEffect(() => {
    if (!user) navigate("/", { replace: true });
  }, [user, navigate]);

  // Gate: sem acesso ao módulo PDV → volta pra aba de plano com aviso.
  useEffect(() => {
    if (!store?.id || pdvAccess.isLoading) return;
    if (!pdvAccess.enabled) {
      toast.error("Ative o módulo PDV pra usar o caixa e os produtos.");
      navigate("/admin?tab=plano", { replace: true });
    }
  }, [store?.id, pdvAccess.enabled, pdvAccess.isLoading, navigate]);

  if (!isFetched && !storeError) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-background gap-3 px-6 text-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">Carregando produtos…</p>
      </div>
    );
  }

  if (storeError && !store) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-background gap-3 px-6 text-center">
        <p className="text-sm font-bold text-foreground">
          Não foi possível carregar a loja agora.
        </p>
        <p className="text-sm text-muted-foreground max-w-xs">
          Nada foi alterado. Confira a conexão e tente de novo.
        </p>
        <button
          onClick={() => refetchStore()}
          className="bg-primary text-primary-foreground font-bold px-5 py-2.5 rounded-xl text-sm"
        >
          Tentar de novo
        </button>
        <button
          onClick={() => navigate("/admin/pdv")}
          className="text-sm font-bold text-primary underline underline-offset-2"
        >
          Voltar ao PDV
        </button>
      </div>
    );
  }

  if (!store) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-background gap-3 px-6 text-center">
        <p className="text-sm text-muted-foreground max-w-xs">
          Nenhuma loja encontrada para o seu usuário. Abra o PDV primeiro para selecionar uma loja.
        </p>
        <button
          onClick={() => navigate("/admin/pdv")}
          className="bg-primary text-primary-foreground font-bold px-5 py-2.5 rounded-xl text-sm"
        >
          Ir para o PDV
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="h-12 border-b border-border bg-card flex items-center px-3 gap-2 sticky top-0 z-10">
        <button
          onClick={() => navigate("/admin/pdv")}
          className="p-1.5 rounded-lg hover:bg-muted transition-colors"
          title="Voltar ao PDV"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="w-px h-5 bg-border" />
        <span className="text-sm font-bold">{isPdvOnlyStore ? "Produtos" : "Cardápio"} · {store.name}</span>
      </header>

      {/* Sub-abas: Cardápio / Adicionais / Pizza-Pastel */}
      <div className="sticky top-12 z-10 bg-card border-b border-border">
        <div className="flex gap-1 overflow-x-auto px-2">
          {(isApparel
            ? [
                { key: "boutique" as SubTab, label: "Modelos & Grade", icon: Shirt },
                { key: "cardapio" as SubTab, label: isPdvOnlyStore ? "Produtos simples" : "Cardápio simples", icon: BookOpen },
              ]
            : ([
                { key: "cardapio", label: isPdvOnlyStore ? "Produtos" : "Cardápio", icon: BookOpen },
                // Somente PDV (varejo): sem abas de restaurante/delivery.
                ...(isPdvOnlyStore
                  ? []
                  : [{ key: "adicionais" as SubTab, label: "Adicionais", icon: Layers }]),
                ...(isSnackBar && !isPdvOnlyStore
                  ? [{ key: "combos" as SubTab, label: "Combos", icon: Package2 }]
                  : []),
                ...(isRestaurant && !isPdvOnlyStore
                  ? [{ key: "daily_menu" as SubTab, label: "Prato do Dia", icon: UtensilsCrossed }]
                  : []),
                ...(showPizzaPastel && !isPdvOnlyStore
                  ? [{ key: "pizza_pastel" as SubTab, label: cats.includes("pizzas") ? "Pizza / Pastel" : "Pastel", icon: Pizza }]
                  : []),
              ] as { key: SubTab; label: string; icon: typeof BookOpen }[])
          ).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              onClick={() => setSub(key)}
              className={`flex items-center gap-1.5 px-3 py-2.5 text-xs font-bold whitespace-nowrap border-b-2 transition-colors ${
                sub === key
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      <PdvManagerGate
        storeId={store.id}
        area="produtos"
        title={isPdvOnlyStore ? "Produtos" : "Cardápio"}
        operator={pdvOperator}
      >
      <div className="p-3">
        {sub === "boutique" && isApparel && (
          <Suspense fallback={<Loader2 className="h-5 w-5 animate-spin text-primary mx-auto mt-6" />}>
            <ApparelProductForm storeId={store.id} />
          </Suspense>
        )}
        {sub === "cardapio" && (
          <>
            <PdvQuickGridEditor storeId={store.id} />
            <MenuBuilder storeId={store.id} storeCategory={store.category} storeCategories={cats} />
          </>
        )}
        {sub === "adicionais" && !isPdvOnlyStore && (
          <Suspense fallback={<Loader2 className="h-5 w-5 animate-spin text-primary mx-auto mt-6" />}>
            <AddonManager storeId={store.id} />
          </Suspense>
        )}
        {sub === "combos" && isSnackBar && !isPdvOnlyStore && (
          <Suspense fallback={<Loader2 className="h-5 w-5 animate-spin text-primary mx-auto mt-6" />}>
            <SnackBarCombosManager storeId={store.id} />
          </Suspense>
        )}
        {sub === "daily_menu" && isRestaurant && !isPdvOnlyStore && (
          <Suspense fallback={<Loader2 className="h-5 w-5 animate-spin text-primary mx-auto mt-6" />}>
            <RestaurantDailyMenuManager storeId={store.id} />
          </Suspense>
        )}
        {sub === "pizza_pastel" && showPizzaPastel && !isPdvOnlyStore && (
          <Suspense fallback={<Loader2 className="h-5 w-5 animate-spin text-primary mx-auto mt-6" />}>
            <BordasTab storeId={store.id} category={store.category} categories={(store as any).categories} />
          </Suspense>
        )}
      </div>
      </PdvManagerGate>
    </div>
  );
};

export default PdvCardapioPage;