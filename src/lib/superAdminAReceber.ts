// Helpers puros do A Receber redesenhado (Fase 5, super-admin-teste).
//
// O A Receber soma os 4 tipos de dívida no total (R$ 64,60 em 27/10/2026)
// — diferente do Consolidado, que soma só comissão + taxa de entrega e
// mostra o PDV separado. É o cálculo de hoje, mantido por decisão do
// Renner (protótipo aprovado "como está", 28/10 ~06:33).
//
// Duas correções de rótulo/contagem vivem aqui (só no Teste):
// - a taxa de entrega é R$ 0,99 — a tela original escreve "R$2/entrega"
//   no herói e na mensagem do WhatsApp (erro pré-existente; o original
//   mantém o rótulo errado até o Teste virar a tela oficial);
// - a contagem de entregas só existe quando o saldo é múltiplo exato
//   de R$ 0,99 (ver exactDeliveryCount em superAdminConsolidado.ts).

import { brl } from "@/components/finance/financeExport";
import { exactDeliveryCount } from "@/lib/superAdminConsolidado";

export type ReceivableKind = "mensalidade" | "comissao" | "entrega_fee" | "pdv_fee";

/** Rótulo correto da taxa de entrega (a original escreve "R$2/entrega"). */
export const DELIVERY_FEE_LABEL = "R$ 0,99/entrega";

export const KIND_LABEL: Record<ReceivableKind, string> = {
  mensalidade: "Mensalidade",
  comissao: "Comissão",
  entrega_fee: "Taxa de entrega",
  pdv_fee: "PDV",
};

/** Artigo para a frase de confirmação: "da taxa de entrega", "do PDV". */
const KIND_ARTICLE: Record<ReceivableKind, string> = {
  mensalidade: "da mensalidade",
  comissao: "da comissão",
  entrega_fee: "da taxa de entrega",
  pdv_fee: "do PDV",
};

/** Título do modal de confirmação por tipo ("Baixar PDV?" maiúsculo). */
const KIND_CONFIRM_TITLE: Record<ReceivableKind, string> = {
  mensalidade: "Baixar mensalidade?",
  comissao: "Baixar comissão?",
  entrega_fee: "Baixar taxa de entrega?",
  pdv_fee: "Baixar PDV?",
};

export interface StoreReceivable {
  store_id: string;
  name: string;
  plan_type: string;
  phone?: string | null;
  mensalidade: number;
  mensalidade_overdue_days: number;
  comissao: number;
  entrega_fee: number;
  pdv_fee: number;
  total: number;
  pending_invoice_reference?: string | null;
}

export interface MarkPaidConfirm {
  title: string;
  storeName: string;
  kindLabel: string;
  amountLabel: string;
  /** Referência da fatura Pix pendente — só mensalidade com fatura. */
  reference: string | null;
  /** Consequências da baixa, uma por linha do modal. */
  consequences: string[];
}

/**
 * Texto do modal de confirmação antes da baixa manual ("Pago") —
 * preview aprovado pelo Renner em 30/12/2026 ("Aprovado, implementa
 * assim"). O toque em "Pago" só abre o modal; a baixa só acontece no
 * "Confirmar baixa". O modal mostra loja, tipo, valor e — na
 * mensalidade com fatura pendente — a referência, e lista o que a
 * baixa faz antes de acontecer.
 *
 * Mensalidade SEM referência pendente: texto honesto, sem inventar
 * referência e sem prometer cancelamento de Pix que não existe —
 * só o recebido por fora e o vencimento andando um mês.
 */
export function buildMarkPaidConfirm(
  row: StoreReceivable,
  kind: ReceivableKind,
  amount: number
): MarkPaidConfirm {
  const received = `Você confirma que já recebeu ${brl(amount)} por fora do Pix.`;
  const reference =
    kind === "mensalidade" ? row.pending_invoice_reference || null : null;
  let consequences: string[];
  if (kind === "mensalidade") {
    consequences = reference
      ? [
          received,
          `A cobrança Pix ${reference} será cancelada e deixa de ser pagável.`,
          "O vencimento anda um mês.",
          "Se esse Pix for pago depois, o valor vira crédito para a loja.",
        ]
      : [received, "O vencimento anda um mês."];
  } else {
    consequences = [
      received,
      `O saldo ${KIND_ARTICLE[kind]} zera.`,
      "A baixa fica registrada como recebido por fora do Pix.",
    ];
  }
  return {
    title: KIND_CONFIRM_TITLE[kind],
    storeName: row.name,
    kindLabel: KIND_LABEL[kind],
    amountLabel: brl(amount),
    reference,
    consequences,
  };
}

/**
 * Origem legível de um tipo de dívida, para a linha do cartão da loja.
 * Taxa de entrega: "30 entregas a R$ 0,99" quando o saldo é múltiplo
 * exato; "Saldo acumulado da taxa" quando é residual (a contagem não
 * pode ser derivada — ex.: Pastelão, R$ 6,00).
 */
export function receivableKindOrigin(row: StoreReceivable, kind: ReceivableKind): string {
  switch (kind) {
    case "entrega_fee": {
      const n = exactDeliveryCount(row.entrega_fee);
      return n !== null
        ? `${n} ${n === 1 ? "entrega" : "entregas"} a R$ 0,99`
        : "Saldo acumulado da taxa";
    }
    case "mensalidade":
      if (row.pending_invoice_reference) return row.pending_invoice_reference;
      return row.mensalidade_overdue_days > 0
        ? `Vencida há ${row.mensalidade_overdue_days}d`
        : "Mensalidade do plano";
    case "comissao":
      return "% sobre vendas físicas (dinheiro/cartão)";
    case "pdv_fee":
      return "Acumulado das vendas de balcão";
  }
}

/**
 * Mensagem pronta da cobrança via WhatsApp — o MESMO texto de hoje,
 * com UMA correção: "Taxa R$ 0,99/entrega" (a original diz "R$2").
 */
export function buildWhatsAppMessage(row: StoreReceivable): string {
  const parts: string[] = [];
  if (row.mensalidade > 0)
    parts.push(
      `• Mensalidade: ${brl(row.mensalidade)}${row.mensalidade_overdue_days > 0 ? ` (${row.mensalidade_overdue_days}d atraso)` : ""}`
    );
  if (row.comissao > 0) parts.push(`• Comissão: ${brl(row.comissao)}`);
  if (row.entrega_fee > 0) parts.push(`• Taxa ${DELIVERY_FEE_LABEL}: ${brl(row.entrega_fee)}`);
  if (row.pdv_fee > 0) parts.push(`• PDV: ${brl(row.pdv_fee)}`);
  return `Olá ${row.name}! 👋\n\nValores pendentes na plataforma:\n${parts.join("\n")}\n\nTotal: *${brl(row.total)}*\n\nQualquer dúvida estamos à disposição!`;
}
