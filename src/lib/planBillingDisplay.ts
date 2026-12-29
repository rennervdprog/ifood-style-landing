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
  planType?: string | null;
  /** Último pagamento confirmado; sem ele e sem trial, pdv_only está pendente. */
  lastBilledAt?: string | null;
  /** false = assinatura cancelada/inativa (store_plans.is_active). */
  isActive?: boolean | null;
  /** Injetável para teste; padrão: agora. */
  now?: Date;
}

/** Estado único da loja (P0): cadastro, Meu Plano, banner e bloqueio leem daqui. */
export type StoreAccessState =
  | "trial_ativo"
  | "trial_expirado"
  | "aguardando_pagamento"
  | "assinatura_ativa"
  | "assinatura_cancelada";

export interface PlanBillingDisplay {
  state: "trial" | "pending_subscription" | "active";
  accessState: StoreAccessState;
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

// Datas sempre em America/Sao_Paulo: o fim do teste não pode mudar de dia
// conforme o fuso do aparelho.
const TZ = "America/Sao_Paulo";

export function formatDayMonth(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: TZ });
}

export function formatDayMonthYear(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: TZ,
  });
}

/**
 * Texto sem ambiguidade do último dia do teste (Meu Plano/banner):
 * nada é cobrado automaticamente; o lojista decide assinar ou parar.
 */
export function trialEndExplanation(trialEndsAt: string, monthlyFee: number): string {
  const fee = monthlyFee > 0 ? ` (${formatBRL(monthlyFee)}/mês)` : "";
  return `Seu teste grátis vai até ${formatDayMonthYear(trialEndsAt)}. Nesse dia você decide: assina por Pix${fee} para continuar ou para sem dever nada. Nada é cobrado automaticamente.`;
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

  // Pagou antecipado ainda no trial: já é assinatura ativa (o mês
  // conta do fim do trial na liquidação), não "teste grátis".
  if (inTrial && trialEnd && !input.lastBilledAt) {
    const trialDaysLeft = Math.max(1, Math.ceil((trialEnd.getTime() - now.getTime()) / DAY_MS));
    return {
      state: "trial",
      accessState: "trial_ativo",
      trialDaysLeft,
      trialEndsAt: input.trialEndsAt ?? null,
      nextBillingDate: null,
      monthlyFee,
      headline: `Teste grátis até ${formatDayMonthYear(trialEnd.toISOString())}, ${trialDaysLeftLabel(trialDaysLeft)}.${monthlyFee > 0 ? ` Depois, ${formatBRL(monthlyFee)}/mês.` : ""}`,
    };
  }

  // Somente PDV sem trial vigente e sem pagamento confirmado (ex.:
  // documento que já usou o teste): assinatura pendente. O
  // next_billing_date cru (+30d do default da coluna) NÃO é cobrança
  // nem prova de assinatura ativa.
  if (input.planType === "pdv_only" && monthlyFee > 0 && !input.lastBilledAt) {
    return {
      state: "pending_subscription",
      // Trial que existiu e venceu ≠ documento que nunca teve trial:
      // os dois aguardam Pix, mas a tela conta histórias diferentes.
      accessState: trialEnd ? "trial_expirado" : "aguardando_pagamento",
      trialDaysLeft: 0,
      trialEndsAt: input.trialEndsAt ?? null,
      nextBillingDate: null,
      monthlyFee,
      headline: `Assinatura pendente: assine por ${formatBRL(monthlyFee)}/mês para liberar o PDV.`,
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
    accessState: input.isActive === false ? "assinatura_cancelada" : "assinatura_ativa",
    trialDaysLeft: 0,
    trialEndsAt: input.trialEndsAt ?? null,
    nextBillingDate,
    monthlyFee,
    headline,
  };
}
