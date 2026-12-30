/**
 * TELA 6 — PDV balcão no /admin-teste (cópia de PdvPage, só para o teste).
 * Toda a lógica, dados, cálculos, impressão, abertura/fechamento de caixa,
 * atalhos (F2/F3/F4), # Cód + Enter e fila offline (outbox) são os originais,
 * reutilizados sem alteração — só o que muda, via componentes Teste:
 * - carrinho: PdvCartSectionTeste (um primário, aviso do PIN antes, h-12 canônico);
 * - pagamento: PdvPaymentScreenTeste (tokens do produto, regras da divisão explícitas).
 * CARRINHO ÚNICO: o original renderizava o carrinho (e o pagamento) em dois
 * ramos — desktop e mobile — com a lista de props duplicada. Aqui a lista de
 * props vive uma única vez, em renderCartSectionTeste/renderPaymentScreenTeste,
 * e os dois ramos chamam o mesmo render. Nada de duplicação de lógica.
 * GATE DE ACESSO: não alterado — a rota /admin-teste/pdv usa o mesmo
 * PdvAccessLayout do /admin/pdv (ver limitação no relatório da Tela 6).
 */
import { useState, useMemo, useEffect, useCallback, useRef, lazy, Suspense } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useStorePlan } from "@/hooks/useStorePlan";
import TrialCountdownBanner, { trialBannerState } from "@/components/TrialCountdownBanner";
import { getPlanBillingDisplay } from "@/lib/planBillingDisplay";
import TrialExpiredGuard from "@/components/TrialExpiredGuard";
import { useStorePdvAccess, useAddonsFlag } from "@/hooks/useStorePdvAccess";
import PdvUpsellScreen from "@/components/pdv/PdvUpsellScreen";
import { toast } from "sonner";
import { formatBRL, addMoney, sumMoney, subtractMoney } from "@/lib/utils";
import { parseBRL, formatBRLDisplay } from "@/hooks/useBRLInput";
import { printPdvReceipt, printMovementReceipt, printZReport } from "@/lib/thermalPrint";
import {
  ArrowLeft, Search, Plus, Minus, Trash2,
  Banknote, CreditCard, Smartphone, Monitor,
  Loader2, CheckCircle2, X, Tag,
  ArrowDownCircle, ArrowUpCircle, Lock, Unlock,
  Receipt, ChevronDown, ChevronRight, RotateCcw,
  Layers, ShoppingCart, ChevronLeft, Calculator, Wallet,
  History, Printer, BarChart3, Split, EyeOff, Eye, Keyboard, BookOpen, LayoutGrid,
  Pizza, Scale, Bike, UtensilsCrossed, ScanLine,
} from "lucide-react";
import { PdvHistorico, PdvSessionsList } from "@/components/pdv/PdvHistorico";
import { getCanceledOrderIds } from "@/components/pdv/usePdvTurnoResumo";
import ProductDetailModal from "@/components/ProductDetailModal";
import type { CartAddon } from "@/contexts/CartContext";
import { fetchProductAddons } from "@/lib/productAddons";

// Builders compartilhados com o app cliente — lazy para não pesar no PDV.
const PizzaHalfHalfModal = lazy(() => import("@/components/PizzaHalfHalfModal"));
const PastelBuilderModal = lazy(() => import("@/components/PastelBuilderModal"));
// Item 6 (carregamento): abas pesadas fora do chunk inicial da venda —
// Relatorios/Mesas/Estoque/Financeiro/Auditoria/Operadores/Plano so
// baixam quando a aba abre. A tela de vender nao paga esse peso.
const lazyTab = (loader: () => Promise<{ default: any }>) => {
  const C = lazy(loader);
  return (props: any) => (
    <Suspense fallback={<div className="flex items-center justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>}>
      <C {...props} />
    </Suspense>
  );
};
const PdvRelatorios = lazyTab(() =>
  import("@/components/pdv/PdvRelatorios").then((m) => ({ default: m.PdvRelatorios })),
);
import { usePdvShortcuts } from "@/components/pdv/usePdvShortcuts";
import { usePdvBarcodeScanner } from "@/components/pdv/usePdvBarcodeScanner";
import BarcodeScanner from "@/components/BarcodeScanner";
import { PdvLinkBarcodeDialog } from "@/pages/pdv/components/PdvLinkBarcodeDialog";
import { findProductByScan } from "@/lib/barcode";
import { PdvSplitPayment, type SplitPayment } from "@/components/pdv/PdvSplitPayment";
import { PdvDenominationCount } from "@/components/pdv/PdvDenominationCount";
import PdvDeliveryAlerts from "@/components/pdv/PdvDeliveryAlerts";
import PdvEmptiesCustomerDialog from "@/components/PdvEmptiesCustomerDialog";
import EmptiesReturnDialog from "@/components/EmptiesReturnDialog";

// Refatoração Fase 1: módulos extraídos para src/pages/pdv/
import type {
  Product,
  MenuSection,
  CartItem,
  PdvSession,
  PdvScreen as Screen,
  PdvMobileStep as MobileStep,
  PdvTab as Tab,
  PdvCheckoutStep,
} from "@/pages/pdv/types";
import { PDV_METHODS, COLOR_MAP } from "@/pages/pdv/constants";
import { usePdvCatalog } from "@/pages/pdv/state/usePdvCatalog";
import { usePdvSession } from "@/pages/pdv/state/usePdvSession";
import { usePdvCart } from "@/pages/pdv/state/usePdvCart";
import { usePdvCheckout } from "@/pages/pdv/state/usePdvCheckout";

/** Fase 4 item 4.8 (F6-estática): defaults antes hardcoded no uso. */
const PDV_QUERY_STALE_MS = 5 * 60_000;
const PDV_STORES_STALE_MS = 60_000;
const PDV_MOVEMENTS_REFETCH_MS = 30_000;
const STOCK_DECREMENT_MAX_ATTEMPTS = 3;
const STOCK_DECREMENT_RETRY_BASE_MS = 500;
import { splitCartItemId } from "@/pages/pdv/splitCartItemId";
import { clearSaleWithUndo } from "@/pages/pdv/clearSaleWithUndo";
import { usePdvOutbox } from "@/pages/pdv/state/usePdvOutbox";
// Fase 2 item 2.2 (A2, F9): sangria/suprimento pela RPC pdv_record_movement.
import { recordMovement, movementKeyFor } from "@/pages/pdv/state/pdvMovement";
import {
  stashPendingReceipt,
  flushPendingReceipt,
} from "@/pages/pdv/state/pendingReceipt";
import { PdvCatalogSection } from "@/pages/pdv/components/PdvCatalogSection";
import { PdvQuickSearch } from "@/pages/pdv/components/PdvQuickSearch";
import { PdvPaymentScreenTeste } from "@/pages/pdv/components/PdvPaymentScreenTeste";
import { PdvSaleSuccessScreen } from "@/pages/pdv/components/PdvSaleSuccessScreen";
import ApparelCatalogGrid from "@/pages/pdv/apparel/ApparelCatalogGrid";
import ApparelCustomerPanel, { type ApparelCustomer, type ApparelCredit } from "@/pages/pdv/apparel/ApparelCustomerPanel";
import {
  fromCents as voucherFromCents,
  normalizeVoucherCode,
  toCents as voucherToCents,
  voucherBlockReason,
  voucherNeedsManagerPin,
  voucherPinLimitCents,
  voucherRedeemPlan,
  type VoucherInfo,
} from "@/pages/pdv/apparel/voucher";
import {
  pdvFromCents,
  pdvPaymentCalc,
  pdvToCents,
} from "@/pages/pdv/state/pdvPaymentCalc";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";
import SnackBarCombosBar from "@/pages/pdv/snackbar/SnackBarCombosBar";
import RestaurantDailyMenuBar from "@/pages/pdv/restaurant/RestaurantDailyMenuBar";
import { PdvCategoriesRail } from "@/pages/pdv/components/PdvCategoriesRail";
import { PdvCartSectionTeste } from "@/pages/pdv/components/PdvCartSectionTeste";
import { PdvReasonPicker } from "@/pages/pdv/components/PdvReasonPicker";
import {
  EMPTY_DISCOUNT_REASON,
  discountReasonAuditText,
  isDiscountReasonValid,
  type PdvDiscountReason,
} from "@/pages/pdv/state/pdvDiscountReason";
import { PdvNowCard } from "@/pages/pdv/components/PdvNowCard";
import { PdvFavoritesBar } from "@/pages/pdv/components/PdvFavoritesBar";
import { PdvAberturaScreen } from "@/pages/pdv/components/PdvAberturaScreen";
import { PdvOnboardingModal } from "@/pages/pdv/components/PdvOnboardingModal";
import { PdvImplantacaoChecklist } from "@/pages/pdv/components/PdvImplantacaoChecklist";
import {
  buildImplantacaoChecklist,
  claimOnboardingSeed,
  onboardingErrorMessage,
  parsePdvOnboarding,
  shouldShowImplantacaoChecklist,
  shouldShowPdvOnboarding,
  type PdvOnboardingState,
  type PdvOnboardingStepId,
} from "@/pages/pdv/onboarding";
import { PdvFechamentoScreen } from "@/pages/pdv/components/PdvFechamentoScreen";
import { PdvManagerTutorial } from "@/pages/pdv/components/PdvManagerTutorial";
import { managerPinRequired } from "@/pages/pdv/state/pdvManagerPinActions";
import { usePdvOperator, pdvOperatorExpiresAt } from "@/hooks/usePdvOperator";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { PdvMovementDialog } from "@/pages/pdv/components/PdvMovementDialog";
import { PdvDrawerLimitBanner } from "@/pages/pdv/components/PdvDrawerLimitBanner";
import { PdvDrawerReleaseDialog } from "@/pages/pdv/components/PdvDrawerReleaseDialog";
import {
  CASH_BLOCKED_MESSAGE,
  parseDrawerLimit,
  drawerLimitState,
  drawerCashBlocked,
  cashPortionOfSale,
  cashSaleBlocked,
  isManagerReleaseValid,
  resolveDrawerReleasedAt,
  recordDrawerEvent,
} from "@/pages/pdv/state/pdvDrawerLimit";
import { parseOpeningLimit } from "@/pages/pdv/state/pdvOpeningGuard";
import {
  MAX_CASH_RECEIVED,
  cashReceivedFooterReason,
  cashReceivedGuard,
  cashReceivedWarning,
  parseCashReceivedLimit,
} from "@/pages/pdv/state/pdvCashReceivedGuard";
import {
  createAddonFetchQueue,
  resolvePdvAddAction,
  type AddonFetchQueue,
} from "@/pages/pdv/state/pdvAddAction";
import { PdvWeightDialog } from "@/pages/pdv/components/PdvWeightDialog";
import { PdvCreateWeightProductDialog } from "@/pages/pdv/components/PdvCreateWeightProductDialog";
import PdvDeliveryManualDialog from "@/components/pdv/PdvDeliveryManualDialog";
import { PdvShortcutsDialog } from "@/pages/pdv/components/PdvShortcutsDialog";
import { PdvTopbar } from "@/pages/pdv/components/PdvTopbar";
import { PdvTabs } from "@/pages/pdv/components/PdvTabs";
import { PdvMobileBottomNav } from "@/pages/pdv/components/PdvMobileBottomNav";
const StockTab = lazyTab(() => import("@/pages/admin/tabs/StockTab"));
const PdvOperatorsManager = lazyTab(() =>
  import("@/pages/pdv/components/PdvOperatorsManager").then((m) => ({ default: m.PdvOperatorsManager })),
);
const PdvAuditReport = lazyTab(() =>
  import("@/pages/pdv/components/PdvAuditReport").then((m) => ({ default: m.PdvAuditReport })),
);
import { PdvManagerGate } from "@/pages/pdv/components/PdvManagerGate";
import { parseDiscountLimitPct } from "@/pages/pdv/state/pdvDiscountLimit";
import { resolvePdvSegment } from "@/pages/pdv/state/pdvSegment";
import { logPdvAuditEvent } from "@/pages/pdv/auditLog";
import { PdvStatusBar } from "@/pages/pdv/components/PdvStatusBar";
import { PdvSessionCard } from "@/pages/pdv/components/PdvSessionCard";
const PdvMesasView = lazyTab(() =>
  import("@/pages/pdv/components/PdvMesasView").then((m) => ({ default: m.PdvMesasView })),
);
const PdvTabCheckoutView = lazyTab(() =>
  import("@/pages/pdv/components/PdvTabCheckoutView").then((m) => ({ default: m.PdvTabCheckoutView })),
);
const StoreSubscription = lazyTab(() => import("@/components/StoreSubscription"));
const PdvStoreSettingsPanel = lazyTab(() =>
  import("@/pages/pdv/components/PdvStoreSettingsPanel").then((m) => ({ default: m.PdvStoreSettingsPanel })),
);
const PdvFinanceiro = lazyTab(() => import("@/pages/pdv/components/PdvFinanceiro"));
const PdvMigratePlanCard = lazyTab(() => import("@/pages/pdv/components/PdvMigratePlanCard"));
import PdvBillingAlert from "@/pages/pdv/components/PdvBillingAlert";
import { pdvErrorMessage } from "@/lib/pdvError";
import { setPdvSaleState } from "@/lib/pdvUpdateGate";
import { invalidatePdvFreshData } from "@/lib/pdvFreshData";

// Detecta se está em tela mobile (< 768px)
const useIsMobile = () => {
  const query = "(max-width: 767px)";
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia(query).matches;
  });
  useEffect(() => {
    const mql = window.matchMedia(query);
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    // Forçar leitura imediata para garantir valor correto após mount
    setIsMobile(mql.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);
  return isMobile;
};

// ─────────────────────────────────────────────────────────────────────────────
// TIPOS
// ─────────────────────────────────────────────────────────────────────────────

// (Tipos e constantes movidos para `src/pages/pdv/types.ts` e
//  `src/pages/pdv/constants.ts` na Fase 1 da refatoração do PDV.)

// ─────────────────────────────────────────────────────────────────────────────
// COMPONENTE PRINCIPAL
// ─────────────────────────────────────────────────────────────────────────────

const PdvPageTeste = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const urlStoreId = searchParams.get("storeId");

  // Quando entra em mobile, ir para o caixa (tela principal)
  useEffect(() => {
    if (isMobile) setMobileStep("cart");
  }, [isMobile]);

  // Mobile: etapas de venda
  const [mobileStep, setMobileStep] = useState<MobileStep>("cart");
  // Drawer de produtos (caixa em destaque — produtos abrem por cima)
  const [showProductsDrawer, setShowProductsDrawer] = useState(false);
  const [showBarcodeScanner, setShowBarcodeScanner] = useState(false);
  const [pendingBarcode, setPendingBarcode] = useState<string | null>(null);

  // Checkout em estágios (UI/UX): carrinho → pagamento → venda concluída
  const [checkoutStep, setCheckoutStep] = useState<PdvCheckoutStep>("cart");
  const [lastSale, setLastSale] = useState<{
    total: number;
    paymentMethodLabel: string;
    cashReceived: number | null;
    troco: number | null;
    // Item 4 (boutique 20/12): número/código da venda na tela de
    // sucesso — o operador precisa identificar a venda sem abrir o
    // histórico. saleNumber é orders.order_number;
    // sem ela, o código curto do pedido já identifica.
    orderId?: string | null;
    saleNumber?: number | null;
    offlineQueued?: boolean;
  } | null>(null);

  // Abas da tela de venda
  const [tab, setTab] = useState<Tab>("venda");
  // Modo comanda da aba Vender: só entra vindo de Mesas > Finalizar
  // no caixa. Venda normal de balcão não muda.
  const [tabCheckoutId, setTabCheckoutId] = useState<string | null>(null);
  // Turno selecionado para drill-down no relatório (null = geral)
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);

  // Abre relatório de um turno específico
  const openSessionRelatorio = (sessionId: string) => {
    setSelectedSessionId(sessionId);
    setTab("relatorios");
  };

  // Ao voltar para aba turnos, limpar seleção
  const goToTurnos = () => {
    setTab("turnos");
    setSelectedSessionId(null);
  };

  // Cartão pós-fechamento: abre o relatório do turno recém-fechado
  // (reaproveita o drill-down do PdvRelatorios, sem precisar de caixa aberto).
  const handleViewClosedSessionReport = () => {
    if (!lastClosedSession) return;
    setSelectedSessionId(lastClosedSession.sessionId);
    setLastClosedSession(null);
    setReportsNoSession(true);
  };

  // Cartão pós-fechamento: reimprime o resumo (Relatório Z) do turno fechado.
  const handleReprintClosedSession = () => {
    if (!lastClosedSession) return;
    try {
      const settingsObj = (store as any)?.settings || {};
      printZReport(
        lastClosedSession.zInput,
        store?.name || "Loja",
        {
          paperWidth: settingsObj.print_paper_width === 58 ? 58 : 80,
          storePhone: (store as any)?.phone || null,
          storeCnpj: (store as any)?.cnpj || null,
        },
      );
    } catch (e) { console.warn("reprint Z report", e); }
  };

  // Abertura
  const [openingAmount, setOpeningAmount] = useState("");
  // Ver relatórios sem abrir o caixa (a partir da tela de abertura)
  const [reportsNoSession, setReportsNoSession] = useState(false);
  const [planNoSession, setPlanNoSession] = useState(false);
  const [noSessionView, setNoSessionView] = useState<null | "estoque" | "financeiro" | "configuracoes">(null);
  // Tutorial da aba do gerente: primeiro acesso por loja neste aparelho.
  const [managerTutorialOpen, setManagerTutorialOpen] = useState(false);
  // Sessão recém-fechada: cartão de sucesso na tela de abertura com
  // atalhos para o relatório do turno e reimpressão do resumo (Z).
  const [lastClosedSession, setLastClosedSession] = useState<null | {
    sessionId: string;
    zInput: Parameters<typeof printZReport>[0];
  }>(null);

  // Venda — estado de carrinho/pagamento agora vive em usePdvCart.
  const [search, setSearch] = useState("");
  const [activeSection, setActiveSection] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Hook do carrinho (extraído na Fase 1 da refatoração).
  const {
    cart, setCart,
    paymentMethod, setPaymentMethod,
    tableId, setTableId,
    selectedTable, setSelectedTable,
    selectedTabId, setSelectedTabId,
    discountType, setDiscountType,
    discountInput, setDiscountInput,
    discountReason, setDiscountReason,
    showDiscount, setShowDiscount,
    cashReceived, setCashReceived,
    orderDone, setOrderDone,
    splitMode, setSplitMode,
    splitPayments, setSplitPayments,
    productModal, setProductModal,
    subtotal, totalItems, discountAmount, finalTotal, cashVal, troco, trocoNegativo, valorFaltante,
    getQty,
    openProduct, handleModalAdd, addScannedProduct, decItem, removeItem, incItemAt, decItemAt,
    clearSale: clearSaleCart, restoreCart, clearSaleIfUnchanged, setCartScope,
  } = usePdvCart();

  // (Removido o retorno automático ao catálogo com carrinho vazio: com o caixa
  // em destaque, o usuário permanece no caixa e usa o botão "Ver produtos"
  // para adicionar itens.)

  // Fluxo de troca de casquinhas no PDV
  const [emptiesFlow, setEmptiesFlow] = useState<{
    step: "lookup" | "return" | null;
    orderId: string;
    items: { product_id: string; quantity: number }[];
    customerName?: string;
  }>({ step: null, orderId: "", items: [] });

  // Mostrar guia de atalhos
  const [showShortcuts, setShowShortcuts] = useState(false);

  // Modal de venda por peso (produto com sold_by_weight = true)
  const [weightProduct, setWeightProduct] = useState<Product | null>(null);

  // Modal: criar novo produto por peso (exclusivo do PDV)
  const [showCreateWeight, setShowCreateWeight] = useState(false);
  // Item 4 (reteste): criar produto é cadastro — operador comum só
  // abre o formulário depois do PIN do gerente; cancelar não abre.
  const [createWeightGateOpen, setCreateWeightGateOpen] = useState(false);
  const createWeightAuthorizedBy = useRef<{ id: string; name: string } | null>(null);

  // Modal: pedido delivery manual (lojista cria pedido para cliente que pediu por fora)
  const [showManualDelivery, setShowManualDelivery] = useState(false);

  // Builders Pizza/Pastel (compartilhados com app cliente).
  const [showHalfHalf, setShowHalfHalf] = useState(false);
  const [showPastelBuilder, setShowPastelBuilder] = useState(false);

  // Ref do input de busca para foco com F2
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Modais
  const [movModal, setMovModal] = useState<"sangria" | "suprimento" | null>(null);
  const [movValue, setMovValue] = useState("");
  const [movDesc, setMovDesc] = useState("");
  const [movReason, setMovReason] = useState("");
  // Sangria/suprimento: PIN conforme configuração do gerente (QA 30/12).
  const [managerGateOpen, setManagerGateOpen] = useState(false);
  // Item 7: liberação do gerente p/ vender em dinheiro com a gaveta
  // acima de 2× o teto. releasedAt local cobre a página atual; a
  // persistida (pdv_drawer_events, migration pendente) cobre reload.
  const [drawerReleaseGateOpen, setDrawerReleaseGateOpen] = useState(false);
  // Item 1 (reteste 22h): liberação pede MOTIVO antes do PIN.
  const [drawerReleaseReasonOpen, setDrawerReleaseReasonOpen] = useState(false);
  const [drawerReleaseReason, setDrawerReleaseReason] = useState("");
  const [drawerReleasedAtLocal, setDrawerReleasedAtLocal] = useState<{ sessionId: string; at: string } | null>(null);
  const [clearGateOpen, setClearGateOpen] = useState(false);
  // Motivo do limpar (ESC) / diminuir pelo catálogo (P0 PR2).
  const [removalReason, setRemovalReason] =
    useState<PdvDiscountReason>(EMPTY_DISCOUNT_REASON);
  // Item 1: botão "-" (Ver produtos/busca rápida) segue a mesma regra
  // de remover item do carrinho — PIN de gerente antes de diminuir.
  const [pendingDec, setPendingDec] = useState<{ id: string; name: string; price: number } | null>(null);
  // A2: o gate devolve (gerente, PIN) — o PIN é reapresentado à RPC no mesmo
  // gesto e nunca guardado em state (ver PdvOperatorLoginDialog).
  const pendingSangria = useRef<null | ((mgrId: string, managerPin?: string, mgrName?: string) => void)>(null);
  // PIN do gerente que autorizou desconto acima do limite no carrinho — só
  // em memória, reapresentado à RPC (finalize/comanda) que reverifica.
  const discountManagerPinRef = useRef<string | null>(null);
  // Item 1 (resíduos 23h): valor recebido absurdo — confirmação extra
  // (checkbox na tela de pagamento) e, na faixa B, PIN do gerente só
  // em ref, reapresentado à RPC no mesmo gesto e apagado ao terminar
  // (nunca em state/localStorage; faixa B nem entra na fila offline).
  const [cashConfirmed, setCashConfirmed] = useState(false);
  const [cashGateOpen, setCashGateOpen] = useState(false);
  const cashManagerPinRef = useRef<string | null>(null);
  useEffect(() => {
    setCashConfirmed(false);
  }, [cashReceived, finalTotal, paymentMethod, splitMode]);
  // A2: chave de idempotência do movimento em andamento — um retry do mesmo
  // gesto reutiliza a chave; o sucesso ou o cancelamento do modal a limpa.
  const movementKeyRef = useRef<{ sig: string; uuid: string } | null>(null);

  // Fechamento
  const [closingAmount, setClosingAmount] = useState("");
  const [sessionSummary, setSessionSummary] = useState<any>(null);
  // Fechamento cego de verdade (PR 3 do P0): constante, sem botão de
  // revelar e sem desligar depois do 1º fechamento — o 2º fechamento
  // sem recarregar a página continua cego e grava método "blind".
  const blindClose = true;
  // Trava de recontagem no pai: voltar do fechamento e reentrar não
  // destrava a contagem confirmada; recontar pede PIN + motivo na
  // tela de fechamento e fica na Auditoria.
  const [closingCountLock, setClosingCountLock] = useState<
    { sessionId: string; amount: string } | null
  >(null);
  const [denominationCounts, setDenominationCounts] = useState<Record<string, number>>({});

  // ── Admin: seletor de loja (super admin opera qualquer loja, ex.: lojas fake) ──
  const { data: isAdmin } = useQuery({
    queryKey: ["pdv-is-admin", user?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from("user_roles").select("role")
        .eq("user_id", user.id).eq("role", "admin").maybeSingle();
      const v = !!data;
      try { localStorage.setItem(`pdv_is_admin_v1:${user.id}`, v ? "1" : "0"); } catch {}
      return v;
    },
    enabled: !!user,
    staleTime: PDV_QUERY_STALE_MS,
    initialData: () => {
      if (!user?.id) return undefined;
      try {
        const raw = localStorage.getItem(`pdv_is_admin_v1:${user.id}`);
        return raw == null ? undefined : raw === "1";
      } catch { return undefined; }
    },
    initialDataUpdatedAt: 0,
  });

  const ADMIN_STORE_KEY = "pdv_admin_selected_store";
  const [adminStoreId, setAdminStoreId] = useState<string | null>(() => {
    try { return urlStoreId || localStorage.getItem(ADMIN_STORE_KEY); } catch { return urlStoreId || null; }
  });

  // Super admin vindo de /admin?storeId=...: a loja clicada deve vencer qualquer
  // cache anterior do PDV, senão abre a última loja operada.
  useEffect(() => {
    if (!urlStoreId) return;
    try {
      localStorage.setItem(ADMIN_STORE_KEY, urlStoreId);
      localStorage.removeItem("pdv_store_v1");
    } catch {}
    setAdminStoreId((prev) => (prev === urlStoreId ? prev : urlStoreId));
  }, [urlStoreId]);

  // ── Loja ──
  const { data: store, isFetched: storeFetched } = useQuery({
    queryKey: ["pdv-store", user?.id, isAdmin ? adminStoreId : null],
    queryFn: async () => {
      // Super admin com loja escolhida → busca direto por id (qualquer status)
      if (isAdmin && adminStoreId) {
        const { data } = await supabase
          .from("stores").select("id, name, slug, category, categories, settings, store_type")
          .eq("id", adminStoreId).maybeSingle();
        try { if (data) localStorage.setItem("pdv_store_v1", JSON.stringify(data)); } catch {}
        return data;
      }
      const { data } = await supabase
        .from("stores").select("id, name, slug, category, categories, settings, store_type")
        .eq("owner_id", user.id).eq("status", "ativo").maybeSingle();
      try { if (data) localStorage.setItem("pdv_store_v1", JSON.stringify(data)); } catch {}
      return data;
    },
    enabled: !!user && (isAdmin !== undefined),
    initialData: () => {
      try {
        const raw = localStorage.getItem("pdv_store_v1");
        if (!raw) return undefined;
        const cached = JSON.parse(raw);
        if (adminStoreId && cached?.id !== adminStoreId) return undefined;
        return cached;
      } catch { return undefined; }
    },
    initialDataUpdatedAt: 0,
  });

  // Fonte única de segmento (pdvSegment, 20/12): store_type manda;
  // categoria só decide no legado food (lanches/restaurante/pizzas/
  // pastéis continuam ligando combos/prato/builders), sem segmento
  // fantasma na boutique com categoria legada. Mesma leitura em
  // Produtos (PdvCardapioPage).
  // Tutorial da aba do gerente no primeiro acesso desta loja.
  useEffect(() => {
    if (!store?.id) return;
    try {
      if (!localStorage.getItem(`pdv_manager_tutorial_v1_${store.id}`)) {
        setManagerTutorialOpen(true);
      }
    } catch {}
  }, [store?.id]);
  const closeManagerTutorial = (openSettings: boolean) => {
    try {
      if (store?.id) localStorage.setItem(`pdv_manager_tutorial_v1_${store.id}`, "1");
    } catch {}
    setManagerTutorialOpen(false);
    if (openSettings) setTab("configuracoes");
  };

  const pdvSegment = useMemo(() => resolvePdvSegment(store as any), [store]);
  const storeCats = pdvSegment.storeCats;
  const isApparel = pdvSegment.isApparel;
  const isSnackBar = pdvSegment.isSnackBar;
  const isPizzeria = pdvSegment.isPizzeria;
  const isRestaurant = pdvSegment.isRestaurant;
  const isPastelaria = pdvSegment.isPastelaria;

  // Fase 4.2 Boutique — cliente da venda atual.
  const [apparelCustomer, setApparelCustomer] = useState<ApparelCustomer>({ phone: "", name: "" });
  const [apparelCredit, setApparelCredit] = useState<ApparelCredit | null>(null);
  // Item 1 (boutique final 20/12): vale-crédito NÃO é mais desconto
  // com baixa pós-venda best-effort. É forma de pagamento no Receber:
  // consulta saldo/validade/status, valor parcial/total, restante em
  // dinheiro/Pix/cartão, e o servidor resgata na mesma transação da
  // venda (lock + ledger + idempotência). Selecionar o vale no
  // painel do cliente só pré-preenche o código aqui.
  const [voucherCode, setVoucherCode] = useState("");
  const [voucherInfo, setVoucherInfo] = useState<VoucherInfo | null>(null);
  const [voucherAmountInput, setVoucherAmountInput] = useState("");
  const [voucherLoading, setVoucherLoading] = useState(false);
  const [voucherError, setVoucherError] = useState<string | null>(null);
  const [voucherGateOpen, setVoucherGateOpen] = useState(false);
  const voucherManagerPinRef = useRef<string | null>(null);
  const hasManagerRef = useRef(true);
  const pdvOperatorRef = useRef<{ id: string; name: string } | null>(null);
  const voucherIdempotencyRef = useRef<string | null>(null);
  const voucherPlan = voucherInfo
    ? voucherRedeemPlan({
        totalCents: voucherToCents(finalTotal),
        balanceCents: voucherInfo.balanceCents,
        requestedCents: voucherAmountInput
          ? voucherToCents(parseBRL(voucherAmountInput))
          : null,
      })
    : null;
  const voucherAmountCents =
    voucherInfo && !voucherBlockReason(voucherInfo)
      ? (voucherPlan?.amountCents ?? 0)
      : 0;
  // Regra única em centavos (pdvPaymentCalc): falta pagar =
  // total − vale aplicado (a mesma conta da tela, do checkout e
  // do servidor). Nada de recalcular solto aqui.
  const voucherRemainderTotal = pdvFromCents(
    pdvPaymentCalc({
      totalCents: voucherToCents(finalTotal),
      voucherAppliedCents: voucherAmountCents,
    }).amountDueCents,
  );
  const clearVoucher = useCallback(() => {
    setVoucherCode("");
    setVoucherInfo(null);
    setVoucherAmountInput("");
    setVoucherError(null);
    voucherManagerPinRef.current = null;
    voucherIdempotencyRef.current = null;
    setApparelCredit(null);
  }, []);
  const lookupVoucher = useCallback(
    async (rawCode?: string) => {
      const code = normalizeVoucherCode(rawCode ?? voucherCode);
      if (!store?.id || !code) return;
      setVoucherCode(code);
      setVoucherLoading(true);
      setVoucherError(null);
      try {
        const { data, error } = await (supabase as any).rpc(
          "pdv_voucher_lookup",
          { _store_id: store.id, _code: code },
        );
        if (error) {
          if (isMissingRpcError(error)) {
            setVoucherInfo(null);
            setVoucherError(
              "O resgate de vale ainda aguarda a atualização do banco. O vale não foi usado — conclua sem vale ou aguarde a atualização.",
            );
            return;
          }
          throw error;
        }
        if (!data?.found) {
          setVoucherInfo(null);
          setVoucherError(
            "Vale não encontrado nesta loja. Confira o código — vale de outra loja não é aceito aqui.",
          );
          return;
        }
        const info: VoucherInfo = {
          code: data.code,
          initialAmountCents: Number(data.initial_amount_cents) || 0,
          balanceCents: Number(data.balance_cents) || 0,
          status: data.status,
          expiresAt: data.expires_at ?? null,
          storeName: data.store_name ?? null,
        };
        setVoucherInfo(info);
        voucherIdempotencyRef.current =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const plan = voucherRedeemPlan({
          totalCents: voucherToCents(finalTotal),
          balanceCents: info.balanceCents,
        });
        setVoucherAmountInput(formatBRLDisplay(voucherFromCents(plan.amountCents)));
        const block = voucherBlockReason(info);
        if (block) setVoucherError(block);
      } catch (e: any) {
        setVoucherInfo(null);
        setVoucherError(pdvErrorMessage(e, "Falha ao consultar o vale."));
      } finally {
        setVoucherLoading(false);
      }
    },
    [store?.id, voucherCode, finalTotal],
  );
  const cancelVoucher = useCallback(
    async (pin: string, reason: string) => {
      if (!store?.id || !voucherInfo) return;
      if (!pin && hasManagerRef.current) {
        toast.error("Informe o PIN do gerente para cancelar o vale.");
        return;
      }
      setVoucherLoading(true);
      try {
        const { error } = await (supabase as any).rpc("pdv_voucher_cancel", {
          _store_id: store.id,
          _code: voucherInfo.code,
          _manager_pin: pin || null,
          _reason: reason || null,
          _operator_id: pdvOperatorRef.current?.id ?? null,
        });
        if (error) {
          if (isMissingRpcError(error)) {
            toast.error("Cancelar vale ainda aguarda a atualização do banco. Nada foi alterado.");
            return;
          }
          throw error;
        }
        toast.success(`Vale ${voucherInfo.code} cancelado e registrado na Auditoria.`);
        clearVoucher();
        queryClient.invalidateQueries({ queryKey: ["pdv-voucher-history", store.id] });
      } catch (e: any) {
        toast.error(pdvErrorMessage(e, "Falha ao cancelar o vale."));
      } finally {
        setVoucherLoading(false);
      }
    },
    [store?.id, voucherInfo, clearVoucher, queryClient],
  );

  // Lista de lojas para o seletor (apenas admin, apenas quando sem loja ativa)
  const { data: adminStores } = useQuery({
    queryKey: ["pdv-admin-stores"],
    queryFn: async () => {
      const { data } = await supabase
        .from("stores").select("id, name, status")
        .order("name", { ascending: true });
      return data || [];
    },
    enabled: !!isAdmin && storeFetched && !store,
    staleTime: PDV_STORES_STALE_MS,
  });

  // ── Operador (Fase 4) ──
  const { data: operatorProfile } = useQuery({
    queryKey: ["pdv-operator", user?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from("profiles").select("full_name")
        .eq("user_id", user.id).maybeSingle();
      return data;
    },
    enabled: !!user,
    staleTime: PDV_QUERY_STALE_MS,
  });
  // Sem operador selecionado por PIN, quem opera é o dono — o
  // nome do perfil pode ser o nome da loja e nunca é operador.
  const operatorName = "Dono da loja";
  void operatorProfile;

  const storePlan = useStorePlan(store?.id);
  const pdvAccess = useStorePdvAccess(store?.id);
  const addonsFlag = useAddonsFlag();
  // Operador logado por PIN (Fase 1) — usado como operator_id nas movimentações.
  const { operator: pdvOperator, setOperator: setPdvOperator } = usePdvOperator(store?.id);
  pdvOperatorRef.current = pdvOperator ? { id: pdvOperator.id, name: pdvOperator.name } : null;
  // Item 1: sem gerente autenticado por PIN, valores do turno/gaveta
  // não aparecem na tela de venda (fechamento cego de verdade).
  const hideSensitive = pdvOperator?.role !== "gerente";
  // Sangria/suprimento: PIN conforme configuração do gerente.
  // Bloqueia PDV sempre que a loja NÃO tem acesso (não-legacy, sem add-on, não pdv_only).
  // Sem gate real, qualquer loja abria o caixa mesmo sem contratar.
  const showPdvUpsell =
    !!store?.id && !pdvAccess.isLoading && !pdvAccess.enabled;

  // ── Sessão (extraída na Fase 1 da refatoração) ──
  const {
    screen,
    setScreen,
    currentSession,
    setCurrentSession,
    openSession,
    closeSession,
    loading: sessionLoading,
  } = usePdvSession({ storeId: store?.id, userId: user?.id });

  // Escopo do rascunho da venda (loja + turno): o carrinho salva a venda em
  // andamento nesse escopo e a restaura se a página recarregar.
  useEffect(() => {
    setCartScope(
      store?.id ? `${store.id}:${currentSession?.id ?? "sem-turno"}` : null,
    );
  }, [store?.id, currentSession?.id, setCartScope]);

  // Toast de atualização: publica caixa/carrinho para o versionWatcher.
  // Com venda em andamento (caixa aberto + itens) o aviso espera; caixa
  // fechado ou carrinho vazio, aparece no PDV (regra de 19/12/2026).
  // Enquanto a sessão carrega, trata como caixa aberto para não avisar
  // no meio de uma venda restaurada.
  useEffect(() => {
    setPdvSaleState({
      cashOpen: !!currentSession || sessionLoading,
      cartItemCount: cart.length,
      // Item 6: comanda em divisão/fechamento também é venda em
      // andamento — o aviso de nova versão espera e o reload não
      // perde a tela (parcial já está no servidor).
      tabCheckoutOpen: !!tabCheckoutId,
    });
  }, [currentSession, sessionLoading, cart.length, tabCheckoutId]);
  useEffect(() => () => setPdvSaleState(null), []);

  // Item 12 (reaberto): cupom adiado de uma vida anterior da página
  // (ex.: reload entre concluir e sair da tela de sucesso) é impresso
  // já na montagem, antes de qualquer interação — nenhum cupom se
  // perde por causa do adiamento.
  useEffect(() => {
    flushPendingReceipt();
  }, []);

  // Hook de finalização de venda.
  const { handleVenda: runCheckout, checkoutLoading } = usePdvCheckout();
  const {
    count: outboxCount,
    flushing: outboxFlushing,
    flushNow: flushOutbox,
  } = usePdvOutbox(store?.id);

  // ── Catálogo (extraído na Fase 1 da refatoração) ──
  const {
    sections,
    products,
    saleProducts,
    productTypeOf,
    prodLoading,
    sectionMap,
    filtered,
    grouped,
    stockMap,
    addonProductIds,
  } = usePdvCatalog({
    storeId: store?.id,
    search,
    activeSection,
    isApparel,
  });

  // ── Movimentações ──
  const { data: movements = [] } = useQuery({
    queryKey: ["pdv-movements", currentSession?.id],
    queryFn: async () => {
      const { data } = await supabase.from("pdv_movements" as any)
        .select("*").eq("session_id", currentSession.id)
        .order("created_at", { ascending: false });
      return (data || []) as any[];
    },
    enabled: !!currentSession?.id,
    refetchInterval: PDV_MOVEMENTS_REFETCH_MS,
  });

  // ── Pedidos do turno (id + status) ──
  // Mesma queryKey do Histórico — compartilha o cache. Segunda fonte dos
  // cancelados (D2): orders.status='cancelado'. Leitura só; sem escrita.
  const { data: sessionOrders = [] } = useQuery({
    queryKey: ["pdv-session-orders", currentSession?.id],
    queryFn: async () => {
      const { data } = await (supabase as any).from("orders")
        .select("id, status")
        .eq("pdv_session_id" as any, currentSession!.id)
        .in("status", ["finalizado", "cancelado"]);
      return (data || []) as any[];
    },
    enabled: !!currentSession?.id,
  });

  // Item 7: última liberação do gerente neste turno (pdv_drawer_events).
  // Tolerante: sem a migration aplicada a tabela não existe e a query
  // devolve null — a liberação local continua valendo na página.
  const { data: drawerReleasedAtPersisted = null } = useQuery({
    queryKey: ["pdv-drawer-release", currentSession?.id],
    queryFn: async () => {
      const { data, error } = await (supabase.from("pdv_drawer_events" as any) as any)
        .select("created_at")
        .eq("session_id", currentSession!.id)
        .eq("kind", "liberacao_gerente")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) return null;
      return (data?.created_at as string) || null;
    },
    enabled: !!currentSession?.id,
    refetchInterval: PDV_MOVEMENTS_REFETCH_MS,
  });

  // Item 3 (reteste 22h): valor contado no último fechamento, para a
  // tela de abertura pedir confirmação extra + PIN quando o troco
  // inicial salta muito acima dele. Só o número vai para a regra —
  // a tela não mostra o valor ao operador (fechamento cego).
  const { data: lastClosingAmount = null } = useQuery({
    queryKey: ["pdv-last-closing", store?.id],
    queryFn: async () => {
      const { data, error } = await (supabase.from("pdv_sessions" as any) as any)
        .select("closing_amount")
        .eq("store_id", store!.id)
        .eq("status", "closed")
        .order("closed_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error || !data) return null;
      const v = Number((data as any).closing_amount);
      return Number.isFinite(v) ? v : null;
    },
    enabled: !!store?.id && !currentSession?.id,
  });

  // Item 1 (resíduos 23h): bootstrap sem gerente não tem PIN para
  // pedir na faixa B do recebido — vale a confirmação extra.
  // Erro ao listar mantém o PIN (fail-closed, igual à abertura).
  const { data: hasManager = true } = useQuery({
    queryKey: ["pdv-has-manager", store?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc(
        "pdv_list_operators" as any,
        { _store_id: store!.id } as any,
      );
      if (error) return true;
      return ((data as any[]) || []).some(
        (o: any) => o?.active && o?.role === "gerente",
      );
    },
    enabled: !!store?.id,
    staleTime: PDV_STORES_STALE_MS,
  });
  hasManagerRef.current = hasManager;

  // ── Onboarding de uma tela + checklist (PR 4 do pacote P0) ──
  // Modal pós-cadastro só para loja Somente PDV recém-nascida
  // (dado fresco, 0 produtos, nenhuma sessão, não dispensado).
  // Loja antiga nunca vê. Checklist derivado + marcação manual
  // persistida na loja; nada obrigatório.
  const [onboardingOverride, setOnboardingOverride] =
    useState<PdvOnboardingState | null>(null);
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const [onboardingError, setOnboardingError] = useState<string | null>(null);
  const [onboardingHiddenLocal, setOnboardingHiddenLocal] = useState(false);
  const onboardingSeededRef = useRef(false);
  const onboardingState =
    onboardingOverride ?? parsePdvOnboarding((store as any)?.settings);
  const onboardingSignalsEnabled =
    !!store?.id &&
    pdvAccess.source === "pdv_only" &&
    ((!onboardingState.completed_at && !onboardingState.dismissed_at) ||
      (!!onboardingState.completed_at &&
        !onboardingState.checklist_dismissed_at));
  const {
    data: onboardingSignals,
    isFetched: onboardingSignalsFetched,
    isError: onboardingSignalsError,
  } = useQuery({
    queryKey: ["pdv-onboarding-signals", store?.id],
    queryFn: async () => {
      const storeId = store!.id;
      const [productsRes, sessionsRes, storeRes, operatorsRes, saleRes] =
        await Promise.all([
          supabase
            .from("products")
            .select("id", { count: "exact", head: true })
            .eq("store_id", storeId),
          (supabase.from("pdv_sessions" as any) as any)
            .select("id")
            .eq("store_id", storeId)
            .limit(1),
          supabase
            .from("stores")
            .select("pix_direto_key" as any)
            .eq("id", storeId)
            .maybeSingle(),
          supabase.rpc("pdv_list_operators" as any, {
            _store_id: storeId,
          } as any),
          (supabase.from("orders" as any) as any)
            .select("id")
            .eq("store_id", storeId)
            .not("pdv_session_id", "is", null)
            .limit(1),
        ]);
      if (productsRes.error) throw productsRes.error;
      if (sessionsRes.error) throw sessionsRes.error;
      return {
        productCount: productsRes.count ?? 0,
        hasAnySession: ((sessionsRes.data as any[]) || []).length > 0,
        hasPixKey: !!(storeRes.data as any)?.pix_direto_key,
        hasOperator: (((operatorsRes.data as any[]) || []) as any[]).some(
          (o: any) => o?.active,
        ),
        hasFirstSale: ((saleRes.data as any[]) || []).length > 0,
      };
    },
    enabled: onboardingSignalsEnabled,
    staleTime: 0,
  });
  const showOnboardingModal =
    !onboardingHiddenLocal &&
    shouldShowPdvOnboarding({
      pdvSource: pdvAccess.source,
      fresh:
        storeFetched &&
        !pdvAccess.isLoading &&
        onboardingSignalsFetched &&
        !onboardingSignalsError &&
        screen !== "loading",
      productCount: onboardingSignals?.productCount ?? null,
      hasAnySession: onboardingSignals?.hasAnySession ?? null,
      onboarding: onboardingState,
    });
  const implantacaoItems = buildImplantacaoChecklist(
    {
      productCount: onboardingSignals?.productCount ?? null,
      hasPixKey: onboardingSignals?.hasPixKey ?? null,
      hasOperator: onboardingSignals?.hasOperator ?? null,
      hasFirstSale: onboardingSignals?.hasFirstSale ?? null,
    },
    onboardingState,
  );
  const showImplantacaoChecklist =
    pdvAccess.source === "pdv_only" &&
    shouldShowImplantacaoChecklist(onboardingState, implantacaoItems);

  const refreshOnboardingData = () => {
    queryClient.invalidateQueries({ queryKey: ["pdv-store"] });
    queryClient.invalidateQueries({ queryKey: ["pdv-products", store?.id] });
    queryClient.invalidateQueries({
      queryKey: ["pdv-onboarding-signals", store?.id],
    });
    invalidatePdvFreshData(queryClient);
  };

  const handleOnboardingSubmit = async (input: {
    storeName: string;
    productName: string | null;
    price: number | null;
  }) => {
    if (!store?.id || onboardingBusy) return;
    setOnboardingBusy(true);
    setOnboardingError(null);
    try {
      const { data, error } = await supabase.rpc(
        "pdv_onboarding_complete" as any,
        {
          _store_id: store.id,
          _product_name: input.productName,
          _price: input.price,
          _opening_amount: 0,
          _store_name: input.storeName,
        } as any,
      );
      if (error) {
        setOnboardingError(
          isMissingRpcError(error)
            ? "Este primeiro passo ainda aguarda a atualização do banco. Toque em Pular por agora e abra o caixa do jeito de sempre."
            : pdvErrorMessage(error, onboardingErrorMessage(null)),
        );
        return;
      }
      const r = data as any;
      if (!r?.ok) {
        setOnboardingError(onboardingErrorMessage(r?.error));
        if (r?.error === "already_operating" || r?.error === "store_has_products") {
          setOnboardingHiddenLocal(true);
          refreshOnboardingData();
        }
        return;
      }
      if (r.onboarding) setOnboardingOverride(r.onboarding);
      setOnboardingHiddenLocal(true);
      refreshOnboardingData();
      if (r.cash_blocked) {
        // Sem trial/assinatura: produto e checklist ficaram, o
        // caixa não fingiu abrir — a tela de assinar assume daqui.
        toast.success(
          r.product?.name
            ? `Produto cadastrado: ${r.product.name}.`
            : "Primeiros passos salvos.",
        );
        toast.error(onboardingErrorMessage(r.cash_blocked));
        return;
      }
      if (r.session) {
        setCurrentSession(r.session as PdvSession);
        setScreen("venda");
        setTab("venda");
        setCheckoutStep("cart");
        if (isMobile) setMobileStep("cart");
        // Semeadura única: flag consumível por loja:sessão +
        // carrinho vazio. Reload mantém pelo rascunho do turno.
        if (
          r.product &&
          !onboardingSeededRef.current &&
          cart.length === 0 &&
          claimOnboardingSeed(sessionStorage, store.id, r.session.id)
        ) {
          onboardingSeededRef.current = true;
          addScannedProduct(r.product as Product);
        }
        toast.success(
          r.boutique
            ? "Caixa aberto com troco inicial de R$ 0,00. Cadastre seus modelos na grade para vender."
            : "Caixa aberto com troco inicial de R$ 0,00. Já pode vender!",
        );
      }
    } catch (e: any) {
      setOnboardingError(
        pdvErrorMessage(e, onboardingErrorMessage(null)),
      );
    } finally {
      setOnboardingBusy(false);
    }
  };

  const handleOnboardingSkip = async () => {
    if (!store?.id || onboardingBusy) return;
    setOnboardingBusy(true);
    try {
      const { data, error } = await supabase.rpc(
        "pdv_onboarding_set_step" as any,
        { _store_id: store.id, _step: "modal", _done: true } as any,
      );
      if (!error && (data as any)?.onboarding) {
        setOnboardingOverride((data as any).onboarding);
      } else if (error && !isMissingRpcError(error)) {
        toast.error(
          "Não deu para salvar o pular agora; ele pode aparecer de novo na próxima entrada.",
        );
      }
    } catch {
      toast.error(
        "Não deu para salvar o pular agora; ele pode aparecer de novo na próxima entrada.",
      );
    } finally {
      // Pular nunca trava: mesmo sem persistir, a abertura normal assume.
      setOnboardingHiddenLocal(true);
      setOnboardingBusy(false);
    }
  };

  const handleImplantacaoToggle = async (
    id: PdvOnboardingStepId,
    done: boolean,
  ) => {
    if (!store?.id) return;
    const previous = onboardingState;
    setOnboardingOverride({
      ...previous,
      checklist: { ...(previous.checklist ?? {}), [id]: done },
    });
    try {
      const { data, error } = await supabase.rpc(
        "pdv_onboarding_set_step" as any,
        { _store_id: store.id, _step: id, _done: done } as any,
      );
      if (error) throw error;
      if ((data as any)?.onboarding) {
        setOnboardingOverride((data as any).onboarding);
      }
    } catch (e: any) {
      setOnboardingOverride(previous);
      toast.error(
        isMissingRpcError(e)
          ? "Marcar o checklist ainda aguarda a atualização do banco."
          : pdvErrorMessage(e, "Não deu para salvar a marcação."),
      );
    }
  };

  const handleImplantacaoDismiss = async () => {
    if (!store?.id) return;
    const previous = onboardingState;
    setOnboardingOverride({
      ...previous,
      checklist_dismissed_at: new Date().toISOString(),
    });
    try {
      const { data, error } = await supabase.rpc(
        "pdv_onboarding_set_step" as any,
        { _store_id: store.id, _step: "checklist", _done: true } as any,
      );
      if (error) throw error;
      if ((data as any)?.onboarding) {
        setOnboardingOverride((data as any).onboarding);
      }
    } catch {
      // Esconder nesta sessão vale mesmo se não persistiu.
    }
  };

  const handleImplantacaoAction = (id: PdvOnboardingStepId) => {
    if (id === "mais_produtos") navigate("/admin/cardapio");
    else if (id === "pix_loja") {
      if (currentSession) setTab("configuracoes");
      else setNoSessionView("configuracoes");
    } else if (id === "operador") {
      if (currentSession) setTab("operadores");
      else toast.info("Abra o caixa e cadastre o operador na aba Operadores.");
    } else {
      setTab("venda");
      if (isMobile) setMobileStep("cart");
    }
  };

  const onboardingModalEl = showOnboardingModal ? (
    <PdvOnboardingModal
      storeName={store?.name || "Minha loja"}
      isBoutique={isApparel}
      loading={onboardingBusy}
      error={onboardingError}
      onSubmit={handleOnboardingSubmit}
      onSkip={handleOnboardingSkip}
    />
  ) : null;

  const implantacaoChecklistEl = showImplantacaoChecklist ? (
    <PdvImplantacaoChecklist
      items={implantacaoItems}
      onToggle={handleImplantacaoToggle}
      onAction={handleImplantacaoAction}
      onDismiss={handleImplantacaoDismiss}
    />
  ) : null;

  // Cart, derivados e ações foram extraídos para `usePdvCart`.
  // Mantemos só o wrapper `clearSale` para que ele também resete o passo mobile.
  // No PDV, produtos simples (sem addons/tamanhos/pizza) devem ir direto ao
  // carrinho — o modal só aparece quando há real necessidade de customização.
  // Isso mantém o fluxo rápido de balcão (1 clique = 1 item).
  // Item 3 (resíduos 23h): clique síncrono. O conjunto de produtos
  // com adicionais vem do catálogo (2 queries por carga); conhecido,
  // produto simples entra na hora e com adicionais abre o modal na
  // hora — sem esperar rede por clique. Desconhecido (null), o
  // fallback busca o produto com dedupe em voo + fila de contagem
  // (10 cliques = 1 busca e 10 itens, ou 1 modal).
  const addonQueueRef = useRef<AddonFetchQueue<Product> | null>(null);
  const addItem = (p: Product) => {
    const action = resolvePdvAddAction({
      product: p,
      addonProductIds,
      storeSettings: (store as any)?.settings || {},
      segment: pdvSegment.segment,
    });
    if (action === "weight") {
      setWeightProduct(p);
      return;
    }
    if (action === "modal") {
      openProduct(p);
      return;
    }
    if (action === "add") {
      addScannedProduct(p);
      return;
    }
    if (!addonQueueRef.current) {
      addonQueueRef.current = createAddonFetchQueue<Product>({
        fetchHasAddons: async (productId) => {
          const { groups } = await fetchProductAddons(productId);
          return !!groups && groups.length > 0;
        },
        onAdd: addScannedProduct,
        onOpenModal: openProduct,
      });
    }
    addonQueueRef.current.click(p);
  };
  // QA4: "+" soma na linha existente (mesma configuração) sem reabrir
  // modal; várias configurações ou nenhuma = gesto normal de adicionar.
  const incrementExisting = (p: Product) => {
    const lines = cart.map((item, index) => ({ item, index })).filter(({ item }) => item.id === p.id && !item.metadata?.weight_grams);
    if (lines.length === 1) { incItemAt(lines[0].index); return; }
    addItem(p);
  };
  const clearSale = () => {
    discountManagerPinRef.current = null;
    cashManagerPinRef.current = null;
    clearVoucher();
    setCashConfirmed(false);
    clearSaleCart();
    setCheckoutStep("cart");
    setOrderDone(false);
    setLastSale(null);
    if (isMobile) setMobileStep("catalog");
  };

  // Item 1: diminuir quantidade pelo "-" é remover item — mesma
  // autorização do X do carrinho, sem bypass pelo catálogo/busca.
  const decItemGated = (id: string) => {
    setRemovalReason(EMPTY_DISCOUNT_REASON);
    const prod = (products as any[]).find((pp: any) => pp.id === id);
    setPendingDec({ id, name: prod?.name || "Produto", price: Number(prod?.price) || 0 });
  };

  // Vai para a tela de pagamento (fluxo: carrinho → pagamento)
  const handleGoToPayment = () => {
    if (cart.length === 0) return;
    setCheckoutStep("payment");
  };

  // Volta do pagamento para o carrinho
  const handleBackToCart = () => setCheckoutStep("cart");

  // "Nova venda" na tela de sucesso: limpa tudo e recomeça
  const handleNewSale = () => {
    clearSale();
    // Item 12 (reaberto): a impressão automática da venda concluída foi
    // adiada pelo checkout (o preview de impressão do navegador é modal
    // e prendia esta tela). A transição acontece PRIMEIRO; o cupom sai
    // em seguida, já sobre a venda limpa.
    flushPendingReceipt();
  };

  // ── Enviar itens do carrinho para a comanda selecionada (Mesa/Comanda) ──
  const handleSendToTab = async (): Promise<boolean> => {
    if (!selectedTabId || cart.length === 0) return true;
    setLoading(true);
    // Snapshot do carrinho no início — o que for enviado com sucesso sai do
    // carrinho; o que falhar permanece (retry não duplica).
    const snapshot = [...cart];
    let sentCount = 0;
    try {
      const { rpcAddTabItem } = await import("@/pages/pdv/state/usePdvTables");
      for (const item of snapshot) {
        // N1 (F3): o id composto `produto::variante` quebra o cast `::uuid`
        // de `pdv_add_tab_item`. Envia uuid pai + metadata com a variante.
        const split = splitCartItemId(item);
        await rpcAddTabItem({
          tabId: selectedTabId,
          productId: split.productId,
          name: item.name,
          quantity: item.quantity,
          unitPrice: item.price,
          addons: item.addons ?? null,
          observations: item.observations ?? null,
          metadata: split.metadata,
        });
        sentCount++;
      }
      queryClient.invalidateQueries({ queryKey: ["pdv-tabs-open", store?.id] });
      queryClient.invalidateQueries({ queryKey: ["pdv-tab-items", selectedTabId] });
      toast.success(`${snapshot.length} ${snapshot.length === 1 ? "item enviado" : "itens enviados"} à comanda`);
      // Mantém a comanda selecionada para próximos envios; limpa só os itens.
      setCart([]);
      setPaymentMethod("");
      setCashReceived("");
      setSplitMode(false);
      setSplitPayments([]);
      if (isMobile) setMobileStep("catalog");
      return true;
    } catch (e: any) {
      // Falha parcial: remove do carrinho só o que foi enviado; o resto fica
      // para retry sem duplicar.
      if (sentCount > 0) {
        setCart(snapshot.slice(sentCount));
        toast.error(
          `Falha ao enviar: ${e?.message ?? "erro"}. ` +
          `${sentCount} ${sentCount === 1 ? "item foi enviado" : "itens foram enviados"}; ` +
          `o restante continua no carrinho.`
        );
      } else {
        toast.error(pdvErrorMessage(e, "Falha ao enviar"));
      }
      return false;
    } finally {
      setLoading(false);
    }
  };

  // ── Cobrar e fechar comanda selecionada ──
  const handleCloseTab = async () => {
    if (!selectedTabId || !currentSession?.id) return;
    // Se ainda há itens no carrinho, envia-os primeiro para a comanda.
    // Aborta o fechamento se o envio falhar (evita perder itens).
    if (cart.length > 0) {
      const sent = await handleSendToTab();
      if (!sent) return;
    }
    const otherPayments = splitMode && splitPayments.length > 0
      ? splitPayments.map((p) => ({ method: p.method, amount: Number(p.amount) }))
      : (voucherRemainderTotal > 0.004 && paymentMethod
          ? [{ method: paymentMethod, amount: voucherRemainderTotal }]
          : []);
    const payments = voucherInfo && voucherAmountCents > 0
      ? [
          ...otherPayments,
          {
            method: "vale_credito",
            amount: voucherAmountCents / 100,
            voucher_code: voucherInfo.code,
            voucher_idempotency_key: voucherIdempotencyRef.current,
            voucher_manager_pin: voucherManagerPinRef.current,
            operator_id: pdvOperator?.id ?? null,
          },
        ]
      : otherPayments;
    if (payments.length === 0) {
      toast.error("Escolha o método de pagamento para fechar a comanda.");
      return;
    }
    setLoading(true);
    try {
      const { rpcCloseTab } = await import("@/pages/pdv/state/usePdvTables");
      await rpcCloseTab({
        tabId: selectedTabId,
        sessionId: currentSession.id,
        payments,
        pdvDiscount: discountAmount,
        commissionRate: storePlan.pdvCommissionRate ?? 0,
        managerPin: discountManagerPinRef.current,
        // Item 1 (resíduos 23h): recebido + PIN do recebido alto,
        // separados do PIN de desconto (servidor reverifica).
        cashReceived:
          paymentMethod === "dinheiro" && !splitMode && cashReceived
            ? parseBRL(cashReceived)
            : null,
        cashManagerPin: cashManagerPinRef.current,
        operatorId: pdvOperator?.id ?? null,
        operatorName: pdvOperator?.name ?? operatorName ?? null,
        discountReasonCategory: discountReason.category,
        discountReasonText: discountReason.text || null,
      });
      clearVoucher();
      queryClient.invalidateQueries({ queryKey: ["pdv-tabs-open", store?.id] });
      queryClient.invalidateQueries({ queryKey: ["pdv-tables", store?.id] });
      queryClient.invalidateQueries({ queryKey: ["pdv-now", currentSession?.id] });
      // Item 1: comanda fechada é venda — Relatórios/Financeiro/Estoque
      // não podem abrir com o dado de antes dela.
      invalidatePdvFreshData(queryClient);
      toast.success("Comanda fechada!");
      setOrderDone(true);
      clearSale();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha ao fechar comanda"));
    } finally {
      setLoading(false);
    }
  };

  // ── Abrir caixa (delegado a usePdvSession) ──
  // Fase 2: registra o operador (PIN) que abriu o caixa.
  const handleAbrirCaixa = async (auth?: {
    managerPin: string;
    manager: { id: string; name: string };
  }) => {
    await openSession(
      parseBRL(openingAmount),
      pdvOperator?.id ?? null,
      auth
        ? { ...auth, operatorName: pdvOperator?.name ?? null }
        : null,
    );
    // Item 1: estado do caixa mudou — o Financeiro não pode seguir
    // dizendo "Caixa fechado" a partir do cache de antes da abertura.
    invalidatePdvFreshData(queryClient);
  };

  // ── Finalizar venda (delegado a usePdvCheckout) ──
  // Trava anti-duplicidade: enquanto uma finalização está em andamento,
  // novas chamadas são ignoradas NA HORA. Sem isso, uma rajada de cliques
  // ou a repetição automática da tecla F8 executava a venda várias vezes
  // em frações de segundo — vendas duplicadas e a janela de impressão
  // abrindo sem parar (bug de 2026-10-20: 5 vendas iguais em 0,2s).
  const finalizingRef = useRef(false);
  const handleVenda = async () => {
    if (discountAmount > 0 && !isDiscountReasonValid(discountReason)) {
      setShowDiscount(true);
      toast.error("Escolha o motivo do desconto para concluir a venda.");
      return;
    }
    // Item 7: gaveta acima de 2× o teto bloqueia nova venda EM
    // DINHEIRO (parte em dinheiro da venda, inclusive dividida) até
    // sangria ou liberação do gerente. Pix/cartão passa direto.
    if (
      cashSaleBlocked({
        state: drawerState,
        cashPortion: cashPortionOfSale({
          splitMode,
          splitPayments,
          paymentMethod,
          // Vale não é dinheiro: a parte em dinheiro é o restante.
          finalTotal: voucherRemainderTotal,
        }),
        managerReleased: drawerManagerReleased,
      })
    ) {
      // Tentativa bloqueada entra na Auditoria (bloqueio do
      // episódio, sem duplicar) — banner, recebimento e Auditoria
      // contam a mesma história.
      if (store?.id && currentSession?.id && drawerLimit !== null) {
        void recordDrawerEvent(
          async (payload) => {
            const { data, error } = await supabase.rpc(
              "pdv_record_drawer_event" as any,
              { _payload: payload } as any,
            );
            return { data, error };
          },
          {
            storeId: store.id,
            sessionId: currentSession.id,
            kind: "bloqueio_dinheiro",
            drawerBalance: saldoEsperado,
            drawerLimit,
            operatorId: pdvOperator?.id ?? null,
            managerPin: null,
          },
        );
      }
      toast.error(CASH_BLOCKED_MESSAGE);
      return;
    }
    // Item 1 (resíduos 23h): recebido absurdo não confirma sem a
    // conferência; faixa B abre o gate do gerente ANTES de finalizar
    // (o PIN volta pelo onLogin e este mesmo gesto continua).
    // Bootstrap sem gerente: só a confirmação extra.
    if (cashGuard?.invalid) {
      toast.error(cashWarningText || "Valor recebido acima do máximo.");
      return;
    }
    if (cashGuard?.needsConfirmation && !cashConfirmed) {
      toast.error("Confirme o valor recebido na tela de pagamento para concluir.");
      return;
    }
    if (
      cashGuard?.needsManagerPin &&
      managerPinRequired((store as any)?.settings, "recebido_alto") &&
      hasManager &&
      !cashManagerPinRef.current
    ) {
      setCashGateOpen(true);
      return;
    }
    // Item 1: resgate acima do limite da loja (padrão R$ 100) pede
    // PIN de gerente; o servidor reverifica na transação da venda.
    if (
      voucherInfo &&
      voucherAmountCents > 0 &&
      voucherNeedsManagerPin(voucherAmountCents, (store as any)?.settings) &&
      managerPinRequired((store as any)?.settings, "vale_acima_limite") &&
      hasManager &&
      !voucherManagerPinRef.current
    ) {
      setVoucherGateOpen(true);
      return;
    }
    if (voucherCode.trim() && !voucherInfo) {
      toast.error("Consulte o vale-crédito antes de concluir, ou apague o código para pagar sem vale.");
      return;
    }
    if (voucherInfo && voucherAmountCents <= 0) {
      toast.error(voucherBlockReason(voucherInfo) || "Informe quanto do vale entra nesta venda.");
      return;
    }
    if (finalizingRef.current) return;
    finalizingRef.current = true;
    try {
    // Se há comanda ativa: fecha a comanda em vez de criar venda avulsa.
    if (selectedTabId) {
      await handleCloseTab();
      return;
    }
    await runCheckout({
      store: store ?? null,
      session: currentSession,
      cart,
      splitMode,
      splitPayments,
      paymentMethod,
      cashReceived,
      cashVal,
      subtotal,
      finalTotal,
      discountAmount,
      troco,
      tableId,
      pdvCommissionRate: storePlan.pdvCommissionRate ?? 0,
      operatorId: pdvOperator?.id ?? null,
      operatorName: pdvOperator?.name ?? operatorName ?? null,
      discountManagerPin: discountManagerPinRef.current,
      discountReason,
      cashManagerPin: cashManagerPinRef.current,
      voucher:
        voucherInfo && voucherAmountCents > 0
          ? {
              code: voucherInfo.code,
              amountCents: voucherAmountCents,
              idempotencyKey:
                voucherIdempotencyRef.current ||
                (voucherIdempotencyRef.current = `${Date.now()}-${Math.random().toString(36).slice(2)}`),
              managerPin: voucherManagerPinRef.current,
            }
          : null,
    onSuccess: async ({ orderId, stockDecremented, offlineQueued }) => {
      // Item 11 (varredura 2026-10-30): limpa o estado da venda JÁ na
      // conclusão. A tela de sucesso usa só `lastSale` (não lê o carrinho);
      // manter os itens no estado fazia o rascunho persistido
      // (pdv_cart_draft_v1) continuar sendo a venda concluída — um reload
      // restaurava a venda já paga com "Receber" ativo (cobrança dupla).
      // clearSale zera o estado e o efeito de persistência apaga o
      // rascunho; "Nova venda" segue funcionando (limpeza idempotente).
      clearSaleCart();
      // UI/UX: vai para a tela de "Venda concluída"
      const pmLabel = voucherInfo && voucherAmountCents > 0
        ? voucherRemainderTotal > 0.004
          ? `Vale-crédito + ${splitMode ? "dividido" : PDV_METHODS.find(p => p.id === paymentMethod)?.label || paymentMethod}`
          : "Vale-crédito"
        : splitMode
          ? "Dividido"
          : (PDV_METHODS.find(p => p.id === paymentMethod)?.label || paymentMethod || "—");
      setLastSale({
        total: finalTotal,
        paymentMethodLabel: pmLabel,
        cashReceived: paymentMethod === "dinheiro" && !splitMode ? (parseBRL(cashReceived) || null) : null,
        troco: paymentMethod === "dinheiro" && !splitMode && !trocoNegativo ? troco : null,
        orderId: orderId ?? null,
        saleNumber: null,
        offlineQueued: offlineQueued === true,
      });
      // Número da venda (orders.order_number já existe; a tela de
      // sucesso é que nunca mostrava): leitura best-effort — sem
      // número gravado, mostra o código curto, sem travar a venda.
      if (orderId && !offlineQueued) {
        void (async () => {
          try {
            const { data } = await (supabase as any)
              .from("orders")
              .select("order_number")
              .eq("id", orderId)
              .maybeSingle();
            const n = Number(data?.order_number);
            if (Number.isFinite(n) && n > 0) {
              setLastSale((prev) =>
                prev && prev.orderId === orderId ? { ...prev, saleNumber: n } : prev,
              );
            }
          } catch { /* código curto já está na tela */ }
        })();
      }
      setCheckoutStep("success");
      setOrderDone(true);
      // Refresca o dashboard "Agora" após cada venda concluída.
      queryClient.invalidateQueries({ queryKey: ["pdv-now", currentSession?.id] });
      // Fase 6 (L14): baixa de estoque com retry — antes era fire-and-forget,
      // se a rede caísse o estoque nunca baixava.
      const decrementWithRetry = async (
        rpcName: string,
        params: Record<string, any>,
        itemName: string
      ): Promise<boolean> => {
        for (let attempt = 1; attempt <= STOCK_DECREMENT_MAX_ATTEMPTS; attempt++) {
          try {
            const { data: ok, error } = await supabase.rpc(rpcName as any, params);
            if (error) throw error;
            if (ok === false) {
              toast.warning(`Estoque insuficiente: ${itemName}`);
              return true; // sem estoque é resposta válida, não retry
            }
            return true;
          } catch (e) {
            console.error(`[PDV] Falha na baixa de estoque (tentativa ${attempt}/${STOCK_DECREMENT_MAX_ATTEMPTS}):`, itemName, e);
            if (attempt === STOCK_DECREMENT_MAX_ATTEMPTS) {
              toast.error(`Não foi possível baixar o estoque de "${itemName}". Verifique manualmente.`);
              return false;
            }
            await new Promise((r) => setTimeout(r, STOCK_DECREMENT_RETRY_BASE_MS * attempt));
          }
        }
        return false;
      };
      // Controle de estoque: decrementa estoque de produtos normais vendidos
      // (CartItem usa `id` como id do produto.)
      // Fase 2 (L-02a/L-02b): quando a RPC já baixou (stockDecremented) ou a
      // venda foi enfileirada (offlineQueued — a baixa acontece no flush),
      // pula a baixa client-side: sem o gate, a venda offline falhava por FK
      // (orderId provisório) e a venda normal baixava 2×.
      const skipClientDecrement = stockDecremented === true || offlineQueued === true;
      // Item 1 CRÍTICO (boutique 20/12): a variante baixava DUAS vezes —
      // pdv_finalize_sale já baixa dentro da transação
      // (pdv_decrement_order_items -> apparel_decrement_sale_internal,
      // com claim por linha) e este onSuccess chamava
      // apparel_adjust_stock de novo, SEM o gate que o produto comum
      // já tinha. Vender 1 M Preto: 5 -> 3. Agora a variante segue a
      // MESMA regra: só baixa no cliente se o servidor não baixou nem
      // enfileirou (caminho legado), e com ref do pedido para o claim.
      const apparelItems = cart.filter((i) => (i.metadata as any)?.apparel_variant_id);
      if (!skipClientDecrement) {
        for (const it of apparelItems) {
          await decrementWithRetry(
            "apparel_adjust_stock",
            {
              _variant_id: (it.metadata as any).apparel_variant_id,
              _delta: -Math.abs(it.quantity),
              _reason: "sale",
              _ref_order_id: orderId || null,
              _note: orderId ? `pdv_sale_client:${orderId}` : null,
            },
            it.name
          );
        }
      }
      if (apparelItems.length) {
        queryClient.invalidateQueries({ queryKey: ["apparel-variants", store?.id] });
      }
      const regularItems = cart.filter((i) => !(i.metadata as any)?.apparel_variant_id && i.id);
      if (!skipClientDecrement) {
        for (const it of regularItems) {
          await decrementWithRetry(
            "stock_decrement_sale",
            {
              _product_id: it.id,
              _quantity: Math.abs(it.quantity),
              _order_id: orderId || null,
            },
            it.name
          );
        }
      }
      if (regularItems.length) {
        queryClient.invalidateQueries({ queryKey: ["stock-list"] });
        queryClient.invalidateQueries({ queryKey: ["low-stock"] });
        // Fase 3 ficha técnica: avisa se algum ingrediente zerou/ficou baixo
        try {
          const { data: alerts } = await (supabase as any).rpc("get_recipe_stock_alerts", {
            _product_ids: regularItems.map((i) => i.id),
          });
          if (alerts && alerts.length > 0) {
            const nomes = alerts.map((a: any) =>
              `${a.ingredient_name} (${a.is_zero ? "zerou" : `${a.quantity} ${a.unit} restantes`})`
            ).join(", ");
            toast.warning(`Estoque de ingrediente: ${nomes}`, { duration: 6000 });
          }
        } catch {
          // Não bloqueia a venda se o alerta falhar
        }
      }
      // Item 1: a baixa de estoque client-side terminou depois da
      // invalidação do checkout — invalida de novo para o Estoque não
      // ficar com a quantidade de antes da baixa.
      invalidatePdvFreshData(queryClient);
      queryClient.invalidateQueries({ queryKey: ["pdv-voucher-history", store?.id] });
      queryClient.invalidateQueries({ queryKey: ["apparel-variants", store?.id] });
      queryClient.invalidateQueries({ queryKey: ["apparel-products", store?.id] });
      queryClient.invalidateQueries({ queryKey: ["stock-variants", store?.id] });
      if (voucherInfo && voucherAmountCents > 0) {
        const remaining = voucherInfo.balanceCents - voucherAmountCents;
        toast.success(
          remaining > 0
            ? `Vale ${voucherInfo.code} usado — saldo restante ${formatBRL(remaining / 100)}.`
            : `Vale ${voucherInfo.code} usado por completo.`,
        );
      }
      clearVoucher();
      // Fase 4.2 Boutique — CRM do cliente
      if (isApparel && store?.id && orderId) {
        (async () => {
          try {
            const phone = apparelCustomer.phone.trim();
            if (phone) {
              // Anexa telefone/nome ao pedido criado (usado depois pela devolução)
              try {
                await (supabase as any).rpc("store_set_order_customer_contact", {
                  _order_id: orderId,
                  _customer_phone: phone,
                  _customer_name: apparelCustomer.name || null,
                });
              } catch {}
              await (supabase as any).rpc("apparel_touch_customer", {
                _store_id: store.id,
                _phone: phone,
                _name: apparelCustomer.name || null,
                _preferred_size: null,
                _amount: Math.max(0, finalTotal),
              });
            }
            // Vale já foi resgatado na transação da venda (ledger);
            // nada de baixa pós-venda best-effort aqui.
          } catch (e) { console.warn("[Boutique] CRM post-sale skipped:", e); }
          setApparelCustomer({ phone: "", name: "" });
        })();
      }
    },
      onClearScheduled: () => {
        // A venda já foi limpa no onSuccess (item 11) — nada a fazer aqui;
        // o timer do checkout nunca apaga uma venda nova.
      },
      // Item 12 (reaberto): o checkout entrega o cupom em vez de abrir
      // o preview de impressão sobre a tela de sucesso; guardamos o job
      // e imprimimos na saída da tela (handleNewSale/montagem/aba).
      onAutoPrintReady: (job) => stashPendingReceipt(job),
      onEmptiesFlowStart: ({ orderId, items }) =>
        setEmptiesFlow({ step: "lookup", orderId, items }),
    });
    } finally {
      finalizingRef.current = false;
      // PINs morrem com o gesto: retry pede de novo.
      cashManagerPinRef.current = null;
      voucherManagerPinRef.current = null;
    }
  };

  // ── Movimentação ──
  const handleMoviment = async (type: "sangria" | "suprimento") => {
    if (!currentSession || !store?.id) { toast.error("Abra o caixa antes de lançar sangria ou suprimento."); return; }
    const amount = parseBRL(movValue);
    if (amount <= 0) { toast.error("Valor inválido."); return; }
    if (!movReason) {
      toast.error(type === "sangria" ? "Selecione o motivo da sangria." : "Selecione o motivo do suprimento."); return;
    }

    // A2: chave de idempotência estável por gesto — duplo clique/retry do
    // mesmo movimento (tipo/valor/motivo/descrição/turno) reutiliza a chave
    // e o servidor devolve o movimento já criado em vez de duplicar.
    const sig = [type, amount, movReason, movDesc, currentSession.id].join("|");
    const key = movementKeyFor(sig, movementKeyRef.current);
    movementKeyRef.current = key;

    // Sangria/suprimento: PIN conforme a configuração do gerente
    // (padrão: sangria sim, suprimento não). Quando exigido, o PIN é
    // reapresentado à RPC, que verifica e grava o autorizador.
    // Aba do gerente: ação desligada na configuração entra direto,
    // sem PIN (o servidor obedece à mesma configuração).
    if (!managerPinRequired((store as any)?.settings, type)) {
      void doInsertMovement(type, amount, null, key.uuid, null);
      return;
    }
    pendingSangria.current = (managerId: string, managerPin?: string, managerName?: string) => {
      void doInsertMovement(type, amount, managerPin ?? null, key.uuid, {
        id: managerId,
        name: managerName || "",
      });
    };
    setManagerGateOpen(true);
  };

  const doInsertMovement = async (
    type: "sangria" | "suprimento",
    amount: number,
    managerPin: string | null,
    clientUuid: string,
    authorizedBy?: { id: string; name: string } | null,
  ) => {
    if (!currentSession || !store?.id) return;
    setLoading(true);
    try {
      const fullDesc = [movReason, movDesc].filter(Boolean).join(" — ") ||
        (type === "sangria" ? "Sangria" : "Suprimento");
      // A2/F9: sangria/suprimento pela RPC pdv_record_movement — idempotência
      // por client_uuid + PIN de gerente (quando a configuração exige) verificado no servidor.
      // recordMovement LANÇA quando o banco recusa: sem aceite, sem
      // confirmação, sem comprovante e sem fechar o modal.
      const movement = await recordMovement(
        async (payload) => {
          const { data, error } = await supabase.rpc("pdv_record_movement" as any, { _payload: payload } as any);
          return { data, error };
        },
        {
          storeId: store.id,
          sessionId: currentSession.id,
          type,
          amount,
          description: fullDesc,
          reasonCategory: movReason || null,
          operatorId: pdvOperator?.id ?? null,
          managerPin,
          clientUuid,
        },
      );
      // Item 2: evento com operador, autorizador, valor e motivo.
      void logPdvAuditEvent({
        storeId: store.id,
        eventType: type,
        operatorId: pdvOperator?.id ?? null,
        operatorName: pdvOperator?.name ?? operatorName ?? null,
        authorizedById: authorizedBy?.id ?? null,
        authorizedByName: authorizedBy?.name || null,
        amount,
        reason: movReason || null,
        detail: fullDesc,
        referenceId: movement.movementId,
        sessionId: currentSession.id,
      });
      queryClient.invalidateQueries({ queryKey: ["pdv-movements", currentSession.id] });
      // Item 1: sangria/suprimento muda gaveta, extrato e conferência.
      invalidatePdvFreshData(queryClient);
      toast.success(type === "sangria" ? `Sangria de ${formatBRL(amount)}` : `Suprimento de ${formatBRL(amount)}`);
      // Comprovante impresso — auditoria física ao lado do caixa.
      try {
        const settingsObj = (store as any)?.settings || {};
        printMovementReceipt(
          {
            type,
            amount,
            reason: movReason,
            description: movDesc,
            operator: pdvOperator?.name || user?.email || null,
            sessionOpenedAt: currentSession.opened_at,
          },
          store?.name || "Loja",
          {
            paperWidth: settingsObj.print_paper_width === 58 ? 58 : 80,
            storePhone: (store as any)?.phone || null,
            storeCnpj: (store as any)?.cnpj || null,
          },
        );
      } catch (e) { console.warn("print movement receipt", e); }
      setMovModal(null); setMovValue(""); setMovDesc(""); setMovReason("");
      movementKeyRef.current = null;
    } catch (e: any) { toast.error(pdvErrorMessage(e)); }
    finally { setLoading(false); }
  };

  // ── Iniciar fechamento ──
  const handleIniciarFechamento = async () => {
    if (!currentSession) return;
    setLoading(true);
    try {
      const { data, error } = await supabase.rpc("get_pdv_session_summary" as any, { _session_id: currentSession.id });
      if (error) throw error;
      setSessionSummary(data);
      setScreen("fechamento");
    } catch { toast.error("Erro ao carregar resumo."); }
    finally { setLoading(false); }
  };

  // ── Fechar caixa (delegado a usePdvSession) ──
  // A3: o PIN do gerente chega da PdvFechamentoScreen e é revalidado no
  // servidor pela RPC pdv_close_session.
  const handleFecharCaixa = async (
    managerPin: string,
    justification?: string,
    manager?: { id: string; name: string },
    disposition?: "quebra_caixa" | "proximo_turno",
  ) => {
    if (!currentSession) return { ok: false, error: "session_not_found" };
    // Snapshot dos dados ANTES de fechar (a sessão some do estado após ok).
    // D1: o Relatório Z usa a MESMA fonte da tela de fechamento — a RPC
    // get_pdv_session_summary (sessionSummary). Sem fallback para os totais
    // do PdvPage (turnoVendido/turnoVendasCount): eles contam diferente
    // (movimentos) e o Z saía se contradizendo com o fechamento
    // (total R$ 150 / 3 vendas / esperado R$ 140). Se a RPC falhou, a tela
    // de fechamento nem abre — aqui, 0 é falha visível, não número errado.
    const snapshot = {
      sessionId: currentSession.id,
      openedAt: currentSession.opened_at,
      openingAmount: Number(currentSession.opening_amount) || 0,
      totalSales: Number(sessionSummary?.total_sales) || 0,
      totalOrders: Number(sessionSummary?.total_orders) || 0,
      byPayment: (sessionSummary?.by_payment as Record<string, number>) || {},
      sangrias: turnoSangrias,
      suprimentos: turnoSuprimentos,
      expectedCash: saldoEsperado,
      countedCash: parseBRL(closingAmount),
      blindClose,
    };
    const result = await closeSession({
      countedAmount: parseBRL(closingAmount),
      blindClose,
      denominationCounts,
      managerPin,
      // Item 3: justificativa da divergência + autorizador/operador
      // para o servidor e para a Auditoria.
      justification,
      manager: manager ?? null,
      operator: pdvOperator
        ? { id: pdvOperator.id, name: pdvOperator.name }
        : null,
      operatorName,
      disposition: disposition ?? null,
    });
    if ((result as any)?.ok) {
      // Z com os números do servidor quando ele respondeu (esperado
      // recalculado lá, destino e executor gravados); no caminho de
      // timeout recuperado, vale o snapshot da tela.
      const serverExpected = Number((result as any)?.expected_amount);
      const serverDifference = Number((result as any)?.closing_difference);
      const zExpected = Number.isFinite(serverExpected)
        ? serverExpected
        : snapshot.expectedCash;
      const zDifference = Number.isFinite(serverDifference)
        ? serverDifference
        : snapshot.countedCash - zExpected;
      // Relatório Z — cupom padrão do mercado. Best-effort (não bloqueia).
      const settingsObj = (store as any)?.settings || {};
      const paymentLabels = Object.fromEntries(
        PDV_METHODS.map((m: any) => [m.id, m.label]),
      );
      const ticketMedio = snapshot.totalOrders > 0
        ? snapshot.totalSales / snapshot.totalOrders
        : 0;
      const zInput = {
        sessionId: snapshot.sessionId,
        openedAt: snapshot.openedAt,
        closedAt: new Date().toISOString(),
        operator:
          (result as any)?.closed_by_name ||
          pdvOperator?.name ||
          operatorName,
        openingAmount: snapshot.openingAmount,
        totalSales: snapshot.totalSales,
        totalOrders: snapshot.totalOrders,
        ticketMedio,
        byPayment: snapshot.byPayment,
        paymentLabels,
        sangrias: snapshot.sangrias,
        suprimentos: snapshot.suprimentos,
        expectedCash: zExpected,
        countedCash: snapshot.countedCash,
        difference: zDifference,
        justification: justification?.trim() || null,
        disposition:
          (result as any)?.closing_disposition ?? disposition ?? null,
        blindClose: snapshot.blindClose,
      };
      try {
        printZReport(
          zInput,
          store?.name || "Loja",
          {
            paperWidth: settingsObj.print_paper_width === 58 ? 58 : 80,
            storePhone: (store as any)?.phone || null,
            storeCnpj: (store as any)?.cnpj || null,
          },
        );
      } catch (e) { console.warn("print Z report", e); }
      // Guarda o resumo para o cartão pós-fechamento (relatório + reimpressão).
      // Item 1: caixa fechado — Financeiro/Relatórios não podem abrir
      // mostrando o turno como aberto a partir do cache.
      invalidatePdvFreshData(queryClient);
      setLastClosedSession({ sessionId: snapshot.sessionId, zInput });
      setSessionSummary(null);
      clearSale();
      // Fase 3: fechar o caixa encerra a sessão do operador (exige novo PIN na próxima abertura).
      setPdvOperator(null);
      setClosingCountLock(null);
      setDenominationCounts({});
      setClosingAmount("");
    }
    return result as { ok: boolean; error?: string; message?: string };
  };

  // ── Totais do turno ──
  // Pedidos cancelados: excluir seus movimentos dos totais (evita "falta" fantasma no caixa).
  // D2: união do movimento type='cancellation' com orders.status='cancelado' —
  // a RPC pdv_cancel_sale vive só no banco e ainda não se provou que ela insere
  // o movimento (Fase 5/P1); com as duas fontes, o cancelado some dos totais
  // qualquer que seja a fonte que existir no banco.
  const canceledOrderIds = getCanceledOrderIds(movements, sessionOrders);
  const turnoVendido = sumMoney(movements.filter(m => m.type === "sale" && !canceledOrderIds.has((m as any).order_id)).map(m => m.amount));
  const turnoDinheiro = sumMoney(movements.filter(m => m.type === "sale" && m.payment_method === "dinheiro" && !canceledOrderIds.has((m as any).order_id)).map(m => m.amount));
  const turnoSangrias = sumMoney(movements.filter(m => m.type === "sangria").map(m => m.amount));
  const turnoSuprimentos = sumMoney(movements.filter(m => m.type === "suprimento").map(m => m.amount));
  // Reembolso em dinheiro sai da gaveta (cancelamento devolve);
  // Pix/cartão/vale não mexem no esperado.
  const turnoReembolsosDinheiro = sumMoney(
    movements
      .filter(m => (m.type === "refund" || m.type === "refund_cancel") && m.payment_method === "dinheiro")
      .map(m => (m.type === "refund" ? m.amount : -Number(m.amount || 0))),
  );
  const saldoEsperado = addMoney((currentSession?.opening_amount ?? 0), turnoDinheiro, turnoSuprimentos, -turnoSangrias, -turnoReembolsosDinheiro);

  // ── Item 7: teto de gaveta ──
  // Teto da loja (settings.pdv_drawer_limit; null = desligado) sobre o
  // MESMO saldoEsperado do fechamento — sem conta paralela.
  const drawerLimit = parseDrawerLimit((store as any)?.settings);
  const drawerState: ReturnType<typeof drawerLimitState> = currentSession
    ? drawerLimitState(saldoEsperado, drawerLimit)
    : "off";
  const lastSangriaAt =
    movements
      .filter((m) => m.type === "sangria")
      .map((m) => m.created_at as string)
      .sort()
      .pop() ?? null;
  // Hotfix 19/12: nunca comparar sessionId com optional chaining dos
  // dois lados — null === null casava e `.at` derrubava a tela.
  const drawerReleasedAt = resolveDrawerReleasedAt({
    local: drawerReleasedAtLocal,
    sessionId: currentSession?.id,
    persisted: drawerReleasedAtPersisted,
  });
  const drawerManagerReleased = isManagerReleaseValid({
    releasedAt: drawerReleasedAt,
    lastSangriaAt,
  });
  const cashBlockedNow = drawerCashBlocked(drawerState, drawerManagerReleased);

  // UI/UX: pode confirmar o pagamento? (lógica era do PdvCartSection)
  // Item 1 (reteste 22h): com dinheiro bloqueado, o Confirmar NÃO
  // confirma venda em dinheiro nem dividida com parte em dinheiro —
  // Pix/cartão (parte em dinheiro zero) confirma normal.
  const splitTotalConfirm = (splitPayments || []).reduce((s, p) => s + Number(p.amount || 0), 0);
  const splitCompleteConfirm = splitMode && Math.abs(splitTotalConfirm - voucherRemainderTotal) < 0.01;
  const currentSaleCashBlocked = cashSaleBlocked({
    state: drawerState,
    cashPortion: cashPortionOfSale({
      splitMode,
      splitPayments,
      paymentMethod,
      finalTotal: voucherRemainderTotal,
    }),
    managerReleased: drawerManagerReleased,
  });
  // Troco/falta sobre o RESTANTE depois do vale (vale não é
  // dinheiro), pela regra única em centavos: recebido R$ 24,99
  // numa falta de R$ 25 falta R$ 0,01 — sem tolerância de float.
  const paymentCalc = pdvPaymentCalc({
    totalCents: pdvToCents(finalTotal),
    voucherAppliedCents: voucherAmountCents,
    cashReceivedCents: cashReceived ? pdvToCents(cashVal) : null,
  });
  const voucherTroco = pdvFromCents(
    paymentCalc.changeCents - paymentCalc.missingCents,
  );
  const voucherTrocoNegativo =
    paymentMethod === "dinheiro" &&
    !splitMode &&
    !!cashReceived &&
    paymentCalc.missingCents > 0;
  // Item 1 (resíduos 23h): faixa do valor recebido (só dinheiro sem
  // divisão tem "recebido"). Limite da loja em
  // settings.pdv_cash_received_limit (padrão R$ 1.000).
  const cashReceivedLimit = parseCashReceivedLimit(
    (store as any)?.settings,
  );
  const cashGuard =
    paymentMethod === "dinheiro" && !splitMode && cashReceived
      ? cashReceivedGuard({
          total: voucherRemainderTotal,
          cashReceived: cashVal,
          limit: cashReceivedLimit,
        })
      : null;
  const cashWarningText = cashGuard
    ? cashReceivedWarning({
        tier: cashGuard.tier,
        formattedTotal: formatBRL(voucherRemainderTotal),
        formattedReceived: formatBRL(cashVal),
        formattedTroco: formatBRL(cashGuard.troco),
        formattedLimit: formatBRL(cashReceivedLimit),
        formattedMax: formatBRL(MAX_CASH_RECEIVED),
      })
    : null;
  const cashFooterReason = cashGuard
    ? cashReceivedFooterReason({
        tier: cashGuard.tier,
        confirmed: cashConfirmed,
        formattedMax: formatBRL(MAX_CASH_RECEIVED),
      })
    : null;
  const voucherConfirmOk =
    (!voucherCode.trim() && !voucherInfo) ||
    (!!voucherInfo && voucherAmountCents > 0 && !voucherBlockReason(voucherInfo));
  const canConfirmPayment =
    !loading && !checkoutLoading && !orderDone && cart.length > 0 &&
    !currentSaleCashBlocked &&
    !cashGuard?.invalid &&
    (!cashGuard?.needsConfirmation || cashConfirmed) &&
    voucherConfirmOk &&
    (splitMode
      ? splitCompleteConfirm || voucherRemainderTotal <= 0.004
      : voucherRemainderTotal <= 0.004
        ? voucherAmountCents > 0
        : (!!paymentMethod && !voucherTrocoNegativo));
  // Registra alerta/bloqueio na Auditoria ao CRUZAR o limite nesta
  // página (transição observada). Montar a página já acima do teto não
  // registra de novo — o cruzamento foi registrado quando aconteceu.
  // Tolerante sem a migration: recordDrawerEvent não lança.
  const prevDrawerStateRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevDrawerStateRef.current;
    prevDrawerStateRef.current = drawerState;
    if (!prev || prev === drawerState) return;
    if (!store?.id || !currentSession?.id || drawerLimit === null) return;
    const kind =
      drawerState === "bloqueio"
        ? ("bloqueio_dinheiro" as const)
        : drawerState === "alerta" && prev === "ok"
          ? ("alerta_teto" as const)
          : null;
    if (!kind) return;
    void recordDrawerEvent(
      async (payload) => {
        const { data, error } = await supabase.rpc(
          "pdv_record_drawer_event" as any,
          { _payload: payload } as any,
        );
        return { data, error };
      },
      {
        storeId: store.id,
        sessionId: currentSession.id,
        kind,
        drawerBalance: saldoEsperado,
        drawerLimit,
        operatorId: pdvOperator?.id ?? null,
        managerPin: null,
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawerState, currentSession?.id]);

  // ── Ticket médio do turno ──
  // Conta VENDAS (pedidos distintos), não movimentos: a venda dividida gera
  // um movimento por forma de pagamento, mas é uma venda só.
  const turnoVendasCount = (() => {
    const saleMovs = movements.filter(m => m.type === "sale" && !canceledOrderIds.has((m as any).order_id));
    const orderIds = new Set<string>();
    let semPedido = 0;
    saleMovs.forEach(m => {
      const oid = (m as any).order_id as string | null;
      if (oid) orderIds.add(oid); else semPedido += 1;
    });
    return orderIds.size + semPedido;
  })();
  const ticketMedio = turnoVendasCount > 0 ? turnoVendido / turnoVendasCount : 0;

  // ── Atalhos de teclado (PDV profissional) ──
  // Bug P0 corrigido: usa functional updater para não depender de `paymentMethod`
  // no closure — antes o F4 podia ciclar a partir de um valor stale.
  const cyclePayment = useCallback(() => {
    // Item 1: atalho de teclado também não pousa em Dinheiro bloqueado.
    const ids = PDV_METHODS.map(m => m.id).filter(
      (id) => !(cashBlockedNow && id === "dinheiro"),
    );
    setPaymentMethod((prev: string) => {
      if (!prev || !ids.includes(prev)) return ids[0];
      const idx = ids.indexOf(prev);
      return ids[(idx + 1) % ids.length];
    });
  }, [setPaymentMethod, cashBlockedNow]);

  usePdvShortcuts({
    enabled: screen === "venda" && tab === "venda",
    onSearchFocus: () => searchInputRef.current?.focus(),
    onToggleDiscount: () => setShowDiscount(v => !v),
    onCyclePayment: cyclePayment,
    onFinalize: () => {
      if (cart.length > 0 && !loading && !orderDone) handleVenda();
    },
    onClearSale: () => {
      // 2a: abre o portão também com a venda vazia quando há comanda
      // selecionada — sem isso, a mesa ocupada só pela seleção ficava presa.
      if (cart.length > 0 || selectedTabId) { setRemovalReason(EMPTY_DISCOUNT_REASON); setClearGateOpen(true); }
    },
    onHelp: () => setShowShortcuts(true),
    onSangria: () => setMovModal("sangria"),
    onSuprimento: () => setMovModal("suprimento"),
    onCloseSession: () => { if (!loading) handleIniciarFechamento(); },
  });

  // ── Código de barras: leitor USB/Bluetooth (HID) e câmera ──
  // Barcode (EAN) exato primeiro, depois código curto/id exatos e só então
  // o fallback por nome — ver findProductByScan em @/lib/barcode.
  const handleBarcodeScan = useCallback((code: string) => {
    const found = findProductByScan(products, code);
    // Item 3: modelo boutique não vende como simples pelo bipe no
    // segmento comum (e vice-versa) — grade é obrigatória.
    if (found && !isApparel && productTypeOf(found as any) === "variant_model") {
      toast.error(`${found.name} é modelo com grade (tamanho/cor): venda pela boutique, escolhendo a variante.`);
      return;
    }
    if (found) {
      // Mesma trava de esgotado do card (PdvProductCard.handleAdd).
      const stock = stockMap?.get(found.id);
      if (stock?.track_stock === true && Number(stock.quantity) <= 0) {
        toast.error(`${found.name} está esgotado`);
        return;
      }
      // Adiciona direto ao carrinho (sem abrir modal de adicionais)
      addScannedProduct(found);
      toast.success(`+ ${found.name}`, { duration: 1200 });
    } else {
      // Sem dono: oferece vincular a um produto existente em vez de só
      // avisar — o próximo bipe já cai direto na venda.
      setPendingBarcode(code.trim());
    }
  }, [products, addScannedProduct, stockMap, isApparel, productTypeOf]);

  usePdvBarcodeScanner(handleBarcodeScan, screen === "venda" && tab === "venda");

  // ─────────────────────────────────────────────────────────────────────────
  // LOADING
  // ─────────────────────────────────────────────────────────────────────────

  if (screen === "loading") return (
    <div className="min-h-dvh bg-background flex items-center justify-center">
      {storeFetched && !store ? (
        isAdmin ? (
          <div className="max-w-sm w-full px-6 py-8">
            <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-muted flex items-center justify-center">
              <Layers className="h-7 w-7 text-primary" />
            </div>
            <h1 className="text-lg font-black text-foreground mb-1 text-center">Escolher loja</h1>
            <p className="text-xs text-muted-foreground mb-5 text-center">
              Modo super admin — selecione qual loja operar no PDV.
            </p>
            <div className="max-h-[60vh] overflow-y-auto space-y-2">
              {(adminStores || []).map((s: any) => (
                <button
                  key={s.id}
                  onClick={() => {
                    try {
                      localStorage.setItem(ADMIN_STORE_KEY, s.id);
                      localStorage.removeItem("pdv_store_v1");
                    } catch {}
                    setAdminStoreId(s.id);
                    queryClient.removeQueries({ queryKey: ["pdv-store"] });
                  }}
                  className="w-full text-left bg-card border border-border rounded-xl px-4 py-3 hover:border-primary transition-colors"
                >
                  <div className="font-bold text-sm text-foreground truncate">{s.name}</div>
                  <div className="text-xs text-muted-foreground">{s.status}</div>
                </button>
              ))}
              {adminStores && adminStores.length === 0 && (
                <p className="text-xs text-muted-foreground text-center py-4">Nenhuma loja cadastrada.</p>
              )}
            </div>
          </div>
        ) : (
          <div className="max-w-sm text-center px-6 py-10">
            <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-muted flex items-center justify-center">
              <Lock className="h-8 w-8 text-muted-foreground" />
            </div>
            <h1 className="text-lg font-black text-foreground mb-1">PDV indisponível</h1>
            <p className="text-sm text-muted-foreground mb-5">
              Nenhuma loja ativa vinculada a este usuário. Faça login com a conta do lojista
              ou entre em contato com o administrador.
            </p>
            <button
              onClick={() => navigate("/admin")}
              className="bg-primary text-primary-foreground font-bold px-5 py-2.5 rounded-xl text-sm"
            >
              Voltar ao painel
            </button>
          </div>
        )
      ) : (
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      )}
    </div>
  );

  // Sem trial (documento já usou o teste) e sem pagamento também não
  // libera o PDV: só assina via Pix ou o acesso para, sem dívida.
  // P0: com o caixa aberto nunca bloqueia — termina a venda, sangria e
  // fecha normalmente. O bloqueio vale para abrir um novo caixa.
  const isPdvTrialExpired =
    !isAdmin &&
    !currentSession &&
    storePlan.planType === "pdv_only" &&
    !storePlan.isInTrial &&
    storePlan.monthlyFee > 0 &&
    !storePlan.lastBilledAt;
  if (isPdvTrialExpired && store?.id) {
    // Loja nova sem trial (documento que já usou o teste) faz o
    // primeiro passo antes da trava: produto e checklist nascem,
    // o caixa não finge abrir e a tela de assinar assume depois.
    return (
      <>
        {onboardingModalEl}
        <TrialExpiredGuard storePlan={storePlan} storeId={store.id}>
          <></>
        </TrialExpiredGuard>
      </>
    );
  }

  if (showPdvUpsell) {
    return (
      <PdvUpsellScreen
        storeId={store.id}
        monthlyPrice={pdvAccess.monthlyPrice}
        onBack={() => navigate("/admin")}
      />
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // TELA 1 — ABERTURA
  // ─────────────────────────────────────────────────────────────────────────

  if (screen === "abertura") return (
    noSessionView && store?.id ? (
      <div className="pdv-shell min-h-dvh bg-background flex flex-col">
        <header className="h-14 border-b border-border flex items-center px-4 gap-3 bg-card shrink-0">
          <button onClick={() => setNoSessionView(null)} className="p-1.5 rounded-xl hover:bg-muted transition-colors">
            <ArrowLeft className="h-5 w-5" />
          </button>
          <BarChart3 className="h-5 w-5 text-primary" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold truncate">{store?.name}</p>
            <p className="text-xs text-muted-foreground">{noSessionView === "estoque" ? "Estoque" : noSessionView === "configuracoes" ? "Configurações" : "Financeiro"} · Caixa fechado</p>
          </div>
        </header>
        <div className="flex-1 overflow-y-auto">
          <PdvManagerGate
            storeId={store.id}
            area={noSessionView}
            title={noSessionView === "estoque" ? "Estoque" : noSessionView === "configuracoes" ? "Configurações" : "Financeiro"}
            operator={pdvOperator}
          >
            {noSessionView === "estoque" ? (
              <StockTab storeId={store.id} isPdvOnlyStore={pdvAccess.source === "pdv_only"} segment={pdvSegment.segment} operatorId={pdvOperator?.id ?? null} operatorName={pdvOperator?.name ?? null} />
            ) : noSessionView === "configuracoes" ? (
              // Caixa fechado é justamente quando o segmento pode
              // trocar: Configurações alcançável da abertura, atrás
              // do mesmo gate de gerente da aba da venda.
              <PdvStoreSettingsPanel
                storeId={store.id}
                cashOpen={!!currentSession}
                cartItemCount={cart.length}
                outboxCount={outboxCount}
              />
            ) : (
              <PdvFinanceiro storeId={store.id} storeName={store.name || ""} onPayClick={pdvAccess.source === "pdv_only" ? () => { setNoSessionView(null); setPlanNoSession(true); } : undefined} />
            )}
          </PdvManagerGate>
        </div>
      </div>
    ) : planNoSession && store?.id ? (
      <div className="pdv-shell min-h-dvh bg-background flex flex-col">
        <header className="h-14 border-b border-border flex items-center px-4 gap-3 bg-card shrink-0">
          <button onClick={() => setPlanNoSession(false)} className="p-1.5 rounded-xl hover:bg-muted transition-colors">
            <ArrowLeft className="h-5 w-5" />
          </button>
          <BarChart3 className="h-5 w-5 text-primary" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold truncate">{store?.name}</p>
            <p className="text-xs text-muted-foreground">Meu Plano · Caixa fechado</p>
          </div>
        </header>
        <div className="flex-1 overflow-y-auto">
          <PdvManagerGate storeId={store.id} area="meu_plano" title="Meu Plano" operator={pdvOperator}>
            <StoreSubscription storeId={store.id} storeName={store.name || ""} />
          </PdvManagerGate>
        </div>
      </div>
    ) : reportsNoSession && store?.id ? (
      <div className="pdv-shell min-h-dvh bg-background flex flex-col">
        <header className="h-14 border-b border-border flex items-center px-4 gap-3 bg-card shrink-0">
          <button onClick={() => { setReportsNoSession(false); setSelectedSessionId(null); }} className="p-1.5 rounded-xl hover:bg-muted transition-colors">
            <ArrowLeft className="h-5 w-5" />
          </button>
          <BarChart3 className="h-5 w-5 text-primary" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold truncate">{store?.name}</p>
            <p className="text-xs text-muted-foreground">Relatórios · Caixa fechado</p>
          </div>
        </header>
        <div className="flex-1 overflow-y-auto">
          <PdvManagerGate storeId={store.id} area="relatorios" title="Relatórios" operator={pdvOperator}>
            <PdvRelatorios storeId={store.id} sessionId={selectedSessionId || undefined} />
          </PdvManagerGate>
        </div>
      </div>
    ) : (
      <>
        {/* Cartão pós-fechamento: atalhos para relatório do turno e reimpressão */}
        {lastClosedSession && (
          <div className="shrink-0 border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <p className="flex-1 text-sm font-bold">Caixa fechado com sucesso.</p>
              <button
                onClick={() => setLastClosedSession(null)}
                aria-label="Dispensar"
                className="p-1.5 rounded-xl hover:bg-muted transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-2 flex gap-2">
              <button
                onClick={handleViewClosedSessionReport}
                className="flex-1 h-10 rounded-xl bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity"
              >
                <BarChart3 className="h-4 w-4" /> Ver relatório do turno
              </button>
              <button
                onClick={handleReprintClosedSession}
                className="flex-1 h-10 rounded-xl border border-border bg-card text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-muted/50 transition-colors"
              >
                <Printer className="h-4 w-4" /> Imprimir resumo
              </button>
            </div>
          </div>
        )}
        {implantacaoChecklistEl}
        {onboardingModalEl}
        <PdvAberturaScreen
          storeName={store?.name}
          storeId={store?.id}
          openingAmount={openingAmount}
          setOpeningAmount={setOpeningAmount}
          onOpen={handleAbrirCaixa}
          openingLimit={parseOpeningLimit((store as any)?.settings)}
          lastClosingAmount={lastClosingAmount}
          managerPinForDifference={managerPinRequired((store as any)?.settings, "fechar_com_diferenca")}
          loading={sessionLoading || loading}
          onViewReports={() => { setSelectedSessionId(null); setReportsNoSession(true); }}
          onViewPlan={pdvAccess.source === "pdv_only" ? () => setPlanNoSession(true) : undefined}
          onViewProducts={() => navigate("/admin/cardapio")}
          onViewStock={() => setNoSessionView("estoque")}
          onViewFinance={() => setNoSessionView("financeiro")}
          onViewSettings={() => setNoSessionView("configuracoes")}
          showSignOut={pdvAccess.source === "pdv_only"}
          isPdvOnly={pdvAccess.source === "pdv_only"}
        />
      </>
    )
  );

  // ─────────────────────────────────────────────────────────────────────────
  // TELA 3 — FECHAMENTO
  // ─────────────────────────────────────────────────────────────────────────

  if (screen === "fechamento") return (
    <>
    {/* Trial vencido no meio do turno: aviso persistente também no
        fechamento, sem impedir fechar — o bloqueio é o próximo caixa. */}
    {store?.id && (
      <TrialCountdownBanner storePlan={storePlan} storeId={store.id} openShift />
    )}
    <PdvFechamentoScreen
      currentSession={currentSession}
      storeId={store?.id}
      sessionSummary={sessionSummary}
      closingAmount={closingAmount}
      setClosingAmount={setClosingAmount}
      saldoEsperado={saldoEsperado}
      turnoSangrias={turnoSangrias}
      turnoSuprimentos={turnoSuprimentos}
      blindClose={blindClose}
      countLock={closingCountLock}
      onCountLocked={(amount) => {
        if (currentSession) {
          setClosingCountLock({ sessionId: currentSession.id, amount });
        }
        setClosingAmount(amount);
      }}
      onCountUnlocked={() => setClosingCountLock(null)}
      operatorId={pdvOperator?.id ?? null}
      operatorName={pdvOperator?.name ?? operatorName}
      setDenominationCounts={setDenominationCounts}
      onBack={() => { setScreen("venda"); setTab("venda"); setMobileStep("cart"); }}
      onConfirm={handleFecharCaixa}
      managerPinForDifference={managerPinRequired((store as any)?.settings, "fechar_com_diferenca")}
      loading={sessionLoading || loading}
    />
    </>
  );

  // ─────────────────────────────────────────────────────────────────────────
  // TELA 2 — VENDA (layout PDV profissional)
  // ─────────────────────────────────────────────────────────────────────────

  const selectedMethod = PDV_METHODS.find(m => m.id === paymentMethod);

  // ── Builders Pizza/Pastel: detecta categoria + settings da loja ──
  const storeSettings = ((store as any)?.settings || {}) as Record<string, any>;
  // Limite de desconto sem PIN da loja (fonte única, item 2 do reteste).
  const discountLimitPct = parseDiscountLimitPct(storeSettings);
  // Item 4: gerente logado abre o cadastro direto; operador comum (ou
  // ninguém selecionado) passa antes pelo PIN do gerente.
  const openCreateWeight = () => {
    if (!managerPinRequired(storeSettings, "criar_editar_produto")) {
      createWeightAuthorizedBy.current = pdvOperator
        ? { id: pdvOperator.id, name: pdvOperator.name }
        : null;
      setShowCreateWeight(true);
      return;
    }
    if (pdvOperator?.role === "gerente") {
      createWeightAuthorizedBy.current = { id: pdvOperator.id, name: pdvOperator.name };
      setShowCreateWeight(true);
      return;
    }
    setCreateWeightGateOpen(true);
  };
  // Fase 3 — flags de hardware (opt-in por loja).
  const drawerEnabled = storeSettings.pdv_drawer_enabled === true;
  // Set inline (não pode ser useEffect aqui pois este ponto fica após early-returns).
  if (typeof window !== "undefined") {
    (window as any).__pdvScaleEnabled = storeSettings.pdv_scale_enabled === true;
  }
  // Builders seguem a fonte única (pdvSegment): pizzaria/pastelaria
  // do segmento, sem fallback próprio por categoria aqui.
  const isPizzaria = isPizzeria;
  // Filtra os produtos elegíveis para cada builder — em lojas multi-categoria,
  // o modal "Monte a Pizza" só pode listar produtos criados como pizza (e
  // idem para pastel). Legado: se nenhum produto marca a categoria, cai no
  // catálogo inteiro (comportamento antigo pra lojas mono-categoria).
  const normalizeBuilderCategory = (value: unknown) => {
    const v = String(value || "").toLowerCase().trim();
    if (["pizza", "pizzas", "pizzaria", "pizzeria"].includes(v)) return "pizza";
    if (["pastel", "pasteis", "pastéis", "pastelaria"].includes(v)) return "pastel";
    return v;
  };
  const productBuilderCategory = (p: any) =>
    normalizeBuilderCategory((p?.metadata as any)?.product_category);
  const productsByCategory = (cat: "pizza" | "pastel") => {
    const tagged = (products as any[]).filter(
      (p) => productBuilderCategory(p) === cat,
    );
    if (tagged.length > 0) return tagged;
    // Lojas mono-categoria (só pizza OU só pastel): fallback ao catálogo todo.
    const monoPizza = isPizzaria && !isPastelaria && storeCats.length <= 1;
    const monoPastel = isPastelaria && !isPizzaria && storeCats.length <= 1;
    if ((cat === "pizza" && monoPizza) || (cat === "pastel" && monoPastel)) {
      return products as any[];
    }
    // Fallback multi-categoria: heurística pelo nome/descrição enquanto os
    // produtos legados não têm `metadata.product_category` gravado.
    const kw = cat === "pizza" ? "pizza" : "pastel";
    return (products as any[]).filter((p) => {
      const s = `${p?.name || ""} ${p?.description || ""}`.toLowerCase();
      return s.includes(kw);
    });
  };
  const pizzaProducts = isPizzaria ? productsByCategory("pizza") : [];
  const pastelProducts = isPastelaria ? productsByCategory("pastel") : [];
  // Meia-a-meia: habilitado por padrão em lojas com categoria pizza (a menos
  // que a loja tenha desligado explicitamente em settings.pizza_half_enabled=false).
  const pizzaHalfEnabled =
    isPizzaria && storeSettings.pizza_half_enabled !== false && pizzaProducts.length >= 2;
  const pastelHalfEnabled =
    isPastelaria && storeSettings.pastel_half_enabled !== false && pastelProducts.length >= 2;

  const builderActions = (
    <div className="px-3 pt-2.5 flex flex-col gap-1.5">
      {pizzaHalfEnabled && (
        <button
          type="button"
          onClick={() => setShowHalfHalf(true)}
          className="w-full bg-card border border-primary/30 rounded-xl px-3 py-2 flex items-center gap-2 text-left active:scale-[0.98] transition-all"
        >
          <Pizza className="h-5 w-5 text-primary shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-xs font-black text-foreground leading-tight">Monte a Pizza</p>
            <p className="text-xs text-muted-foreground leading-tight">Meio a meio · bordas</p>
          </div>
          <ChevronRight className="h-4 w-4 text-primary shrink-0" />
        </button>
      )}
      {pastelHalfEnabled && (
        <button
          type="button"
          onClick={() => setShowPastelBuilder(true)}
          className="w-full bg-card border border-primary/30 rounded-xl px-3 py-2 flex items-center gap-2 text-left active:scale-[0.98] transition-all"
        >
          <UtensilsCrossed className="h-5 w-5 text-primary shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-xs font-black text-foreground leading-tight">Monte o Pastel</p>
            <p className="text-xs text-muted-foreground leading-tight">Sabores · adicionais</p>
          </div>
          <ChevronRight className="h-4 w-4 text-primary shrink-0" />
        </button>
      )}
      <button
        type="button"
        onClick={openCreateWeight}
        className="w-full bg-muted/40 hover:bg-muted/60 border border-dashed border-border rounded-xl px-3 py-2 flex items-center gap-2 text-left active:scale-[0.98] transition-all"
      >
        <Scale className="h-5 w-5 text-muted-foreground shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-black text-foreground leading-tight">Novo produto por peso</p>
          <p className="text-xs text-muted-foreground leading-tight">
            Exclusivo do PDV · não aparece na loja online
            {pdvOperator?.role !== "gerente" ? " · pede PIN do gerente" : ""}
          </p>
        </div>
        <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
      </button>
      {pdvAccess.source !== "pdv_only" && (
      <button
        type="button"
        onClick={() => setShowManualDelivery(true)}
        className="w-full bg-card border border-success/30 rounded-xl px-3 py-2 flex items-center gap-2 text-left active:scale-[0.98] transition-all"
      >
        <Bike className="h-5 w-5 text-success shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-black text-foreground leading-tight">Pedido Delivery Manual</p>
          <p className="text-xs text-muted-foreground leading-tight">
            Cliente pediu pelo WhatsApp
          </p>
        </div>
        <ChevronRight className="h-4 w-4 text-success shrink-0" />
      </button>
      )}
    </div>
  );

  // TELA 6 — carrinho ÚNICO e pagamento ÚNICO (ver cabeçalho do arquivo).
  const renderCartSectionTeste = (mobile: boolean) => (
    <PdvCartSectionTeste
      cart={cart} storeId={store?.id}
      tableId={tableId} setTableId={setTableId}
      selectedTable={selectedTable} setSelectedTable={setSelectedTable}
      selectedTabId={selectedTabId} setSelectedTabId={setSelectedTabId}
      onSendToTab={handleSendToTab}
      totalItems={totalItems} clearSale={clearSale} restoreCart={restoreCart}
      subtotal={subtotal} discountAmount={discountAmount} finalTotal={finalTotal}
      showDiscount={showDiscount} setShowDiscount={setShowDiscount}
      discountType={discountType} setDiscountType={setDiscountType}
      discountInput={discountInput} setDiscountInput={setDiscountInput}
      discountReason={discountReason} setDiscountReason={setDiscountReason}
      removeItem={removeItem}
      onIncItem={(idx) => {
        const line = cart[idx];
        const stock = line ? stockMap?.get(line.id) : null;
        if (line && stock?.track_stock === true && getQty(line.id) >= Number(stock.quantity)) {
          toast.warning(`Estoque máximo de ${line.name} já está no carrinho`);
          return;
        }
        incItemAt(idx);
      }}
      onDecItem={decItemAt}
      loading={loading || checkoutLoading} orderDone={orderDone}
      onGoToPayment={handleGoToPayment}
      onDiscountManagerPin={(pin) => { discountManagerPinRef.current = pin; }}
      isPdvOnlyStore={pdvAccess.source === "pdv_only" || isApparel}
      operatorName={pdvOperator?.name || null}
      currentOperator={pdvOperator ? { id: pdvOperator.id, name: pdvOperator.name } : null}
      discountLimitPct={discountLimitPct}
      discountPinEnabled={managerPinRequired(storeSettings, "desconto_acima_limite")}
      sessionId={currentSession?.id ?? null}
      mobileScroll={mobile}
    />
  );
  const renderPaymentScreenTeste = () => (
    <PdvPaymentScreenTeste
      finalTotal={finalTotal}
      paymentMethod={paymentMethod} setPaymentMethod={setPaymentMethod}
      cashReceived={cashReceived} setCashReceived={setCashReceived}
      troco={Math.max(0, voucherTroco)} trocoNegativo={voucherTrocoNegativo}
      valorFaltante={pdvFromCents(paymentCalc.missingCents)}
      voucherCode={voucherCode}
      setVoucherCode={(v) => { setVoucherCode(v); setVoucherError(null); if (voucherInfo && normalizeVoucherCode(v) !== voucherInfo.code) { setVoucherInfo(null); setVoucherAmountInput(""); voucherManagerPinRef.current = null; voucherIdempotencyRef.current = null; } }}
      voucherInfo={voucherInfo}
      voucherAmountInput={voucherAmountInput}
      setVoucherAmountInput={setVoucherAmountInput}
      voucherAmountCents={voucherAmountCents}
      voucherLoading={voucherLoading}
      voucherError={voucherError || (voucherCode.trim() && !voucherInfo ? "Consulte o vale para usar nesta venda, ou apague o código para pagar sem vale." : null)}
      voucherPinLimitCents={voucherPinLimitCents((store as any)?.settings)}
      onVoucherLookup={lookupVoucher}
      onVoucherClear={clearVoucher}
      onVoucherCancel={cancelVoucher}
      splitMode={splitMode} setSplitMode={setSplitMode}
      splitPayments={splitPayments} setSplitPayments={setSplitPayments}
      onBack={handleBackToCart}
      onConfirm={handleVenda}
      loading={loading || checkoutLoading}
      canConfirm={canConfirmPayment}
      cashBlocked={cashBlockedNow}
      cashBlockedReason={CASH_BLOCKED_MESSAGE}
      cashReceivedTier={cashGuard?.tier ?? "ok"}
      cashReceivedConfirmed={cashConfirmed}
      setCashReceivedConfirmed={setCashConfirmed}
      cashReceivedWarning={cashWarningText}
      cashReceivedFooterReason={cashFooterReason}
    />
  );

  return (
    <div className="pdv-shell fixed inset-0 bg-background flex flex-col overflow-hidden">

      {/* Alerta de pedidos de delivery não faz sentido em loja Somente PDV. */}
      {store?.id && !pdvAccess.isLoading && pdvAccess.source !== "pdv_only" && !isApparel && (
        <PdvDeliveryAlerts storeId={store.id} />
      )}

      {/* Alerta de cobrança em aberto — CTA leva à aba Financeiro */}
      {store?.id && (
        <PdvBillingAlert storeId={store.id} onOpenFinanceiro={() => setTab("financeiro")} />
      )}

      {store?.id && <TrialCountdownBanner storePlan={storePlan} storeId={store.id} openShift={!!currentSession} />}

      <PdvTopbar
        storeName={store?.name}
        operatorName={pdvOperator?.name || operatorName}
        turnoVendasCount={turnoVendasCount}
        turnoVendido={turnoVendido}
        ticketMedio={ticketMedio}
        loading={loading}
        onShowShortcuts={() => setShowShortcuts(true)}
        onSuprimento={() => setMovModal("suprimento")}
        onSangria={() => setMovModal("sangria")}
        onFechar={handleIniciarFechamento}
        outboxCount={outboxCount}
        outboxFlushing={outboxFlushing}
        onSyncOutbox={() => flushOutbox(false)}
        isPdvOnly={pdvAccess.source === "pdv_only"}
        onOpenMeuPlano={
          pdvAccess.source === "pdv_only" ? () => setTab("meu_plano") : undefined
        }
        onOpenConfiguracoes={
          pdvAccess.source === "pdv_only" ? () => setTab("configuracoes") : undefined
        }
        trialDaysLeft={(() => {
          const billing = getPlanBillingDisplay({
            trialEndsAt: storePlan.trialEndsAt,
            nextBillingDate: storePlan.nextBillingDate,
            monthlyFee: storePlan.monthlyFee,
            planType: storePlan.planType,
            lastBilledAt: storePlan.lastBilledAt,
          });
          return billing.state === "trial" ? billing.trialDaysLeft : null;
        })()}
        trialIsLastDay={trialBannerState(storePlan) === "last_day"}
        operatorExpiresAt={pdvOperatorExpiresAt(pdvOperator)}
        hideSensitive={hideSensitive}
      />

      <PdvTabs
        tab={tab}
        onChange={(t) => {
          if (t === "relatorios") setSelectedSessionId(null);
          // UI/UX: ao trocar de aba, volta o checkout para o carrinho
          if (t !== "venda") { setCheckoutStep("cart"); setOrderDone(false); flushPendingReceipt(); }
          setTab(t);
        }}
        showMeuPlano={pdvAccess.source === "pdv_only"}
        isPdvOnlyStore={pdvAccess.source === "pdv_only"}
        isBoutique={isApparel}
      />

      {onboardingModalEl}
      {tab === "venda" && !tabCheckoutId && implantacaoChecklistEl}

      {/* Item 7: alerta de teto de gaveta — faixa no fluxo (empurra o
          conteúdo, nunca cobre busca/carrinho/finalizar no mobile). */}
      {tab === "venda" && (
        <PdvDrawerLimitBanner
          state={drawerState}
          managerReleased={drawerManagerReleased}
          onSangria={() => setMovModal("sangria")}
          onManagerRelease={() => setDrawerReleaseReasonOpen(true)}
        />
      )}

      {/* ── HISTÓRICO ── */}
      {tab === "historico" && (
        <div className="flex-1 min-h-0 overflow-hidden">
          <PdvHistorico
            storeId={store?.id}
            sessionId={currentSession?.id}
            session={currentSession as any}
            operatorName={pdvOperator?.name || operatorName}
            operatorId={pdvOperator?.id ?? null}
            onViewTurnos={() => setTab("turnos")}
            isApparel={isApparel}
          />
        </div>
      )}

      {/* ── MESAS / COMANDAS (Fase B) ── */}
      {tab === "mesas" && store?.id && !isApparel && (
        <PdvMesasView
          storeId={store.id}
          storeName={store.name || ""}
          storeSettings={storeSettings}
          session={currentSession ?? null}
          products={products as any}
          discountLimitPct={discountLimitPct}
          cashReceivedLimit={cashReceivedLimit}
          operator={pdvOperator ? { id: pdvOperator.id, name: pdvOperator.name } : null}
          onFinalizeInCashier={(checkoutTabId) => {
            setTabCheckoutId(checkoutTabId);
            setTab("venda");
          }}
        />
      )}

      {/* ── TURNOS ANTERIORES ── */}
      {tab === "turnos" && store?.id && (
        <div className="flex-1 overflow-y-auto p-3">
          {/* Item 1: turnos de outros operadores são área do gerente. */}
          <PdvManagerGate storeId={store.id} area="turnos" title="Turnos" operator={pdvOperator}>
            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2">Turnos anteriores</p>
            <PdvSessionsList
              storeId={store.id}
              onViewRelatorio={openSessionRelatorio}
              operatorId={pdvOperator?.id ?? null}
              operatorName={pdvOperator?.name || operatorName}
            />
          </PdvManagerGate>
        </div>
      )}

      {tab === "relatorios" && store?.id && (
        <div className="flex-1 overflow-y-auto flex flex-col">
          <PdvManagerGate storeId={store.id} area="relatorios" title="Relatórios" operator={pdvOperator}>
          {/* Breadcrumb quando vindo de um turno específico */}
          {selectedSessionId && (
            <div className="flex items-center gap-2 px-3 py-2 bg-card border-b border-border shrink-0">
              <button
                onClick={goToTurnos}
                className="flex items-center gap-1.5 text-xs font-bold text-primary hover:text-primary/80 transition-colors"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Voltar aos turnos
              </button>
              <span className="text-xs text-muted-foreground">·</span>
              <span className="text-xs text-muted-foreground font-semibold">Relatório deste turno</span>
            </div>
          )}
          <PdvRelatorios
            storeId={store.id}
            sessionId={selectedSessionId || undefined}
            currentSessionId={currentSession?.id ?? null}
          />
          </PdvManagerGate>
        </div>
      )}

      {/* ── FINANCEIRO ── */}
      {tab === "financeiro" && store?.id && (
        <div className="flex-1 overflow-y-auto">
          <PdvManagerGate storeId={store.id} area="financeiro" title="Financeiro" operator={pdvOperator}>
          <PdvFinanceiro
            storeId={store.id}
            storeName={store.name || ""}
            onPayClick={pdvAccess.source === "pdv_only" ? () => setTab("meu_plano") : undefined}
          />
          </PdvManagerGate>
        </div>
      )}

      {/* ── ESTOQUE ── */}
      {tab === "estoque" && store?.id && (
        <div className="flex-1 overflow-y-auto">
          <PdvManagerGate storeId={store.id} area="estoque" title="Estoque" operator={pdvOperator}>
            <StockTab storeId={store.id} isPdvOnlyStore={pdvAccess.source === "pdv_only"} segment={pdvSegment.segment} operatorId={pdvOperator?.id ?? null} operatorName={pdvOperator?.name ?? null} />
          </PdvManagerGate>
        </div>
      )}

      {/* ── OPERADORES (gerente) ── */}
      {tab === "operadores" && store?.id && (
        <div className="flex-1 overflow-y-auto">
          <PdvOperatorsManager
            storeId={store.id}
            storeSlug={(store as any).slug ?? null}
            storeSettings={storeSettings}
            operator={pdvOperator ? { id: pdvOperator.id, name: pdvOperator.name, role: pdvOperator.role } : null}
          />
        </div>
      )}

      {/* ── AUDITORIA (gerente) ── */}
      {tab === "auditoria" && store?.id && (
        <div className="flex-1 overflow-y-auto">
          <PdvAuditReport
            storeId={store.id}
            operator={pdvOperator ? { id: pdvOperator.id, name: pdvOperator.name, role: pdvOperator.role } : null}
          />
        </div>
      )}

      {/* ── MEU PLANO (PDV Only) ── */}
      {tab === "meu_plano" && store?.id && (
        <div className="flex-1 overflow-y-auto">
          <PdvManagerGate storeId={store.id} area="meu_plano" title="Meu Plano" operator={pdvOperator}>
            {!isApparel && <PdvMigratePlanCard storeId={store.id} />}
            <StoreSubscription storeId={store.id} storeName={store.name || ""} />
          </PdvManagerGate>
        </div>
      )}

      {/* ── CONFIGURAÇÕES DA LOJA (PDV Only) ── */}
      {tab === "configuracoes" && store?.id && (
        <div className="flex-1 overflow-y-auto">
          <PdvManagerGate storeId={store.id} area="configuracoes" title="Configurações" operator={pdvOperator}>
            <PdvStoreSettingsPanel
              storeId={store.id}
              cashOpen={!!currentSession}
              cartItemCount={cart.length}
              outboxCount={outboxCount}
            />
          </PdvManagerGate>
        </div>
      )}

      {/* ── VENDA: modo comanda (divisão) ── */}
      {tab === "venda" && tabCheckoutId && store?.id && (
        <PdvTabCheckoutView
          storeId={store.id}
          tabId={tabCheckoutId}
          session={currentSession ?? null}
          storeSettings={storeSettings}
          discountLimitPct={discountLimitPct}
          cashReceivedLimit={cashReceivedLimit}
          commissionRate={storePlan.pdvCommissionRate ?? 0}
          operator={pdvOperator ? { id: pdvOperator.id, name: pdvOperator.name } : null}
          onExit={() => { setTabCheckoutId(null); setTab("mesas"); }}
          onDone={() => { setTabCheckoutId(null); setTab("mesas"); }}
        />
      )}

      {/* ── VENDA ── */}
      {tab === "venda" && !tabCheckoutId && (
        <>
          {/* DESKTOP — caixa em destaque, produtos em drawer */}
          {!isMobile && (
            <div className="flex flex-1 overflow-hidden relative">
              {/* Caixa — área principal */}
              <div className="flex flex-col flex-1 min-w-0 bg-card overflow-hidden">
                <PdvSessionCard
                  openingAmount={currentSession?.opening_amount ?? 0}
                  vendasTotal={turnoVendido}
                  vendasCount={turnoVendasCount}
                  dinheiro={turnoDinheiro}
                  sangrias={turnoSangrias}
                  suprimentos={turnoSuprimentos}
                  saldoEsperado={saldoEsperado}
                  drawerEnabled={drawerEnabled}
                  hideSensitive={hideSensitive}
                />
                {/* Busca rápida fixa no caixa (busca + código sem abrir a gaveta) */}
                {checkoutStep === "cart" && !isApparel && (
                  <PdvQuickSearch
                    products={products}
                    getQty={getQty}
                    addItem={addItem}
                    incrementItem={incrementExisting}
                    decItem={decItemGated}
                    stockMap={stockMap}
                  />
                )}
                {/* Botão Ver produtos */}
                <div className="px-3 py-2.5 border-b border-border shrink-0 flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowProductsDrawer(true)}
                    className="flex-1 h-12 bg-primary text-primary-foreground font-black text-sm rounded-2xl flex items-center justify-center gap-2 active:scale-[0.98] transition-all shadow-lg shadow-primary/25"
                  >
                    <LayoutGrid className="h-4 w-4" />
                    Ver produtos
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowBarcodeScanner(true)}
                    aria-label="Ler código de barras pela câmera"
                    title="Ler código de barras pela câmera"
                    className="h-12 w-12 shrink-0 rounded-2xl border border-border flex items-center justify-center active:scale-[0.98] transition-all"
                  >
                    <ScanLine className="h-5 w-5" />
                  </button>
                </div>
                {isApparel && !selectedTabId && (
                  <ApparelCustomerPanel
                    storeId={store?.id}
                    customer={apparelCustomer}
                    onCustomerChange={setApparelCustomer}
                    credit={apparelCredit}
                    onCreditChange={(credit) => {
                      setApparelCredit(credit);
                      if (credit?.code) {
                        setVoucherCode(credit.code);
                        void lookupVoucher(credit.code);
                        toast.info("Vale selecionado — confira o saldo no Receber para usar como pagamento.");
                      } else if (!credit) {
                        clearVoucher();
                      }
                    }}
                    finalTotal={finalTotal}
                  />
                )}
                {/* UI/UX: checkout em estágios — carrinho → pagamento → concluída */}
                {checkoutStep === "cart" && (
                renderCartSectionTeste(false)
                )}
                {checkoutStep === "payment" && (
                renderPaymentScreenTeste()
                )}
                {checkoutStep === "success" && lastSale && (
                <PdvSaleSuccessScreen
                  total={lastSale.total}
                  paymentMethodLabel={lastSale.paymentMethodLabel}
                  cashReceived={lastSale.cashReceived}
                  troco={lastSale.troco}
                  orderId={lastSale.orderId}
                  saleNumber={lastSale.saleNumber}
                  offlineQueued={lastSale.offlineQueued}
                  onNewSale={handleNewSale}
                />
                )}
              </div>
              {/* Drawer de produtos */}
              {showProductsDrawer && (
                <>
                  <div
                    className="absolute inset-0 bg-black/40 z-10"
                    onClick={() => setShowProductsDrawer(false)}
                  />
                  <div className="absolute top-0 right-0 bottom-0 z-20 flex bg-card shadow-2xl animate-in slide-in-from-right duration-200" style={{ width: "min(620px, 92%)" }}>
                    {/* Sidebar de categorias */}
                    {!isApparel && (
                      <PdvCategoriesRail
                        sections={sections}
                        activeSection={activeSection}
                        setActiveSection={setActiveSection}
                      />
                    )}
                    {/* Catálogo */}
                    <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
                      <div className="flex items-center justify-between px-3 py-2.5 border-b border-border shrink-0">
                        <span className="text-sm font-black text-foreground">Produtos</span>
                        <button
                          type="button"
                          onClick={() => setShowProductsDrawer(false)}
                          aria-label="Fechar produtos"
                          className="p-1.5 rounded-lg hover:bg-muted transition-colors"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      <PdvNowCard
                        sessionId={currentSession?.id}
                        vendasTotal={turnoVendido}
                        vendasCount={turnoVendasCount}
                        ticketMedio={ticketMedio}
                        hideSensitive={hideSensitive}
                      />
                      {isApparel ? (
                        <ApparelCatalogGrid
                          storeId={store.id}
                          products={products}
                          addItem={addItem}
                          getQty={getQty}
                        />
                      ) : (
                        <PdvCatalogSection
                          search={search} setSearch={setSearch}
                          sections={sections} activeSection={activeSection} setActiveSection={setActiveSection}
                          grouped={grouped} prodLoading={prodLoading}
                          getQty={getQty} addItem={addItem} incrementItem={incrementExisting} decItem={decItemGated}
                          searchInputRef={searchInputRef}
                          hideSectionTabs
                          allProducts={saleProducts}
                          stockMap={stockMap}
                          onUnknownCode={(code) => setPendingBarcode(code)}
                          storeId={store?.id}
                          scrollTopSlot={
                            <>
                              {isSnackBar && (
                                <SnackBarCombosBar storeId={store?.id} addItem={addItem} />
                              )}
                              {isRestaurant && (
                                <RestaurantDailyMenuBar storeId={store?.id} addItem={addItem} />
                              )}
                              {!search.trim() && !activeSection && (
                              <PdvFavoritesBar
                                storeId={store?.id}
                                products={saleProducts}
                                addItem={addItem}
                                incrementItem={incrementExisting}
                                getQty={getQty}
                              />
                              )}
                              {builderActions}
                            </>
                          }
                        />
                      )}
                      {/* F6: a venda nunca some atras do catalogo — faixa fixa com o total e a volta pro caixa */}
                      {totalItems > 0 && (
                        <div className="border-t border-border bg-card px-3 py-2.5 flex items-center gap-3 shrink-0">
                          <div className="min-w-0">
                            <p className="text-sm font-black text-foreground leading-tight">{formatBRL(finalTotal)}</p>
                            <p className="text-xs text-muted-foreground leading-tight">{totalItems} {totalItems === 1 ? "item na venda" : "itens na venda"}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setShowProductsDrawer(false)}
                            className="ml-auto h-11 px-5 bg-primary text-primary-foreground font-black text-sm rounded-2xl flex items-center gap-2 active:scale-[0.98] transition-all"
                          >
                            Ver venda
                            <ChevronRight className="h-4 w-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* MOBILE — etapas */}
          {isMobile && (
            <div className="flex flex-1 flex-col overflow-hidden">
              {/* Etapa: catálogo */}
              {mobileStep === "catalog" && (
                <>
                  <div className="flex-1 overflow-hidden flex flex-col">
                    {isApparel ? (
                      <ApparelCatalogGrid
                        storeId={store.id}
                        products={products}
                        addItem={addItem}
                        getQty={getQty}
                      />
                    ) : (
                    <PdvCatalogSection
                      search={search} setSearch={setSearch}
                      sections={sections} activeSection={activeSection} setActiveSection={setActiveSection}
                      grouped={grouped} prodLoading={prodLoading}
                      getQty={getQty} addItem={addItem} incrementItem={incrementExisting} decItem={decItemGated}
                      searchInputRef={searchInputRef}
                      allProducts={saleProducts}
                    stockMap={stockMap}
                      onUnknownCode={(code) => setPendingBarcode(code)}
                          storeId={store?.id}
                      scrollTopSlot={
                        <>
                          <PdvNowCard
                            sessionId={currentSession?.id}
                            vendasTotal={turnoVendido}
                            vendasCount={turnoVendasCount}
                            ticketMedio={ticketMedio}
                            hideSensitive={hideSensitive}
                          />
                          {isSnackBar && (
                            <SnackBarCombosBar storeId={store?.id} addItem={addItem} />
                          )}
                          {isRestaurant && (
                            <RestaurantDailyMenuBar storeId={store?.id} addItem={addItem} />
                          )}
                          {!search.trim() && !activeSection && (
                          <PdvFavoritesBar
                            storeId={store?.id}
                            products={saleProducts}
                            addItem={addItem}
                            incrementItem={incrementExisting}
                            getQty={getQty}
                          />
                          )}
                          {builderActions}
                        </>
                      }
                    />
                    )}
                  </div>
                  {/* Bottom bar — voltar ao caixa */}
                  <div className="border-t border-border bg-card px-3 py-2.5 shrink-0">
                    <button
                      onClick={() => setMobileStep("cart")}
                      className="w-full h-12 bg-primary text-primary-foreground font-black text-sm rounded-2xl flex items-center justify-between px-4 active:scale-[0.98] transition-all shadow-lg shadow-primary/25"
                    >
                      <span className="flex items-center gap-2">
                        <span className="bg-white/20 rounded-lg w-7 h-7 flex items-center justify-center text-xs font-black">{totalItems}</span>
                        Voltar ao caixa
                      </span>
                      <span className="flex items-center gap-1">{formatBRL(subtotal)} <ChevronRight className="h-4 w-4" /></span>
                    </button>
                  </div>
                </>
              )}

              {/* Etapa: carrinho → pagamento → concluída (UI/UX) */}
              {mobileStep === "cart" && checkoutStep === "cart" && (
                <>
                  {/* Total fixo no topo (PDV de mão — Fase 5) */}
                  <div className="border-b border-border bg-card px-3 py-2 flex items-center justify-between shrink-0">
                    <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                      Total · {totalItems} {totalItems === 1 ? "item" : "itens"}
                    </span>
                    <span className="text-xl font-black text-primary pdv-mono">{formatBRL(finalTotal)}</span>
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain pb-3">
                    {isApparel && !selectedTabId && (
                      <ApparelCustomerPanel
                        storeId={store?.id}
                        customer={apparelCustomer}
                        onCustomerChange={setApparelCustomer}
                        credit={apparelCredit}
                        onCreditChange={(credit) => {
                      setApparelCredit(credit);
                      if (credit?.code) {
                        setVoucherCode(credit.code);
                        void lookupVoucher(credit.code);
                        toast.info("Vale selecionado — confira o saldo no Receber para usar como pagamento.");
                      } else if (!credit) {
                        clearVoucher();
                      }
                    }}
                        finalTotal={finalTotal}
                      />
                    )}
                    {renderCartSectionTeste(true)}
                  </div>
                  {/* Barra — ver produtos */}
                  <div className="border-t border-border bg-card px-3 py-2 flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => setMobileStep("catalog")}
                      className="flex-1 h-12 bg-primary text-primary-foreground font-black text-sm rounded-2xl flex items-center justify-center gap-2 active:scale-[0.98] transition-all shadow-lg shadow-primary/25"
                    >
                      <LayoutGrid className="h-4 w-4" />
                      Ver produtos
                    </button>
                    <p className="text-xs text-muted-foreground ml-auto hidden">{totalItems} {totalItems === 1 ? "item" : "itens"} · {formatBRL(subtotal)}</p>
                  </div>
                </>
              )}

              {/* Etapa: pagamento (UI/UX) */}
              {mobileStep === "cart" && checkoutStep === "payment" && (
                <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
                  {renderPaymentScreenTeste()}
                </div>
              )}

              {/* Etapa: venda concluída (UI/UX) */}
              {checkoutStep === "success" && lastSale && (
                <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
                  <PdvSaleSuccessScreen
                    total={lastSale.total}
                    paymentMethodLabel={lastSale.paymentMethodLabel}
                    cashReceived={lastSale.cashReceived}
                    troco={lastSale.troco}
                    orderId={lastSale.orderId}
                    saleNumber={lastSale.saleNumber}
                    offlineQueued={lastSale.offlineQueued}
                    onNewSale={handleNewSale}
                  />
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* ── NAV INFERIOR (mobile) ── */}
      <PdvMobileBottomNav
        tab={tab}
        onChange={(t) => {
          if (t === "relatorios") setSelectedSessionId(null);
          // UI/UX: ao trocar de aba, volta o checkout para o carrinho
          if (t !== "venda") { setCheckoutStep("cart"); setOrderDone(false); flushPendingReceipt(); }
          setTab(t);
        }}
        showMeuPlano={pdvAccess.source === "pdv_only"}
        isPdvOnlyStore={pdvAccess.source === "pdv_only"}
        isBoutique={isApparel}
      />

      {/* ── MODAL DE PRODUTO (adicionais, bordas, observações) ── */}
      <ProductDetailModal
        product={productModal}
        storeName={store?.name || ""}
        storeCategory={isPizzeria ? "pizzas" : isSnackBar ? "lanches" : isPastelaria ? "pasteis" : isRestaurant ? "restaurante" : pdvSegment.segment === "varejo" ? "varejo" : isApparel ? "roupas" : store?.category}
        singleSize={!!storeSettings.pizza_single_size}
        pdvMode
        storeSettings={storeSettings}
        open={!!productModal}
        onClose={() => setProductModal(null)}
        onAdd={handleModalAdd}
      />

      {/* ── MODAL VENDA POR PESO ── */}
      <PdvWeightDialog
        product={weightProduct}
        stock={weightProduct ? stockMap?.get(weightProduct.id) : null}
        open={!!weightProduct}
        onClose={() => setWeightProduct(null)}
        onAdd={handleModalAdd}
      />

      {/* ── MODAL CRIAR PRODUTO POR PESO (PDV-only, com PIN — item 4) ── */}
      {store?.id && createWeightGateOpen && (
        <PdvOperatorLoginDialog
          open
          storeId={store.id}
          requiredRole="gerente"
          title="Gerente: novo produto por peso"
          onClose={() => setCreateWeightGateOpen(false)}
          onLogin={(mgr) => {
            createWeightAuthorizedBy.current = { id: mgr.id, name: mgr.name };
            setCreateWeightGateOpen(false);
            setShowCreateWeight(true);
          }}
        />
      )}
      {store?.id && (
        <PdvCreateWeightProductDialog
          open={showCreateWeight}
          onClose={() => setShowCreateWeight(false)}
          storeId={store.id}
          sections={sections as any}
          products={products as any}
          onCreated={(created) => {
            // Item 4: criação auditada com operador e autorizador.
            void logPdvAuditEvent({
              storeId: store.id,
              eventType: "produto_criado",
              operatorId: pdvOperator?.id ?? null,
              operatorName: pdvOperator?.name ?? operatorName ?? null,
              authorizedById: createWeightAuthorizedBy.current?.id ?? null,
              authorizedByName: createWeightAuthorizedBy.current?.name ?? null,
              amount: created.pricePerKg,
              detail: `Produto por peso criado na venda: ${created.name} · R$ ${created.pricePerKg.toFixed(2).replace(".", ",")}/kg`,
              referenceId: created.id || null,
            });
            queryClient.invalidateQueries({ queryKey: ["pdv-products", store.id] });
            queryClient.invalidateQueries({ queryKey: ["pdv-stock", store.id] });
          }}
        />
      )}

      {/* ── MODAL PEDIDO DELIVERY MANUAL ── */}
      {store?.id && (
        <PdvDeliveryManualDialog
          open={showManualDelivery}
          onClose={() => setShowManualDelivery(false)}
          storeId={store.id}
          storeName={store?.name}
          storeSettings={(store as any)?.settings || null}
          cart={cart}
          subtotal={subtotal}
          discountAmount={discountAmount}
          discountReason={discountReason}
          operatorId={pdvOperator?.id ?? null}
          operatorName={pdvOperator?.name ?? operatorName ?? null}
          sessionId={currentSession?.id}
          onSuccess={() => { clearSaleCart(); }}
        />
      )}

      {/* ── MONTE A PIZZA (meio a meio + bordas) ── */}
      {pizzaHalfEnabled && showHalfHalf && store?.id && (
        <Suspense fallback={null}>
          <PizzaHalfHalfModal
            open={showHalfHalf}
            onClose={() => setShowHalfHalf(false)}
            storeName={store?.name || ""}
            storeId={store.id}
            products={pizzaProducts as any}
            sections={sections}
            priceMode={storeSettings.pizza_price_mode || "maior"}
            showPriceRule
            maxFlavors={(storeSettings.pizza_config?.max_flavors as 2 | 3 | 4) || 4}
            singleSize={!!storeSettings.pizza_single_size}
            onAdd={handleModalAdd}
          />
        </Suspense>
      )}

      {/* ── MONTE O PASTEL ── */}
      {pastelHalfEnabled && showPastelBuilder && store?.id && (
        <Suspense fallback={null}>
          <PastelBuilderModal
            open={showPastelBuilder}
            onClose={() => setShowPastelBuilder(false)}
            storeName={store?.name || ""}
            storeId={store.id}
            products={pastelProducts as any}
            sections={sections}
            priceMode={storeSettings.pastel_price_mode || "maior"}
            maxFlavors={(storeSettings.pastel_config?.max_flavors as 2 | 3 | 4) || 4}
            maxComplements={Number(storeSettings.pastel_config?.max_complements) || 3}
            singleSize={!!storeSettings.pastel_single_size}
            onAdd={handleModalAdd}
          />
        </Suspense>
      )}

      {/* ── BARRA DE ATALHOS (rodapé estilo keycap, só desktop) ── */}
      {screen === "venda" && tab === "venda" && <PdvStatusBar />}

      {/* ── MODAL SANGRIA / SUPRIMENTO ── */}
      {movModal && (
        <PdvMovementDialog
          type={movModal}
          movValue={movValue} setMovValue={setMovValue}
          movDesc={movDesc} setMovDesc={setMovDesc}
          movReason={movReason} setMovReason={setMovReason}
          loading={loading}
          pinRequired={managerPinRequired((store as any)?.settings, movModal)}
          onCancel={() => { setMovModal(null); setMovValue(""); setMovDesc(""); setMovReason(""); movementKeyRef.current = null; }}
          onConfirm={() => handleMoviment(movModal)}
        />
      )}

      {/* Item 1 — autorização de gerente para sangria/suprimento (conforme configuração do gerente). */}
      {managerGateOpen && store?.id && (
        <PdvOperatorLoginDialog
          open
          storeId={store.id}
          requiredRole="gerente"
          title="Autorização de gerente"
          onClose={() => { setManagerGateOpen(false); pendingSangria.current = null; }}
          onLogin={(mgr, pin) => {
            setManagerGateOpen(false);
            const fn = pendingSangria.current;
            pendingSangria.current = null;
            if (fn) fn(mgr.id, pin, mgr.name);
          }}
        />
      )}

      {/* Item 1 (resíduos 23h): gerente autoriza o valor recebido
          alto (faixa B); o PIN volta em ref e o gesto continua. */}
      {cashGateOpen && store?.id && (
        <PdvOperatorLoginDialog
          open
          storeId={store.id}
          requiredRole="gerente"
          title="Gerente: valor recebido alto"
          onClose={() => setCashGateOpen(false)}
          onLogin={(_mgr, pin) => {
            setCashGateOpen(false);
            cashManagerPinRef.current = pin ?? null;
            void handleVenda();
          }}
        />
      )}

      {/* Item 1 (boutique final): gerente autoriza resgate acima do limite. */}
      {voucherGateOpen && store?.id && (
        <PdvOperatorLoginDialog
          open
          storeId={store.id}
          requiredRole="gerente"
          title="Gerente: resgate de vale acima do limite"
          onClose={() => setVoucherGateOpen(false)}
          onLogin={(_mgr, pin) => {
            setVoucherGateOpen(false);
            voucherManagerPinRef.current = pin ?? null;
            void handleVenda();
          }}
        />
      )}

      {/* Item 1 (reteste 22h): motivo da liberação ANTES do PIN —
          liberação só com sangria ou PIN do gerente com motivo e
          Auditoria. */}
      {drawerReleaseReasonOpen && (
        <PdvDrawerReleaseDialog
          onCancel={() => setDrawerReleaseReasonOpen(false)}
          onConfirm={(reason) => {
            setDrawerReleaseReason(reason);
            setDrawerReleaseReasonOpen(false);
            setDrawerReleaseGateOpen(true);
          }}
        />
      )}

      {/* Item 7: gerente libera a venda em dinheiro com a gaveta acima
          de 2× o teto. O PIN é reapresentado à RPC do evento (servidor
          reverifica) junto do motivo; sem a migration, a liberação
          vale nesta página e o motivo só persiste depois dela. */}
      {drawerReleaseGateOpen && store?.id && (
        <PdvOperatorLoginDialog
          open
          storeId={store.id}
          requiredRole="gerente"
          title="Gerente: liberar venda em dinheiro"
          onClose={() => setDrawerReleaseGateOpen(false)}
          onLogin={(_mgr, pin) => {
            setDrawerReleaseGateOpen(false);
            if (currentSession?.id) setDrawerReleasedAtLocal({ sessionId: currentSession.id, at: new Date().toISOString() });
            toast.success("Venda em dinheiro liberada pelo gerente.");
            if (currentSession?.id && drawerLimit !== null) {
              void recordDrawerEvent(
                async (payload) => {
                  const { data, error } = await supabase.rpc(
                    "pdv_record_drawer_event" as any,
                    { _payload: payload } as any,
                  );
                  return { data, error };
                },
                {
                  storeId: store.id,
                  sessionId: currentSession.id,
                  kind: "liberacao_gerente",
                  drawerBalance: saldoEsperado,
                  drawerLimit,
                  operatorId: pdvOperator?.id ?? null,
                  managerPin: pin ?? null,
                  reason: drawerReleaseReason || null,
                },
              ).then(() => {
                queryClient.invalidateQueries({
                  queryKey: ["pdv-drawer-release", currentSession.id],
                });
              });
            }
          }}
        />
      )}

      {/* Limpar a venda (ESC) exige autorização do gerente. */}
      {clearGateOpen && store?.id && (
        <PdvOperatorLoginDialog
          open
          storeId={store.id}
          requiredRole="gerente"
          title="Autorização de gerente"
          onClose={() => setClearGateOpen(false)}
          onLogin={async (mgr) => {
            setClearGateOpen(false);
            if (store?.id) {
              void logPdvAuditEvent({
                storeId: store.id,
                eventType: "limpar_venda",
                operatorId: pdvOperator?.id ?? null,
                operatorName: pdvOperator?.name ?? operatorName ?? null,
                authorizedById: mgr.id,
                authorizedByName: mgr.name,
                amount: subtotal,
                detail: `Venda com ${cart.length} item(ns) limpa (ESC)`,
                reason: discountReasonAuditText(removalReason),
                sessionId: currentSession?.id ?? null,
              });
            }
            // F1 (2c): gesto ESC unificado com o botão — mesmo
            // auto-cancelamento da comanda vazia (N2) + snapshot + toast
            // "Venda limpa" com Desfazer. Vive SÓ neste gesto: o fechamento
            // normal de comanda (pós-`pdv_close_tab`) chama `clearSale`
            // direto e não passa aqui.
            const { cancelEmptyTab } = await import("@/pages/pdv/state/usePdvTables");
            await clearSaleWithUndo({
              cart, tableId, selectedTable, selectedTabId,
              discountType, discountInput,
              discountReasonCategory: discountReason.category,
              discountReasonText: discountReason.text,
              cancelEmptyTab, clearSale, restoreCart,
            });
            // Item 12 (reaberto): sair do sucesso por aqui também
            // dispara o cupom adiado da venda concluída.
            flushPendingReceipt();
          }}
          extraContent={
            <PdvReasonPicker
              value={removalReason}
              onChange={setRemovalReason}
              label="Motivo para limpar a venda"
            />
          }
          confirmBlocked={!isDiscountReasonValid(removalReason)}
        />
      )}

      {/* Item 1 — "-" do catálogo/busca: mesma regra de remover item. */}
      {pendingDec && store?.id && (
        <PdvOperatorLoginDialog
          open
          storeId={store.id}
          requiredRole="gerente"
          title="Autorização do gerente"
          onClose={() => setPendingDec(null)}
          onLogin={(mgr) => {
            void logPdvAuditEvent({
              storeId: store.id,
              eventType: "remover_item",
              operatorId: pdvOperator?.id ?? null,
              operatorName: pdvOperator?.name ?? operatorName ?? null,
              authorizedById: mgr.id,
              authorizedByName: mgr.name,
              amount: pendingDec.price,
              detail: `Quantidade diminuída pelo botão "-": ${pendingDec.name}`,
              reason: discountReasonAuditText(removalReason),
              sessionId: currentSession?.id ?? null,
            });
            decItem(pendingDec.id);
            setPendingDec(null);
          }}
          extraContent={
            <PdvReasonPicker
              value={removalReason}
              onChange={setRemovalReason}
              label="Motivo para remover o item"
            />
          }
          confirmBlocked={!isDiscountReasonValid(removalReason)}
        />
      )}

      {showBarcodeScanner && (
        <BarcodeScanner
          onScan={(code) => {
            setShowBarcodeScanner(false);
            handleBarcodeScan(code);
          }}
          onClose={() => setShowBarcodeScanner(false)}
        />
      )}
      {pendingBarcode && (
        <PdvLinkBarcodeDialog
          code={pendingBarcode}
          products={products}
          storeId={store?.id}
          operatorId={pdvOperator?.id ?? null}
          operatorName={pdvOperator?.name ?? null}
          onClose={() => setPendingBarcode(null)}
          onLinked={(product) => {
            setPendingBarcode(null);
            queryClient.invalidateQueries({ queryKey: ["pdv-products", store?.id] });
            if (!isApparel && productTypeOf(product as any) === "variant_model") {
              toast.error("Código vinculado ao modelo com grade — venda pela boutique, escolhendo tamanho/cor.");
              return;
            }
            addScannedProduct(product);
          }}
        />
      )}

      {/* ── MODAL ATALHOS DE TECLADO ── */}
      {showShortcuts && <PdvShortcutsDialog onClose={() => setShowShortcuts(false)} />}

      {/* Fluxo de troca de casquinhas no PDV */}
      {emptiesFlow.step === "lookup" && (
        <PdvEmptiesCustomerDialog
          open
          orderId={emptiesFlow.orderId}
          onClose={() => setEmptiesFlow({ step: null, orderId: "", items: [] })}
          onFound={(_id, name) => setEmptiesFlow((p) => ({ ...p, step: "return", customerName: name }))}
        />
      )}
      {emptiesFlow.step === "return" && store?.id && (
        <EmptiesReturnDialog
          open
          orderId={emptiesFlow.orderId}
          storeId={store.id}
          items={emptiesFlow.items}
          onClose={() => setEmptiesFlow({ step: null, orderId: "", items: [] })}
        />
      )}

      {/* FAB — gerenciar cardápio. No mobile o atalho está no "Mais" da barra
          inferior (PdvMobileBottomNav → /admin/cardapio), então mostramos o FAB
          só em telas ≥ md pra evitar sobreposição com FABs específicos
          (ex.: "criar mesa" na aba Mesas). */}
      {checkoutStep === "cart" && (
      <button
        type="button"
        onClick={() => navigate("/admin/cardapio")}
        title={pdvAccess.source === "pdv_only" ? "Gerenciar produtos" : "Gerenciar cardápio"}
        aria-label={pdvAccess.source === "pdv_only" ? "Gerenciar produtos" : "Gerenciar cardápio"}
        className="hidden md:flex fixed bottom-4 right-4 z-40 h-12 w-12 rounded-full bg-primary text-primary-foreground shadow-lg hover:shadow-xl hover:scale-105 active:scale-95 transition-all items-center justify-center border-2 border-background"
      >
        <Plus className="h-6 w-6" />
      </button>
      )}
      {managerTutorialOpen && (
        <PdvManagerTutorial
          onClose={() => closeManagerTutorial(false)}
          onOpenSettings={() => closeManagerTutorial(true)}
        />
      )}
    </div>
  );
};


export default PdvPageTeste;

