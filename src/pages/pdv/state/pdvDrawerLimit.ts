// Item 7 (19/12/2026) — teto de gaveta e alerta de sangria.
//
// Regra (definida pelo Renner):
// - A loja configura um teto de gaveta em R$ (ex.: 300/500) ou desliga.
//   A config mora em `stores.settings.pdv_drawer_limit` (jsonb que já
//   existe — mesmo padrão de `pdv_sangria_manager_limit`), então NÃO
//   precisa de migration para a config valer.
// - Gaveta (esperado em gaveta do turno: abertura + vendas em dinheiro
//   − sangrias + suprimentos, a mesma conta do fechamento) acima do
//   teto: alerta claro "Gaveta acima do limite, faça sangria". O
//   operador continua vendendo; a sangria nesse estado pede PIN de
//   gerente + motivo e fica na Auditoria (movimento autorizado).
// - Gaveta acima de 2× o teto: nova venda EM DINHEIRO bloqueada até
//   sangria baixar a gaveta ou o gerente liberar com PIN. Pix/cartão
//   continua vendendo normal.
// - A liberação do gerente vale até a próxima sangria do turno: se
//   sangrar e a gaveta continuar acima de 2×, bloqueia de novo e o
//   gerente avalia outra vez. Sangria que baixa de 2× destrava sozinha.
// - Alertas, bloqueios e liberações são registrados em
//   `pdv_drawer_events` (migration unificada 20261219140000_pdv_operador_comum_itens_1_a_7, NÃO aplicada):
//   o front é tolerante — sem a tabela/RPC, o alerta e o bloqueio
//   funcionam igual (derivados da gaveta) e a liberação vale na sessão
//   da página; só o registro na Auditoria e a liberação sobreviver a
//   reload dependem da migration.
//
// Este módulo é a regra pura (testável sem Supabase) + o gravador de
// evento com RPC injetada, no padrão de pdvMovement.ts.

/** Chave da config em stores.settings. */
export const DRAWER_LIMIT_SETTINGS_KEY = "pdv_drawer_limit";

export type DrawerLimitState = "off" | "ok" | "alerta" | "bloqueio";

/**
 * Motivo único do bloqueio — banner, recebimento, toast e Auditoria
 * contam a mesma história, com as mesmas palavras. Sem valores: o
 * operador comum não vê o esperado da gaveta (fechamento cego).
 */
export const CASH_BLOCKED_MESSAGE =
  "Dinheiro bloqueado: gaveta acima do dobro do teto. Faça sangria ou peça a liberação do gerente. Pix e cartão continuam.";

/** Dinheiro está bloqueado agora? (acima de 2× e sem liberação vigente) */
export function drawerCashBlocked(
  state: DrawerLimitState,
  managerReleased: boolean,
): boolean {
  return state === "bloqueio" && !managerReleased;
}

/**
 * Lê o teto de gaveta de `stores.settings`.
 * null/ausente/zero/negativo/inválido = desligado (comportamento atual).
 */
export function parseDrawerLimit(settings: unknown): number | null {
  if (!settings || typeof settings !== "object") return null;
  const raw = (settings as Record<string, unknown>)[DRAWER_LIMIT_SETTINGS_KEY];
  if (raw === null || raw === undefined || raw === "") return null;
  const v = Number(raw);
  if (!Number.isFinite(v) || v <= 0) return null;
  return v;
}

/**
 * Estado da gaveta para um saldo esperado e um teto.
 * "Passou do teto" é estrito: exatamente no teto não alerta, e
 * exatamente em 2× ainda vende em dinheiro (bloqueia ao passar).
 * Comparação em centavos para não tropeçar em float (0.1 + 0.2).
 */
export function drawerLimitState(
  drawerBalance: number,
  limit: number | null,
): DrawerLimitState {
  if (limit === null || limit <= 0) return "off";
  const balanceCents = Math.round(drawerBalance * 100);
  const limitCents = Math.round(limit * 100);
  if (balanceCents > 2 * limitCents) return "bloqueio";
  if (balanceCents > limitCents) return "alerta";
  return "ok";
}

/**
 * Parte em dinheiro da venda que está sendo fechada.
 * Venda dividida: só a parcela "dinheiro" entra na gaveta.
 */
export function cashPortionOfSale(input: {
  splitMode: boolean;
  splitPayments: { method: string; amount: number }[];
  paymentMethod: string;
  finalTotal: number;
}): number {
  if (input.splitMode) {
    return (input.splitPayments || [])
      .filter((p) => p.method === "dinheiro")
      .reduce((s, p) => s + Number(p.amount || 0), 0);
  }
  return input.paymentMethod === "dinheiro" ? input.finalTotal : 0;
}

/**
 * A venda pode fechar? Só bloqueia a parte em dinheiro quando a gaveta
 * está acima de 2× o teto e não há liberação vigente do gerente.
 * Pix/cartão (parte em dinheiro zero) nunca bloqueia por esta regra.
 */
export function cashSaleBlocked(input: {
  state: DrawerLimitState;
  cashPortion: number;
  managerReleased: boolean;
}): boolean {
  return (
    input.state === "bloqueio" &&
    input.cashPortion > 0 &&
    !input.managerReleased
  );
}

/**
 * Liberação mais recente do turno: a local (nesta página) só vale se
 * for do turno atual; a persistida (pdv_drawer_events) já vem filtrada
 * por sessão na query. Devolve a mais recente das duas, ou null.
 *
 * HOTFIX 19/12/2026: a versão inline na página comparava
 * `local?.sessionId === session?.id` — com os dois null (primeiro
 * render, sessão ainda carregando) a comparação dava
 * `undefined === undefined` → true e `local.at` estourava
 * "Cannot read properties of null (reading 'at')", derrubando o PDV
 * inteiro na abertura. Aqui null nunca casa com null.
 */
export function resolveDrawerReleasedAt(input: {
  local: { sessionId: string; at: string } | null;
  sessionId: string | null | undefined;
  persisted: string | null | undefined;
}): string | null {
  const localAt =
    input.local && input.sessionId && input.local.sessionId === input.sessionId
      ? input.local.at
      : null;
  return (
    [localAt, input.persisted ?? null].filter(Boolean).sort().pop() ?? null
  );
}

/**
 * A liberação do gerente continua vigente?
 * Vale se foi feita depois da última sangria do turno (sangria encerra
 * o episódio: se a gaveta seguir acima de 2×, bloqueia de novo).
 * Sem sangria no turno, qualquer liberação do turno vale.
 */
export function isManagerReleaseValid(input: {
  /** ISO da liberação mais recente do turno (local ou persistida). */
  releasedAt: string | null;
  /** ISO da sangria mais recente do turno, se houver. */
  lastSangriaAt: string | null;
}): boolean {
  if (!input.releasedAt) return false;
  if (!input.lastSangriaAt) return true;
  return new Date(input.releasedAt).getTime() > new Date(input.lastSangriaAt).getTime();
}

/** Sangria com a gaveta acima do teto exige PIN de gerente (item 7). */
export function sangriaNeedsManagerPin(state: DrawerLimitState): boolean {
  return state === "alerta" || state === "bloqueio";
}

// ── Registro de evento (alerta / bloqueio / liberação) ─────────────────────

export type DrawerEventKind =
  | "alerta_teto"
  | "bloqueio_dinheiro"
  | "liberacao_gerente";

export interface RecordDrawerEventInput {
  storeId: string;
  sessionId: string;
  kind: DrawerEventKind;
  drawerBalance: number;
  drawerLimit: number;
  operatorId: string | null;
  /** PIN do gerente — obrigatório em liberacao_gerente, verificado no servidor. */
  managerPin: string | null;
  /**
   * Motivo da liberação (obrigatório em liberacao_gerente): vai para
   * pdv_drawer_events.reason e aparece na Auditoria. Enquanto a
   * migration não é aplicada a RPC antiga ignora o campo — a tela já
   * exige o motivo, só a persistência dele depende da migration.
   */
  reason?: string | null;
}

/** Adaptador da chamada RPC — injetado para o teste não precisar do Supabase. */
export type RecordDrawerEventRpc = (payload: Record<string, unknown>) => Promise<{
  data: any;
  error: any;
}>;

/**
 * Registra o evento pela RPC `pdv_record_drawer_event`.
 * TOLERANTE por desenho: enquanto a migration não for aplicada a RPC
 * não existe e isto devolve { recorded: false } sem lançar — alerta,
 * bloqueio e liberação na página não podem quebrar por falta do
 * registro. Quem chama decide se avisa (liberação avisa; alerta não).
 */
export async function recordDrawerEvent(
  callRpc: RecordDrawerEventRpc,
  input: RecordDrawerEventInput,
): Promise<{ recorded: boolean; eventId: string | null }> {
  try {
    const { data, error } = await callRpc({
      store_id: input.storeId,
      session_id: input.sessionId,
      kind: input.kind,
      drawer_balance: input.drawerBalance,
      drawer_limit: input.drawerLimit,
      operator_id: input.operatorId,
      manager_pin: input.managerPin,
      reason: input.reason ?? null,
    });
    if (error) return { recorded: false, eventId: null };
    const id = (data as any)?.event_id;
    return { recorded: true, eventId: id ? String(id) : null };
  } catch {
    return { recorded: false, eventId: null };
  }
}
