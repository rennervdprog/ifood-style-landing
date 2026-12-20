// Item 1 (operador comum, 19/12/2026) — matriz de permissão do PDV.
//
// Perfis:
// - "operador": operador comum (PIN próprio). Vê só o necessário para
//   vender: venda/catálogo, mesas/comandas (fluxo de venda) e o
//   histórico do turno. Todo o resto (backoffice) pede PIN de gerente
//   ANTES de renderizar — dado sensível nunca aparece primeiro.
// - "gerente": operador com role='gerente' autenticado por PIN.
//   Acessa tudo sem novo PIN (ações pontuais já protegidas — desconto
//   >10%, remover item, limpar/cancelar, fechar caixa — seguem pedindo
//   PIN como antes; esta matriz não afrouxa nenhuma delas).
// - "dono": dono/admin da conta. No terminal do caixa a sessão da
//   conta sozinha NÃO prova quem está na frente da tela: sem operador
//   selecionado o perfil efetivo é "sem_operador" e o backoffice pede
//   PIN de gerente (o dono usa o PIN de gerente dele). É o que impede
//   o terminal logado e esquecido de expor custo/lucro/gaveta.
// - "sem_operador": ninguém selecionado (ou sessão legada sem role).
//   Fail-closed: tratado como operador comum para dado sensível.

export type PdvProfile = "operador" | "gerente" | "dono" | "sem_operador";

export type PdvArea =
  | "venda"
  | "mesas"
  | "historico"
  | "turnos"
  | "estoque"
  | "relatorios"
  | "financeiro"
  | "operadores"
  | "auditoria"
  | "meu_plano"
  | "configuracoes"
  | "produtos";

/** Áreas liberadas sem PIN de gerente para operador comum/sem operador. */
const OPERATOR_AREAS: ReadonlySet<PdvArea> = new Set<PdvArea>([
  "venda",
  "mesas",
  "historico",
]);

/** Áreas de backoffice: produto/preço/custo/estoque, lucro, gaveta,
 *  turnos alheios, configurações, plano, operadores e auditoria. */
export const MANAGER_AREAS: readonly PdvArea[] = [
  "turnos",
  "estoque",
  "relatorios",
  "financeiro",
  "operadores",
  "auditoria",
  "meu_plano",
  "configuracoes",
  "produtos",
];

/**
 * Perfil efetivo a partir do operador selecionado por PIN.
 * Operador legado salvo sem `role` (localStorage anterior a esta
 * correção) cai em "sem_operador": fail-closed até selecionar de novo.
 */
export function pdvProfileOf(
  operator: { role?: string | null } | null | undefined,
): PdvProfile {
  if (!operator) return "sem_operador";
  if (operator.role === "gerente") return "gerente";
  if (operator.role === "operador") return "operador";
  return "sem_operador";
}

/** true se o perfil abre a área sem pedir PIN de gerente. */
export function canAccessArea(profile: PdvProfile, area: PdvArea): boolean {
  if (profile === "gerente" || profile === "dono") return true;
  return OPERATOR_AREAS.has(area);
}

/** true se abrir a área exige PIN de gerente antes de mostrar qualquer dado. */
export function requiresManagerPin(profile: PdvProfile, area: PdvArea): boolean {
  return !canAccessArea(profile, area);
}

/**
 * Liberação temporária do backoffice após PIN de gerente válido
 * (item 6: sessão curta de gerente — ver managerSession.ts).
 * Vale para TODAS as áreas do backoffice (não mais só a área
 * liberada: autorizar Financeiro e abrir Relatórios segundos depois
 * pedia o PIN de novo), só para o operador que estava ativo no
 * desbloqueio (trocar de operador invalida) e expira rápido — não é
 * uma segunda sessão de gerente esquecida no terminal. Ações
 * críticas (sangria, desconto acima do limite, fechar com diferença,
 * mexer em operador ao salvar etc.) não consultam esta liberação:
 * continuam pedindo PIN na hora.
 */
export interface ManagerGrant {
  /** Área onde a sessão foi aberta (registro; a sessão cobre todas). */
  area?: PdvArea;
  /** Operador ativo no desbloqueio (null = ninguém selecionado). */
  operatorId: string | null;
  authorizedById: string;
  authorizedByName: string;
  until: number;
}

/** Padrão da sessão de gerente (configurável: 2/5/10/15 min). */
export const MANAGER_GRANT_TTL_MS = 5 * 60 * 1000;

export function isGrantValid(
  grant: ManagerGrant | null | undefined,
  area: PdvArea,
  operatorId: string | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!grant) return false;
  // A sessão cobre o backoffice inteiro; área de venda não precisa
  // (nem usa) liberação de gerente.
  if (!MANAGER_AREAS.includes(area)) return false;
  if ((grant.operatorId ?? null) !== (operatorId ?? null)) return false;
  return grant.until > now;
}
