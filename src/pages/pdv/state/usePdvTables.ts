import { useCallback, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/** Fase 4 item 4.8 (F6-estática): TTLs e intervalos antes hardcoded. */
const TABLES_STALE_MS = 0; // saldo/mesa nunca decide de cache velho
const TAB_ITEMS_STALE_MS = 0; // 0 = sempre desatualizado; o polling manda
const TAB_ITEMS_REFETCH_MS = 4_000;
const TAB_TOTALS_STALE_MS = 0;
const TAB_TOTALS_REFETCH_MS = 8_000;

/**
 * Timeout de fechamento (P1 reteste 23/12/2026): a tela ficou em
 * "Fechando/Sem conexão" até recarregar. A chamada ganha prazo;
 * estourado o prazo, quem chama CONFERE o estado no servidor
 * (comanda/turno fechou?) e mostra estado recuperável — o retry é
 * idempotente no servidor, nunca duplica a venda.
 */
export const PDV_CLOSE_TIMEOUT_MS = 20_000;

export class PdvTimeoutError extends Error {
  constructor(label: string) {
    super(`pdv_timeout: ${label} demorou demais e não foi confirmado`);
    this.name = "PdvTimeoutError";
  }
}

export function withPdvTimeout<T>(
  promise: PromiseLike<T>,
  label: string,
  ms: number = PDV_CLOSE_TIMEOUT_MS,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PdvTimeoutError(label)), ms);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

export function isPdvTimeoutOrNetworkError(error: unknown): boolean {
  if (error instanceof PdvTimeoutError) return true;
  const message = String((error as any)?.message ?? error ?? "");
  return /pdv_timeout|failed to fetch|network|load failed|sem conexão/i
    .test(message);
}

/** A comanda já fechou no servidor? (confirmação pós-timeout) */
export async function verifyTabClosed(
  tabId: string,
): Promise<{ closed: boolean; orderId: string | null }> {
  const { data, error } = await (supabase as any)
    .from("pdv_tabs")
    .select("status,order_id")
    .eq("id", tabId)
    .maybeSingle();
  if (error || !data) return { closed: false, orderId: null };
  return {
    closed: data.status === "closed" && !!data.order_id,
    orderId: data.order_id ?? null,
  };
}

export interface PdvTableRow {
  id: string;
  store_id: string;
  label: string;
  seats: number;
  status: "free" | "occupied" | "billing";
  sort_order: number;
  opened_at: string | null;
}

export interface PdvTabRow {
  id: string;
  store_id: string;
  table_id: string | null;
  code: string | null;
  customer_name: string | null;
  status: "open" | "closed" | "canceled";
  opened_at: string;
  closed_at: string | null;
  opened_by_operator_id?: string | null;
  opened_by_operator_name?: string | null;
  waiter_operator_id?: string | null;
  waiter_operator_name?: string | null;
  opened_by_cashier_operator_name?: string | null;
  closed_by_cashier_operator_name?: string | null;
  checkout_discount?: number | null;
  checkout_discount_pct?: number | null;
  checkout_discount_authorized_by_operator_id?: string | null;
  checkout_discount_authorized_by_name?: string | null;
  checkout_discount_authorized_subtotal?: number | null;
  checkout_discount_authorized_discount?: number | null;
  checkout_discount_reason_category?: string | null;
  checkout_discount_reason_text?: string | null;
  /** Snapshot da taxa na abertura (null = comanda pré-migration). */
  service_fee_enabled?: boolean | null;
  service_fee_percent?: number | null;
}

export interface PdvTabItemRow {
  id: string;
  tab_id: string;
  product_id: string | null;
  name: string;
  quantity: number;
  unit_price: number;
  addons: any;
  observations: string | null;
  metadata: any;
  created_at: string;
  operator_id?: string | null;
  operator_name?: string | null;
  sent_to_kitchen_at?: string | null;
}

/** Lista mesas + comandas abertas da loja. */
export function usePdvTables(storeId: string | undefined | null) {
  const qc = useQueryClient();
  const enabled = !!storeId;

  const tables = useQuery({
    queryKey: ["pdv-tables", storeId],
    enabled,
    staleTime: TABLES_STALE_MS,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("pdv_tables")
        .select("id,store_id,label,seats,status,sort_order,opened_at")
        .eq("store_id", storeId)
        .order("sort_order", { ascending: true })
        .order("label", { ascending: true });
      if (error) throw error;
      return (data ?? []) as PdvTableRow[];
    },
  });

  const tabs = useQuery({
    queryKey: ["pdv-tabs-open", storeId],
    enabled,
    staleTime: TABLES_STALE_MS,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    queryFn: async () => {
      const baseCols =
        "id,store_id,table_id,code,customer_name,status,opened_at,closed_at,opened_by_operator_id,opened_by_operator_name,waiter_operator_id,waiter_operator_name,opened_by_cashier_operator_name,closed_by_cashier_operator_name,checkout_discount,checkout_discount_pct,checkout_discount_authorized_by_operator_id,checkout_discount_authorized_by_name,checkout_discount_authorized_subtotal,checkout_discount_authorized_discount,checkout_discount_reason_category,checkout_discount_reason_text";
      const run = (cols: string) => (supabase as any)
        .from("pdv_tabs")
        .select(cols)
        .eq("store_id", storeId)
        .eq("status", "open")
        .order("opened_at", { ascending: true });
      // Snapshot da taxa da abertura; banco sem a migration ainda
      // não tem as colunas — cai na lista antiga (taxa da loja).
      let { data, error } = await run(
        `${baseCols},service_fee_enabled,service_fee_percent`);
      if (error && /service_fee_(enabled|percent)/.test(error.message || "")) {
        ({ data, error } = await run(baseCols));
      }
      if (error) throw error;
      return (data ?? []) as PdvTabRow[];
    },
  });

  // Realtime: atualiza ao vivo
  useEffect(() => {
    if (!storeId) return;
    const ch = (supabase as any)
      .channel(`pdv-tables-${storeId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "pdv_tables", filter: `store_id=eq.${storeId}` }, () => {
        qc.invalidateQueries({ queryKey: ["pdv-tables", storeId] });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "pdv_tabs", filter: `store_id=eq.${storeId}` }, () => {
        qc.invalidateQueries({ queryKey: ["pdv-tabs-open", storeId] });
        qc.invalidateQueries({ queryKey: ["pdv-tables", storeId] });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "pdv_tab_items" }, () => {
        qc.invalidateQueries({ queryKey: ["pdv-tabs-totals"] });
        qc.invalidateQueries({ queryKey: ["pdv-tab-items"] });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "pdv_tab_payments", filter: `store_id=eq.${storeId}` }, () => {
        qc.invalidateQueries({ queryKey: ["pdv-tabs-paid"] });
        qc.invalidateQueries({ queryKey: ["pdv-tab-payments"] });
        qc.invalidateQueries({ queryKey: ["pdv-tabs-open", storeId] });
      })
      .subscribe();
    return () => { (supabase as any).removeChannel(ch); };
  }, [storeId, qc]);

  const refresh = useCallback(async () => {
    await Promise.all([
      qc.refetchQueries({ queryKey: ["pdv-tables", storeId] }),
      qc.refetchQueries({ queryKey: ["pdv-tabs-open", storeId] }),
      qc.refetchQueries({ queryKey: ["pdv-tabs-totals"] }),
      qc.refetchQueries({ queryKey: ["pdv-tabs-paid"] }),
    ]);
  }, [qc, storeId]);

  return {
    tables: tables.data ?? [],
    tabs: tabs.data ?? [],
    loading: tables.isLoading || tabs.isLoading,
    syncing: tables.isFetching || tabs.isFetching,
    refresh,
  };
}

/** Itens de uma comanda. */
export function usePdvTabItems(tabId: string | null | undefined) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["pdv-tab-items", tabId],
    enabled: !!tabId,
    staleTime: TAB_ITEMS_STALE_MS,
    refetchInterval: TAB_ITEMS_REFETCH_MS,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("pdv_tab_items")
        .select("*")
        .eq("tab_id", tabId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as PdvTabItemRow[];
    },
  });

  useEffect(() => {
    if (!tabId) return;
    const ch = (supabase as any)
      .channel(`pdv-tab-items-${tabId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "pdv_tab_items", filter: `tab_id=eq.${tabId}` }, () => {
        qc.invalidateQueries({ queryKey: ["pdv-tab-items", tabId] });
      })
      .subscribe();
    return () => { (supabase as any).removeChannel(ch); };
  }, [tabId, qc]);

  const refetch = useCallback(() => {
    qc.invalidateQueries({ queryKey: ["pdv-tab-items", tabId] });
  }, [qc, tabId]);

  return { items: q.data ?? [], loading: q.isLoading, refetch };
}

// ── RPC wrappers ────────────────────────────────────────────────────────────

export async function rpcOpenTab(args: {
  storeId: string; tableId?: string | null; code?: string | null; customerName?: string | null;
  waiterOperatorId?: string | null;
  cashierOperatorId?: string | null; cashierOperatorName?: string | null;
}) {
  const { data, error } = await (supabase as any).rpc("pdv_open_tab", {
    _store_id: args.storeId,
    _table_id: args.tableId ?? null,
    _code: args.code ?? null,
    _customer_name: args.customerName ?? null,
    _waiter_operator_id: args.waiterOperatorId ?? null,
    // Caixa que abriu, separado do garçom responsável. Sem
    // operador selecionado, quem abre é o dono (nome explícito,
    // nunca o nome da loja nem o gerente autorizador).
    _cashier_operator_id: args.cashierOperatorId ?? null,
    _cashier_operator_name:
      args.cashierOperatorName ?? (args.cashierOperatorId ? null : "Dono da loja"),
  });
  if (error) throw error;
  return data as string; // tab_id
}

export async function rpcAddTabItem(args: {
  tabId: string; productId?: string | null; name: string; quantity: number; unitPrice: number;
  addons?: any; observations?: string | null; metadata?: any;
  operatorId?: string | null; operatorName?: string | null;
}) {
  const { data, error } = await (supabase as any).rpc("pdv_add_tab_item", {
    _tab_id: args.tabId,
    _product_id: args.productId ?? null,
    _name: args.name,
    _quantity: args.quantity,
    _unit_price: args.unitPrice,
    _addons: args.addons ?? null,
    _observations: args.observations ?? null,
    _metadata: args.metadata ?? null,
    _operator_id: args.operatorId ?? null,
    _operator_name:
      args.operatorName ?? (args.operatorId ? null : "Dono da loja"),
  });
  if (error) throw error;
  return data as string;
}

export interface RemoveTabItemResult {
  ok: boolean;
  replayed?: boolean;
  error?: string;
  message?: string;
  paid?: number;
  new_total?: number;
  difference?: number;
  account?: PdvTabAccount;
}

export async function rpcRemoveTabItemCashier(args: {
  itemId: string; managerPin: string; reason: string;
  operatorId?: string | null; operatorName?: string | null;
  idempotencyKey?: string | null;
}): Promise<RemoveTabItemResult> {
  const { data, error } = await (supabase as any).rpc("pdv_remove_tab_item_cashier", {
    _item_id: args.itemId,
    _manager_pin: args.managerPin,
    _reason: args.reason,
    _operator_id: args.operatorId ?? null,
    _operator_name: args.operatorName ?? null,
    _idempotency_key: args.idempotencyKey ?? null,
  });
  if (error) throw error;
  // Servidor antigo devolvia void: sucesso sem corpo.
  return (data as RemoveTabItemResult) ?? { ok: true };
}

export async function rpcTransferTab(tabId: string, newTableId: string | null) {
  const { error } = await (supabase as any).rpc("pdv_transfer_tab", { _tab_id: tabId, _new_table_id: newTableId });
  if (error) throw error;
}

export async function rpcCancelTab(tabId: string, reason: string) {
  const { error } = await (supabase as any).rpc("pdv_cancel_tab", { _tab_id: tabId, _reason: reason });
  if (error) throw error;
}

/** Motivo de sistema registrado em `cancel_reason` no auto-cancelamento do N2. */
export const CLEAR_SALE_CANCEL_REASON = "Limpeza de venda sem itens enviados";

export interface CancelEmptyTabDeps {
  /** Quantidade de itens da comanda NO BANCO no momento da ação. */
  countTabItems: (tabId: string) => Promise<number>;
  /** Cancela a comanda (RPC `pdv_cancel_tab`, com motivo). */
  cancelTab: (tabId: string, reason: string) => Promise<void>;
}

const defaultCancelEmptyTabDeps: CancelEmptyTabDeps = {
  countTabItems: async (tabId) => {
    const { count, error } = await (supabase as any)
      .from("pdv_tab_items")
      .select("id", { count: "exact", head: true })
      .eq("tab_id", tabId);
    if (error) throw error;
    return count ?? 0;
  },
  cancelTab: (tabId, reason) => rpcCancelTab(tabId, reason),
};

/**
 * N2 Opção A — auto-cancela a comanda VAZIA no gesto "Limpar venda".
 *
 * Guardas obrigatórias (§2 do plano boutique):
 * (1) Cancela SÓ se a comanda tem 0 itens NO BANCO no momento da ação —
 *     carrinho vazio pode significar "itens já enviados". Falha ao contar =
 *     estado desconhecido = NUNCA cancela (fail-closed).
 * (2) O chamador usa o retorno para definir o "Desfazer": `true` = a comanda
 *     não existe mais, o snapshot volta sem destino (Balcão), sem ressuscitar
 *     o id morto; `false` = comanda preservada, destino original mantido.
 * (3) Vive SÓ nos gestos "Limpar venda" (botão + ESC) — nunca em `clearSale`,
 *     que é compartilhado com o pós-`pdv_close_tab`. E tolera comanda já
 *     fechada/cancelada (`tab_not_found_or_closed` = já se foi, silencioso).
 *
 * Nunca lança exceção e nunca mostra toast/diálogo: o gesto segue com o
 * mesmo toast "Venda limpa". A aba Mesas se atualiza pelo realtime de
 * `usePdvTables` (montado no `PdvTableSelector` da tela Vender).
 *
 * Ressalva: a checagem é count-then-cancel — `pdv_cancel_tab` não verifica
 * itens no servidor. Um envio concorrente de outro caixa na mesma janela
 * (fração de segundo, após o PIN) poderia cair no cancelamento; fechar isso
 * exigiria migration (fora do escopo do N2).
 */
export async function cancelEmptyTab(
  tabId: string | null | undefined,
  reason: string = CLEAR_SALE_CANCEL_REASON,
  deps: CancelEmptyTabDeps = defaultCancelEmptyTabDeps,
): Promise<boolean> {
  if (!tabId) return false;
  let itemCount: number;
  try {
    itemCount = await deps.countTabItems(tabId);
  } catch (e) {
    console.warn("[N2] contagem de itens da comanda falhou; comanda preservada", e);
    return false;
  }
  if (itemCount > 0) return false;
  try {
    await deps.cancelTab(tabId, reason);
    return true;
  } catch (e: unknown) {
    // `pdv_cancel_tab` levanta `tab_not_found_or_closed` quando a comanda já
    // foi fechada/cancelada (ex.: outro caixa) — a comanda já se foi; o gesto
    // segue silencioso e o Desfazer não deve ressuscitar o id morto.
    const message = e instanceof Error ? e.message : String(e ?? "");
    if (message.includes("tab_not_found_or_closed")) return true;
    console.warn("[N2] cancelamento da comanda vazia falhou; comanda preservada", e);
    return false;
  }
}

export async function rpcCloseTab(args: {
  tabId: string; sessionId: string; payments: {
    method: string;
    amount: number;
    // Item 1 (boutique final): vale-crédito na comanda — código,
    // chave de idempotência e PIN (acima do limite) viajam no item
    // do pagamento; o servidor não persiste PIN/código em orders.
    voucher_code?: string;
    voucher_idempotency_key?: string | null;
    voucher_manager_pin?: string | null;
    operator_id?: string | null;
  }[];
  pdvDiscount?: number; commissionRate?: number; managerPin?: string | null;
  /** Item 1 (resíduos 23h): valor recebido em dinheiro e PIN do
   * gerente que autorizou o recebido alto — separados do PIN de
   * desconto; o servidor reverifica (pdv_assert_cash_received). */
  cashReceived?: number | null;
  cashManagerPin?: string | null;
  operatorId?: string | null; operatorName?: string | null;
  /** Motivo do desconto do fechamento (P0 PR2). */
  discountReasonCategory?: string | null;
  discountReasonText?: string | null;
}) {
  const baseParams = {
    _tab_id: args.tabId,
    _session_id: args.sessionId,
    _payments: args.payments,
    _pdv_discount: args.pdvDiscount ?? 0,
    _commission_rate: args.commissionRate ?? 0,
    // Desconto acima do limite da loja reverificado no servidor.
    _manager_pin: args.managerPin ?? null,
    _operator_id: args.operatorId ?? null,
    _operator_name: args.operatorName ?? null,
  };
  const { data, error } = await withPdvTimeout<{ data: any; error: any }>(
    (supabase as any).rpc("pdv_close_tab", {
      ...baseParams,
      _cash_received: args.cashReceived ?? null,
      _cash_manager_pin: args.cashManagerPin ?? null,
      _discount_reason_category: args.discountReasonCategory ?? null,
      _discount_reason_text: args.discountReasonText ?? null,
    }),
    "o fechamento da comanda",
  );
  if (error) {
    // Pré-migration (20261220000000 ainda não aplicada): a função
    // antiga não conhece os parâmetros novos e o PostgREST devolve
    // PGRST202. Repete sem eles — a guarda da tela (confirmação +
    // PIN) já valeu; a reverificação/auditoria do servidor só
    // passa a valer depois da migration. Qualquer outro erro
    // (PIN recusado, comanda fechada) NÃO cai no retry.
    const missingNewParams =
      (error as any)?.code === "PGRST202" ||
      /could not find the function|schema cache/i.test(
        String((error as any)?.message ?? error),
      );
    // Com desconto, o retry legado perderia motivo/autorizador:
    // recusa em vez de fechar sem auditoria (P0 PR2).
    if (!missingNewParams || (args.pdvDiscount ?? 0) > 0) throw error;
    const { _operator_id, _operator_name, ...legacyParams } = baseParams;
    const retry = await (supabase as any).rpc("pdv_close_tab", legacyParams);
    if (retry.error) throw retry.error;
    return retry.data as string; // order_id
  }
  return data as string; // order_id
}

/** Agrega totais/qtd de itens por tab_id para uma lista de tabs abertas. */
export function usePdvTabsTotals(tabIds: string[]) {
  const key = tabIds.slice().sort().join(",");
  const q = useQuery({
    queryKey: ["pdv-tabs-totals", key],
    enabled: tabIds.length > 0,
    staleTime: TAB_TOTALS_STALE_MS,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchInterval: TAB_TOTALS_REFETCH_MS,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("pdv_tab_items")
        .select("tab_id,quantity,unit_price")
        .in("tab_id", tabIds);
      if (error) throw error;
      const totals = new Map<string, { total: number; count: number }>();
      for (const r of (data ?? []) as { tab_id: string; quantity: number; unit_price: number }[]) {
        const cur = totals.get(r.tab_id) ?? { total: 0, count: 0 };
        cur.total += Number(r.quantity) * Number(r.unit_price);
        cur.count += Number(r.quantity);
        totals.set(r.tab_id, cur);
      }
      return totals;
    },
  });
  return {
    totals: q.data ?? new Map<string, { total: number; count: number }>(),
    // Sem dado ainda (primeira carga/troca de comanda) a tela mostra
    // carregando — nunca R$ 0,00 / 0 itens como se fosse o valor real.
    loading: q.isLoading || (q.isFetching && !q.data),
  };
}

export interface KitchenPrintJob {
  id: string;
  tab_id: string;
  payload: any;
  created_at: string;
  attempts: number;
}

export async function rpcClaimKitchenPrintJob(
  storeId: string,
): Promise<KitchenPrintJob | null> {
  const { data, error } = await (supabase as any).rpc(
    "pdv_claim_kitchen_print_job",
    { _store_id: storeId },
  );
  if (error) throw error;
  return (data as KitchenPrintJob | null) ?? null;
}

export async function rpcFinishKitchenPrintJob(
  jobId: string,
  printed: boolean,
) {
  const { error } = await (supabase as any).rpc(
    "pdv_finish_kitchen_print_job",
    { _job_id: jobId, _printed: printed },
  );
  if (error) throw error;
}

export async function rpcSetTabCustomerName(tabId: string, customerName: string | null) {
  const { error } = await (supabase as any).rpc("pdv_set_tab_customer_name", {
    _tab_id: tabId,
    _customer_name: customerName?.trim() || null,
  });
  if (error) throw error;
}

// ── Divisão de conta pelo Vender (22/12/2026) ──────────────────────

export interface PdvTabPaymentRow {
  id: string;
  tab_id: string;
  store_id: string;
  session_id: string;
  method: string;
  amount: number;
  cash_received: number | null;
  change_amount: number;
  allocations: Array<{ tab_item_id: string; amount: number }>;
  operator_id: string | null;
  operator_name: string | null;
  voided_at: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
  created_at: string;
}

export interface PdvTabAccount {
  subtotal: number;
  discount: number;
  service_fee: number;
  service_fee_percent: number | null;
  total: number;
  paid: number;
  balance: number;
}

/** Pagamentos parciais de uma comanda (ativos e estornados). */
export function usePdvTabPayments(tabId: string | null | undefined) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["pdv-tab-payments", tabId],
    enabled: !!tabId,
    staleTime: 0,
    refetchInterval: TAB_ITEMS_REFETCH_MS,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("pdv_tab_payments")
        .select("*")
        .eq("tab_id", tabId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as PdvTabPaymentRow[];
    },
  });
  const refetch = useCallback(() => {
    qc.invalidateQueries({ queryKey: ["pdv-tab-payments", tabId] });
  }, [qc, tabId]);
  return { payments: q.data ?? [], loading: q.isLoading, refetch };
}

/** Pago por comanda aberta (cards de Mesas mostram saldo restante). */
export function usePdvTabsPaid(tabIds: string[]) {
  const key = tabIds.slice().sort().join(",");
  const q = useQuery({
    queryKey: ["pdv-tabs-paid", key],
    enabled: tabIds.length > 0,
    staleTime: TAB_TOTALS_STALE_MS,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchInterval: TAB_TOTALS_REFETCH_MS,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("pdv_tab_payments")
        .select("tab_id,amount")
        .in("tab_id", tabIds)
        .is("voided_at", null);
      if (error) throw error;
      const paid = new Map<string, number>();
      for (const r of (data ?? []) as { tab_id: string; amount: number }[]) {
        paid.set(r.tab_id, Math.round(((paid.get(r.tab_id) ?? 0) + Number(r.amount)) * 100) / 100);
      }
      return paid;
    },
  });
  return { paid: q.data ?? new Map<string, number>(), loading: q.isLoading };
}

export async function rpcTabSetDiscount(args: {
  tabId: string; discount: number; managerPin?: string | null;
  operatorId?: string | null; operatorName?: string | null;
  reasonCategory?: string | null; reasonText?: string | null;
}): Promise<PdvTabAccount> {
  const { data, error } = await (supabase as any).rpc("pdv_tab_set_discount", {
    _tab_id: args.tabId,
    _discount: args.discount,
    _manager_pin: args.managerPin ?? null,
    _operator_id: args.operatorId ?? null,
    _operator_name: args.operatorName ?? null,
    _reason_category: args.reasonCategory ?? null,
    _reason_text: args.reasonText ?? null,
  });
  if (error) throw error;
  return data as PdvTabAccount;
}

export async function rpcTabRegisterPayment(args: {
  tabId: string; sessionId: string; method: string; amount: number;
  cashReceived?: number | null;
  allocations?: Array<{ tab_item_id: string; amount: number }>;
  operatorId?: string | null; operatorName?: string | null;
  idempotencyKey: string; cashManagerPin?: string | null;
}): Promise<{ payment_id: string; account: PdvTabAccount; replayed: boolean }> {
  const { data, error } = await withPdvTimeout<{ data: any; error: any }>(
    (supabase as any).rpc("pdv_tab_register_payment", {
    _tab_id: args.tabId,
    _session_id: args.sessionId,
    _method: args.method,
    _amount: args.amount,
    _cash_received: args.cashReceived ?? null,
    _allocations: args.allocations ?? [],
    _operator_id: args.operatorId ?? null,
    _operator_name: args.operatorName ?? null,
    _idempotency_key: args.idempotencyKey,
      _cash_manager_pin: args.cashManagerPin ?? null,
    }),
    "o pagamento parcial",
  );
  if (error) throw error;
  return data;
}

export async function rpcTabVoidPayment(args: {
  paymentId: string; reason: string; managerPin: string;
  operatorId?: string | null; operatorName?: string | null;
}): Promise<{ payment_id: string; account: PdvTabAccount }> {
  const { data, error } = await (supabase as any).rpc("pdv_tab_void_payment", {
    _payment_id: args.paymentId,
    _reason: args.reason,
    _manager_pin: args.managerPin,
    _operator_id: args.operatorId ?? null,
    _operator_name: args.operatorName ?? null,
  });
  if (error) throw error;
  return data;
}

export async function rpcCloseTabSplit(args: {
  tabId: string; sessionId: string;
  payments: Array<{
    method: string; amount: number;
    voucher_code?: string; voucher_idempotency_key?: string | null;
    voucher_manager_pin?: string | null; operator_id?: string | null;
  }>;
  commissionRate?: number; managerPin?: string | null;
  cashReceived?: number | null; cashManagerPin?: string | null;
  operatorId?: string | null; operatorName?: string | null;
}): Promise<string> {
  const { data, error } = await withPdvTimeout<{ data: any; error: any }>(
    (supabase as any).rpc("pdv_close_tab_split", {
    _tab_id: args.tabId,
    _session_id: args.sessionId,
    _payments: args.payments,
    _commission_rate: args.commissionRate ?? 0,
    _manager_pin: args.managerPin ?? null,
    _cash_received: args.cashReceived ?? null,
    _cash_manager_pin: args.cashManagerPin ?? null,
      _operator_id: args.operatorId ?? null,
      _operator_name: args.operatorName ?? null,
    }),
    "o fechamento da comanda",
  );
  if (error) throw error;
  return data as string;
}
