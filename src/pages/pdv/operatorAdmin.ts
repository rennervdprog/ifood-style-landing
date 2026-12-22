import { supabase } from "@/integrations/supabase/client";
import { logPdvAuditEvent } from "@/pages/pdv/auditLog";

// Item 2 (editar operador sem PIN, 19/12/2026) — caminho único para
// criar/editar/desativar operador e trocar PIN.
//
// Regra: toda escrita em operador exige PIN de gerente AO SALVAR
// (além do PIN para abrir a tela/formulário). Quem chama já validou o
// PIN no diálogo e entrega aqui o PIN digitado + quem autorizou; o
// PIN nunca é guardado — só reapresentado à RPC neste gesto.
//
// Servidor: a migration 20261219210000 cria
// `pdv_upsert_operator_secure` / `pdv_set_operator_active_secure`,
// que reverificam o PIN de gerente, barram autopromoção e gravam a
// auditoria com o autorizador na mesma transação. Enquanto ela não
// está aplicada, cai no caminho antigo (RPC sem PIN) e a auditoria é
// gravada pelo cliente — um evento só nos dois caminhos, nunca dois.
// Exceção de bootstrap: loja sem nenhum gerente ativo criando o
// primeiro gerente não tem PIN de gerente para pedir (managerPin
// null); qualquer outra escrita sem PIN é recusada aqui mesmo.

export interface OperatorAuthorizer {
  id: string;
  name: string;
}

export interface SaveOperatorInput {
  storeId: string;
  /** null = criar. */
  id: string | null;
  name: string;
  /** PIN novo do operador (null = manter o atual). */
  pin: string | null;
  role: "gerente" | "operador" | "garcom";
  /** Função atual do alvo (null ao criar) — para barrar autopromoção. */
  currentRole: string | null;
  /** Operador ativo no terminal (autoria do evento). */
  operator?: { id: string; name: string } | null;
  /** Gerente que autorizou ao salvar (null só no bootstrap). */
  authorizedBy: OperatorAuthorizer | null;
  /** PIN do gerente digitado ao salvar (null só no bootstrap). */
  managerPin: string | null;
  /** Detalhe legível para a Auditoria (nome, função, PIN trocado…). */
  detail: string;
}

// PIN repetido é permitido entre operadores e garçons (o nome é
// escolhido antes do PIN nos dois logins). Só gerente x gerente é
// único, porque a autorização de gerente é só pelo PIN. A mensagem
// explica isso sem revelar dono de PIN nenhum.
export const PIN_ALREADY_IN_USE_MESSAGE =
  "PIN de gerente precisa ser diferente do de outro gerente, porque a autorização é só pelo PIN. Escolha outro PIN.";

/** O erro é PIN repetido? (código novo, exceção antiga ou texto do servidor) */
export function isPinAlreadyInUse(errorCode: string | null | undefined): boolean {
  return /pin_already_in_use|pin_in_use|pin_duplic/i.test(errorCode || "");
}

/**
 * Auditoria da tentativa com PIN repetido — SEM gravar o PIN e sem
 * dizer de quem ele é. Tipo `pin_recusado` (já aceito pelo servidor
 * atual): registra mesmo antes da migration nova; quando o servidor
 * novo já auditou na mesma transação (`audited: true`), o cliente
 * não grava de novo (sem duplicado).
 */
function auditPinAlreadyInUseAttempt(input: SaveOperatorInput): void {
  void logPdvAuditEvent({
    storeId: input.storeId,
    eventType: "pin_recusado",
    operatorId: input.operator?.id ?? null,
    operatorName: input.operator?.name ?? null,
    authorizedById: input.authorizedBy?.id ?? null,
    authorizedByName: input.authorizedBy?.name ?? null,
    detail:
      `PIN de gerente repetido na tentativa de ` +
      `${input.id ? "editar" : "cadastrar"} ${input.name} (${input.role}) — ` +
      `nenhum operador criado ou alterado, PIN não registrado`,
    referenceId: input.id,
  });
}

export interface OperatorAdminResult {
  ok: boolean;
  id?: string | null;
  /** Código cru do servidor (last_manager, invalid_pin, pin_mismatch…). */
  errorCode?: string;
  error?: unknown;
  /** true quando a RPC segura ainda não existe e valeu o caminho antigo. */
  usedLegacyPath?: boolean;
}

/**
 * Autopromoção: ninguém vira gerente pela própria mão. O autorizador
 * precisa ser um gerente DIFERENTE do alvo quando a função sobe para
 * gerente (operador comum nem consegue autorizar: o diálogo e o
 * servidor só aceitam PIN de gerente).
 */
export function isSelfPromotion(input: {
  id: string | null;
  currentRole: string | null;
  nextRole: string;
  authorizedById: string | null;
}): boolean {
  return (
    !!input.id &&
    input.currentRole !== "gerente" &&
    input.nextRole === "gerente" &&
    input.authorizedById === input.id
  );
}

function isMissingRpc(error: any): boolean {
  const code = String(error?.code || "");
  const msg = String(error?.message || "");
  return (
    code === "PGRST202" ||
    code === "42883" ||
    /could not find the function|function .* does not exist/i.test(msg)
  );
}

export async function saveOperatorWithManagerPin(
  input: SaveOperatorInput,
): Promise<OperatorAdminResult> {
  if (!input.authorizedBy && input.managerPin) {
    return { ok: false, errorCode: "authorizer_required" };
  }
  if (
    isSelfPromotion({
      id: input.id,
      currentRole: input.currentRole,
      nextRole: input.role,
      authorizedById: input.authorizedBy?.id ?? null,
    })
  ) {
    return { ok: false, errorCode: "self_promotion" };
  }

  const { data, error } = await supabase.rpc("pdv_upsert_operator_secure" as any, {
    _store_id: input.storeId,
    _id: input.id,
    _name: input.name,
    _pin: input.pin,
    _role: input.role,
    _manager_pin: input.managerPin,
    _operator_id: input.operator?.id ?? null,
    _detail: input.detail,
  } as any);

  if (!error) {
    const r = data as any;
    if (r?.ok) return { ok: true, id: r.id ?? input.id };
    if (isPinAlreadyInUse(r?.error) && !r?.audited) {
      auditPinAlreadyInUseAttempt(input);
    }
    return { ok: false, errorCode: r?.error || "save_failed", error: r };
  }
  if (!isMissingRpc(error)) {
    const code = String((error as any)?.message || "");
    // Servidor atual levanta exceção pin_already_in_use: a tentativa
    // entra na Auditoria aqui (sem PIN, sem dono) e a tela mostra a
    // mensagem específica em vez de "Erro ao cadastrar".
    if (isPinAlreadyInUse(code)) auditPinAlreadyInUseAttempt(input);
    return { ok: false, errorCode: code, error };
  }

  // Pré-migration: caminho antigo + auditoria pelo cliente (1 evento).
  const legacy = await supabase.rpc("pdv_upsert_operator" as any, {
    _store_id: input.storeId,
    _id: input.id,
    _name: input.name,
    _pin: input.pin,
    _role: input.role,
  } as any);
  if (legacy.error) {
    const code = String((legacy.error as any)?.message || "");
    if (isPinAlreadyInUse(code)) auditPinAlreadyInUseAttempt(input);
    return {
      ok: false,
      errorCode: code,
      error: legacy.error,
      usedLegacyPath: true,
    };
  }
  void logPdvAuditEvent({
    storeId: input.storeId,
    eventType: input.id ? "operador_editado" : "operador_criado",
    operatorId: input.operator?.id ?? null,
    operatorName: input.operator?.name ?? null,
    authorizedById: input.authorizedBy?.id ?? null,
    authorizedByName: input.authorizedBy?.name ?? null,
    detail: input.detail,
    referenceId: (legacy.data as string) || input.id,
  });
  return { ok: true, id: (legacy.data as string) || input.id, usedLegacyPath: true };
}

export interface SetOperatorActiveInput {
  storeId: string;
  id: string;
  name: string;
  role: string;
  active: boolean;
  operator?: { id: string; name: string } | null;
  authorizedBy: OperatorAuthorizer;
  managerPin: string;
}

export async function setOperatorActiveWithManagerPin(
  input: SetOperatorActiveInput,
): Promise<OperatorAdminResult> {
  const detail = `${input.name} (${input.role})`;
  const { data, error } = await supabase.rpc(
    "pdv_set_operator_active_secure" as any,
    {
      _store_id: input.storeId,
      _id: input.id,
      _active: input.active,
      _manager_pin: input.managerPin,
      _operator_id: input.operator?.id ?? null,
    } as any,
  );

  if (!error) {
    const r = data as any;
    if (r?.ok) return { ok: true, id: input.id };
    return { ok: false, errorCode: r?.error || "save_failed", error: r };
  }
  if (!isMissingRpc(error)) {
    return { ok: false, errorCode: String((error as any)?.message || ""), error };
  }

  const legacy = await supabase.rpc("pdv_set_operator_active" as any, {
    _store_id: input.storeId,
    _id: input.id,
    _active: input.active,
  } as any);
  if (legacy.error) {
    return {
      ok: false,
      errorCode: String((legacy.error as any)?.message || ""),
      error: legacy.error,
      usedLegacyPath: true,
    };
  }
  void logPdvAuditEvent({
    storeId: input.storeId,
    eventType: input.active ? "operador_ativado" : "operador_desativado",
    operatorId: input.operator?.id ?? null,
    operatorName: input.operator?.name ?? null,
    authorizedById: input.authorizedBy.id,
    authorizedByName: input.authorizedBy.name,
    detail,
    referenceId: input.id,
  });
  return { ok: true, id: input.id, usedLegacyPath: true };
}

/** Mensagem natural para os códigos que o servidor devolve. */
export function operatorAdminErrorMessage(
  result: OperatorAdminResult,
  fallback: string,
): string {
  const code = result.errorCode || "";
  if (isPinAlreadyInUse(code)) return PIN_ALREADY_IN_USE_MESSAGE;
  if (code.includes("last_manager")) return "Não pode remover o último gerente";
  if (code.includes("self_promotion"))
    return "Ninguém se promove a gerente: outro gerente precisa autorizar";
  if (code.includes("pin_locked"))
    return "PIN bloqueado após tentativas erradas. Tente novamente depois.";
  if (code.includes("pin_mismatch") || code.includes("not_manager"))
    return "PIN do gerente incorreto";
  if (code.includes("invalid_pin")) return "PIN inválido (4 a 8 dígitos)";
  if (code.includes("pin_required_for_manager"))
    return "Para virar gerente, defina um PIN nesta edição (a autorização de gerente é só pelo PIN)";
  if (code.includes("pin_required")) return "Digite o PIN do novo operador";
  if (code.includes("manager_pin_required"))
    return "É preciso o PIN de um gerente para salvar";
  return fallback;
}
