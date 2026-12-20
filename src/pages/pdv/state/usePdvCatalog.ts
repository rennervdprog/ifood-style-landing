// @ts-nocheck — tabelas/RPCs de estoque vivem no banco externo e não estão nos tipos gerados
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { MenuSection, Product } from "../types";
import { isMissingBarcodeColumnError, matchesProductSearch } from "@/lib/barcode";

/**
 * Cache local (localStorage) de seções + produtos por loja.
 * Serve para o PDV abrir imediatamente após um reload sem internet
 * (ou com rede lenta) usando o snapshot do último carregamento.
 * TTL de 24h — se ficar velho, é ignorado.
 */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** Fase 4 item 4.8 (F6-estática): TTLs das queries. */
const PRODUCTS_STALE_MS = 60_000;
const STOCK_STALE_MS = 30_000;
function cacheKey(kind: "products" | "sections", storeId: string) {
  return `pdv_catalog_v1:${kind}:${storeId}`;
}
function readCache<T>(kind: "products" | "sections", storeId?: string): T | undefined {
  if (!storeId) return undefined;
  try {
    const raw = localStorage.getItem(cacheKey(kind, storeId));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { at: number; data: T };
    if (Date.now() - parsed.at > CACHE_TTL_MS) return undefined;
    return parsed.data;
  } catch { return undefined; }
}
function writeCache<T>(kind: "products" | "sections", storeId: string, data: T) {
  try {
    localStorage.setItem(cacheKey(kind, storeId), JSON.stringify({ at: Date.now(), data }));
  } catch {}
}

/**
 * Carrega seções + produtos da loja e expõe utilitários de filtro/agrupamento.
 *
 * - `sections`: seções ativas, ordenadas.
 * - `products`: produtos disponíveis (cache 60s).
 * - `filtered`: aplica busca por nome OU filtro por seção (busca tem prioridade).
 * - `grouped`: produtos agrupados por nome de seção (chave string).
 */
export function usePdvCatalog(params: {
  storeId: string | undefined;
  search: string;
  activeSection: string | null;
}) {
  const { storeId, search, activeSection } = params;

  const { data: sections = [] } = useQuery({
    queryKey: ["pdv-sections", storeId],
    queryFn: async () => {
      const { data } = await supabase
        .from("menu_sections")
        .select("id, name, sort_order, pdv_color" as any)
        .eq("store_id", storeId)
        .order("sort_order");
      const list = ((data as any) || []) as MenuSection[];
      if (storeId) writeCache("sections", storeId, list);
      return list;
    },
    enabled: !!storeId,
    initialData: () => readCache<MenuSection[]>("sections", storeId),
    initialDataUpdatedAt: 0, // força refetch em background, mas mostra cache já
  });

  const { data: products = [], isLoading: prodLoading } = useQuery({
    queryKey: ["pdv-products", storeId],
    queryFn: async () => {
      const baseFields =
        "id, name, price, image_url, section_id, is_available, store_id, description, metadata, sold_by_weight, price_per_kg, weight_unit, pdv_short_code, pdv_sort_order, printer_target";
      // Paginação em blocos: sem range, o PostgREST trunca em 1000 e
      // mercado com catálogo grande perde produto em silêncio.
      const fetchProducts = async (fields: string) => {
        const pageSize = 1000;
        const all: any[] = [];
        for (let from = 0; ; from += pageSize) {
          const { data, error } = await supabase
            .from("products")
            .select(fields as any)
            .eq("store_id", storeId)
            .eq("is_available", true)
            .order("pdv_sort_order", { ascending: true, nullsFirst: false })
            .order("name")
            .range(from, from + pageSize - 1);
          if (error) return { data: null, error };
          all.push(...((data || []) as any[]));
          if (!data || data.length < pageSize) break;
        }
        return { data: all, error: null };
      };
      // `barcode` entra por migration própria: enquanto ela não for
      // aplicada no banco vivo, o select com a coluna erra inteiro —
      // nesse caso repete sem a coluna para a venda não ficar sem
      // catálogo (o bipe segue achando por código curto/id/nome).
      let { data, error } = await fetchProducts(`${baseFields}, barcode, internal_code`);
      if (error && isMissingBarcodeColumnError(error)) {
        // internal_code pode não existir ainda: tenta só com barcode,
        // depois sem nenhum dos dois (metadata.internal_code cobre).
        ({ data, error } = await fetchProducts(`${baseFields}, barcode`));
        if (error && isMissingBarcodeColumnError(error)) {
          ({ data, error } = await fetchProducts(baseFields));
        }
      }
      // Backwards-compat: alguns produtos só têm sold_by_weight/price_per_kg
      // armazenados em metadata. Normalizamos para os campos top-level.
      const list = ((data || []) as any[]).map((p) => ({
        ...p,
        sold_by_weight: !!(p.sold_by_weight ?? p.metadata?.sold_by_weight),
        price_per_kg:
          p.price_per_kg != null
            ? Number(p.price_per_kg)
            : p.metadata?.price_per_kg != null
              ? Number(p.metadata.price_per_kg)
              : null,
        weight_unit: p.weight_unit || p.metadata?.weight_unit || "kg",
      })) as Product[];
      if (storeId) writeCache("products", storeId, list);
      return list;
    },
    enabled: !!storeId,
    staleTime: PRODUCTS_STALE_MS,
    initialData: () => readCache<Product[]>("products", storeId),
    initialDataUpdatedAt: 0,
  });

  const sectionMap = useMemo(
    () => new Map(sections.map((s) => [s.id, s.name])),
    [sections],
  );

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    let list = q ? products.filter((p) => matchesProductSearch(p, search)) : products;
    if (activeSection && !q) list = list.filter((p) => p.section_id === activeSection);
    return list;
  }, [products, search, activeSection]);

  const grouped = useMemo(() => {
    const result: Record<string, Product[]> = {};
    filtered.forEach((p) => {
      const s = p.section_id ? sectionMap.get(p.section_id) || "Outros" : "Sem categoria";
      if (!result[s]) result[s] = [];
      result[s].push(p);
    });
    return result;
  }, [filtered, sectionMap]);

  // Item 3 (resíduos 23h): produtos da loja que TÊM adicionais,
  // carregados uma vez por carga do catálogo (2 queries — grupos
  // diretos + grupos vinculados, os mesmos dois caminhos de
  // fetchProductAddons). Antes, cada clique esperava essas 2 queries
  // só para saber se abria o modal. `null` = ainda não sabe (carga
  // em andamento ou busca falhou): o clique cai no fallback por
  // produto, com dedupe/fila (pdvAddAction). Conjunto vazio é
  // resposta válida: nenhum produto tem adicionais, clique direto.
  const { data: addonProductIds = null } = useQuery({
    queryKey: ["pdv-addon-products", storeId],
    queryFn: async (): Promise<Set<string> | null> => {
      const collect = async (table: string): Promise<string[] | null> => {
        const pageSize = 1000;
        const all: string[] = [];
        for (let from = 0; ; from += pageSize) {
          const { data, error } = await (supabase as any)
            .from(table)
            .select("product_id, products!inner(store_id)")
            .eq("products.store_id", storeId)
            .range(from, from + pageSize - 1);
          if (error) return null;
          const rows = (data || []) as any[];
          for (const row of rows) {
            if (row?.product_id) all.push(String(row.product_id));
          }
          if (rows.length < pageSize) break;
        }
        return all;
      };
      const [direct, linked] = await Promise.all([
        collect("addon_groups"),
        collect("product_addon_groups"),
      ]);
      // Qualquer falha volta a "não sabe": melhor o fallback por
      // clique do que adicionar sem o modal de adicional obrigatório.
      if (direct === null || linked === null) return null;
      return new Set([...direct, ...linked]);
    },
    enabled: !!storeId,
    staleTime: PRODUCTS_STALE_MS,
  });

  // Estoque dos produtos (para badges no catálogo)
  const { data: stockMap = new Map() } = useQuery({
    queryKey: ["pdv-stock", storeId],
    queryFn: async () => {
      const { data } = await supabase
        .from("product_stock")
        .select("product_id, quantity, min_quantity, track_stock, unit")
        .eq("store_id", storeId);
      return new Map((data || []).map((s: any) => [s.product_id, s]));
    },
    enabled: !!storeId,
    staleTime: STOCK_STALE_MS,
  });

  return {
    sections,
    products,
    prodLoading,
    sectionMap,
    filtered,
    grouped,
    stockMap,
    addonProductIds,
  };
}