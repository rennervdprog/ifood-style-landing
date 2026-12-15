import { formatBRL } from "@/lib/utils";
import { describeStoreFee } from "@/lib/deliveryFeeDisplay";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import NotFound from "@/pages/NotFound";
import { useQuery, keepPreviousData, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useCart, type CartAddon } from "@/contexts/CartContext";
import { Clock, ChevronRight, Search, X, RotateCcw, TrendingUp, ArrowLeft, Bike, Timer, Heart, Plus } from "lucide-react";
import StoreInfoView, { type RatingAggregate } from "@/components/store/StoreInfoView";
import { loadFavoriteStores, toggleFavoriteStore } from "@/lib/favoriteStores";
import LoyaltyBanner from "@/components/LoyaltyBanner";
import NetworkUnitsCarousel from "@/components/NetworkUnitsCarousel";
import { toast } from "sonner";
import { useRef, useState, useEffect, memo, useCallback, useMemo, lazy, Suspense } from "react";
import CartFAB from "@/components/CartFAB";
import BottomNav from "@/components/BottomNav";
import WhatsAppButton from "@/components/WhatsAppButton";

// Lazy-load modais pesados — só baixam o JS quando realmente abrirem.
const loadProductDetailModal = () => import("@/components/ProductDetailModal");
const ProductDetailModal = lazy(loadProductDetailModal);
const PizzaHalfHalfModal = lazy(() => import("@/components/PizzaHalfHalfModal"));
const PastelBuilderModal = lazy(() => import("@/components/PastelBuilderModal"));
const AgeGateModal = lazy(() => import("@/components/AgeGateModal"));
import { getStoreOpenStatus, type OpeningHour } from "@/lib/storeStatus";
import { useAuth } from "@/contexts/AuthContext";
import { useStoreContext } from "@/contexts/StoreContext";
import { getStoreAppSlug } from "@/components/StoreAppGuard";
import { checkStoreAccess, MAX_DISTANCE_KM } from "@/lib/fraudCheck";
import { getEffectivePrice, isPromoActive, getPromoDiscountPct } from "@/lib/promoPrice";
import { fetchProductAddons } from "@/lib/productAddons";
import { buildOutOfStockSet, applyLiveStockFlags } from "@/lib/storeStock";
import { isReservedSlug } from "@/routes/reservedSlugs";
import EmptyState from "@/components/EmptyState";
import { withQueryTimeout } from "@/lib/queryTimeout";

interface Product {
  id: string;
  store_id: string;
  name: string;
  description: string | null;
  price: number;
  image_url: string | null;
  is_available: boolean;
  section_id: string | null;
  metadata?: Record<string, any>;
  promo_active?: boolean | null;
  promo_price?: number | null;
  promo_starts_at?: string | null;
  promo_ends_at?: string | null;
  promo_collection_id?: string | null;
  is_bestseller?: boolean | null;
}

interface MenuSection {
  id: string;
  name: string;
  sort_order: number;
}

interface PromoCollection {
  id: string;
  store_id: string;
  name: string;
  subtitle: string | null;
  emoji: string | null;
  sort_order: number;
  is_active: boolean;
}

const getPageScrollElement = (): HTMLElement => {
  return (document.scrollingElement as HTMLElement) || document.documentElement;
};

const isDocumentScrollElement = (element: HTMLElement) =>
  element === document.documentElement || element === document.body || element === document.scrollingElement;

const StorePage = () => {
  const { id, slug } = useParams<{ id?: string; slug?: string }>();
  // O catch-all "/:slug" pode capturar rotas reservadas. A decisão de
  // renderização ocorre após todos os hooks para preservar sua ordem.
  const isReservedRoute = !id && isReservedSlug(slug);
  const navigate = useNavigate();
  const location = useLocation();
  // Esconde o botão "voltar" quando o usuário entra diretamente pelo link da loja
  // (sem ter passado por /cliente ou outra página interna).
  const hasInternalHistory = location.key !== "default";
  const { addItem } = useCart();
  const { user } = useAuth();
  const { setCurrentStore } = useStoreContext();
  const [activeSection, setActiveSection] = useState<string | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ==== Adega: filtros e ordenação ====
  const [adegaType, setAdegaType] = useState<string | null>(null);
  const [adegaSort, setAdegaSort] = useState<"default" | "price-asc" | "price-desc">("default");

  const handleSearchChange = useCallback((value: string) => {
    setSearchQuery(value);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => setDebouncedSearch(value), 300);
  }, []);
  const [showSearch, setShowSearch] = useState(false);
  // Tela "Sobre a loja" (layout do app): null = vitrine; "info"/"aval" = aba inicial.
  const [infoView, setInfoView] = useState<null | "info" | "aval">(null);
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() => loadFavoriteStores());
   const [showHalfHalf, setShowHalfHalf] = useState(false);
   const [showPastelBuilder, setShowPastelBuilder] = useState(false);
   const [scrolled, setScrolled] = useState(false);
  // Altura REAL da barra superior fixa (inclui o safe-area do aparelho).
  // A barra de categorias fixa logo abaixo dela usando esta medida — antes
  // era um 63px chutado, que desalinhava conforme o aparelho/navegador
  // (0 de safe-area no navegador comum, 24px+ no PWA de celular com notch).
  const [topBarEl, setTopBarEl] = useState<HTMLDivElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(60);
  useEffect(() => {
    if (!topBarEl) return;
    const update = () => setHeaderHeight(Math.round(topBarEl.getBoundingClientRect().height));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(topBarEl);
    return () => ro.disconnect();
  }, [topBarEl]);
  const sectionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const pageRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLDivElement>(null);
  const programmaticScrollRef = useRef<number>(0);
  const [fraudBlock, setFraudBlock] = useState<{ distanceKm: number; storeCity: string | null; maxDistanceKm: number } | null>(null);

  const queryClient = useQueryClient();

  const isSandbox = !!user?.email?.endsWith("@itasuper.test");

  // ⚡ Bootstrap: 1 round-trip que pré-popula store + hours + sections + products +
  // owner_profile + online_drivers_count. As useQuery() abaixo continuam existindo
  // como fallback / refetch — mas pegam initialData do cache e não mostram loading.
  const { data: bootstrap, isFetched: bootstrapDone, isError: bootstrapError, refetch: refetchBootstrap } = useQuery({
    queryKey: ["store-bootstrap", id || slug, isSandbox],
    queryFn: () => withQueryTimeout(async () => {
      const key = id || slug || "";
      const { fetchStoreBootstrap } = await import("@/lib/storeBootstrap");
      const boot: any = await fetchStoreBootstrap(key);
      if (!boot) return null;
      const s = boot.store;
      if (s) {
        queryClient.setQueryData(["store", id || slug, isSandbox], s);
        const sid = s.id;
        queryClient.setQueryData(["store-hours", sid], boot.hours || []);
        queryClient.setQueryData(["menu-sections", sid], boot.sections || []);
        queryClient.setQueryData(["products", sid], boot.products || []);
        if (boot.owner_profile) {
          queryClient.setQueryData(["store-owner", boot.owner_profile.id], boot.owner_profile);
        }
        if (s.delivery_mode === "own") {
          queryClient.setQueryData(["store-online-drivers", sid], boot.online_drivers_count || 0);
        }
      }
      return boot;
    }),
    enabled: !!(id || slug) && !isReservedRoute,
    retry: false,
    staleTime: 1000 * 60 * 3,
    gcTime: 1000 * 60 * 10,
  });

   const { data: store, isLoading: storeLoading, isError: storeError, refetch: refetchStore } = useQuery({
     queryKey: ["store", id || slug, isSandbox],
    queryFn: () => withQueryTimeout(async () => {
      const baseTable = isSandbox ? "stores" : "stores_public";
      // owner_id só existe na tabela `stores` (sandbox) — a vista pública
      // não devolve mais (Fase 5). No público o id do dono vem do bootstrap.
      const storeSelect =
        "id, name, slug, slug_aliases, image_url, category, categories, rating, is_open, force_closed, status, delivery_mode, own_delivery_fee, delivery_fee, delivery_fee_type, delivery_fee_base, minimum_order_value, estimated_delivery_time, address_cep, address_city, address_complement, address_neighborhood, address_number, address_reference, address_state, address_street, latitude, longitude, max_delivery_km, delivery_radius, settings, network_id, is_matriz, free_delivery_threshold" +
        (isSandbox ? ", owner_id" : ", platform_split_effective");
      let query = ((supabase as any).from(baseTable)).select(storeSelect).in("status", ["ativo", "bloqueado"]);
      if (id) query = query.eq("id", id);
      else if (slug) query = query.or(`slug.eq.${slug},slug_aliases.cs.{${slug}}`);
      const { data, error } = await query.maybeSingle();
      if (data) return data;

      const { data: publicData, error: publicError } = await supabase.functions.invoke("public-store-catalog", {
        body: {
          store_id: id,
          slug,
          limit: 1,
          fallback_to_all: false,
          include_blocked: true,
          include_test: isSandbox,
        },
      });

      if (publicError) throw publicError;

      const publicStore = Array.isArray(publicData?.stores) ? publicData.stores[0] : null;
      if (publicStore) return publicStore;
      if (error) throw error;
      return null;
    }),
    // Se o bootstrap já falhou por banco/timeout, não encadeia outra espera:
    // a página mostra erro com retry. Slug inexistente continua caindo aqui
    // porque bootstrap bem-sucedido com store=null não é erro.
    enabled: !!(id || slug) && !isReservedRoute && bootstrapDone && !bootstrapError,
    retry: false,
    staleTime: 1000 * 60 * 3,
  });

  // Set store context when accessed via slug (client mode)
  useEffect(() => {
    if (store && slug) {
      setCurrentStore(store.id, (store as any).slug || slug, store.name);
    }
  }, [store, slug, setCurrentStore]);

  // Tracking de visita à página da loja
  useEffect(() => {
    if (!store?.id) return;
    import("@/lib/pageView").then((m) => m.trackPageView("store_page", { storeId: store.id }));
  }, [store?.id]);

  // Tracking de visualização de produto (funil da loja): registra quando o
  // cliente abre um produto. A deduplicação da pageView conta sessões.
  useEffect(() => {
    if (!store?.id || !selectedProduct) return;
    import("@/lib/pageView").then((m) => m.trackPageView("product_view", { storeId: store.id }));
  }, [store?.id, selectedProduct]);

  // IMPORTANTE: nunca usar `id` (param de rota = slug) como storeId.
  // Isso disparava queries Supabase com slug onde se espera UUID (400 22P02).
  const storeId = store?.id ?? null;

  // Favorito local (mesma lógica do app: persiste no aparelho, sem conta).
  const isFavorite = !!storeId && favoriteIds.includes(storeId);
  const toggleFavorite = useCallback(() => {
    if (!storeId) return;
    setFavoriteIds(toggleFavoriteStore(storeId));
  }, [storeId]);

  // Agregado de avaliações (mesma fonte do app: store_rating_aggregates, 90d).
  const { data: ratingAggregate } = useQuery({
    queryKey: ["store-rating-aggregate", storeId],
    queryFn: () => withQueryTimeout(async () => {
      const { data } = await (supabase as any)
        .from("store_rating_aggregates")
        .select("avg_rating, review_count, dist_5, dist_4, dist_3, dist_2, dist_1")
        .eq("store_id", storeId!)
        .eq("period", "90d")
        .maybeSingle();
      if (!data) return null;
      return {
        avg: Number(data.avg_rating) || 0,
        count: Number(data.review_count) || 0,
        dist: [data.dist_5, data.dist_4, data.dist_3, data.dist_2, data.dist_1].map(
          (n: any) => Number(n) || 0
        ),
      } as RatingAggregate;
    }),
    retry: false,
    enabled: !!storeId,
    staleTime: 1000 * 60 * 3,
  });

  // Ao abrir a tela de informações, começa do topo (comportamento de navegação do app).
  useEffect(() => {
    if (infoView) window.scrollTo(0, 0);
  }, [infoView]);
  const [loadEnhancements, setLoadEnhancements] = useState(false);

  // O catálogo essencial já vem no bootstrap. Recursos complementares são
  // carregados quando o navegador fica ocioso, evitando concorrência com o
  // primeiro conteúdo visível em conexões móveis.
  useEffect(() => {
    setLoadEnhancements(false);
    if (!storeId) return;

    const schedule = (callback: () => void) => {
      if (typeof window.requestIdleCallback === "function") {
        return window.requestIdleCallback(callback, { timeout: 1_200 });
      }
      return window.setTimeout(callback, 800);
    };
    const cancel = (id: number) => {
      if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(id);
      else window.clearTimeout(id);
    };

    const id = schedule(() => setLoadEnhancements(true));
    return () => cancel(id);
  }, [storeId]);

  useEffect(() => {
    if (!storeId) return;
    const warmProductModal = () => { void loadProductDetailModal(); };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warmProductModal, { timeout: 2_000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(warmProductModal, 1_200);
    return () => window.clearTimeout(timer);
  }, [storeId]);

   // Guest (anon) não enxerga store_plans/admin_settings via RLS, então o
   // storePlan.platformFeeCustomerExtra cai para o default (R$2) e a taxa
   // exibida no card fica errada. Buscamos o split real via RPC SECURITY DEFINER
   // (mesmo padrão do GuestCheckoutPage) para respeitar o override do lojista.
   const { data: platformInfo } = useQuery({
     queryKey: ["store-platform-split", storeId],
     queryFn: () => withQueryTimeout(async () => {
       const { data } = await (supabase as any).rpc("get_store_platform_split", { _store_id: storeId });
       // RPC agora retorna JSONB { base_fee, customer_total, platform_add_customer,
       // platform_add_payout_deduction, split_mode, plan_type, is_autonomy, ... }
       return (data ?? null) as {
         base_fee: number;
         customer_total: number;
         platform_add_customer: number;
         platform_add_payout_deduction: number;
         platform_split_full: number;
         split_mode: "cliente" | "meio_a_meio" | "lojista";
         plan_type: string;
         delivery_mode: string;
         is_autonomy: boolean;
       } | null;
     }),
     retry: false,
     enabled: !!storeId && loadEnhancements,
     staleTime: 1000 * 60 * 5,
   });

   // Track scroll to show name in header
   useEffect(() => {
     let ticking = false;
    const scrollElement = getPageScrollElement();
    const isWindow = isDocumentScrollElement(scrollElement);
     const handleScroll = () => {
       if (ticking) return;
       ticking = true;
       window.requestAnimationFrame(() => {
        const y = isWindow ? window.scrollY : scrollElement.scrollTop;
        const isScrolled = y > 150;
         setScrolled((prev) => (prev !== isScrolled ? isScrolled : prev));
         ticking = false;
       });
     };

    const target: EventTarget = isWindow ? window : scrollElement;
    target.addEventListener("scroll", handleScroll, { passive: true } as any);
    return () => target.removeEventListener("scroll", handleScroll as any);
   }, []);

  const { data: storeHours } = useQuery({
    queryKey: ["store-hours", storeId],
    queryFn: () => withQueryTimeout(async () => {
      const { data, error } = await supabase.from("opening_hours").select("*").eq("store_id", storeId!);
      if (error) throw error;
      return data || [];
    }),
    retry: false,
    enabled: !!storeId && bootstrapDone,
    staleTime: 1000 * 60 * 5,
  });

  const { data: storeHolidays } = useQuery({
    queryKey: ["store-holidays", storeId],
    queryFn: () => withQueryTimeout(async () => {
      const { data } = await (supabase as any)
        .from("store_holidays")
        .select("date, reason")
        .eq("store_id", storeId!);
      return (data || []) as { date: string; reason: string | null }[];
    }),
    retry: false,
    enabled: !!storeId && bootstrapDone,
    staleTime: 1000 * 60 * 5,
  });

  // Fase 5 — owner_id saiu de stores_public: o id do dono vem do bootstrap
  // (owner_profile, semeado na query acima) e, no sandbox, da tabela
  // stores. O botão de WhatsApp da loja continua igual.
  const bootstrapOwnerId = (bootstrap as any)?.owner_profile?.id as string | undefined;
  const storeOwnerId = (store as any)?.owner_id as string | undefined;
  const ownerId = bootstrapOwnerId ?? storeOwnerId;
  const { data: ownerProfile } = useQuery({
    queryKey: ["store-owner", ownerId],
    queryFn: () => withQueryTimeout(async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("whatsapp_number")
        .eq("user_id", ownerId!)
        .maybeSingle();
      if (error) throw error;
      return data;
    }),
    retry: false,
    enabled: !!ownerId,
    staleTime: 1000 * 60 * 10,
  });

  // Dynamic OG meta + JSON-LD FoodEstablishment (SEO + LLM citation)
  useEffect(() => {
    if (!store) return;
    const ogTitle = document.querySelector('meta[property="og:title"]');
    const ogDesc = document.querySelector('meta[property="og:description"]');
    const ogImage = document.querySelector('meta[property="og:image"]');
    const ogUrl = document.querySelector('meta[property="og:url"]');
    const canonical = document.querySelector('link[rel="canonical"]');
    const twTitle = document.querySelector('meta[name="twitter:title"]');
    const twDesc = document.querySelector('meta[name="twitter:description"]');
    const twImage = document.querySelector('meta[name="twitter:image"]');

    const cityPart = (store as any).address_city ? ` em ${(store as any).address_city}` : "";
    const title = `${store.name}${cityPart} — Delivery online | ItaSuper`;
    const desc = `Peça ${store.category || "delivery"} online de ${store.name}${cityPart}. Cardápio, preços, pagamento PIX e entrega rápida pelo ItaSuper.`;
    const img = store.image_url || "";
    const storeSlug = (store as any).slug || slug || id;
    const url = `https://www.itasuper.com.br/${storeSlug}`;

    document.title = title;
    if (ogTitle) ogTitle.setAttribute("content", title);
    if (ogDesc) ogDesc.setAttribute("content", desc);
    if (ogImage && img) ogImage.setAttribute("content", img);
    if (ogUrl) ogUrl.setAttribute("content", url);
    if (canonical) canonical.setAttribute("href", url);
    if (twTitle) twTitle.setAttribute("content", title);
    if (twDesc) twDesc.setAttribute("content", desc);
    if (twImage && img) twImage.setAttribute("content", img);

    const existing = document.getElementById("store-jsonld");
    if (existing) existing.remove();
    const ld = document.createElement("script");
    ld.id = "store-jsonld";
    ld.type = "application/ld+json";

    const DAY_MAP: Record<number, string> = {
      0: "Sunday", 1: "Monday", 2: "Tuesday", 3: "Wednesday",
      4: "Thursday", 5: "Friday", 6: "Saturday",
    };
    const hoursSpec = Array.isArray(storeHours)
      ? storeHours
          .filter((h: any) => h && h.is_open && h.open_time && h.close_time && DAY_MAP[h.day_of_week] !== undefined)
          .map((h: any) => ({
            "@type": "OpeningHoursSpecification",
            dayOfWeek: DAY_MAP[h.day_of_week],
            opens: String(h.open_time).slice(0, 5),
            closes: String(h.close_time).slice(0, 5),
          }))
      : [];

    const telephoneRaw = (ownerProfile as any)?.whatsapp_number;
    const telephone = telephoneRaw
      ? `+55${String(telephoneRaw).replace(/\D/g, "")}`
      : undefined;

    const minOrder = Number((store as any).minimum_order_value || 0);
    const priceRange = minOrder > 0
      ? (minOrder < 30 ? "$" : minOrder < 60 ? "$$" : "$$$")
      : "$$";

    const ratingNum = Number((store as any).rating || 0);
    const aggregateRating = ratingNum > 0
      ? { "@type": "AggregateRating", ratingValue: ratingNum.toFixed(1), bestRating: "5", worstRating: "1", reviewCount: "1" }
      : undefined;

    const lat = Number((store as any).latitude || 0);
    const lng = Number((store as any).longitude || 0);
    const geo = lat && lng
      ? { "@type": "GeoCoordinates", latitude: lat, longitude: lng }
      : undefined;

    ld.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "FoodEstablishment",
      "@id": url,
      name: store.name,
      image: img || undefined,
      url,
      priceRange,
      telephone,
      acceptsReservations: false,
      servesCuisine: store.category || undefined,
      address: {
        "@type": "PostalAddress",
        streetAddress: [store.address_street, store.address_number].filter(Boolean).join(", ") || undefined,
        addressLocality: store.address_city || undefined,
        addressRegion: store.address_state || undefined,
        addressCountry: "BR",
        postalCode: store.address_cep || undefined,
      },
      geo,
      aggregateRating,
      openingHoursSpecification: hoursSpec.length > 0 ? hoursSpec : undefined,
      hasMenu: url,
      potentialAction: {
        "@type": "OrderAction",
        target: url,
        deliveryMethod: ["http://purl.org/goodrelations/v1#DeliveryModeOwnFleet"],
      },
    });
    document.head.appendChild(ld);
    return () => { ld.remove(); };
  }, [store, slug, id, storeHours, ownerProfile]);

  const { data: sections, isError: sectionsError, refetch: refetchSections } = useQuery({
    queryKey: ["menu-sections", storeId],
    queryFn: () => withQueryTimeout(async () => {
      const { data, error } = await supabase
        .from("menu_sections")
        .select("id, name, sort_order")
        .eq("store_id", storeId!)
        .order("sort_order");
      if (error) throw error;
      return (data || []) as MenuSection[];
    }),
    retry: false,
    enabled: !!storeId && bootstrapDone,
    staleTime: 1000 * 60 * 5,
  });

  const { data: products, isLoading, isError: productsError, refetch: refetchProducts } = useQuery({
    queryKey: ["products", storeId],
    queryFn: () => withQueryTimeout(async () => {
      const { data, error } = await supabase
        .from("products")
        .select("*")
        .eq("store_id", storeId!)
        .order("name");
      if (error) throw error;
      return (data || []) as Product[];
    }),
    retry: false,
    enabled: !!storeId && bootstrapDone,
    staleTime: 1000 * 60 * 3,
  });

  // Saldo vivo (bug do catálogo, E2E 15/11): a flag metadata.out_of_stock
  // pode estar ausente/desatualizada — a RPC store_stock_flags devolve o
  // estado real por produto (só booleanos). Falha aqui não bloqueia a
  // vitrine: sem dados, vale só a flag (comportamento anterior).
  const { data: stockFlags } = useQuery({
    queryKey: ["store-stock-flags", storeId],
    queryFn: () => withQueryTimeout(async () => {
      const { data, error } = await (supabase as any).rpc("store_stock_flags", {
        _store_id: storeId!,
      });
      if (error) throw error;
      return (data || []) as { product_id: string; out_of_stock: boolean }[];
    }),
    enabled: !!storeId && bootstrapDone,
    staleTime: 1000 * 60,
    retry: false,
  });

  const liveOutOfStock = useMemo(
    () => buildOutOfStockSet(stockFlags),
    [stockFlags],
  );

  // Produtos visíveis no cardápio (oculta itens marcados como "apenas no modal" de pastel)
  // Fase 2: produto indisponível (is_available=false) não aparece na vitrine.
  // A RPC store_bootstrap já filtra; isto cobre o cache antigo.
  // Saldo vivo: mescla a flag de esgotado do estoque real no metadata em
  // memória — um único ponto que alimenta cards, destaques, modal e
  // handleAddToCart (todos leem metadata.out_of_stock do produto exibido).
  const displayProducts = useMemo(
    () =>
      applyLiveStockFlags(
        (products || []).filter(
          (p) =>
            (p as any).is_available !== false &&
            !((p.metadata as any)?.modal_only && (p.metadata as any)?.is_pastel_flavor) &&
            !(p as any).sold_by_weight &&
            !((p.metadata as any)?.pdv_only) &&
            !((p.metadata as any)?.sold_by_weight) &&
            !((p.metadata as any)?.hidden) &&
            !!(p.name && String(p.name).trim())
        ),
        liveOutOfStock,
      ),
    [products, liveOutOfStock]
  );

  // Coleções de promoção ativas (ex.: "PROMOÇÃO RUMO AO HEXA 🚀")
  const { data: promoCollections = [] } = useQuery({
    queryKey: ["store-promo-collections", storeId],
    queryFn: () => withQueryTimeout(async () => {
      const { data, error } = await (supabase as any)
        .from("promo_collections")
        .select("id, store_id, name, subtitle, emoji, sort_order, is_active")
        .eq("store_id", storeId!)
        .eq("is_active", true)
        .order("sort_order", { ascending: true });
      if (error) throw error;
      return (data || []) as PromoCollection[];
    }),
    retry: false,
    enabled: !!storeId && loadEnhancements,
    staleTime: 1000 * 60 * 3,
  });

  // Mapa coleçãoId → produtos ativos
  const productsByCollection = useMemo(() => {
    const map: Record<string, Product[]> = {};
    (promoCollections || []).forEach(c => { map[c.id] = []; });
    (displayProducts || []).forEach(p => {
      const cid = (p as any).promo_collection_id;
      if (cid && map[cid]) map[cid].push(p);
    });
    return map;
  }, [displayProducts, promoCollections]);

  // "Peça de novo" - products user has ordered before from this store
  const { data: reorderProducts } = useQuery({
    queryKey: ["reorder-products", storeId, user?.id],
    queryFn: () => withQueryTimeout(async () => {
      const since = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
      const { data: orderItems, error } = await supabase
        .from("order_items")
        .select("product_id, quantity, orders!inner(store_id, client_id, status)")
        .eq("orders.store_id", storeId!)
        .eq("orders.client_id", user!.id)
        .in("orders.status", ["entregue", "finalizado"])
        .gte("orders.created_at", since)
        .limit(150);
      if (error) throw error;
      const countMap: Record<string, number> = {};
      (orderItems || []).forEach((item: any) => {
        countMap[item.product_id] = (countMap[item.product_id] || 0) + item.quantity;
      });
      return Object.entries(countMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([pid]) => pid);
    }),
    retry: false,
    enabled: !!storeId && !!user?.id && loadEnhancements,
    staleTime: 1000 * 60 * 10,
    placeholderData: keepPreviousData,
  });

  // "Mais pedidos" - most popular products in this store (all users)
  const { data: popularProducts } = useQuery({
    queryKey: ["popular-products", storeId],
    queryFn: () => withQueryTimeout(async () => {
      const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const { data: orderItems, error } = await supabase
        .from("order_items")
        .select("product_id, quantity, orders!inner(store_id, status)")
        .eq("orders.store_id", storeId!)
        .in("orders.status", ["entregue", "finalizado"])
        .gte("orders.created_at", since)
        .limit(200);
      if (error) throw error;
      const countMap: Record<string, number> = {};
      (orderItems || []).forEach((item: any) => {
        countMap[item.product_id] = (countMap[item.product_id] || 0) + item.quantity;
      });
      return Object.entries(countMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([pid, count]) => ({ productId: pid, count }));
    }),
    retry: false,
    enabled: !!storeId && loadEnhancements,
    staleTime: 1000 * 60 * 15,
    placeholderData: keepPreviousData,
  });

  const isSuspended = store?.status === "bloqueado";

  // Fonte canônica de disponibilidade: vínculo aceito + motorista ativo,
  // online e com presença recente. O estado só bloqueia ENTREGA; retirada segue possível.
  const isOwnDeliveryStore = (store as any)?.delivery_mode === "own";
  const { data: deliveryAvailability, isSuccess: availabilityChecked } = useQuery({
    queryKey: ["store-delivery-availability", store?.id],
    queryFn: () => withQueryTimeout(async () => {
      const { data, error } = await (supabase as any).rpc(
        "store_delivery_availability",
        { _store_id: store!.id }
      ).maybeSingle();
      if (error) throw error;
      return data as {
        can_accept_delivery_orders: boolean;
        available_drivers_count: number;
        reason_code: string;
        reason_message: string;
        checked_at: string;
      };
    }),
    retry: false,
    enabled: !!store?.id && isOwnDeliveryStore,
    refetchInterval: 30_000,
    staleTime: 15_000,
  });

  // Não assumimos indisponibilidade em falha de rede; só após resposta canônica.
  const hasNoDrivers = isOwnDeliveryStore
    && availabilityChecked
    && deliveryAvailability?.can_accept_delivery_orders === false;

  const storeStatus = store
    ? getStoreOpenStatus(
        (storeHours as any as OpeningHour[]) || [],
        (store as any).force_closed || false,
        store.is_open,
        undefined,
        storeHolidays || []
      )
    : { isOpen: false, reason: "" };

  // Suspended stores are always "closed"
  if (isSuspended) {
    storeStatus.isOpen = false;
    storeStatus.reason = "Loja temporariamente fechada";
  }

  // Antifraude: bloqueia acesso quando GPS está muito longe da loja
  useEffect(() => {
    if (!store) return;
    const lat = (store as any).latitude;
    const lng = (store as any).longitude;
    if (typeof lat !== "number" || typeof lng !== "number") return;
    let cancelled = false;
    checkStoreAccess({
      storeId: store.id,
      storeName: store.name,
      storeCity: (store as any).address_city ?? null,
      storeLat: lat,
      storeLng: lng,
      maxDeliveryKm: Number((store as any).max_delivery_km ?? (store as any).delivery_radius ?? MAX_DISTANCE_KM) || MAX_DISTANCE_KM,
    }).then((res) => {
      if (cancelled) return;
      if (!res.allowed && typeof res.distanceKm === "number") {
        setFraudBlock({
          distanceKm: res.distanceKm,
          storeCity: (store as any).address_city ?? null,
          maxDistanceKm: Number((store as any).max_delivery_km ?? (store as any).delivery_radius ?? MAX_DISTANCE_KM) || MAX_DISTANCE_KM,
        });
      } else {
        setFraudBlock(null);
      }
    });
    return () => { cancelled = true; };
  }, [store]);

  const hasConfiguredHours = Array.isArray(storeHours) && storeHours.length > 0;
  const statusLabel = hasConfiguredHours
    ? `${storeStatus.reason || (storeStatus.isOpen ? "Aberto" : "Fechado")}`
    : "Horário não informado";

  // Destaques (layout do app): os 6 primeiros produtos visíveis da loja.
  const featuredProducts = useMemo(
    () => (displayProducts || []).slice(0, 6),
    [displayProducts]
  );

  const reorderProductsList = useMemo(
    () => displayProducts?.filter((p) => reorderProducts?.includes(p.id)) || [],
    [displayProducts, reorderProducts]
  );
  const popularProductsList = useMemo(
    () =>
      (popularProducts
        ?.map((pp) => {
          const product = displayProducts?.find((p) => p.id === pp.productId);
          return product ? { ...product, orderCount: pp.count } : null;
        })
        .filter(Boolean) as (Product & { orderCount: number })[]) || [],
    [popularProducts, displayProducts]
  );

  const sectionProductsMap = useMemo(() => {
    const map: Record<string, Product[]> = {};
    sections?.forEach((section) => {
      map[section.id] = [];
    });
    displayProducts?.forEach((product) => {
      if (product.section_id && map[product.section_id]) {
        map[product.section_id].push(product);
      }
    });
    return map;
  }, [sections, displayProducts]);

  const visibleSections = useMemo(
    () => (sections || []).filter((section) => (sectionProductsMap[section.id]?.length || 0) > 0),
    [sections, sectionProductsMap]
  );

  useEffect(() => {
    if (visibleSections.length > 0 && !activeSection) {
      setActiveSection(visibleSections[0].id);
    }
  }, [visibleSections, activeSection]);

  // Auto-update active section based on scroll position
  useEffect(() => {
    if (visibleSections.length === 0) return;

    const scrollElement = getPageScrollElement();
    const isWindow = scrollElement === document.documentElement || scrollElement === document.body || scrollElement === document.scrollingElement;

    const observer = new IntersectionObserver(
      (entries) => {
        // Ignora atualizações enquanto um scroll programático está em andamento
        if (programmaticScrollRef.current && Date.now() < programmaticScrollRef.current) return;
        // Encontra a seção que está mais próxima do topo da viewport (respeitando a margem do cabeçalho)
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => {
            // Preferimos a que está mais próxima do topo
            return Math.abs(a.boundingClientRect.top - 100) - Math.abs(b.boundingClientRect.top - 100);
          });

        if (visible.length > 0) {
          const id = visible[0].target.getAttribute("data-section-id");
          if (id) setActiveSection(id);
        }
      },
      {
        root: isWindow ? null : scrollElement,
        // Margem do topo = altura medida da barra superior + a barra de
        // categorias (~53px) + folga: a seção ativa é a que encosta nas barras.
        rootMargin: `-${headerHeight + 53 + 8}px 0px -70% 0px`,
        threshold: [0, 0.1, 0.5]
      }
    );

    visibleSections.forEach((s) => {
      const el = sectionRefs.current[s.id];
      if (el) observer.observe(el);
    });

    return () => observer.disconnect();
  }, [visibleSections, headerHeight]);
 
   // Scroll active category chip into view in the sticky nav
   useEffect(() => {
     if (!activeSection || !navRef.current) return;
     const nav = navRef.current;
     const chip = nav.querySelector<HTMLElement>(`[data-chip-id="${activeSection}"]`);
     if (!chip) return;
     // Scroll apenas horizontal no container do nav — nunca mexer no scroll vertical da página
     const navRect = nav.getBoundingClientRect();
     const chipRect = chip.getBoundingClientRect();
     const margin = 24;
     const isFullyVisible =
       chipRect.left >= navRect.left + margin &&
       chipRect.right <= navRect.right - margin;
     if (isFullyVisible) return;
     const delta = (chipRect.left - navRect.left) - (nav.clientWidth / 2 - chip.clientWidth / 2);
     nav.scrollTo({ left: nav.scrollLeft + delta, behavior: "smooth" });
   }, [activeSection]);
 
  const scrollToSection = useCallback((sectionId: string) => {
    window.requestAnimationFrame(() => {
      const target = sectionRefs.current[sectionId] || document.getElementById(`menu-section-${sectionId}`);
      if (!target) return;

      const scrollElement = getPageScrollElement();
      const isWindow = scrollElement === document.documentElement || scrollElement === document.body || scrollElement === document.scrollingElement;
      
      // Desconto = barra superior fixa (medida) + a própria barra de categorias.
      const navHeight = headerHeight + (navRef.current?.offsetHeight || 60);
      const extraGap = 16;
      
      const currentScrollTop = isWindow ? window.pageYOffset : scrollElement.scrollTop;
      const containerTop = isWindow ? 0 : scrollElement.getBoundingClientRect().top;
      const targetTop = target.getBoundingClientRect().top - containerTop + currentScrollTop;
      const finalPosition = Math.max(targetTop - navHeight - extraGap, 0);

      setActiveSection(sectionId);
      // Trava o observer por ~700ms para evitar que ele "puxe" a seção ativa de volta durante o smooth scroll
      programmaticScrollRef.current = Date.now() + 800;

      if (isWindow) {
        window.scrollTo({
          top: finalPosition,
          behavior: "smooth"
        });
      } else {
        scrollElement.scrollTo({
          top: finalPosition,
          behavior: "smooth"
        });
      }
    });
  }, [headerHeight]);

  const isAdega = store?.category === "adegas";

  // Aplica filtro/ordenação de adega em qualquer lista de produtos
  const applyAdegaFilters = useCallback((list: Product[]): Product[] => {
    if (!isAdega) return list;
    let out = list;
    if (adegaType) {
      out = out.filter((p) => (p.metadata as any)?.drink_type === adegaType);
    }
    if (adegaSort === "price-asc") {
      out = [...out].sort((a, b) => Number(a.price) - Number(b.price));
    } else if (adegaSort === "price-desc") {
      out = [...out].sort((a, b) => Number(b.price) - Number(a.price));
    }
    return out;
  }, [isAdega, adegaType, adegaSort]);

  const productsBySection = useCallback(
    (sectionId: string | null) => applyAdegaFilters(sectionId ? sectionProductsMap[sectionId] || [] : []),
    [sectionProductsMap, applyAdegaFilters]
  );

  // Tipos disponíveis no catálogo (apenas adega)
  const availableDrinkTypes = useMemo(() => {
    if (!isAdega || !products) return [] as string[];
    const set = new Set<string>();
    for (const p of products) {
      const t = (p.metadata as any)?.drink_type;
      if (t) set.add(t);
    }
    return Array.from(set);
  }, [isAdega, products]);

  const unsectionedProducts = useMemo(
    () => applyAdegaFilters(displayProducts?.filter((p) => !p.section_id) || []),
    [displayProducts, applyAdegaFilters]
  );

  // Search filter
  const filteredProducts = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    if (!q) return null;
    const base =
      displayProducts?.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.description?.toLowerCase().includes(q)
      ) || [];
    return applyAdegaFilters(base);
  }, [displayProducts, debouncedSearch, applyAdegaFilters]);

  const handleAddToCart = (
    product: Product,
    addons: CartAddon[],
    observations: string,
    quantity: number,
    unitPrice: number
  ) => {
    if (!storeStatus.isOpen) {
      toast.error(`Esta loja está fechada. ${storeStatus.reason}`);
      return;
    }
    if ((product as any)?.metadata?.out_of_stock) {
      toast.error("Produto esgotado");
      return;
    }
    // Fase 2: produto indisponível ou com preço zero não pode ser vendido
    // na vitrine (o preço aqui é o do item — base + adicionais — para não
    // bloquear pizza cujo preço vem do sabor escolhido).
    if ((product as any)?.is_available === false || Number(unitPrice) <= 0) {
      toast.error("Produto esgotado");
      return;
    }
    addItem(
      {
        id: product.id,
        store_id: product.store_id,
        store_name: store?.name || "",
        name: product.name,
        price: unitPrice,
        basePrice: product.price,
        image_url: product.image_url,
        addons,
        observations,
        metadata: (product as any).metadata || undefined,
      },
      quantity
    );
    toast.success(`${quantity}x ${product.name} adicionado!`);
  };

  const openProduct = useCallback((product: Product) => {
    // Allow opening modal even when closed/out-of-stock (for browsing).
    // The "Add to cart" button inside the modal already validates.
    void queryClient.prefetchQuery({
      queryKey: ["addon-all", product.id],
      queryFn: () => withQueryTimeout(() => fetchProductAddons(product.id)),
      retry: false,
      staleTime: 1000 * 60 * 5,
      gcTime: 1000 * 60 * 10,
    });
    setSelectedProduct(product);
  }, [queryClient]);

  // Auto-abrir produto via ?product=<id> (ex.: vindo do /cliente "Descubra")
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (autoOpenedRef.current) return;
    const pid = new URLSearchParams(location.search).get("product");
    if (!pid || !displayProducts?.length) return;
    const p = displayProducts.find((x) => x.id === pid);
    if (p) {
      autoOpenedRef.current = true;
      openProduct(p);
    }
  }, [location.search, displayProducts, openProduct]);

  const prefetchProduct = useCallback((product: Product) => {
    void loadProductDetailModal();
    void queryClient.prefetchQuery({
      queryKey: ["addon-all", product.id],
      queryFn: () => withQueryTimeout(() => fetchProductAddons(product.id)),
      retry: false,
      staleTime: 1000 * 60 * 5,
      gcTime: 1000 * 60 * 10,
    });
  }, [queryClient]);

  // Adega: adicionar 1un direto, sem abrir modal. Se houver addons obrigatórios o modal ainda é a melhor rota.
  const quickAddAdega = useCallback((product: Product) => {
    if (!storeStatus.isOpen) {
      toast.error(`Esta loja está fechada. ${storeStatus.reason}`);
      return;
    }
    if ((product as any)?.metadata?.out_of_stock) {
      toast.error("Produto esgotado");
      return;
    }
    const effective = getEffectivePrice(product as any);
    // Fase 2: produto indisponível ou com preço zero não pode ser vendido.
    if ((product as any)?.is_available === false || Number(effective) <= 0) {
      toast.error("Produto esgotado");
      return;
    }
    addItem(
      {
        id: product.id,
        store_id: product.store_id,
        store_name: store?.name || "",
        name: product.name,
        price: effective,
        basePrice: Number(product.price),
        image_url: product.image_url,
        addons: [],
        observations: "",
        metadata: (product as any).metadata || undefined,
      },
      1
    );
    toast.success(`${product.name} adicionado!`);
  }, [addItem, store, storeStatus, hasNoDrivers]);

  const openMaps = useCallback(() => {
    if (!store) return;
    const addr = encodeURIComponent(
      [store.address_street, store.address_number, store.address_neighborhood, store.address_city, store.address_state]
        .filter(Boolean)
        .join(", ")
    );
    const url = `https://www.google.com/maps/search/?api=1&query=${addr}`;
    try {
      window.open(url, "_blank", "noopener,noreferrer");
    } catch {
      window.location.href = url;
    }
  }, [store]);

  // Fase 2 (P2-10): o contador conta o que está listado, não o payload todo.

  if (isReservedRoute) {
    return <NotFound />;
  }

  // Carregando: a loja ainda não chegou (bootstrap/query em voo) — mostra um
  // esqueleto NEUTRO, sem nome, sem selo "Fechado" e sem estatísticas zeradas.
  // Antes, este intervalo renderizava a página inteira como se fosse uma loja
  // vazia e fechada (o "fantasma" da varredura UI/UX).
  if (!store && (id || slug) && (!bootstrapDone || storeLoading)) {
    return (
      <div className="min-h-screen bg-background" role="status" aria-label="Carregando loja">
        <div className="h-44 sm:h-56 bg-muted animate-pulse" />
        <div className="px-4 pt-4 space-y-4 max-w-3xl mx-auto w-full">
          <div className="flex items-center gap-3">
            <div className="w-16 h-16 rounded-2xl bg-muted animate-pulse shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-5 w-2/3 rounded bg-muted animate-pulse" />
              <div className="h-3.5 w-1/3 rounded bg-muted animate-pulse" />
            </div>
          </div>
          <div className="h-10 rounded-xl bg-muted animate-pulse" />
          <div className="space-y-3 pt-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex gap-3">
                <div className="w-20 h-20 rounded-xl bg-muted animate-pulse shrink-0" />
                <div className="flex-1 space-y-2 py-1">
                  <div className="h-4 w-1/2 rounded bg-muted animate-pulse" />
                  <div className="h-3 w-3/4 rounded bg-muted animate-pulse" />
                  <div className="h-4 w-1/4 rounded bg-muted animate-pulse" />
                </div>
              </div>
            ))}
          </div>
          <p className="text-center text-xs text-muted-foreground pt-2">Carregando loja…</p>
        </div>
      </div>
    );
  }

  if (!store && (id || slug) && (bootstrapError || storeError)) {
    return (
      <main className="min-h-screen bg-background flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md">
          <EmptyState
            title="Não foi possível carregar esta loja"
            description="A conexão com o ItaSuper falhou ou demorou demais. A loja pode continuar existindo — tente de novo em instantes."
            actionLabel="Tentar de novo"
            onAction={() => {
              void (bootstrapError ? refetchBootstrap() : refetchStore());
            }}
          />
          <button
            onClick={() => navigate("/cliente")}
            className="mt-4 w-full text-center text-sm font-bold text-primary"
          >
            Ver outras lojas
          </button>
        </div>
      </main>
    );
  }

  if (bootstrapDone && !storeLoading && !store && (id || slug)) {
    // Acessou via slug e não existe → tratar como rota inválida (evita catch-all confuso)
    if (slug && !id) {
      return <NotFound />;
    }
    // Acessou via id real (link de loja) → loja realmente indisponível
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center text-center px-6">
        <span className="text-5xl mb-4">🔒</span>
        <h1 className="text-xl font-bold text-foreground mb-2">Loja indisponível</h1>
        <p className="text-sm text-muted-foreground mb-6">Esta loja não está ativa no momento.</p>
        <button
          onClick={() => navigate("/lojas")}
          className="bg-primary text-primary-foreground rounded-2xl py-3 px-6 font-semibold hover:bg-primary/90 transition-colors"
        >
          Ver outras lojas
        </button>
      </div>
    );
  }

  // Plano "Somente PDV" não tem vitrine pública — mostra tela dedicada.
  if (store && platformInfo?.plan_type === "pdv_only") {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center p-6 text-center">
        <div className="max-w-sm space-y-4">
          {store.image_url ? (
            <img
              src={store.image_url}
              alt={store.name}
              className="w-20 h-20 rounded-2xl object-cover mx-auto"
              loading="eager"
            />
          ) : (
            <div className="w-20 h-20 rounded-2xl bg-muted mx-auto" />
          )}
          <h1 className="text-xl font-bold text-foreground">{store.name}</h1>
          <p className="text-sm text-muted-foreground">
            Esta loja atende <strong className="text-foreground">apenas presencialmente</strong>.
            Não há delivery nem cardápio online no ItaSuper.
          </p>
          <p className="text-xs text-muted-foreground">
            Passe na loja pra fazer seu pedido pessoalmente.
          </p>
          <button
            onClick={() => navigate("/lojas")}
            className="w-full bg-primary text-primary-foreground rounded-2xl py-3 px-6 font-semibold hover:bg-primary/90 transition-colors"
          >
            Ver lojas com entrega
          </button>
        </div>
      </div>
    );
  }

  // Matriz é apenas um guia/hub para as unidades — não vende, não tem cardápio.
  if (store && (store as any).is_matriz && (store as any).network_id) {
    return (
      <div className="min-h-screen bg-background pb-24">
        <div className="relative h-48">
          {store.image_url ? (
            <img src={store.image_url} alt={store.name} className="w-full h-full object-cover" loading="eager" />
          ) : (
            <div className="w-full h-full bg-gradient-to-br from-primary/30 to-primary/5" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-background via-background/40 to-transparent" />
          <button
            onClick={() => navigate("/lojas")}
            style={{ top: "calc(env(safe-area-inset-top) + 1rem)" }}
            className="absolute left-4 h-10 w-10 rounded-full bg-background/90 backdrop-blur flex items-center justify-center shadow-md"
            aria-label="Voltar"
          >
            <ArrowLeft className="h-5 w-5 text-foreground" />
          </button>
        </div>
        <div className="-mt-10 relative">
          <div className="px-5 text-center">
            <span className="inline-block text-[10px] font-black tracking-widest uppercase text-primary bg-primary/10 px-3 py-1 rounded-full mb-2">
              Rede oficial
            </span>
            <h1 className="text-2xl font-black text-foreground leading-tight">{store.name}</h1>
            <p className="text-[13px] text-muted-foreground mt-1">
              Escolha a unidade mais próxima de você para fazer seu pedido.
            </p>
          </div>
          <NetworkUnitsCarousel networkId={(store as any).network_id} currentStoreId={store.id} />
        </div>
        <BottomNav />
      </div>
    );
  }

  // Linha de entrega do layout do app: "Padrão • tempo • Taxa - X" — a taxa usa
  // a MESMA conta da antiga grade (km: base + split; senão o total da RPC;
  // fallback describeStoreFee).
  const feeLineText = !store
    ? ""
    : (() => {
        if ((store as any)?.delivery_fee_type === "km" && (store as any)?.delivery_fee_base != null) {
          const add =
            platformInfo && typeof platformInfo.platform_add_customer === "number"
              ? platformInfo.platform_add_customer
              : describeStoreFee(store as any).platformAddCustomer;
          const total = Number((store as any).delivery_fee_base) + add;
          return total <= 0 ? "Grátis" : `a partir de ${formatBRL(total)}`;
        }
        if (platformInfo && typeof platformInfo.customer_total === "number") {
          return platformInfo.customer_total === 0 ? "Grátis" : formatBRL(platformInfo.customer_total);
        }
        const d = describeStoreFee(store as any);
        return d.free ? "Grátis" : `${d.prefix ?? ""} ${d.label}`.trim().replace(/^A partir de/, "a partir de");
      })();

  // Linha de avaliação clicável (layout do app): agregado 90d manda; sem
  // avaliações, "★ Novo".
  const ratingRowText = (() => {
    const agg = ratingAggregate;
    if (agg && agg.count > 0) {
      return `★ ${agg.avg.toFixed(1).replace(".", ",")} (${agg.count} ${agg.count === 1 ? "avaliação" : "avaliações"})`;
    }
    if ((store as any)?.rating > 0) return `★ ${String((store as any).rating).replace(".", ",")}`;
    return "★ Novo";
  })();

  // Selo de status da folha: "Aberta · até 15:00" quando aberta.
  const todayCloseLabel = (() => {
    if (!storeStatus.isOpen || !Array.isArray(storeHours)) return "";
    const today = (storeHours as any[]).find((h) => Number(h.day_of_week) === new Date().getDay());
    if (!today || today.is_closed_all_day || !today.close_time) return "";
    return ` · até ${String(today.close_time).slice(0, 5)}`;
  })();

  // Tela "Sobre a loja" (layout do app) — substitui a vitrine enquanto aberta.
  if (infoView && store) {
    return (
      <StoreInfoView
        store={store}
        hours={(storeHours as any[]) || []}
        isOpen={storeStatus.isOpen}
        statusReason={storeStatus.reason || ""}
        initialTab={infoView}
        aggregate={ratingAggregate ?? null}
        isFavorite={isFavorite}
        onToggleFavorite={toggleFavorite}
        onBack={() => setInfoView(null)}
        onOpenMaps={openMaps}
      />
    );
  }

  return (
    <div ref={pageRef} className={`min-h-screen bg-background pb-24 ${isAdega ? "adega-theme" : ""}`}>
      {fraudBlock && (
        <div className="sticky top-0 z-40 bg-neutral-900/95 text-white text-center text-xs px-4 py-2 shadow">
          📍 Você está a <span className="font-bold">{fraudBlock.distanceKm.toFixed(1)} km</span> desta loja
          {fraudBlock.storeCity ? <> em <span className="font-bold">{fraudBlock.storeCity}</span></> : null}.
          O limite desta loja é de até {fraudBlock.maxDistanceKm} km. Escolha um endereço compatível para continuar.
        </div>
      )}
      {/* ===== HERO ===== */}
      <div className="relative h-56 md:h-64">
        {store?.image_url ? (
             <img
               src={store.image_url}
               alt={store.name}
               className={`w-full h-full object-cover ${!storeStatus.isOpen ? "grayscale brightness-75" : ""}`}
               loading="eager"
               decoding="async"
               {...({ fetchpriority: "high" } as any)}
             />
        ) : (
          <div className={`w-full h-full bg-gradient-to-br from-primary/30 to-primary/5 ${!storeStatus.isOpen ? "grayscale" : ""}`} />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-background via-background/40 to-transparent" />

         {/* Sticky Header Top Bar */}
         {!showHalfHalf && !showPastelBuilder && (
           <div
             ref={setTopBarEl}
             style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.75rem)" }}
             className={`fixed top-0 left-0 right-0 flex items-center justify-between px-4 pb-3 z-[70] transition-all duration-300 ${
               scrolled ? "bg-background border-b border-border shadow-sm" : "bg-transparent"
             }`}
           >
          <div className="flex items-center gap-3 min-w-0">
            {!getStoreAppSlug() && hasInternalHistory && (
              <button
                onClick={() => navigate("/cliente")}
               aria-label="Voltar"
                className={`w-9 h-9 rounded-full flex items-center justify-center transition-all ${
                  scrolled ? "bg-muted text-foreground" : "bg-card/90 backdrop-blur-md shadow-lg border border-border/50 text-foreground"
                }`}
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
            )}
            {scrolled && (
              <div className="flex flex-col min-w-0 animate-in fade-in slide-in-from-left-2 duration-300">
                <h2 className="text-sm font-black truncate text-foreground">{store?.name}</h2>
                <div className="flex items-center gap-1.5">
                  <div className={`w-1.5 h-1.5 rounded-full ${storeStatus.isOpen ? "bg-green-500" : "bg-destructive"}`} />
                  <span className="text-[10px] font-bold uppercase text-muted-foreground">{storeStatus.isOpen ? "Aberto" : "Fechado"}</span>
                </div>
              </div>
            )}
           </div>
           <div className="flex items-center gap-2">
            <button
              onClick={toggleFavorite}
              aria-label={isFavorite ? "Remover dos favoritos" : "Favoritar loja"}
              className={`w-9 h-9 rounded-full flex items-center justify-center transition-all ${
                scrolled ? "bg-muted text-foreground" : "bg-card/90 backdrop-blur-md shadow-lg border border-border/50 text-foreground"
              }`}
            >
              <Heart className={`h-4 w-4 ${isFavorite ? "fill-[#FF5252] text-[#FF5252]" : ""}`} />
            </button>
            <button
              onClick={() => setShowSearch(!showSearch)}
              aria-label="Buscar produtos"
              className={`w-9 h-9 rounded-full flex items-center justify-center transition-all ${
                scrolled ? "bg-muted text-foreground" : "bg-card/90 backdrop-blur-md shadow-lg border border-border/50 text-foreground"
              }`}
            >
              <Search className="h-4 w-4" />
            </button>
            {ownerProfile?.whatsapp_number && (
              <WhatsAppButton
                number={ownerProfile.whatsapp_number}
                message={`Olá! Estou vendo o cardápio da ${store?.name} no ItaSuper.`}
                label=""
                size="sm"
              />
            )}
           </div>
         </div>
         )}
      </div>

      {/* ===== FOLHA DA LOJA (layout do app/KMP) =====
          Capa + logo quadrada sobreposta; nome, categoria/status e avaliação
          são LINHAS DE NAVEGAÇÃO que abrem a tela "Sobre a loja"
          (StoreInfoView). Endereço, horários e pagamento moram lá agora —
          o antigo "Ver informações" sai de cena. */}
      <div className="relative -mt-9 z-10 bg-card rounded-t-[28px]">
        <div className="flex justify-center">
          <div className="w-[82px] h-[82px] -mt-[41px] rounded-[20px] border-2 border-white shadow-md overflow-hidden bg-primary/10 flex-shrink-0">
            {store?.image_url ? (
              <img loading="lazy" decoding="async" src={store.image_url} alt={store?.name} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <span className="text-3xl font-black text-primary">{(store?.name || "?").charAt(0).toUpperCase()}</span>
              </div>
            )}
          </div>
        </div>

        <div className="px-4 pt-3 pb-[18px]">
          {/* Nome → Informações */}
          <button
            type="button"
            onClick={() => setInfoView("info")}
            className="flex items-center w-full text-left"
            aria-label="Ver informações da loja"
          >
            <span className="flex-1 min-w-0 truncate text-[22px] font-extrabold text-foreground leading-tight">
              {store?.name}
            </span>
            <ChevronRight className="h-[26px] w-[26px] text-[#4A4A4A] dark:text-muted-foreground flex-shrink-0" />
          </button>

          <div className="h-px bg-[#F0F0F0] dark:bg-border/60 my-1" />

          {/* Categoria + status → Informações */}
          <button
            type="button"
            onClick={() => setInfoView("info")}
            className="flex items-center w-full text-left py-2.5"
            aria-label="Ver horários e informações da loja"
          >
            <span className="flex-1 min-w-0 truncate text-[15px] text-[#686868] dark:text-muted-foreground">
              {store?.category ? store.category.charAt(0).toUpperCase() + store.category.slice(1) : "Alimentação"}
            </span>
            {hasConfiguredHours && (
              <span
                className={`inline-flex items-center gap-[5px] rounded-[14px] px-[9px] py-[5px] mr-1.5 text-xs font-semibold ${
                  storeStatus.isOpen
                    ? "bg-[#F1FAF3] text-[#16803A] dark:bg-green-500/10 dark:text-green-400"
                    : "bg-[#FFF3F3] text-[#C9343C] dark:bg-destructive/10 dark:text-destructive"
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${storeStatus.isOpen ? "bg-[#16A34A]" : "bg-[#E5484D]"}`} />
                {storeStatus.isOpen ? `Aberta${todayCloseLabel}` : "Fechada"}
              </span>
            )}
            <ChevronRight className="h-[22px] w-[22px] text-[#BDBDBD] flex-shrink-0" />
          </button>

          <div className="h-px bg-[#F0F0F0] dark:bg-border/60" />

          {/* Avaliação → Avaliações */}
          <button
            type="button"
            onClick={() => setInfoView("aval")}
            className="flex items-center w-full text-left py-2.5"
            aria-label="Ver avaliações da loja"
          >
            <span className="flex-1 min-w-0 truncate text-sm font-semibold text-[#1F1F1F] dark:text-foreground">
              {ratingRowText}
            </span>
            <ChevronRight className="h-[22px] w-[22px] text-[#BDBDBD] flex-shrink-0" />
          </button>

          <div className="h-px bg-[#F0F0F0] dark:bg-border/60" />

          {/* Entrega (informativo, não navega) */}
          {((store as any)?.own_delivery_fee != null ||
            (store as any)?.delivery_fee != null ||
            (store as any)?.estimated_delivery_time ||
            (store as any)?.minimum_order_value) && (
            <div className="pt-2.5">
              <p className="text-sm font-semibold text-[#1F1F1F] dark:text-foreground">
                Padrão
                {(store as any)?.estimated_delivery_time ? ` • ${(store as any).estimated_delivery_time}` : ""}
                {feeLineText ? (
                  <>
                    {" • Taxa - "}
                    <span className="text-primary font-bold">{feeLineText}</span>
                  </>
                ) : null}
              </p>
              <p className="text-[13px] text-[#888888] dark:text-muted-foreground mt-0.5">
                Entrega pela loja
                {Number((store as any)?.minimum_order_value) > 0
                  ? ` • Pedido mín. ${formatBRL(Number((store as any).minimum_order_value))}`
                  : ""}
              </p>
            </div>
          )}

          {/* Frete grátis (segue visível na folha) */}
          {Number((store as any)?.free_delivery_threshold) > 0 && (
            <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 flex items-center gap-2">
              <Bike className="h-4 w-4 text-emerald-500 shrink-0" />
              <p className="text-[12px] font-bold text-emerald-700 dark:text-emerald-400 leading-tight">
                🚚 Frete grátis acima de {formatBRL(Number((store as any).free_delivery_threshold))}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Loyalty (visível na página, fora da folha) */}
      {store && (
        <div className="px-4 mt-3">
          <LoyaltyBanner storeId={store.id} storeName={store.name} />
        </div>
      )}

      {/* Outras unidades da rede (matriz) */}
      {store && (store as any).network_id && (store as any).is_matriz && (
        <NetworkUnitsCarousel networkId={(store as any).network_id} currentStoreId={store.id} />
      )}

      {/* Suspended banner */}
      {isSuspended && (
        <div className="mx-4 mt-3 bg-destructive/10 border border-destructive/30 rounded-xl p-4 flex items-center gap-3">
          <span className="text-2xl">🔒</span>
          <div>
            <p className="text-sm font-bold text-destructive">Loja fechada no momento</p>
            <p className="text-xs text-muted-foreground">Esta loja está temporariamente indisponível para pedidos. Você pode consultar o cardápio, mas não é possível fazer pedidos agora.</p>
          </div>
        </div>
      )}

      {/* Closed banner (only when not suspended) */}
      {/* Banner: sem entregador vinculado */}
      {isOwnDeliveryStore && hasNoDrivers && storeStatus.isOpen && (
        <div className="mx-4 mt-3 bg-destructive/5 border border-destructive/20 rounded-2xl px-4 py-3 flex items-start gap-3">
          <Bike className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-bold text-foreground">Entrega temporariamente indisponível</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              {deliveryAvailability?.reason_message || "Esta loja está sem entregador disponível no momento."} Você ainda pode fazer seu pedido para retirada.
            </p>
          </div>
        </div>
      )}

      {!storeStatus.isOpen && !isSuspended && (
        <div className="mx-4 mt-3 bg-destructive/5 border border-destructive/20 rounded-xl p-3 flex items-center gap-3">
          <Clock className="h-5 w-5 text-destructive flex-shrink-0" />
          <div>
            <p className="text-sm font-bold text-destructive">Loja fechada no momento</p>
            <p className="text-xs text-muted-foreground">{storeStatus.reason}</p>
          </div>
        </div>
      )}

      {/* ===== SEARCH BAR ===== */}
      <div className="mx-4 mt-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            type="text"
            placeholder="Buscar produtos..."
            value={searchQuery}
            onChange={e => handleSearchChange(e.target.value)}
            className="w-full pl-10 pr-10 py-3 rounded-xl border text-sm focus:outline-none focus:ring-2 bg-card border-border text-foreground placeholder:text-muted-foreground focus:ring-primary/30"
          />
          {searchQuery && (
            <button onClick={() => handleSearchChange("")} className="absolute right-3 top-1/2 -translate-y-1/2">
              <X className="h-4 w-4 text-muted-foreground" />
            </button>
          )}
        </div>
      </div>

      {/* ===== PEÇA DE NOVO ===== */}
      {reorderProductsList.length > 0 && !filteredProducts && (
        <div className="px-4 mt-4">
          <div className="flex items-center gap-2 mb-3">
            <RotateCcw className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-black text-foreground">Peça de novo</h2>
          </div>
          <div className="flex overflow-x-auto gap-3 no-scrollbar pb-1">
            {reorderProductsList.map(product => (
              <button
                key={`reorder-${product.id}`}
                onClick={() => openProduct(product)}
                className={`flex-shrink-0 w-36 bg-card rounded-xl border border-border overflow-hidden text-left transition-all ${
                  !storeStatus.isOpen || (product as any).metadata?.out_of_stock ? "opacity-60" : "hover:shadow-lg hover:border-primary/20 active:scale-[0.97]"
                }`}
              >
                <div className="relative">
                  {(product as any).metadata?.out_of_stock && (
                    <div className="absolute inset-0 z-10 bg-black/55 flex items-center justify-center">
                      <span className="text-[9px] font-black uppercase text-white bg-destructive px-1.5 py-0.5 rounded tracking-wider">Esgotado</span>
                    </div>
                  )}
                  {product.image_url ? (
                    <img loading="lazy" decoding="async" src={product.image_url} alt={product.name} className={`w-full h-24 object-cover ${(product as any).metadata?.out_of_stock ? "grayscale" : ""}`} />
                  ) : (
                    <div className="w-full h-24 bg-muted flex items-center justify-center"><span className="text-2xl">🍴</span></div>
                  )}
                </div>
                <div className="p-2">
                  <p className="text-xs font-bold text-foreground line-clamp-1">
                    {product.name}
                    {(product as any).metadata?.is_beverage && (product as any).metadata?.drink_volume && (
                      <span className="text-muted-foreground font-medium"> · {(product as any).metadata.drink_volume}</span>
                    )}
                  </p>
                  <p className="text-xs font-black text-primary mt-0.5">{formatBRL(product.price)}</p>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ===== MAIS PEDIDOS ===== */}
      {popularProductsList.length > 0 && !filteredProducts && (
        <div className="px-4 mt-4">
          <div className="flex items-center gap-2 mb-3">
            <TrendingUp className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-black text-foreground">Mais pedidos</h2>
          </div>
          <div className="flex overflow-x-auto gap-3 no-scrollbar pb-1">
            {popularProductsList.map(product => (
              <button
                key={`popular-${product.id}`}
                onClick={() => openProduct(product)}
                className={`flex-shrink-0 w-36 bg-card rounded-xl border border-border overflow-hidden text-left transition-all relative ${
                  !storeStatus.isOpen || (product as any).metadata?.out_of_stock ? "opacity-60" : "hover:shadow-lg hover:border-primary/20 active:scale-[0.97]"
                }`}
              >
                <span className="absolute top-1.5 right-1.5 bg-primary/90 text-primary-foreground text-[9px] font-bold px-1.5 py-0.5 rounded-full z-10">
                  🔥 {product.orderCount}x
                </span>
                <div className="relative">
                  {(product as any).metadata?.out_of_stock && (
                    <div className="absolute inset-0 z-10 bg-black/55 flex items-center justify-center">
                      <span className="text-[9px] font-black uppercase text-white bg-destructive px-1.5 py-0.5 rounded tracking-wider">Esgotado</span>
                    </div>
                  )}
                  {product.image_url ? (
                    <img loading="lazy" decoding="async" src={product.image_url} alt={product.name} className={`w-full h-24 object-cover ${(product as any).metadata?.out_of_stock ? "grayscale" : ""}`} />
                  ) : (
                    <div className="w-full h-24 bg-muted flex items-center justify-center"><span className="text-2xl">🍴</span></div>
                  )}
                </div>
                <div className="p-2">
                  <p className="text-xs font-bold text-foreground line-clamp-1">
                    {product.name}
                    {(product as any).metadata?.is_beverage && (product as any).metadata?.drink_volume && (
                      <span className="text-muted-foreground font-medium"> · {(product as any).metadata.drink_volume}</span>
                    )}
                  </p>
                  <p className="text-xs font-black text-primary mt-0.5">{formatBRL(product.price)}</p>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ===== MONTE SUA PIZZA MEIO A MEIO ===== */}
      {(() => {
        const cats = [store?.category, ...((store as any)?.categories || [])].filter(Boolean) as string[];
        if (!cats.includes("pizzas")) return null;
        const storeSettings = (store?.settings || {}) as Record<string, any>;
        // Default: habilitado (mesmo padrão do PizzaFlavorManager). Só desliga se explicitamente false.
        const halfEnabled = storeSettings.pizza_half_enabled !== false;
        if (!halfEnabled) return null;
        // Need at least one product to montar meio a meio
        if (!products || products.length === 0) return null;
        const maxFlavors = Number(storeSettings?.pizza_config?.max_flavors) || 4;
        const singleSize = !!storeSettings.pizza_single_size;
        const sizePart = singleSize ? "" : "Escolha o tamanho e ";
        const flavorPart = maxFlavors === 2
          ? "monte sua pizza meio a meio (2 sabores)"
          : `combine até ${maxFlavors} sabores na mesma pizza`;
        const subtitle = (sizePart + flavorPart).replace(/^./, (c) => c.toUpperCase());
        return (
          <div className="px-4 mt-4">
            <button
              onClick={() => {
                            if (!storeStatus.isOpen) { toast.error(`Loja fechada. ${storeStatus.reason}`); return; }
                if (!products || products.length < 2) {
                  toast.error("Cadastre pelo menos 2 sabores de pizza para usar o meio a meio.");
                  return;
                }
                setShowHalfHalf(true);
              }}
              className={`w-full bg-gradient-to-r from-primary/15 to-primary/5 border-2 border-primary/30 rounded-2xl p-4 flex items-center gap-4 text-left transition-all ${
                !storeStatus.isOpen ? "opacity-50" : "hover:border-primary/50 active:scale-[0.98]"
              }`}
            >
              <div className="w-14 h-14 rounded-2xl bg-primary/20 flex items-center justify-center flex-shrink-0">
                <span className="text-3xl">🍕</span>
              </div>
              <div className="flex-1">
                <h3 className="text-sm font-black text-foreground">Monte Sua Pizza</h3>
                <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>
              </div>
              <ChevronRight className="h-5 w-5 text-primary flex-shrink-0" />
            </button>
          </div>
        );
      })()}

      {/* ===== MONTE SEU PASTEL ===== */}
      {(() => {
        const cats = [store?.category, ...((store as any)?.categories || [])].filter(Boolean) as string[];
        if (!cats.includes("pasteis")) return null;
        const storeSettings = (store?.settings || {}) as Record<string, any>;
        const halfEnabled = storeSettings.pastel_half_enabled !== false;
        if (!halfEnabled) return null;
        if (!products || products.length === 0) return null;
        return (
          <div className="px-4 mt-4">
            <button
              onClick={() => {
                            if (!storeStatus.isOpen) { toast.error(`Loja fechada. ${storeStatus.reason}`); return; }
                if (!products || products.length < 2) {
                  toast.error("Cadastre pelo menos 2 sabores de pastel para usar o meio a meio.");
                  return;
                }
                setShowPastelBuilder(true);
              }}
              className={`w-full bg-gradient-to-r from-primary/15 to-primary/5 border-2 border-primary/30 rounded-2xl p-4 flex items-center gap-4 text-left transition-all ${
                !storeStatus.isOpen ? "opacity-50" : "hover:border-primary/50 active:scale-[0.98]"
              }`}
            >
              <div className="w-14 h-14 rounded-2xl bg-primary/20 flex items-center justify-center flex-shrink-0">
                <span className="text-3xl">🥟</span>
              </div>
              <div className="flex-1">
                <h3 className="text-sm font-black text-foreground">Monte seu Pastel</h3>
                <p className="text-xs text-muted-foreground mt-0.5">Combine sabores diferentes em um pastel</p>
              </div>
              <ChevronRight className="h-5 w-5 text-primary flex-shrink-0" />
            </button>
          </div>
        );
      })()}

       {/* ===== CATEGORY NAV ===== */}
       {visibleSections.length > 0 && !filteredProducts && !showHalfHalf && (
        <div
          ref={navRef}
          style={{ top: headerHeight }}
          className="sticky z-[60] border-b mt-4 shadow-sm bg-background border-border"
        >
          <div className="flex overflow-x-auto gap-1.5 px-4 py-2.5 no-scrollbar">
            {visibleSections.map(s => (
              <button
                key={s.id}
                type="button"
                data-chip-id={s.id}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  scrollToSection(s.id);
                }}
                className={`px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap transition-all ${
                  activeSection === s.id
                    ? "bg-primary text-primary-foreground shadow-md scale-105"
                    : "bg-muted text-muted-foreground hover:bg-muted/80"
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ===== ADEGA: filtros + ordenação ===== */}
      {isAdega && !filteredProducts && (availableDrinkTypes.length > 0) && (
        <div className="px-3 pt-3 space-y-2 bg-background text-foreground">
          <div className="flex overflow-x-auto gap-2 no-scrollbar pb-1">
            <button
              onClick={() => setAdegaType(null)}
              className={`flex flex-col items-center justify-center min-w-[64px] px-3 py-2 rounded-xl border whitespace-nowrap transition-all ${
                !adegaType ? "bg-primary text-primary-foreground border-primary shadow-md" : "bg-card text-foreground border-border"
              }`}
            >
              <span className="text-lg leading-none">🍻</span>
              <span className="text-[10px] font-extrabold uppercase tracking-wider mt-1">Todos</span>
            </button>
            {availableDrinkTypes.map((t) => {
              const emoji = t === "Cerveja" ? "🍺" : t === "Vinho" ? "🍷" : t === "Destilado" ? "🥃"
                : t === "Energético" ? "⚡" : t === "Refrigerante" ? "🥤" : t === "Água" ? "💧" : "🧃";
              const active = adegaType === t;
              return (
                <button
                  key={t}
                  onClick={() => setAdegaType(active ? null : t)}
                  className={`flex flex-col items-center justify-center min-w-[64px] px-3 py-2 rounded-xl border whitespace-nowrap transition-all ${
                    active ? "bg-primary text-primary-foreground border-primary shadow-md" : "bg-card text-foreground border-border"
                  }`}
                >
                  <span className="text-lg leading-none">{emoji}</span>
                  <span className="text-[10px] font-extrabold uppercase tracking-wider mt-1">{t}</span>
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] pb-2">
            <span className="text-muted-foreground">Ordenar:</span>
            {[
              { v: "default", l: "Padrão" },
              { v: "price-asc", l: "Menor preço" },
              { v: "price-desc", l: "Maior preço" },
            ].map((o) => (
              <button
                key={o.v}
                onClick={() => setAdegaSort(o.v as any)}
                className={`px-2.5 py-1 rounded-full font-semibold transition-all ${
                  adegaSort === o.v
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {o.l}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ===== DESTAQUES (layout do app: 6 primeiros produtos, grade 3×2) ===== */}
      {!filteredProducts && featuredProducts.length > 0 && (
        <div className="px-4 mt-5">
          <h2 className="text-base font-extrabold text-foreground mb-2.5">Destaques</h2>
          <div className="grid grid-cols-3 gap-2.5">
            {featuredProducts.map((product) => {
              const effective = getEffectivePrice(product as any);
              const promo = isPromoActive(product as any) && effective < Number(product.price);
              const outOfStock = !!(product as any).metadata?.out_of_stock;
              return (
                <div
                  key={`destaque-${product.id}`}
                  className={!storeStatus.isOpen || outOfStock ? "opacity-60" : ""}
                >
                  <div
                    className="relative rounded-xl overflow-hidden bg-muted aspect-square cursor-pointer"
                    onClick={() => openProduct(product)}
                  >
                    {product.image_url ? (
                      <img
                        loading="lazy"
                        decoding="async"
                        src={product.image_url}
                        alt={product.name}
                        className={`w-full h-full object-cover ${outOfStock ? "grayscale" : ""}`}
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-primary/10">
                        <span className="text-2xl font-black text-primary">
                          {(product.name || "?").charAt(0).toUpperCase()}
                        </span>
                      </div>
                    )}
                    {outOfStock && (
                      <div className="absolute inset-0 z-10 bg-black/55 flex items-center justify-center">
                        <span className="text-[9px] font-black uppercase text-white bg-destructive px-1.5 py-0.5 rounded tracking-wider">
                          Esgotado
                        </span>
                      </div>
                    )}
                    <button
                      type="button"
                      aria-label={`Ver ${product.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        openProduct(product);
                      }}
                      className="absolute bottom-1.5 right-1.5 z-20 w-7 h-7 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-md active:scale-95 transition-transform"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                  <p className="text-xs font-semibold text-foreground line-clamp-2 mt-1.5 leading-snug min-h-8">
                    {product.name}
                  </p>
                  <p className="text-[13px] font-extrabold text-primary mt-0.5 flex items-baseline gap-1.5 flex-wrap">
                    {formatBRL(effective)}
                    {promo && (
                      <span className="text-[11px] font-semibold text-muted-foreground line-through">
                        {formatBRL(Number(product.price))}
                      </span>
                    )}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ===== PRODUCTS ===== */}
      <div className={`px-4 pt-4 space-y-6 ${isAdega ? "bg-background text-foreground pb-8 min-h-[60vh]" : ""}`}>
        {isLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex gap-3 animate-pulse bg-card rounded-2xl p-3 border border-border">
                <div className="flex-1 space-y-2 py-1">
                  <div className="h-4 bg-muted rounded-lg w-3/4" />
                  <div className="h-3 bg-muted rounded-lg w-full" />
                  <div className="h-4 bg-muted rounded-lg w-1/4 mt-3" />
                </div>
                <div className="w-24 h-24 bg-muted rounded-2xl flex-shrink-0" />
              </div>
            ))}
          </div>
        ) : (productsError || sectionsError) && displayProducts.length === 0 ? (
          <EmptyState
            title="Não foi possível carregar o cardápio"
            description="A conexão com o ItaSuper falhou ou demorou demais. Tente de novo em instantes."
            actionLabel="Tentar de novo"
            onAction={() => {
              void Promise.all([
                productsError ? refetchProducts() : Promise.resolve(),
                sectionsError ? refetchSections() : Promise.resolve(),
              ]);
            }}
          />
        ) : filteredProducts ? (
          /* Search results */
          <div>
            <p className="text-xs text-muted-foreground mb-3">
              {filteredProducts.length} resultado{filteredProducts.length !== 1 ? "s" : ""} para "{searchQuery}"
            </p>
            {filteredProducts.length > 0 ? (
              <div className={"space-y-2.5"}>
                {filteredProducts.map(product => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    disabled={!storeStatus.isOpen}
                    storeCategory={store?.category}
                    onClick={() => openProduct(product)}
                    onPrefetch={() => prefetchProduct(product)}
                    onQuickAdd={isAdega ? quickAddAdega : undefined}
                  />
                ))}
              </div>
            ) : (
              <div className="text-center py-12">
                <span className="text-3xl block mb-2">🔍</span>
                <p className="text-sm text-muted-foreground">Nenhum item encontrado</p>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* ===== PROMO COLLECTIONS ===== */}
            {(promoCollections || [])
              .filter(c => (productsByCollection[c.id]?.length || 0) > 0)
              .map(collection => {
                const colProducts = productsByCollection[collection.id] || [];
                return (
                  <div key={`promo-${collection.id}`} className="scroll-mt-16">
                    <div className="rounded-2xl border-2 border-orange-500/30 bg-gradient-to-br from-orange-500/10 via-orange-500/5 to-transparent p-4 mb-3">
                      <div className="flex items-center gap-2">
                        {collection.emoji && <span className="text-2xl">{collection.emoji}</span>}
                        <div className="flex-1 min-w-0">
                          <h2 className="text-base font-black text-foreground leading-tight uppercase tracking-tight">
                            {collection.name}
                          </h2>
                          {collection.subtitle && (
                            <p className="text-[11px] font-bold text-orange-600 dark:text-orange-400 uppercase tracking-wider mt-0.5">
                              {collection.subtitle}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className={"space-y-2.5"}>
                      {colProducts.map(product => (
                        <ProductCard
                          key={`promo-${collection.id}-${product.id}`}
                          product={product}
                          disabled={!storeStatus.isOpen}
                          storeCategory={store?.category}
                          onClick={() => openProduct(product)}
                          onPrefetch={() => prefetchProduct(product)}
                          onQuickAdd={isAdega ? quickAddAdega : undefined}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}

            {visibleSections.map(section => {
              const sectionProducts = productsBySection(section.id);
              return (
                <div
                  key={section.id}
                  id={`menu-section-${section.id}`}
                  ref={el => { sectionRefs.current[section.id] = el; }}
                  data-section-id={section.id}
                  className="scroll-mt-16"
                >
                  <div className="flex items-center gap-2 mb-3">
                    <h2 className="text-base font-black text-foreground">{section.name}</h2>
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full font-bold bg-muted text-muted-foreground">
                      {sectionProducts.length}
                    </span>
                  </div>
                  <div className={"space-y-2.5"}>
                    {sectionProducts.map(product => (
                      <ProductCard
                        key={product.id}
                        product={product}
                        disabled={!storeStatus.isOpen}
                        storeCategory={store?.category}
                        onClick={() => openProduct(product)}
                        onPrefetch={() => prefetchProduct(product)}
                        onQuickAdd={isAdega ? quickAddAdega : undefined}
                      />
                    ))}
                  </div>
                </div>
              );
            })}

            {unsectionedProducts.length > 0 && (
              <div>
                {sections && sections.length > 0 && (
                  <div className="flex items-center gap-2 mb-3">
                    <h2 className="text-base font-black text-foreground">Outros</h2>
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full font-bold bg-muted text-muted-foreground">
                      {unsectionedProducts.length}
                    </span>
                  </div>
                )}
                <div className={"space-y-2.5"}>
                  {unsectionedProducts.map(product => (
                    <ProductCard
                      key={product.id}
                      product={product}
                      disabled={!storeStatus.isOpen}
                      storeCategory={store?.category}
                      onClick={() => openProduct(product)}
                      onPrefetch={() => prefetchProduct(product)}
                      onQuickAdd={isAdega ? quickAddAdega : undefined}
                    />
                  ))}
                </div>
              </div>
            )}

            {products?.length === 0 && (
              <div className="text-center py-16">
                <span className="text-4xl block mb-3">📋</span>
                <p className="text-sm text-muted-foreground">Cardápio vazio no momento.</p>
              </div>
            )}
          </>
        )}
      </div>

      {selectedProduct && (
        <Suspense fallback={null}>
          <ProductDetailModal
            product={selectedProduct}
            storeName={store?.name || ""}
            storeCategory={store?.category}
            singleSize={!!(store?.settings as any)?.pizza_single_size}
            storeSettings={(store?.settings as any) || null}
            closedNotice={!storeStatus.isOpen ? (isSuspended ? "temporariamente" : storeStatus.reason || "no momento") : null}
            open={!!selectedProduct}
            onClose={() => setSelectedProduct(null)}
            onAdd={handleAddToCart}
          />
        </Suspense>
      )}

      {/* ===== PIZZA HALF-HALF MODAL ===== */}
      {store?.category === "pizzas" && showHalfHalf && (() => {
        const storeSettings = (store?.settings || {}) as Record<string, any>;
        return (
          <Suspense fallback={null}>
            <PizzaHalfHalfModal
            open={showHalfHalf}
            onClose={() => setShowHalfHalf(false)}
            storeName={store?.name || ""}
            storeId={store?.id || ""}
            products={products || []}
            sections={sections || []}
            priceMode={storeSettings.pizza_price_mode || "maior"}
            maxFlavors={(storeSettings.pizza_config?.max_flavors as 2 | 3 | 4) || 4}
            singleSize={!!storeSettings.pizza_single_size}
            onAdd={handleAddToCart}
            />
          </Suspense>
        );
      })()}

      {/* ===== PASTEL BUILDER MODAL ===== */}
      {showPastelBuilder && (() => {
        const cats = [store?.category, ...((store as any)?.categories || [])].filter(Boolean) as string[];
        if (!cats.includes("pasteis")) return null;
        const storeSettings = (store?.settings || {}) as Record<string, any>;
        return (
          <Suspense fallback={null}>
            <PastelBuilderModal
            open={showPastelBuilder}
            onClose={() => setShowPastelBuilder(false)}
            storeName={store?.name || ""}
            storeId={store?.id || ""}
            products={products || []}
            sections={sections || []}
            priceMode={storeSettings.pastel_price_mode || "maior"}
            maxFlavors={(storeSettings.pastel_config?.max_flavors as 2 | 3 | 4) || 4}
            maxComplements={Number(storeSettings.pastel_config?.max_complements) || 3}
            singleSize={!!storeSettings.pastel_single_size}
            onAdd={handleAddToCart}
            />
          </Suspense>
        );
      })()}

      <CartFAB />
      <BottomNav />
      {isAdega && !!store?.id && (
        <Suspense fallback={null}>
          <AgeGateModal
            storeId={store?.id || ""}
            storeName={store?.name || ""}
            active={true}
            onBlock={() => navigate("/")}
          />
        </Suspense>
      )}
    </div>
  );
};

/* ===== Product Card ===== */
interface ProductCardProps {
  product: Product;
  disabled: boolean;
  onClick: () => void;
  onPrefetch?: () => void;
  storeCategory?: string;
  onQuickAdd?: (product: Product) => void;
}

const categoryEmoji: Record<string, string> = {
  pizzas: "🍕", lanches: "🍔", farmacias: "💊", japonesa: "🍣",
  cafeteria: "☕", churrasco: "🥩", adegas: "🍷", sobremesas: "🍰",
  docerias: "🧁", saudavel: "🥗",
};

const ProductCard = memo(({ product, disabled, onClick, onPrefetch, storeCategory, onQuickAdd }: ProductCardProps) => {
  const meta = product.metadata || {};
  const cat = storeCategory || "";
  const isBeverage = !!meta.is_beverage;
  const emoji = categoryEmoji[cat] || "🍴";
  const isOutOfStock = !!meta.out_of_stock;
  // Fase 2: indisponível ou preço zero não pode ser comprado. O preço é o
  // efetivo do produto (chamada direta aqui porque `effective` só é
  // calculado abaixo); pizza com sabor tem base > 0, então não é afetada.
  const isUnavailable = (product as any).is_available === false || getEffectivePrice(product as any) <= 0;
  const isUnbuyable = isOutOfStock || isUnavailable;
  const isBlocked = disabled || isUnbuyable;
  // Layout de adega agora usa o mesmo card horizontal das demais categorias
  const isAdegaCard = false;
  const isAdega = cat === "adegas";
  const packQty = Number(meta.pack_qty) || 0;
  const promoActive = isPromoActive(product as any);
  const effective = getEffectivePrice(product as any);
  const promoPct = getPromoDiscountPct(product as any);
  const unitPrice = packQty > 0 ? effective / packQty : 0;

  // ===== PIZZA =====
  // ===== FARMACIA =====
  const isPharmacy = cat === "farmacias";
  const requiresPharmacyValidation = isPharmacy && (
    !!meta.requires_prescription ||
    !!meta.controlled ||
    (meta.sale_mode && meta.sale_mode !== "platform_checkout")
  );

  // Price display logic
  const priceDisplay = `${formatBRL(effective)}`;

  // CTA label
  const ctaLabel = (() => {
    if (isOutOfStock) return "Esgotado";
    if (isUnavailable) return "Indisponível";
    if (disabled) return "Indisponível";
    if (requiresPharmacyValidation) return "Ver detalhes";
    return "Adicionar";
  })();

  // Subtitle/volume info
  // Adegas: não duplicar volume no nome — já aparece como badge
  const volumeInfo = cat === "adegas" ? null
    : isBeverage && meta.drink_volume ? meta.drink_volume
    : meta.volume ? meta.volume
    : null;

  return (
    <button
      onClick={isUnbuyable ? undefined : onClick}
      onPointerDown={isUnbuyable ? undefined : onPrefetch}
      onMouseEnter={isUnbuyable ? undefined : onPrefetch}
      onFocus={isUnbuyable ? undefined : onPrefetch}
      disabled={isUnbuyable}
      className={`w-full text-left transition-all group rounded-2xl ${
        isAdegaCard
          ? `flex flex-col-reverse bg-card border border-border p-2.5 gap-2 ${isBlocked ? "opacity-60" : "hover:border-primary/40 active:scale-[0.98]"}`
          : `flex gap-3 bg-card border border-border ${isAdega ? "p-2.5" : "p-3"} ${isBlocked ? "opacity-60" : "hover:shadow-lg hover:border-primary/20 active:scale-[0.98]"}`
      }`}
    >
      <div className={`flex-1 min-w-0 flex flex-col justify-between py-0.5 ${isAdegaCard ? "px-0.5" : ""}`}>
        <div>
          {/* Badges row */}
          <div className="flex flex-wrap gap-1 mb-1">
            {promoActive && (
              <span className="text-[10px] bg-foreground text-background px-1.5 py-0.5 rounded-full font-black">
                Promoção!{promoPct ? ` -${promoPct}%` : ""}
              </span>
            )}
            {(product as any).is_bestseller && (
              <span className="text-[10px] bg-foreground text-background px-1.5 py-0.5 rounded-full font-black">
                + Vendido!
              </span>
            )}
            {/* Pharmacy: prescription badge */}
            {isPharmacy && meta.requires_prescription && (
              <span className="text-[10px] bg-destructive/10 text-destructive px-1.5 py-0.5 rounded-full font-bold">
                📋 Receita obrigatória
              </span>
            )}
            {isPharmacy && meta.controlled && (
              <span className="text-[10px] bg-amber-500/10 text-amber-700 px-1.5 py-0.5 rounded-full font-bold">
                🔒 Controlado
              </span>
            )}
            {isPharmacy && meta.sale_mode === "not_available_app" && (
              <span className="text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded-full font-bold">
                Somente consulta
              </span>
            )}
            {/* Pharmacy: generic badge */}
            {isPharmacy && meta.is_generic && (
              <span className="text-[10px] bg-blue-500/10 text-blue-600 px-1.5 py-0.5 rounded-full font-bold">
                Genérico
              </span>
            )}
            {/* Lanches: combo badge */}
            {cat === "lanches" && meta.is_combo && (
              <span className="text-[10px] bg-amber-500/10 text-amber-600 px-1.5 py-0.5 rounded-full font-bold">
                🎁 Combo
              </span>
            )}
            {/* Japonesa: pieces */}
            {cat === "japonesa" && meta.pieces_count && (
              <span className="text-[10px] bg-primary/10 text-primary px-1.5 py-0.5 rounded-full font-bold">
                {meta.pieces_count} peças
              </span>
            )}
            {/* Japonesa: shareable */}
            {(cat === "japonesa" || cat === "churrasco") && meta.shareable && (
              <span className="text-[10px] bg-green-500/10 text-green-600 px-1.5 py-0.5 rounded-full font-bold">
                👥 Compartilhar
              </span>
            )}
            {/* Adegas: apenas temperatura */}
            {cat === "adegas" && (meta.temp_option === "cold" || meta.serve_cold === true) && meta.temp_option !== "both" && meta.temp_option !== "ambient" && (
              <span className="text-[10px] bg-sky-500/10 text-sky-600 px-1.5 py-0.5 rounded-full font-bold">
                ❄️ Gelado
              </span>
            )}
            {cat === "adegas" && meta.temp_option === "both" && (
              <span className="text-[10px] bg-sky-500/10 text-sky-600 px-1.5 py-0.5 rounded-full font-bold">
                ❄️🔥 Gelado ou Quente
              </span>
            )}
            {cat === "adegas" && meta.temp_option === "ambient" && (
              <span className="text-[10px] bg-muted text-foreground/70 px-1.5 py-0.5 rounded-full font-semibold">
                🌡️ Temp. ambiente
              </span>
            )}
            {/* Adegas: pack/fardo */}
            {cat === "adegas" && packQty > 0 && (
              <span className="text-[10px] bg-amber-500/10 text-amber-700 px-1.5 py-0.5 rounded-full font-bold">
                📦 Pack {packQty}un
              </span>
            )}
            {/* Adegas: casco retornável */}
            {cat === "adegas" && meta.returnable_bottle && (
              <span className="text-[10px] bg-emerald-500/10 text-emerald-700 px-1.5 py-0.5 rounded-full font-bold">
                ♻️ Casco
              </span>
            )}
            {/* Outras categorias: badge gelado normal */}
            {isBeverage && cat !== "adegas" && meta.serve_cold && (
              <span className="text-[10px] bg-sky-500/10 text-sky-600 px-1.5 py-0.5 rounded-full font-bold">
                ❄️ Gelado
              </span>
            )}
            {/* Restaurante: porção, compartilhar, combo */}
            {cat === "restaurante" && meta.portion_size && (
              <span className="text-[10px] bg-primary/10 text-primary px-1.5 py-0.5 rounded-full font-bold">
                🍽️ {meta.portion_size}
              </span>
            )}
            {cat === "restaurante" && meta.shareable && (
              <span className="text-[10px] bg-green-500/10 text-green-600 px-1.5 py-0.5 rounded-full font-bold">
                👥 Compartilhar
              </span>
            )}
            {cat === "restaurante" && meta.is_combo && (
              <span className="text-[10px] bg-amber-500/10 text-amber-600 px-1.5 py-0.5 rounded-full font-bold">
                🎁 Combo
              </span>
            )}
            {cat === "restaurante" && meta.is_gluten_free && (
              <span className="text-[10px] bg-emerald-500/10 text-emerald-600 px-1.5 py-0.5 rounded-full font-bold">
                Sem glúten
              </span>
            )}
            {cat === "restaurante" && meta.is_lactose_free && (
              <span className="text-[10px] bg-teal-500/10 text-teal-600 px-1.5 py-0.5 rounded-full font-bold">
                Sem lactose
              </span>
            )}
            {/* Saudável: badges nutricionais */}
            {cat === "saudavel" && meta.is_vegan && (
              <span className="text-[10px] bg-green-500/10 text-green-600 px-1.5 py-0.5 rounded-full font-bold">
                🌱 Vegano
              </span>
            )}
            {cat === "saudavel" && meta.is_vegetarian && !meta.is_vegan && (
              <span className="text-[10px] bg-green-500/10 text-green-600 px-1.5 py-0.5 rounded-full font-bold">
                🥦 Vegetariano
              </span>
            )}
            {cat === "saudavel" && meta.is_gluten_free && (
              <span className="text-[10px] bg-amber-500/10 text-amber-600 px-1.5 py-0.5 rounded-full font-bold">
                Sem glúten
              </span>
            )}
            {cat === "saudavel" && meta.is_lactose_free && (
              <span className="text-[10px] bg-blue-500/10 text-blue-600 px-1.5 py-0.5 rounded-full font-bold">
                Sem lactose
              </span>
            )}
            {cat === "saudavel" && meta.is_low_carb && (
              <span className="text-[10px] bg-purple-500/10 text-purple-600 px-1.5 py-0.5 rounded-full font-bold">
                Low carb
              </span>
            )}
            {cat === "saudavel" && meta.calories && (
              <span className="text-[10px] bg-orange-500/10 text-orange-600 px-1.5 py-0.5 rounded-full font-bold">
                🔥 {meta.calories}
              </span>
            )}
            {/* Pizza: tamanho e combo */}
            {cat === "pizzas" && meta.shareable && (
              <span className="text-[10px] bg-green-500/10 text-green-600 px-1.5 py-0.5 rounded-full font-bold">
                👥 Compartilhar
              </span>
            )}
            {cat === "pizzas" && meta.has_stuffed_crust && (
              <span className="text-[10px] bg-primary/10 text-primary px-1.5 py-0.5 rounded-full font-bold">
                Borda recheada
              </span>
            )}
            {cat === "pizzas" && meta.is_combo && (
              <span className="text-[10px] bg-amber-500/10 text-amber-600 px-1.5 py-0.5 rounded-full font-bold">
                🎁 Combo
              </span>
            )}
          </div>

          {/* Product name */}
          <h3 className={`font-bold text-sm ${isAdega ? "line-clamp-2 leading-snug" : "line-clamp-1"} text-foreground group-hover:text-primary transition-colors`}>
            {product.name}
            {volumeInfo && (
              <span className="font-medium text-muted-foreground"> · {volumeInfo}</span>
            )}
          </h3>

          {/* Description / category-specific subtitle */}
          {product.description && !isAdega && (
            <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2 leading-relaxed">{product.description}</p>
          )}


          {/* Farmacia: dosage + manufacturer */}
          {isPharmacy && (meta.dosage || meta.manufacturer || meta.pharma_form || meta.pack_quantity) && (
            <p className="text-[10px] text-muted-foreground mt-1">
              {[meta.dosage, meta.pharma_form, meta.pack_quantity, meta.manufacturer].filter(Boolean).map((value: string, index: number) => (
                <span key={`${value}-${index}`}>{index > 0 && " · "}{value}</span>
              ))}
            </p>
          )}

          {/* Lanches combo items */}
          {cat === "lanches" && meta.is_combo && meta.combo_items?.length > 0 && (
            <p className="text-[10px] text-muted-foreground mt-1 line-clamp-1">
              Inclui: {meta.combo_items.join(", ")}
            </p>
          )}

          {/* Churrasco: weight */}
          {cat === "churrasco" && meta.portion_weight && (
            <p className="text-[10px] text-muted-foreground mt-1 font-medium">
              ⚖️ {meta.portion_weight}
            </p>
          )}

          {/* Sobremesas/Docerias: flavors preview */}
          {(cat === "sobremesas" || cat === "docerias") && meta.flavors?.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1">
              {meta.flavors.slice(0, 3).map((f: string) => (
                <span key={f} className="text-[10px] bg-pink-500/10 text-pink-600 px-1.5 py-0.5 rounded-full font-medium">{f}</span>
              ))}
              {meta.flavors.length > 3 && (
                <span className="text-[10px] text-muted-foreground">+{meta.flavors.length - 3}</span>
              )}
            </div>
          )}

          {/* Cafeteria: product type + flavors + badges */}
          {cat === "cafeteria" && !isBeverage && meta.cafe_product_type && (
            <div className="flex flex-wrap gap-1 mt-1">
              <span className="text-[10px] bg-amber-500/10 text-amber-700 px-1.5 py-0.5 rounded-full font-medium">
                ☕ {meta.cafe_product_type}
              </span>
              {meta.can_heat && (
                <span className="text-[10px] bg-orange-500/10 text-orange-600 px-1.5 py-0.5 rounded-full font-medium">🔥 Aquece</span>
              )}
              {meta.sells_slice && (
                <span className="text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded-full font-medium">🍰 Fatia</span>
              )}
              {meta.sells_whole && (
                <span className="text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded-full font-medium">🎂 Inteiro</span>
              )}
              {meta.can_be_iced && (
                <span className="text-[10px] bg-sky-500/10 text-sky-600 px-1.5 py-0.5 rounded-full font-medium">❄️ Gelado</span>
              )}
            </div>
          )}
          {/* Cafeteria: drink sizes (only for drink types) */}
          {cat === "cafeteria" && !isBeverage && (meta.cafe_product_type === "Café / Bebida Quente" || meta.cafe_product_type === "Suco / Bebida Fria") && meta.drink_sizes?.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1">
              {meta.drink_sizes.map((s: string) => (
                <span key={s} className="text-[10px] bg-primary/10 text-primary px-1.5 py-0.5 rounded-full font-medium">{s}</span>
              ))}
            </div>
          )}
          {/* Cafeteria: cake flavors preview */}
          {cat === "cafeteria" && !isBeverage && (meta.cafe_product_type === "Bolo / Fatia" || meta.cafe_product_type === "Torta (fatia)") && meta.flavors?.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1">
              {meta.flavors.slice(0, 3).map((f: string) => (
                <span key={f} className="text-[10px] bg-pink-500/10 text-pink-600 px-1.5 py-0.5 rounded-full font-medium">{f}</span>
              ))}
              {meta.flavors.length > 3 && (
                <span className="text-[10px] text-muted-foreground">+{meta.flavors.length - 3}</span>
              )}
            </div>
          )}

          {/* Sobremesas/Docerias: size/weight */}
          {(cat === "sobremesas" || cat === "docerias") && meta.size_weight && (
            <p className="text-[10px] text-muted-foreground mt-1 font-medium">📏 {meta.size_weight}</p>
          )}

          {/* Beverage info (any category with is_beverage) */}
          {isBeverage && (meta.drink_type || meta.drink_volume) && (
            <p className="text-[10px] text-muted-foreground mt-1">
              {meta.drink_type && <span className="font-medium">🥤 {meta.drink_type}</span>}
              {meta.drink_type && meta.drink_volume && " · "}
              {meta.drink_volume && <span>{meta.drink_volume}</span>}
            </p>
          )}

          {/* Saudável: dietary tags */}
          {cat === "saudavel" && !isBeverage && (
            <div className="flex flex-wrap gap-1 mt-1">
              {meta.is_vegan && <span className="text-[10px] bg-green-500/10 text-green-600 px-1.5 py-0.5 rounded-full font-bold">🌱 Vegano</span>}
              {meta.is_gluten_free && <span className="text-[10px] bg-amber-500/10 text-amber-700 px-1.5 py-0.5 rounded-full font-bold">🌾 Sem Glúten</span>}
              {meta.is_lactose_free && <span className="text-[10px] bg-blue-500/10 text-blue-600 px-1.5 py-0.5 rounded-full font-bold">🥛 Sem Lactose</span>}
              {meta.calories && <span className="text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded-full font-medium">🔥 {meta.calories} kcal</span>}
            </div>
          )}

          {/* Adegas: marca · volume · teor alcoólico */}
          {isAdega && (meta.brand || meta.volume || meta.alcohol_content) && (
            <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-1">
              {meta.brand && <span className="font-medium">{meta.brand}</span>}
              {meta.brand && (meta.volume || meta.alcohol_content) && " · "}
              {meta.volume && <span>{meta.volume}</span>}
              {meta.volume && meta.alcohol_content && " · "}
              {meta.alcohol_content && <span>{meta.alcohol_content}</span>}
            </p>
          )}
        </div>

        {/* Price + CTA */}
        <div className="flex items-center justify-between mt-2">
          <div className="flex flex-col">
            <div className="flex items-baseline gap-1.5 flex-wrap">
              {promoActive && (
                <span className="text-[11px] line-through text-destructive font-semibold">
                  {formatBRL(Number(product.price))}
                </span>
              )}
              <span className={`font-black leading-tight ${isAdegaCard ? "text-lg" : isAdega ? "text-base" : "text-sm"} ${promoActive ? "text-orange-600" : "text-primary"}`}>
                {priceDisplay}
              </span>
            </div>
            {(isAdegaCard || isAdega) && unitPrice > 0 && (
              <span className="text-[10px] text-muted-foreground font-semibold">
                {formatBRL(unitPrice)}/un
              </span>
            )}
          </div>
          {isAdegaCard && !isBlocked && onQuickAdd ? (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onQuickAdd(product); }}
              className="text-xs font-black w-9 h-9 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 active:scale-95 transition shadow-md flex items-center justify-center"
              aria-label={`Adicionar ${product.name} ao carrinho`}
            >
              +
            </button>
          ) : (
            <span className={`text-[10px] font-bold px-2 py-1 rounded-full transition-colors ${
              isOutOfStock
                ? "bg-destructive text-destructive-foreground"
                : disabled
                ? "bg-muted text-muted-foreground"
                : "bg-primary/10 text-primary group-hover:bg-primary group-hover:text-primary-foreground"
            }`}>
              {ctaLabel}
            </span>
          )}
        </div>
      </div>

      {/* Image */}
      <div className={`relative ${isAdegaCard ? "w-full" : "flex-shrink-0"}`}>
        {isOutOfStock && (
          <div className="absolute inset-0 z-10 rounded-xl bg-black/55 flex items-center justify-center">
            <span className="text-[10px] font-black uppercase text-white bg-destructive px-2 py-1 rounded shadow-lg tracking-wider">
              Esgotado
            </span>
          </div>
        )}
        {product.image_url ? (
          <img
            src={product.image_url}
            alt={product.name}
            className={`${isAdegaCard ? "w-full h-32 rounded-xl object-contain bg-muted p-2" : isAdega ? "w-28 h-28 rounded-xl object-contain bg-muted p-1.5" : "w-24 h-24 rounded-xl object-cover shadow-sm group-hover:shadow-md transition-shadow"} ${isOutOfStock ? "grayscale" : ""}`}
            loading="lazy"
            decoding="async"
            width={isAdegaCard ? 200 : isAdega ? 112 : 96}
            height={isAdegaCard ? 128 : isAdega ? 112 : 96}
          />
        ) : (
          <div className={`${isAdegaCard ? "w-full h-32 bg-muted" : isAdega ? "w-28 h-28 bg-muted" : "w-24 h-24 bg-muted"} rounded-xl flex items-center justify-center ${isOutOfStock ? "grayscale" : ""}`}>
            <span className="text-3xl">{emoji}</span>
          </div>
        )}
      </div>
    </button>
  );
});

ProductCard.displayName = "ProductCard";

export default StorePage;
