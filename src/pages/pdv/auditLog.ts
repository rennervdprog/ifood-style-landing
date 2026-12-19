import { supabase } from "@/integrations/supabase/client";

// Item 2 (auditoria, 19/12/2026) — registro de eventos sensíveis do PDV.
//
// Fonte nova: tabela `pdv_audit_events` + RPC `pdv_log_audit_event`
// (migration unificada 20261219140000_pdv_operador_comum_itens_1_a_7, NÃO aplicada). Enquanto a
// migration não é aplicada, a RPC não existe e este helper engole o
// erro em silêncio: a ação do caixa nunca falha por causa da
// auditoria, e a tela de Auditoria continua mostrando as fontes que
// já existem (movimentos, cancelamentos, sessões, desconto em pedidos).
// Depois de aplicar, os eventos abaixo passam a ser gravados com
// data/hora, loja, operador, autorizador, valor, motivo e referência.

export type PdvAuditEventType =
  | "sangria"
  | "suprimento"
  | "desconto_acima_limite"
  | "remover_item"
  | "limpar_venda"
  | "cancelar_venda"
  | "abrir_caixa"
  | "fechar_caixa"
  | "alterar_preco"
  | "ajustar_estoque"
  | "produto_criado"
  | "produto_editado"
  | "produto_excluido"
  | "operador_criado"
  | "operador_editado"
  | "operador_desativado"
  | "operador_ativado"
  | "pin_recusado"
  | "backoffice_liberado"
  | "barcode_link"
  | "barcode_change";

export const AUDIT_EVENT_LABELS: Record<string, string> = {
  sangria: "Sangria",
  suprimento: "Suprimento",
  desconto_acima_limite: "Desconto acima do limite",
  remover_item: "Item removido da venda",
  limpar_venda: "Venda limpa",
  cancelar_venda: "Venda cancelada",
  abrir_caixa: "Caixa aberto",
  fechar_caixa: "Caixa fechado",
  alterar_preco: "Preço alterado",
  ajustar_estoque: "Estoque ajustado",
  produto_criado: "Produto criado",
  produto_editado: "Produto editado",
  produto_excluido: "Produto excluído",
  operador_criado: "Operador criado",
  operador_editado: "Operador editado",
  operador_desativado: "Operador desativado",
  operador_ativado: "Operador ativado",
  pin_recusado: "PIN recusado",
  backoffice_liberado: "Backoffice liberado por PIN",
  barcode_link: "Código de barras vinculado",
  barcode_change: "Código de barras trocado",
  gaveta_alerta_teto: "Gaveta acima do limite",
  gaveta_bloqueio_dinheiro: "Dinheiro bloqueado (gaveta acima do dobro do teto)",
  gaveta_liberacao_gerente: "Gerente liberou dinheiro acima do teto",
  cancelamento: "Venda cancelada",
};

export interface PdvAuditEventInput {
  storeId: string;
  eventType: PdvAuditEventType;
  operatorId?: string | null;
  operatorName?: string | null;
  authorizedById?: string | null;
  authorizedByName?: string | null;
  amount?: number | null;
  reason?: string | null;
  detail?: string | null;
  /** Referência da venda/caixa/produto/operador quando houver. */
  referenceId?: string | null;
  sessionId?: string | null;
}

/**
 * Grava o evento sensível. Fire-and-forget tolerante: sem a migration
 * aplicada (RPC inexistente) ou sem rede, resolve sem lançar — nunca
 * bloqueia nem desfaz a ação autorizada no caixa.
 */
export async function logPdvAuditEvent(input: PdvAuditEventInput): Promise<void> {
  if (!input.storeId) return;
  try {
    await supabase.rpc("pdv_log_audit_event" as any, {
      _payload: {
        store_id: input.storeId,
        event_type: input.eventType,
        operator_id: input.operatorId ?? null,
        operator_name: input.operatorName ?? null,
        authorized_by_operator_id: input.authorizedById ?? null,
        authorized_by_name: input.authorizedByName ?? null,
        amount: input.amount ?? null,
        reason: input.reason ?? null,
        detail: input.detail ?? null,
        reference_id: input.referenceId ?? null,
        session_id: input.sessionId ?? null,
      },
    } as any);
  } catch {
    // Pré-migration / offline: a auditoria legada segue valendo.
  }
}

/** Item normalizado da tela de Auditoria (todas as fontes). */
export interface AuditItem {
  id: string;
  kind: string;
  at: string;
  operatorName: string;
  authorizedByName?: string;
  detail: string;
  amount: number | null;
  referenceId?: string | null;
}

/**
 * Junta as fontes da auditoria sem duplicar: o mesmo fato pode existir
 * na tabela nova (com autorizador) e na fonte legada (movimento,
 * cancelamento, sessão, pedido com desconto). Dedup por
 * tipo+referência, preferindo o item que traz autorizador.
 */
export function mergeAuditItems(sources: AuditItem[][]): AuditItem[] {
  const byKey = new Map<string, AuditItem>();
  const loose: AuditItem[] = [];
  for (const list of sources) {
    for (const item of list) {
      if (!item.referenceId) {
        loose.push(item);
        continue;
      }
      const key = `${item.kind}:${item.referenceId}`;
      const prev = byKey.get(key);
      if (!prev || (!prev.authorizedByName && item.authorizedByName)) {
        byKey.set(key, item);
      }
    }
  }
  return [...byKey.values(), ...loose].sort(
    (a, b) => new Date(b.at).getTime() - new Date(a.at).getTime(),
  );
}
