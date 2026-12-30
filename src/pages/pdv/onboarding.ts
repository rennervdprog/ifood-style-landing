// Onboarding de uma tela já vendendo + checklist de implantação
// (PR 4 do pacote P0, 30/12/2026).
//
// Modal pós-cadastro na primeira entrada do PDV: não substitui o
// wizard (documento, termos e segmento continuam lá). Loja nova
// preenche o essencial, o produto que mais vende e o preço, e cai
// na frente de caixa já vendendo, com o caixa aberto com troco
// inicial R$ 0 direto, sem PIN. Checklist marcável, nada
// obrigatório. Boutique pula a semeadura de produto (produto
// simples sem grade fica guardado fora da venda).
//
// O estado vive em stores.settings.pdv_onboarding, gravado só
// pelas RPCs pdv_onboarding_complete / pdv_onboarding_set_step.
// Este módulo é a regra pura de exibição/derivação/semeadura,
// testável sem React nem banco.

export type PdvOnboardingStepId =
  | "mais_produtos"
  | "pix_loja"
  | "operador"
  | "primeira_venda";

export interface PdvOnboardingState {
  completed_at?: string | null;
  dismissed_at?: string | null;
  checklist_dismissed_at?: string | null;
  product_id?: string | null;
  boutique?: boolean | null;
  cash_blocked?: string | null;
  checklist?: Partial<Record<PdvOnboardingStepId, boolean>> | null;
}

/** Lê o estado do settings da loja sem confiar no formato. */
export function parsePdvOnboarding(
  settings: Record<string, unknown> | null | undefined,
): PdvOnboardingState {
  const raw = settings?.pdv_onboarding;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as PdvOnboardingState;
}

export interface OnboardingShowInput {
  /** Origem do acesso ao PDV (useStorePdvAccess.source). */
  pdvSource: string | null | undefined;
  /** Dado fresco já chegou (nunca pintar de cache velho). */
  fresh: boolean;
  /** Quantidade de produtos da loja; null = ainda não sabe. */
  productCount: number | null;
  /** Já existiu sessão de caixa (aberta ou fechada). */
  hasAnySession: boolean | null;
  onboarding: PdvOnboardingState;
}

/**
 * O modal só aparece para loja Somente PDV recém-nascida: dado
 * fresco, 0 produtos, nenhuma sessão e onboarding nem concluído
 * nem dispensado. Loja antiga nunca vê o modal.
 */
export function shouldShowPdvOnboarding(input: OnboardingShowInput): boolean {
  if (!input.fresh) return false;
  if (input.pdvSource !== "pdv_only") return false;
  if (input.productCount !== 0) return false;
  if (input.hasAnySession !== false) return false;
  if (input.onboarding.completed_at) return false;
  if (input.onboarding.dismissed_at) return false;
  return true;
}

export interface ImplantacaoSignals {
  /** Quantidade de produtos da loja (null = ainda não sabe). */
  productCount: number | null;
  /** Chave Pix da loja gravada (stores.pix_direto_key). */
  hasPixKey: boolean | null;
  /** Existe operador ativo cadastrado. */
  hasOperator: boolean | null;
  /** Já existe venda do PDV nesta loja. */
  hasFirstSale: boolean | null;
}

export interface ImplantacaoItem {
  id: PdvOnboardingStepId;
  title: string;
  description: string;
  /** Derivado do sinal real da loja. */
  derivedDone: boolean;
  /** Marcação manual do lojista (override persistido). */
  manualDone: boolean;
  done: boolean;
}

/**
 * Os 4 itens do checklist: derivados do sinal real sempre que
 * possível, com a marcação manual como override. Nada é
 * obrigatório e desmarcar nunca apaga um fato (produto cadastrado
 * continua cadastrado).
 *
 * Pix da loja, copy honesta: no balcão o Pix é conferido no app
 * do banco; o PDV não gera QR nem recebe Pix pelo ItaSuper.
 */
export function buildImplantacaoChecklist(
  signals: ImplantacaoSignals,
  onboarding: PdvOnboardingState,
): ImplantacaoItem[] {
  const manual = onboarding.checklist ?? {};
  const item = (
    id: PdvOnboardingStepId,
    title: string,
    description: string,
    derivedDone: boolean,
  ): ImplantacaoItem => {
    const manualDone = manual[id] === true;
    return {
      id,
      title,
      description,
      derivedDone,
      manualDone,
      done: derivedDone || manualDone,
    };
  };
  return [
    item(
      "mais_produtos",
      "Cadastrar mais produtos",
      "Monte o resto do seu catálogo para vender sem digitar preço na hora.",
      (signals.productCount ?? 0) > 1,
    ),
    item(
      "pix_loja",
      "Conferir o Pix da loja",
      "No balcão, o Pix do cliente cai direto na sua conta e você confere no app do banco. O PDV só registra a forma de pagamento.",
      signals.hasPixKey === true,
    ),
    item(
      "operador",
      "Cadastrar operador",
      "Quem trabalha no caixa entra com nome e PIN próprios, e a Auditoria sabe quem fez cada coisa.",
      signals.hasOperator === true,
    ),
    item(
      "primeira_venda",
      "Fazer a primeira venda",
      "Lance um item, receba e feche a venda na frente de caixa.",
      signals.hasFirstSale === true,
    ),
  ];
}

/** Checklist aparece depois do onboarding, até dispensar ou concluir tudo. */
export function shouldShowImplantacaoChecklist(
  onboarding: PdvOnboardingState,
  items: ImplantacaoItem[],
): boolean {
  if (!onboarding.completed_at) return false;
  if (onboarding.checklist_dismissed_at) return false;
  return items.some((i) => !i.done);
}

/**
 * Semeadura única do item no carrinho: a flag consumível por
 * loja:sessão garante que reload, retry ou clique duplo nunca
 * lancem o produto duas vezes. O rascunho do carrinho (por
 * loja:turno) é quem mantém o item depois do reload.
 */
export const onboardingSeedKey = (storeId: string, sessionId: string) =>
  `pdv_onboarding_seed_v1:${storeId}:${sessionId}`;

export function claimOnboardingSeed(
  storage: Pick<Storage, "getItem" | "setItem">,
  storeId: string,
  sessionId: string,
): boolean {
  try {
    const key = onboardingSeedKey(storeId, sessionId);
    if (storage.getItem(key)) return false;
    storage.setItem(key, "1");
    return true;
  } catch {
    // Sem storage (modo privado), semear uma vez nesta montagem é
    // melhor que não semear: quem chama guarda a flag em memória.
    return true;
  }
}

/** Mensagem honesta para cada recusa estruturada do servidor. */
export function onboardingErrorMessage(error: string | null | undefined): string {
  switch (error) {
    case "invalid_product_name":
      return "Escreva o nome do produto que mais vende (pelo menos 2 letras).";
    case "invalid_price":
      return "Informe um preço válido, maior que R$ 0,00.";
    case "invalid_store_name":
      return "O nome da loja precisa ter pelo menos 3 letras.";
    case "invalid_opening_amount":
      return "O onboarding abre o caixa com troco inicial de R$ 0,00. Para outro troco, use a tela de abertura.";
    case "store_has_products":
      return "Esta loja já tem produto cadastrado, então o primeiro passo já foi feito. Abra o caixa para vender.";
    case "already_operating":
      return "Esta loja já operou o caixa, então não precisa do primeiro passo. Abra o caixa para vender.";
    case "not_pdv_only":
      return "Este primeiro passo é só para lojas do plano Somente PDV.";
    case "trial_expired":
      return "Seu produto ficou cadastrado. Para abrir o caixa e vender, assine o plano Somente PDV por R$ 120/mês.";
    default:
      return "Não deu para concluir agora. Confira a conexão e tente de novo — nada foi duplicado.";
  }
}
