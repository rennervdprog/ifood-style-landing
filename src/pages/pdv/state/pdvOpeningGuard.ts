// Item 3 (19/12/2026, reteste 22h) — abertura segura do caixa.
//
// Sintomas: a confirmação com troco zero mostrava "são R$ de troco"
// (sem valor) e abrir com R$ 999.999,99 de troco era aceito sem
// aviso, com o teto de gaveta desligado.
//
// Regra:
// - A abertura continua exigindo a confirmação explícita do valor
//   contado (checkbox da tela de abertura, sempre com o valor
//   formatado — inclusive "são R$ 0,00 de troco").
// - Valor MUITO ALTO pede confirmação extra (contar de novo) + PIN
//   do gerente: acima do limite configurável da loja
//   (`stores.settings.pdv_opening_amount_limit`, editável em
//   Configurações; ausente/inválido = R$ 1.000). Não é trava dura:
//   com o PIN do gerente a loja legítima abre com o valor que for.
// - Valor muito ACIMA do último fechamento também pede: acima de
//   max(último + R$ 500, 3× o último). Só para cima de propósito:
//   abrir com menos que o fechamento é o normal (o dinheiro do dia
//   vai para o cofre e fica só o troco) — pedir PIN aí travaria a
//   rotina de toda manhã. O salto para cima é o erro de digitação
//   (zero a mais) que esta regra existe para pegar.
// - O servidor espelha a mesma leitura em `pdv_open_session`
//   (migration 20261219235000, arquivo): sem PIN válido de gerente,
//   a abertura alta é recusada também por chamada direta à API, e a
//   abertura entra na Auditoria com valor, operador e autorizador.
//
// Este módulo é a regra pura (testável sem Supabase).

/** Chave da config em stores.settings. */
export const OPENING_LIMIT_SETTINGS_KEY = "pdv_opening_amount_limit";

/** Limite padrão sem config: troco inicial acima disso pede gerente. */
export const DEFAULT_OPENING_AMOUNT_LIMIT = 1000;

/**
 * Teto duro do troco inicial (item 2, resíduos 23h): acima disso a
 * abertura é inválida e NÃO abre, nem com PIN de gerente — o limite
 * configurável é só o limiar que pede o PIN, não o teto. A tela
 * desabilita o botão e explica antes do PIN; o servidor recusa com
 * a mesma frase completa (invalid_opening_amount).
 */
export const MAX_OPENING_AMOUNT = 1_000_000;

/**
 * Lê o limite de troco inicial das settings da loja.
 * Ausente/inválido/zero/negativo volta ao padrão de R$ 1.000 — nunca
 * "sem limite" (era assim que R$ 999.999,99 passava em silêncio).
 */
export function parseOpeningLimit(settings: unknown): number {
  if (!settings || typeof settings !== "object") {
    return DEFAULT_OPENING_AMOUNT_LIMIT;
  }
  const raw = (settings as Record<string, unknown>)[
    OPENING_LIMIT_SETTINGS_KEY
  ];
  if (raw === null || raw === undefined || raw === "") {
    return DEFAULT_OPENING_AMOUNT_LIMIT;
  }
  const v = Number(raw);
  if (!Number.isFinite(v) || v <= 0) return DEFAULT_OPENING_AMOUNT_LIMIT;
  return v;
}

export type OpeningGuardReason = "valor_alto" | "acima_do_ultimo_fechamento";

export interface OpeningGuardResult {
  /** true = confirmação extra + PIN do gerente antes de abrir. */
  needsManagerPin: boolean;
  reasons: OpeningGuardReason[];
  /** true = acima do teto duro: não abre, nem com PIN. */
  invalid: boolean;
}

/**
 * A abertura com este troco precisa de confirmação extra + PIN?
 * Comparações em centavos (sem tropeçar em float) e estritas:
 * exatamente no limite, ou exatamente no salto tolerado, abre normal.
 */
export function openingGuard(input: {
  openingAmount: number;
  /** Limite configurável da loja (parseOpeningLimit). */
  limit: number;
  /** Valor contado no último fechamento (null = sem fechamento). */
  lastClosingAmount: number | null | undefined;
}): OpeningGuardResult {
  const amountCents = Math.round((Number(input.openingAmount) || 0) * 100);
  const limitCents = Math.round(
    (Number(input.limit) > 0 ? Number(input.limit) : DEFAULT_OPENING_AMOUNT_LIMIT) *
      100,
  );
  const reasons: OpeningGuardReason[] = [];
  if (amountCents > limitCents) reasons.push("valor_alto");
  const last = input.lastClosingAmount;
  if (last !== null && last !== undefined && Number.isFinite(Number(last))) {
    const lastCents = Math.round(Number(last) * 100);
    const jumpCents = Math.max(lastCents + 500_00, 3 * lastCents);
    if (amountCents > jumpCents) {
      reasons.push("acima_do_ultimo_fechamento");
    }
  }
  const invalid = amountCents > MAX_OPENING_AMOUNT * 100;
  return {
    // Acima do teto duro não há PIN que libere: a tela mostra o
    // alerta de valor inválido em vez do fluxo de autorização.
    needsManagerPin: !invalid && reasons.length > 0,
    reasons,
    invalid,
  };
}

/**
 * Texto do aviso na tela de abertura (sem revelar o último
 * fechamento). Com o limite formatado, a frase diz de onde saiu o
 * pedido de PIN: acima do limite da loja, gerente autoriza.
 */
export function openingGuardWarning(
  reasons: OpeningGuardReason[],
  formattedAmount: string,
  formattedLimit?: string,
): string {
  const limite = formattedLimit
    ? ` Acima do limite de ${formattedLimit} da loja, abrir pede o PIN de um gerente.`
    : "";
  if (reasons.includes("valor_alto") && reasons.includes("acima_do_ultimo_fechamento")) {
    return `Troco inicial de ${formattedAmount} é bem alto e bem acima do último fechamento. Confira a contagem: para abrir assim, um gerente precisa autorizar com o PIN.${limite}`;
  }
  if (reasons.includes("acima_do_ultimo_fechamento")) {
    return `Troco inicial de ${formattedAmount} está bem acima do último fechamento. Confira a contagem: para abrir assim, um gerente precisa autorizar com o PIN.${limite}`;
  }
  return `Troco inicial de ${formattedAmount} é bem alto. Confira a contagem: para abrir assim, um gerente precisa autorizar com o PIN.${limite}`;
}

/**
 * Frase completa do troco acima do teto duro — a mesma história na
 * tela de abertura, no card de Configurações e no erro do servidor:
 * o limite configurável é o limiar do PIN; o máximo não abre.
 */
export function openingAmountInvalidWarning(input: {
  formattedAmount: string;
  formattedLimit: string;
  formattedMax: string;
}): string {
  return `Troco inicial de ${input.formattedAmount} está acima do máximo de ${input.formattedMax} e o caixa não abre com esse valor, nem com PIN de gerente. Confira a contagem (zero a mais?): acima do limite de ${input.formattedLimit} da loja a abertura já pede confirmação extra e PIN do gerente.`;
}
