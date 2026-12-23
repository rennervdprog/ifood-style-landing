import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Users, Receipt, Store, Plus, Check } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { usePdvTables, rpcOpenTab } from "@/pages/pdv/state/usePdvTables";
import { toast } from "sonner";
import { pdvErrorMessage } from "@/lib/pdvError";
import { supabase } from "@/integrations/supabase/client";

interface Props {
  storeId: string | undefined | null;
  tableId: string;
  setTableId: (v: string) => void;
  selectedTable: { id: string; label: string } | null;
  setSelectedTable: (v: { id: string; label: string } | null) => void;
  selectedTabId: string | null;
  setSelectedTabId: (v: string | null) => void;
}

/**
 * Seletor real de Mesa/Comanda para o carrinho do PDV.
 * Integra com pdv_tables + pdv_tabs em vez do input de texto livre.
 */
export const PdvTableSelector = ({
  storeId, tableId, setTableId,
  selectedTable, setSelectedTable,
  selectedTabId, setSelectedTabId,
}: Props) => {
  const [open, setOpen] = useState(false);
  const [freeCode, setFreeCode] = useState("");
  const [waiterId, setWaiterId] = useState("");
  const [waiters, setWaiters] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    if (!storeId) return;
    let cancelled = false;
    void (async () => {
      const { data } = await supabase.rpc("pdv_list_operators" as any, { _store_id: storeId } as any);
      if (!cancelled) setWaiters(((data as any[]) || []).filter((o: any) => o?.active && o?.role === "garcom").map((o: any) => ({ id: o.id, name: o.name })));
    })();
    return () => { cancelled = true; };
  }, [storeId]);
  const { tables, tabs, refresh } = usePdvTables(storeId);

  const tabByTable = useMemo(() => {
    const m = new Map<string, string>();
    tabs.forEach((t) => { if (t.table_id) m.set(t.table_id, t.id); });
    return m;
  }, [tabs]);

  const looseTabs = useMemo(() => tabs.filter((t) => !t.table_id), [tabs]);

  const clear = () => {
    setSelectedTable(null);
    setSelectedTabId(null);
    setTableId("");
    setOpen(false);
  };

  const pickTable = async (t: { id: string; label: string; status: string }) => {
    const existingTab = tabByTable.get(t.id);
    setSelectedTable({ id: t.id, label: t.label });
    setTableId(`Mesa ${t.label}`);
    if (existingTab) {
      setSelectedTabId(existingTab);
      setOpen(false);
      return;
    }
    // Abre a comanda da mesa on-demand
    if (!storeId) return;
    try {
      const tabId = await rpcOpenTab({ storeId, tableId: t.id, waiterOperatorId: waiterId || null });
      setSelectedTabId(tabId);
      await refresh();
      setOpen(false);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha ao abrir comanda"));
    }
  };

  const pickLooseTab = (t: { id: string; code: string | null; customer_name: string | null }) => {
    setSelectedTable(null);
    setSelectedTabId(t.id);
    setTableId(t.customer_name ? `${t.customer_name}${t.code ? ` · #${t.code}` : ""}` : t.code ? `#${t.code}` : "Comanda no nome");
    setOpen(false);
  };

  const createLooseTab = async () => {
    if (!storeId) return;
    const customerName = freeCode.trim();
    if (customerName.length < 2) { toast.error("Informe o nome do cliente"); return; }
    try {
      const tabId = await rpcOpenTab({ storeId, code: null, customerName, waiterOperatorId: waiterId || null });
      setSelectedTable(null);
      setSelectedTabId(tabId);
      setTableId(customerName);
      setFreeCode("");
      await refresh();
      setOpen(false);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Falha"));
    }
  };

  const badgeLabel = selectedTabId
    ? (selectedTable ? `Mesa ${selectedTable.label}` : (tableId || "Comanda"))
    : "Balcão";
  const active = !!selectedTabId;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`text-xs font-bold rounded-lg px-2.5 py-1.5 border flex items-center gap-1.5 transition-colors ${
            active
              ? "bg-primary/15 text-primary border-primary/40"
              : "bg-muted/40 text-muted-foreground border-border/50 hover:bg-muted"
          }`}
        >
          {active ? <Receipt className="h-3 w-3" /> : <Store className="h-3 w-3" />}
          <span className="truncate max-w-28">{badgeLabel}</span>
          <ChevronDown className="h-3 w-3 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0 max-h-[70vh] overflow-y-auto">
        <div className="p-2 border-b">
          <label className="block text-xs font-bold uppercase tracking-wider text-muted-foreground px-1 pb-1.5">Garçom ao abrir (opcional)</label>
          <select value={waiterId} onChange={(e) => setWaiterId(e.target.value)} aria-label="Garçom responsável"
            className="w-full text-xs bg-muted/40 rounded-md px-2 py-2 border border-border/50">
            <option value="">Sem garçom definido</option>
            {waiters.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </div>
        <button
          onClick={clear}
          className="w-full flex items-center gap-2 px-3 py-2 text-xs font-bold hover:bg-muted transition-colors border-b"
        >
          <Store className="h-3.5 w-3.5" /> Balcão / Venda avulsa
          {!active && <Check className="h-3.5 w-3.5 ml-auto text-primary" />}
        </button>

        {tables.length === 0 && looseTabs.length === 0 && (
          <p className="px-3 py-3 text-xs text-muted-foreground text-center border-b">
            Nenhuma mesa cadastrada
          </p>
        )}

        {tables.length > 0 && (
          <div className="p-2 border-b">
            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground px-1 pb-1.5">
              Mesas
            </p>
            <div className="grid grid-cols-3 gap-1.5">
              {tables.map((t) => {
                const hasTab = tabByTable.has(t.id);
                const sel = selectedTable?.id === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => pickTable(t)}
                    className={`text-xs font-bold px-2 py-2 rounded-md border transition-all ${
                      sel
                        ? "bg-primary text-primary-foreground border-primary"
                        : hasTab
                          ? "bg-primary/10 text-primary border-primary/30"
                          : "bg-muted/40 border-border hover:bg-muted"
                    }`}
                    title={hasTab ? "Comanda aberta" : "Livre"}
                  >
                    <div>{t.label}</div>
                    <div className="text-xs font-normal opacity-70 flex items-center justify-center gap-0.5">
                      <Users className="h-2.5 w-2.5" />{t.seats}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {looseTabs.length > 0 && (
          <div className="p-2 border-b">
            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground px-1 pb-1.5">
              Comandas no nome abertas
            </p>
            <div className="space-y-1">
              {looseTabs.map((t) => {
                const sel = selectedTabId === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => pickLooseTab(t)}
                    className={`w-full text-left text-xs px-2 py-1.5 rounded-md flex items-center gap-2 ${
                      sel ? "bg-primary/20" : "hover:bg-muted"
                    }`}
                  >
                    <Receipt className="h-3 w-3 opacity-70" />
                    <span className="font-semibold truncate">{t.customer_name || "Comanda no nome"}{t.code ? ` · #${t.code}` : ""}</span>
                    {sel && <Check className="h-3 w-3 ml-auto text-primary" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="p-2">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground px-1 pb-1.5">
            Nova comanda no nome
          </p>
          <div className="flex gap-1.5">
            <input
              value={freeCode}
              onChange={(e) => setFreeCode(e.target.value)}
              placeholder="Nome do cliente"
              className="flex-1 text-xs bg-muted/40 rounded-md px-2 py-1.5 border border-border/50 focus:outline-none focus:ring-1 focus:ring-primary/30"
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); createLooseTab(); } }}
            />
            <button
              onClick={createLooseTab}
              className="text-xs font-bold px-2.5 py-1.5 bg-primary text-primary-foreground rounded-md flex items-center gap-1"
            >
              <Plus className="h-3 w-3" /> Abrir
            </button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
};