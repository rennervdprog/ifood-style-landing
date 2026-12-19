// Item 2 (reteste 19/12/2026) — fonte única do limite de desconto sem
// PIN do gerente.
//
// Antes o limite era 10% fixo no código (carrinho, comandas, pedido
// manual, servidor) e Configurações não mostrava nada — o lojista lia
// "sem limite" numa tela e "acima de 10% pede PIN" na outra. Agora a
// regra mora em `stores.settings.pdv_discount_manager_limit_pct`
// (ausente/inválido = 10%, o padrão de sempre) e TODAS as telas leem
// daqui: carrinho, fechamento de comanda, pedido manual, checkout,
// Auditoria e o card de Configurações que edita o valor. O servidor
// espelha a mesma leitura em `pdv_assert_discount_manager_pin`
// (migration 20261219190000, ainda não aplicada — até lá o servidor
// segue exigindo PIN acima de 10%, então baixar o limite na tela só
// passa a valer de verdade depois da migration; subir acima de 10%
// também. O card avisa isso quando salva pelo caminho antigo).

export const DISCOUNT_LIMIT_SETTINGS_KEY = "pdv_discount_manager_limit_pct";

/** Padrão histórico: até 10% sem PIN, acima pede PIN do gerente. */
export const DEFAULT_DISCOUNT_MANAGER_LIMIT_PCT = 10;

/**
 * Lê o limite (%) das settings da loja. Ausente, não numérico ou fora
 * de 0–100 volta ao padrão de 10% — nunca "sem limite". 0 é válido:
 * qualquer desconto pede PIN.
 */
export function parseDiscountLimitPct(
  settings: Record<string, unknown> | null | undefined,
): number {
  const raw = settings?.[DISCOUNT_LIMIT_SETTINGS_KEY];
  if (raw === null || raw === undefined || raw === "") {
    return DEFAULT_DISCOUNT_MANAGER_LIMIT_PCT;
  }
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 0 || v > 100) {
    return DEFAULT_DISCOUNT_MANAGER_LIMIT_PCT;
  }
  return v;
}

/** "10%" / "7,5%" — texto único usado em todas as telas. */
export function formatDiscountLimitPct(limitPct: number): string {
  const v = Number.isFinite(limitPct) ? limitPct : DEFAULT_DISCOUNT_MANAGER_LIMIT_PCT;
  const text = Number.isInteger(v)
    ? String(v)
    : v.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
  return `${text}%`;
}

/**
 * true quando o desconto passa do limite e exige PIN do gerente.
 * Tolerância de 1 centavo, igual à do servidor
 * (`pdv_assert_discount_manager_pin`).
 */
export function discountNeedsManagerPin(params: {
  subtotal: number;
  discountAmount: number;
  limitPct: number;
}): boolean {
  const subtotal = Number(params.subtotal) || 0;
  const discount = Number(params.discountAmount) || 0;
  if (subtotal <= 0 || discount <= 0) return false;
  return discount > (subtotal * params.limitPct) / 100 + 0.01;
}
