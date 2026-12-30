/**
 * Motivo do desconto e do cancelamento de item (pacote P0, PR 2).
 *
 * Fonte única da lista curta no front — o servidor valida a mesma
 * lista fechada em `pdv_validate_discount_reason` e recusa desconto
 * sem motivo. Decisão aprovada: motivo obrigatório sempre que
 * desconto > 0, mesmo dentro do limite e sem PIN. A lista de
 * cancelar VENDA continua própria (PdvCancelSaleDialog).
 */

export const PDV_DISCOUNT_REASONS = [
  { category: "negociacao", label: "Negociação" },
  { category: "promocao", label: "Promoção" },
  { category: "erro_preco", label: "Erro de preço" },
  { category: "cliente_fiel", label: "Cliente fiel" },
  { category: "outro", label: "Outro" },
] as const;

export type PdvDiscountReasonCategory =
  (typeof PDV_DISCOUNT_REASONS)[number]["category"];

export interface PdvDiscountReason {
  category: PdvDiscountReasonCategory | null;
  text: string;
}

export const EMPTY_DISCOUNT_REASON: PdvDiscountReason = {
  category: null,
  text: "",
};

export function isDiscountReasonCategory(
  value: unknown,
): value is PdvDiscountReasonCategory {
  return PDV_DISCOUNT_REASONS.some((r) => r.category === value);
}

export function discountReasonLabel(
  category: string | null | undefined,
): string | null {
  return (
    PDV_DISCOUNT_REASONS.find((r) => r.category === category)?.label ?? null
  );
}

/** Motivo completo para gravar: categoria da lista e, em "outro", texto. */
export function isDiscountReasonValid(
  reason: PdvDiscountReason | null | undefined,
): boolean {
  if (!reason || !isDiscountReasonCategory(reason.category)) return false;
  if (reason.category === "outro") return reason.text.trim().length >= 3;
  return true;
}

/** Texto do motivo como vai para a Auditoria ("Negociação", "Outro: …"). */
export function discountReasonAuditText(
  reason: PdvDiscountReason | null | undefined,
): string | null {
  if (!isDiscountReasonValid(reason)) return null;
  const label = discountReasonLabel(reason!.category)!;
  const text = reason!.text.trim();
  return text ? `${label}: ${text}` : label;
}

/** Payload das RPCs: categoria + texto (texto vazio vira null). */
export function discountReasonPayload(
  reason: PdvDiscountReason | null | undefined,
): { category: string | null; text: string | null } {
  return {
    category: reason?.category ?? null,
    text: reason?.text.trim() ? reason.text.trim() : null,
  };
}

/**
 * Texto do desconto no detalhe da venda (Histórico): motivo e, quando
 * houve PIN, quem autorizou — "Negociação · autorizado por Gerente".
 * Venda legada sem motivo e sem autorizador: null (linha como antes).
 */
export function discountDetailText(
  category: string | null | undefined,
  text: string | null | undefined,
  authorizerName?: string | null,
): string | null {
  const label = discountReasonLabel(category);
  const reason = label
    ? text?.trim()
      ? `${label}: ${text.trim()}`
      : label
    : null;
  const authorizer = authorizerName?.trim()
    ? `autorizado por ${authorizerName.trim()}`
    : null;
  return [reason, authorizer].filter(Boolean).join(" · ") || null;
}
