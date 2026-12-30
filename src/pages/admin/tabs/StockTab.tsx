// @ts-nocheck — tabelas/RPCs de estoque vivem no banco externo e não estão nos tipos gerados
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/utils";
import { Card, CardContent } from "@/components/ui/card";
import TabHeader from "@/components/TabHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import {
  Package,
  AlertTriangle,
  Plus,
  Minus,
  Search,
  History,
  PackageX,
  PackageCheck,
  Boxes,
  TrendingDown,
  CircleDollarSign,
  ArrowUpCircle,
  ArrowDownCircle,
  Info,
  X,
  CalendarClock
} from "lucide-react";
import { toast } from "sonner";
import BarcodeScanner from "@/components/BarcodeScanner";
import { ScanLine } from "lucide-react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { pdvErrorMessage } from "@/lib/pdvError";
import { matchesProductSearch } from "@/lib/barcode";
import { formatKg, stockAvailableKg } from "@/lib/pdvPesoEstoque";
import { PDV_FRESH_QUERY_OPTIONS, pdvFreshGateAll } from "@/lib/pdvFreshData";
import { PdvFreshSkeleton, PdvPendingSyncNotice, PdvUpdatingBadge } from "@/components/pdv/PdvFreshState";
import { calcStockValues } from "@/lib/pdvReconciliacao";
import { apparelColorDot, sortApparelVariants } from "@/pages/pdv/apparel/apparelVariant";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";
import { Shirt } from "lucide-react";
import { resolvePdvSegment, type PdvSegment } from "@/pages/pdv/state/pdvSegment";
import { managerPinRequired } from "@/pages/pdv/state/pdvManagerPinActions";
import {
  activeManagers,
  filterLowStockToCurrent,
  formatStockDelta,
  formatStockMovement,
  managerPinPlaceholder,
  newStockAdjustIdempotencyKey,
  partitionStockBySegment,
  partitionVariantsBySegment,
  validateVariantAdjust,
  type ManagerPinState,
} from "@/pages/pdv/state/stockSegment";
import {
  formatManagerSessionRemaining,
  managerSessionRemainingMs,
  useManagerSession,
} from "@/pages/pdv/managerSession";
import { usePdvOperator } from "@/hooks/usePdvOperator";
import { parseBRL } from "@/hooks/useBRLInput";
import {
  EXPIRY_WINDOWS,
  countStockAlerts,
  daysUntilExpiry,
  expiryBadgeLabel,
  formatExpiryDate,
  hasNoCost,
  isExpiring,
  isLowStock,
  type ExpiryWindow,
  type StockAlertFilter,
} from "@/pages/pdv/state/stockAlerts";

interface Props {
  storeId: string;
  isPdvOnlyStore?: boolean;
  /**
   * Segmento atual da loja (item 3): quem já resolveu (PDV) passa;
   * quem não passa (painel) deixa a aba ler a loja e resolver pela
   * mesma fonte única (resolvePdvSegment). Sem isso o Estoque
   * listava/somava produto de outro segmento.
   */
  segment?: PdvSegment;
  /** Operador ativo no terminal — autoria do ajuste (operator_id). */
  operatorId?: string | null;
  operatorName?: string | null;
}

interface StockItem {
  product_id: string;
  product_name: string;
  product_price: number;
  product_image: string | null;
  quantity: number;
  min_quantity: number;
  track_stock: boolean;
  unit: string;
  barcode?: string | null;
  internal_code?: string | null;
  is_ingredient?: boolean;
  // Item 3 (reteste): produto por peso mostra preço/kg e estoque em
  // kg, nunca somado como unidade.
  sold_by_weight?: boolean;
  price_per_kg?: number | null;
  section_id?: string | null;
  pdv_short_code?: string | null;
  // Item 3: tipo p/ filtro de segmento (coluna quando a migration
  // boutique final estiver aplicada; senão metadata/variantes).
  pdv_product_type?: string | null;
  metadata?: Record<string, unknown> | null;
  // Pacote P0 PR 1: validade simples do produto (a mais próxima).
  expiry_date?: string | null;
}

/** true quando a quantidade do item é peso (kg), não unidade. */
const isWeightItem = (item: StockItem) =>
  !!item.sold_by_weight || item.unit === "kg" || item.unit === "g";

/** Quantidade para exibição/total: peso sempre em kg (g converte). */
const displayQty = (item: StockItem): number => {
  if (item.sold_by_weight) {
    return stockAvailableKg({
      quantity: item.quantity,
      unit: item.unit,
      track_stock: true,
    }) ?? 0;
  }
  if (item.unit === "g") return Number(item.quantity || 0) / 1000;
  return Number(item.quantity || 0);
};

const displayUnit = (item: StockItem) =>
  isWeightItem(item) ? "kg" : item.unit === "un" ? "unidades" : item.unit;

const qtyLabel = (item: StockItem) =>
  isWeightItem(item)
    ? formatKg(displayQty(item))
    : `${displayQty(item)} ${displayUnit(item)}`;

const MOVEMENT_LABELS: Record<string, string> = {
  in: "Entrada",
  out: "Saída",
  adjust: "Ajuste",
  sale: "Venda",
  loss: "Perda",
  return: "Devolução",
};

export default function StockTab({ storeId, isPdvOnlyStore, segment: segmentProp, operatorId, operatorName }: Props) {
  const queryClient = useQueryClient();
  // Item 3 (limpeza 20/12): autoria do ajuste — prop de quem chama
  // ou, se o chamador não passar (painel), a sessão do operador do
  // terminal. Havendo sessão, a Auditoria nunca fica sem operador.
  const { operator: sessionOperator } = usePdvOperator(storeId);
  const actorOperatorId = operatorId ?? sessionOperator?.id ?? null;
  const actorOperatorName = operatorName ?? sessionOperator?.name ?? null;
  const [search, setSearch] = useState("");
  // Pacote P0 PR 1: filtro único de alertas (chips) + janela de
  // validade escolhida na tela, sem persistir.
  const [alertFilter, setAlertFilter] = useState<StockAlertFilter>("todos");
  const [expiryWindow, setExpiryWindow] = useState<ExpiryWindow>(7);
  const [expiryDialog, setExpiryDialog] = useState<StockItem | null>(null);
  const [expiryInput, setExpiryInput] = useState("");
  const [expiryPin, setExpiryPin] = useState("");
  const [expirySaving, setExpirySaving] = useState(false);
  const [costDialog, setCostDialog] = useState<StockItem | null>(null);
  const [costInput, setCostInput] = useState("");
  const [costPin, setCostPin] = useState("");
  const [costSaving, setCostSaving] = useState(false);

  // Dialogs
  const [activateDialog, setActivateDialog] = useState<StockItem | null>(null);
  const [hideHowItWorks, setHideHowItWorks] = useState(false);
  const [activateQty, setActivateQty] = useState("");
  const [activateMin, setActivateMin] = useState("");
  const [activateUnit, setActivateUnit] = useState("un");
  // Novo insumo (só estoque)
  const [insumoName, setInsumoName] = useState("");
  const [insumoQty, setInsumoQty] = useState("");
  const [insumoUnit, setInsumoUnit] = useState("kg");
  const [insumoMin, setInsumoMin] = useState("");
  const [adjustDialog, setAdjustDialog] = useState<StockItem | null>(null);
  const [adjustType, setAdjustType] = useState("in");
  const [adjustQty, setAdjustQty] = useState("");
  const [adjustReason, setAdjustReason] = useState("");
  const [historyProduct, setHistoryProduct] = useState<StockItem | null>(null);
  const [showScanner, setShowScanner] = useState(false);
  // Item 3 (boutique 20/12): ajuste de variante com PIN de gerente.
  const [variantAdjust, setVariantAdjust] = useState<any | null>(null);
  const [variantDelta, setVariantDelta] = useState("");
  const [variantReason, setVariantReason] = useState("");
  const [variantPin, setVariantPin] = useState("");
  const [variantMin, setVariantMin] = useState("");
  const [variantSaving, setVariantSaving] = useState(false);
  // Item 3: "atual" é o estoque do segmento; "guardados" é a aba
  // explícita somente leitura do outro segmento (fora dos totais).
  const [stockView, setStockView] = useState<"atual" | "guardados">("atual");
  // Item 4: gerente selecionado antes do PIN + chave do gesto.
  const [variantManagerId, setVariantManagerId] = useState<string | null>(null);
  const variantAdjustKeyRef = useRef<string | null>(null);
  const variantAdjustFingerprintRef = useRef<string>("");

  // Segmento atual: prop do PDV ou leitura da loja (painel), sempre
  // pela fonte única. A chave entra nas queries abaixo: trocar de
  // segmento invalida o cache e nunca pinta total do segmento velho.
  const storeSegmentQuery = useQuery({
    queryKey: ["stock-store-segment", storeId],
    // Sempre lê a loja: além do segmento (painel), as settings dizem
    // se ajustar estoque/validade/custo pede PIN nesta loja — sem
    // isso o PDV, que passa o segmento pronto, assumia o padrão.
    enabled: true,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("stores")
        .select("store_type, category, categories, settings")
        .eq("id", storeId)
        .single();
      if (error) throw error;
      return data as any;
    },
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const resolvedSegment = segmentProp
    ? resolvePdvSegment({
        store_type:
          segmentProp === "boutique"
            ? "apparel"
            : segmentProp === "lanches"
              ? "snack_bar"
              : segmentProp === "restaurante"
                ? "restaurant"
                : segmentProp === "pizzaria"
                  ? "pizzeria"
                  : "food",
        settings: { pdv_segment: segmentProp },
      })
    : storeSegmentQuery.data
      ? resolvePdvSegment(storeSegmentQuery.data)
      : null;
  const segment: PdvSegment | null = resolvedSegment?.segment ?? null;
  const isApparel = !!resolvedSegment?.isApparel;
  const segmentReady = segment !== null;
  // Aba do gerente: ajustar estoque pede PIN conforme a loja.
  const stockPinRequired = managerPinRequired(
    storeSegmentQuery.data?.settings,
    "ajustar_estoque",
  );

  // Sessão de gerente viva (navegação): o ajuste continua pedindo PIN
  // na hora, mas a tela diz quem liberou e quando expira — expiração
  // clara, sem fingir que a sessão autoriza o ajuste sozinha.
  const managerSession = useManagerSession(storeId, actorOperatorId);

  const itemsQuery = useQuery({
    queryKey: ["stock-list", storeId, segment],
    enabled: segmentReady,
    queryFn: async () => {
      // pdv_product_type só existe após a migration boutique final:
      // pré-migration o select erra e repete sem a coluna (tipo
      // derivado de metadata/variantes, igual à venda).
      const baseFields =
        "id, name, price, image_url, barcode, internal_code, metadata, sold_by_weight, price_per_kg, section_id, pdv_short_code";
      let productsRes: any = await supabase
        .from("products")
        .select(`${baseFields}, pdv_product_type, expiry_date` as any)
        .eq("store_id", storeId)
        .eq("is_available", true)
        .order("name");
      if (productsRes.error) {
        productsRes = await supabase
          .from("products")
          .select(baseFields as any)
          .eq("store_id", storeId)
          .eq("is_available", true)
          .order("name");
      }
      const products = productsRes.data;
      const { data: stocks } = await supabase
        .from("product_stock")
        .select("*")
        .eq("store_id", storeId);
      const stockMap = new Map((stocks || []).map((s: any) => [s.product_id, s]));
      return (products || []).map((p: any) => {
        const s = stockMap.get(p.id);
        return {
          product_id: p.id,
          product_name: p.name,
          // Preço efetivo: peso é R$/kg (nunca o price cru, que
          // nasceu 0 nos produtos criados pelo diálogo do PDV).
          product_price:
            p.sold_by_weight || p.metadata?.sold_by_weight
              ? Number(p.price_per_kg ?? p.metadata?.price_per_kg ?? p.price)
              : Number(p.price),
          product_image: p.image_url,
          quantity: s ? Number(s.quantity) : 0,
          min_quantity: s ? Number(s.min_quantity) : 0,
          track_stock: s ? s.track_stock : false,
          unit: s?.unit || (p.sold_by_weight || p.metadata?.sold_by_weight ? "kg" : "un"),
          barcode: p.barcode ?? null,
          internal_code: p.internal_code ?? p.metadata?.internal_code ?? null,
          sold_by_weight: !!(p.sold_by_weight ?? p.metadata?.sold_by_weight),
          price_per_kg:
            p.price_per_kg != null
              ? Number(p.price_per_kg)
              : p.metadata?.price_per_kg != null
                ? Number(p.metadata.price_per_kg)
                : null,
          section_id: p.section_id ?? null,
          pdv_short_code: p.pdv_short_code ?? null,
          pdv_product_type: p.pdv_product_type ?? null,
          metadata: p.metadata ?? null,
          expiry_date: p.expiry_date ?? null,
        } as StockItem;
      });
    },
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const items = itemsQuery.data ?? [];

  // Item 3 CRÍTICO (boutique 20/12): o Estoque só lia product_stock —
  // modelo boutique não tem linha lá (o saldo vive em
  // product_variants.stock_qty), então aparecia "Sem controle" com
  // a grade cheia. Variantes entram como controle próprio: saldo,
  // mínimo, alerta, valor e ajuste com PIN/Auditoria.
  const variantsQuery = useQuery({
    // Fonte única (item 6): mesma família de chave da grade de venda
    // (apparel-variants) + segmento — ajuste/venda invalidam os dois
    // lados e a troca de segmento nunca pinta saldo do segmento velho.
    queryKey: ["apparel-variants", storeId, segment, "estoque"],
    enabled: segmentReady,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("product_variants")
        .select(
          "id, product_id, size, color, sku, barcode, stock_qty, min_stock_qty, price_override, active, products!inner(name, price, store_id, pdv_product_type)",
        )
        .eq("products.store_id", storeId)
        .eq("active", true);
      if (error) {
        // Pré-migration (sem min_stock_qty/pdv_product_type): repete
        // com as colunas antigas em vez de derrubar o Estoque.
        const retry = await (supabase as any)
          .from("product_variants")
          .select(
            "id, product_id, size, color, sku, barcode, stock_qty, price_override, active, products!inner(name, price, store_id)",
          )
          .eq("products.store_id", storeId)
          .eq("active", true);
        if (retry.error) throw retry.error;
        return (retry.data || []) as any[];
      }
      return (data || []) as any[];
    },
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const variants = variantsQuery.data ?? [];
  const variantProductIds = new Set(variants.map((v: any) => v.product_id));
  const variantsByProduct = new Map<string, any[]>();
  variants.forEach((v: any) => {
    if (!variantsByProduct.has(v.product_id)) variantsByProduct.set(v.product_id, []);
    variantsByProduct.get(v.product_id)!.push(v);
  });
  // Ordem determinística tamanho→cor→SKU, igual à grade (item 5).
  variantsByProduct.forEach((list, pid) =>
    variantsByProduct.set(pid, sortApparelVariants(list)),
  );
  const variantMinQty = (v: any) => Number(v.min_stock_qty ?? 2);
  // Item 3: grade só é estoque atual em boutique; no segmento comum
  // ela é guardada (leitura) e fora de total/valor/alerta.
  const variantPartition = partitionVariantsBySegment(variants, isApparel);
  const currentVariants = variantPartition.current;
  const guardedVariants = variantPartition.guarded;
  const lowVariants = currentVariants.filter(
    (v: any) => Number(v.stock_qty || 0) <= variantMinQty(v),
  );
  const variantUnits = currentVariants.reduce(
    (sum: number, v: any) => sum + Number(v.stock_qty || 0),
    0,
  );
  const variantValue = currentVariants.reduce(
    (sum: number, v: any) =>
      sum +
      Number(v.stock_qty || 0) *
        Number(v.price_override ?? v.products?.price ?? 0),
    0,
  );
  const currentVariantsByProduct = new Map<string, any[]>();
  currentVariants.forEach((v: any) => {
    if (!currentVariantsByProduct.has(v.product_id))
      currentVariantsByProduct.set(v.product_id, []);
    currentVariantsByProduct.get(v.product_id)!.push(v);
  });
  currentVariantsByProduct.forEach((list, pid) =>
    currentVariantsByProduct.set(pid, sortApparelVariants(list)),
  );

  // Item 4: gerentes ATIVOS reais da loja (mesma RPC da lista de
  // operadores). O placeholder/select só afirmam o que esta lista
  // sustenta — havendo Gerente Teste, nunca "sem gerente cadastrado".
  const managersQuery = useQuery({
    queryKey: ["stock-managers", storeId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("pdv_list_operators" as any, {
        _store_id: storeId,
      } as any);
      if (error) throw error;
      return activeManagers((data as any[]) || []);
    },
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const managers = managersQuery.data ?? [];
  const managersState: ManagerPinState = managersQuery.isError
    ? "error"
    : managersQuery.isLoading || managersQuery.data === undefined
      ? "loading"
      : managers.length > 0
        ? "has_managers"
        : "no_managers";

  const openVariantAdjust = (v: any) => {
    setVariantAdjust(v);
    setVariantDelta("");
    setVariantReason("");
    setVariantPin("");
    setVariantManagerId(null);
    setVariantMin(String(variantMinQty(v)));
    // Chave do gesto nasce na abertura; retry/duplo clique reusa.
    variantAdjustKeyRef.current = newStockAdjustIdempotencyKey(v.id);
    variantAdjustFingerprintRef.current = "";
  };

  const saveVariantAdjust = async () => {
    if (!variantAdjust || variantSaving) return;
    const delta = Number(variantDelta);
    const validation = !stockPinRequired ? null : validateVariantAdjust({
      delta,
      reason: variantReason,
      managers,
      managerId: variantManagerId,
      pin: variantPin,
      managersState,
    });
    if (validation) {
      toast.error(validation);
      return;
    }
    // Conteúdo mudou depois de uma falha = gesto novo (chave nova);
    // mesmo conteúdo em retry = mesma chave (servidor não duplica).
    const fingerprint = [
      variantAdjust.id,
      delta,
      variantReason.trim(),
      variantManagerId || "",
      variantMin,
    ].join("|");
    if (
      variantAdjustFingerprintRef.current &&
      variantAdjustFingerprintRef.current !== fingerprint
    ) {
      variantAdjustKeyRef.current = newStockAdjustIdempotencyKey(variantAdjust.id);
    }
    variantAdjustFingerprintRef.current = fingerprint;
    const idempotencyKey =
      variantAdjustKeyRef.current ||
      newStockAdjustIdempotencyKey(variantAdjust.id);
    variantAdjustKeyRef.current = idempotencyKey;
    const beforeQty = Number(variantAdjust.stock_qty || 0);
    setVariantSaving(true);
    try {
      const { data, error } = await (supabase as any).rpc(
        "apparel_adjust_variant_stock",
        {
          _variant_id: variantAdjust.id,
          _delta: delta,
          _reason: variantReason.trim(),
          _manager_pin: stockPinRequired && managers.length > 0 ? variantPin : null,
          _min_stock_qty: variantMin === "" ? null : Number(variantMin),
          // Novos (migration estoque/segmento): gerente selecionado,
          // operador autor e idempotência do gesto. Pré-migration a
          // RPC antiga não conhece os parâmetros — o fallback abaixo
          // repete sem eles e avisa, sem fingir a trava nova.
          _manager_id: variantManagerId,
          _operator_id: actorOperatorId,
          _idempotency_key: idempotencyKey,
        },
      );
      if (error) {
        if (isMissingRpcError(error)) {
          const retry = await (supabase as any).rpc(
            "apparel_adjust_variant_stock",
            {
              _variant_id: variantAdjust.id,
              _delta: delta,
              _reason: variantReason.trim(),
              _manager_pin: stockPinRequired && managers.length > 0 ? variantPin : null,
              _min_stock_qty: variantMin === "" ? null : Number(variantMin),
            },
          );
          if (retry.error) throw retry.error;
          toast.success(
            `Estoque ajustado (${formatStockDelta(delta)}): ${variantAdjust.products?.name || "Modelo"} ${beforeQty} → ${retry.data?.stock_qty ?? "?"} peças. O registro com gerente/idempotência aguarda a atualização do banco.`,
          );
        } else {
          throw error;
        }
      } else {
        toast.success(
          `Estoque ajustado (${formatStockDelta(delta)}): ${variantAdjust.products?.name || "Modelo"} ${[variantAdjust.size, variantAdjust.color].filter(Boolean).join(" · ")} ${data?.before_qty ?? beforeQty} → ${data?.stock_qty ?? "?"} peças.`,
        );
      }
      setVariantAdjust(null);
      setVariantDelta("");
      setVariantReason("");
      setVariantPin("");
      setVariantMin("");
      setVariantManagerId(null);
      variantAdjustKeyRef.current = null;
      variantAdjustFingerprintRef.current = "";
      refresh();
      // Fonte única: grade da venda, Estoque e catálogo invalidam juntos.
      queryClient.invalidateQueries({ queryKey: ["apparel-variants", storeId] });
      queryClient.invalidateQueries({ queryKey: ["apparel-products", storeId] });
      queryClient.invalidateQueries({ queryKey: ["pdv-products", storeId] });
    } catch (e: any) {
      // PIN inválido não vaza detalhe: mensagem única do pdvError.
      setVariantPin("");
      toast.error(pdvErrorMessage(e, "Falha ao ajustar o estoque da variante."));
    } finally {
      setVariantSaving(false);
    }
  };

  // Insumos: itens só de estoque (metadata.is_ingredient) — não são
  // produtos do cardápio; são os ingredientes das fichas técnicas.
  const insumosQuery = useQuery({
    queryKey: ["stock-insumos", storeId, segment],
    enabled: segmentReady,
    queryFn: async () => {
      let prodsRes: any = await supabase
        .from("products")
        .select("id, name, price, image_url, barcode, internal_code, metadata, sold_by_weight, price_per_kg, section_id, pdv_short_code, expiry_date" as any)
        .eq("store_id", storeId)
        .order("name");
      if (prodsRes.error) {
        // Pré-migration (sem expiry_date): repete sem a coluna.
        prodsRes = await supabase
          .from("products")
          .select("id, name, price, image_url, barcode, internal_code, metadata, sold_by_weight, price_per_kg, section_id, pdv_short_code")
          .eq("store_id", storeId)
          .order("name");
      }
      const prods = prodsRes.data;
      const { data: stocks } = await supabase
        .from("product_stock")
        .select("*")
        .eq("store_id", storeId);
      const stockMap = new Map((stocks || []).map((s: any) => [s.product_id, s]));
      return ((prods || []) as any[])
        .filter((p) => p.metadata?.is_ingredient === true)
        .map((p) => {
          const s = stockMap.get(p.id);
          return {
            product_id: p.id,
            product_name: p.name,
            // Preço efetivo: peso é R$/kg (nunca o price cru, que
          // nasceu 0 nos produtos criados pelo diálogo do PDV).
          product_price:
            p.sold_by_weight || p.metadata?.sold_by_weight
              ? Number(p.price_per_kg ?? p.metadata?.price_per_kg ?? p.price)
              : Number(p.price),
            product_image: p.image_url,
            quantity: s ? Number(s.quantity) : 0,
            min_quantity: s ? Number(s.min_quantity) : 0,
            track_stock: s ? s.track_stock : false,
            unit: s?.unit || (p.sold_by_weight || p.metadata?.sold_by_weight ? "kg" : "un"),
            barcode: p.barcode ?? null,
            internal_code: p.internal_code ?? p.metadata?.internal_code ?? null,
          sold_by_weight: !!(p.sold_by_weight ?? p.metadata?.sold_by_weight),
          price_per_kg:
            p.price_per_kg != null
              ? Number(p.price_per_kg)
              : p.metadata?.price_per_kg != null
                ? Number(p.metadata.price_per_kg)
                : null,
          section_id: p.section_id ?? null,
          pdv_short_code: p.pdv_short_code ?? null,
            is_ingredient: true,
            expiry_date: p.expiry_date ?? null,
          } as StockItem;
        });
    },
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const insumos = insumosQuery.data ?? [];

  // Custos cadastrados (mesma fonte do lucro): valor em estoque a custo
  // sai daqui, rotulado separado do valor a preço de venda (item 5).
  const costsQuery = useQuery({
    queryKey: ["stock-costs", storeId, segment],
    enabled: segmentReady,
    queryFn: async () => {
      const { data, error } = await (supabase.from("product_costs" as any) as any)
        .select("product_id, cost_price")
        .eq("store_id", storeId);
      if (error) throw error;
      return new Map<string, number>(
        (data || []).map((c: any) => [c.product_id, Number(c.cost_price)]),
      );
    },
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const costMap = costsQuery.data;

  const lowStockQuery = useQuery({
    queryKey: ["low-stock", storeId, segment],
    enabled: segmentReady,
    queryFn: async () => {
      const { data } = await supabase.rpc("get_low_stock_products", {
        _store_id: storeId,
      });
      return data || [];
    },
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const lowStock = lowStockQuery.data ?? [];

  // Pacote P0 PR 1: vencendo/vencidos pela RPC (fonte nova, com
  // dono). A tela recorta ao segmento atual e compõe com a busca;
  // a derivação local por expiry_date é a mesma regra e cobre o
  // produto que a RPC ainda não conhece pré-migration.
  const expiringQuery = useQuery({
    queryKey: ["expiring-products", storeId, segment, expiryWindow],
    enabled: segmentReady,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc(
        "get_expiring_products",
        { _store_id: storeId, _days: expiryWindow },
      );
      if (error) throw error;
      return (data || []) as any[];
    },
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const expiringIds = new Set(
    (expiringQuery.data ?? []).map((r: any) => r.product_id),
  );

  const historyQuery = useQuery({
    queryKey: ["stock-history", historyProduct?.product_id],
    queryFn: async () => {
      if (!historyProduct) return [];
      const { data } = await supabase
        .from("product_stock_movements")
        .select("*")
        .eq("product_id", historyProduct.product_id)
        .order("created_at", { ascending: false })
        .limit(30);
      return data || [];
    },
    enabled: !!historyProduct,
    ...PDV_FRESH_QUERY_OPTIONS,
  });
  const history = historyQuery.data ?? [];

  // Abrir "ativar controle": produto por peso já nasce em kg.
  const openActivate = (item: StockItem) => {
    setActivateUnit(item.sold_by_weight ? "kg" : "un");
    setActivateDialog(item);
  };

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["apparel-variants", storeId] });
    queryClient.invalidateQueries({ queryKey: ["stock-list", storeId] });
    queryClient.invalidateQueries({ queryKey: ["stock-insumos", storeId] });
    queryClient.invalidateQueries({ queryKey: ["low-stock", storeId] });
    queryClient.invalidateQueries({ queryKey: ["stock-costs", storeId] });
    queryClient.invalidateQueries({ queryKey: ["expiring-products", storeId] });
    queryClient.invalidateQueries({ queryKey: ["stock-store-segment", storeId] });
  };

  // Troca de segmento: volta para o estoque atual e invalida tudo o
  // que soma — total/alerta do segmento anterior não sobrevive.
  const prevSegmentRef = useRef<PdvSegment | null>(null);
  useEffect(() => {
    if (!segment || prevSegmentRef.current === segment) {
      prevSegmentRef.current = segment;
      return;
    }
    const isFirstResolution = prevSegmentRef.current === null;
    prevSegmentRef.current = segment;
    if (isFirstResolution) return;
    setStockView("atual");
    setAlertFilter("todos");
    if (segment) {
      queryClient.invalidateQueries({ queryKey: ["stock-list", storeId] });
      queryClient.invalidateQueries({ queryKey: ["apparel-variants", storeId] });
      queryClient.invalidateQueries({ queryKey: ["low-stock", storeId] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segment, storeId]);

  // Ativar controle com estoque inicial
  const activateMutation = useMutation({
    mutationFn: async () => {
      if (!activateDialog) throw new Error("Erro interno");
      const qty = Number(activateQty) || 0;
      const min = Number(activateMin) || 0;

      const { error: e1 } = await supabase.rpc("stock_toggle_tracking", {
        _product_id: activateDialog.product_id,
        _track: true,
      });
      if (e1) throw e1;

      const { error: eUnit } = await (supabase as any).rpc("stock_set_unit", {
        _product_id: activateDialog.product_id,
        _unit: activateUnit,
      });
      if (eUnit) throw eUnit;

      if (qty > 0) {
        const { error: e2 } = await supabase.rpc("stock_adjust", {
          _product_id: activateDialog.product_id,
          _quantity: qty,
          _type: "in",
          _reason: "Estoque inicial",
        });
        if (e2) throw e2;
      }
      if (min > 0) {
        await supabase.rpc("stock_set_min", {
          _product_id: activateDialog.product_id,
          _min_quantity: min,
        });
      }
    },
    onSuccess: () => {
      toast.success("Controle de estoque ativado!");
      refresh();
      setActivateDialog(null);
      setActivateQty("");
      setActivateMin("");
      setActivateUnit("un");
    },
    onError: (e: any) => toast.error(pdvErrorMessage(e)),
  });

  const deactivateMutation = useMutation({
    mutationFn: async (item: StockItem) => {
      const { error } = await supabase.rpc("stock_toggle_tracking", {
        _product_id: item.product_id,
        _track: false,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Controle desativado");
      refresh();
    },
    onError: (e: any) => {
      toast.error(pdvErrorMessage(e, "Erro ao desativar controle"));
    },
  });

  const adjustMutation = useMutation({
    mutationFn: async () => {
      if (!adjustDialog || !adjustQty) throw new Error("Digite a quantidade");
      const { error } = await supabase.rpc("stock_adjust", {
        _product_id: adjustDialog.product_id,
        _quantity: Number(adjustQty),
        _type: adjustType,
        _reason: adjustReason || null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Estoque atualizado!");
      refresh();
      setAdjustDialog(null);
      setAdjustQty("");
      setAdjustReason("");
    },
    onError: (e: any) => toast.error(pdvErrorMessage(e)),
  });

  // Criar insumo: nasce como item só de estoque (metadata.is_ingredient,
  // is_available=false) — não aparece no cardápio, no PDV nem pra clientes.
  const createInsumoMutation = useMutation({
    mutationFn: async () => {
      const name = insumoName.trim();
      if (!name) throw new Error("Digite o nome do insumo");
      const { data: inserted, error } = await supabase
        .from("products")
        .insert({
          store_id: storeId,
          name,
          price: 0,
          is_available: false,
          metadata: { is_ingredient: true },
        } as any)
        .select("id")
        .single();
      if (error) throw error;
      const pid = (inserted as any).id;

      const { error: e1 } = await supabase.rpc("stock_toggle_tracking", {
        _product_id: pid,
        _track: true,
      });
      if (e1) throw e1;

      const { error: eUnit } = await (supabase as any).rpc("stock_set_unit", {
        _product_id: pid,
        _unit: insumoUnit,
      });
      if (eUnit) throw eUnit;

      const qty = Number(insumoQty) || 0;
      if (qty > 0) {
        const { error: e2 } = await supabase.rpc("stock_adjust", {
          _product_id: pid,
          _quantity: qty,
          _type: "in",
          _reason: "Estoque inicial",
        });
        if (e2) throw e2;
      }
      const min = Number(insumoMin) || 0;
      if (min > 0) {
        await supabase.rpc("stock_set_min", {
          _product_id: pid,
          _min_quantity: min,
        });
      }
    },
    onSuccess: () => {
      toast.success("Insumo adicionado!");
      refresh();
      setInsumoName("");
      setInsumoQty("");
      setInsumoMin("");
    },
    onError: (e: any) => toast.error(pdvErrorMessage(e)),
  });


  // Pacote P0 PR 1: ações diretas de validade e custo. PIN só
  // quando a configuração da loja pede para ajustar estoque e há
  // gerente ativo; o servidor reverifica e audita com identidades.
  const openExpiryDialog = (item: StockItem) => {
    setExpiryDialog(item);
    setExpiryInput(item.expiry_date ? String(item.expiry_date).slice(0, 10) : "");
    setExpiryPin("");
  };
  const saveExpiry = async (clear: boolean) => {
    if (!expiryDialog || expirySaving) return;
    if (!clear && !expiryInput) {
      toast.error("Escolha a data de validade ou toque em Sem validade.");
      return;
    }
    setExpirySaving(true);
    try {
      const { error } = await (supabase as any).rpc("pdv_set_product_expiry", {
        _product_id: expiryDialog.product_id,
        _expiry_date: clear ? null : expiryInput,
        _manager_pin: stockPinRequired && managers.length > 0 ? expiryPin : null,
        _operator_id: actorOperatorId,
      });
      if (error) throw error;
      toast.success(
        clear
          ? `Validade removida de ${expiryDialog.product_name}.`
          : `Validade de ${expiryDialog.product_name}: ${formatExpiryDate(expiryInput)}.`,
      );
      setExpiryDialog(null);
      setExpiryPin("");
      refresh();
    } catch (e: any) {
      setExpiryPin("");
      toast.error(pdvErrorMessage(e, "Falha ao salvar a validade."));
    } finally {
      setExpirySaving(false);
    }
  };
  const openCostDialog = (item: StockItem) => {
    setCostDialog(item);
    const current = costMap?.get(item.product_id);
    setCostInput(
      current != null
        ? current.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        : "",
    );
    setCostPin("");
  };
  const saveCost = async () => {
    if (!costDialog || costSaving) return;
    const value = parseBRL(costInput);
    if (!costInput.trim() || !(value >= 0)) {
      toast.error("Digite o custo do produto.");
      return;
    }
    setCostSaving(true);
    try {
      const { error } = await (supabase as any).rpc("pdv_set_product_cost", {
        _product_id: costDialog.product_id,
        _cost_price: value,
        _manager_pin: stockPinRequired && managers.length > 0 ? costPin : null,
        _operator_id: actorOperatorId,
      });
      if (error) throw error;
      toast.success(`Custo de ${costDialog.product_name}: ${formatBRL(value)}.`);
      setCostDialog(null);
      setCostPin("");
      refresh();
    } catch (e: any) {
      setCostPin("");
      toast.error(pdvErrorMessage(e, "Falha ao salvar o custo."));
    } finally {
      setCostSaving(false);
    }
  };

  // Busca por nome (parcial), código de barras (EAN) e código interno —
  // mesmo critério da venda e da lista de produtos.
  const matchesSearch = (item: StockItem) =>
    // Mesmo critério da venda e de Produtos (item 4, 19/12): nome, EAN
    // e código interno com/sem hífen, exato e parcial.
    matchesProductSearch(
      {
        id: item.product_id,
        name: item.product_name,
        barcode: item.barcode,
        internal_code: item.internal_code,
        pdv_short_code: item.pdv_short_code,
      },
      search,
    );

  // Item 3: partição única atual × guardado. Totais, valor, alertas
  // e busca do estoque atual usam SÓ `currentItems/currentInsumos/
  // currentVariants`; guardado só aparece na aba explícita, leitura.
  const itemPartition = partitionStockBySegment(items, isApparel, variantProductIds);
  const currentItems = itemPartition.current;
  const guardedItems = itemPartition.guarded;
  const insumoPartition = partitionStockBySegment(insumos, isApparel, variantProductIds);
  const currentInsumos = insumoPartition.current;
  const guardedInsumos = insumoPartition.guarded;
  // Modelo guardado é representado pelas variantes guardadas — não
  // conta/lista duas vezes (item + cada variante).
  const guardedCount =
    guardedItems.filter((i) => !variantProductIds.has(i.product_id)).length +
    guardedInsumos.length +
    guardedVariants.length;
  const currentProductIds = new Set([
    ...currentItems
      .filter((i) => !variantProductIds.has(i.product_id))
      .map((i) => i.product_id),
    ...currentInsumos.map((i) => i.product_id),
  ]);
  // Alerta recortado ao segmento atual (a RPC devolve a loja inteira).
  const lowStockCurrent = filterLowStockToCurrent(lowStock, currentProductIds);

  // Pacote P0 PR 1: derivação única dos alertas do segmento atual.
  const itemIsExpiring = (item: StockItem) =>
    isExpiring(item, expiryWindow) || expiringIds.has(item.product_id);
  const itemMatchesAlert = (item: StockItem) => {
    switch (alertFilter) {
      case "baixo":
        return isLowStock(item);
      case "vencendo":
        return itemIsExpiring(item);
      case "sem_custo":
        return hasNoCost(item, costMap);
      default:
        return true;
    }
  };
  const alertCounts = countStockAlerts(
    [...currentItems, ...currentInsumos],
    {
      windowDays: expiryWindow,
      costMap,
      // Baixo soma produto + variante boutique, como o KPI de hoje.
      lowOverride: lowStockCurrent.length + lowVariants.length,
    },
  );
  // Vencendo conta também o que só a RPC conhece, recortado ao
  // segmento atual (produto guardado não entra no alerta).
  const expiringCount = new Set([
    ...[...currentItems, ...currentInsumos]
      .filter((i) => isExpiring(i, expiryWindow))
      .map((i) => i.product_id),
    ...[...expiringIds].filter((id) => currentProductIds.has(id)),
  ]).size;

  // Selos e ações diretas de validade/custo, iguais nas listas de
  // controlados, sem controle e insumos.
  const renderAlertBadges = (item: StockItem) => {
    const days = daysUntilExpiry(item.expiry_date);
    const showExpiry = days !== null && days <= expiryWindow;
    const noCost = hasNoCost(item, costMap);
    if (!showExpiry && !noCost && !item.expiry_date) return null;
    return (
      <div className="mt-1 flex flex-wrap gap-1">
        {showExpiry && days !== null && (
          <Badge className={days < 0 ? "bg-red-600 text-white font-bold" : "bg-primary text-primary-foreground font-bold"}>
            {expiryBadgeLabel(days)}
            {item.expiry_date ? ` · ${formatExpiryDate(item.expiry_date)}` : ""}
          </Badge>
        )}
        {!showExpiry && item.expiry_date && (
          <Badge variant="secondary" className="font-bold">
            Validade {formatExpiryDate(item.expiry_date)}
          </Badge>
        )}
        {noCost && (
          <Badge variant="outline" className="border-primary font-bold text-primary">
            Sem custo
          </Badge>
        )}
      </div>
    );
  };
  const renderAlertActions = (item: StockItem, withCost = true) => (
    <div className="mt-2 flex flex-wrap gap-1">
      <Button
        size="sm"
        variant="outline"
        className="min-h-11 font-bold"
        onClick={() => openExpiryDialog(item)}
      >
        <CalendarClock className="h-4 w-4 mr-1" /> Validade
      </Button>
      {withCost && (
        <Button
          size="sm"
          variant="outline"
          className="min-h-11 font-bold"
          onClick={() => openCostDialog(item)}
        >
          <CircleDollarSign className="h-4 w-4 mr-1" /> Custo
        </Button>
      )}
    </div>
  );

  const filtered = currentItems.filter((item) => {
    // Modelo com variante aparece na seção de variantes, nunca em
    // "Sem controle" nem duplicado na lista comum. Nos filtros de
    // validade/sem custo ele entra na lista comum, porque a ação
    // direta (validade/custo) é do produto, não da variante.
    if (
      variantProductIds.has(item.product_id) &&
      alertFilter !== "vencendo" &&
      alertFilter !== "sem_custo"
    )
      return false;
    if (!matchesSearch(item)) return false;
    return itemMatchesAlert(item);
  });
  // Busca na aba Guardados respeita o recorte guardado (nunca mistura).
  const guardedFiltered = [...guardedItems, ...guardedInsumos]
    .filter((i) => !variantProductIds.has(i.product_id))
    .filter(matchesSearch);
  const guardedVariantsFiltered = guardedVariants.filter((v: any) => {
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return [v.products?.name, v.size, v.color, v.sku, v.barcode]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  const trackedItems = currentItems.filter(
    (i) => i.track_stock && !variantProductIds.has(i.product_id),
  );
  const notTracked = currentItems.filter(
    (i) => !i.track_stock && !variantProductIds.has(i.product_id),
  );
  const trackedInsumos = currentInsumos.filter((i) => i.track_stock);
  const insumosFiltrados = currentInsumos.filter(
    (i) => matchesSearch(i) && itemMatchesAlert(i),
  );

  // KPIs do estoque (produtos controlados + insumos)
  const allTracked = [...trackedItems, ...trackedInsumos];
  // Totais separados (item 3): unidade nunca soma com kg.
  const totalUnits =
    allTracked
      .filter((i) => !isWeightItem(i))
      .reduce((sum, i) => sum + displayQty(i), 0) + variantUnits;
  const totalKg = allTracked
    .filter((i) => isWeightItem(i))
    .reduce((sum, i) => sum + displayQty(i), 0);
  const outOfStock = allTracked.filter((i) => Number(i.quantity || 0) === 0).length;
  // Item 5: valor em estoque nas duas bases rotuladas — a preço de
  // venda e a custo — somando bruto e arredondando só no total
  // (calcStockValues), sem R$ 0,01 de arredondamento por produto.
  const stockValuesBase = calcStockValues(
    allTracked.map((i) => ({
      quantity: displayQty(i),
      salePrice: Number(i.product_price || 0),
      costPrice: costMap?.get(i.product_id) ?? null,
    })),
  );
  const stockValues = {
    ...stockValuesBase,
    saleValue: Math.round((stockValuesBase.saleValue + variantValue) * 100) / 100,
  };
  // Item 1 (19/12): estoque só pinta com dado desta abertura — abrir
  // logo depois de vender mostra skeleton, nunca a quantidade/valor de
  // antes da venda como se fosse atual.
  const fresh = pdvFreshGateAll([
    ...(segmentProp ? [] : [storeSegmentQuery]),
    itemsQuery, insumosQuery, lowStockQuery, costsQuery, variantsQuery, expiringQuery,
  ]);
  const isLoading = fresh.showSkeleton;
  if (isLoading) {
    return (
      <div className="space-y-4 p-4 w-full" aria-busy="true">
        <TabHeader title="Estoque" subtitle="Carregando quantidades atualizadas…" />
        <div className="grid grid-cols-2 gap-3">
          <PdvFreshSkeleton lines={2} label="Atualizando estoque…" />
          <PdvFreshSkeleton lines={2} label="Atualizando estoque…" />
        </div>
        <PdvFreshSkeleton lines={4} label="Atualizando estoque…" />
      </div>
    );
  }

  return (
    <div className="space-y-4 p-4 w-full">
      <TabHeader title="Estoque" subtitle={isPdvOnlyStore || isApparel ? "Quantidades dos produtos — a venda baixa daqui automaticamente" : "Quantidades dos produtos e insumos — a venda baixa daqui automaticamente"} />
      <PdvUpdatingBadge show={fresh.showUpdating} />
      <PdvPendingSyncNotice storeId={storeId} />
      {/* Item 3: estoque do segmento atual × guardados (leitura).
          Totais/alertas acima são sempre só do segmento atual. */}
      <div className="flex gap-2" role="tablist" aria-label="Estoque por segmento">
        <Button
          role="tab"
          aria-selected={stockView === "atual"}
          variant={stockView === "atual" ? "default" : "outline"}
          size="sm"
          className="min-h-11 font-bold"
          onClick={() => setStockView("atual")}
        >
          Estoque atual{segment ? ` · ${isApparel ? "Boutique/Roupas" : "segmento atual"}` : ""}
        </Button>
        <Button
          role="tab"
          aria-selected={stockView === "guardados"}
          variant={stockView === "guardados" ? "default" : "outline"}
          size="sm"
          className="min-h-11 font-bold"
          onClick={() => setStockView("guardados")}
        >
          Ver guardados ({guardedCount})
        </Button>
      </div>
      {stockView === "guardados" && (
        <p className="text-xs text-muted-foreground">
          Produtos de outro segmento, guardados: somente leitura, fora
          dos totais, do valor e dos alertas, e sem venda neste segmento.
          Para vender, troque o segmento da loja em Configurações.
        </p>
      )}
      {/* KPIs - resumo do estoque */}
      {(allTracked.length > 0 || currentVariants.length > 0) && (
        <div className="grid grid-cols-2 gap-3">
          <Card className="bg-white">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 mb-1">
                <div className="w-8 h-8 rounded-full bg-blue-100 flex items-center justify-center">
                  <PackageCheck className="h-4 w-4 text-blue-600" />
                </div>
                <span className="text-xs text-muted-foreground font-medium">Produtos controlados</span>
              </div>
              <p className="text-2xl font-bold">
                {allTracked.length + currentVariantsByProduct.size}
                {currentVariants.length > 0 && (
                  <span className="text-sm font-bold text-muted-foreground">
                    {" "}({currentVariants.length} variantes)
                  </span>
                )}
              </p>
            </CardContent>
          </Card>
          <Card className="bg-white">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 mb-1">
                <div className="w-8 h-8 rounded-full bg-green-100 flex items-center justify-center">
                  <Boxes className="h-4 w-4 text-green-600" />
                </div>
                <span className="text-xs text-muted-foreground font-medium">Em estoque (un × kg separados)</span>
              </div>
              <p className="text-2xl font-bold">
                {totalUnits} un
                {totalKg > 0 && (
                  <span className="text-base font-bold text-muted-foreground">
                    {" "}+ {formatKg(totalKg)}
                  </span>
                )}
              </p>
            </CardContent>
          </Card>
          <Card className="bg-white">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 mb-1">
                <div className="w-8 h-8 rounded-full bg-primary flex items-center justify-center">
                  <TrendingDown className="h-4 w-4 text-primary-foreground" />
                </div>
                <span className="text-xs text-muted-foreground font-medium">Estoque baixo</span>
              </div>
              <p className="text-2xl font-bold text-orange-600">{lowStockCurrent.length + lowVariants.length}</p>
            </CardContent>
          </Card>
          <Card className="bg-white">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 mb-1">
                <div className="w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center">
                  <CircleDollarSign className="h-4 w-4 text-emerald-600" />
                </div>
                <span className="text-xs text-muted-foreground font-medium">Valor em estoque (a preço de venda)</span>
              </div>
              <p className="text-2xl font-bold">{formatBRL(stockValues.saleValue)}</p>
              <p className="text-xs text-muted-foreground mt-1">
                {stockValues.costValue !== null
                  ? `A custo${stockValues.itemsWithoutCost > 0 ? " (parcial)" : ""}: ${formatBRL(stockValues.costValue)}${
                      stockValues.itemsWithoutCost > 0
                        ? ` · ${stockValues.itemsWithoutCost} produto(s) sem custo cadastrado`
                        : ""
                    }`
                  : costsQuery.isError
                    ? "A custo: não deu para ler os custos agora — o valor acima é a preço de venda, não é o que você pagou."
                    : "A custo: sem custo cadastrado nos produtos controlados"}
              </p>
            </CardContent>
          </Card>
        </div>
      )}
      {/* Como funciona - design claro (só mostra se não tem nenhum controle ativo, dispensável) */}
      {stockView === "atual" && trackedItems.length === 0 && lowStockCurrent.length === 0 && !hideHowItWorks && (
        <Card className="bg-white relative">
          <CardContent className="pt-4">
            <button
              onClick={() => setHideHowItWorks(true)}
              className="absolute top-2 right-2 w-7 h-7 rounded-full bg-muted flex items-center justify-center text-muted-foreground hover:bg-muted/80"
              aria-label="Fechar"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="flex gap-3">
              <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center shrink-0">
                <Info className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <p className="font-bold text-base mb-2">
                  Como funciona
                </p>
                <div className="space-y-2 text-sm">
                  <div className="flex items-start gap-2">
                    <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center shrink-0">1</span>
                    <span>Clique em <strong>"Ativar"</strong> no produto abaixo</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center shrink-0">2</span>
                    <span>Digite <strong>quantas unidades</strong> você tem (ou kg, no produto por peso)</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center shrink-0">3</span>
                    <span>Pronto! <strong>Baixa sozinho</strong> a cada venda</span>
                  </div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Pacote P0 PR 1: resumo de alertas com chips filtráveis.
          Branco + laranja sólido; compõe com a busca abaixo. */}
      {stockView === "atual" && (
        <Card className="bg-white">
          <CardContent className="p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex items-center gap-2 text-sm font-black">
                <CalendarClock className="h-4 w-4 text-primary" />
                Alertas
              </span>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por alerta">
                <Button
                  size="sm"
                  variant={alertFilter === "todos" ? "default" : "outline"}
                  className="min-h-11 font-bold"
                  aria-pressed={alertFilter === "todos"}
                  onClick={() => setAlertFilter("todos")}
                >
                  Todos ({alertCounts.todos})
                </Button>
                <Button
                  size="sm"
                  variant={alertFilter === "baixo" ? "default" : "outline"}
                  className="min-h-11 font-bold"
                  aria-pressed={alertFilter === "baixo"}
                  onClick={() => setAlertFilter("baixo")}
                >
                  Estoque baixo ({alertCounts.baixo})
                </Button>
                <Button
                  size="sm"
                  variant={alertFilter === "vencendo" ? "default" : "outline"}
                  className="min-h-11 font-bold"
                  aria-pressed={alertFilter === "vencendo"}
                  onClick={() => setAlertFilter("vencendo")}
                >
                  Vencendo ({expiringCount})
                </Button>
                <Button
                  size="sm"
                  variant={alertFilter === "sem_custo" ? "default" : "outline"}
                  className="min-h-11 font-bold"
                  aria-pressed={alertFilter === "sem_custo"}
                  onClick={() => setAlertFilter("sem_custo")}
                >
                  Sem custo ({alertCounts.semCusto})
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-muted-foreground">
                Avisar validade em até
              </span>
              <div className="flex gap-1" role="group" aria-label="Janela de validade">
                {EXPIRY_WINDOWS.map((w) => (
                  <Button
                    key={w}
                    size="sm"
                    variant={expiryWindow === w ? "default" : "outline"}
                    className="min-h-11 font-bold"
                    aria-pressed={expiryWindow === w}
                    onClick={() => setExpiryWindow(w)}
                  >
                    {w} dias
                  </Button>
                ))}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              A validade é a mais próxima do produto. Produto vencido
              só alerta aqui, não bloqueia a venda. Toque em Validade
              ou Custo no produto para cadastrar sem sair da lista.
              {costsQuery.isError
                ? " Os custos não carregaram agora, então o alerta de sem custo pode estar incompleto."
                : ""}
            </p>
          </CardContent>
        </Card>
      )}

      {/* Alerta estoque baixo - design claro */}
      {stockView === "atual" && lowStockCurrent.length > 0 && (
        <Card className="bg-white border-l-4 border-l-orange-500">
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-3">
              <div className="w-8 h-8 rounded-full bg-primary flex items-center justify-center">
                <AlertTriangle className="h-5 w-5 text-primary-foreground" />
              </div>
              <span className="font-bold text-base">
                {lowStockCurrent.length} produto{lowStockCurrent.length > 1 ? "s" : ""} precisando repor
              </span>
            </div>
            <div className="space-y-2">
              {lowStockCurrent.map((p: any) => {
                const item = currentItems.find((i) => i.product_id === p.product_id);
                return (
                  <div key={p.product_id} className="flex items-center gap-2 bg-white border border-border rounded-lg px-3 py-2">
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-sm truncate">{p.product_name}</p>
                      <span className={`font-bold text-xs px-2 py-0.5 rounded inline-block mt-1 ${Number(p.quantity) <= 0 ? "bg-red-600 text-white" : "bg-orange-500 text-white"}`}>
                        {Number(p.quantity) <= 0
                          ? "ESGOTADO"
                          : item
                            ? `só ${qtyLabel(item)}`
                            : `só ${p.quantity} un`}
                      </span>
                    </div>
                    <Button
                      size="sm"
                      className="bg-green-600 hover:bg-green-700 text-white font-bold shrink-0"
                      onClick={() => {
                        if (item) {
                          setAdjustDialog(item);
                        } else {
                          // Fallback: cria item temporário com dados do alerta
                          setAdjustDialog({
                            product_id: p.product_id,
                            product_name: p.product_name,
                            product_price: 0,
                            product_image: null,
                            quantity: Number(p.quantity),
                            min_quantity: Number(p.min_quantity),
                            track_stock: true,
                          });
                        }
                      }}
                    >
                      <Plus className="h-4 w-4 mr-1" /> Repor
                    </Button>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Busca + Scanner */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Buscar produto ou código..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <Button
          size="icon"
          variant="outline"
          onClick={() => setShowScanner(true)}
          title="Escanear código de barras"
        >
          <ScanLine className="h-5 w-5" />
        </Button>
      </div>
      {showScanner && (
        <BarcodeScanner
          onScan={(code) => {
            setShowScanner(false);
            setSearch(code);
            toast.success(`Código lido: ${code}`);
          }}
          onClose={() => setShowScanner(false)}
        />
      )}


      {/* Item 3: modelos boutique por variante — mesmo saldo da grade
          de venda (product_variants.stock_qty), com mínimo/alerta,
          valor e ajuste com PIN de gerente + Auditoria. */}
      {stockView === "atual" && currentVariants.length > 0 && (alertFilter === "todos" || alertFilter === "baixo") && (
        <div className="min-w-0">
          <h3 className="mb-2 flex items-center gap-2 text-sm font-black">
            <Shirt className="h-4 w-4 text-primary" />
            Modelos e variantes ({currentVariantsByProduct.size} modelos · {variantUnits} peças · {formatBRL(variantValue)})
          </h3>
          <div className="space-y-3">
            {[...currentVariantsByProduct.entries()]
              .filter(([productId, vars]) => {
                if (alertFilter === "baixo" && !vars.some((v: any) => Number(v.stock_qty || 0) <= variantMinQty(v))) return false;
                if (!search.trim()) return true;
                const q = search.trim().toLowerCase();
                return vars.some((v: any) =>
                  [v.products?.name, v.size, v.color, v.sku, v.barcode]
                    .filter(Boolean)
                    .join(" ")
                    .toLowerCase()
                    .includes(q),
                );
              })
              .map(([productId, vars]) => {
                const total = vars.reduce((sum: number, v: any) => sum + Number(v.stock_qty || 0), 0);
                const value = vars.reduce(
                  (sum: number, v: any) => sum + Number(v.stock_qty || 0) * Number(v.price_override ?? v.products?.price ?? 0),
                  0,
                );
                return (
                  <Card key={productId} className="bg-white">
                    <CardContent className="p-3 space-y-2 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="min-w-0 break-words text-sm font-black">{vars[0]?.products?.name || "Modelo"}</p>
                        <span className="rounded-full bg-primary px-2 py-0.5 text-xs font-extrabold text-primary-foreground">
                          {total} peças · {formatBRL(value)}
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {vars.map((v: any) => {
                          const qty = Number(v.stock_qty || 0);
                          const low = qty <= variantMinQty(v);
                          return (
                            <div key={v.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-2 py-1.5 min-w-0">
                              {v.color && (
                                <span
                                  aria-hidden
                                  className="inline-block h-3.5 w-3.5 shrink-0 rounded-full border border-border"
                                  style={{ backgroundColor: apparelColorDot(v.color) }}
                                />
                              )}
                              <span className="min-w-0 flex-1 break-words text-xs font-bold">
                                {[v.size, v.color].filter(Boolean).join(" · ") || "Variante"}
                                {v.sku ? ` · SKU ${v.sku}` : ""}
                              </span>
                              <span className={`rounded-full px-2 py-0.5 text-xs font-extrabold ${qty === 0 ? "bg-red-600 text-white" : low ? "bg-primary text-primary-foreground" : "bg-zinc-200 text-zinc-700"}`}>
                                {qty === 0 ? "ESGOTADO" : `${qty} peças${low ? " · repor" : ""}`}
                              </span>
                              <span className="text-xs text-muted-foreground">mín. {variantMinQty(v)}</span>
                              <Button
                                size="sm"
                                variant="outline"
                                className="shrink-0 font-bold"
                                onClick={() => openVariantAdjust(v)}
                              >
                                Ajustar
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
          </div>
        </div>
      )}

      {/* Produtos COM controle */}
      {stockView === "atual" && filtered.some((i) => i.track_stock) && (
        <div>
          <h3 className="font-semibold text-sm text-muted-foreground mb-2">
            ✅ Com controle de estoque ({filtered.filter((i) => i.track_stock).length})
          </h3>
          <div className="space-y-2">
            {filtered.filter((i) => i.track_stock).map((item) => {
              const isLow = item.quantity <= item.min_quantity;
              const isZero = item.quantity <= 0;
              return (
                <Card key={item.product_id} className={isZero ? "border-red-500 border-2" : isLow ? "border-orange-400 border-2" : ""}>
                  <CardContent className="p-3">
                    <div className="flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="font-medium truncate">{item.product_name}</p>
                        <div className="flex items-center gap-2 mt-2">
                          <span className={`text-3xl font-black px-3 py-1 rounded-lg ${isZero ? "bg-red-600 text-white" : isLow ? "bg-orange-500 text-white" : "bg-green-600 text-white"}`}>
                            {isWeightItem(item)
                              ? displayQty(item).toLocaleString("pt-BR", { maximumFractionDigits: 3 })
                              : item.quantity}
                          </span>
                          <span className="text-sm font-medium">{displayUnit(item)}</span>
                          {item.sold_by_weight && (
                            <span className="text-sm font-bold text-primary">
                              {formatBRL(item.product_price)}/kg
                            </span>
                          )}
                        </div>
                        <div className="mt-1">
                          {isZero && (
                            <Badge className="bg-red-600 text-white font-bold">ESGOTADO</Badge>
                          )}
                          {isLow && !isZero && (
                            <Badge className="bg-orange-500 text-white font-bold">⚠️ REPOR — mín: {item.min_quantity} {isWeightItem(item) ? "kg" : "un"}</Badge>
                          )}
                          {!isLow && !isZero && (
                            <Badge className="bg-green-600 text-white">Em estoque</Badge>
                          )}
                        </div>
                        {renderAlertBadges(item)}
                        {renderAlertActions(item)}
                      </div>
                      <div className="flex flex-col gap-1">
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={async () => {
                              await supabase.rpc("stock_adjust", {
                                _product_id: item.product_id,
                                _quantity: 1,
                                _type: "out",
                                _reason: "Saída manual",
                              });
                              refresh();
                            }}
                          >
                            <Minus className="h-4 w-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setAdjustDialog(item)}
                          >
                            <Plus className="h-4 w-4" /> Ajustar
                          </Button>
                        </div>
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-xs h-7"
                            onClick={() => setHistoryProduct(item)}
                          >
                            <History className="h-3 w-3 mr-1" /> Ver histórico
                          </Button>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      )}

      {/* Produtos SEM controle */}
      {stockView === "atual" && notTracked.length > 0 && filtered.some((i) => !i.track_stock) && (
        <div>
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-semibold text-sm text-muted-foreground">
              ⭕ Sem controle ({filtered.filter((i) => !i.track_stock).length})
            </h3>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (confirm(`Ativar controle de estoque para ${notTracked.length} produtos?\n\nVocê poderá ajustar as quantidades depois.`)) {
                  // Ativa todos de uma vez com quantidade 0 (linhas novas nascem com 0;
                  // linhas existentes mantêm o saldo). Uma chamada por item, via RPCs —
                  // o upsert direto falhava: não existe constraint única (product_id, store_id).
                  const activateOne = async (item: StockItem) => {
                    const { error: e1 } = await supabase.rpc("stock_toggle_tracking", {
                      _product_id: item.product_id,
                      _track: true,
                    });
                    if (e1) throw e1;
                    if (item.sold_by_weight) {
                      await (supabase as any).rpc("stock_set_unit", {
                        _product_id: item.product_id,
                        _unit: "kg",
                      });
                    }
                    const { error: e2 } = await supabase.rpc("stock_set_min", {
                      _product_id: item.product_id,
                      _min_quantity: 5,
                    });
                    if (e2) throw e2;
                  };
                  Promise.allSettled(notTracked.map(activateOne)).then((results) => {
                    const ok = results.filter((r) => r.status === "fulfilled").length;
                    const failed = results.length - ok;
                    refresh();
                    if (failed === 0) {
                      toast.success(`${ok} produtos com controle ativado! Ajuste as quantidades.`);
                    } else if (ok > 0) {
                      toast.error(`${ok} de ${results.length} produtos ativados. ${failed} falharam — tente de novo.`);
                    } else {
                      toast.error("Não foi possível ativar o controle. Tente de novo.");
                    }
                  });
                }
              }}
            >
              Ativar todos
            </Button>
          </div>
          <div className="space-y-2">
            {filtered.filter((i) => !i.track_stock).map((item) => (
              <Card key={item.product_id} className="opacity-75">
                <CardContent className="p-3">
                  <div className="flex items-center gap-3">
                    <Package className="h-8 w-8 text-muted-foreground shrink-0" />
                    <div className="flex-1 min-w-0">
                      <p className="font-medium truncate">{item.product_name}</p>
                      <p className="text-xs text-muted-foreground">
                        {item.sold_by_weight
                          ? `${formatBRL(item.product_price)}/kg`
                          : formatBRL(item.product_price)}
                        {item.pdv_short_code ? ` · Cód. ${item.pdv_short_code}` : ""}
                        {item.internal_code ? ` · Interno ${item.internal_code}` : ""}
                      </p>
                      {renderAlertBadges(item)}
                      {renderAlertActions(item)}
                    </div>
                    <Button size="sm" className="min-h-11 shrink-0" onClick={() => openActivate(item)}>
                      Ativar controle
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}

      {/* Insumos — só estoque (restaurante/ficha técnica: some no Somente PDV) */}
      {stockView === "atual" && !isPdvOnlyStore && !isApparel && (
      <div>
        <h3 className="font-semibold text-sm text-muted-foreground mb-1">
          Insumos — só estoque ({insumosFiltrados.length})
        </h3>
        <p className="text-xs text-muted-foreground mb-2">
          {isPdvOnlyStore ? "Arroz, feijão, óleo… não aparecem na loja online nem pra clientes." : "Arroz, feijão, óleo… não aparecem no cardápio nem pra clientes."} São os ingredientes das fichas técnicas. É dos insumos que a ficha técnica baixa o estoque a cada venda.
        </p>
        {insumosFiltrados.length > 0 && (
          <div className="space-y-2">
            {insumosFiltrados.map((item) => {
              if (!item.track_stock) {
                return (
                  <Card key={item.product_id} className="opacity-75">
                    <CardContent className="p-3">
                      <div className="flex items-center gap-3">
                        <Package className="h-8 w-8 text-muted-foreground shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="font-medium truncate">{item.product_name}</p>
                          <p className="text-xs text-muted-foreground">Insumo</p>
                          {renderAlertBadges(item)}
                          {renderAlertActions(item, false)}
                        </div>
                        <Button size="sm" className="min-h-11 shrink-0" onClick={() => openActivate(item)}>
                          Ativar controle
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              }
              const isLow = item.quantity <= item.min_quantity;
              const isZero = item.quantity <= 0;
              return (
                <Card key={item.product_id} className={isZero ? "border-red-500 border-2" : isLow ? "border-orange-400 border-2" : ""}>
                  <CardContent className="p-3">
                    <div className="flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="font-medium truncate">{item.product_name}</p>
                        <div className="flex items-center gap-2 mt-2">
                          <span className={`text-3xl font-black px-3 py-1 rounded-lg ${isZero ? "bg-red-600 text-white" : isLow ? "bg-orange-500 text-white" : "bg-green-600 text-white"}`}>
                            {isWeightItem(item)
                              ? displayQty(item).toLocaleString("pt-BR", { maximumFractionDigits: 3 })
                              : item.quantity}
                          </span>
                          <span className="text-sm font-medium">{displayUnit(item)}</span>
                          {item.sold_by_weight && (
                            <span className="text-sm font-bold text-primary">
                              {formatBRL(item.product_price)}/kg
                            </span>
                          )}
                        </div>
                        <div className="mt-1">
                          {isZero && (
                            <Badge className="bg-red-600 text-white font-bold">ESGOTADO</Badge>
                          )}
                          {isLow && !isZero && (
                            <Badge className="bg-orange-500 text-white font-bold">⚠️ REPOR — mín: {item.min_quantity} {isWeightItem(item) ? "kg" : "un"}</Badge>
                          )}
                          {!isLow && !isZero && (
                            <Badge className="bg-green-600 text-white">Em estoque</Badge>
                          )}
                        </div>
                        {renderAlertBadges(item)}
                        {renderAlertActions(item, false)}
                      </div>
                      <div className="flex flex-col gap-1">
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={async () => {
                              await supabase.rpc("stock_adjust", {
                                _product_id: item.product_id,
                                _quantity: 1,
                                _type: "out",
                                _reason: "Saída manual",
                              });
                              refresh();
                            }}
                          >
                            <Minus className="h-4 w-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setAdjustDialog(item)}
                          >
                            <Plus className="h-4 w-4" /> Ajustar
                          </Button>
                        </div>
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-xs h-7"
                            onClick={() => setHistoryProduct(item)}
                          >
                            <History className="h-3 w-3 mr-1" /> Ver histórico
                          </Button>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {/* Novo insumo */}
        <Card className="mt-3">
          <CardContent className="p-4 space-y-3">
            <p className="font-bold text-sm">Novo insumo</p>
            <div>
              <Label>Nome do insumo</Label>
              <Input
                placeholder="Ex: Arroz branco"
                value={insumoName}
                onChange={(e) => setInsumoName(e.target.value)}
              />
            </div>
            <div className="flex gap-2">
              <div className="flex-1">
                <Label>Quantidade atual</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Ex: 5"
                  value={insumoQty}
                  onChange={(e) => setInsumoQty(e.target.value)}
                />
              </div>
              <div className="w-24">
                <Label>Unidade</Label>
                <Select value={insumoUnit} onValueChange={setInsumoUnit}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="un">un</SelectItem>
                    <SelectItem value="kg">kg</SelectItem>
                    <SelectItem value="g">g</SelectItem>
                    <SelectItem value="L">L</SelectItem>
                    <SelectItem value="ml">ml</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex-1">
                <Label>Mínimo (opcional)</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Ex: 1"
                  value={insumoMin}
                  onChange={(e) => setInsumoMin(e.target.value)}
                />
              </div>
            </div>
            <Button
              className="w-full"
              onClick={() => createInsumoMutation.mutate()}
              disabled={!insumoName.trim() || createInsumoMutation.isPending}
            >
              <Plus className="h-4 w-4 mr-1" /> Adicionar insumo
            </Button>
          </CardContent>
        </Card>
      </div>
      )}

      {stockView === "atual" && filtered.length === 0 && currentVariants.length === 0 && !isLoading && (
        <div className="text-center py-8">
          <div className="w-14 h-14 rounded-2xl bg-muted/60 flex items-center justify-center mx-auto mb-3">
            <Package className="h-7 w-7 text-muted-foreground" />
          </div>
          <p className="font-semibold text-sm">
            {currentItems.length === 0 ? "Nenhum produto deste segmento" : "Nenhum produto encontrado"}
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            {currentItems.length === 0
              ? guardedCount > 0
                ? "Há produtos guardados de outro segmento — toque em Ver guardados."
                : isPdvOnlyStore || isApparel ? "Cadastre produtos para controlar o estoque" : "Cadastre produtos no cardápio para controlar o estoque"
              : "Tente buscar por outro nome ou código"}
          </p>
        </div>
      )}

      {/* Guardados: somente leitura — sem ajustar/ativar/vender. */}
      {stockView === "guardados" && (
        <div className="space-y-2">
          {guardedFiltered.map((item) => (
            <Card key={item.product_id} className="opacity-80">
              <CardContent className="p-3 flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <p className="font-medium truncate">{item.product_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {item.track_stock ? qtyLabel(item) : "Sem controle"} ·{" "}
                    {formatBRL(item.product_price)}
                  </p>
                </div>
                <Badge variant="secondary" className="shrink-0 font-bold">Guardado</Badge>
              </CardContent>
            </Card>
          ))}
          {guardedVariantsFiltered.map((v: any) => (
            <Card key={v.id} className="opacity-80">
              <CardContent className="p-3 flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <p className="font-medium truncate">
                    {v.products?.name || "Modelo"}{" "}
                    {[v.size, v.color].filter(Boolean).join(" · ")}
                    {v.sku ? ` · SKU ${v.sku}` : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {Number(v.stock_qty || 0)} peças
                  </p>
                </div>
                <Badge variant="secondary" className="shrink-0 font-bold">Guardado</Badge>
              </CardContent>
            </Card>
          ))}
          {guardedFiltered.length === 0 && guardedVariantsFiltered.length === 0 && (
            <p className="text-center text-sm text-muted-foreground py-8">
              Nenhum produto guardado{search.trim() ? " para esta busca" : ""}.
            </p>
          )}
        </div>
      )}

      {/* Dialog: Ativar controle */}
      <Dialog open={!!activateDialog} onOpenChange={() => setActivateDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ativar controle de estoque</DialogTitle>
            <DialogDescription>
              <strong>{activateDialog?.product_name}</strong>
              <br />
              {activateDialog?.sold_by_weight
                ? "Quantos kg você tem agora em estoque?"
                : "Quantas unidades você tem agora em estoque?"}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex gap-2">
              <div className="flex-1">
                <Label className="text-base">Quantidade atual</Label>
                <Input
                  type="number"
                  min="0"
                  value={activateQty}
                  onChange={(e) => setActivateQty(e.target.value)}
                  placeholder="Ex: 50"
                  className="text-lg h-12"
                  autoFocus
                />
              </div>
              <div className="w-28">
                <Label className="text-base">Unidade</Label>
                <Select value={activateUnit} onValueChange={setActivateUnit}>
                  <SelectTrigger className="text-lg h-12"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="un">un</SelectItem>
                    <SelectItem value="kg">kg</SelectItem>
                    <SelectItem value="g">g</SelectItem>
                    <SelectItem value="L">L</SelectItem>
                    <SelectItem value="ml">ml</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Avise-me quando chegar em (opcional)</Label>
              <Input
                type="number"
                min="0"
                value={activateMin}
                onChange={(e) => setActivateMin(e.target.value)}
                placeholder="Ex: 10"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Vamos te avisar quando o estoque ficar baixo
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setActivateDialog(null)}>
              Cancelar
            </Button>
            <Button
              onClick={() => activateMutation.mutate()}
              disabled={activateMutation.isPending}
            >
              Ativar controle
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Ajustar estoque */}
      <Dialog open={!!adjustDialog} onOpenChange={() => setAdjustDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ajustar: {adjustDialog?.product_name}</DialogTitle>
            <DialogDescription>
              Estoque atual:{" "}
              <strong>{adjustDialog ? qtyLabel(adjustDialog) : ""}</strong>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>O que aconteceu?</Label>
              <Select value={adjustType} onValueChange={setAdjustType}>
                <SelectTrigger className="h-12">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="in">📦 Chegou mercadoria (entrada)</SelectItem>
                  <SelectItem value="out">📤 Saiu do estoque (saída)</SelectItem>
                  <SelectItem value="loss">🗑️ Perdeu/estragou (perda)</SelectItem>
                  <SelectItem value="adjust">🔢 Corrigir (definir valor exato)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-base">Quantidade</Label>
              <Input
                type="number"
                min="0"
                value={adjustQty}
                onChange={(e) => setAdjustQty(e.target.value)}
                placeholder="Ex: 20"
                className="text-lg h-12"
              />
            </div>
            <div>
              <Label>Motivo (opcional)</Label>
              <Input
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                placeholder="Ex: compra do fornecedor"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdjustDialog(null)}>
              Cancelar
            </Button>
            <Button onClick={() => adjustMutation.mutate()}>
              Confirmar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Histórico */}
      <Dialog open={!!historyProduct} onOpenChange={() => setHistoryProduct(null)}>
        <DialogContent className="max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Histórico: {historyProduct?.product_name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            {history.map((m: any) => (
              <div key={m.id} className="flex items-center gap-3 p-2 border rounded-lg text-sm">
                <div className="flex-1">
                  <p className="font-medium">
                    {MOVEMENT_LABELS[m.type] || m.type}:{" "}
                    {formatStockMovement(
                      m,
                      historyProduct && isWeightItem(historyProduct) ? "kg" : "un",
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {m.reason || "—"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {format(new Date(m.created_at), "dd/MM HH:mm", { locale: ptBR })}
                  </p>
                </div>
              </div>
            ))}
            {history.length === 0 && (
              <p className="text-center text-muted-foreground py-4">
                Nenhuma movimentação ainda
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (historyProduct) deactivateMutation.mutate(historyProduct);
                setHistoryProduct(null);
              }}
            >
              Desativar controle deste produto
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>


      {/* Pacote P0 PR 1: validade simples do produto (a mais
          próxima). Vencido só alerta, não bloqueia a venda. */}
      <Dialog open={!!expiryDialog} onOpenChange={(v) => !v && setExpiryDialog(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Validade: {expiryDialog?.product_name}</DialogTitle>
            <DialogDescription>
              Informe a validade mais próxima deste produto. Quando
              estiver perto de vencer, ele aparece no alerta
              Vencendo. Produto vencido não bloqueia a venda.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block text-xs font-bold" htmlFor="stock-expiry-date">
              Data de validade
              <Input
                id="stock-expiry-date"
                type="date"
                value={expiryInput}
                onChange={(e) => setExpiryInput(e.target.value)}
                className="mt-1 min-h-11"
              />
            </label>
            {stockPinRequired && managers.length > 0 ? (
              <label className="block text-xs font-bold" htmlFor="stock-expiry-pin">
                PIN do gerente
                <Input
                  id="stock-expiry-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  value={expiryPin}
                  onChange={(e) => setExpiryPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                  placeholder="PIN do gerente que autoriza"
                  className="mt-1 min-h-11"
                  aria-label="PIN do gerente"
                />
              </label>
            ) : (
              <p className="text-xs text-muted-foreground">
                {stockPinRequired
                  ? "Sem gerente cadastrado nesta loja: quem está na conta da loja confirma sem PIN. Fica registrado na Auditoria."
                  : "A configuração da loja não pede PIN para ajustar estoque. Fica registrado na Auditoria."}
              </p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="ghost"
              onClick={() => saveExpiry(true)}
              disabled={expirySaving || !expiryDialog?.expiry_date}
            >
              Sem validade
            </Button>
            <Button variant="outline" onClick={() => setExpiryDialog(null)} disabled={expirySaving}>
              Cancelar
            </Button>
            <Button
              onClick={() => saveExpiry(false)}
              disabled={
                expirySaving ||
                !expiryInput ||
                (stockPinRequired && managers.length > 0 && expiryPin.length < 4)
              }
            >
              {expirySaving ? "Salvando…" : "Salvar validade"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Pacote P0 PR 1: custo direto da lista (alerta Sem custo).
          O custo nunca aparece para o cliente. */}
      <Dialog open={!!costDialog} onOpenChange={(v) => !v && setCostDialog(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Custo: {costDialog?.product_name}</DialogTitle>
            <DialogDescription>
              Quanto você paga por este produto. É daqui que saem o
              valor em estoque a custo e o lucro. O custo nunca
              aparece para o cliente.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block text-xs font-bold" htmlFor="stock-cost-value">
              Custo (R$)
              <Input
                id="stock-cost-value"
                type="text"
                inputMode="decimal"
                value={costInput}
                onChange={(e) => setCostInput(e.target.value)}
                placeholder="Ex.: 12,50"
                className="mt-1 min-h-11"
              />
            </label>
            {stockPinRequired && managers.length > 0 ? (
              <label className="block text-xs font-bold" htmlFor="stock-cost-pin">
                PIN do gerente
                <Input
                  id="stock-cost-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  value={costPin}
                  onChange={(e) => setCostPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                  placeholder="PIN do gerente que autoriza"
                  className="mt-1 min-h-11"
                  aria-label="PIN do gerente"
                />
              </label>
            ) : (
              <p className="text-xs text-muted-foreground">
                {stockPinRequired
                  ? "Sem gerente cadastrado nesta loja: quem está na conta da loja confirma sem PIN. Fica registrado na Auditoria."
                  : "A configuração da loja não pede PIN para ajustar estoque. Fica registrado na Auditoria."}
              </p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setCostDialog(null)} disabled={costSaving}>
              Cancelar
            </Button>
            <Button
              onClick={saveCost}
              disabled={
                costSaving ||
                !costInput.trim() ||
                (stockPinRequired && managers.length > 0 && costPin.length < 4)
              }
            >
              {costSaving ? "Salvando…" : "Salvar custo"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Ajuste de variante (itens 3/4): gerente real + PIN + motivo +
          antes/depois; ledger/Auditoria no servidor. */}
      <Dialog open={!!variantAdjust} onOpenChange={(v) => !v && setVariantAdjust(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Ajustar estoque da variante</DialogTitle>
            <DialogDescription>
              {variantAdjust
                ? `${variantAdjust.products?.name || "Modelo"} ${[variantAdjust.size, variantAdjust.color].filter(Boolean).join(" · ")}${variantAdjust.sku ? ` · SKU ${variantAdjust.sku}` : ""} — hoje ${variantAdjust.stock_qty} peças.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block text-xs font-bold">
              Ajuste (positivo entra, negativo sai)
              <Input
                type="number"
                inputMode="numeric"
                step="1"
                value={variantDelta}
                onChange={(e) => setVariantDelta(e.target.value)}
                placeholder="Ex.: 3 para repor, -1 para perda"
                className="mt-1"
                aria-label="Quantidade do ajuste em peças"
              />
            </label>
            {variantAdjust && variantDelta !== "" && Number.isFinite(Number(variantDelta)) && Number(variantDelta) !== 0 && (
              <p className="text-xs font-bold" aria-live="polite">
                {formatStockDelta(Number(variantDelta))}:{" "}
                {Number(variantAdjust.stock_qty || 0)} →{" "}
                {Number(variantAdjust.stock_qty || 0) + Number(variantDelta)} peças
                {Number(variantAdjust.stock_qty || 0) + Number(variantDelta) < 0
                  ? " — saldo não pode ficar negativo"
                  : ""}
              </p>
            )}
            <label className="block text-xs font-bold">
              Estoque mínimo (alerta)
              <Input
                type="number"
                inputMode="numeric"
                min="0"
                value={variantMin}
                onChange={(e) => setVariantMin(e.target.value)}
                className="mt-1"
              />
            </label>
            <label className="block text-xs font-bold">
              Motivo (obrigatório — vai para o histórico e a Auditoria)
              <Input
                value={variantReason}
                onChange={(e) => setVariantReason(e.target.value.slice(0, 200))}
                placeholder="Ex.: reposição da grade M"
                className="mt-1"
                aria-required="true"
              />
            </label>
            {managersState === "has_managers" && (
              <label className="block text-xs font-bold" htmlFor="stock-adjust-manager">
                Gerente que autoriza
                {/* Select NATIVO (item 4, limpeza 20/12): o Radix
                    abria a lista atrás do Dialog (SelectContent
                    z-50 < overlay z-[100]/conteúdo z-[110]) — no
                    toque parecia não abrir. O nativo abre no
                    clique/toque e no teclado, com o seletor do
                    aparelho no mobile e foco visível. */}
                <select
                  id="stock-adjust-manager"
                  value={variantManagerId || ""}
                  onChange={(e) => {
                    setVariantManagerId(e.target.value || null);
                    setVariantPin("");
                  }}
                  className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border bg-card px-2 py-2 text-sm font-normal focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  aria-label="Gerente que autoriza o ajuste"
                >
                  <option value="">Selecione o gerente</option>
                  {managers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {managersState === "no_managers" ? (
              <p className="text-xs text-muted-foreground">
                Sem gerente cadastrado nesta loja: quem está na conta da
                loja confirma sem PIN. O ajuste fica registrado no
                histórico e na Auditoria.
              </p>
            ) : (
              <label className="block text-xs font-bold" htmlFor="stock-adjust-manager-pin">
                PIN do gerente
                <Input
                  id="stock-adjust-manager-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  value={variantPin}
                  disabled={managersState !== "has_managers" || !variantManagerId}
                  onChange={(e) => setVariantPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                  placeholder={managerPinPlaceholder(managersState)}
                  className="mt-1 min-h-11"
                  aria-label="PIN do gerente"
                />
              </label>
            )}
            {managersState === "error" && (
              <p className="text-xs font-bold text-destructive" role="alert">
                Não deu para carregar os gerentes agora — ajuste bloqueado
                até tentar de novo.
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {actorOperatorName
                ? `Operador: ${actorOperatorName}. `
                : ""}
              {managerSession.valid && managerSession.session
                ? `Sessão de gerente de ${managerSession.session.authorizedByName} expira em ${formatManagerSessionRemaining(managerSessionRemainingMs(managerSession.session))} — o ajuste pede o PIN na hora mesmo com a sessão viva.`
                : "Sem sessão de gerente viva: o PIN é pedido neste ajuste."}
            </p>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setVariantAdjust(null)} disabled={variantSaving}>
              Cancelar
            </Button>
            <Button
              onClick={saveVariantAdjust}
              disabled={
                variantSaving ||
                managersState === "loading" ||
                managersState === "error" ||
                (managers.length > 0 && (!variantManagerId || variantPin.length < 4)) ||
                !variantReason.trim() ||
                !variantDelta ||
                Number(variantDelta) === 0
              }
            >
              {variantSaving ? "Salvando…" : "Salvar ajuste"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
