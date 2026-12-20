import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, Percent } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { pdvErrorMessage } from "@/lib/pdvError";
import { logPdvAuditEvent } from "@/pages/pdv/auditLog";
import {
  DISCOUNT_LIMIT_SETTINGS_KEY,
  formatDiscountLimitPct,
  parseDiscountLimitPct,
} from "@/pages/pdv/state/pdvDiscountLimit";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";

interface Props {
  storeId: string;
  /** stores.settings atual (pode vir null). */
  storeSettings: Record<string, any> | null;
}

/**
 * Item 2 (reteste 19/12/2026) — limite de desconto sem PIN do gerente,
 * editável em Configurações e lido pela mesma fonte em todas as telas
 * (`pdvDiscountLimit.ts`). Salvar pede PIN de gerente quando a loja tem
 * gerente cadastrado; sem gerente, quem está na conta da loja (dono)
 * salva direto — mesmo bootstrap do teto de gaveta.
 *
 * A gravação vai pela RPC `pdv_set_discount_limit` (PIN reverificado
 * no servidor + evento na Auditoria). Enquanto a migration
 * 20261219190000 não é aplicada, a RPC não existe: o card salva direto
 * em `stores.settings` e avisa que o servidor ainda aplica o limite
 * antigo de 10% até a atualização do banco — sem quebrar e sem fingir
 * que a nova regra já vale no servidor.
 */
export function PdvDiscountLimitCard({ storeId, storeSettings }: Props) {
  const queryClient = useQueryClient();
  const savedLimit = parseDiscountLimitPct(storeSettings);
  const [value, setValue] = useState<string>(String(savedLimit).replace(".", ","));
  const [saving, setSaving] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const dirtyRef = useRef(false);

  // Ressincroniza com o valor salvo quando ele muda por fora (outra
  // tela/aba), sem atropelar o que a pessoa está digitando.
  useEffect(() => {
    if (!dirtyRef.current) {
      setValue(String(savedLimit).replace(".", ","));
    }
  }, [savedLimit]);

  const parsed = (): number | null => {
    const v = Number(value.trim().replace(",", "."));
    if (!Number.isFinite(v) || v < 0 || v > 100) return null;
    return v;
  };
  const pending = parsed();
  const dirty = pending === null || pending !== savedLimit;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["pdv-store"] });
    queryClient.invalidateQueries({ queryKey: ["pdv-store-full", storeId] });
  };

  const saveDirectFallback = async (limitPct: number) => {
    // Caminho antigo (pré-migration): mescla só a nossa chave no
    // settings fresco para não apagar config de outra tela.
    const { data: fresh, error: readError } = await supabase
      .from("stores")
      .select("settings")
      .eq("id", storeId)
      .maybeSingle();
    if (readError) throw readError;
    const settings = {
      ...(((fresh as any)?.settings as Record<string, any>) || {}),
      [DISCOUNT_LIMIT_SETTINGS_KEY]: limitPct,
    };
    const { error } = await (supabase.from("stores") as any)
      .update({ settings })
      .eq("id", storeId);
    if (error) throw error;
  };

  const save = async (mgr?: { id: string; name: string }, managerPin?: string) => {
    const limitPct = parsed();
    if (limitPct === null) {
      toast.error("Informe um limite entre 0% e 100%.");
      return;
    }
    setSaving(true);
    try {
      const { error } = await supabase.rpc("pdv_set_discount_limit" as any, {
        _store_id: storeId,
        _limit_pct: limitPct,
        _manager_pin: managerPin ?? null,
      } as any);
      if (error) {
        if (!isMissingRpcError(error)) throw error;
        // Migration ainda não aplicada: salva pelo caminho antigo e
        // diz a verdade — a tela já mostra o novo limite, mas o
        // servidor continua exigindo PIN acima de 10% até o banco
        // ser atualizado.
        await saveDirectFallback(limitPct);
        void logPdvAuditEvent({
          storeId,
          eventType: "limite_desconto_alterado",
          authorizedById: mgr?.id ?? null,
          authorizedByName: mgr?.name ?? null,
          amount: limitPct,
          detail: `Limite de desconto sem PIN: ${formatDiscountLimitPct(savedLimit)} → ${formatDiscountLimitPct(limitPct)}`,
        });
        invalidate();
        dirtyRef.current = false;
        toast.warning(
          `Limite salvo: ${formatDiscountLimitPct(limitPct)}. O servidor ainda aplica 10% até a atualização do banco ser aplicada.`,
        );
        return;
      }
      invalidate();
      dirtyRef.current = false;
      toast.success(
        `Limite de desconto sem PIN salvo: ${formatDiscountLimitPct(limitPct)}.`,
      );
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao salvar o limite de desconto"));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveClick = async () => {
    if (parsed() === null) {
      toast.error("Informe um limite entre 0% e 100%.");
      return;
    }
    // Só gerente/dono altera: com gerente cadastrado, pede o PIN antes
    // de gravar. Se não der para listar os operadores, NÃO salva no
    // escuro (fail-closed): avisa e a pessoa tenta de novo.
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
        <Percent className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-black">Limite de desconto sem PIN</h3>
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
        Até esse percentual o desconto entra direto no caixa. Acima dele, o
        sistema pede o PIN do gerente — no caixa e nas outras telas de venda
        manual. Vale o mesmo número em todas as telas e na Auditoria.
      </p>
      <p className="mt-2 rounded-xl bg-muted/50 px-3 py-2 text-xs font-bold text-foreground">
        Estado atual: desconto sem PIN até {formatDiscountLimitPct(savedLimit)};
        acima de {formatDiscountLimitPct(savedLimit)}, PIN do gerente.
      </p>

      <label className="mt-3 block text-xs font-bold text-muted-foreground">
        Limite (% do subtotal)
      </label>
      <div className="relative mt-1.5">
        <input
          type="text"
          inputMode="decimal"
          placeholder="10"
          value={value}
          onChange={(e) => {
            dirtyRef.current = true;
            setValue(e.target.value.replace(/[^0-9.,]/g, ""));
          }}
          className="w-full rounded-xl border border-border/50 bg-muted/40 py-3 pl-3 pr-9 text-center text-xl font-black focus:outline-none focus:ring-2 focus:ring-primary/30"
        />
        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">
          %
        </span>
      </div>
      {dirty && (
        <p className="mt-1.5 text-xs font-bold text-primary">
          Alteração não salva — o limite vigente continua{" "}
          {formatDiscountLimitPct(savedLimit)}.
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
            Salvar limite de desconto
          </>
        )}
      </button>

      {gateOpen && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          requiredRole="gerente"
          title="Gerente: salvar limite de desconto"
          onClose={() => setGateOpen(false)}
          onLogin={(mgr, pin) => {
            setGateOpen(false);
            void save(mgr, pin);
          }}
        />
      )}
    </div>
  );
}
