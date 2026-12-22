import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Loader2, Plus, X, Trash2, ArrowRightLeft, XCircle, Receipt, CheckCircle2,
  Utensils, CreditCard, CircleDot, Clock, Users, Search, ChevronRight, AlertTriangle, Pencil,
} from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { parseBRL } from "@/hooks/useBRLInput";
import { supabase } from "@/integrations/supabase/client";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { haptic } from "@/lib/haptics";
import {
  usePdvTables,
  usePdvTabItems,
  usePdvTabsTotals,
  rpcOpenTab,
  rpcAddTabItem,
  rpcRemoveTabItem,
  rpcTransferTab,
  rpcCancelTab,
  rpcCloseTab,
  rpcSetTabCustomerName,
  rpcClaimKitchenPrintJob,
  rpcFinishKitchenPrintJob,
  type PdvTableRow,
  type PdvTabRow,
} from "@/pages/pdv/state/usePdvTables";
import type { Product, PdvSession } from "@/pages/pdv/types";
import { pdvErrorMessage } from "@/lib/pdvError";
import {
  DEFAULT_DISCOUNT_MANAGER_LIMIT_PCT,
  discountNeedsManagerPin,
  formatDiscountLimitPct,
} from "@/pages/pdv/state/pdvDiscountLimit";
import {
  DEFAULT_CASH_RECEIVED_LIMIT,
  MAX_CASH_RECEIVED,
  cashReceivedFooterReason,
  cashReceivedGuard,
  cashReceivedWarning,
} from "@/pages/pdv/state/pdvCashReceivedGuard";
import { printKitchenTicket } from "@/lib/thermalPrint";
import { pdvTabTotals } from "@/pages/pdv/waiter/waiterLogic";

/** Tick p/ atualizar "tempo aberta" das comandas — Fase 4 item 4.8. */
const MESAS_TICK_MS = 60_000;

interface Props {
  storeId: string;
  storeName?: string;
  storeSettings?: Record<string, any> | null;
  session: PdvSession | null;
  products: Product[];
  /** Limite de desconto sem PIN da loja (%) — fonte única (item 2). */
  discountLimitPct?: number;
  /** Limite do valor recebido sem PIN da loja (item 1, resíduos 23h). */
  cashReceivedLimit?: number;
}

type StatusKey = "free" | "occupied" | "billing";

const STATUS_META: Record<StatusKey, {
  label: string;
  icon: typeof CircleDot;
  border: string;
  bg: string;
  chip: string;
  dot: string;
}> = {
  free: {
    label: "Livre",
    icon: CircleDot,
    border: "border-l-emerald-500",
    bg: "bg-emerald-500/5 hover:bg-emerald-500/10 border-emerald-500/30",
    chip: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    dot: "bg-emerald-500",
  },
  occupied: {
    label: "Ocupada",
    icon: Utensils,
    border: "border-l-primary",
    bg: "border-primary/30 hover:bg-muted/40",
    chip: "bg-primary/15 text-primary",
    dot: "bg-primary",
  },
  billing: {
    label: "Fechando",
    icon: CreditCard,
    border: "border-l-rose-500",
    bg: "bg-rose-500/5 hover:bg-rose-500/10 border-rose-500/30",
    chip: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
    dot: "bg-rose-500",
  },
};

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "agora";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h}h${rm}m` : `${h}h`;
}

export const PdvMesasView = ({ storeId, storeName = "", storeSettings, session, products, discountLimitPct = DEFAULT_DISCOUNT_MANAGER_LIMIT_PCT, cashReceivedLimit = DEFAULT_CASH_RECEIVED_LIMIT }: Props) => {
  const { tables, tabs, loading, refresh } = usePdvTables(storeId);
  const [selectedTabId, setSelectedTabId] = useState<string | null>(null);
  const [showNewTable, setShowNewTable] = useState(false);
  const [showQuickTab, setShowQuickTab] = useState(false);
  const [showAddSheet, setShowAddSheet] = useState(false);
  const [confirmOpenTable, setConfirmOpenTable] = useState<PdvTableRow | null>(null);
  const [confirmCustomerName, setConfirmCustomerName] = useState("");
  const [editTable, setEditTable] = useState<PdvTableRow | null>(null);
  const [tableSearch, setTableSearch] = useState("");
  // tick a cada 60s pra atualizar "tempo aberta"
  const [, setTick] = useState(0);
  useEffect(() => {
    const i = setInterval(() => setTick((n) => n + 1), MESAS_TICK_MS);
    return () => clearInterval(i);
  }, []);

  const printingKitchenRef = useRef(false);
  useEffect(() => {
    let cancelled = false;
    const claimAndPrint = async () => {
      if (printingKitchenRef.current) return;
      printingKitchenRef.current = true;
      try {
        const job = await rpcClaimKitchenPrintJob(storeId);
        if (!job || cancelled) return;
        try {
          printKitchenTicket(job.payload, storeName, {
            paperWidth: storeSettings?.print_paper_width === 58 ? 58 : 80,
          });
          await rpcFinishKitchenPrintJob(job.id, true);
          toast.success("Via da cozinha enviada para impressão.");
        } catch {
          await rpcFinishKitchenPrintJob(job.id, false).catch(() => {});
          toast.error("Não foi possível imprimir a via da cozinha; ela volta para a fila.");
        }
      } catch {
        // Sem a migration, a RPC ainda não existe: Mesas segue normal.
      } finally {
        printingKitchenRef.current = false;
      }
    };
    void claimAndPrint();
    const timer = window.setInterval(() => void claimAndPrint(), 5000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [storeId, storeName, storeSettings?.print_paper_width]);

  const tabIds = useMemo(() => tabs.map((t) => t.id), [tabs]);
  const { totals, loading: totalsLoading } = usePdvTabsTotals(tabIds);

  const tabByTable = useMemo(() => {
    const m = new Map<string, PdvTabRow>();
    for (const t of tabs) if (t.table_id) m.set(t.table_id, t);
    return m;
  }, [tabs]);

  const looseTabs = tabs.filter((t) => !t.table_id);
  const searchNorm = tableSearch.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const matchesSearch = (...values: Array<string | null | undefined>) =>
    !searchNorm || values.some((v) => (v ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").includes(searchNorm));
  const visibleTables = tables.filter((t) => matchesSearch(t.label, tabByTable.get(t.id)?.customer_name));
  const visibleLooseTabs = looseTabs.filter((t) => matchesSearch(t.code, t.customer_name));

  const openTableNow = async (t: PdvTableRow, customerName?: string) => {
    const existing = tabByTable.get(t.id);
    if (existing) {
      setSelectedTabId(existing.id);
      return;
    }
    try {
      const tabId = await rpcOpenTab({ storeId, tableId: t.id, customerName: customerName?.trim() || null });
      haptic.success();
      refresh();
      setSelectedTabId(tabId);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha ao abrir mesa"));
    }
  };

  const onTableClick = (t: PdvTableRow) => {
    const existing = tabByTable.get(t.id);
    if (existing) {
      haptic.light();
      setSelectedTabId(existing.id);
      return;
    }
    setConfirmOpenTable(t);
  };

  const occupiedCount = tables.filter((t) => tabByTable.has(t.id)).length;
  const freeCount = tables.length - occupiedCount;
  // Conta única: card, KPI, detalhe e fechamento mostram o mesmo
  // total que o servidor cobra (subtotal + taxa quando ligada).
  const feeConfig = storeSettings?.pdv_service_fee;
  const totalOpenValue = Array.from(totals.values()).reduce(
    (sum, v) => sum + pdvTabTotals(v.total, feeConfig).total,
    0,
  );

  return (
    <div className="flex-1 overflow-y-auto pb-24 relative">
      {/* KPI strip */}
      <div className="sticky top-0 z-10 bg-background/95 backdrop-blur border-b border-border">
        <div className="grid grid-cols-3 gap-2 p-3">
          <KpiChip label="Livres" value={loading ? "…" : String(freeCount)} tone="emerald" />
          <KpiChip label="Ocupadas" value={loading ? "…" : String(occupiedCount)} tone="primary" />
          <KpiChip label="Aberto" value={loading || totalsLoading ? "…" : formatBRL(totalOpenValue)} tone="primary" />
        </div>
      </div>

      <div className="px-3 pt-3">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            value={tableSearch}
            onChange={(e) => setTableSearch(e.target.value)}
            placeholder="Buscar mesa, código ou nome do cliente..."
            aria-label="Buscar mesa, código ou nome do cliente"
            className="w-full border border-input rounded-md pl-9 pr-3 py-2.5 text-sm bg-background"
          />
        </div>
      </div>

      <div className="p-3 space-y-4">
        {loading && (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-28 rounded-xl bg-muted/40 animate-pulse" />
            ))}
          </div>
        )}

        {!loading && tables.length === 0 && looseTabs.length === 0 && (
          <div className="text-center py-12 px-4">
            <div className="mx-auto w-14 h-14 rounded-full bg-muted flex items-center justify-center mb-3">
              <Utensils className="h-6 w-6 text-primary" />
            </div>
            <p className="font-bold text-sm mb-1">Nenhuma mesa cadastrada</p>
            <p className="text-xs text-muted-foreground mb-4">
              Crie mesas ou abra uma comanda no nome do cliente pelo botão “+”.
            </p>
            <button
              onClick={() => setShowNewTable(true)}
              className="text-xs font-bold px-4 py-2 rounded-md bg-primary text-primary-foreground"
            >
              Criar primeira mesa
            </button>
          </div>
        )}

        {!loading && searchNorm && visibleTables.length === 0 && visibleLooseTabs.length === 0 && (
          <p className="text-center text-sm text-muted-foreground py-10">
            Nenhuma mesa ou comanda encontrada para “{tableSearch.trim()}”.
          </p>
        )}

        {visibleTables.length > 0 && (
          <section>
            <SectionHeader title="Mesas" count={visibleTables.length} />
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
              {visibleTables.map((t) => {
                const tab = tabByTable.get(t.id);
                const status: StatusKey = tab ? "occupied" : (t.status as StatusKey);
                const meta = STATUS_META[status];
                const tot = tab ? totals.get(tab.id) : undefined;
                const cardTotals = tot ? pdvTabTotals(tot.total, feeConfig) : null;
                return (
                  <button
                    key={t.id}
                    onClick={() => onTableClick(t)}
                    className={`relative text-left rounded-xl border-2 border-l-[6px] transition-all active:scale-[0.98] ${meta.border} ${meta.bg} p-3 min-h-28 flex flex-col justify-between`}
                  >
                    <div className="flex flex-col items-start gap-1.5">
                      {/* Nome inteiro em 390px: quebra em linhas, nunca
                          trunca (Mesa 91 QA x Mesa 92 QA indistinguíveis). */}
                      <span className="font-black text-base leading-tight break-words [overflow-wrap:anywhere]">{t.label}</span>
                      <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-xs font-bold uppercase ${meta.chip}`}>
                        <meta.icon className="h-2.5 w-2.5" /> {meta.label}
                      </span>
                    </div>

                    {tab ? (
                      <div className="space-y-0.5">
                        <div className="text-base font-black tabular-nums leading-tight">
                          {totalsLoading && !tot ? "…" : formatBRL(cardTotals?.total ?? 0)}
                        </div>
                        {cardTotals && cardTotals.serviceFee > 0 && (
                          <div className="text-xs text-muted-foreground tabular-nums">
                            {formatBRL(cardTotals.subtotal)} + taxa {formatBRL(cardTotals.serviceFee)}
                          </div>
                        )}
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <span className="inline-flex items-center gap-0.5">
                            <Clock className="h-2.5 w-2.5" /> {timeAgo(tab.opened_at)}
                          </span>
                          <span>·</span>
                          <span>{totalsLoading && !tot ? "carregando itens" : `${tot?.count ?? 0} ${tot?.count === 1 ? "item" : "itens"}`}</span>
                        </div>
                        {tab.customer_name && (
                          <div className="text-xs font-semibold break-words">{tab.customer_name}</div>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-1 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1"><Users className="h-3 w-3" /> {t.seats} lugares</span>
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label={`Editar ${t.label}`}
                          title="Editar ou excluir mesa vazia"
                          onClick={(e) => { e.stopPropagation(); setEditTable(t); }}
                          onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); setEditTable(t); } }}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-background text-foreground"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </span>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {visibleLooseTabs.length > 0 && (
          <section>
            <SectionHeader title="Comandas no nome" count={visibleLooseTabs.length} />
            <div className="flex gap-2 overflow-x-auto pb-1 -mx-3 px-3 snap-x">
              {visibleLooseTabs.map((tab) => {
                const tot = totals.get(tab.id);
                const cardTotals = tot ? pdvTabTotals(tot.total, feeConfig) : null;
                return (
                  <button
                    key={tab.id}
                    onClick={() => { haptic.light(); setSelectedTabId(tab.id); }}
                    className="snap-start shrink-0 w-40 text-left rounded-xl border-2 border-l-[6px] border-primary/40 border-l-primary bg-card p-3"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-black text-sm break-words [overflow-wrap:anywhere]">
                        {tab.customer_name || "Comanda no nome"}
                      </span>
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    </div>
                    <div className="text-base font-black tabular-nums mt-1">
                      {totalsLoading && !tot ? "…" : formatBRL(cardTotals?.total ?? 0)}
                    </div>
                    {cardTotals && cardTotals.serviceFee > 0 && (
                      <div className="text-xs text-muted-foreground tabular-nums">
                        {formatBRL(cardTotals.subtotal)} + taxa {formatBRL(cardTotals.serviceFee)}
                      </div>
                    )}
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {tab.code ? `#${tab.code} · ` : ""}
                      {timeAgo(tab.opened_at)} · {totalsLoading && !tot ? "carregando itens" : `${tot?.count ?? 0} ${tot?.count === 1 ? "item" : "itens"}`}
                    </div>
                    {tab.opened_by_operator_name && (
                      <div className="text-xs text-muted-foreground break-words mt-0.5">
                        aberta por {tab.opened_by_operator_name}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {/* FAB */}
      <button
        onClick={() => setShowAddSheet(true)}
        className="fixed bottom-24 right-4 z-20 h-14 w-14 rounded-full bg-primary text-primary-foreground shadow-lg flex items-center justify-center active:scale-95 transition"
        aria-label="Adicionar"
      >
        <Plus className="h-6 w-6" />
      </button>

      {showAddSheet && (
        <ActionSheet onClose={() => setShowAddSheet(false)}>
          <button
            onClick={() => { setShowAddSheet(false); setShowNewTable(true); }}
            className="w-full flex items-center gap-3 p-3 rounded-lg hover:bg-muted text-left"
          >
            <div className="h-10 w-10 rounded-full bg-emerald-500/15 flex items-center justify-center">
              <Utensils className="h-5 w-5 text-emerald-600" />
            </div>
            <div>
              <div className="font-bold text-sm">Nova mesa</div>
              <div className="text-xs text-muted-foreground">Cadastrar mesa fixa</div>
            </div>
          </button>
          <button
            onClick={() => { setShowAddSheet(false); setShowQuickTab(true); }}
            className="w-full flex items-center gap-3 p-3 rounded-lg hover:bg-muted text-left"
          >
            <div className="h-10 w-10 rounded-full bg-primary/15 flex items-center justify-center">
              <Receipt className="h-5 w-5 text-primary" />
            </div>
            <div>
              <div className="font-bold text-sm">Comanda no nome</div>
              <div className="text-xs text-muted-foreground">Direto no nome do cliente, sem mesa</div>
            </div>
          </button>
        </ActionSheet>
      )}

      {confirmOpenTable && (
        <ModalShell title={`Abrir ${confirmOpenTable.label}?`} onClose={() => setConfirmOpenTable(null)}>
          <p className="text-xs text-muted-foreground mb-3">
            {confirmOpenTable.seats} lugares · A mesa será marcada como ocupada.
          </p>
          <label className="block text-xs font-bold mb-1">Nome do cliente (opcional)</label>
          <input
            value={confirmCustomerName}
            onChange={(e) => setConfirmCustomerName(e.target.value)}
            placeholder="João"
            className="w-full border border-input rounded-md px-3 py-2 text-sm mb-4 bg-background"
          />
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => setConfirmOpenTable(null)}
              className="text-sm font-bold py-2.5 rounded-md border border-border"
            >
              Cancelar
            </button>
            <button
              onClick={() => { const t = confirmOpenTable; const n = confirmCustomerName; setConfirmOpenTable(null); setConfirmCustomerName(""); openTableNow(t, n); }}
              className="text-sm font-bold py-2.5 rounded-md bg-primary text-primary-foreground"
            >
              Abrir mesa
            </button>
          </div>
        </ModalShell>
      )}

      {editTable && (
        <EditTableDialog
          storeId={storeId}
          table={editTable}
          onClose={() => setEditTable(null)}
          onDone={() => { setEditTable(null); refresh(); }}
        />
      )}

      {showNewTable && (
        <NewTableDialog
          storeId={storeId}
          onClose={() => setShowNewTable(false)}
          onCreated={() => { setShowNewTable(false); refresh(); }}
        />
      )}

      {showQuickTab && (
        <QuickTabDialog
          storeId={storeId}
          existingNames={tabs.map((t) => t.customer_name)}
          onClose={() => setShowQuickTab(false)}
          onCreated={(tabId) => { setShowQuickTab(false); refresh(); setSelectedTabId(tabId); }}
        />
      )}

      {selectedTabId && (
        <TabDrawer
          tabId={selectedTabId}
          storeId={storeId}
          discountLimitPct={discountLimitPct}
          cashReceivedLimit={cashReceivedLimit}
          storeSettings={storeSettings}
          session={session}
          products={products}
          tables={tables}
          allTabs={tabs}
          onClose={() => setSelectedTabId(null)}
          onAfterAction={() => refresh()}
        />
      )}
    </div>
  );
};

function KpiChip({ label, value, tone }: { label: string; value: string; tone: "emerald" | "primary" }) {
  const toneClass =
    tone === "emerald" ? "text-emerald-600 dark:text-emerald-400"
    : "text-primary";
  return (
    <div className="rounded-lg bg-card border border-border px-2 py-1.5">
      <div className="text-xs font-bold uppercase text-muted-foreground tracking-wider">{label}</div>
      <div className={`text-sm font-black tabular-nums truncate ${toneClass}`}>{value}</div>
    </div>
  );
}

function SectionHeader({ title, count }: { title: string; count: number }) {
  return (
    <div className="flex items-center justify-between mb-2 px-0.5">
      <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">{title}</p>
      <span className="text-xs font-bold text-muted-foreground tabular-nums">{count}</span>
    </div>
  );
}

function ActionSheet({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[70] bg-black/50 flex items-end sm:items-center sm:justify-center" onClick={onClose}>
      <div className="bg-background w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl p-3 pb-6 sm:pb-3" onClick={(e) => e.stopPropagation()}>
        <div className="mx-auto h-1 w-10 rounded-full bg-muted mb-3 sm:hidden" />
        <div className="space-y-1">{children}</div>
      </div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────

function NewTableDialog({ storeId, onClose, onCreated }: { storeId: string; onClose: () => void; onCreated: () => void }) {
  const [label, setLabel] = useState("");
  const [seats, setSeats] = useState("4");
  const [saving, setSaving] = useState(false);

  const create = async () => {
    if (!label.trim()) return toast.error("Informe o nome da mesa");
    const seatsNum = Number(seats);
    if (!seats || seatsNum <= 0) return toast.error("Informe a quantidade de lugares (maior que 0)");
    setSaving(true);
    try {
      // Evita duplicidade (case-insensitive)
      const { data: existing } = await (supabase as any).from("pdv_tables")
        .select("id").eq("store_id", storeId).ilike("label", label.trim()).limit(1);
      if (existing && existing.length > 0) {
        toast.error(`Já existe uma mesa com o nome "${label.trim()}"`);
        setSaving(false);
        return;
      }
      const { error } = await (supabase as any).from("pdv_tables").insert({
        store_id: storeId,
        label: label.trim(),
        seats: seatsNum,
      });
      if (error) throw error;
      toast.success("Mesa criada");
      onCreated();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha ao criar mesa"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Nova mesa" onClose={onClose}>
      <label className="block text-xs font-bold mb-1">Nome/Número</label>
      <input
        autoFocus
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        placeholder="Mesa 01"
        className="w-full border border-input rounded-md px-3 py-2 text-sm mb-3 bg-background"
      />
      <label className="block text-xs font-bold mb-1">Lugares</label>
      <input
        value={seats}
        onChange={(e) => setSeats(e.target.value.replace(/\D/g, ""))}
        className="w-full border border-input rounded-md px-3 py-2 text-sm mb-4 bg-background"
      />
      <button
        onClick={create}
        disabled={saving}
        className="w-full bg-primary text-primary-foreground rounded-md py-2 text-sm font-bold disabled:opacity-60"
      >
        {saving ? "Criando..." : "Criar mesa"}
      </button>
    </ModalShell>
  );
}

function EditTableDialog({ storeId, table, onClose, onDone }: { storeId: string; table: PdvTableRow; onClose: () => void; onDone: () => void }) {
  const [label, setLabel] = useState(table.label);
  const [seats, setSeats] = useState(String(table.seats));
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const assertEmpty = async () => {
    const { data: openTabs, error } = await (supabase as any).from("pdv_tabs")
      .select("id").eq("table_id", table.id).eq("status", "open").limit(1);
    if (error) throw error;
    if (openTabs && openTabs.length > 0) throw new Error("Mesa com comanda aberta não pode ser editada nem excluída.");
  };

  const save = async () => {
    if (!label.trim()) return toast.error("Informe o nome da mesa");
    const seatsNum = Number(seats);
    if (!seats || seatsNum <= 0) return toast.error("Informe a quantidade de lugares (maior que 0)");
    setSaving(true);
    try {
      await assertEmpty();
      const { data: existing } = await (supabase as any).from("pdv_tables")
        .select("id").eq("store_id", storeId).ilike("label", label.trim()).neq("id", table.id).limit(1);
      if (existing && existing.length > 0) {
        toast.error(`Já existe uma mesa com o nome "${label.trim()}"`);
        return;
      }
      const { error } = await (supabase as any).from("pdv_tables")
        .update({ label: label.trim(), seats: seatsNum, updated_at: new Date().toISOString() })
        .eq("id", table.id).eq("store_id", storeId);
      if (error) throw error;
      toast.success("Mesa atualizada");
      onDone();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha ao editar mesa"));
    } finally { setSaving(false); }
  };

  const remove = async () => {
    setSaving(true);
    try {
      await assertEmpty();
      const { error } = await (supabase as any).from("pdv_tables")
        .delete().eq("id", table.id).eq("store_id", storeId);
      if (error) throw error;
      toast.success("Mesa excluída");
      onDone();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha ao excluir mesa"));
    } finally { setSaving(false); }
  };

  return (
    <ModalShell title={`Editar ${table.label}`} onClose={onClose}>
      <label className="block text-xs font-bold mb-1">Nome/Número</label>
      <input autoFocus value={label} onChange={(e) => setLabel(e.target.value)}
        className="w-full border border-input rounded-md px-3 py-2 text-sm mb-3 bg-background" />
      <label className="block text-xs font-bold mb-1">Lugares</label>
      <input value={seats} onChange={(e) => setSeats(e.target.value.replace(/\D/g, ""))}
        className="w-full border border-input rounded-md px-3 py-2 text-sm mb-4 bg-background" />
      <button onClick={save} disabled={saving}
        className="w-full bg-primary text-primary-foreground rounded-md py-2 text-sm font-bold disabled:opacity-60">
        {saving ? "Salvando..." : "Salvar mesa"}
      </button>
      {!confirmDelete ? (
        <button onClick={() => setConfirmDelete(true)} disabled={saving}
          className="w-full mt-2 border border-destructive/40 text-destructive rounded-md py-2 text-sm font-bold disabled:opacity-60">
          Excluir mesa vazia
        </button>
      ) : (
        <div className="mt-3 rounded-md border border-destructive/40 p-3">
          <p className="text-xs mb-2">Excluir <b>{table.label}</b>? Só mesa vazia pode ser excluída.</p>
          <div className="grid grid-cols-2 gap-2">
            <button onClick={() => setConfirmDelete(false)} className="border border-input rounded-md py-2 text-sm font-bold">Voltar</button>
            <button onClick={remove} disabled={saving} className="bg-destructive text-destructive-foreground rounded-md py-2 text-sm font-bold disabled:opacity-60">Excluir</button>
          </div>
        </div>
      )}
    </ModalShell>
  );
}

function QuickTabDialog({ storeId, existingNames, onClose, onCreated }: {
  storeId: string;
  existingNames: Array<string | null>;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const nameOk = name.trim().length >= 2;
  const normalize = (value: string | null) =>
    (value ?? "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const sameNameOpen = nameOk &&
    existingNames.some((existing) => normalize(existing) === normalize(name));

  const create = async () => {
    if (!nameOk) return;
    setSaving(true);
    try {
      const id = await rpcOpenTab({ storeId, code: code.trim() || null, customerName: name.trim() });
      onCreated(id);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha ao abrir comanda no nome"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Comanda no nome" onClose={onClose}>
      <label className="block text-xs font-bold mb-1">Nome do cliente</label>
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && void create()}
        placeholder="João"
        className="w-full border border-input rounded-md px-3 py-2 text-sm mb-1 bg-background"
      />
      {sameNameOpen && (
        <p className="text-xs text-muted-foreground mb-2">
          Já tem comanda aberta para {name.trim()}. Criar outra é permitido; o código curto desempata as duas.
        </p>
      )}
      <label className="block text-xs font-bold mb-1 mt-3">Código do papel (opcional)</label>
      <input
        value={code}
        onChange={(e) => setCode(e.target.value)}
        placeholder="Vazio gera código curto automático"
        className="w-full border border-input rounded-md px-3 py-2 text-sm mb-4 bg-background"
      />
      <button
        onClick={create}
        disabled={saving || !nameOk}
        className="w-full bg-primary text-primary-foreground rounded-md py-2 text-sm font-bold disabled:opacity-60"
      >
        {saving ? "Abrindo..." : "Abrir comanda no nome"}
      </button>
    </ModalShell>
  );
}

function TabDrawer({
  tabId, storeId, session, products, tables, allTabs, onClose, onAfterAction, discountLimitPct, cashReceivedLimit, storeSettings,
}: {
  tabId: string;
  storeId: string;
  discountLimitPct: number;
  cashReceivedLimit: number;
  storeSettings?: Record<string, any> | null;
  session: PdvSession | null;
  products: Product[];
  tables: PdvTableRow[];
  allTabs: PdvTabRow[];
  onClose: () => void;
  onAfterAction: () => void;
}) {
  const tab = allTabs.find((t) => t.id === tabId);
  const { items, loading: itemsLoading, refetch: refetchItems } = usePdvTabItems(tabId);
  const [query, setQuery] = useState("");
  const [showClose, setShowClose] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<{ id: string; name: string; sent: boolean } | null>(null);
  const [removeGateOpen, setRemoveGateOpen] = useState(false);
  const [mobileView, setMobileView] = useState<"itens" | "add">("itens");
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [savingName, setSavingName] = useState(false);

  const total = items.reduce((s, it) => s + Number(it.quantity) * Number(it.unit_price), 0);
  const drawerTotals = pdvTabTotals(total, storeSettings?.pdv_service_fee);
  const itemCount = items.reduce((s, it) => s + Number(it.quantity), 0);

  const filteredProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return products.slice(0, 20);
    return products.filter((p) => p.name.toLowerCase().includes(q)).slice(0, 30);
  }, [products, query]);

  const qtyByProduct = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of items) {
      if (!it.product_id) continue;
      m.set(it.product_id, (m.get(it.product_id) ?? 0) + Number(it.quantity));
    }
    return m;
  }, [items]);

  const addProduct = async (p: Product) => {
    try {
      await rpcAddTabItem({
        tabId, productId: p.id, name: p.name, quantity: 1, unitPrice: Number(p.price ?? 0),
      });
      haptic.light();
      refetchItems();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha ao adicionar"));
    }
  };

  const removeItem = async (id: string, managerPin?: string | null) => {
    try {
      await rpcRemoveTabItem(id, managerPin);
      refetchItems();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha ao remover item"));
      refetchItems();
    }
  };

  const tableLabel = tab?.table_id
    ? tables.find((t) => t.id === tab.table_id)?.label
    : `${tab?.customer_name || "Comanda no nome"}${tab?.code ? ` · #${tab.code}` : ""}`;

  const ProductsList = (
    <div className="flex flex-col overflow-hidden h-full">
      <div className="p-2 border-b border-border">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar produto..."
            className="w-full border border-input rounded-md pl-8 pr-3 py-2.5 text-sm bg-background"
          />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {filteredProducts.map((p) => {
          const q = qtyByProduct.get(p.id) ?? 0;
          return (
            <button
              key={p.id}
              onClick={() => addProduct(p)}
              className="w-full text-left px-3 py-2.5 rounded-md hover:bg-muted active:bg-muted border border-transparent hover:border-border flex items-center gap-2"
            >
              {q > 0 && (
                <span className="shrink-0 h-6 min-w-6 px-1.5 rounded-full bg-primary text-primary-foreground text-xs font-black flex items-center justify-center tabular-nums">
                  {q}
                </span>
              )}
              <span className="flex-1 text-sm font-semibold truncate">{p.name}</span>
              <span className="text-sm font-bold tabular-nums shrink-0">
                {formatBRL(Number(p.price ?? 0))}
              </span>
              <Plus className="h-4 w-4 text-primary shrink-0" />
            </button>
          );
        })}
        {filteredProducts.length === 0 && (
          <p className="text-xs text-muted-foreground text-center py-6">Nenhum produto</p>
        )}
      </div>
    </div>
  );

  const ItemsList = (
    <div className="flex flex-col overflow-hidden h-full">
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {itemsLoading && items.length === 0 ? (
          <div className="space-y-2 p-1" aria-label="Carregando itens da comanda">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-14 rounded-md bg-muted/40 animate-pulse" />
            ))}
            <p className="text-xs text-muted-foreground text-center">Carregando itens…</p>
          </div>
        ) : items.length === 0 && (
          <div className="text-center py-10 px-4">
            <Receipt className="h-8 w-8 text-muted-foreground/40 mx-auto mb-2" />
            <p className="text-xs text-muted-foreground">
              Nenhum item ainda. Toque em <b>“Adicionar”</b> para começar.
            </p>
          </div>
        )}
        {items.map((it) => (
          <div key={it.id} className="flex items-center justify-between gap-2 p-2.5 rounded-md bg-card border border-border">
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <span className="shrink-0 h-7 min-w-7 px-1.5 rounded-md bg-muted text-primary text-xs font-black flex items-center justify-center tabular-nums">
                {it.quantity}×
              </span>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold truncate">{it.name}</p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {formatBRL(Number(it.unit_price))} · {formatBRL(Number(it.quantity) * Number(it.unit_price))}
                </p>
                {Array.isArray(it.addons) && it.addons.map((addon: any, index: number) => (
                  <p key={index} className="text-xs text-muted-foreground">+ {addon.name}</p>
                ))}
                {it.observations && (
                  <p className="text-xs font-bold">Obs.: {it.observations}</p>
                )}
                {(it.operator_name || it.sent_to_kitchen_at) && (
                  <p className="text-xs text-muted-foreground">
                    {it.operator_name ? `${it.operator_name} · ` : ""}
                    {it.sent_to_kitchen_at ? "enviado à cozinha" : "na comanda"}
                  </p>
                )}
              </div>
            </div>
            <button
              onClick={() => setConfirmRemove({ id: it.id, name: it.name, sent: !!it.sent_to_kitchen_at })}
              className="h-9 w-9 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10 flex items-center justify-center shrink-0"
              aria-label="Remover"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center sm:justify-center" onClick={onClose}>
      <div
        className="bg-background w-full h-[96vh] sm:h-auto sm:max-w-3xl sm:max-h-[92vh] sm:rounded-xl rounded-t-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-3 border-b border-border shrink-0">
          <div className="mx-auto sm:hidden absolute top-1.5 left-1/2 -translate-x-1/2 h-1 w-10 rounded-full bg-muted" />
          <div className="min-w-0">
            <h3 className="font-black text-base break-words [overflow-wrap:anywhere]">{tableLabel}</h3>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {tab && <span>Aberta há {timeAgo(tab.opened_at)}</span>}
              <span>
                · {tab?.table_id
                  ? tab?.customer_name || "Sem nome"
                  : tab?.opened_by_operator_name
                    ? `aberta por ${tab.opened_by_operator_name}`
                    : "Comanda no nome"}
              </span>
              <button
                type="button"
                aria-label="Editar nome do cliente"
                title="Editar nome do cliente"
                onClick={() => { setNameDraft(tab?.customer_name ?? ""); setEditingName(true); }}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border text-foreground"
              >
                <Pencil className="h-3 w-3" />
              </button>
            </div>
            {editingName && (
              <div className="mt-2 flex gap-2">
                <input
                  autoFocus
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  placeholder="Nome do cliente"
                  aria-label="Nome do cliente"
                  className="min-w-0 flex-1 border border-input rounded-md px-2 py-1.5 text-sm bg-background"
                />
                <button
                  type="button"
                  disabled={savingName}
                  onClick={async () => {
                    setSavingName(true);
                    try {
                      await rpcSetTabCustomerName(tabId, nameDraft.trim() || null);
                      toast.success("Nome do cliente atualizado");
                      setEditingName(false);
                      onAfterAction();
                    } catch (e: any) {
                      toast.error(pdvErrorMessage(e, "Falha ao atualizar nome do cliente"));
                    } finally { setSavingName(false); }
                  }}
                  className="rounded-md bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-60"
                >
                  Salvar
                </button>
                <button type="button" onClick={() => setEditingName(false)}
                  className="rounded-md border border-input px-3 py-1.5 text-xs font-bold">
                  Cancelar
                </button>
              </div>
            )}
          </div>
          <button onClick={onClose} className="h-9 w-9 rounded-md hover:bg-muted flex items-center justify-center shrink-0">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mobile tabs */}
        <div className="sm:hidden flex border-b border-border shrink-0">
          <button
            onClick={() => setMobileView("itens")}
            className={`flex-1 text-xs font-bold py-2.5 border-b-2 ${
              mobileView === "itens" ? "border-primary text-primary" : "border-transparent text-muted-foreground"
            }`}
          >
            Itens ({itemsLoading && items.length === 0 ? "…" : itemCount})
          </button>
          <button
            onClick={() => setMobileView("add")}
            className={`flex-1 text-xs font-bold py-2.5 border-b-2 flex items-center justify-center gap-1 ${
              mobileView === "add" ? "border-primary text-primary" : "border-transparent text-muted-foreground"
            }`}
          >
            <Plus className="h-3.5 w-3.5" /> Adicionar
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-hidden">
          {/* Desktop: split */}
          <div className="hidden sm:grid grid-cols-2 h-full">
            <div className="border-r border-border">{ProductsList}</div>
            {ItemsList}
          </div>
          {/* Mobile: single view */}
          <div className="sm:hidden h-full">
            {mobileView === "itens" ? ItemsList : ProductsList}
          </div>
        </div>

        {/* Footer */}
        <div className="border-t border-border p-3 space-y-2 shrink-0 bg-background">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Total</div>
              <div className="text-2xl font-black tabular-nums leading-none">
                {itemsLoading && items.length === 0
                  ? "…"
                  : formatBRL(drawerTotals.total)}
              </div>
              {drawerTotals.serviceFee > 0 && (
                <div className="text-xs text-muted-foreground tabular-nums">
                  Subtotal {formatBRL(drawerTotals.subtotal)} + taxa de serviço ({drawerTotals.serviceFeePercent}%) {formatBRL(drawerTotals.serviceFee)}
                </div>
              )}
            </div>
            <div className="text-right text-xs text-muted-foreground">
              {itemsLoading && items.length === 0
                ? "carregando itens"
                : `${itemCount} ${itemCount === 1 ? "item" : "itens"}`}
            </div>
          </div>
          <div className="grid grid-cols-5 gap-1.5">
            <button
              onClick={() => setShowTransfer(true)}
              className="col-span-1 h-11 rounded-md border border-border hover:bg-muted flex items-center justify-center"
              aria-label="Transferir"
            >
              <ArrowRightLeft className="h-4 w-4" />
            </button>
            <button
              onClick={() => setShowCancel(true)}
              className="col-span-1 h-11 rounded-md border border-destructive/40 text-destructive hover:bg-destructive/10 flex items-center justify-center"
              aria-label="Cancelar comanda"
            >
              <XCircle className="h-4 w-4" />
            </button>
            <button
              onClick={() => setShowClose(true)}
              disabled={itemsLoading || items.length === 0 || !session}
              className="col-span-3 h-11 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 flex items-center justify-center gap-1.5 font-bold text-sm"
            >
              <Receipt className="h-4 w-4" /> Fechar comanda {itemsLoading && items.length === 0 ? "…" : formatBRL(drawerTotals.total)}
            </button>
          </div>
          {!session && (
            <p className="text-xs text-destructive text-center">
              Abra o caixa para fechar comandas.
            </p>
          )}
        </div>

        {showClose && session && (
          <CloseTabDialog
            tabId={tabId}
            storeId={storeId}
            discountLimitPct={discountLimitPct}
            cashReceivedLimit={cashReceivedLimit}
            sessionId={session.id}
            total={total}
            serviceFeeConfig={storeSettings?.pdv_service_fee}
            onClose={() => setShowClose(false)}
            onDone={() => { setShowClose(false); onAfterAction(); onClose(); }}
          />
        )}
        {showTransfer && (
          <TransferDialog
            tabId={tabId}
            tables={tables}
            currentTableId={tab?.table_id ?? null}
            occupiedTableIds={new Set(allTabs.map((t) => t.table_id).filter(Boolean) as string[])}
            onClose={() => setShowTransfer(false)}
            onDone={() => { setShowTransfer(false); onAfterAction(); }}
          />
        )}
        {showCancel && (
          <CancelDialog
            tabId={tabId}
            onClose={() => setShowCancel(false)}
            onDone={() => { setShowCancel(false); onAfterAction(); onClose(); }}
          />
        )}
        {removeGateOpen && confirmRemove && (
          <PdvOperatorLoginDialog
            open
            storeId={storeId}
            requiredRole="gerente"
            title="Gerente: cancelar item enviado"
            onClose={() => setRemoveGateOpen(false)}
            onLogin={(_mgr, pin) => {
              setRemoveGateOpen(false);
              void removeItem(confirmRemove.id, pin ?? null);
              setConfirmRemove(null);
            }}
          />
        )}
        {confirmRemove && (
          <ModalShell title="Remover item" onClose={() => setConfirmRemove(null)}>
            <p className="text-sm mb-4">
              Remover <b>{confirmRemove.name}</b> da comanda?
              {confirmRemove.sent
                ? " Ele já foi enviado à cozinha: pede PIN do gerente e a cozinha recebe o aviso de cancelamento."
                : ""}
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => setConfirmRemove(null)}
                className="flex-1 border border-input rounded-md py-2 text-sm font-bold"
              >
                Cancelar
              </button>
              <button
                onClick={() => {
                  if (confirmRemove.sent) setRemoveGateOpen(true);
                  else { void removeItem(confirmRemove.id); setConfirmRemove(null); }
                }}
                className="flex-1 bg-destructive text-destructive-foreground rounded-md py-2 text-sm font-bold"
              >
                Remover
              </button>
            </div>
          </ModalShell>
        )}
      </div>
    </div>
  );
}

function CloseTabDialog({ tabId, storeId, sessionId, total, onClose, onDone, discountLimitPct, cashReceivedLimit, serviceFeeConfig }: {
  tabId: string; storeId: string; sessionId: string; total: number; onClose: () => void; onDone: () => void;
  discountLimitPct: number;
  cashReceivedLimit: number;
  serviceFeeConfig?: { enabled?: boolean; percent?: number } | null;
}) {
  // Mesmo enum do balcão (PDV_METHODS) — unificado para filtros/relatórios casarem.
  const [method, setMethod] = useState<"dinheiro" | "maquininha_credito" | "maquininha_debito" | "maquininha_pix">("dinheiro");
  const [discountType, setDiscountType] = useState<"R$" | "%">("R$");
  const [discountInput, setDiscountInput] = useState("");
  const [cashReceived, setCashReceived] = useState("");
  const [saving, setSaving] = useState(false);
  const [showDiscountGate, setShowDiscountGate] = useState(false);
  // Item 1 (resíduos 23h): recebido absurdo na comanda segue a mesma
  // guarda do balcão — confirmação extra, PIN do gerente na faixa B
  // e teto duro. PINs só em ref, reapresentados à RPC no mesmo
  // gesto e apagados ao terminar (nunca em state/localStorage).
  const [cashConfirmed, setCashConfirmed] = useState(false);
  const [showCashGate, setShowCashGate] = useState(false);
  const discountPinRef = useRef<string | null>(null);
  const cashPinRef = useRef<string | null>(null);
  // Bootstrap sem gerente: não há PIN para pedir — vale a
  // confirmação extra (mesma regra da abertura). Erro ao listar
  // mantém o PIN (fail-closed).
  const [hasManager, setHasManager] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.rpc(
        "pdv_list_operators" as any,
        { _store_id: storeId } as any,
      );
      if (cancelled) return;
      if (error) { setHasManager(true); return; }
      setHasManager(
        ((data as any[]) || []).some(
          (o: any) => o?.active && o?.role === "gerente",
        ),
      );
    })();
    return () => { cancelled = true; };
  }, [storeId]);
  useEffect(() => {
    setCashConfirmed(false);
  }, [cashReceived, method]);

  const discountAmount = (() => {
    const v = parseBRL(discountInput);
    if (discountType === "%") return Math.min(total, total * (v / 100));
    return Math.min(total, v);
  })();
  const closeTotals = pdvTabTotals(total, serviceFeeConfig, discountAmount);
  const serviceFeeAmount = closeTotals.serviceFee;
  const finalTotal = closeTotals.total;
  const cashVal = parseBRL(cashReceived);
  const troco = cashVal - finalTotal;
  const cashGuard =
    method === "dinheiro" && cashReceived
      ? cashReceivedGuard({
          total: finalTotal,
          cashReceived: cashVal,
          limit: cashReceivedLimit,
        })
      : null;
  const cashWarningText = cashGuard
    ? cashReceivedWarning({
        tier: cashGuard.tier,
        formattedTotal: formatBRL(finalTotal),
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

  const submit = async () => {
    if (cashGuard?.invalid) {
      toast.error(cashWarningText || "Valor recebido acima do máximo.");
      return;
    }
    if (cashGuard?.needsConfirmation && !cashConfirmed) {
      toast.error("Confirme o valor recebido acima para fechar a comanda.");
      return;
    }
    // Desconto acima do limite da loja exige autorização do gerente
    // (mesma regra do balcão, fonte única em pdvDiscountLimit.ts).
    if (
      discountNeedsManagerPin({ subtotal: total, discountAmount, limitPct: discountLimitPct }) &&
      !discountPinRef.current
    ) {
      setShowDiscountGate(true);
      return;
    }
    // Faixa B do recebido: PIN do gerente (bootstrap sem gerente
    // fecha só com a confirmação extra).
    if (
      cashGuard?.needsManagerPin &&
      hasManager !== false &&
      !cashPinRef.current
    ) {
      setShowCashGate(true);
      return;
    }
    await performSubmit();
  };

  const performSubmit = async () => {
    if (method === "dinheiro" && troco < 0) {
      toast.error("Valor recebido menor que o total");
      return;
    }
    setSaving(true);
    try {
      await rpcCloseTab({
        tabId, sessionId,
        payments: [{ method, amount: finalTotal }],
        pdvDiscount: discountAmount,
        managerPin: discountPinRef.current,
        cashReceived:
          method === "dinheiro" && cashReceived ? cashVal : null,
        cashManagerPin: cashPinRef.current,
      });
      toast.success("Comanda fechada");
      onDone();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha ao fechar"));
    } finally {
      discountPinRef.current = null;
      cashPinRef.current = null;
      setSaving(false);
    }
  };

  const METHODS = [
    { id: "dinheiro", label: "Dinheiro" },
    { id: "maquininha_credito", label: "Crédito" },
    { id: "maquininha_debito", label: "Débito" },
    { id: "maquininha_pix", label: "PIX" },
  ] as const;

  return (
    <ModalShell title={`Fechar comanda — ${formatBRL(finalTotal)}`} onClose={onClose}>
      <label className="block text-xs font-bold mb-2">Forma de pagamento</label>
      <div className="grid grid-cols-2 gap-1.5 mb-4">
        {METHODS.map((m) => (
          <button
            key={m.id}
            onClick={() => setMethod(m.id)}
            className={`text-xs font-bold px-3 py-2 rounded-md border-2 uppercase ${
              method === m.id
                ? "border-primary bg-card text-primary"
                : "border-border text-muted-foreground"
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      <label className="block text-xs font-bold mb-2">Desconto</label>
      <div className="flex items-center gap-1.5 mb-4">
        <div className="flex rounded-lg overflow-hidden border border-border shrink-0">
          <button onClick={() => setDiscountType("R$")} className={`px-2.5 py-1.5 text-xs font-bold transition-colors ${discountType === "R$" ? "bg-primary text-white" : "bg-muted/50 text-muted-foreground"}`}>R$</button>
          <button onClick={() => setDiscountType("%")} className={`px-2.5 py-1.5 text-xs font-bold transition-colors ${discountType === "%" ? "bg-primary text-white" : "bg-muted/50 text-muted-foreground"}`}>%</button>
        </div>
        <input type="text" inputMode="decimal"
          placeholder={discountType === "%" ? "10" : "5,00"}
          value={discountInput} onChange={(e) => setDiscountInput(e.target.value.replace(/[^0-9.,]/g, ""))}
          className="flex-1 px-2.5 py-1.5 bg-muted/40 rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-primary/30 border border-border/50" />
      </div>
      <p className="text-xs text-muted-foreground mb-4 -mt-2">
        Acima de {formatDiscountLimitPct(discountLimitPct)} de desconto, o PIN do gerente será pedido.
      </p>
      <div className="mb-4 space-y-1 rounded-xl border border-border bg-card px-3 py-2 text-sm tabular-nums">
        <div className="flex justify-between">
          <span className="text-muted-foreground">Subtotal</span>
          <span className="font-bold">{formatBRL(closeTotals.subtotal)}</span>
        </div>
        {closeTotals.serviceFeeEnabled && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Taxa de serviço ({closeTotals.serviceFeePercent}%)</span>
            <span className="font-bold">+{formatBRL(serviceFeeAmount)}</span>
          </div>
        )}
        {discountAmount > 0 && (
          <div className="flex justify-between text-emerald-600">
            <span>Desconto</span>
            <span className="font-bold">−{formatBRL(discountAmount)}</span>
          </div>
        )}
        <div className="flex justify-between border-t border-border pt-1 text-base font-black">
          <span>Total a receber</span>
          <span>{formatBRL(finalTotal)}</span>
        </div>
      </div>

      {method === "dinheiro" && (
        <>
          <label className="block text-xs font-bold mb-2">Valor recebido</label>
          <input type="text" inputMode="decimal"
            placeholder="0,00"
            value={cashReceived} onChange={(e) => setCashReceived(e.target.value.replace(/[^0-9.,]/g, ""))}
            className="w-full px-3 py-2.5 bg-muted/40 rounded-lg text-xl font-black text-center focus:outline-none focus:ring-1 focus:ring-primary/30 border border-border/50 mb-2" />
          {cashReceived && (
            <div className={`flex justify-between items-center rounded-xl px-3 py-2 mb-4 ${troco < 0 ? "bg-red-500/10" : "bg-emerald-500/15"}`}>
              <span className={`text-xs font-bold ${troco < 0 ? "text-red-500" : "text-emerald-700"}`}>
                {troco < 0 ? (<span className="inline-flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" />Falta</span>) : "Troco"}
              </span>
              <span className={`text-xl font-black ${troco < 0 ? "text-red-500" : "text-emerald-600"}`}>
                {formatBRL(Math.abs(troco))}
              </span>
            </div>
          )}
          {cashGuard && cashGuard.tier !== "ok" && cashWarningText && (
            <div
              role="alert"
              className="space-y-3 rounded-xl border border-border border-l-4 border-l-primary bg-card px-3 py-3 mb-4"
            >
              <p className="flex items-start gap-2 text-sm font-bold leading-snug text-foreground">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">{cashWarningText}</span>
              </p>
              {!cashGuard.invalid && (
                <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 text-left">
                  <input
                    type="checkbox"
                    checked={cashConfirmed}
                    onChange={(e) => setCashConfirmed(e.target.checked)}
                    className="h-5 w-5 shrink-0 accent-primary"
                  />
                  <span className="text-sm font-bold leading-snug text-foreground">
                    Conferi o valor recebido e o troco: confirmo o
                    fechamento assim
                    {cashGuard.needsManagerPin
                      ? " (um gerente autoriza com o PIN ao confirmar)"
                      : ""}
                  </span>
                </label>
              )}
            </div>
          )}
        </>
      )}

      {cashFooterReason && (
        <p className="mb-2 text-center text-xs font-bold leading-snug text-primary">
          {cashFooterReason}
        </p>
      )}
      <button
        onClick={submit}
        disabled={
          saving ||
          (method === "dinheiro" && !!cashReceived && troco < 0) ||
          !!cashGuard?.invalid ||
          (!!cashGuard?.needsConfirmation && !cashConfirmed)
        }
        className="w-full bg-primary text-primary-foreground rounded-md py-2 text-sm font-bold disabled:opacity-60 flex items-center justify-center gap-2"
      >
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
        Confirmar recebimento
      </button>

      {/* Autorização do gerente para desconto alto no fechamento da comanda */}
      {showDiscountGate && (
        <PdvOperatorLoginDialog
          open={showDiscountGate}
          storeId={storeId}
          onClose={() => setShowDiscountGate(false)}
          onLogin={(_mgr, pin) => {
            setShowDiscountGate(false);
            discountPinRef.current = pin ?? null;
            void submit();
          }}
          requiredRole="gerente"
          title="Autorização do gerente"
        />
      )}

      {/* Item 1 (resíduos 23h): gerente autoriza o recebido alto. */}
      {showCashGate && (
        <PdvOperatorLoginDialog
          open={showCashGate}
          storeId={storeId}
          onClose={() => setShowCashGate(false)}
          onLogin={(_mgr, pin) => {
            setShowCashGate(false);
            cashPinRef.current = pin ?? null;
            void submit();
          }}
          requiredRole="gerente"
          title="Gerente: valor recebido alto"
        />
      )}
    </ModalShell>
  );
}

function TransferDialog({ tabId, tables, currentTableId, occupiedTableIds, onClose, onDone }: {
  tabId: string;
  tables: PdvTableRow[];
  currentTableId: string | null;
  occupiedTableIds: Set<string>;
  onClose: () => void;
  onDone: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      await rpcTransferTab(tabId, selected);
      toast.success("Comanda transferida");
      onDone();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha ao transferir"));
    } finally {
      setSaving(false);
    }
  };

  const available = tables.filter((t) => t.id !== currentTableId && !occupiedTableIds.has(t.id));

  return (
    <ModalShell title="Transferir para outra mesa" onClose={onClose}>
      <div className="grid grid-cols-3 gap-1.5 mb-4 max-h-60 overflow-y-auto">
        {available.map((t) => (
          <button
            key={t.id}
            onClick={() => setSelected(t.id)}
            className={`p-2 rounded-md border-2 text-xs font-bold ${
              selected === t.id ? "border-primary bg-card text-primary" : "border-border"
            }`}
          >
            {t.label}
          </button>
        ))}
        {available.length === 0 && (
          <p className="col-span-3 text-xs text-muted-foreground text-center py-3">
            Nenhuma mesa livre.
          </p>
        )}
      </div>
      <button
        onClick={submit}
        disabled={saving || !selected}
        className="w-full bg-primary text-primary-foreground rounded-md py-2 text-sm font-bold disabled:opacity-60"
      >
        {saving ? "Transferindo..." : "Confirmar"}
      </button>
    </ModalShell>
  );
}

function CancelDialog({ tabId, onClose, onDone }: { tabId: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (reason.trim().length < 3) return toast.error("Informe um motivo");
    setSaving(true);
    try {
      await rpcCancelTab(tabId, reason.trim());
      toast.success("Comanda cancelada");
      onDone();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "erro"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Cancelar comanda" onClose={onClose}>
      <label className="block text-xs font-bold mb-1">Motivo</label>
      <textarea
        autoFocus
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        rows={3}
        className="w-full border border-input rounded-md px-3 py-2 text-sm mb-4 bg-background"
      />
      <button
        onClick={submit}
        disabled={saving}
        className="w-full bg-destructive text-destructive-foreground rounded-md py-2 text-sm font-bold disabled:opacity-60"
      >
        {saving ? "Cancelando..." : "Cancelar comanda"}
      </button>
    </ModalShell>
  );
}

function ModalShell({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-background rounded-lg w-full max-w-md p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h4 className="font-bold text-sm">{title}</h4>
          <button onClick={onClose} className="p-1"><X className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}