// @ts-nocheck — tabelas/RPCs de estoque vivem no banco externo e não estão nos tipos gerados
import { useState, useMemo, useCallback, useEffect } from "react";
import DailyMenuManager from "@/components/DailyMenuManager";
import MenuImportCSV from "@/components/MenuImportCSV";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useIsPdvOnlyStore } from "@/hooks/useIsPdvOnlyStore";
import { toast } from "sonner";
import {
  barcodeValidationError,
  isDuplicateBarcodeError,
  isMissingBarcodeColumnError,
  matchesProductSearch,
  normalizeBarcode,
  productInternalCode,
} from "@/lib/barcode";
import { Plus, Loader2, Package, Sparkles, ArrowLeft, ChefHat, ChevronDown } from "lucide-react";
/**
 * CÓPIA REORG (Fase 3 da reorganização, só /admin-teste) de MenuBuilderReorg.tsx.
 * Idêntica ao original, EXCETO:
 *  - renderiza ProductCardReorg (selo de status, pausar em 1 toque,
 *    "Editar" com rótulo, "Adicionar foto", seção no card) e
 *    ProductSheetTeste (seção obrigatória + criar seção inline);
 *  - o cabeçalho usa os papéis tipográficos da Tela 1 (pageTitle/body/
 *    caption) em vez de text-2xl font-black solto.
 * Todo o resto — queries, CRUD de produtos/seções/adicionais, filtros,
 * seleção em massa, importação CSV, cardápio do dia, fichas técnicas,
 * ordenação — é o código original, sem alteração de dados ou cálculos.
 * Diferenças desta cópia: (1) os 3 avisos do topo (sem imagem / esgotados /
 * sem seção) viram um único resumo expansível "N produtos precisam de
 * atenção"; (2) usa MenuToolbarReorg (Importar CSV e Cardápio do dia como
 * botões visíveis) e ProductCardReorg (menu ⋮ agrupado por tipo de ação).
 * Componentes auxiliares (SectionNav, SortableProductGrid,
 * SectionManageSheet, BulkActionBar, ConfirmDialog, import, daily menu,
 * fichas) são os originais REUTILIZADOS, sem modificação: a Tela 3 não
 * muda o comportamento deles.
 */
import { ProductCardReorg, ProductFormData } from "../components/teste/ProductCardReorg";
import { adminTextRoles } from "../components/teste/AdminBaseReorg";
import { cn } from "@/lib/utils";
import ProductRecipe from "@/components/ProductRecipe";
import RecipeManager from "@/components/RecipeManager";
import { ConfirmDialog } from "@/components/menu/ConfirmDialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetClose } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { SectionNav, SectionScope } from "@/components/menu/SectionNav";
import { MenuToolbarReorg, ProductFilter } from "@/components/menu/MenuToolbarReorg";
import { ProductSheetTeste } from "../components/teste/ProductSheetTeste";
import { SectionManageSheet } from "@/components/menu/SectionManageSheet";
import { BulkActionBar } from "@/components/menu/BulkActionBar";
import { SortableProductGrid } from "@/components/menu/SortableProductGrid";
import { ProductViewToggle } from "@/components/ProductViewToggle";
import { useProductViewMode } from "@/lib/productViewMode";
import { formatBRL } from "@/lib/utils";
import {
  countedProductsForList,
  GUARDED_ALL_LABEL,
  GUARDED_FILTER_ALL_LABEL,
} from "@/pages/pdv/apparel/boutiqueTabs";

interface MenuBuilderProps {
  storeId: string;
  storeCategory?: string;
  storeCategories?: string[];
  /**
   * Item 5 (resíduo boutique 20/12): aba "Produtos simples" em
   * boutique. Lista SÓ simples guardados (sem grade), com badge
   * Guardado; editar continua permitido, vender/ativar/duplicar/
   * excluir/criar simples fica bloqueado nesta aba. Fora da
   * boutique (undefined/false) o comportamento é o de sempre.
   */
  guardedBoutique?: boolean;
}

type ConfirmState = {
  title: string;
  description?: string;
  destructive?: boolean;
  confirmText?: string;
  onConfirm: () => void;
} | null;

const PRODUCT_FIELDS =
  "id, store_id, section_id, name, price, description, image_url, is_available, metadata, sold_by_weight, price_per_kg, weight_unit, sort_order, created_at, promo_active, promo_price";

const MenuBuilderReorg = ({ storeId, storeCategory, storeCategories, guardedBoutique = false }: MenuBuilderProps) => {
  const queryClient = useQueryClient();
  // Loja Somente PDV (plano pdv_only): a tela fala "Produtos", nao "Cardapio".
  const isPdvOnlyStore = useIsPdvOnlyStore(storeId) || guardedBoutique;

  // ---------- UI state ----------
  const [activeSection, setActiveSection] = useState<SectionScope>("all");
  const [productView, setProductView] = useProductViewMode("produtos", storeId);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ProductFilter>("all");
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  const [recipeProduct, setRecipeProduct] = useState<any | null>(null);
  const [productSheet, setProductSheet] = useState<
    | { mode: "create"; sectionId: string | null; initialBarcode?: string }
    | { mode: "edit"; id: string; initial: ProductFormData; sectionName: string | null; sectionId: string | null }
    | null
  >(null);

  const [sectionSheetOpen, setSectionSheetOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [dailyMenuOpen, setDailyMenuOpen] = useState(false);
  const [attentionOpen, setAttentionOpen] = useState(false);
  const [moveBulkOpen, setMoveBulkOpen] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState>(null);
  useEffect(() => {
    try {
      const code = new URLSearchParams(window.location.search).get("barcode");
      if (code) setProductSheet({ mode: "create", sectionId: null, initialBarcode: code });
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- Queries ----------
  const { data: sections, isLoading: loadingSections } = useQuery({
    queryKey: ["menu-sections", storeId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("menu_sections")
        .select("id, name, sort_order")
        .eq("store_id", storeId)
        .order("sort_order");
      if (error) throw error;
      return data || [];
    },
  });

  const { data: products, isLoading: loadingProducts } = useQuery({
    queryKey: ["store-products", storeId],
    // Item 6: abrir Produtos mostra o estado atual, nao o cache de 60s
    // (estoque/preco desatualizado so corrigia depois de buscar).
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const fetchProducts = (fields: string) =>
        supabase
          .from("products")
          .select(fields)
          .eq("store_id", storeId)
          .order("sort_order", { ascending: true, nullsFirst: false })
          .order("name");
      // `barcode` entra por migration própria: sem ela no banco vivo o
      // select erra inteiro — repete sem a coluna para o painel abrir.
      let { data, error } = await fetchProducts(`${PRODUCT_FIELDS}, barcode, internal_code`);
      if (error && isMissingBarcodeColumnError(error)) {
        ({ data, error } = await fetchProducts(`${PRODUCT_FIELDS}, barcode`));
        if (error && isMissingBarcodeColumnError(error)) {
          ({ data, error } = await fetchProducts(PRODUCT_FIELDS));
        }
      }
      if (error) throw error;
      // Painel lista TODOS os produtos vendáveis, inclusive "Somente PDV"
      // (metadata.pdv_only) e os vendidos por peso — eles somem só da
      // vitrine publica. Fora da lista: ingrediente e arquivado (hidden).
      return (data || []).filter(
        (p: any) =>
          !p?.metadata?.hidden &&
          !p?.metadata?.is_ingredient
      );
    },
  });

  // Item 5: quais produtos TÊM grade (mesma fonte do catálogo de
  // venda). Em boutique, quem não tem é simples guardado. Erro ou
  // timeout NÃO vira lista errada: vira erro recuperável com retry
  // e nenhum modelo é mostrado como guardado sem prova.
  const {
    data: guardedVariantIds,
    isLoading: guardedLoading,
    isError: guardedError,
    refetch: refetchGuarded,
  } = useQuery({
    queryKey: ["guarded-variant-product-ids", storeId],
    enabled: guardedBoutique && !!storeId,
    staleTime: 0,
    refetchOnMount: "always",
    retry: 1,
    queryFn: async (): Promise<Set<string>> => {
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("guarded-timeout")), 10000),
      );
      const { data, error } = await Promise.race([
        (supabase as any)
          .from("product_variants")
          .select("product_id, products!inner(store_id)")
          .eq("products.store_id", storeId)
          .eq("active", true),
        timeout,
      ]);
      if (error) throw error;
      return new Set(((data || []) as any[]).map((r) => String(r.product_id)));
    },
  });
  const guardedBlocked = () =>
    toast.error(
      "Produto guardado fora da venda boutique: aqui só dá para editar. Para vender, converta com grade em Modelos & Grade.",
    );

  // Slug da loja — pra copiar link público do produto
  const { data: storeSlug } = useQuery({
    queryKey: ["store-slug", storeId],
    queryFn: async () => {
      const { data } = await supabase.from("stores").select("slug").eq("id", storeId).maybeSingle();
      return (data as any)?.slug || null;
    },
  });

  // Estoque real (product_stock) para o card mostrar a quantidade sem
  // precisar abrir o editor — só de produtos com controle ligado.
  const { data: stockRows } = useQuery({
    queryKey: ["product-stock", storeId],
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      if (!storeId) return [];
      const { data } = await supabase
        .from("product_stock")
        .select("product_id, quantity, min_quantity, track_stock")
        .eq("store_id", storeId);
      return data || [];
    },
    enabled: !!storeId,
  });
  const stockByProduct = useMemo(() => {
    const map = new Map<string, any>();
    (stockRows || []).forEach((r: any) => map.set(r.product_id, r));
    return map;
  }, [stockRows]);

  const productIds = useMemo(() => (products || []).map((p: any) => p.id), [products]);

  // ---------- Fichas técnicas (aba) ----------
  const [cardapioView, setCardapioView] = useState<"produtos" | "fichas">("produtos");

  // Item 6 (carregamento): fichas tecnicas so sao usadas na aba
  // "Fichas" — nao buscar na abertura de Produtos.
  const { data: recipesData } = useQuery({
    queryKey: ["store-recipes", storeId],
    queryFn: async () => {
      if (productIds.length === 0) return [];
      const { data, error } = await supabase
        .from("product_recipes")
        .select("id, product_id, quantity, unit, ingredient_product_id, products!product_recipes_ingredient_product_id_fkey(name)")
        .in("product_id", productIds);
      if (error) throw error;
      return (data || []) as any[];
    },
    enabled: productIds.length > 0 && cardapioView === "fichas" && !isPdvOnlyStore,
  });
  const recipes = recipesData ?? [];

  const recipesByProduct = useMemo(() => {
    const map = new Map<string, any[]>();
    (recipes as any[]).forEach((r) => {
      const list = map.get(r.product_id) || [];
      list.push(r);
      map.set(r.product_id, list);
    });
    return map;
  }, [recipes]);

  const semFichaCount = useMemo(
    () => (recipesData === undefined
      ? null
      : (products || []).filter((p: any) => !recipesByProduct.has(p.id)).length),
    [products, recipesByProduct, recipesData],
  );

  const { data: addonGroups } = useQuery({
    queryKey: ["addon-groups", storeId, productIds.length],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("addon_groups")
        .select("id, product_id, name, min_select, max_select, sort_order, addon_items(id, name, price)")
        .in("product_id", productIds)
        .order("sort_order");
      if (error) throw error;
      return data || [];
    },
    enabled: productIds.length > 0,
  });

  const { data: storeAddonGroups } = useQuery({
    queryKey: ["store-addon-groups", storeId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("addon_groups")
        .select("id, name, min_select, max_select, sort_order, addon_items(id, name, price)")
        .eq("store_id", storeId)
        .is("product_id", null)
        .order("sort_order");
      if (error) throw error;
      return data || [];
    },
  });

  const { data: productAddonLinks } = useQuery({
    queryKey: ["product-addon-links", storeId, productIds.length],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("product_addon_groups")
        .select("product_id, addon_group_id")
        .in("product_id", productIds);
      if (error) throw error;
      return data || [];
    },
    enabled: productIds.length > 0,
  });

  // ---------- Derivations ----------
  const productsBySection = useMemo(() => {
    const map = new Map<string | null, any[]>();
    (products || []).forEach((p: any) => {
      const k = p.section_id || null;
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(p);
    });
    return map;
  }, [products]);

  // Item 6 (limpeza 20/12): contagens do MESMO conjunto da lista.
  // Em boutique a lista é só simples guardados; contar modelos +
  // simples em "Todos/Ativos/categoria" fazia o número não bater
  // com a tela. Modelo com grade conta em Modelos & Grade.
  const countedProducts = useMemo(
    () => countedProductsForList(products || [], guardedBoutique, guardedVariantIds),
    [products, guardedBoutique, guardedVariantIds]
  );
  const countedBySection = useMemo(() => {
    const map = new Map<string | null, any[]>();
    countedProducts.forEach((p: any) => {
      const k = p.section_id || null;
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(p);
    });
    return map;
  }, [countedProducts]);

  const productCounts = useMemo(() => {
    const map = new Map<string | null, number>();
    countedBySection.forEach((list, key) => map.set(key, list.length));
    return map;
  }, [countedBySection]);

  const addonGroupsByProduct = useMemo(() => {
    const map = new Map<string, any[]>();
    (addonGroups as any[] || []).forEach((g) => {
      if (!map.has(g.product_id)) map.set(g.product_id, []);
      map.get(g.product_id)!.push(g);
    });
    return map;
  }, [addonGroups]);

  const linksByProduct = useMemo(() => {
    const map = new Map<string, string[]>();
    (productAddonLinks as any[] || []).forEach((l) => {
      if (!map.has(l.product_id)) map.set(l.product_id, []);
      map.get(l.product_id)!.push(l.addon_group_id);
    });
    return map;
  }, [productAddonLinks]);

  const storeAddonGroupsList = (storeAddonGroups as any[]) || [];

  const unsectionedProducts = productsBySection.get(null) || [];

  // totalProducts (todos, modelos inclusive) só decide a tela
  // vazia; quem aparece em contagem é countedTotal.
  const totalProducts = products?.length || 0;
  const countedTotal = countedProducts.length;
  const countedUnsectioned = countedBySection.get(null) || [];
  const activeCount = useMemo(
    () => countedProducts.filter((p: any) => p.is_available).length,
    [countedProducts]
  );
  const pausedCount = countedTotal - activeCount;
  const outOfStockCount = useMemo(
    () => countedProducts.filter((p: any) => p.is_available && p.metadata?.out_of_stock).length,
    [countedProducts]
  );
  const noImageCount = useMemo(
    () => countedProducts.filter((p: any) => !p.image_url).length,
    [countedProducts]
  );

  // Item 6: atencao e problema real de venda (esgotado ou sem
  // categoria/secao). Falta de foto nao e urgencia e nao entra no
  // banner — segue disponivel no filtro "sem imagem" da toolbar.
  const attentionCount = useMemo(
    () =>
      countedProducts.filter(
        (p: any) => !p.section_id || (p.is_available && p.metadata?.out_of_stock)
      ).length,
    [countedProducts]
  );

  const filterCounts = useMemo(
    () => ({
      all: countedTotal,
      active: activeCount,
      paused: pausedCount,
      out_of_stock: outOfStockCount,
      no_image: noImageCount,
    }),
    [countedTotal, activeCount, pausedCount, outOfStockCount, noImageCount]
  );

  const visibleProducts = useMemo(() => {
    // Item 5: guardados = simples sem grade. Sem a prova das
    // variantes (carregando/erro) a lista fica vazia e a tela
    // mostra loading/erro recuperável — nunca modelo misturado.
    if (guardedBoutique && !guardedVariantIds) return [];
    let list: any[] = [];
    if (activeSection === "all") list = products || [];
    else if (activeSection === "none") list = unsectionedProducts;
    else list = productsBySection.get(activeSection) || [];

    // Filter
    if (filter === "active") list = list.filter((p: any) => p.is_available);
    else if (filter === "paused") list = list.filter((p: any) => !p.is_available);
    else if (filter === "out_of_stock") list = list.filter((p: any) => !!p.metadata?.out_of_stock);
    else if (filter === "no_image") list = list.filter((p: any) => !p.image_url);

    // Search
    if (search.trim()) {
      const q = search.toLowerCase().trim();
      list = list.filter(
        (p: any) => matchesProductSearch(p, search) || p.description?.toLowerCase().includes(q)
      );
    }
    if (guardedBoutique && guardedVariantIds) {
      list = list.filter((p: any) => !guardedVariantIds.has(String(p.id)));
    }
    return list;
  }, [activeSection, products, unsectionedProducts, productsBySection, filter, search, guardedBoutique, guardedVariantIds]);

  // ---------- Invalidation helpers ----------
  const invalidateProducts = () => {
    queryClient.invalidateQueries({ queryKey: ["store-products", storeId] });
    queryClient.invalidateQueries({ queryKey: ["product-stock", storeId] });
  };
  const invalidateSections = () =>
    queryClient.invalidateQueries({ queryKey: ["menu-sections", storeId] });
  const invalidateAddons = () => {
    queryClient.invalidateQueries({ queryKey: ["addon-groups", storeId] });
    queryClient.invalidateQueries({ queryKey: ["store-addon-groups", storeId] });
  };
  const invalidateLinks = () =>
    queryClient.invalidateQueries({ queryKey: ["product-addon-links", storeId] });

  // ---------- Section CRUD ----------
  const createSection = async (name: string) => {
    const { error } = await supabase.from("menu_sections").insert({
      store_id: storeId,
      name,
      sort_order: (sections?.length || 0) + 1,
    } as any);
    if (error) {
      toast.error(isPdvOnlyStore ? "Erro ao criar categoria" : "Erro ao criar seção");
      return;
    }
    toast.success(isPdvOnlyStore ? "Categoria criada!" : "Seção criada!");
    invalidateSections();
  };

  const renameSection = async (id: string, name: string) => {
    if (!name.trim()) return;
    const { error } = await supabase
      .from("menu_sections")
      .update({ name: name.trim() } as any)
      .eq("id", id);
    if (error) {
      toast.error("Erro ao renomear");
      return;
    }
    toast.success(isPdvOnlyStore ? "Categoria atualizada!" : "Seção atualizada!");
    invalidateSections();
  };

  const moveSection = async (sectionId: string, delta: -1 | 1) => {
    if (!sections) return;
    const items = [...sections];
    const fromIdx = items.findIndex((s: any) => s.id === sectionId);
    const toIdx = fromIdx + delta;
    if (fromIdx === -1 || toIdx < 0 || toIdx >= items.length) return;
    const [moved] = items.splice(fromIdx, 1);
    items.splice(toIdx, 0, moved);
    queryClient.setQueryData(
      ["menu-sections", storeId],
      items.map((s: any, i: number) => ({ ...s, sort_order: i }))
    );
    const results = await Promise.all(
      items.map((s: any, i: number) =>
        supabase.from("menu_sections").update({ sort_order: i } as any).eq("id", s.id)
      )
    );
    if (results.some((r) => r.error)) {
      toast.error("Erro ao reordenar");
      invalidateSections();
    }
  };

  const deleteSectionConfirm = (id: string, name: string, count: number) => {
    setConfirmState({
      title: isPdvOnlyStore ? `Excluir categoria "${name}"?` : `Excluir seção "${name}"?`,
      description:
        count > 0
          ? isPdvOnlyStore
            ? `Os ${count} produto${count === 1 ? "" : "s"} desta categoria ${count === 1 ? "será movido" : "serão movidos"} para "Sem categoria".`
            : `Os ${count} produto${count === 1 ? "" : "s"} desta seção ${count === 1 ? "será movido" : "serão movidos"} para "Sem seção".`
          : isPdvOnlyStore ? "Esta categoria está vazia." : "Esta seção está vazia.",
      destructive: true,
      confirmText: isPdvOnlyStore ? "Excluir categoria" : "Excluir seção",
      onConfirm: async () => {
        const list = productsBySection.get(id) || [];
        if (list.length > 0) {
          await supabase
            .from("products")
            .update({ section_id: null } as any)
            .in("id", list.map((p: any) => p.id));
        }
        const { error } = await supabase.from("menu_sections").delete().eq("id", id);
        if (error) {
          toast.error(isPdvOnlyStore ? "Erro ao excluir categoria" : "Erro ao excluir seção");
          return;
        }
        toast.success(isPdvOnlyStore ? "Categoria excluída!" : "Seção excluída!");
        setConfirmState(null);
        if (activeSection === id) setActiveSection("all");
        invalidateSections();
        invalidateProducts();
      },
    });
  };

  // ---------- Product CRUD ----------
  const validateProductForm = (formData: ProductFormData) => {
    const finalPrice = parseFloat(formData.price) || 0;
    if (!formData.name.trim()) {
      toast.error("Preencha o nome do produto");
      return null;
    }
    const soldByWeight = !!formData.metadata?.sold_by_weight;
    const pricePerKg = Number(formData.metadata?.price_per_kg ?? 0) || null;
    // Produto por peso (criado no PDV) tem price=0: o preço que vale é o
    // do kg — não bloquear a edição dele pedindo o preço unitário.
    if ((!formData.price || finalPrice <= 0) && !(soldByWeight && pricePerKg)) {
      toast.error("Preencha o preço do produto");
      return null;
    }

    const barcodeError = barcodeValidationError(formData.barcode || "");
    if (barcodeError) {
      toast.error(barcodeError);
      return null;
    }
    const barcode = normalizeBarcode(formData.barcode || "") || null;
    const internalCode = (formData.internal_code || "").trim() || null;
    // Duplicado na mesma loja: erro claro com o produto que já usa o código.
    const editingId = productSheet?.mode === "edit" ? productSheet.id : null;
    if (barcode) {
      const dup = (products || []).find(
        (p: any) => p.id !== editingId && normalizeBarcode(p.barcode || "") === barcode,
      );
      if (dup) {
        toast.error(`O código de barras ${barcode} já é do produto "${dup.name}".`, {
          action: { label: "Abrir produto", onClick: () => openEdit(dup) },
        });
        return null;
      }
    }
    if (internalCode) {
      const dup = (products || []).find(
        (p: any) => p.id !== editingId && productInternalCode(p).toLowerCase() === internalCode.toLowerCase(),
      );
      if (dup) {
        toast.error(`O código interno "${internalCode}" já é do produto "${dup.name}".`, {
          action: { label: "Abrir produto", onClick: () => openEdit(dup) },
        });
        return null;
      }
    }

    if (soldByWeight && (!pricePerKg || pricePerKg <= 0)) {
      toast.error("Defina o preço por kg para vender por peso");
      return null;
    }

    // Promoção do formulário: preço promocional válido e menor que o normal.
    // Produto por peso não entra em promoção por este caminho.
    let promoPrice: number | null = null;
    if (formData.promo_active && !soldByWeight) {
      const pp = Number(formData.promo_price || 0);
      if (!(pp > 0) || pp >= finalPrice) {
        toast.error("O preço da promoção precisa ser menor que o preço normal");
        return null;
      }
      promoPrice = pp;
    }

    return { finalPrice, soldByWeight, pricePerKg, promoPrice, barcode, internalCode };
  };

  const addProduct = async (sectionId: string | null, formData: ProductFormData) => {
    const validated = validateProductForm(formData);
    if (!validated) return;
    const { finalPrice, soldByWeight, pricePerKg, promoPrice, barcode, internalCode } = validated;

    const insertPayload: Record<string, any> = {
      store_id: storeId,
      section_id: sectionId,
      name: formData.name.trim(),
      price: soldByWeight ? pricePerKg || finalPrice : finalPrice,
      description: formData.description.trim() || null,
      image_url: formData.image_url.trim() || null,
      metadata: { ...(formData.metadata || {}), ...(internalCode ? { internal_code: internalCode } : {}) },
      is_available: formData.is_available !== false,
      sold_by_weight: soldByWeight,
      price_per_kg: soldByWeight ? pricePerKg : null,
      weight_unit: "kg",
      promo_active: promoPrice !== null,
      promo_price: promoPrice,
      ...(barcode ? { barcode } : {}),
      ...(internalCode ? { internal_code: internalCode } : {}),
    };
    let { data: inserted, error } = await supabase
      .from("products").insert(insertPayload as any).select("id").single();
    if (error && (barcode || internalCode) && isMissingBarcodeColumnError(error)) {
      // Migration ainda não aplicada: salva sem a coluna (interno fica no metadata).
      delete insertPayload.barcode;
      delete insertPayload.internal_code;
      ({ data: inserted, error } = await supabase
        .from("products").insert(insertPayload as any).select("id").single());
      if (!error) {
        toast.warning("Produto salvo, mas o código de barras ainda não está liberado no banco.");
      }
    }
    if (error) {
      console.error("[MenuBuilder] insert products failed:", error);
      toast.error(
        isDuplicateBarcodeError(error)
          ? "Esse código de barras já está em outro produto desta loja."
          : `Erro ao adicionar produto: ${error.message || error.code || "desconhecido"}`,
      );
      return;
    }
    // Custo em tabela própria (product_costs, só o dono lê — nunca pro cliente)
    if (inserted?.id && Number(formData.cost_price || 0) > 0) {
      const { error: costError } = await (supabase.from("product_costs" as any) as any).upsert(
        { product_id: inserted.id, store_id: storeId, cost_price: Number(formData.cost_price) },
        { onConflict: "product_id" },
      );
      if (costError) toast.warning("Produto salvo, mas o custo ainda não está liberado no banco.");
    }
    // Controle de estoque: cria registro se ativado no formulário
    const meta = formData.metadata as any;
    if (inserted?.id && meta?.track_stock) {
      try {
        await supabase.rpc("stock_toggle_tracking" as any, {
          _product_id: inserted.id,
          _track: true,
        });
        // Produto por peso controla estoque em kg (item 3): sem isto
        // nascia "un" e a venda/estoque falavam línguas diferentes.
        if (soldByWeight) {
          await (supabase as any).rpc("stock_set_unit", {
            _product_id: inserted.id,
            _unit: "kg",
          });
        }
        const initialQty = Number(meta?.initial_stock) || 0;
        if (initialQty > 0) {
          await supabase.rpc("stock_adjust" as any, {
            _product_id: inserted.id,
            _quantity: initialQty,
            _type: "in",
            _reason: "Estoque inicial",
          });
        }
        const minQty = Number(meta?.min_stock) || 0;
        if (minQty > 0) {
          await supabase.rpc("stock_set_min" as any, {
            _product_id: inserted.id,
            _min_quantity: minQty,
          });
        }
      } catch {}
    }
    toast.success("Produto adicionado!");
    queryClient.invalidateQueries({ queryKey: ["store-products", storeId] });
    queryClient.invalidateQueries({ queryKey: ["menu-sections", storeId] });
    setProductSheet(null);
    invalidateProducts();
  };

  const updateProduct = async (id: string, formData: ProductFormData, targetSectionId?: string | null) => {
    const validated = validateProductForm(formData);
    if (!validated) return;
    const { finalPrice, soldByWeight, pricePerKg, promoPrice, barcode, internalCode } = validated;

    const updatePayload: Record<string, any> = {
      name: formData.name.trim(),
      price: soldByWeight ? pricePerKg || finalPrice : finalPrice,
      description: formData.description.trim() || null,
      image_url: formData.image_url.trim() || null,
      metadata: { ...(formData.metadata || {}), internal_code: internalCode || undefined },
      is_available: formData.is_available !== false,
      sold_by_weight: soldByWeight,
      price_per_kg: soldByWeight ? pricePerKg : null,
      promo_active: promoPrice !== null,
      promo_price: promoPrice,
      barcode,
      internal_code: internalCode,
      // Seção vinda do seletor do painel de edição (quando presente).
      ...(targetSectionId !== undefined ? { section_id: targetSectionId } : {}),
    };
    let { error } = await supabase
      .from("products").update(updatePayload as any).eq("id", id);
    if (error && isMissingBarcodeColumnError(error)) {
      delete updatePayload.barcode;
      delete updatePayload.internal_code;
      ({ error } = await supabase
        .from("products").update(updatePayload as any).eq("id", id));
      if (!error && barcode) {
        toast.warning("Produto salvo, mas o código de barras ainda não está liberado no banco.");
      }
    }
    if (error) {
      toast.error(
        isDuplicateBarcodeError(error)
          ? "Esse código de barras já está em outro produto desta loja."
          : "Erro ao atualizar",
      );
      return;
    }
    // Controle de estoque: atualiza toggle e mínimo
    const meta = formData.metadata as any;
    try {
      await supabase.rpc("stock_toggle_tracking" as any, {
        _product_id: id,
        _track: !!meta?.track_stock,
      });
      if (soldByWeight) {
        await (supabase as any).rpc("stock_set_unit", {
          _product_id: id,
          _unit: "kg",
        });
      }
      if (meta?.track_stock && meta?.min_stock !== undefined) {
        await supabase.rpc("stock_set_min" as any, {
          _product_id: id,
          _min_quantity: Number(meta.min_stock) || 0,
        });
      }
    } catch {}
    if (Number(formData.cost_price || 0) > 0) {
      const { error: costError } = await (supabase.from("product_costs" as any) as any).upsert(
        { product_id: id, store_id: storeId, cost_price: Number(formData.cost_price) },
        { onConflict: "product_id" },
      );
      if (costError) toast.warning("Produto salvo, mas o custo ainda não está liberado no banco.");
    }
    toast.success("Produto atualizado!");
    setProductSheet(null);
    if (targetSectionId !== undefined) {
      queryClient.invalidateQueries({ queryKey: ["menu-sections", storeId] });
    }
    invalidateProducts();
  };

  const toggleProductAvailable = async (id: string, available: boolean) => {
    if (guardedBoutique) return guardedBlocked();
    const { error } = await supabase.from("products").update({ is_available: !available }).eq("id", id);
    if (error) {
      toast.error("Erro");
      return;
    }
    toast.success(available ? "Item pausado" : "Item reativado!");
    invalidateProducts();
  };

  const toggleProductOutOfStock = async (id: string, currentMeta: any) => {
    if (guardedBoutique) return guardedBlocked();
    const isOOS = !!currentMeta?.out_of_stock;
    const newMeta = { ...(currentMeta || {}), out_of_stock: !isOOS };
    const { error } = await supabase.from("products").update({ metadata: newMeta } as any).eq("id", id);
    if (error) {
      toast.error("Erro");
      return;
    }
    toast.success(isOOS ? "Produto disponível novamente!" : "Produto marcado como esgotado");
    invalidateProducts();
  };

  const duplicateProduct = async (product: any) => {
    if (guardedBoutique) return guardedBlocked();
    const { error } = await supabase.from("products").insert({
      store_id: storeId,
      section_id: product.section_id ?? null,
      name: `${product.name} (cópia)`,
      price: Number(product.price) || 0,
      description: product.description ?? null,
      image_url: product.image_url ?? null,
      metadata: (product as any).metadata ?? {},
      sold_by_weight: !!(product as any).sold_by_weight,
      price_per_kg: (product as any).price_per_kg ?? null,
      weight_unit: (product as any).weight_unit || "kg",
      is_available: false,
    } as any);
    if (error) {
      toast.error("Erro ao duplicar produto");
      return;
    }
    toast.success("Produto duplicado (pausado para revisar)");
    invalidateProducts();
  };

  const deleteProductConfirm = (id: string, name: string) => {
    if (guardedBoutique) return guardedBlocked();
    setConfirmState({
      title: "Excluir produto?",
      description: `"${name}" será removido permanentemente. Esta ação não pode ser desfeita.`,
      destructive: true,
      confirmText: "Excluir",
      onConfirm: async () => {
        const { error } = await supabase.from("products").delete().eq("id", id);
        if (error) {
          const isFk =
            (error as any)?.code === "23503" ||
            /foreign key|violates/i.test(error.message || "");
          if (isFk) {
            const current = (products || []).find((p: any) => p.id === id) as any;
            const newMeta = { ...(current?.metadata || {}), hidden: true };
            const { error: updErr } = await supabase
              .from("products")
              .update({ is_available: false, metadata: newMeta } as any)
              .eq("id", id);
            if (updErr) {
              toast.error(updErr.message || "Erro ao arquivar");
              return;
            }
            toast.success("Produto arquivado (tinha pedidos antigos)");
            setConfirmState(null);
            invalidateProducts();
            return;
          }
          toast.error(error.message || "Erro ao excluir");
          return;
        }
        toast.success("Produto excluído!");
        setConfirmState(null);
        invalidateProducts();
      },
    });
  };

  const moveProduct = async (productId: string, targetSectionId: string | null) => {
    const { error } = await supabase
      .from("products")
      .update({ section_id: targetSectionId } as any)
      .eq("id", productId);
    if (error) {
      toast.error("Erro ao mover produto");
      return;
    }
    toast.success("Produto movido!");
    invalidateProducts();
  };

  // ---------- Addon CRUD (per-product) — mantido igual ----------
  const linkAddonGroup = async (productId: string, addonGroupId: string) => {
    const { error } = await supabase
      .from("product_addon_groups")
      .insert({ product_id: productId, addon_group_id: addonGroupId } as any);
    if (error) {
      if (error.code === "23505") {
        toast.info("Grupo já vinculado");
        return;
      }
      toast.error("Erro ao vincular grupo");
      return;
    }
    toast.success("Grupo vinculado!");
    invalidateLinks();
  };
  const unlinkAddonGroup = async (productId: string, addonGroupId: string) => {
    const { error } = await supabase
      .from("product_addon_groups")
      .delete()
      .eq("product_id", productId)
      .eq("addon_group_id", addonGroupId);
    if (error) {
      toast.error("Erro ao desvincular");
      return;
    }
    toast.success("Grupo desvinculado!");
    invalidateLinks();
  };

  const [addonGroupForm, setAddonGroupForm] = useState({
    name: "",
    min_select: "0",
    max_select: "1",
  });
  const [addonItemForm, setAddonItemForm] = useState({ name: "", price: "0" });
  const [showAddonFormFor, setShowAddonFormFor] = useState<string | null>(null);
  const [showAddonItemForm, setShowAddonItemForm] = useState<string | null>(null);
  const [showLinkAddonFor, setShowLinkAddonFor] = useState<string | null>(null);
  const [movingProductId, setMovingProductId] = useState<string | null>(null);

  const addAddonGroup = async (productId: string) => {
    if (!addonGroupForm.name.trim()) return;
    const { error } = await supabase.from("addon_groups").insert({
      product_id: productId,
      name: addonGroupForm.name.trim(),
      min_select: parseInt(addonGroupForm.min_select),
      max_select: parseInt(addonGroupForm.max_select),
    } as any);
    if (error) {
      toast.error("Erro ao criar grupo");
      return;
    }
    toast.success("Grupo criado!");
    setAddonGroupForm({ name: "", min_select: "0", max_select: "1" });
    setShowAddonFormFor(null);
    invalidateAddons();
  };
  const deleteAddonGroup = async (id: string) => {
    const { error } = await supabase.from("addon_groups").delete().eq("id", id);
    if (error) {
      toast.error("Erro");
      return;
    }
    toast.success("Grupo excluído!");
    invalidateAddons();
  };
  const addAddonItem = async (groupId: string) => {
    if (!addonItemForm.name.trim()) return;
    const { error } = await supabase.from("addon_items").insert({
      group_id: groupId,
      name: addonItemForm.name.trim(),
      price: parseFloat(addonItemForm.price) || 0,
    } as any);
    if (error) {
      toast.error("Erro");
      return;
    }
    toast.success("Adicional criado!");
    setAddonItemForm({ name: "", price: "0" });
    setShowAddonItemForm(null);
    invalidateAddons();
  };
  const deleteAddonItem = async (id: string) => {
    const { error } = await supabase.from("addon_items").delete().eq("id", id);
    if (error) {
      toast.error("Erro");
      return;
    }
    toast.success("Adicional excluído!");
    invalidateAddons();
  };

  // ---------- Selection & bulk ----------
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const clearSelection = () => {
    setSelectedIds(new Set());
    setSelectionMode(false);
  };

  const bulkAvailable = async (available: boolean) => {
    if (guardedBoutique) return guardedBlocked();
    if (selectedIds.size === 0) return;
    setBulkBusy(true);
    const ids = Array.from(selectedIds);
    const { error } = await supabase.from("products").update({ is_available: available }).in("id", ids);
    setBulkBusy(false);
    if (error) {
      toast.error("Erro");
      return;
    }
    toast.success(`${ids.length} ${available ? "reativado" : "pausado"}${ids.length > 1 ? "s" : ""}!`);
    clearSelection();
    invalidateProducts();
  };

  const bulkOutOfStock = async (value: boolean) => {
    if (guardedBoutique) return guardedBlocked();
    if (selectedIds.size === 0) return;
    setBulkBusy(true);
    const ids = Array.from(selectedIds);
    const targets = (products || []).filter((p: any) => ids.includes(p.id));
    const results = await Promise.all(
      targets.map((p: any) =>
        supabase
          .from("products")
          .update({ metadata: { ...((p.metadata as any) || {}), out_of_stock: value } } as any)
          .eq("id", p.id)
      )
    );
    setBulkBusy(false);
    if (results.some((r) => r.error)) toast.error("Erro em alguns itens");
    else
      toast.success(
        `${ids.length} ${value ? "marcado" : "desmarcado"}${ids.length > 1 ? "s" : ""} como esgotado!`
      );
    clearSelection();
    invalidateProducts();
  };

  const bulkDeleteConfirm = () => {
    if (guardedBoutique) return guardedBlocked();
    if (selectedIds.size === 0) return;
    const n = selectedIds.size;
    setConfirmState({
      title: `Excluir ${n} produto${n > 1 ? "s" : ""}?`,
      description: "Esta ação não pode ser desfeita.",
      destructive: true,
      confirmText: "Excluir todos",
      onConfirm: async () => {
        setBulkBusy(true);
        const ids = Array.from(selectedIds);
        const { error } = await supabase.from("products").delete().in("id", ids);
        setBulkBusy(false);
        setConfirmState(null);
        if (error) {
          toast.error("Erro");
          return;
        }
        toast.success(`${ids.length} produto${ids.length > 1 ? "s" : ""} excluído${ids.length > 1 ? "s" : ""}!`);
        clearSelection();
        invalidateProducts();
      },
    });
  };

  const bulkMoveTo = async (sectionId: string | null) => {
    if (selectedIds.size === 0) return;
    setBulkBusy(true);
    const ids = Array.from(selectedIds);
    const { error } = await supabase
      .from("products")
      .update({ section_id: sectionId } as any)
      .in("id", ids);
    setBulkBusy(false);
    setMoveBulkOpen(false);
    if (error) {
      toast.error("Erro ao mover");
      return;
    }
    toast.success(`${ids.length} produto${ids.length > 1 ? "s" : ""} movido${ids.length > 1 ? "s" : ""}!`);
    clearSelection();
    invalidateProducts();
  };

  const bulkDuplicate = async () => {
    if (guardedBoutique) return guardedBlocked();
    if (selectedIds.size === 0) return;
    setBulkBusy(true);
    const ids = Array.from(selectedIds);
    const targets = (products || []).filter((p: any) => ids.includes(p.id));
    const rows = targets.map((p: any) => ({
      store_id: storeId,
      section_id: p.section_id ?? null,
      name: `${p.name} (cópia)`,
      price: Number(p.price) || 0,
      description: p.description ?? null,
      image_url: p.image_url ?? null,
      metadata: p.metadata ?? {},
      sold_by_weight: !!p.sold_by_weight,
      price_per_kg: p.price_per_kg ?? null,
      weight_unit: p.weight_unit || "kg",
      is_available: false,
    }));
    const { error } = await supabase.from("products").insert(rows as any);
    setBulkBusy(false);
    if (error) {
      toast.error("Erro ao duplicar");
      return;
    }
    toast.success(`${rows.length} produto${rows.length > 1 ? "s duplicados" : " duplicado"} (pausado)`);
    clearSelection();
    invalidateProducts();
  };

  // ---------- Copiar link público ----------
  const copyProductLink = async (product: any) => {
    const slug = storeSlug || storeId;
    const base = typeof window !== "undefined" ? window.location.origin : "https://www.itasuper.com.br";
    const url = `${base}/${slug}?p=${product.id}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copiado!");
    } catch {
      toast.error("Não foi possível copiar");
    }
  };

  // ---------- Reorder (drag & drop) ----------
  const reorderProducts = async (orderedIds: string[]) => {
    // Optimistic: reordena localmente já
    const previous = queryClient.getQueryData<any[]>(["store-products", storeId]);
    if (previous) {
      const byId = new Map(previous.map((p: any) => [p.id, p]));
      const reordered = orderedIds.map((id, i) => ({ ...byId.get(id), sort_order: i }));
      // Mantém itens fora da lista visível
      const kept = previous.filter((p: any) => !orderedIds.includes(p.id));
      queryClient.setQueryData(["store-products", storeId], [...reordered, ...kept]);
    }
    const results = await Promise.all(
      orderedIds.map((id, i) =>
        supabase.from("products").update({ sort_order: i } as any).eq("id", id)
      )
    );
    if (results.some((r) => r.error)) {
      toast.error("Erro ao reordenar");
      invalidateProducts();
    }
  };

  // ---------- Atalhos de teclado (desktop) ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const inField =
        !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || (t as any).isContentEditable);
      if (e.key === "Escape") {
        if (productSheet) setProductSheet(null);
        else if (sectionSheetOpen) setSectionSheetOpen(false);
        else if (importOpen) setImportOpen(false);
        else if (dailyMenuOpen) setDailyMenuOpen(false);
        else if (moveBulkOpen) setMoveBulkOpen(false);
        else if (selectedIds.size > 0) clearSelection();
        return;
      }
      if (inField) return;
      if (e.key === "/") {
        const input = document.querySelector<HTMLInputElement>('input[placeholder="Buscar produto..."]');
        if (input) { e.preventDefault(); input.focus(); }
      } else if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        openCreate();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [productSheet, sectionSheetOpen, importOpen, dailyMenuOpen, moveBulkOpen, selectedIds, activeSection]);

  // ---------- Section nav items ----------
  const sectionNavItems = useMemo(
    () =>
      (sections || []).map((s: any) => ({
        id: s.id as string,
        name: s.name,
        count: productCounts.get(s.id) || 0,
      })),
    [sections, productCounts]
  );

  const activeSectionName =
    activeSection === "all"
      ? guardedBoutique
        ? GUARDED_ALL_LABEL
        : "Todos os produtos"
      : activeSection === "none"
        ? (isPdvOnlyStore ? "Sem categoria" : "Sem seção")
        : (sections || []).find((s: any) => s.id === activeSection)?.name || "";

  // ---------- Handlers helpers ----------
  const openCreate = () => {
    if (guardedBoutique) return guardedBlocked();
    const sectionId =
      activeSection === "all" || activeSection === "none" ? null : (activeSection as string);
    setProductSheet({ mode: "create", sectionId });
  };

  const openFirstProduct = () => {
    if (guardedBoutique) return guardedBlocked();
    setProductSheet({ mode: "create", sectionId: null });
  };

  const openEdit = async (product: any) => {
    const sectionName =
      product.section_id ? (sections || []).find((s: any) => s.id === product.section_id)?.name || null : null;

    // Busca o estoque REAL atual (não o valor antigo do metadata)
    let realStock: any = null;
    try {
      const { data } = await supabase
        .from("product_stock")
        .select("quantity, min_quantity, track_stock")
        .eq("product_id", product.id)
        .single();
      realStock = data;
    } catch {}

    let costPrice = "";
    try {
      const { data: costRow } = await (supabase.from("product_costs" as any) as any)
        .select("cost_price").eq("product_id", product.id).maybeSingle();
      if (costRow?.cost_price != null) costPrice = Number(costRow.cost_price).toFixed(2);
    } catch {}
    setProductSheet({
      mode: "edit",
      id: product.id,
      sectionName,
      sectionId: product.section_id || null,
      initial: {
        name: product.name,
        // Produto por peso criado no PDV tem price=0 e o valor no
        // price_per_kg — o campo de preço abre com o preço do kg.
        price: (Number(product.price) > 0
          ? Number(product.price)
          : Number((product as any).price_per_kg ?? (product as any).metadata?.price_per_kg ?? 0)
        ).toFixed(2),
        description: product.description || "",
        image_url: product.image_url || "",
        promo_active: !!(product as any).promo_active,
        promo_price: (product as any).promo_price ? Number((product as any).promo_price).toFixed(2) : "",
        barcode: (product as any).barcode || "",
        internal_code: productInternalCode(product),
        is_available: (product as any).is_available !== false,
        cost_price: costPrice,
        metadata: {
          ...((product as any).metadata || {}),
          // Usa o estoque real, não o valor desatualizado do metadata
          track_stock: realStock?.track_stock ?? (product as any).metadata?.track_stock ?? false,
          current_stock: realStock ? Number(realStock.quantity) : undefined,
          min_stock: realStock ? Number(realStock.min_quantity) : (product as any).metadata?.min_stock,
          ...((product as any).sold_by_weight
            ? {
                sold_by_weight: true,
                price_per_kg: Number(
                  (product as any).price_per_kg ?? (product as any).metadata?.price_per_kg ?? 0
                ),
                weight_unit: (product as any).weight_unit || "kg",
              }
            : {}),
        },
      },
    });
  };

  const renderProductCard = (product: any) => (
    <div key={product.id} className="min-w-0">
      {guardedBoutique && (
        <span className="mb-1.5 inline-flex items-center rounded-full bg-primary px-2.5 py-1 text-[11px] font-black uppercase tracking-wide text-primary-foreground">
          Guardado · fora da venda boutique
        </span>
      )}
    <ProductCardReorg
      product={product}
      sections={sections || []}
      addonGroups={addonGroupsByProduct.get(product.id) || []}
      linkedGroups={
        (linksByProduct.get(product.id) || [])
          .map((gid) => storeAddonGroupsList.find((g) => g.id === gid))
          .filter(Boolean) as any[]
      }
      storeAddonGroups={storeAddonGroupsList}
      linkedGroupIds={linksByProduct.get(product.id) || []}
      selected={selectedIds.has(product.id)}
      onToggleSelect={() => {
        if (!selectionMode) setSelectionMode(true);
        toggleSelect(product.id);
      }}
      onLinkGroup={(gId) => linkAddonGroup(product.id, gId)}
      onUnlinkGroup={(gId) => unlinkAddonGroup(product.id, gId)}
      showLinkAddon={showLinkAddonFor === product.id}
      setShowLinkAddon={(v) => setShowLinkAddonFor(v ? product.id : null)}
      onToggleAvailable={() => toggleProductAvailable(product.id, product.is_available)}
      onToggleOutOfStock={() => toggleProductOutOfStock(product.id, (product as any).metadata)}
      onDelete={() => deleteProductConfirm(product.id, product.name)}
      onDuplicate={() => duplicateProduct(product)}
      onCopyLink={isPdvOnlyStore || (product as any)?.metadata?.pdv_only ? undefined : () => copyProductLink(product)}
      onEdit={() => openEdit(product)}
      onOpenRecipe={() => setRecipeProduct(product)}
      isEditing={false}
      onSaveEdit={() => {}}
      onCancelEdit={() => {}}
      showAddonForm={showAddonFormFor === product.id}
      setShowAddonForm={(v) => setShowAddonFormFor(v ? product.id : null)}
      addonGroupForm={addonGroupForm}
      setAddonGroupForm={setAddonGroupForm}
      onAddAddonGroup={() => addAddonGroup(product.id)}
      onDeleteAddonGroup={deleteAddonGroup}
      showAddonItemForm={showAddonItemForm}
      setShowAddonItemForm={setShowAddonItemForm}
      addonItemForm={addonItemForm}
      setAddonItemForm={setAddonItemForm}
      onAddAddonItem={addAddonItem}
      onDeleteAddonItem={deleteAddonItem}
      storeCategory={storeCategory}
      storeId={storeId}
      isMoving={movingProductId === product.id}
      storeCategories={storeCategories}
      onStartMove={() => setMovingProductId(movingProductId === product.id ? null : product.id)}
      onCancelMove={() => setMovingProductId(null)}
      onMoveProduct={(pid, sid) => {
        moveProduct(pid, sid);
        setMovingProductId(null);
      }}
    />
    </div>
  );

  // ---------- Loading state ----------
  if (loadingSections || (loadingProducts && !products)) {
    return (
      <div className="w-full space-y-3">
        <Skeleton className="h-10 w-full rounded-xl" />
        <div className={isPdvOnlyStore ? "grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-2 sm:gap-3" : "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3"}>
          {[...Array(6)].map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  // ---------- Empty state (no sections + no products) ----------
  const showFullEmpty = totalProducts === 0 && (sections?.length || 0) === 0;

  return (
    <div className="w-full pb-[calc(9rem+env(safe-area-inset-bottom))] lg:pb-0">
      <header className="mb-4 border-b border-border px-1 pb-4">
        <p className={adminTextRoles.caption}>{isPdvOnlyStore ? "Operação / Produtos" : "Operação / Cardápio"}</p>
        <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className={adminTextRoles.pageTitle}>{isPdvOnlyStore ? "Produtos" : "Cardápio"}</h2>
            <p className={cn(adminTextRoles.body, "mt-1 text-muted-foreground")}>Mantenha seus produtos organizados e prontos para vender.</p>
          </div>
          <p className={adminTextRoles.caption}>{guardedBoutique ? <span className="text-primary">{countedTotal} {countedTotal === 1 ? "simples guardado" : "simples guardados"} fora da venda · modelos com grade ficam em Modelos &amp; Grade</span> : <><span className="text-primary">{activeCount} ativos</span>{pausedCount > 0 ? ` · ${pausedCount} pausados` : ""} · {sections?.length || 0} {isPdvOnlyStore ? ((sections?.length || 0) === 1 ? "categoria" : "categorias") : ((sections?.length || 0) === 1 ? "seção" : "seções")}</>}</p>
        </div>
      </header>

      {/* Alternância Produtos × Fichas técnicas (ficha é de restaurante: some no Somente PDV) */}
      {!isPdvOnlyStore && (
      <div className="mb-4 flex gap-1 rounded-xl border border-border bg-card p-1">
        <button
          onClick={() => setCardapioView("produtos")}
          className={`flex-1 rounded-lg px-3 py-2 text-xs font-bold transition-colors ${
            cardapioView === "produtos" ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Produtos
        </button>
        <button
          onClick={() => setCardapioView("fichas")}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-colors ${
            cardapioView === "fichas" ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <ChefHat className="h-4 w-4" />
          Fichas técnicas
          {semFichaCount !== null && semFichaCount > 0 && (
            <span className="rounded-full bg-primary px-1.5 py-0.5 text-xs font-extrabold text-primary-foreground">
              {semFichaCount} sem ficha
            </span>
          )}
        </button>
      </div>
      )}

      {cardapioView === "fichas" && !isPdvOnlyStore ? (
        <RecipeManager
          products={products || []}
          recipesByProduct={recipesByProduct}
          onOpenRecipe={(p) => setRecipeProduct(p)}
        />
      ) : (
      <>

      {(outOfStockCount > 0 || countedUnsectioned.length > 0) && (
        <section className="mb-4 scroll-mt-28 rounded-2xl border border-border bg-card">
          <button onClick={() => setAttentionOpen((o) => !o)} className="flex w-full items-center gap-2 px-4 py-3 text-left" aria-expanded={attentionOpen}>
            <Package className="h-4 w-4 shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold text-foreground break-words">
                {attentionCount} produto{attentionCount === 1 ? "" : "s"} precisa{attentionCount === 1 ? "" : "m"} de atenção
              </span>
              <span className="block text-xs text-muted-foreground break-words">
                {outOfStockCount} esgotado{outOfStockCount === 1 ? "" : "s"} · {countedUnsectioned.length} {isPdvOnlyStore ? "sem categoria" : "sem seção"}
              </span>
            </span>
            <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", attentionOpen && "rotate-180")} />
          </button>
          {attentionOpen && (
            <div className="grid divide-y divide-border border-t border-border sm:grid-cols-2 sm:divide-x sm:divide-y-0">
              <button onClick={() => { setFilter("out_of_stock"); setActiveSection("all"); setAttentionOpen(false); }} className="flex items-center gap-2 px-4 py-3 text-left hover:bg-muted"><Package className="h-4 w-4 text-destructive" /><span className="text-xs text-muted-foreground"><strong className="text-foreground">{outOfStockCount}</strong> produto{outOfStockCount === 1 ? "" : "s"} esgotado{outOfStockCount === 1 ? "" : "s"}</span></button>
              <button onClick={() => { setFilter("all"); setActiveSection("none"); setAttentionOpen(false); }} className="flex items-center gap-2 px-4 py-3 text-left hover:bg-muted"><Package className="h-4 w-4 text-primary" /><span className="text-xs text-muted-foreground"><strong className="text-foreground">{countedUnsectioned.length}</strong> produto{countedUnsectioned.length === 1 ? "" : "s"} {isPdvOnlyStore ? "sem categoria" : "sem seção"}</span></button>
            </div>
          )}
        </section>
      )}

      {showFullEmpty ? (
        <EmptyState
          onCreateProduct={openFirstProduct}
          onCreateSection={() => setSectionSheetOpen(true)}
          onOpenImport={() => setImportOpen(true)}
          isPdvOnlyStore={isPdvOnlyStore}
          onOpenDailyMenu={storeCategory !== "adegas" && !isPdvOnlyStore ? () => setDailyMenuOpen(true) : undefined}
        />
      ) : (
        <div className="flex flex-col lg:flex-row gap-4">
          {/* Section nav */}
          <SectionNav
            items={sectionNavItems}
            activeId={activeSection}
            onSelect={setActiveSection}
            onManage={() => setSectionSheetOpen(true)}
            onNewSection={() => setSectionSheetOpen(true)}
            totalProducts={countedTotal}
            unsectionedCount={countedUnsectioned.length}
            allLabel={guardedBoutique ? GUARDED_ALL_LABEL : undefined}
            isPdvOnlyStore={isPdvOnlyStore}
          />

          {/* Main column */}
          <div className="flex-1 min-w-0 space-y-3">
            <MenuToolbarReorg
              search={search}
              onSearchChange={setSearch}
              filter={filter}
              onFilterChange={setFilter}
              filterCounts={filterCounts}
              allLabel={guardedBoutique ? GUARDED_FILTER_ALL_LABEL : undefined}
              selectionMode={selectionMode}
              onToggleSelectionMode={() => {
                if (selectionMode) clearSelection();
                else setSelectionMode(true);
              }}
              onNewProduct={openCreate}
              onOpenImport={() => setImportOpen(true)}
              onOpenDailyMenu={() => setDailyMenuOpen(true)}
              onOpenSectionManage={() => setSectionSheetOpen(true)}
              disableDailyMenu={storeCategory === "adegas" || isPdvOnlyStore}
              isPdvOnlyStore={isPdvOnlyStore}
            />

            {/* Section header */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-foreground truncate">
                  {activeSectionName}
                </h3>
                <p className="text-xs text-muted-foreground">
                  {visibleProducts.length}{" "}
                  {guardedBoutique
                    ? visibleProducts.length === 1
                      ? "simples guardado"
                      : "simples guardados"
                    : visibleProducts.length === 1
                      ? "produto"
                      : "produtos"}
                  {search && ` para "${search}"`}
                </p>
              </div>
              <ProductViewToggle mode={productView} onChange={setProductView} />
            </div>

            {/* Grid de produtos */}
            {guardedBoutique && guardedLoading ? (
              <div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card px-4 py-10 text-sm text-muted-foreground" role="status">
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
                Carregando produtos guardados…
              </div>
            ) : guardedBoutique && guardedError ? (
              <div className="space-y-3 rounded-2xl border border-border bg-card px-4 py-10 text-center" role="alert">
                <p className="text-sm font-bold text-foreground">Não foi possível carregar os guardados agora.</p>
                <p className="text-xs text-muted-foreground">Nada foi alterado e nenhum guardado entrou na venda. Confira a conexão e tente de novo.</p>
                <button type="button" onClick={() => refetchGuarded()} className="min-h-11 rounded-xl bg-primary px-5 text-sm font-extrabold text-primary-foreground">
                  Tentar de novo
                </button>
              </div>
            ) : guardedBoutique && visibleProducts.length === 0 && !search && filter === "all" ? (
              <div className="rounded-2xl border border-border bg-card px-4 py-10 text-center">
                <p className="text-sm font-bold text-foreground">Nenhum produto simples guardado.</p>
                <p className="mt-1 text-xs text-muted-foreground">Todos os produtos desta loja têm grade e vendem em Modelos &amp; Grade.</p>
              </div>
            ) : visibleProducts.length === 0 ? (
              <EmptySectionState
                hasSearch={!!search}
                onCreate={openCreate}
                filter={filter}
                onResetFilter={() => setFilter("all")}
                isPdvOnlyStore={isPdvOnlyStore}
              />
            ) : productView === "lista" ? (
              <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
                {visibleProducts.map((product: any) => {
                  const stock = stockByProduct.get(product.id);
                  const categoryName = (sections || []).find((s: any) => s.id === product.section_id)?.name
                    || (isPdvOnlyStore ? "Sem categoria" : "Sem seção");
                  return (
                    <li key={product.id}>
                      <button
                        type="button"
                        onClick={() => openEdit(product)}
                        className="flex min-h-14 w-full items-center gap-3 py-2 pl-3 pr-16 text-left transition-colors hover:bg-muted/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary lg:pr-3"
                      >
                        {product.image_url ? (
                          <img src={product.image_url} alt="" loading="lazy" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                        ) : (
                          <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-zinc-200 text-sm font-extrabold text-zinc-700">
                            {String(product.name || "?").charAt(0).toUpperCase()}
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="min-w-0 truncate text-sm font-bold text-foreground">{product.name}</span>
                            {guardedBoutique && (
                              <span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-primary-foreground">Guardado</span>
                            )}
                            {(product.metadata as any)?.pdv_only && (
                              <span className="shrink-0 rounded bg-primary px-1.5 py-0.5 text-[10px] font-bold uppercase text-primary-foreground">Somente PDV</span>
                            )}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {categoryName}
                            {stock?.track_stock
                              ? ` · Estoque: ${Number(stock.quantity)} ${product.sold_by_weight || product.metadata?.sold_by_weight ? "kg" : "un"}`
                              : ""}
                          </span>
                        </span>
                        <span className="shrink-0 text-sm font-black text-primary">
                          {product.sold_by_weight || product.metadata?.sold_by_weight
                            ? `${formatBRL(Number(product.price_per_kg ?? product.metadata?.price_per_kg ?? product.price))}/kg`
                            : formatBRL(Number(product.price))}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <SortableProductGrid
                items={visibleProducts}
                enabled={
                  !selectionMode &&
                  !search &&
                  filter === "all" &&
                  activeSection !== "all"
                }
                gridClassName={isPdvOnlyStore ? "grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-2 sm:gap-3" : undefined}
                onReorder={reorderProducts}
                renderItem={(p) =>
                  renderProductCard(
                    stockByProduct.get(p.id) ? { ...p, _stock: stockByProduct.get(p.id) } : p
                  )
                }
              />
            )}

            {/* Bulk action bar */}
            {selectedIds.size > 0 && (
              <BulkActionBar
                count={selectedIds.size}
                busy={bulkBusy}
                onPause={() => bulkAvailable(false)}
                onResume={() => bulkAvailable(true)}
                onOutOfStock={() => bulkOutOfStock(true)}
                onRestock={() => bulkOutOfStock(false)}
                onMove={() => setMoveBulkOpen(true)}
                onDuplicate={bulkDuplicate}
                onDelete={bulkDeleteConfirm}
                onClear={clearSelection}
              />
            )}

            {/* Bulk move picker */}
            {moveBulkOpen && (
              <div className="bg-card border border-border rounded-xl p-3 space-y-2">
                <p className="text-xs font-bold text-foreground">
                  Mover {selectedIds.size} produto{selectedIds.size > 1 ? "s" : ""} para:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    onClick={() => bulkMoveTo(null)}
                    className="text-xs bg-muted text-muted-foreground px-3 py-1.5 rounded-lg hover:bg-muted/80"
                  >
                    {isPdvOnlyStore ? "Sem categoria" : "Sem seção"}
                  </button>
                  {(sections || []).map((s: any) => (
                    <button
                      key={s.id}
                      onClick={() => bulkMoveTo(s.id)}
                      className="text-xs bg-primary/10 text-primary px-3 py-1.5 rounded-lg hover:bg-primary/20 font-medium"
                    >
                      {s.name}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => setMoveBulkOpen(false)}
                  className="text-xs text-muted-foreground hover:text-foreground"
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      </>
      )}

      {/* Mobile FAB */}
      {cardapioView === "produtos" && !guardedBoutique && !showFullEmpty && productSheet === null && selectedIds.size === 0 && (
        <button
          onClick={openCreate}
          className="lg:hidden fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-4 z-30 flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-all hover:bg-primary/90 active:scale-95"
          aria-label="Novo produto"
          title="Novo produto"
        >
          <Plus className="h-6 w-6" />
        </button>
      )}

      {/* Product sheet */}
      {productSheet && (
        <ProductSheetTeste
          open={true}
          onOpenChange={(v) => !v && setProductSheet(null)}
          mode={productSheet.mode}
          initial={productSheet.mode === "edit" ? productSheet.initial : productSheet.initialBarcode ? { name: "", price: "", description: "", image_url: "", metadata: {}, barcode: productSheet.initialBarcode } : undefined}
          sectionId={productSheet.sectionId}
          sectionName={productSheet.mode === "edit" ? productSheet.sectionName : undefined}
          sections={(sections || []).map((section: any) => ({ id: section.id, name: section.name }))}
          onSave={(data, targetSectionId) =>
            productSheet.mode === "create"
              ? addProduct(targetSectionId ?? productSheet.sectionId, data)
              : updateProduct(productSheet.id, data, targetSectionId)
          }
          storeCategory={storeCategory}
          storeId={storeId}
          storeCategories={storeCategories}
        />
      )}

      {/* Section manage sheet */}
      <SectionManageSheet
        open={sectionSheetOpen}
        onOpenChange={setSectionSheetOpen}
        sections={sections || []}
        productCounts={productCounts}
        onCreate={createSection}
        onRename={renameSection}
        onMove={moveSection}
        onDelete={deleteSectionConfirm}
        isPdvOnlyStore={isPdvOnlyStore}
      />

      {/* Import CSV sheet */}
      <Sheet open={importOpen} onOpenChange={setImportOpen}>
        <SheetContent side="right" className="w-full sm:max-w-lg overflow-y-auto p-0">
          <SheetHeader className="sticky top-0 z-20 bg-background border-b border-border px-3 py-3 flex-row items-center gap-2 space-y-0">
            <SheetClose className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg hover:bg-muted text-sm font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring">
              <ArrowLeft className="h-4 w-4" />
              Voltar
            </SheetClose>
            <SheetTitle className="text-base leading-tight truncate flex-1">{isPdvOnlyStore ? "Importar produtos" : "Importar cardápio"}</SheetTitle>
          </SheetHeader>
          <div className="p-5">
            <MenuImportCSV storeId={storeId} />
          </div>
        </SheetContent>
      </Sheet>

      {/* Daily menu sheet */}
      {storeCategory !== "adegas" && !isPdvOnlyStore && (
        <Sheet open={dailyMenuOpen} onOpenChange={setDailyMenuOpen}>
          <SheetContent side="right" className="w-full sm:max-w-lg overflow-y-auto p-0">
            <SheetHeader className="sticky top-0 z-20 bg-background border-b border-border px-3 py-3 flex-row items-center gap-2 space-y-0">
              <SheetClose className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg hover:bg-muted text-sm font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring">
                <ArrowLeft className="h-4 w-4" />
                Voltar
              </SheetClose>
              <SheetTitle className="text-base leading-tight truncate flex-1">Cardápio do dia</SheetTitle>
            </SheetHeader>
            <div className="p-5">
              <DailyMenuManager
                storeId={storeId}
                products={(products || []).filter((p: any) => !p?.metadata?.pdv_only)}
                onUpdate={invalidateProducts}
              />
            </div>
          </SheetContent>
        </Sheet>
      )}

      {/* Confirm dialog */}
      {confirmState && (
        <ConfirmDialog
          open={true}
          onOpenChange={(v) => !v && setConfirmState(null)}
          title={confirmState.title}
          description={confirmState.description}
          destructive={confirmState.destructive}
          confirmText={confirmState.confirmText}
          onConfirm={confirmState.onConfirm}
        />
      )}
      {/* Ficha técnica do produto */}
      {recipeProduct && (
        <ProductRecipe
          productId={recipeProduct.id}
          productName={recipeProduct.name}
          storeId={storeId}
          onClose={() => {
            setRecipeProduct(null);
            queryClient.invalidateQueries({ queryKey: ["store-recipes", storeId] });
          }}
        />
      )}
    </div>
  );
};

// ---------- Empty states ----------
const EmptyState = ({
  onCreateProduct,
  onCreateSection,
  onOpenImport,
  onOpenDailyMenu,
  isPdvOnlyStore,
}: {
  onCreateProduct: () => void;
  onCreateSection: () => void;
  onOpenImport: () => void;
  onOpenDailyMenu?: () => void;
  isPdvOnlyStore?: boolean;
}) => (
  <div className="bg-card border border-border rounded-2xl p-8 text-center max-w-lg mx-auto">
    <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-primary/10 flex items-center justify-center">
      <Sparkles className="h-6 w-6 text-primary" />
    </div>
    <h3 className="text-lg font-bold text-foreground">{isPdvOnlyStore ? "Vamos montar seus produtos?" : "Vamos montar seu cardápio"}</h3>
    <p className="text-sm text-muted-foreground mt-1">
      {isPdvOnlyStore
        ? "Comece pelo primeiro produto, crie uma categoria para organizar melhor ou importe seus produtos de um CSV."
        : "Comece pelo primeiro produto, crie uma seção para organizar melhor ou importe um cardápio de CSV."}
    </p>
    <div className="flex flex-col sm:flex-row gap-2 justify-center mt-5">
      <button
        onClick={onCreateProduct}
        className="bg-primary text-primary-foreground px-5 py-2.5 rounded-xl text-sm font-bold hover:bg-primary/90 transition-colors"
      >
        Adicionar primeiro produto
      </button>
      <button
        onClick={onCreateSection}
        className="bg-card border border-border text-foreground px-5 py-2.5 rounded-xl text-sm font-bold hover:bg-muted transition-colors"
      >
        {isPdvOnlyStore ? "Criar primeira categoria" : "Criar primeira seção"}
      </button>
      <button
        onClick={onOpenImport}
        className="bg-card border border-border text-foreground px-5 py-2.5 rounded-xl text-sm font-bold hover:bg-muted transition-colors"
      >
        Importar CSV
      </button>
      {onOpenDailyMenu && !guardedBoutique && (
        <button
          onClick={onOpenDailyMenu}
          className="bg-card border border-border text-foreground px-5 py-2.5 rounded-xl text-sm font-bold hover:bg-muted transition-colors"
        >
          Cardápio do dia
        </button>
      )}
    </div>
  </div>
);

const EmptySectionState = ({
  hasSearch,
  onCreate,
  filter,
  onResetFilter,
  isPdvOnlyStore,
}: {
  hasSearch: boolean;
  onCreate: () => void;
  filter: ProductFilter;
  onResetFilter: () => void;
  isPdvOnlyStore?: boolean;
}) => (
  <div className="bg-card border border-dashed border-border rounded-2xl p-8 text-center">
    <div className="w-12 h-12 mx-auto mb-3 rounded-2xl bg-muted flex items-center justify-center">
      <Package className="h-5 w-5 text-muted-foreground" />
    </div>
    {hasSearch ? (
      <p className="text-sm text-muted-foreground">Nenhum produto encontrado para a busca.</p>
    ) : filter !== "all" ? (
      <>
        <p className="text-sm text-muted-foreground">Nenhum produto com este filtro.</p>
        <button
          onClick={onResetFilter}
          className="mt-3 text-xs text-primary font-bold underline"
        >
          Limpar filtro
        </button>
      </>
    ) : (
      <>
        <p className="text-sm text-muted-foreground">{isPdvOnlyStore ? "Nenhum produto nesta categoria ainda." : "Nenhum produto nesta seção ainda."}</p>
        <button
          onClick={onCreate}
          className="mt-3 inline-flex items-center gap-1.5 bg-primary text-primary-foreground px-4 py-2 rounded-xl text-sm font-bold hover:bg-primary/90 transition-colors"
        >
          <Plus className="h-4 w-4" /> Adicionar primeiro produto
        </button>
      </>
    )}
  </div>
);

export default MenuBuilderReorg;