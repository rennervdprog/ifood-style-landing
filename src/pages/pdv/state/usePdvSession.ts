import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { formatBRL } from "@/lib/utils";
import type { PdvScreen, PdvSession } from "../types";
import { pdvErrorMessage } from "@/lib/pdvError";
import { logPdvAuditEvent } from "@/pages/pdv/auditLog";
import {
  withPdvTimeout,
  isPdvTimeoutOrNetworkError,
} from "@/pages/pdv/state/usePdvTables";

// Cache local da sessão aberta, para que o PDV suba offline após reload.
const SESSION_CACHE_KEY = (storeId: string) => `pdv_open_session_v1:${storeId}`;
function readCachedSession(storeId?: string): PdvSession | null {
  if (!storeId) return null;
  try {
    const raw = localStorage.getItem(SESSION_CACHE_KEY(storeId));
    return raw ? (JSON.parse(raw) as PdvSession) : null;
  } catch { return null; }
}
function writeCachedSession(storeId: string, session: PdvSession | null) {
  try {
    if (session) localStorage.setItem(SESSION_CACHE_KEY(storeId), JSON.stringify(session));
    else localStorage.removeItem(SESSION_CACHE_KEY(storeId));
  } catch {}
}

/**
 * Estado da sessão de caixa do PDV.
 *
 * Centraliza:
 *  - tela atual (`loading` → `abertura` | `venda` | `fechamento`)
 *  - sessão aberta (`currentSession`)
 *  - abertura de caixa
 *  - fechamento de caixa (commit no banco + reset)
 *
 * Não cuida de carrinho nem de venda — só do ciclo de vida do turno.
 */
export function usePdvSession(params: {
  storeId: string | undefined;
  userId: string | undefined;
}) {
  const { storeId, userId } = params;

  const [screen, setScreen] = useState<PdvScreen>("loading");
  const [currentSession, setCurrentSession] = useState<PdvSession | null>(null);
  const [loading, setLoading] = useState(false);

  // ── Carrega sessão aberta da loja ──
  const checkSession = useCallback(async () => {
    if (!storeId) return;
    // 1) Fallback imediato ao cache — evita spinner infinito offline.
    const cached = readCachedSession(storeId);
    if (cached) {
      setCurrentSession(cached);
      setScreen("venda");
    } else if (!navigator.onLine) {
      setScreen("abertura");
      return;
    }
    try {
    const { data } = await supabase
      .from("pdv_sessions" as any)
      .select("*")
      .eq("store_id", storeId)
      .eq("status", "open")
      .order("opened_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data) {
      setCurrentSession(data as any as PdvSession);
        writeCachedSession(storeId, data as any as PdvSession);
      setScreen("venda");
      } else {
        writeCachedSession(storeId, null);
        if (!cached) setScreen("abertura");
        else {
          // servidor diz que não há sessão aberta → limpa cache stale
          setCurrentSession(null);
          setScreen("abertura");
        }
      }
    } catch {
      // Offline/erro: mantém o que já resolvemos acima.
      if (!cached) setScreen("abertura");
    }
  }, [storeId]);

  useEffect(() => {
    if (storeId) checkSession();
  }, [storeId, checkSession]);

  // ── Abre caixa ──
  const openSession = useCallback(
    async (
      openingAmount: number,
      operatorId?: string | null,
      auth?: {
        managerPin: string;
        manager: { id: string; name: string };
        operatorName?: string | null;
      } | null,
    ) => {
      if (!storeId || !userId) return false;
      setLoading(true);
      try {
        // Bug P1 corrigido: antes do INSERT, checa se já não existe uma
        // sessão aberta (evita dois caixas abertos em tabs distintas).
        const { data: existing } = await supabase
          .from("pdv_sessions" as any)
          .select("*")
          .eq("store_id", storeId)
          .eq("status", "open")
          .maybeSingle();
        if (existing) {
          const s = existing as any;
          toast.error("Já existe um caixa aberto para esta loja.");
          setCurrentSession(s as any as PdvSession);
          writeCachedSession(storeId, s as any as PdvSession);
          setScreen("venda");
          return false;
        }
        // Bloco 2 (E2E 18/12): abertura só pela RPC pdv_open_session —
        // insert direto em pdv_sessions está fechado no banco (fundo
        // negativo e operador de outra loja passavam pelo insert).
        // Item 3 (reteste 22h): troco muito alto / muito acima do
        // último fechamento leva o PIN do gerente, que o servidor
        // reverifica (migration 20261219235000) e grava a abertura
        // na Auditoria com valor, operador e autorizador. Enquanto a
        // migration não é aplicada, a RPC antiga não conhece
        // _manager_pin: repete sem ele (nada foi executado) e a
        // abertura autorizada é registrada aqui via pdv_log_audit_event.
        let usedLegacyOpen = false;
        // Sem autorização (abertura normal), a chamada é a de sempre:
        // 1 RPC, sem custo extra antes ou depois da migration.
        let { data: rpcRes, error } = await supabase.rpc(
          "pdv_open_session" as any,
          {
            _store_id: storeId,
            _opening_amount: openingAmount,
            _operator_id: operatorId || null,
            ...(auth ? { _manager_pin: auth.managerPin } : {}),
          } as any,
        );
        if (
          error &&
          /could not find the function|function .* does not exist|PGRST202/i.test(
            String((error as any)?.message || ""),
          )
        ) {
          usedLegacyOpen = true;
          ({ data: rpcRes, error } = await supabase.rpc(
            "pdv_open_session" as any,
            {
              _store_id: storeId,
              _opening_amount: openingAmount,
              _operator_id: operatorId || null,
            } as any,
          ));
        }
        if (error) throw error;
        const r = rpcRes as any;
        if (!r?.ok) {
          if (r?.error === "session_already_open" && r?.session) {
            toast.error("Já existe um caixa aberto para esta loja.");
            setCurrentSession(r.session as PdvSession);
            writeCachedSession(storeId, r.session as PdvSession);
            setScreen("venda");
            return false;
          }
          if (r?.error === "opening_manager_pin_required") {
            toast.error(
              "Troco inicial muito alto: um gerente precisa autorizar a abertura com o PIN.",
            );
            return false;
          }
          if (r?.error === "trial_expired") {
            toast.error(
              "Período de teste encerrado. Assine um plano para abrir o caixa.",
            );
            return false;
          }
          throw new Error("Erro ao abrir caixa.");
        }
        const data = r.session;
        if (usedLegacyOpen && auth) {
          void logPdvAuditEvent({
            storeId,
            eventType: "abrir_caixa",
            operatorId: operatorId ?? null,
            operatorName: auth.operatorName ?? null,
            authorizedById: auth.manager.id,
            authorizedByName: auth.manager.name,
            amount: openingAmount,
            detail: `Abertura de caixa autorizada pelo gerente · troco inicial ${formatBRL(openingAmount)}`,
            referenceId: (data as any)?.id ?? null,
            sessionId: (data as any)?.id ?? null,
          });
        }
        setCurrentSession(data as any as PdvSession);
        writeCachedSession(storeId, data as any as PdvSession);
        setScreen("venda");
        toast.success(`Caixa aberto! Troco inicial: ${formatBRL(openingAmount)}`);
        return true;
      } catch (e: any) {
        toast.error(pdvErrorMessage(e, "Erro ao abrir caixa."));
        return false;
      } finally {
        setLoading(false);
      }
    },
    [storeId, userId],
  );

  // ── Fecha caixa ──
  // A3: o fechamento passa pela RPC pdv_close_session — o PIN de gerente
  // é verificado NO SERVIDOR, na mesma transação, e a sessão só fecha se
  // ainda estiver aberta. Re-fechar é recusado sem reescrever os valores.
  const closeSession = useCallback(
    async (args: {
      countedAmount: number;
      blindClose: boolean;
      denominationCounts: Record<string, number>;
      managerPin: string;
      /** Item 3: justificativa escrita da divergência (diferença ≠ 0). */
      justification?: string;
      /** Gerente que autorizou (auditoria do fechamento divergente). */
      manager?: { id: string; name: string } | null;
      /** Operador do turno (auditoria do fechamento divergente). */
      operator?: { id: string; name: string } | null;
      /** Nome de quem executa sem operador selecionado. */
      operatorName?: string | null;
      /** Destino da divergência (obrigatório se diferença ≠ 0). */
      disposition?: "quebra_caixa" | "proximo_turno" | null;
    }) => {
      if (!currentSession || !storeId) return { ok: false, error: "session_not_found" };
      const {
        countedAmount, blindClose, denominationCounts, managerPin,
        justification, manager, operator, operatorName, disposition,
      } = args;
      const closingJustification = justification?.trim() || null;
      // PIN só é exigido com divergência + interruptor
      // "fechar_com_diferenca" ligado; quem decide é o servidor
      // (pdv_close_session). Bloquear aqui sem PIN impedia fechar
      // com o interruptor desligado e até sem divergência.
      setLoading(true);
      try {
        const baseArgs = {
          _session_id: currentSession.id,
          _store_id: storeId,
          _pin: managerPin,
          _counted_amount: countedAmount,
          // Bloco 4 M2: o esperado é recalculado no servidor
          // (abertura + dinheiro + suprimentos - sangrias); o front
          // não declara mais expected_amount.
          _closing_method: blindClose ? "blind" : "open",
          _denomination_count:
            Object.keys(denominationCounts).length > 0 ? denominationCounts : null,
        };
        // Item 3: a justificativa vai para o servidor, que recusa
        // fechar com diferença ≠ R$ 0,00 sem ela e grava na Auditoria
        // (migration 20261219220000). Enquanto ela não é aplicada, a
        // RPC antiga não conhece _justification: nesse caso (função
        // não encontrada, nada foi executado) repete sem o parâmetro e
        // a justificativa é registrada aqui via pdv_log_audit_event.
        let usedLegacyClose = false;
        let { data, error } = await withPdvTimeout(
          supabase.rpc("pdv_close_session" as any, {
            ...baseArgs,
            _justification: closingJustification,
            _disposition: disposition ?? null,
            _operator_id: operator?.id ?? null,
            _operator_name: operator?.name ?? operatorName ?? "Dono da loja",
          } as any),
          "o fechamento do caixa",
        );
        if (
          error &&
          !disposition &&
          closingJustification &&
          (error.code === "PGRST202" ||
            /could not find the function/i.test(error.message || ""))
        ) {
          usedLegacyClose = true;
          ({ data, error } = await supabase.rpc(
            "pdv_close_session" as any,
            baseArgs as any,
          ));
        }
        if (error) throw error;
        const r = data as any;
        if (!r?.ok) {
          if (r?.error === "session_already_closed") {
            toast.error("Este caixa já foi fechado.");
            // Estado local defasado: ressincroniza com o servidor.
            await checkSession();
          } else if (r?.error === "pin_locked") {
            toast.error(`PIN bloqueado por ${Math.max(1, Math.ceil((r?.retry_after_seconds ?? 900) / 60))} minuto(s) após tentativas erradas. Tente novamente depois.`);
          } else if (r?.error === "pin_required") {
            // Configuração da tela divergiu do servidor: o erro volta
            // estruturado para a tela mostrar o campo de PIN ali mesmo,
            // nunca fechar o modal em silêncio (pós-teste PR 3).
            toast.error("A configuração da loja pede PIN do gerente para fechar com diferença.");
          } else if (r?.error === "pin_mismatch" || r?.error === "not_manager") {
            void logPdvAuditEvent({
              storeId,
              eventType: "pin_recusado",
              operatorId: operator?.id ?? null,
              operatorName: operator?.name ?? null,
              reason: r.error,
              detail: "PIN recusado (fechamento de caixa com diferença)",
              referenceId: currentSession.id,
              sessionId: currentSession.id,
            });
            toast.error("PIN de gerente incorreto.");
          } else if (r?.error === "disposition_required") {
            toast.error(
              "Diferença no caixa: escolha o destino (quebra de caixa ou pendência para o próximo turno).",
            );
          } else if (r?.error === "operator_required") {
            toast.error("Operador do terminal inválido para fechar o caixa.");
          } else if (r?.error === "justification_required") {
            toast.error(
              "Diferença no caixa: escreva a justificativa para o gerente autorizar o fechamento.",
            );
          } else if (r?.error === "session_not_found") {
            toast.error("Sessão de caixa não encontrada.");
          } else {
            toast.error("Erro ao fechar caixa.");
          }
          return { ok: false, error: r?.error || "close_failed" };
        }
        // Fechamento divergente pelo caminho antigo (sem a migration
        // da justificativa): registra justificativa + autorizador na
        // Auditoria. Com a migration aplicada, quem grava é o servidor
        // na mesma transação — aqui não duplica.
        if (usedLegacyClose && closingJustification) {
          const diff = Number(r?.closing_difference) || 0;
          void logPdvAuditEvent({
            storeId,
            eventType: "fechar_caixa",
            operatorId: operator?.id ?? null,
            operatorName: operator?.name ?? null,
            authorizedById: manager?.id ?? null,
            authorizedByName: manager?.name ?? null,
            amount: Math.abs(diff),
            reason: closingJustification,
            detail: `Fechamento com divergência de ${diff < 0 ? "−" : "+"}${formatBRL(Math.abs(diff))} · contado ${formatBRL(countedAmount)} · justificativa: ${closingJustification}`,
            referenceId: currentSession.id,
            sessionId: currentSession.id,
          });
        }
        toast.success("Caixa fechado.");
        if (storeId) writeCachedSession(storeId, null);
        setCurrentSession(null);
        setScreen("abertura");
        return r;
      } catch (e: any) {
        // Timeout/sem conexão: confere se o turno fechou no
        // servidor antes de pedir qualquer coisa — sem reload e
        // sem fechar duas vezes (re-fechar é recusado no servidor).
        if (isPdvTimeoutOrNetworkError(e)) {
          try {
            const { data: fresh } = await supabase
              .from("pdv_sessions" as any)
              .select("id,status,closed_at")
              .eq("id", currentSession.id)
              .maybeSingle();
            if ((fresh as any)?.status === "closed") {
              toast.success("Caixa fechado.");
              writeCachedSession(storeId, null);
              setCurrentSession(null);
              setScreen("abertura");
              return { ok: true, recovered: true };
            }
          } catch { /* segue para o aviso recuperável */ }
          toast.error(
            "Fechamento não confirmado (conexão lenta). O turno " +
            "continua aberto: toque em fechar de novo, sem recarregar.",
          );
          return { ok: false, error: "close_unconfirmed" };
        }
        toast.error(pdvErrorMessage(e, "Erro ao fechar caixa."));
        return { ok: false, error: "close_failed", message: pdvErrorMessage(e, "Erro ao fechar caixa.") };
      } finally {
        setLoading(false);
      }
    },
    [currentSession, storeId, checkSession],
  );

  return {
    screen,
    setScreen,
    currentSession,
    setCurrentSession,
    loading,
    checkSession,
    openSession,
    closeSession,
  };
}