import { useContext, useEffect, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import QRCode from "qrcode";
import { Copy, Loader2, QrCode, Utensils } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Switch } from "@/components/ui/switch";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { pdvErrorMessage } from "@/lib/pdvError";
import { usePdvOperator } from "@/hooks/usePdvOperator";

interface Props {
  storeId: string;
  storeSlug?: string | null;
  storeSettings?: Record<string, any> | null;
}

export function waiterStoreUrl(storeId: string, storeSlug?: string | null): string {
  const key = storeSlug?.trim() || storeId;
  const origin = typeof window !== "undefined"
    ? window.location.origin
    : "https://www.itasuper.com.br";
  return `${origin}/garcom/${encodeURIComponent(key)}`;
}

export function PdvWaiterSettingsCard({ storeId, storeSlug, storeSettings }: Props) {
  // Testes renderizam Operadores sem provider: cache é opcional aqui,
  // no PDV real o provider existe e a invalidação acontece.
  const queryClient = useContext(QueryClientContext);
  const { operator } = usePdvOperator(storeId);
  const saved = storeSettings?.pdv_service_fee ?? {};
  const [enabled, setEnabled] = useState(saved.enabled === true);
  const [percent, setPercent] = useState(String(saved.percent ?? 10));
  const [qr, setQr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const url = waiterStoreUrl(storeId, storeSlug);
  const dirty =
    enabled !== (saved.enabled === true)
    || Number(percent.replace(",", ".")) !== Number(saved.percent ?? 10);
  // P1 reteste 23/12/2026: a 1ª tentativa de salvar revertia para
  // desligada após o PIN. Causa: o efeito de sincronização copiava
  // a config salva (ainda velha no cache/refetch) por cima da
  // edição local. Com edição pendente ou salvando, a tela NÃO
  // sincroniza do cache — só depois de salvar e confirmar.
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const savingRef = useRef(false);

  useEffect(() => {
    if (dirtyRef.current || savingRef.current) return;
    setEnabled(saved.enabled === true);
    setPercent(String(saved.percent ?? 10));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(saved)]);

  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(url, { width: 220, margin: 1 })
      .then((data) => { if (alive) setQr(data); })
      .catch(() => { if (alive) setQr(null); });
    return () => { alive = false; };
  }, [url]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link do garçom copiado.");
    } catch {
      toast.error("Não foi possível copiar. Selecione o link e copie.");
    }
  };

  const save = async (_mgr: { id: string; name: string }, managerPin?: string) => {
    setGateOpen(false);
    setSaving(true);
    savingRef.current = true;
    try {
      const { data, error } = await supabase.rpc("pdv_set_service_fee" as any, {
        _store_id: storeId,
        _enabled: enabled,
        _percent: Number(percent.replace(",", ".")) || 0,
        _manager_pin: managerPin ?? null,
        _operator_id: operator?.id ?? null,
        _operator_name: operator?.name ?? "Dono da loja",
      } as any);
      if (error) throw error;
      // P0 taxa invisível (22/12): sem atualizar a loja em cache, Mesas
      // e Operadores seguiam lendo o estado velho — toggle voltava
      // desligado e o fechamento mostrava sem taxa enquanto o
      // servidor já cobrava. A RPC devolve a config salva: ela vira
      // a verdade em todas as telas na hora.
      const savedConfig = (data as any) ?? {
        enabled,
        percent: Number(percent.replace(",", ".")) || 0,
      };
      // Persistência atômica com confirmação: o servidor devolve a
      // config gravada; se ela não é a pedida, é erro visível e a
      // edição fica na tela para tentar de novo (nunca reverte em
      // silêncio).
      const wantPercent = Number(percent.replace(",", ".")) || 0;
      if (
        (savedConfig.enabled === true) !== enabled
        || Math.abs(Number(savedConfig.percent ?? 0) - wantPercent) > 0.001
      ) {
        throw new Error(
          "A taxa não foi salva como pedido. Confira e tente de novo.",
        );
      }
      queryClient?.setQueriesData({ queryKey: ["pdv-store"] }, (old: any) =>
        old && old.id === storeId
          ? { ...old, settings: { ...(old.settings ?? {}), pdv_service_fee: savedConfig } }
          : old,
      );
      try {
        const raw = localStorage.getItem("pdv_store_v1");
        if (raw) {
          const cached = JSON.parse(raw);
          if (cached?.id === storeId) {
            cached.settings = { ...(cached.settings ?? {}), pdv_service_fee: savedConfig };
            localStorage.setItem("pdv_store_v1", JSON.stringify(cached));
          }
        }
      } catch { /* cache local é só aceleração */ }
      await queryClient?.invalidateQueries({ queryKey: ["pdv-store"] });
      await queryClient?.invalidateQueries({ queryKey: ["pdv-store-full", storeId] });
      toast.success("Taxa de serviço salva.");
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao salvar a taxa de serviço"));
    } finally {
      setSaving(false);
      savingRef.current = false;
    }
  };

  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center gap-2">
        <Utensils className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-black">Modo garçom</h3>
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
        Cadastre as mesas em Mesas, no botão “+”, em “Nova mesa”, e cada
        garçom em Operadores com o cargo Garçom. Ele abre este link no
        celular, digita o PIN dele e lança direto na mesa. Não vê caixa,
        relatório nem fechamento.
      </p>

      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center">
        {qr ? (
          <img
            src={qr}
            alt="QR code do modo garçom"
            className="h-32 w-32 rounded-xl border border-border bg-white p-1"
          />
        ) : (
          <div className="flex h-32 w-32 items-center justify-center rounded-xl border border-border">
            <QrCode className="h-8 w-8 text-muted-foreground" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="break-all rounded-xl bg-muted/50 px-3 py-2 text-xs font-bold">
            {url}
          </p>
          <button
            onClick={() => void copy()}
            className="mt-2 flex h-10 items-center gap-1.5 rounded-xl border border-border px-3 text-xs font-black"
          >
            <Copy className="h-4 w-4" /> Copiar link
          </button>
        </div>
      </div>

      <div className="mt-4 border-t border-border pt-3">
        <label className="flex items-center gap-3">
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-black">Taxa de serviço</span>
            <span className="block text-[11px] text-muted-foreground">
              Desligada por padrão. Vale a taxa da abertura da
              comanda: mudar aqui só afeta comandas novas, nunca
              recalcula uma comanda já aberta. Visível no card, no
              detalhe e no fechamento, e registrada na venda.
            </span>
          </span>
          <Switch
            checked={enabled}
            onCheckedChange={setEnabled}
            aria-label="Cobrar taxa de serviço"
          />
        </label>
        <div className="mt-3 flex items-center gap-2">
          <input
            value={percent}
            onChange={(e) => setPercent(e.target.value.replace(/[^0-9.,]/g, ""))}
            inputMode="decimal"
            className="h-11 w-24 rounded-xl border border-input bg-background px-3 text-center font-black disabled:opacity-50"
            aria-label="Percentual da taxa de serviço"
          />
          <span className="text-sm font-bold">%</span>
          <button
            onClick={() => setGateOpen(true)}
            disabled={!dirty || saving}
            className="ml-auto flex h-11 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-black text-primary-foreground disabled:opacity-50"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Salvar taxa
          </button>
        </div>
      </div>

      {gateOpen && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          requiredRole="gerente"
          title="Gerente: salvar taxa de serviço"
          onClose={() => setGateOpen(false)}
          onLogin={(mgr, pin) => void save(mgr, pin)}
        />
      )}
    </div>
  );
}
