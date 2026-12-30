// Item 3 (100% funcional, 19/12/2026) — fechamento cego sem tolerância.
//
// Regra única, sem tolerância escondida: diferença de exatamente
// R$ 0,00 é "conferido"; qualquer centavo a mais ou a menos é
// divergência, mostra o valor exato com sinal e exige justificativa
// escrita + PIN do gerente para fechar (o PIN já era exigido em todo
// fechamento; a justificativa é o que faltava na divergência).
//
// A comparação é em CENTAVOS inteiros: contado e esperado são valores
// em reais com 2 casas, então arredondar cada lado para centavos só
// remove ruído de ponto flutuante (49,75 - 49,75 = 0,00000000000001) —
// não é tolerância: -R$ 0,01 continua sendo -1 centavo, divergência.

export type ClosingStatus = "conferido" | "falta" | "sobra";

export interface ClosingClassification {
  /** Diferença em centavos inteiros (contado − esperado). */
  diffCents: number;
  /** Diferença em reais, exata no centavo (diffCents / 100). */
  diffAmount: number;
  status: ClosingStatus;
  /** true só quando a diferença é exatamente zero. */
  isOk: boolean;
  /** Divergência (≠ 0) exige justificativa escrita. */
  requiresJustification: boolean;
  /** Rótulo curto para a tela/cupom. */
  label: "Conferido" | "Divergência — falta" | "Divergência — sobra";
}

/** Reais → centavos inteiros (arredonda a fração de centavo do float). */
export function toCents(value: number): number {
  return Math.round((Number(value) || 0) * 100);
}

function classifyCents(diffCents: number): ClosingClassification {
  const status: ClosingStatus =
    diffCents === 0 ? "conferido" : diffCents < 0 ? "falta" : "sobra";
  return {
    diffCents,
    diffAmount: diffCents / 100,
    status,
    isOk: diffCents === 0,
    requiresJustification: diffCents !== 0,
    label:
      status === "conferido"
        ? "Conferido"
        : status === "falta"
          ? "Divergência — falta"
          : "Divergência — sobra",
  };
}

/** Classifica pelo contado × esperado (tela de fechamento cego). */
export function classifyClosing(
  countedAmount: number,
  expectedAmount: number,
): ClosingClassification {
  return classifyCents(toCents(countedAmount) - toCents(expectedAmount));
}

/** Classifica uma diferença já calculada (relatório do turno, cupom Z). */
export function classifyClosingDiff(diffAmount: number): ClosingClassification {
  return classifyCents(toCents(diffAmount));
}

/**
 * Justificativa válida para fechar com divergência: texto de verdade,
 * não um espaço ou um caractere solto. Sem divergência, não é pedida.
 */
export function isValidClosingJustification(
  classification: ClosingClassification,
  justification: string | null | undefined,
): boolean {
  if (!classification.requiresJustification) return true;
  return (justification ?? "").trim().length >= 3;
}

/**
 * PIN do gerente no fechamento: só com divergência E interruptor
 * "fechar_com_diferenca" ligado — idêntico ao servidor. Interruptor
 * desligado ou diferença zero fecha sem PIN (justificativa continua
 * obrigatória na divergência).
 */
export function closingManagerPinRequired(
  classification: ClosingClassification,
  managerPinForDifference: boolean,
): boolean {
  return classification.requiresJustification && managerPinForDifference;
}

/** PIN de gerente válido para avançar: 4 a 8 dígitos (regra do servidor). */
export function isValidManagerPin(pin: string | null | undefined): boolean {
  return /^[0-9]{4,8}$/.test((pin ?? "").trim());
}

/** Destino da divergência (PR 3 do P0): quebra encerra ali;
 * próximo turno vira pendência nomeada ao lado da conta. */
export type ClosingDisposition = "quebra_caixa" | "proximo_turno";

export const CLOSING_DISPOSITION_LABELS: Record<ClosingDisposition, string> = {
  quebra_caixa: "Quebra de caixa",
  proximo_turno: "Pendência para o próximo turno",
};

export function closingDispositionLabel(
  disposition: string | null | undefined,
): string | null {
  if (disposition === "quebra_caixa" || disposition === "proximo_turno") {
    return CLOSING_DISPOSITION_LABELS[disposition];
  }
  return null;
}

/** Destino obrigatório em toda divergência; zero não pede nada. */
export function isValidClosingDisposition(
  classification: ClosingClassification,
  disposition: ClosingDisposition | null | undefined,
): boolean {
  if (!classification.requiresJustification) return true;
  return disposition === "quebra_caixa" || disposition === "proximo_turno";
}

/**
 * Valor efetivo da pendência em centavos: destino gravado (ou a
 * diferença original) + ajustes pós-fechamento. Nunca entra no
 * esperado do turno novo — vive ao lado da conta, nomeado.
 */
export function closingPendencyCents(session: any): number {
  const base =
    session?.closing_disposition_amount_cents != null
      ? Number(session.closing_disposition_amount_cents)
      : toCents(Number(session?.closing_difference) || 0);
  return base + (Number(session?.closing_adjustment_cents) || 0);
}

/** Pendência aberta: próximo turno não resolvido, ou ajuste
 * pós-fechamento sem destino ainda não resolvido. */
export function isOpenClosingPendency(session: any): boolean {
  if (!session || session.status !== "closed") return false;
  if (session.closing_disposition_resolved_at) return false;
  const adjustment = Number(session.closing_adjustment_cents) || 0;
  const isPendency =
    session.closing_disposition === "proximo_turno" ||
    (session.closing_disposition == null && adjustment !== 0);
  return isPendency && closingPendencyCents(session) !== 0;
}
