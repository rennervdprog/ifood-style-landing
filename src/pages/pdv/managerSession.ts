import { useCallback, useEffect, useState } from "react";

// Item 6 (atrito de PIN, 19/12/2026) — sessão curta de gerente.
//
// Antes: cada área do backoffice tinha a própria liberação de 5 min
// (chave por área), então autorizar Financeiro e abrir Relatórios
// segundos depois pedia o PIN de novo; Operadores e Auditoria nem
// guardavam liberação — remontar a aba pedia PIN outra vez.
//
// Agora: autorizar UMA área abre uma sessão de gerente da LOJA, curta
// e configurável (2/5/10/15 min, padrão 5), que cobre a NAVEGAÇÃO
// pelo backoffice inteiro. A sessão:
// - vive só no sessionStorage (fechar a aba encerra);
// - vale só para o operador que estava ativo no desbloqueio — trocar
//   de operador invalida (o próximo operador não herda a liberação);
// - mostra a expiração na tela (PdvManagerSessionBanner) e tem botão
//   "Bloquear agora";
// - NÃO guarda PIN nenhum: só quem autorizou e até quando.
//
// O que a sessão COBRE (sem repetir PIN dentro da janela):
// - abrir/navegar nas áreas do backoffice: Turnos, Estoque,
//   Relatórios, Financeiro, Operadores, Auditoria, Meu Plano,
//   Configurações e Produtos;
// - abrir o formulário de operador (criar/editar/trocar PIN) — o PIN
//   que abriu a sessão é o "PIN antes de abrir" do item 2.
//
// O que a sessão NÃO cobre (continua pedindo PIN na hora, como antes):
// - salvar criação/edição/exclusão (desativar) de operador, trocar
//   função e trocar PIN (item 2: PIN ao salvar, com auditoria);
// - sangria e suprimento (qualquer valor);
// - desconto acima do limite do operador;
// - fechar o caixa (e fechar com diferença, com justificativa);
// - remover item, limpar/cancelar venda;
// - liberar venda em dinheiro acima do teto de gaveta;
// - criar produto por peso na venda;
// - alterar limite de desconto e teto de gaveta.
// Essas ações nunca consultam esta sessão: cada uma mantém o próprio
// diálogo de PIN e a reverificação no servidor quando ela existe.

export const MANAGER_SESSION_TTL_OPTIONS_MIN = [2, 5, 10, 15] as const;
export const MANAGER_SESSION_DEFAULT_TTL_MIN = 5;

export interface ManagerSession {
  /** Operador ativo no desbloqueio (null = ninguém selecionado). */
  operatorId: string | null;
  authorizedById: string;
  authorizedByName: string;
  authorizedAt: number;
  until: number;
  ttlMinutes: number;
}

const SESSION_EVENT = "pdv-manager-session-changed";
const sessionKey = (storeId: string) => `pdv:manager-session:${storeId}`;
const ttlKey = (storeId: string) => `pdv:manager-session-ttl-min:${storeId}`;

/** Tempo da sessão configurado para a loja (padrão 5 min). */
export function getManagerSessionTtlMinutes(storeId: string): number {
  try {
    const raw = Number(localStorage.getItem(ttlKey(storeId)));
    return (MANAGER_SESSION_TTL_OPTIONS_MIN as readonly number[]).includes(raw)
      ? raw
      : MANAGER_SESSION_DEFAULT_TTL_MIN;
  } catch {
    return MANAGER_SESSION_DEFAULT_TTL_MIN;
  }
}

export function setManagerSessionTtlMinutes(storeId: string, minutes: number): void {
  if (!(MANAGER_SESSION_TTL_OPTIONS_MIN as readonly number[]).includes(minutes)) return;
  try {
    localStorage.setItem(ttlKey(storeId), String(minutes));
  } catch {}
  // Se há sessão viva, o novo tempo vale a partir da autorização
  // original — encurtar pode expirar na hora (fail-closed).
  const current = readManagerSession(storeId);
  if (current) {
    writeManagerSession(storeId, {
      ...current,
      ttlMinutes: minutes,
      until: current.authorizedAt + minutes * 60 * 1000,
    });
  } else {
    notify();
  }
}

export function readManagerSession(storeId: string): ManagerSession | null {
  try {
    const raw = sessionStorage.getItem(sessionKey(storeId));
    if (!raw) return null;
    const s = JSON.parse(raw) as ManagerSession;
    if (!s || typeof s.until !== "number" || !s.authorizedById) return null;
    return s;
  } catch {
    return null;
  }
}

function writeManagerSession(storeId: string, session: ManagerSession | null): void {
  try {
    if (session) sessionStorage.setItem(sessionKey(storeId), JSON.stringify(session));
    else sessionStorage.removeItem(sessionKey(storeId));
  } catch {}
  notify();
}

function notify(): void {
  try {
    window.dispatchEvent(new Event(SESSION_EVENT));
  } catch {}
}

/** Abre (ou renova) a sessão após um PIN de gerente válido. */
export function startManagerSession(
  storeId: string,
  operatorId: string | null,
  manager: { id: string; name: string },
  now: number = Date.now(),
): ManagerSession {
  const ttlMinutes = getManagerSessionTtlMinutes(storeId);
  const session: ManagerSession = {
    operatorId: operatorId ?? null,
    authorizedById: manager.id,
    authorizedByName: manager.name,
    authorizedAt: now,
    until: now + ttlMinutes * 60 * 1000,
    ttlMinutes,
  };
  writeManagerSession(storeId, session);
  return session;
}

/** "Bloquear agora": encerra a sessão na hora, em todas as áreas. */
export function lockManagerSession(storeId: string): void {
  writeManagerSession(storeId, null);
}

export function isManagerSessionValid(
  session: ManagerSession | null | undefined,
  operatorId: string | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!session) return false;
  if ((session.operatorId ?? null) !== (operatorId ?? null)) return false;
  return session.until > now;
}

export function managerSessionRemainingMs(
  session: ManagerSession | null | undefined,
  now: number = Date.now(),
): number {
  if (!session) return 0;
  return Math.max(0, session.until - now);
}

/** "4:32" para a contagem regressiva da expiração. */
export function formatManagerSessionRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Sessão viva da loja para o operador ativo. Sincroniza entre áreas
 * (evento próprio + storage) e derruba sozinha ao expirar, sem
 * precisar navegar ou remontar a aba.
 */
export function useManagerSession(storeId: string, operatorId: string | null) {
  const [session, setSession] = useState<ManagerSession | null>(() =>
    readManagerSession(storeId),
  );
  const [, setTick] = useState(0);

  useEffect(() => {
    const reread = () => setSession(readManagerSession(storeId));
    reread();
    window.addEventListener(SESSION_EVENT, reread);
    window.addEventListener("storage", reread);
    window.addEventListener("focus", reread);
    return () => {
      window.removeEventListener(SESSION_EVENT, reread);
      window.removeEventListener("storage", reread);
      window.removeEventListener("focus", reread);
    };
  }, [storeId]);

  const valid = isManagerSessionValid(session, operatorId);

  // No instante da expiração, re-renderiza para a área voltar a pedir PIN.
  useEffect(() => {
    if (!valid || !session) return;
    const ms = session.until - Date.now();
    if (ms <= 0) return;
    const t = setTimeout(() => setTick((v) => v + 1), ms + 50);
    return () => clearTimeout(t);
  }, [valid, session]);

  const start = useCallback(
    (manager: { id: string; name: string }) =>
      startManagerSession(storeId, operatorId, manager),
    [storeId, operatorId],
  );
  const lock = useCallback(() => lockManagerSession(storeId), [storeId]);
  const setTtlMinutes = useCallback(
    (minutes: number) => setManagerSessionTtlMinutes(storeId, minutes),
    [storeId],
  );

  return {
    session: valid ? session : null,
    valid,
    ttlMinutes: session?.ttlMinutes ?? getManagerSessionTtlMinutes(storeId),
    start,
    lock,
    setTtlMinutes,
  };
}
