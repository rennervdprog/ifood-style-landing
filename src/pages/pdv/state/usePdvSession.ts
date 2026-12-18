import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { formatBRL } from "@/lib/utils";
import type { PdvScreen, PdvSession } from "../types";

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
    async (openingAmount: number, operatorId?: string | null) => {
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
        const { data, error } = await supabase
          .from("pdv_sessions" as any)
          .insert({
            store_id: storeId,
            opened_by: userId,
            // Fase 2: registra qual operador (PIN) abriu o caixa.
            opened_by_operator_id: operatorId || null,
            opening_amount: openingAmount,
            status: "open",
          })
          .select()
          .single();
        if (error) {
          // 23505 = unique_violation → outra aba/dispositivo abriu caixa antes.
          if ((error as any).code === "23505") {
            const { data: existingOpen } = await supabase
              .from("pdv_sessions" as any)
              .select("*")
              .eq("store_id", storeId)
              .eq("status", "open")
              .maybeSingle();
            if (existingOpen) {
              toast.error("Já existe um caixa aberto para esta loja.");
              setCurrentSession(existingOpen as any as PdvSession);
              writeCachedSession(storeId, existingOpen as any as PdvSession);
              setScreen("venda");
              return false;
            }
          }
          throw error;
        }
        setCurrentSession(data as any as PdvSession);
        writeCachedSession(storeId, data as any as PdvSession);
        setScreen("venda");
        toast.success(`Caixa aberto! Troco inicial: ${formatBRL(openingAmount)}`);
        return true;
      } catch (e: any) {
        toast.error(e.message || "Erro ao abrir caixa.");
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
      expectedAmount: number;
      blindClose: boolean;
      denominationCounts: Record<string, number>;
      managerPin: string;
    }) => {
      if (!currentSession || !storeId) return false;
      const { countedAmount, expectedAmount, blindClose, denominationCounts, managerPin } = args;
      if (!managerPin) {
        toast.error("PIN de gerente é obrigatório para fechar o caixa.");
        return false;
      }
      setLoading(true);
      try {
        const { data, error } = await supabase.rpc("pdv_close_session" as any, {
          _session_id: currentSession.id,
          _store_id: storeId,
          _pin: managerPin,
          _counted_amount: countedAmount,
          _expected_amount: expectedAmount,
          _closing_method: blindClose ? "blind" : "open",
          _denomination_count:
            Object.keys(denominationCounts).length > 0 ? denominationCounts : null,
        } as any);
        if (error) throw error;
        const r = data as any;
        if (!r?.ok) {
          if (r?.error === "session_already_closed") {
            toast.error("Este caixa já foi fechado.");
            // Estado local defasado: ressincroniza com o servidor.
            await checkSession();
          } else if (r?.error === "pin_locked") {
            toast.error(`PIN bloqueado por ${Math.max(1, Math.ceil((r?.retry_after_seconds ?? 900) / 60))} minuto(s) após tentativas erradas. Tente novamente depois.`);
          } else if (r?.error === "pin_mismatch" || r?.error === "not_manager") {
            toast.error("PIN de gerente incorreto.");
          } else if (r?.error === "session_not_found") {
            toast.error("Sessão de caixa não encontrada.");
          } else {
            toast.error("Erro ao fechar caixa.");
          }
          return false;
        }
        toast.success("Caixa fechado.");
        if (storeId) writeCachedSession(storeId, null);
        setCurrentSession(null);
        setScreen("abertura");
        return true;
      } catch (e: any) {
        toast.error(e.message || "Erro ao fechar caixa.");
        return false;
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