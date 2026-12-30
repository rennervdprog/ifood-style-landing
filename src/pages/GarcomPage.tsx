import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  ArrowLeft, Check, ChefHat, Loader2, LogOut, Minus, Pencil, Plus,
  Search, Send, Trash2, Utensils,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/utils";
import { pdvErrorMessage } from "@/lib/pdvError";
import {
  newWaiterKey,
  waiterDraftUnitPrice,
  waiterMatchesSearch,
  waiterSameNameTabs,
  waiterTabTitle,
  waiterGroupsForProduct,
  waiterMissingRequiredGroup,
  waiterTabTotal,
  tabServiceFeeConfig,
  type WaiterAddonGroup,
  type WaiterAddonItem,
  type WaiterDraftItem,
  type WaiterProduct,
} from "@/pages/pdv/waiter/waiterLogic";
import {
  EMPTY_DISCOUNT_REASON,
  discountReasonPayload,
  isDiscountReasonValid,
  type PdvDiscountReason,
} from "@/pages/pdv/state/pdvDiscountReason";
import { PdvReasonPicker } from "@/pages/pdv/components/PdvReasonPicker";

interface WaiterTable {
  id: string;
  label: string;
  seats: number;
  status: "free" | "occupied" | "billing";
}

interface WaiterTabItem {
  id: string;
  name: string;
  quantity: number;
  unit_price: number;
  addons: Array<{ name: string; groupName?: string }> | null;
  observations: string | null;
  operator_id: string | null;
  operator_name: string | null;
  sent_to_kitchen_at: string | null;
}

interface WaiterTab {
  id: string;
  table_id: string | null;
  code: string | null;
  customer_name: string | null;
  opened_at: string;
  opened_by_operator_id?: string | null;
  opened_by_operator_name: string | null;
  checkout_discount?: number | null;
  service_fee_enabled?: boolean | null;
  service_fee_percent?: number | null;
  paid_amount?: number | null;
  balance?: number | null;
  items: WaiterTabItem[];
}

interface Snapshot {
  store: { id: string; name: string };
  operator: { id: string; name: string };
  expires_at: string;
  service_fee: { enabled: boolean; percent: number };
  tables: WaiterTable[];
  tabs: WaiterTab[];
  products: WaiterProduct[];
  addon_groups: WaiterAddonGroup[];
}

interface StoredSession {
  token: string;
  expiresAt: string;
  storeName: string;
  operatorName: string;
}

const sessionKey = (storeKey: string) => `pdv:waiter:${storeKey}`;

function readSession(storeKey: string): StoredSession | null {
  try {
    const raw = localStorage.getItem(sessionKey(storeKey));
    if (!raw) return null;
    const session = JSON.parse(raw) as StoredSession;
    if (!session.token || new Date(session.expiresAt).getTime() <= Date.now()) {
      localStorage.removeItem(sessionKey(storeKey));
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

export default function GarcomPage() {
  const { storeKey = "" } = useParams();
  const [session, setSession] = useState<StoredSession | null>(() =>
    readSession(storeKey),
  );
  const [pin, setPin] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);
  // Nome antes do PIN: a página lista os garçons ativos da loja, o
  // garçom clica no nome dele e só então digita o PIN. Assim PIN
  // repetido entre garçons não confunde quem lançou.
  const [waiters, setWaiters] = useState<{ id: string; name: string }[] | null>(null);
  const [waitersError, setWaitersError] = useState<string | null>(null);
  const [selectedWaiter, setSelectedWaiter] = useState<{ id: string; name: string } | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedTabId, setSelectedTabId] = useState<string | null>(null);
  const [openingTable, setOpeningTable] = useState<WaiterTable | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<WaiterDraftItem[]>([]);
  const [configuring, setConfiguring] = useState<WaiterProduct | null>(null);
  const [selectedAddons, setSelectedAddons] = useState<WaiterAddonItem[]>([]);
  const [observation, setObservation] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [sending, setSending] = useState(false);
  const sendKeyRef = useRef<string | null>(null);
  const [removing, setRemoving] = useState<WaiterTabItem | null>(null);
  const [managerPin, setManagerPin] = useState("");
  const [removalReason, setRemovalReason] =
    useState<PdvDiscountReason>(EMPTY_DISCOUNT_REASON);
  const [tabMode, setTabMode] = useState<"mesas" | "nome" | null>(null);
  const [namedSearch, setNamedSearch] = useState("");
  const [showNewNamed, setShowNewNamed] = useState(false);
  const [newNamedName, setNewNamedName] = useState("");
  const [namedDuplicateConfirmed, setNamedDuplicateConfirmed] = useState(false);
  const namedOpenKeyRef = useRef<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");

  const clearSession = useCallback(() => {
    localStorage.removeItem(sessionKey(storeKey));
    setSession(null);
    setSnapshot(null);
    setSelectedTabId(null);
    setDraft([]);
  }, [storeKey]);

  const loadSnapshot = useCallback(async (token: string, quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const { data, error } = await supabase.rpc("pdv_waiter_snapshot" as any, {
        _token: token,
      } as any);
      if (error) throw error;
      setSnapshot(data as Snapshot);
    } catch (e: any) {
      const message = pdvErrorMessage(e, "Não foi possível carregar as mesas");
      if (message.includes("sessão do garçom") || message.includes("waiter_session")) {
        clearSession();
      }
      if (!quiet) toast.error(message);
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [clearSession]);

  useEffect(() => {
    if (!session) return;
    void loadSnapshot(session.token);
    const timer = window.setInterval(() => {
      void loadSnapshot(session.token, true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [session, loadSnapshot]);

  useEffect(() => {
    if (session) return;
    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase.rpc("pdv_waiter_list" as any, {
        _store_key: storeKey,
      } as any);
      if (cancelled) return;
      const result = data as any;
      if (error || !result?.ok) {
        setWaitersError(
          result?.error === "store_not_found"
            ? "Loja não encontrada neste link."
            : "Não foi possível carregar os garçons. Confira a internet e recarregue a página.",
        );
        setWaiters([]);
        return;
      }
      setWaiters((result.waiters ?? []) as { id: string; name: string }[]);
    })();
    return () => { cancelled = true; };
  }, [session, storeKey]);

  const login = async () => {
    if (pin.length < 4 || !selectedWaiter) return;
    setLoggingIn(true);
    try {
      const { data, error } = await supabase.rpc("pdv_waiter_login" as any, {
        _store_key: storeKey,
        _pin: pin,
        _operator_id: selectedWaiter.id,
      } as any);
      if (error) throw error;
      const result = data as any;
      if (!result?.ok) {
        toast.error(
          result?.error === "pin_locked"
            ? `Muitas tentativas. Aguarde ${result.retry_after_seconds ?? 900} segundos.`
            : result?.error === "store_not_found"
              ? "Loja não encontrada neste link."
              : "PIN do garçom incorreto.",
        );
        return;
      }
      const next: StoredSession = {
        token: result.token,
        expiresAt: result.expires_at,
        storeName: result.store_name,
        operatorName: result.operator_name,
      };
      localStorage.setItem(sessionKey(storeKey), JSON.stringify(next));
      setSession(next);
      setPin("");
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Não foi possível entrar"));
    } finally {
      setLoggingIn(false);
    }
  };

  const logout = async () => {
    if (session) {
      await supabase.rpc("pdv_waiter_logout" as any, {
        _token: session.token,
      } as any);
    }
    clearSession();
  };

  const selectedTab = snapshot?.tabs.find((tab) => tab.id === selectedTabId) ?? null;
  const tabByTable = useMemo(() => {
    const map = new Map<string, WaiterTab>();
    for (const tab of snapshot?.tabs ?? []) {
      if (tab.table_id) map.set(tab.table_id, tab);
    }
    return map;
  }, [snapshot]);

  const openTable = async () => {
    if (!session || !openingTable) return;
    setLoading(true);
    try {
      const { data, error } = await supabase.rpc("pdv_waiter_open_tab" as any, {
        _token: session.token,
        _table_id: openingTable.id,
        _customer_name: customerName.trim() || null,
      } as any);
      if (error) throw error;
      setOpeningTable(null);
      setCustomerName("");
      await loadSnapshot(session.token, true);
      setSelectedTabId(data as string);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Não foi possível abrir a mesa"));
      await loadSnapshot(session.token, true);
    } finally {
      setLoading(false);
    }
  };

  const namedTabs = (snapshot?.tabs ?? []).filter((tab) => !tab.table_id);
  const effectiveMode =
    tabMode ?? (snapshot && snapshot.tables.length === 0 ? "nome" : "mesas");
  const visibleNamedTabs = namedTabs.filter((tab) =>
    waiterMatchesSearch(namedSearch, tab.customer_name, tab.code),
  );
  const duplicateNamedTabs = waiterSameNameTabs(
    snapshot?.tabs ?? [],
    newNamedName,
  );
  const tabMinutes = (tab: WaiterTab) =>
    Math.max(0, Math.floor((Date.now() - new Date(tab.opened_at).getTime()) / 60000));
  const tabItemsTotal = (tab: WaiterTab) =>
    waiterTabTotal(tab.items, tabServiceFeeConfig(tab, snapshot?.service_fee), Number(tab.checkout_discount ?? 0)).total;
  // Saldo restante com pagamento parcial: o servidor manda pago/saldo;
  // sem migration, cai no total (comportamento de antes).
  const tabBalance = (tab: WaiterTab) =>
    tab.balance !== null && tab.balance !== undefined
      ? Number(tab.balance)
      : tabItemsTotal(tab);
  const tabPaid = (tab: WaiterTab) => Number(tab.paid_amount ?? 0);

  const openNamedTab = async () => {
    if (!session || newNamedName.trim().length < 2) return;
    if (duplicateNamedTabs.length > 0 && !namedDuplicateConfirmed) {
      setNamedDuplicateConfirmed(true);
      return;
    }
    setLoading(true);
    namedOpenKeyRef.current ??= newWaiterKey("open-named");
    try {
      const { data, error } = await supabase.rpc(
        "pdv_waiter_open_named_tab" as any,
        {
          _token: session.token,
          _customer_name: newNamedName.trim(),
          _idempotency_key: namedOpenKeyRef.current,
        } as any,
      );
      if (error) throw error;
      const tabId = (data as any)?.tab_id as string | undefined;
      setShowNewNamed(false);
      setNewNamedName("");
      setNamedDuplicateConfirmed(false);
      namedOpenKeyRef.current = null;
      await loadSnapshot(session.token, true);
      if (tabId) setSelectedTabId(tabId);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Não foi possível abrir a comanda no nome"));
      await loadSnapshot(session.token, true);
    } finally {
      setLoading(false);
    }
  };

  const saveTabName = async () => {
    if (!session || !selectedTab || nameDraft.trim().length < 2) return;
    setLoading(true);
    try {
      const { error } = await supabase.rpc(
        "pdv_waiter_set_tab_customer_name" as any,
        {
          _token: session.token,
          _tab_id: selectedTab.id,
          _customer_name: nameDraft.trim(),
        } as any,
      );
      if (error) throw error;
      toast.success("Nome do cliente atualizado.");
      setEditingName(false);
      await loadSnapshot(session.token, true);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Não foi possível editar o nome"));
    } finally {
      setLoading(false);
    }
  };

  const startConfigure = (product: WaiterProduct) => {
    const groups = waiterGroupsForProduct(snapshot?.addon_groups ?? [], product.id);
    if (groups.length === 0) {
      setDraft((items) => [
        ...items,
        {
          key: newWaiterKey("item"),
          product,
          quantity: 1,
          addons: [],
          observations: "",
        },
      ]);
      sendKeyRef.current = null;
      return;
    }
    setConfiguring(product);
    setSelectedAddons([]);
    setObservation("");
    setQuantity(1);
  };

  const confirmConfigure = () => {
    if (!configuring || !snapshot) return;
    const groups = waiterGroupsForProduct(snapshot.addon_groups, configuring.id);
    const missing = waiterMissingRequiredGroup(groups, selectedAddons);
    if (missing) {
      toast.error(`Escolha ao menos ${missing.min_select} em ${missing.name}.`);
      return;
    }
    setDraft((items) => [
      ...items,
      {
        key: newWaiterKey("item"),
        product: configuring,
        quantity,
        addons: selectedAddons,
        observations: observation.trim(),
      },
    ]);
    sendKeyRef.current = null;
    setConfiguring(null);
  };

  const sendDraft = async () => {
    if (!session || !selectedTab || draft.length === 0 || sending) return;
    setSending(true);
    sendKeyRef.current ??= newWaiterKey("send");
    try {
      const { error } = await supabase.rpc("pdv_waiter_add_items" as any, {
        _token: session.token,
        _tab_id: selectedTab.id,
        _send_key: sendKeyRef.current,
        _items: draft.map((item) => ({
          idempotency_key: item.key,
          product_id: item.product.id,
          quantity: item.quantity,
          addons: item.addons.map((addon) => ({ id: addon.id })),
          observations: item.observations || null,
        })),
      } as any);
      if (error) throw error;
      toast.success("Pedido enviado para a cozinha e para o caixa.");
      setDraft([]);
      sendKeyRef.current = null;
      await loadSnapshot(session.token, true);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Não foi possível enviar o pedido"));
    } finally {
      setSending(false);
    }
  };

  const removeItem = async () => {
    if (!session || !removing) return;
    if (removing.sent_to_kitchen_at && managerPin.length < 4) {
      toast.error("Item já enviado pede o PIN do gerente.");
      return;
    }
    if (removing.sent_to_kitchen_at && !isDiscountReasonValid(removalReason)) {
      toast.error("Escolha o motivo do cancelamento.");
      return;
    }
    setLoading(true);
    try {
      const { error } = await supabase.rpc("pdv_waiter_remove_item" as any, {
        _token: session.token,
        _item_id: removing.id,
        _manager_pin: managerPin || null,
        _reason_category: discountReasonPayload(removalReason).category,
        _reason_text: discountReasonPayload(removalReason).text,
      } as any);
      if (error) throw error;
      toast.success("Item cancelado.");
      setRemoving(null);
      setManagerPin("");
      setRemovalReason(EMPTY_DISCOUNT_REASON);
      await loadSnapshot(session.token, true);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Não foi possível cancelar o item"));
    } finally {
      setLoading(false);
    }
  };

  if (!session) {
    return (
      <main className="min-h-screen bg-background px-4 py-10 text-foreground">
        <div className="mx-auto w-full max-w-sm">
          <div className="mb-6 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <Utensils className="h-7 w-7" />
          </div>
          <h1 className="text-2xl font-black">Modo garçom</h1>
          {!selectedWaiter ? (
            <>
              <p className="mt-2 text-sm text-muted-foreground">
                Toque no seu nome para entrar.
              </p>
              {waiters === null ? (
                <div className="mt-8 flex justify-center">
                  <Loader2 className="h-7 w-7 animate-spin text-primary" />
                </div>
              ) : waitersError ? (
                <p className="mt-6 rounded-xl border border-border bg-card px-4 py-3 text-sm">
                  {waitersError}
                </p>
              ) : waiters.length === 0 ? (
                <p className="mt-6 rounded-xl border border-border bg-card px-4 py-3 text-sm">
                  Nenhum garçom cadastrado ainda. Peça ao gerente para cadastrar
                  em PDV, Mais, Operadores, com cargo Garçom.
                </p>
              ) : (
                <div className="mt-6 space-y-2">
                  {waiters.map((waiter) => (
                    <button
                      key={waiter.id}
                      onClick={() => { setSelectedWaiter(waiter); setPin(""); }}
                      className="flex h-14 w-full items-center rounded-xl border border-border bg-card px-4 text-left text-base font-bold"
                    >
                      {waiter.name}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <p className="mt-2 text-sm text-muted-foreground">
                Olá, {selectedWaiter.name}. Digite seu PIN para ver as mesas e
                lançar pedidos.
              </p>
              <input
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                onKeyDown={(e) => e.key === "Enter" && void login()}
                type="password"
                inputMode="numeric"
                autoFocus
                placeholder="PIN"
                className="mt-6 h-14 w-full rounded-xl border border-input bg-card px-4 text-center text-2xl font-black tracking-[0.4em] outline-none focus:ring-2 focus:ring-primary/40"
              />
              <button
                onClick={() => void login()}
                disabled={loggingIn || pin.length < 4}
                className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary font-black text-primary-foreground disabled:opacity-50"
              >
                {loggingIn && <Loader2 className="h-4 w-4 animate-spin" />}
                Entrar
              </button>
              <button
                onClick={() => { setSelectedWaiter(null); setPin(""); }}
                className="mt-3 h-11 w-full rounded-xl border border-border bg-card font-bold"
              >
                Não sou eu, voltar
              </button>
            </>
          )}
        </div>
      </main>
    );
  }

  const products = (snapshot?.products ?? []).filter((product) =>
    waiterMatchesSearch(query, product.name),
  );
  const totals = selectedTab
    ? waiterTabTotal(selectedTab.items, tabServiceFeeConfig(selectedTab, snapshot?.service_fee), Number(selectedTab.checkout_discount ?? 0))
    : null;
  const draftTotal = draft.reduce((sum, item) => {
    const groups = waiterGroupsForProduct(snapshot?.addon_groups ?? [], item.product.id);
    return sum + waiterDraftUnitPrice(item.product, groups, item.addons) * item.quantity;
  }, 0);

  return (
    <main className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          {selectedTab && (
            <button
              onClick={() => { setSelectedTabId(null); setDraft([]); }}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-border"
              aria-label="Voltar às mesas"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-black">
              {snapshot?.store.name ?? session.storeName}
            </p>
            <p className="text-xs text-muted-foreground">
              Garçom: {snapshot?.operator.name ?? session.operatorName}
            </p>
          </div>
          <button
            onClick={() => void logout()}
            className="flex h-10 items-center gap-1.5 rounded-xl border border-border px-3 text-xs font-bold"
          >
            <LogOut className="h-4 w-4" /> Sair
          </button>
        </div>
      </header>

      <div className="mx-auto w-full max-w-3xl px-4 py-4 pb-32">
        {!snapshot ? (
          <div className="flex justify-center py-16">
            <Loader2 className="h-7 w-7 animate-spin text-primary" />
          </div>
        ) : !selectedTab ? (
          <>
            <h1 className="text-xl font-black">Mesas e comandas</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Mesa do salão ou comanda direto no nome do cliente, sem número inventado.
            </p>
            <div className="mt-4 grid grid-cols-2 gap-1 rounded-2xl border border-border bg-card p-1" role="tablist" aria-label="Mesas ou comanda no nome">
              <button
                role="tab"
                aria-selected={effectiveMode === "mesas"}
                onClick={() => setTabMode("mesas")}
                className={`h-11 rounded-xl text-sm font-black ${effectiveMode === "mesas" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
              >
                Mesas
              </button>
              <button
                role="tab"
                aria-selected={effectiveMode === "nome"}
                onClick={() => setTabMode("nome")}
                className={`h-11 rounded-xl text-sm font-black ${effectiveMode === "nome" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
              >
                No nome{namedTabs.length > 0 ? ` (${namedTabs.length})` : ""}
              </button>
            </div>

            {effectiveMode === "mesas" ? (
              <>
                <p className="mt-4 text-sm text-muted-foreground">
                  Toque numa mesa livre para abrir ou numa ocupada para lançar.
                </p>
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {(snapshot?.tables ?? []).map((table) => {
                    const tab = tabByTable.get(table.id);
                    return (
                      <button
                        key={table.id}
                        onClick={() => {
                          if (tab) setSelectedTabId(tab.id);
                          else setOpeningTable(table);
                        }}
                        className={`min-h-28 rounded-2xl border p-3 text-left ${
                          tab
                            ? "border-primary/40 bg-primary/10"
                            : "border-border bg-card"
                        }`}
                      >
                        <span className="block text-base font-black break-words [overflow-wrap:anywhere]">{table.label}</span>
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {table.seats} lugares
                        </span>
                        <span className="mt-3 block text-xs font-black text-primary">
                          {tab ? tab.customer_name || "Comanda aberta" : "Livre"}
                        </span>
                        {tab && (
                          <span className="block text-xs text-muted-foreground">
                            {formatBRL(tabBalance(tab))}
                            {tabPaid(tab) > 0 ? ` · saldo restante (pago ${formatBRL(tabPaid(tab))})` : ""}
                            {" · "}
                            {tab.items.length} {tab.items.length === 1 ? "item" : "itens"}
                            {" · aberta há "}
                            {tabMinutes(tab)} min
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                {(snapshot?.tables.length ?? 0) === 0 && (
                  <div className="py-10 text-center">
                    <p className="text-sm text-muted-foreground">
                      Nenhuma mesa cadastrada. Sem problema: abra a comanda direto no nome do cliente, ou peça ao gerente para cadastrar mesas no PDV, em Mesas, no botão “+”, em “Nova mesa”.
                    </p>
                    <button
                      onClick={() => setTabMode("nome")}
                      className="mt-4 h-11 rounded-xl bg-primary px-5 font-black text-primary-foreground"
                    >
                      Abrir comanda no nome
                    </button>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="relative mt-4">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <input
                    value={namedSearch}
                    onChange={(e) => setNamedSearch(e.target.value)}
                    placeholder="Buscar por nome ou código"
                    aria-label="Buscar comanda por nome ou código"
                    className="h-11 w-full rounded-xl border border-input bg-card pl-10 pr-3 text-sm outline-none focus:ring-2 focus:ring-primary/40"
                  />
                </div>
                <div className="mt-3 space-y-2">
                  {visibleNamedTabs.map((tab) => (
                    <button
                      key={tab.id}
                      onClick={() => setSelectedTabId(tab.id)}
                      className="w-full rounded-2xl border border-primary/40 bg-primary/5 p-3 text-left"
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 break-words [overflow-wrap:anywhere] text-base font-black">
                          {tab.customer_name || "Comanda no nome"}
                        </span>
                        <span className="shrink-0 text-sm font-black tabular-nums">
                          {formatBRL(tabBalance(tab))}
                        </span>
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {tab.code ? `#${tab.code} · ` : ""}
                        {tab.items.length} {tab.items.length === 1 ? "item" : "itens"}
                        {" · aberta há "}{tabMinutes(tab)} min
                        {tab.opened_by_operator_name ? ` · aberta por ${tab.opened_by_operator_name}` : ""}
                        {tabPaid(tab) > 0 ? ` · saldo restante, pago ${formatBRL(tabPaid(tab))}` : ""}
                      </span>
                    </button>
                  ))}
                  {visibleNamedTabs.length === 0 && (
                    <p className="py-10 text-center text-sm text-muted-foreground">
                      {namedSearch.trim()
                        ? `Nenhuma comanda no nome encontrada para “${namedSearch.trim()}”.`
                        : "Nenhuma comanda no nome aberta. Toque em “+ Nova comanda” e digite o nome do cliente."}
                    </p>
                  )}
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <h1 className="text-xl font-black">
              {waiterTabTitle(
                selectedTab,
                snapshot?.tables.find((t) => t.id === selectedTab.table_id)?.label,
              )}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>
                {selectedTab.table_id
                  ? selectedTab.customer_name || "Sem nome"
                  : "Comanda no nome"}
                {selectedTab.opened_by_operator_name
                  ? ` · aberta por ${selectedTab.opened_by_operator_name}`
                  : ""}
                {` · aberta há ${tabMinutes(selectedTab)} min`}
              </span>
              {snapshot &&
                selectedTab.opened_by_operator_id === snapshot.operator.id && (
                  <button
                    type="button"
                    aria-label="Editar nome do cliente"
                    title="Editar nome do cliente"
                    onClick={() => {
                      setNameDraft(selectedTab.customer_name ?? "");
                      setEditingName(true);
                    }}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border text-foreground"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
            </div>
            {editingName && (
              <div className="mt-3 flex gap-2">
                <input
                  autoFocus
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  placeholder="Nome do cliente"
                  aria-label="Nome do cliente"
                  className="min-w-0 flex-1 rounded-xl border border-input bg-card px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary/40"
                />
                <button
                  type="button"
                  disabled={loading || nameDraft.trim().length < 2}
                  onClick={() => void saveTabName()}
                  className="rounded-xl bg-primary px-4 text-sm font-black text-primary-foreground disabled:opacity-50"
                >
                  Salvar
                </button>
                <button
                  type="button"
                  onClick={() => setEditingName(false)}
                  className="rounded-xl border border-border px-3 text-sm font-bold"
                >
                  Cancelar
                </button>
              </div>
            )}

            <section className="mt-4 rounded-2xl border border-border bg-card p-3">
              <h2 className="text-sm font-black">Já lançado</h2>
              {selectedTab.items.length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">
                  Nenhum item enviado ainda.
                </p>
              ) : (
                <div className="mt-2 divide-y divide-border/60">
                  {selectedTab.items.map((item) => (
                    <div key={item.id} className="flex gap-2 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold">
                          {item.quantity}× {item.name}
                        </p>
                        {(item.addons ?? []).map((addon, index) => (
                          <p key={index} className="text-xs text-muted-foreground">
                            + {addon.name}
                          </p>
                        ))}
                        {item.observations && (
                          <p className="text-xs font-bold">Obs.: {item.observations}</p>
                        )}
                        <p className="text-xs text-muted-foreground">
                          {item.operator_name ? `${item.operator_name} · ` : ""}
                          {item.sent_to_kitchen_at ? "enviado à cozinha" : "na comanda"}
                        </p>
                      </div>
                      <span className="text-sm font-black tabular-nums">
                        {formatBRL(Number(item.quantity) * Number(item.unit_price))}
                      </span>
                      <button
                        onClick={() => setRemoving(item)}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-destructive hover:bg-destructive/10"
                        aria-label={`Cancelar ${item.name}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {totals && (
                <div className="mt-3 border-t border-border pt-3 text-sm">
                  <div className="flex justify-between">
                    <span>Subtotal</span><span>{formatBRL(totals.subtotal)}</span>
                  </div>
                  {totals.serviceFee > 0 && (
                    <div className="flex justify-between text-muted-foreground">
                      <span>Taxa de serviço ({tabServiceFeeConfig(selectedTab, snapshot?.service_fee).percent}%)</span>
                      <span>{formatBRL(totals.serviceFee)}</span>
                    </div>
                  )}
                  <div className="mt-1 flex justify-between text-base font-black">
                    <span>Total da comanda</span><span>{formatBRL(totals.total)}</span>
                  </div>
                  {tabPaid(selectedTab) > 0 && (
                    <>
                      <div className="flex justify-between text-muted-foreground">
                        <span>Já pago no caixa</span><span>−{formatBRL(tabPaid(selectedTab))}</span>
                      </div>
                      <div className="flex justify-between font-black text-primary">
                        <span>Saldo restante</span><span>{formatBRL(tabBalance(selectedTab))}</span>
                      </div>
                    </>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">
                    Fechamento e pagamento são no caixa.
                  </p>
                </div>
              )}
            </section>

            {draft.length > 0 && (
              <section className="mt-4 rounded-2xl border border-primary/40 bg-primary/5 p-3">
                <h2 className="flex items-center gap-2 text-sm font-black">
                  <ChefHat className="h-4 w-4 text-primary" /> Para enviar
                </h2>
                <div className="mt-2 space-y-2">
                  {draft.map((item) => (
                    <div key={item.key} className="flex gap-2 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="font-bold">{item.quantity}× {item.product.name}</p>
                        {item.addons.map((addon) => (
                          <p key={addon.id} className="text-xs text-muted-foreground">
                            + {addon.name}
                          </p>
                        ))}
                        {item.observations && (
                          <p className="text-xs font-bold">Obs.: {item.observations}</p>
                        )}
                      </div>
                      <button
                        onClick={() => {
                          setDraft((items) => items.filter((i) => i.key !== item.key));
                          sendKeyRef.current = null;
                        }}
                        className="flex h-9 w-9 items-center justify-center rounded-lg text-destructive"
                        aria-label="Remover do envio"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="mt-5">
              <h2 className="text-sm font-black">Adicionar item</h2>
              <div className="relative mt-2">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar produto"
                  className="h-11 w-full rounded-xl border border-input bg-card pl-10 pr-3 text-sm outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {products.map((product) => (
                  <button
                    key={product.id}
                    onClick={() => startConfigure(product)}
                    className="flex min-h-14 items-center gap-2 rounded-xl border border-border bg-card px-3 py-2.5 text-left"
                  >
                    <span className="min-w-0 flex-1 truncate text-sm font-bold">
                      {product.name}
                    </span>
                    <span className="text-sm font-black tabular-nums">
                      {formatBRL(Number(product.price))}
                    </span>
                    <Plus className="h-4 w-4 shrink-0 text-primary" />
                  </button>
                ))}
              </div>
            </section>
          </>
        )}
      </div>

      {selectedTab && draft.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background/95 p-3 backdrop-blur">
          <button
            onClick={() => void sendDraft()}
            disabled={sending}
            className="mx-auto flex h-12 w-full max-w-3xl items-center justify-center gap-2 rounded-xl bg-primary font-black text-primary-foreground disabled:opacity-50"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Enviar para a cozinha · {formatBRL(draftTotal)}
          </button>
        </div>
      )}

      {!selectedTab && snapshot && effectiveMode === "nome" && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background/95 p-3 backdrop-blur">
          <button
            onClick={() => {
              setNewNamedName("");
              setNamedDuplicateConfirmed(false);
              namedOpenKeyRef.current = newWaiterKey("open-named");
              setShowNewNamed(true);
            }}
            className="mx-auto flex h-12 w-full max-w-3xl items-center justify-center gap-2 rounded-xl bg-primary font-black text-primary-foreground"
          >
            <Plus className="h-5 w-5" /> Nova comanda
          </button>
        </div>
      )}

      {showNewNamed && (
        <div className="fixed inset-0 z-30 flex items-end bg-black/60 sm:items-center sm:justify-center">
          <div className="w-full rounded-t-3xl bg-card p-5 sm:max-w-sm sm:rounded-3xl">
            <h2 className="text-lg font-black">Comanda no nome</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Sem mesa e sem número inventado: a comanda fica no nome do cliente, com um código curto para desempatar.
            </p>
            <label className="mt-4 block text-xs font-bold uppercase text-muted-foreground">
              Nome do cliente
            </label>
            <input
              value={newNamedName}
              onChange={(e) => {
                setNewNamedName(e.target.value);
                setNamedDuplicateConfirmed(false);
              }}
              onKeyDown={(e) => e.key === "Enter" && void openNamedTab()}
              autoFocus
              placeholder="Ex.: João"
              className="mt-1 h-12 w-full rounded-xl border border-input bg-background px-3 outline-none focus:ring-2 focus:ring-primary/40"
            />
            {duplicateNamedTabs.length > 0 && namedDuplicateConfirmed && (
              <div className="mt-3 rounded-xl border border-primary/40 bg-primary/5 p-3 text-sm">
                <p className="font-bold">
                  Já tem comanda aberta para {newNamedName.trim()}
                  {duplicateNamedTabs[0].code ? ` · #${duplicateNamedTabs[0].code}` : ""}
                  {duplicateNamedTabs[0].table_id ? " numa mesa" : ""}, há{" "}
                  {tabMinutes(duplicateNamedTabs[0])} min,{" "}
                  {formatBRL(tabItemsTotal(duplicateNamedTabs[0]))}.
                </p>
                <p className="mt-1 text-muted-foreground">
                  Abrir essa ou criar outra? Nunca juntamos sozinho.
                </p>
                <div className="mt-3 flex gap-2">
                  <button
                    onClick={() => {
                      setShowNewNamed(false);
                      setSelectedTabId(duplicateNamedTabs[0].id);
                    }}
                    className="h-10 flex-1 rounded-xl border border-border font-bold"
                  >
                    Abrir essa
                  </button>
                  <button
                    onClick={() => void openNamedTab()}
                    disabled={loading}
                    className="h-10 flex-1 rounded-xl bg-primary font-black text-primary-foreground disabled:opacity-50"
                  >
                    Criar outra
                  </button>
                </div>
              </div>
            )}
            <div className="mt-4 flex gap-2">
              <button
                onClick={() => setShowNewNamed(false)}
                className="h-11 flex-1 rounded-xl border border-border font-bold"
              >
                Cancelar
              </button>
              {!(duplicateNamedTabs.length > 0 && namedDuplicateConfirmed) && (
                <button
                  onClick={() => void openNamedTab()}
                  disabled={loading || newNamedName.trim().length < 2}
                  className="h-11 flex-1 rounded-xl bg-primary font-black text-primary-foreground disabled:opacity-50"
                >
                  {duplicateNamedTabs.length > 0 ? "Conferir nome" : "Abrir e lançar"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {openingTable && (
        <div className="fixed inset-0 z-30 flex items-end bg-black/60 sm:items-center sm:justify-center">
          <div className="w-full rounded-t-3xl bg-card p-5 sm:max-w-sm sm:rounded-3xl">
            <h2 className="text-lg font-black">Abrir {openingTable.label}</h2>
            <label className="mt-4 block text-xs font-bold uppercase text-muted-foreground">
              Nome do cliente
            </label>
            <input
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              autoFocus
              placeholder="Ex.: Maria Clara"
              className="mt-1 h-12 w-full rounded-xl border border-input bg-background px-3 outline-none focus:ring-2 focus:ring-primary/40"
            />
            <div className="mt-4 flex gap-2">
              <button
                onClick={() => setOpeningTable(null)}
                className="h-11 flex-1 rounded-xl border border-border font-bold"
              >
                Cancelar
              </button>
              <button
                onClick={() => void openTable()}
                disabled={loading}
                className="h-11 flex-1 rounded-xl bg-primary font-black text-primary-foreground disabled:opacity-50"
              >
                Abrir mesa
              </button>
            </div>
          </div>
        </div>
      )}

      {configuring && snapshot && (
        <div className="fixed inset-0 z-30 flex items-end bg-black/60 sm:items-center sm:justify-center">
          <div className="max-h-[92vh] w-full overflow-y-auto rounded-t-3xl bg-card p-5 sm:max-w-md sm:rounded-3xl">
            <h2 className="text-lg font-black">{configuring.name}</h2>
            {waiterGroupsForProduct(snapshot.addon_groups, configuring.id).map((group) => (
              <div key={group.id} className="mt-4">
                <p className="text-sm font-black">
                  {group.name}
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    {group.min_select > 0
                      ? `escolha ao menos ${group.min_select}`
                      : "opcional"}
                    {group.max_select > 0 ? ` · até ${group.max_select}` : ""}
                  </span>
                </p>
                <div className="mt-2 space-y-1.5">
                  {group.items.map((addon) => {
                    const selected = selectedAddons.some((item) => item.id === addon.id);
                    return (
                      <button
                        key={addon.id}
                        onClick={() => {
                          setSelectedAddons((items) => {
                            if (selected) return items.filter((item) => item.id !== addon.id);
                            const inGroup = items.filter((item) => item.group_id === group.id);
                            if (group.max_select > 0 && inGroup.length >= group.max_select) {
                              if (group.max_select === 1) {
                                return [
                                  ...items.filter((item) => item.group_id !== group.id),
                                  addon,
                                ];
                              }
                              toast.error(`Até ${group.max_select} em ${group.name}.`);
                              return items;
                            }
                            return [...items, addon];
                          });
                        }}
                        className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-sm ${
                          selected
                            ? "border-primary bg-primary/10 font-bold"
                            : "border-border"
                        }`}
                      >
                        <span className="flex-1">{addon.name}</span>
                        <span className="tabular-nums">
                          {Number(addon.price) > 0 ? `+ ${formatBRL(Number(addon.price))}` : "sem custo"}
                        </span>
                        {selected && <Check className="h-4 w-4 text-primary" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <label className="mt-4 block text-xs font-bold uppercase text-muted-foreground">
              Observação
            </label>
            <input
              value={observation}
              onChange={(e) => setObservation(e.target.value)}
              placeholder="Ex.: sem cebola, ponto da carne"
              className="mt-1 h-11 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-primary/40"
            />
            <div className="mt-4 flex items-center justify-between">
              <span className="text-sm font-bold">Quantidade</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-border"
                  aria-label="Diminuir"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <span className="w-8 text-center font-black">{quantity}</span>
                <button
                  onClick={() => setQuantity((q) => Math.min(100, q + 1))}
                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-border"
                  aria-label="Aumentar"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="mt-5 flex gap-2">
              <button
                onClick={() => setConfiguring(null)}
                className="h-11 flex-1 rounded-xl border border-border font-bold"
              >
                Cancelar
              </button>
              <button
                onClick={confirmConfigure}
                className="h-11 flex-1 rounded-xl bg-primary font-black text-primary-foreground"
              >
                Adicionar · {formatBRL(
                  waiterDraftUnitPrice(
                    configuring,
                    waiterGroupsForProduct(snapshot.addon_groups, configuring.id),
                    selectedAddons,
                  ) * quantity,
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {removing && (
        <div className="fixed inset-0 z-30 flex items-end bg-black/60 sm:items-center sm:justify-center">
          <div className="w-full rounded-t-3xl bg-card p-5 sm:max-w-sm sm:rounded-3xl">
            <h2 className="text-lg font-black">Cancelar item</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {removing.quantity}× {removing.name}
              {removing.sent_to_kitchen_at
                ? " já foi enviado à cozinha. Só cancela com PIN do gerente e a cozinha recebe o aviso."
                : " ainda não foi enviado."}
            </p>
            {removing.sent_to_kitchen_at && (
              <div className="mt-4">
                <PdvReasonPicker
                  value={removalReason}
                  onChange={setRemovalReason}
                  label="Motivo do cancelamento"
                />
              </div>
            )}
            {removing.sent_to_kitchen_at && (
              <input
                value={managerPin}
                onChange={(e) => setManagerPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                type="password"
                inputMode="numeric"
                placeholder="PIN do gerente"
                className="mt-4 h-12 w-full rounded-xl border border-input bg-background px-3 text-center font-black tracking-[0.4em] outline-none focus:ring-2 focus:ring-primary/40"
              />
            )}
            <div className="mt-4 flex gap-2">
              <button
                onClick={() => { setRemoving(null); setManagerPin(""); setRemovalReason(EMPTY_DISCOUNT_REASON); }}
                className="h-11 flex-1 rounded-xl border border-border font-bold"
              >
                Voltar
              </button>
              <button
                onClick={() => void removeItem()}
                disabled={loading}
                className="h-11 flex-1 rounded-xl bg-destructive font-black text-destructive-foreground disabled:opacity-50"
              >
                Cancelar item
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
