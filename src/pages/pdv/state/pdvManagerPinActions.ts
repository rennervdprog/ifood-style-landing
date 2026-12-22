// Aba do gerente (22/12/2026) — fonte única de quais ações pedem PIN
// de gerente, configurável por loja em
// `stores.settings.pdv_manager_pin_actions` (objeto ação -> boolean).
// Ausente/inválido = perfil Recomendado (padrão de loja nova): só o
// que protege dinheiro de verdade pede PIN; rotina nasce livre.
// O servidor espelha a mesma leitura em `pdv_manager_pin_required`
// (migration 20261222120000). Travas fixas nunca entram aqui:
// salvar/editar operador, alterar limites do caixa e abrir a própria
// aba do gerente sempre pedem PIN.

export const MANAGER_PIN_SETTINGS_KEY = "pdv_manager_pin_actions";

export type PdvManagerPinAction =
  | "sangria"
  | "suprimento"
  | "desconto_acima_limite"
  | "cancelar_venda"
  | "reembolso"
  | "criar_editar_produto"
  | "ajustar_estoque"
  | "fechar_com_diferenca"
  | "recebido_alto"
  | "vale_acima_limite"
  | "trocar_segmento";

export interface ManagerPinActionInfo {
  action: PdvManagerPinAction;
  label: string;
  detail: string;
  group: string;
  recommended: boolean;
}

export const MANAGER_PIN_ACTIONS: readonly ManagerPinActionInfo[] = [
  { action: "sangria", label: "Sangria", detail: "Retirar dinheiro da gaveta", group: "Caixa", recommended: true },
  { action: "suprimento", label: "Suprimento", detail: "Colocar dinheiro na gaveta", group: "Caixa", recommended: false },
  { action: "fechar_com_diferenca", label: "Fechar caixa com diferença", detail: "Fechamento que não bate com o esperado", group: "Caixa", recommended: false },
  { action: "recebido_alto", label: "Valor recebido alto", detail: "Dinheiro recebido muito acima do total", group: "Caixa", recommended: false },
  { action: "desconto_acima_limite", label: "Desconto acima do limite", detail: "Desconto maior que o limite da loja", group: "Venda", recommended: true },
  { action: "cancelar_venda", label: "Cancelar venda", detail: "Cancelar venda já fechada", group: "Venda", recommended: true },
  { action: "reembolso", label: "Reembolso", detail: "Devolver dinheiro ao cliente", group: "Venda", recommended: true },
  { action: "vale_acima_limite", label: "Resgate de vale acima do limite", detail: "Vale-crédito de valor alto", group: "Venda", recommended: false },
  { action: "criar_editar_produto", label: "Criar e editar produto", detail: "Produto novo e mudança de preço. Prato do dia e pausar/reativar item não pedem PIN", group: "Produtos e estoque", recommended: true },
  { action: "ajustar_estoque", label: "Ajustar estoque", detail: "Entrada, saída e ajuste manual de estoque", group: "Produtos e estoque", recommended: true },
  { action: "trocar_segmento", label: "Trocar segmento da loja", detail: "Mudar a cara do PDV (lanches, varejo, boutique…)", group: "Loja", recommended: false },
];

export type ManagerPinConfig = Record<PdvManagerPinAction, boolean>;

export const RECOMMENDED_MANAGER_PIN: ManagerPinConfig = Object.fromEntries(
  MANAGER_PIN_ACTIONS.map((a) => [a.action, a.recommended]),
) as ManagerPinConfig;

export const OWNER_MANAGER_PIN: ManagerPinConfig = Object.fromEntries(
  MANAGER_PIN_ACTIONS.map((a) => [a.action, false]),
) as ManagerPinConfig;

export const STAFF_MANAGER_PIN: ManagerPinConfig = Object.fromEntries(
  MANAGER_PIN_ACTIONS.map((a) => [a.action, true]),
) as ManagerPinConfig;

export const MANAGER_PIN_PROFILES = [
  { id: "recomendado", label: "Recomendado", detail: "Padrão de loja nova: só o essencial pede PIN", config: RECOMMENDED_MANAGER_PIN },
  { id: "dono", label: "Dono no caixa", detail: "Nenhuma ação da lista pede PIN", config: OWNER_MANAGER_PIN },
  { id: "funcionario", label: "Loja com funcionário", detail: "Todas as ações da lista pedem PIN", config: STAFF_MANAGER_PIN },
] as const;

/** Lê a configuração das settings; chave ausente/inválida = Recomendado. */
export function parseManagerPinConfig(
  settings: Record<string, unknown> | null | undefined,
): ManagerPinConfig {
  const raw = settings?.[MANAGER_PIN_SETTINGS_KEY];
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const config = { ...RECOMMENDED_MANAGER_PIN };
  for (const { action } of MANAGER_PIN_ACTIONS) {
    if (typeof obj[action] === "boolean") config[action] = obj[action] as boolean;
  }
  return config;
}

export function managerPinRequired(
  settings: Record<string, unknown> | null | undefined,
  action: PdvManagerPinAction,
): boolean {
  return parseManagerPinConfig(settings)[action];
}

export function managerPinProfileOf(config: ManagerPinConfig): string | null {
  for (const profile of MANAGER_PIN_PROFILES) {
    if (MANAGER_PIN_ACTIONS.every(({ action }) => config[action] === profile.config[action])) {
      return profile.id;
    }
  }
  return null;
}
