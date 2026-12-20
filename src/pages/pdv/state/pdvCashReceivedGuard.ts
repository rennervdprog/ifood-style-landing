// Item 1 (19/12/2026, resíduos 23h) — valor recebido absurdo.
//
// Sintoma: venda de R$ 52,13 com "recebido" de R$ 10.000 (zero a
// mais na digitação) confirmava direto, com troco gigante na tela —
// e o valor recebido nem chegava ao servidor (o payload só levava
// payments[].amount = total), então não havia trava nem auditoria.
//
// Regra (mesmo molde do pdvOpeningGuard):
// - Faixa A (confirmação extra): recebido > 10× o total E > R$ 200.
//   A tela mostra total/recebido/troco e pede um checkbox explícito
//   antes de liberar o Confirmar. R$ 52,13 + R$ 100 passa direto
//   (troco R$ 47,87); + R$ 600 pede a confirmação.
// - Faixa B (confirmação + PIN do gerente + Auditoria): faixa A e
//   recebido acima do limite configurável da loja
//   (`stores.settings.pdv_cash_received_limit`, editável em
//   Configurações; ausente/inválido = R$ 1.000). R$ 52,13 +
//   R$ 10.000 ou R$ 999.999 cai aqui. Bootstrap sem gerente: só a
//   confirmação extra (não há PIN para pedir), e a Auditoria
//   registra sem autorizador — mesma regra da abertura.
// - Teto duro: recebido acima de R$ 1.000.000,00 é recusado na tela
//   e no servidor, com ou sem PIN (é erro de digitação, não venda).
// - O servidor espelha a regra em `pdv_assert_cash_received`
//   (migration 20261220000000, arquivo): faixa B sem PIN válido de
//   gerente é recusada também por chamada direta à API, e a venda
//   entra na Auditoria (recebido_acima_limite) com total, recebido,
//   troco, operador e autorizador. Antes de a migration ser
//   aplicada, a guarda da tela já vale; a auditoria do servidor, só
//   depois dela.
// - Faixa B NÃO entra na fila offline: o PIN do gerente nunca é
//   gravado no aparelho (localStorage). Sem conexão, a venda espera
//   a internet voltar — a tela avisa.
//
// Este módulo é a regra pura (testável sem Supabase).

/** Chave da config em stores.settings. */
export const CASH_RECEIVED_LIMIT_SETTINGS_KEY = "pdv_cash_received_limit";

/** Limite padrão sem config: faixa B acima disso pede gerente. */
export const DEFAULT_CASH_RECEIVED_LIMIT = 1000;

/** Teto duro do valor recebido: acima disso não confirma, nem com PIN. */
export const MAX_CASH_RECEIVED = 1_000_000;

/** Faixa A só existe acima deste piso (evita travar venda pequena). */
export const CASH_RECEIVED_CONFIRM_FLOOR = 200;

/** Faixa A: recebido maior que este múltiplo do total. */
export const CASH_RECEIVED_CONFIRM_MULTIPLIER = 10;

/**
 * Lê o limite de valor recebido das settings da loja.
 * Ausente/inválido/zero/negativo volta ao padrão de R$ 1.000 — nunca
 * "sem limite" (era assim que R$ 10.000 passava em silêncio).
 */
export function parseCashReceivedLimit(settings: unknown): number {
  if (!settings || typeof settings !== "object") {
    return DEFAULT_CASH_RECEIVED_LIMIT;
  }
  const raw = (settings as Record<string, unknown>)[
    CASH_RECEIVED_LIMIT_SETTINGS_KEY
  ];
  if (raw === null || raw === undefined || raw === "") {
    return DEFAULT_CASH_RECEIVED_LIMIT;
  }
  const v = Number(raw);
  if (!Number.isFinite(v) || v <= 0) return DEFAULT_CASH_RECEIVED_LIMIT;
  return v;
}

export type CashReceivedTier = "ok" | "confirm" | "manager" | "invalid";

export interface CashReceivedGuardResult {
  tier: CashReceivedTier;
  /** Faixa A ou B: checkbox de confirmação extra antes de confirmar. */
  needsConfirmation: boolean;
  /** Faixa B: além da confirmação, PIN do gerente + Auditoria. */
  needsManagerPin: boolean;
  /** Acima do teto duro: recusa, nem com PIN. */
  invalid: boolean;
  /** Troco em reais (recebido − total), nunca negativo aqui. */
  troco: number;
}

/**
 * O valor recebido nesta venda cai em qual faixa?
 * Comparações em centavos (sem tropeçar em float) e estritas:
 * exatamente 10× o total, exatamente R$ 200 ou exatamente no limite
 * da loja não sobe de faixa. Recebido vazio/zero (valor exato) e
 * recebido menor que o total (falta — regra própria da tela) são
 * "ok" aqui: esta guarda só trata o recebido absurdo para cima.
 */
export function cashReceivedGuard(input: {
  /** Total da venda (finalTotal). */
  total: number;
  /** Valor que o cliente entregou (null/0 = exato, sem troco). */
  cashReceived: number | null | undefined;
  /** Limite configurável da loja (parseCashReceivedLimit). */
  limit: number;
}): CashReceivedGuardResult {
  const totalCents = Math.round((Number(input.total) || 0) * 100);
  const receivedCents = Math.round((Number(input.cashReceived) || 0) * 100);
  const limitCents = Math.round(
    (Number(input.limit) > 0
      ? Number(input.limit)
      : DEFAULT_CASH_RECEIVED_LIMIT) * 100,
  );
  const troco = Math.max(receivedCents - totalCents, 0) / 100;

  if (receivedCents > MAX_CASH_RECEIVED * 100) {
    return {
      tier: "invalid",
      needsConfirmation: false,
      needsManagerPin: false,
      invalid: true,
      troco,
    };
  }
  const faixaA =
    receivedCents > CASH_RECEIVED_CONFIRM_MULTIPLIER * totalCents &&
    receivedCents > CASH_RECEIVED_CONFIRM_FLOOR * 100;
  if (!faixaA) {
    return {
      tier: "ok",
      needsConfirmation: false,
      needsManagerPin: false,
      invalid: false,
      troco,
    };
  }
  if (receivedCents > limitCents) {
    return {
      tier: "manager",
      needsConfirmation: true,
      needsManagerPin: true,
      invalid: false,
      troco,
    };
  }
  return {
    tier: "confirm",
    needsConfirmation: true,
    needsManagerPin: false,
    invalid: false,
    troco,
  };
}

/**
 * Texto do alerta na tela de pagamento/comanda. Sempre com total,
 * recebido e troco formatados — é a conta que o operador confere
 * antes de confirmar (zero a mais aparece na hora).
 */
export function cashReceivedWarning(input: {
  tier: CashReceivedTier;
  formattedTotal: string;
  formattedReceived: string;
  formattedTroco: string;
  formattedLimit: string;
  formattedMax: string;
}): string {
  const conta = `Total ${input.formattedTotal}, recebido ${input.formattedReceived}, troco ${input.formattedTroco}.`;
  if (input.tier === "invalid") {
    return `Valor recebido acima do máximo de ${input.formattedMax}. ${conta} Confira o valor digitado: acima do máximo a venda não confirma, nem com PIN de gerente.`;
  }
  if (input.tier === "manager") {
    return `Valor recebido muito alto para esta venda. ${conta} Acima do limite de ${input.formattedLimit} da loja, confirmar pede a conferência abaixo e o PIN de um gerente, e fica registrado na Auditoria.`;
  }
  return `Valor recebido muito alto para esta venda. ${conta} Confira se não entrou um zero a mais e confirme abaixo para liberar o recebimento.`;
}

/** Motivo curto no rodapé, junto do botão Confirmar desabilitado. */
export function cashReceivedFooterReason(input: {
  tier: CashReceivedTier;
  confirmed: boolean;
  formattedMax: string;
}): string | null {
  if (input.tier === "invalid") {
    return `Recebido acima do máximo de ${input.formattedMax}: corrija o valor para confirmar.`;
  }
  if (input.tier === "manager") {
    return input.confirmed
      ? "Valor recebido muito alto: ao confirmar, um gerente autoriza com o PIN."
      : "Confirme o valor recebido acima para liberar — um gerente autoriza com o PIN.";
  }
  if (input.tier === "confirm" && !input.confirmed) {
    return "Confirme o valor recebido acima para liberar o recebimento.";
  }
  return null;
}
