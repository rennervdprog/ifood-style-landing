import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/utils";
import { parseBRL } from "@/hooks/useBRLInput";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { pdvErrorMessage } from "@/lib/pdvError";
import {
  DRAWER_LIMIT_SETTINGS_KEY,
  parseDrawerLimit,
} from "@/pages/pdv/state/pdvDrawerLimit";

interface Props {
  storeId: string;
  /** stores.settings atual (pode vir null). */
  storeSettings: Record<string, any> | null;
}

/**
 * Item 7 — configuração do teto de gaveta (aba Configurações do PDV).
 * Mora em `stores.settings.pdv_drawer_limit` (jsonb existente, sem
 * migration). Editar exige PIN de gerente quando a loja tem gerente
 * cadastrado; sem gerente, quem está na conta da loja (dono) salva
 * direto — mesmo bootstrap do cadastro do primeiro operador.
 * Desligar = gravar null (volta ao comportamento sem alerta).
 */
export function PdvDrawerLimitCard({ storeId, storeSettings }: Props) {
  const queryClient = useQueryClient();
  const currentLimit = parseDrawerLimit(storeSettings);
  const [enabled, setEnabled] = useState<boolean>(currentLimit !== null);
  const [value, setValue] = useState<string>(
    currentLimit !== null ? String(currentLimit).replace(".", ",") : "300",
  );
  const [saving, setSaving] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);

  const pendingLimit = (): number | null | undefined => {
    if (!enabled) return null;
    const v = parseBRL(value);
    if (!Number.isFinite(v) || v <= 0) return undefined;
    return v;
  };

  const save = async () => {
    const limit = pendingLimit();
    if (limit === undefined) {
      toast.error("Informe um teto maior que zero, ou desligue o alerta.");
      return;
    }
    setSaving(true);
    try {
      // Lê o settings fresco e mescla só a nossa chave — salvar por cima
      // do objeto velho apagaria config gravada em outra tela.
      const { data: fresh, error: readError } = await supabase
        .from("stores")
        .select("settings")
        .eq("id", storeId)
        .maybeSingle();
      if (readError) throw readError;
      const settings = {
        ...(((fresh as any)?.settings as Record<string, any>) || {}),
        [DRAWER_LIMIT_SETTINGS_KEY]: limit,
      };
      const { error } = await (supabase.from("stores") as any)
        .update({ settings })
        .eq("id", storeId);
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ["pdv-store"] });
      queryClient.invalidateQueries({ queryKey: ["pdv-store-full", storeId] });
      toast.success(
        limit === null
          ? "Alerta de teto de gaveta desligado."
          : `Teto de gaveta salvo: ${formatBRL(limit)}.`,
      );
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao salvar o teto de gaveta"));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveClick = async () => {
    if (pendingLimit() === undefined) {
      toast.error("Informe um teto maior que zero, ou desligue o alerta.");
      return;
    }
    // Só gerente/dono edita: com gerente cadastrado, pede o PIN antes
    // de gravar. Sem gerente, a conta da loja é o dono (bootstrap).
    try {
      const { data } = await supabase.rpc("pdv_list_operators" as any, {
        _store_id: storeId,
      } as any);
      const hasManager = ((data as any[]) || []).some(
        (o: any) => o?.active && o?.role === "gerente",
      );
      if (hasManager) {
        setGateOpen(true);
        return;
      }
    } catch {
      // Se não deu para listar, não trava o dono: a aba Configurações
      // já é área da conta da loja (gate do item 1).
    }
    void save();
  };

  return (
    <div className="mb-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center gap-2">
        <Archive className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-black">Teto de gaveta</h3>
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
        Quando o dinheiro da gaveta passar do teto, o caixa avisa para fazer
        sangria. Passando do dobro do teto, a venda em dinheiro bloqueia até
        sangria ou liberação do gerente — Pix e cartão continuam.
        {currentLimit !== null
          ? ` Teto atual: ${formatBRL(currentLimit)}.`
          : " Hoje está desligado."}
      </p>

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setEnabled(true)}
          className={`h-11 flex-1 rounded-xl border text-sm font-black transition-colors ${
            enabled
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-card text-muted-foreground hover:bg-muted/50"
          }`}
        >
          Ligado
        </button>
        <button
          type="button"
          onClick={() => setEnabled(false)}
          className={`h-11 flex-1 rounded-xl border text-sm font-black transition-colors ${
            !enabled
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-card text-muted-foreground hover:bg-muted/50"
          }`}
        >
          Desligado
        </button>
      </div>

      {enabled && (
        <>
          <div className="mt-3 flex gap-2">
            {[300, 500].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setValue(String(preset))}
                className="h-11 flex-1 rounded-xl border border-border bg-card text-sm font-black text-foreground transition-colors hover:border-primary"
              >
                {formatBRL(preset)}
              </button>
            ))}
          </div>
          <label className="mt-3 block text-xs font-bold text-muted-foreground">
            Teto (R$)
          </label>
          <div className="relative mt-1.5">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">
              R$
            </span>
            <input
              type="text"
              inputMode="decimal"
              placeholder="300,00"
              value={value}
              onChange={(e) => setValue(e.target.value.replace(/[^0-9.,]/g, ""))}
              className="w-full rounded-xl border border-border/50 bg-muted/40 py-3 pl-9 pr-3 text-center text-xl font-black focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
        </>
      )}

      <button
        type="button"
        onClick={handleSaveClick}
        disabled={saving}
        className="mt-3 flex h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-primary text-sm font-black text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
      >
        {saving ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <>
            <KeyRound className="h-4 w-4" />
            Salvar teto de gaveta
          </>
        )}
      </button>

      {gateOpen && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          requiredRole="gerente"
          title="Gerente: salvar teto de gaveta"
          onClose={() => setGateOpen(false)}
          onLogin={() => {
            setGateOpen(false);
            void save();
          }}
        />
      )}
    </div>
  );
}
