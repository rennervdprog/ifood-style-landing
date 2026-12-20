import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/utils";
import { parseBRL } from "@/hooks/useBRLInput";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { pdvErrorMessage } from "@/lib/pdvError";
import { logPdvAuditEvent } from "@/pages/pdv/auditLog";
import {
  DRAWER_LIMIT_SETTINGS_KEY,
  parseDrawerLimit,
} from "@/pages/pdv/state/pdvDrawerLimit";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";

interface Props {
  storeId: string;
  /** stores.settings atual (pode vir null). */
  storeSettings: Record<string, any> | null;
}

/** Valor sugerido quando o teto está desligado — sugestão, não estado. */
const SUGGESTED_LIMIT = 300;

/**
 * Teto de gaveta (aba Configurações do PDV) — item 7 + clareza do
 * item 6 do reteste (19/12/2026).
 *
 * Mora em `stores.settings.pdv_drawer_limit`. O estado SALVO aparece
 * numa faixa própria, separado do formulário: desligado é desligado,
 * e o R$ 300 pré-preenchido é só sugestão (antes lia como se já
 * estivesse valendo). Editar pede PIN de gerente quando a loja tem
 * gerente cadastrado; sem gerente, quem está na conta da loja (dono)
 * salva direto — mesmo bootstrap do cadastro do primeiro operador.
 * Desligar = gravar null (volta ao comportamento sem alerta).
 *
 * A gravação vai pela RPC `pdv_set_drawer_limit` (PIN reverificado no
 * servidor + evento na Auditoria). Enquanto a migration
 * 20261219190000 não é aplicada, a RPC não existe: salva pelo caminho
 * direto antigo e avisa que foi assim. Se não der para confirmar os
 * gerentes da loja, NÃO salva (fail-closed — antes o erro de listagem
 * liberava a gravação sem PIN em silêncio).
 */
export function PdvDrawerLimitCard({ storeId, storeSettings }: Props) {
  const queryClient = useQueryClient();
  const savedLimit = parseDrawerLimit(storeSettings);
  const [enabled, setEnabled] = useState<boolean>(savedLimit !== null);
  const [value, setValue] = useState<string>(
    savedLimit !== null
      ? String(savedLimit).replace(".", ",")
      : String(SUGGESTED_LIMIT),
  );
  const [saving, setSaving] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const dirtyRef = useRef(false);

  // Ressincroniza com o estado salvo quando ele muda por fora (outra
  // tela/aba), sem atropelar uma edição em andamento.
  useEffect(() => {
    if (dirtyRef.current) return;
    setEnabled(savedLimit !== null);
    setValue(
      savedLimit !== null
        ? String(savedLimit).replace(".", ",")
        : String(SUGGESTED_LIMIT),
    );
  }, [savedLimit]);

  const pendingLimit = (): number | null | undefined => {
    if (!enabled) return null;
    const v = parseBRL(value);
    if (!Number.isFinite(v) || v <= 0) return undefined;
    return v;
  };
  const pending = pendingLimit();
  const dirty = pending === undefined || pending !== savedLimit;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["pdv-store"] });
    queryClient.invalidateQueries({ queryKey: ["pdv-store-full", storeId] });
  };

  const describeLimit = (limit: number | null) =>
    limit === null ? "desligado" : formatBRL(limit);

  const saveDirectFallback = async (limit: number | null) => {
    // Caminho antigo (pré-migration): lê o settings fresco e mescla só
    // a nossa chave — salvar por cima do objeto velho apagaria config
    // gravada em outra tela.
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
  };

  const save = async (mgr?: { id: string; name: string }, managerPin?: string) => {
    const limit = pendingLimit();
    if (limit === undefined) {
      toast.error("Informe um teto maior que zero, ou desligue o alerta.");
      return;
    }
    setSaving(true);
    try {
      const { error } = await supabase.rpc("pdv_set_drawer_limit" as any, {
        _store_id: storeId,
        _limit: limit,
        _manager_pin: managerPin ?? null,
      } as any);
      if (error) {
        if (!isMissingRpcError(error)) throw error;
        await saveDirectFallback(limit);
        void logPdvAuditEvent({
          storeId,
          eventType: "teto_gaveta_alterado",
          authorizedById: mgr?.id ?? null,
          authorizedByName: mgr?.name ?? null,
          amount: limit,
          detail: `Teto de gaveta: ${describeLimit(savedLimit)} → ${describeLimit(limit)}`,
        });
        invalidate();
        dirtyRef.current = false;
        toast.warning(
          limit === null
            ? "Teto de gaveta desligado. (Salvo pelo caminho antigo: a trava do servidor entra com a atualização do banco.)"
            : `Teto de gaveta salvo: ${formatBRL(limit)}. (Salvo pelo caminho antigo: a trava do servidor entra com a atualização do banco.)`,
        );
        return;
      }
      invalidate();
      dirtyRef.current = false;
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
    // Falha ao listar = não salva (fail-closed), nunca libera no escuro.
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

  const markDirty = () => {
    dirtyRef.current = true;
  };

  return (
    <div className="mb-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center gap-2">
        <Archive className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-black">Teto de gaveta</h3>
      </div>

      {/* Estado SALVO, separado do formulário (item 6 do reteste). */}
      <p className="mt-2 rounded-xl bg-muted/50 px-3 py-2 text-xs font-bold leading-relaxed text-foreground">
        {savedLimit === null
          ? "Estado atual: DESLIGADO — sem alerta de gaveta cheia. Ligar abaixo só vale depois de salvar."
          : `Estado atual: LIGADO em ${formatBRL(savedLimit)} — alerta acima de ${formatBRL(savedLimit)}; dinheiro bloqueia acima de ${formatBRL(savedLimit * 2)} até sangria ou liberação do gerente; Pix e cartão continuam.`}
      </p>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
        {savedLimit === null
          ? `Quer ser avisado quando a gaveta encher? Ele nasce desligado e a gente não liga por você. Sugestão para começar: ${formatBRL(SUGGESTED_LIMIT)} — passou disso, o caixa avisa para fazer sangria; passando do dobro (${formatBRL(SUGGESTED_LIMIT * 2)}), a venda em dinheiro bloqueia até sangria ou liberação do gerente. Pix manual e cartão manual continuam.`
          : "Quando o dinheiro da gaveta passar do teto, o caixa avisa para fazer sangria. Passando do dobro do teto, a venda em dinheiro bloqueia até sangria ou liberação do gerente — Pix manual e cartão manual continuam."}
      </p>

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={() => { markDirty(); setEnabled(true); }}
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
          onClick={() => { markDirty(); setEnabled(false); }}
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
                onClick={() => { markDirty(); setValue(String(preset)); }}
                className="h-11 flex-1 rounded-xl border border-border bg-card text-sm font-black text-foreground transition-colors hover:border-primary"
              >
                {formatBRL(preset)}
              </button>
            ))}
          </div>
          <label className="mt-3 block text-xs font-bold text-muted-foreground">
            Teto (R$)
            {savedLimit === null && (
              <span className="font-semibold">
                {" "}— {formatBRL(SUGGESTED_LIMIT)} é só uma sugestão, ainda não está valendo
              </span>
            )}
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
              onChange={(e) => { markDirty(); setValue(e.target.value.replace(/[^0-9.,]/g, "")); }}
              className="w-full rounded-xl border border-border/50 bg-muted/40 py-3 pl-9 pr-3 text-center text-xl font-black focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
        </>
      )}

      {dirty && (
        <p className="mt-2 text-xs font-bold text-primary">
          Alteração não salva — vale o estado atual acima até salvar com o
          PIN do gerente.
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
          onLogin={(mgr, pin) => {
            setGateOpen(false);
            void save(mgr, pin);
          }}
        />
      )}
    </div>
  );
}
