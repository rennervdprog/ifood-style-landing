import { useCallback, useEffect, useState } from "react";

export interface PdvOperator {
  id: string;
  name: string;
  loggedAt: number;
  /**
   * Perfil devolvido pela verificação de PIN no servidor
   * (`pdv_verify_operator_pin` retorna `role`). Sessões salvas antes
   * de 19/12/2026 não têm o campo: a matriz de permissão trata a
   * ausência como "sem operador" (fail-closed no backoffice) até o
   * operador selecionar de novo com PIN.
   */
  role?: "operador" | "gerente" | "garcom";
}

const key = (storeId?: string | null) => `pdv:operator:${storeId ?? "none"}`;

/**
 * Sessão do operador expira após 8 horas (Fase 3).
 * Ao expirar, o próximo acesso exige novo login com PIN.
 */
export const PDV_OPERATOR_SESSION_TTL_MS = 8 * 60 * 60 * 1000;

/** Evento disparado quando o operador muda — sincroniza as instâncias do hook. */
const OPERATOR_CHANGED_EVENT = "pdv-operator-changed";

function readStoredOperator(storeId?: string | null): PdvOperator | null {
  if (!storeId) return null;
  try {
    const raw = localStorage.getItem(key(storeId));
    if (!raw) return null;
    const op = JSON.parse(raw) as PdvOperator;
    // Garçom não opera o caixa: sessão dele é só no modo garçom.
    if (op.role === "garcom") {
      localStorage.removeItem(key(storeId));
      return null;
    }
    // Fase 3: expira a sessão após 8 horas do login.
    if (!op.loggedAt || Date.now() - op.loggedAt > PDV_OPERATOR_SESSION_TTL_MS) {
      localStorage.removeItem(key(storeId));
      return null;
    }
    return op;
  } catch { return null; }
}

/**
 * Persistência simples do operador ativo no PDV (por loja).
 * Guardamos apenas id + nome + timestamp. O PIN nunca é armazenado.
 * A sessão expira após 8h ou quando o caixa é fechado (PdvPage limpa
 * o operador em handleFecharCaixa).
 *
 * Cada tela usa sua própria instância deste hook (abertura, página do
 * caixa, etc.). Para o login feito numa tela aparecer nas outras SEM
 * recarregar a página, setOperator avisa as demais instâncias com um
 * evento — antes, a página principal só lia o operador na montagem e o
 * topo continuava mostrando o nome da conta mesmo após o login com PIN.
 */
/** Quando a sessao do operador expira (para a UI mostrar o horario). */
export function pdvOperatorExpiresAt(op: PdvOperator | null): number | null {
  return op?.loggedAt ? op.loggedAt + PDV_OPERATOR_SESSION_TTL_MS : null;
}

export function usePdvOperator(storeId?: string | null) {
  // Item 6: leitura sincrona na montagem — voltar de Produtos para o
  // PDV nao pode piscar "sem operador" (parecia que a autenticacao se
  // perdia ao navegar). A sessao vive no localStorage por loja e so
  // acaba no fechamento do caixa ou apos 8h do login.
  const [operator, setOperatorState] = useState<PdvOperator | null>(
    () => readStoredOperator(storeId),
  );

  useEffect(() => {
    if (!storeId) { setOperatorState(null); return; }
    const reread = () => setOperatorState(readStoredOperator(storeId));
    reread();
    window.addEventListener(OPERATOR_CHANGED_EVENT, reread);
    window.addEventListener("storage", reread);
    // Expiracao clara: ao voltar para a aba/janela, reler e derrubar a
    // sessao vencida na hora, em vez de seguir vendendo com ela.
    window.addEventListener("focus", reread);
    document.addEventListener("visibilitychange", reread);
    // E no instante exato do vencimento, mesmo sem navegar.
    const current = readStoredOperator(storeId);
    const expiresAt = pdvOperatorExpiresAt(current);
    const timer = expiresAt
      ? window.setTimeout(reread, Math.max(0, expiresAt - Date.now()) + 50)
      : undefined;
    return () => {
      window.removeEventListener(OPERATOR_CHANGED_EVENT, reread);
      window.removeEventListener("storage", reread);
      window.removeEventListener("focus", reread);
      document.removeEventListener("visibilitychange", reread);
      if (timer) window.clearTimeout(timer);
    };
  }, [storeId]);

  const setOperator = useCallback((op: PdvOperator | null) => {
    if (!storeId) return;
    if (op) localStorage.setItem(key(storeId), JSON.stringify(op));
    else localStorage.removeItem(key(storeId));
    setOperatorState(op);
    // Avisa as outras instâncias do hook (outras telas/componentes).
    try { window.dispatchEvent(new Event(OPERATOR_CHANGED_EVENT)); } catch {}
  }, [storeId]);

  return { operator, setOperator };
}
