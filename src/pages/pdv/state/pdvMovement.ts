// Fase 2 item 2.2 (A2, F9) — sangria/suprimento pela RPC `pdv_record_movement`.
// Antes: insert direto em `pdv_movements` sem idempotência, sem verificar
// `error` (mostrava "Sangria de R$ X" mesmo com o banco recusando) e com o
// limite de R$ 200 + PIN de gerente só no front.
// Agora: a RPC verifica dono, sessão aberta e PIN no servidor quando
// a configuração do gerente exige (QA2: sangria pede PIN por padrão,
// suprimento não; a loja pode ligar/desligar cada um) — e a
// chave `client_uuid` dedupa duplo clique/retry. Este módulo é a parte
// "só código" do item — a RPC em si vive na migration
// `20261205170300_pdv_record_movement_sangria_idempotente.sql` (DRAFT, não
// aplicada: banco pausado; prova ao vivo na Fase 5).

export interface RecordMovementInput {
  storeId: string;
  sessionId: string;
  type: "sangria" | "suprimento";
  amount: number;
  description: string;
  reasonCategory: string | null;
  operatorId: string | null;
  /** PIN do gerente quando a configuração da loja exige (null se desligado); a RPC verifica no servidor. */
  managerPin: string | null;
  /** Chave de idempotência do gesto (client_uuid). */
  clientUuid: string;
}

export interface RecordMovementResult {
  movementId: string;
  /** true quando o movimento já existia (replay do mesmo client_uuid). */
  idempotent: boolean;
}

/** Adaptador da chamada RPC — injetado para o teste não precisar do Supabase. */
export type RecordMovementRpc = (payload: Record<string, unknown>) => Promise<{
  data: any;
  error: any;
}>;

/**
 * Registra sangria/suprimento pela RPC. LANÇA quando o banco recusa — o
 * chamador só mostra "Sangria de R$ X" após o retorno sem erro (F9).
 */
export async function recordMovement(
  callRpc: RecordMovementRpc,
  input: RecordMovementInput,
): Promise<RecordMovementResult> {
  const { data, error } = await callRpc({
    store_id: input.storeId,
    session_id: input.sessionId,
    type: input.type,
    amount: input.amount,
    description: input.description,
    reason_category: input.reasonCategory,
    operator_id: input.operatorId,
    manager_pin: input.managerPin,
    client_uuid: input.clientUuid,
  });
  if (error) {
    throw new Error(error.message || "Falha ao registrar o movimento");
  }
  const r = data as any;
  if (!r?.movement_id) {
    throw new Error("Resposta inesperada do servidor ao registrar o movimento");
  }
  return { movementId: String(r.movement_id), idempotent: r.idempotent === true };
}

/** Chave de idempotência de um gesto de movimento (tipo/valor/motivo/descrição/turno). */
export interface MovementKey {
  sig: string;
  uuid: string;
}

function newMovementUuid(): string {
  // Mesmo padrão de usePdvCheckout.ts (client_uuid da venda).
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Devolve a chave a usar neste gesto: o retry do mesmo gesto (mesma
 * assinatura) reutiliza a chave — o servidor devolve o movimento já criado
 * em vez de duplicar; qualquer mudança no gesto gera uma chave nova.
 */
export function movementKeyFor(sig: string, prev: MovementKey | null): MovementKey {
  if (prev && prev.sig === sig) return prev;
  return { sig, uuid: newMovementUuid() };
}
