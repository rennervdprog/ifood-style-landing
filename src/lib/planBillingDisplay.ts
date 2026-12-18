import { formatBRL } from "@/lib/utils";
import { pluralWord } from "@/lib/plural";

/**
 * Exibição trial × assinatura — fonte única de leitura (não altera dado).
 *
 * Regra real: Somente PDV tem teste grátis de 7 dias e depois custa
 * R$ 120/mês (o valor exibido vem de monthly_fee da loja, nunca hardcoded
 * aqui). Durante o teste, quem manda é `trial_ends_at`: o
 * `next_billing_date` cru pode estar ~30 dias à frente (ex.: o Super Admin
 * grava "mesmo dia do mês que vem" ao atribuir plano, mesmo com trial
 * ativo) e NÃO pode ser exibido como cobrança durante o teste — senão o
 * lojista lê "plano ativo por 30 dias" quando está em teste de 7.
 */

export interface PlanBillingInput {
  trialEndsAt?: string | null;
  nextBillingDate?: string | null;
  monthlyFee?: number | null;
  /** Injetável para teste; padrão: agora. */
  now?: Date;
}

export interface PlanBillingDisplay {
  state: "trial" | "active";
  /** Dias restantes do teste (só no trial; mínimo 1 enquanto ativo). */
  trialDaysLeft: number;
  trialEndsAt: string | null;
  /** Data da próxima cobrança a exibir (null no trial: ainda não há cobrança). */
  nextBillingDate: string | null;
  monthlyFee: number;
  /** "Teste grátis até 25/12, faltam 5 dias" / "Próxima cobrança em 25/01: R$ 120,00". */
  headline: string;
}

const DAY_MS = 1000 * 60 * 60 * 24;

export function formatDayMonth(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

/** "falta 1 dia" / "faltam 5 dias" — plural correto também no verbo. */
export function trialDaysLeftLabel(daysLeft: number): string {
  return daysLeft === 1 ? "falta 1 dia" : `faltam ${daysLeft} ${pluralWord(daysLeft, "dia")}`;
}

export function getPlanBillingDisplay(input: PlanBillingInput): PlanBillingDisplay {
  const now = input.now ?? new Date();
  const monthlyFee = Number(input.monthlyFee ?? 0);
  const trialEnd = input.trialEndsAt ? new Date(input.trialEndsAt) : null;
  const inTrial = !!trialEnd && !Number.isNaN(trialEnd.getTime()) && trialEnd > now;

  if (inTrial && trialEnd) {
    const trialDaysLeft = Math.max(1, Math.ceil((trialEnd.getTime() - now.getTime()) / DAY_MS));
    return {
      state: "trial",
      trialDaysLeft,
      trialEndsAt: input.trialEndsAt ?? null,
      nextBillingDate: null,
      monthlyFee,
      headline: `Teste grátis até ${formatDayMonth(trialEnd.toISOString())}, ${trialDaysLeftLabel(trialDaysLeft)}`,
    };
  }

  const nextBillingDate = input.nextBillingDate ?? null;
  const headline = nextBillingDate
    ? monthlyFee > 0
      ? `Próxima cobrança em ${formatDayMonth(nextBillingDate)}: ${formatBRL(monthlyFee)}`
      : `Próxima cobrança em ${formatDayMonth(nextBillingDate)}`
    : monthlyFee > 0
      ? `Mensalidade de ${formatBRL(monthlyFee)}`
      : "Sem mensalidade";
  return {
    state: "active",
    trialDaysLeft: 0,
    trialEndsAt: input.trialEndsAt ?? null,
    nextBillingDate,
    monthlyFee,
    headline,
  };
}
