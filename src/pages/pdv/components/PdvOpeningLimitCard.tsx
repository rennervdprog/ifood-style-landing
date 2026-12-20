import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, Wallet } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/utils";
import { parseBRL } from "@/hooks/useBRLInput";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { pdvErrorMessage } from "@/lib/pdvError";
import {
  DEFAULT_OPENING_AMOUNT_LIMIT,
  MAX_OPENING_AMOUNT,
  OPENING_LIMIT_SETTINGS_KEY,
  parseOpeningLimit,
} from "@/pages/pdv/state/pdvOpeningGuard";

interface Props {
  storeId: string;
  /** stores.settings atual (pode vir null). */
  storeSettings: Record<string, any> | null;
}

/**
 * Item 3 (reteste 22h): limite configurável do troco inicial.
 * Mora em `stores.settings.pdv_opening_amount_limit` (ausente =
 * R$ 1.000). Abrir o caixa acima dele — ou muito acima do último
 * fechamento — pede confirmação extra + PIN do gerente; não é trava
 * dura, a loja legítima abre com o valor que for, autorizado.
 * Editar pede PIN de gerente quando a loja tem gerente (mesmo
 * padrão do teto de gaveta); sem gerente, o dono salva direto.
 */
export function PdvOpeningLimitCard({ storeId, storeSettings }: Props) {
  const queryClient = useQueryClient();
  const savedLimit = parseOpeningLimit(storeSettings);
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
        [OPENING_LIMIT_SETTINGS_KEY]: pending,
      };
      const { error } = await (supabase.from("stores") as any)
        .update({ settings })
        .eq("id", storeId);
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ["pdv-store"] });
      queryClient.invalidateQueries({ queryKey: ["pdv-store-full", storeId] });
      dirtyRef.current = false;
      toast.success(`Limite de troco inicial salvo: ${formatBRL(pending)}.`);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao salvar o limite de troco inicial"));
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
        <Wallet className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-black">Troco inicial da abertura</h3>
      </div>
      <p className="mt-2 rounded-xl bg-muted/50 px-3 py-2 text-xs font-bold leading-relaxed text-foreground">
        Estado atual: abrir com mais de {formatBRL(savedLimit)} de troco
        pede confirmação extra e PIN do gerente.
        {savedLimit === DEFAULT_OPENING_AMOUNT_LIMIT
          ? " É o padrão — ajuste se a sua loja abre com mais troco."
          : ""}
      </p>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
        É uma trava contra erro de digitação (zero a mais no troco), não
        um teto: com o PIN do gerente a abertura passa com o valor
        contado, e fica registrada na Auditoria. Valor muito acima do
        último fechamento também pede o PIN. O teto duro é{" "}
        {formatBRL(MAX_OPENING_AMOUNT)}: troco inicial acima disso não
        abre o caixa, nem com PIN de gerente.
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
            Salvar limite de troco inicial
          </>
        )}
      </button>
      {gateOpen && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          requiredRole="gerente"
          title="Gerente: salvar limite de troco inicial"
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
