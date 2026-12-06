/**
 * Regras de repasse — fonte única de verdade para prazos, limiares e labels.
 * Qualquer texto/número sobre suspensão, bloqueio ou cobrança automática deve vir daqui.
 */
export const REPASSE_RULES = {
  /** Prazo desde a cobrança pendente mais antiga para bloqueio por não-pagamento. */
  SUSPENSION_DAYS: 30,
  /** Teto (BRL): saldo >= teto na rodada de segunda bloqueia a loja até quitar. */
  BLOCK_THRESHOLD_BRL: 500,
  /** Saldo mínimo (BRL) para geração automática de PIX na segunda-feira. */
  MIN_AUTO_CHARGE_BRL: 150,
  /** Dia da semana da cobrança automática (0=Dom .. 1=Seg). */
  WEEKLY_CHARGE_WEEKDAY: 1,
} as const;

export const REPASSE_LABELS = {
  title: "Repasse",
  pendingTitle: "Repasse pendente",
  pixTitle: "Repasse — pagamento via PIX",
  breakdown: {
    comissao: "Comissão do plano",
    taxaOperacional: "Pedidos pagos em PIX",
    pdv: "Taxa do PDV",
    splitEntrega: "Taxa das entregas",
  },
} as const;
