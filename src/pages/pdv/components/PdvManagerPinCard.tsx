import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, Lock, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Switch } from "@/components/ui/switch";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { pdvErrorMessage } from "@/lib/pdvError";
import { logPdvAuditEvent } from "@/pages/pdv/auditLog";
import { usePdvOperator } from "@/hooks/usePdvOperator";
import {
  MANAGER_PIN_ACTIONS,
  MANAGER_PIN_PROFILES,
  MANAGER_PIN_SETTINGS_KEY,
  managerPinProfileOf,
  parseManagerPinConfig,
  type ManagerPinConfig,
} from "@/pages/pdv/state/pdvManagerPinActions";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";

interface Props {
  storeId: string;
  storeSettings: Record<string, any> | null;
}

const FIXED_LOCKS = [
  "Salvar ou editar operador",
  "Alterar limites do caixa (desconto, gaveta, abertura, recebido)",
  "Abrir esta aba do gerente",
];

/**
 * Aba do gerente (22/12/2026) — o gerente escolhe quais ações pedem
 * PIN. Salvar sempre pede PIN de gerente quando a loja tem gerente
 * (trava fixa); sem gerente, o dono na conta salva direto (bootstrap,
 * mesmo padrão dos limites). Gravação pela RPC
 * `pdv_set_manager_pin_actions` (PIN reverificado no servidor +
 * Auditoria); sem a migration, salva em stores.settings e avisa que o
 * servidor ainda aplica a regra antiga.
 */
export function PdvManagerPinCard({ storeId, storeSettings }: Props) {
  const { operator } = usePdvOperator(storeId);
  const queryClient = useQueryClient();
  const saved = parseManagerPinConfig(storeSettings);
  const [config, setConfig] = useState<ManagerPinConfig>(saved);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [gateOpen, setGateOpen] = useState(false);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (!dirtyRef.current) setConfig(parseManagerPinConfig(storeSettings));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(storeSettings?.[MANAGER_PIN_SETTINGS_KEY] ?? null)]);

  const changed = MANAGER_PIN_ACTIONS.filter(
    ({ action }) => config[action] !== saved[action],
  );
  const dirty = changed.length > 0;
  const profile = managerPinProfileOf(config);
  const onCount = MANAGER_PIN_ACTIONS.filter(({ action }) => config[action]).length;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["pdv-store"] });
    queryClient.invalidateQueries({ queryKey: ["pdv-store-full", storeId] });
  };

  const saveDirectFallback = async () => {
    const { data: fresh, error: readError } = await supabase
      .from("stores")
      .select("settings")
      .eq("id", storeId)
      .maybeSingle();
    if (readError) throw readError;
    const settings = {
      ...(((fresh as any)?.settings as Record<string, any>) || {}),
      [MANAGER_PIN_SETTINGS_KEY]: config,
    };
    const { error } = await (supabase.from("stores") as any)
      .update({ settings })
      .eq("id", storeId);
    if (error) throw error;
  };

  const save = async (mgr?: { id: string; name: string }, managerPin?: string) => {
    setSaving(true);
    setSaveError(null);
    try {
      const { error } = await supabase.rpc("pdv_set_manager_pin_actions" as any, {
        _store_id: storeId,
        _actions: config,
        _manager_pin: managerPin ?? null,
        _operator_id: operator?.id ?? null,
        _operator_name: operator?.name ?? "Dono da loja",
      } as any);
      if (error) {
        if (!isMissingRpcError(error)) throw error;
        await saveDirectFallback();
        void logPdvAuditEvent({
          storeId,
          eventType: "gerente_pin_config_alterada",
          authorizedById: mgr?.id ?? null,
          authorizedByName: mgr?.name ?? null,
          detail: changed
            .map(({ label, action }) => `${label}: ${config[action] ? "pede PIN" : "sem PIN"}`)
            .join("; "),
        });
        invalidate();
        dirtyRef.current = false;
        toast.warning(
          "Configuração salva. O servidor ainda aplica a regra antiga até a atualização do banco ser aplicada.",
        );
        return;
      }
      invalidate();
      dirtyRef.current = false;
      toast.success("Configuração do gerente salva.");
    } catch (e: any) {
      // Erro no próprio card, com as alterações preservadas na tela
      // para corrigir/tentar de novo — nunca só um toast genérico
      // (P0 reteste 23/12/2026: "Valor fora do permitido" sem campo).
      const message = pdvErrorMessage(
        e, "Erro ao salvar a configuração do gerente");
      setSaveError(
        `${message} Suas ${changed.length} alterações continuam aqui, não salvas.`,
      );
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveClick = async () => {
    if (!dirty) return;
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

  const groups = [...new Set(MANAGER_PIN_ACTIONS.map((a) => a.group))];

  return (
    <div className="mb-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-black">Gerente — o que pede PIN</h3>
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
        Escolha quais ações pedem o PIN do gerente nesta loja. Hoje{" "}
        {onCount} de {MANAGER_PIN_ACTIONS.length} ações pedem PIN.
        Prato do dia e pausar/reativar item nunca pedem.
      </p>

      <div className="mt-3 grid grid-cols-3 gap-2">
        {MANAGER_PIN_PROFILES.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => {
              dirtyRef.current = true;
              setSaveError(null);
              setConfig({ ...p.config });
            }}
            className={`rounded-xl border px-2 py-2.5 text-left ${
              profile === p.id
                ? "border-primary bg-primary/10"
                : "border-border bg-muted/30"
            }`}
          >
            <span className="block text-xs font-black">{p.label}</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
              {p.detail}
            </span>
          </button>
        ))}
      </div>

      {groups.map((group) => (
        <div key={group} className="mt-4">
          <p className="text-[11px] font-black uppercase tracking-wide text-muted-foreground">
            {group}
          </p>
          <div className="mt-1.5 divide-y divide-border/60 rounded-xl border border-border/60">
            {MANAGER_PIN_ACTIONS.filter((a) => a.group === group).map((a) => (
              <label
                key={a.action}
                className="flex items-center gap-3 px-3 py-2.5"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5 text-xs font-bold">
                    {a.label}
                    {a.recommended && (
                      <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-black text-primary-foreground">
                        Recomendado
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                    {a.detail}
                  </span>
                </span>
                <Switch
                  checked={config[a.action]}
                  onCheckedChange={(v) => {
                    dirtyRef.current = true;
                    setSaveError(null);
                    setConfig((c) => ({ ...c, [a.action]: v }));
                  }}
                  aria-label={`${a.label} pede PIN do gerente`}
                />
              </label>
            ))}
          </div>
        </div>
      ))}

      <div className="mt-4 rounded-xl bg-muted/50 px-3 py-2.5">
        <p className="flex items-center gap-1.5 text-xs font-black">
          <Lock className="h-3.5 w-3.5 text-primary" /> Sempre pede PIN, sem
          interruptor
        </p>
        <ul className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
          {FIXED_LOCKS.map((lock) => (
            <li key={lock}>• {lock}</li>
          ))}
        </ul>
      </div>

      {saveError && (
        <p role="alert" className="mt-2 rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs font-bold text-destructive">
          {saveError}
        </p>
      )}

      {dirty && (
        <p className="mt-2 text-xs font-bold text-primary">
          {changed.length}{" "}
          {changed.length === 1 ? "alteração não salva" : "alterações não salvas"}{" "}
          — vale a configuração atual até salvar.
        </p>
      )}

      <div className="mt-3 flex gap-2">
        {dirty && (
          <button
            type="button"
            onClick={() => {
              dirtyRef.current = false;
              setConfig(saved);
            }}
            className="h-11 rounded-xl border border-border px-4 text-sm font-black"
          >
            Descartar
          </button>
        )}
        <button
          type="button"
          onClick={handleSaveClick}
          disabled={saving || !dirty}
          className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary text-sm font-black text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <>
              <KeyRound className="h-4 w-4" />
              Salvar configuração do gerente
            </>
          )}
        </button>
      </div>

      {gateOpen && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          requiredRole="gerente"
          title="Gerente: salvar configuração de PIN"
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
