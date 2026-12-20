import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, Banknote } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/utils";
import { parseBRL } from "@/hooks/useBRLInput";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { pdvErrorMessage } from "@/lib/pdvError";
import {
  CASH_RECEIVED_LIMIT_SETTINGS_KEY,
  DEFAULT_CASH_RECEIVED_LIMIT,
  MAX_CASH_RECEIVED,
  parseCashReceivedLimit,
} from "@/pages/pdv/state/pdvCashReceivedGuard";

interface Props {
  storeId: string;
  /** stores.settings atual (pode vir null). */
  storeSettings: Record<string, any> | null;
}

/**
 * Item 1 (resíduos 23h): limite configurável do valor recebido.
 * Mora em `stores.settings.pdv_cash_received_limit` (ausente =
 * R$ 1.000). Recebido muito alto para a venda (mais de 10× o total
 * e mais de R$ 200) pede confirmação extra; acima deste limite,
 * pede também PIN do gerente e entra na Auditoria. Não é trava
 * dura até o teto de R$ 1.000.000,00: a loja legítima recebe o
 * valor que for, autorizado. Editar pede PIN de gerente quando a
 * loja tem gerente (mesmo padrão do troco inicial); sem gerente, o
 * dono salva direto.
 */
export function PdvCashReceivedLimitCard({ storeId, storeSettings }: Props) {
  const queryClient = useQueryClient();
  const savedLimit = parseCashReceivedLimit(storeSettings);
  const [value, setValue] = useState<string>(
    String(savedLimit).replace(".", ","),
  );
  const [saving, setSaving] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (dirtyRef.current) return;
    setValue(String(savedLimit).replace(".", ","));
  }, [savedLimit]);

  const pending = parseBRL(value);
  const dirty = pending !== savedLimit;

  const save = async () => {
    if (!Number.isFinite(pending) || pending <= 0) {
      toast.error("Informe um limite maior que zero.");
      return;
    }
    setSaving(true);
    try {
      // Lê o settings fresco e mescla só a nossa chave — salvar por
      // cima do objeto velho apagaria config de outra tela.
      const { data: fresh, error: readError } = await supabase
        .from("stores")
        .select("settings")
        .eq("id", storeId)
        .maybeSingle();
      if (readError) throw readError;
      const settings = {
        ...(((fresh as any)?.settings as Record<string, any>) || {}),
        [CASH_RECEIVED_LIMIT_SETTINGS_KEY]: pending,
      };
      const { error } = await (supabase.from("stores") as any)
        .update({ settings })
        .eq("id", storeId);
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ["pdv-store"] });
      queryClient.invalidateQueries({ queryKey: ["pdv-store-full", storeId] });
      dirtyRef.current = false;
      toast.success(`Limite de valor recebido salvo: ${formatBRL(pending)}.`);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao salvar o limite de valor recebido"));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveClick = async () => {
    if (!Number.isFinite(pending) || pending <= 0) {
      toast.error("Informe um limite maior que zero.");
      return;
    }
    try {
      const { data, error } = await supabase.rpc("pdv_list_operators" as any, {
        _store_id: storeId,
      } as any);
      if (error) throw error;
      const hasManager = ((data as any[]) || []).some(
        (o: any) => o?.active && o?.role === "gerente",
      );
      if (hasManager) {
        setGateOpen(true);
        return;
      }
    } catch {
      toast.error("Não foi possível confirmar os gerentes da loja. Tente de novo.");
      return;
    }
    void save();
  };

  return (
    <div className="mb-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center gap-2">
        <Banknote className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-black">Valor recebido em dinheiro</h3>
      </div>
      <p className="mt-2 rounded-xl bg-muted/50 px-3 py-2 text-xs font-bold leading-relaxed text-foreground">
        Estado atual: recebido muito alto para a venda e acima de{" "}
        {formatBRL(savedLimit)} pede confirmação extra e PIN do gerente.
        {savedLimit === DEFAULT_CASH_RECEIVED_LIMIT
          ? " É o padrão — ajuste se a sua loja recebe valores maiores."
          : ""}
      </p>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
        É uma trava contra erro de digitação (zero a mais no recebido),
        não um teto: recebido acima de 10× o total da venda e de
        R$ 200 pede confirmação extra; acima deste limite, o PIN do
        gerente autoriza e fica registrado na Auditoria. O teto duro
        é {formatBRL(MAX_CASH_RECEIVED)}: recebido acima disso não
        confirma a venda, nem com PIN de gerente.
      </p>
      <label className="mt-3 block text-xs font-bold text-muted-foreground">
        Limite sem PIN do gerente (R$)
      </label>
      <div className="relative mt-1.5">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">
          R$
        </span>
        <input
          type="text"
          inputMode="decimal"
          placeholder="1.000,00"
          value={value}
          onChange={(e) => {
            dirtyRef.current = true;
            setValue(e.target.value.replace(/[^0-9.,]/g, ""));
          }}
          className="w-full rounded-xl border border-border/50 bg-muted/40 py-3 pl-9 pr-3 text-center text-xl font-black focus:outline-none focus:ring-2 focus:ring-primary/30"
        />
      </div>
      {dirty && (
        <p className="mt-2 text-xs font-bold text-primary">
          Alteração não salva — vale o limite atual acima até salvar.
        </p>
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
            Salvar limite de valor recebido
          </>
        )}
      </button>
      {gateOpen && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          requiredRole="gerente"
          title="Gerente: salvar limite de valor recebido"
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
