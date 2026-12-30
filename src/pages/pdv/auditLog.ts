import { supabase } from "@/integrations/supabase/client";
import { formatStockDelta } from "@/pages/pdv/state/stockSegment";

// Item 2 (auditoria, 19/12/2026) — registro de eventos sensíveis do PDV.
//
// Fonte: tabela `pdv_audit_events` + RPC `pdv_log_audit_event`
// (migration unificada 20261219140000, aplicada em 19/12/2026). Os
// tipos `limite_desconto_alterado` e `teto_gaveta_alterado` entram no
// CHECK/whitelist só com a migration 20261219190000 (reteste): até ela
// ser aplicada, gravar esses dois falha em silêncio aqui — a ação do
// caixa nunca falha por causa da auditoria. Os eventos são gravados
// com data/hora, loja, operador, autorizador, valor, motivo e
// referência; a tela de Auditoria junta também as fontes legadas
// (movimentos, cancelamentos, sessões, desconto em pedidos).
//
// Item 4 (100% funcional, 19/12/2026) — auditoria limpa:
// - evento único por ação: mergeAuditItems junta o mesmo fato vindo
//   do trigger do banco, do registro do front e da fonte legada
//   (desconto autorizado × pedido, operador criado trigger × front,
//   sangria RPC × front × movimento), sem apagar repetições legítimas
//   (PIN recusado várias vezes continua várias linhas);
// - português simples: nenhum código cru em inglês chega à tela
//   (pin_mismatch, retirada_dono, in/out/loss viram texto legível);
// - unidade certa: amount nem sempre é dinheiro — estoque é kg/un,
//   limite de desconto é %, preço por peso é R$/kg. Quem grava pode
//   declarar `unit`; para linhas antigas a unidade é inferida pelo
//   tipo do evento (e, no estoque, pela unidade do produto).

export type PdvAuditEventType =
  | "sangria"
  | "suprimento"
  | "desconto_venda"
  | "desconto_acima_limite"
  | "remover_item"
  | "limpar_venda"
  | "cancelar_venda"
  | "abrir_caixa"
  | "fechar_caixa"
  | "pendencia_caixa_resolvida"
  | "ajuste_fechamento"
  | "recontagem_caixa"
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
  | "barcode_change"
  | "limite_desconto_alterado"
  | "teto_gaveta_alterado"
  | "recebido_acima_limite"
  | "segmento_alterado"
  | "gerente_pin_config_alterada"
  | "onboarding_concluido";

/** Unidade do campo amount. Sem unidade declarada, infere pelo tipo. */
export type AuditAmountUnit = "brl" | "kg" | "un" | "pct" | "brl_kg";

export const AUDIT_EVENT_LABELS: Record<string, string> = {
  sangria: "Sangria",
  suprimento: "Suprimento",
  desconto_venda: "Desconto na venda",
  desconto_acima_limite: "Desconto acima do limite",
  remover_item: "Item removido da venda",
  limpar_venda: "Venda limpa",
  cancelar_venda: "Venda cancelada",
  abrir_caixa: "Caixa aberto",
  fechar_caixa: "Caixa fechado",
  pendencia_caixa_resolvida: "Pendência de fechamento resolvida",
  ajuste_fechamento: "Ajuste pós-fechamento",
  recontagem_caixa: "Recontagem do fechamento",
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
  limite_desconto_alterado: "Limite de desconto alterado",
  teto_gaveta_alterado: "Teto de gaveta alterado",
  recebido_acima_limite: "Valor recebido acima do limite",
  segmento_alterado: "Segmento da loja alterado",
  gerente_pin_config_alterada: "Configuração de PIN do gerente alterada",
  onboarding_concluido: "Loja começou a vender",
  gaveta_alerta_teto: "Gaveta acima do limite",
  gaveta_bloqueio_dinheiro: "Dinheiro bloqueado (gaveta acima do dobro do teto)",
  gaveta_liberacao_gerente: "Gerente liberou dinheiro acima do teto",
  cancelamento: "Venda cancelada",
  // Boutique (limpeza 20/12/2026, item 2): sem estes rótulos o evento
  // caía em "Registro do caixa" e o detalhe cru era a única pista.
  troca_boutique: "Troca boutique",
  devolucao_boutique: "Devolução boutique",
  vale_credito_gerado: "Vale-crédito gerado",
  vale_credito_resgatado: "Vale-crédito resgatado",
  vale_credito_estornado: "Vale-crédito estornado",
  vale_credito_cancelado: "Vale-crédito cancelado",
  vale_credito_expirado: "Vale-crédito expirado",
  reembolso_boutique: "Reembolso boutique",
  reembolso_itens: "Reembolso de itens",
  reembolso_cancelado: "Reembolso cancelado",
  pagamento_parcial_comanda: "Pagamento parcial da comanda",
  estorno_pagamento_parcial: "Estorno de pagamento parcial",
  desconto_comanda: "Desconto da comanda",
  item_comanda_remocao_recusada: "Remoção de item recusada",
  item_comanda_cancelado: "Item da comanda cancelado",
  taxa_servico_alterada: "Taxa de serviço alterada",
  venda_comanda_fechada: "Venda de comanda fechada",
  retorno_estoque: "Retorno ao estoque",
};

/**
 * Rótulo do evento em português. Tipo desconhecido (código novo do
 * banco, legado) nunca aparece cru em inglês na tela do lojista.
 */
export function auditEventLabel(kind: string): string {
  return AUDIT_EVENT_LABELS[kind] || "Registro do caixa";
}

/** Tipos em que a tela mostra quem autorizou (ou que não foi registrado). */
export const AUDIT_AUTHORIZER_KINDS = new Set([
  "sangria",
  "suprimento",
  "desconto_venda",
  "desconto_acima_limite",
  "remover_item",
  "limpar_venda",
  "cancelar_venda",
  "fechar_caixa",
  "pendencia_caixa_resolvida",
  "ajuste_fechamento",
  "recontagem_caixa",
  "operador_criado",
  "operador_editado",
  "operador_desativado",
  "operador_ativado",
  "backoffice_liberado",
  "barcode_link",
  "barcode_change",
  "limite_desconto_alterado",
  "teto_gaveta_alterado",
  "recebido_acima_limite",
  "segmento_alterado",
  "gerente_pin_config_alterada",
  "gaveta_liberacao_gerente",
  "reembolso_boutique",
  "reembolso_itens",
  "reembolso_cancelado",
  "troca_boutique",
  "devolucao_boutique",
  "desconto_comanda",
  "taxa_servico_alterada",
  "estorno_pagamento_parcial",
  "item_comanda_cancelado",
  "item_comanda_remocao_recusada",
]);

// Códigos crus que já foram gravados em detail/reason e precisam virar
// português na leitura (linhas antigas não são reescritas no banco).
const AUDIT_CODE_LABELS: Record<string, string> = {
  // PIN / autorização
  pin_mismatch: "PIN incorreto",
  not_manager: "PIN não pertence a um gerente",
  pin_locked: "PIN bloqueado por tentativas erradas",
  manager_pin_invalid: "PIN do gerente incorreto",
  manager_pin_required: "PIN do gerente não informado",
  // Motivos de sangria/suprimento (slugs do PdvMovementDialog)
  cofre: "Cofre",
  despesa: "Despesa",
  fornecedor: "Pagamento a fornecedor",
  retirada_dono: "Retirada do dono",
  troco_inicial: "Troco inicial",
  reforco_troco: "Troco",
  deposito: "Depósito",
  outro: "Outro",
  // Movimento de estoque (product_stock_movements.type)
  in: "entrada",
  out: "saída",
  loss: "perda",
  adjust: "correção do saldo",
  adjustment: "ajuste",
  sale: "venda",
  return: "retorno cancelamento/reembolso",
  // Papéis legados em inglês
  manager: "gerente",
  operator: "operador",
  owner: "dono",
  // Formas de pagamento (slugs gravados; lista fechada do servidor,
  // pdv_normalize_payment_method) — nunca "vale_credito" na tela.
  vale_credito: "Vale-crédito",
  maquininha_credito: "Crédito manual",
  cartao_credito: "Crédito manual",
  maquininha_debito: "Débito manual",
  cartao_debito: "Débito manual",
  maquininha_pix: "Pix manual",
  pix_manual: "Pix manual",
  pix_machine: "Pix manual",
  pix_maquininha: "Pix manual",
  dinheiro: "Dinheiro",
  fiado: "Fiado",
  // Destino da divergência do fechamento (valor interno gravado).
  quebra_caixa: "Quebra de caixa",
  proximo_turno: "Deixar para o próximo turno",
};

/**
 * Métodos crus dentro de um detalhe livre ("pagamento vale_credito",
 * "vale_credito + dinheiro"): traduz a palavra inteira, do slug mais
 * longo para o mais curto. "dinheiro"/"fiado" já são português e só
 * viram rótulo quando o código inteiro é o método (translateAuditCode).
 */
const AUDIT_METHOD_SLUGS = [
  "maquininha_credito",
  "maquininha_debito",
  "maquininha_pix",
  "cartao_credito",
  "cartao_debito",
  "pix_maquininha",
  "vale_credito",
  "pix_manual",
  "pix_machine",
] as const;

function humanizePaymentMethods(text: string): string {
  let out = text;
  for (const slug of AUDIT_METHOD_SLUGS) {
    out = out.replace(
      new RegExp(`\\b${slug}\\b`, "g"),
      AUDIT_CODE_LABELS[slug],
    );
  }
  return out;
}

/** Centavos inteiros → "R$ 50,00" (fonte única do dinheiro da auditoria). */
export function formatAuditBrlFromCents(cents: number): string {
  const whole = Math.round(Number(cents) || 0);
  return (whole / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

/**
 * Token monetário cru gravado no detalhe ("50.00000000000000000",
 * "85.00", "-35.00") → centavos inteiros, lendo a string decimal sem
 * passar por float. O banco grava `cents / 100.0` com format('%s') e
 * o numeric sai com a escala inteira; linhas antigas não são
 * reescritas, então a limpeza é na exibição.
 */
function rawMoneyTokenToCents(token: string): number {
  const negative = token.startsWith("-");
  const [intPart, fracPart = ""] = token.replace("-", "").split(".");
  const cents =
    Number(intPart || 0) * 100 +
    Number((fracPart + "00").slice(0, 2)) +
    // Terceira casa ≥ 5 arredonda o centavo (meio para cima).
    (Number(fracPart[2] ?? 0) >= 5 ? 1 : 0);
  return negative ? -cents : cents;
}

// Eventos cujo detalhe é dinheiro por construção (troca/devolução/
// vale): todo decimal com 2+ casas é valor e vira BRL. Nos demais,
// só o decimal longo do numeric (6+ casas) é tratado como dinheiro —
// quantidade de estoque (1.500 kg) nunca vira R$.
const AUDIT_MONEY_DETAIL_KINDS = new Set([
  "troca_boutique",
  "devolucao_boutique",
  "vale_credito_gerado",
  "vale_credito_resgatado",
  "vale_credito_estornado",
  "vale_credito_cancelado",
  "vale_credito_expirado",
  "reembolso_boutique",
  "reembolso_itens",
  "reembolso_cancelado",
]);

function humanizeRawMoney(kind: string, text: string): string {
  if (kind === "ajustar_estoque") return text;
  const minFracDigits = AUDIT_MONEY_DETAIL_KINDS.has(kind) ? 2 : 6;
  // "R$ 50.00" já rotulado não ganha um segundo "R$"; data com ponto
  // (20.12.2026) e percentual (10.00%) ficam como estão.
  return text.replace(
    new RegExp(
      `(R\\$\\s*)?(-?\\d+\\.\\d{${minFracDigits},})(?![\\d%])(?!\\.\\d)`,
      "g",
    ),
    (_match, _prefix, token) =>
      formatAuditBrlFromCents(rawMoneyTokenToCents(token)),
  );
}

/** Traduz um código cru isolado; texto livre passa como está. */
export function translateAuditCode(text: string | null | undefined): string {
  const t = (text ?? "").trim();
  return AUDIT_CODE_LABELS[t] || t;
}

/**
 * Limpa o detalhe para exibição: traduz códigos conhecidos no começo
 * do texto e em segmentos separados por "·"/"—", e remove o motivo
 * repetido (sangria gravava "retirada_dono — obs · retirada_dono").
 */
export function humanizeAuditDetail(
  kind: string,
  detail: string | null | undefined,
  unit?: AuditAmountUnit | null,
): string {
  let text = (detail ?? "").trim();
  if (!text) return auditEventLabel(kind);

  // Estoque gravado pelo trigger: "Produto: in 1.500 (saldo 2.000)" —
  // tipo em inglês e número com ponto, sem unidade.
  if (kind === "ajustar_estoque") {
    const m = text.match(/^(.+?):\s*(\S+)\s+(-?[\d.]+)\s*\(saldo\s+(-?[\d.]+)\)$/);
    if (m) {
      const [, name, type, qty, balance] = m;
      const suffix = unit === "kg" ? " kg" : unit === "un" ? " un" : "";
      const fmt = (n: string) =>
        Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
      return `${name}: ${translateAuditCode(type)} de ${fmt(qty)}${suffix} (saldo ${fmt(balance)}${suffix})`;
    }
    // Já traduzido sem unidade (a tela descobre kg/un depois, pelo
    // cadastro do produto): só acrescenta a unidade que faltava.
    const again = text.match(
      /^(.+?): (entrada|saída|perda|correção do saldo|ajuste) de ([\d.,]+)(?: kg| un)? \(saldo ([\d.,]+)(?: kg| un)?\)$/,
    );
    if (again && unit) {
      const [, name, type, qty, balance] = again;
      const suffix = unit === "kg" ? " kg" : " un";
      return `${name}: ${type} de ${qty}${suffix} (saldo ${balance}${suffix})`;
    }
  }

  const segments = text.split(/\s+·\s+/).map((seg) => {
    const dash = seg.split(/\s+—\s+/);
    if (dash.length > 1 && AUDIT_CODE_LABELS[dash[0].trim()]) {
      dash[0] = AUDIT_CODE_LABELS[dash[0].trim()];
      return dash.join(" — ");
    }
    return translateAuditCode(seg);
  });
  // Motivo repetido no fim ("Cofre — obs · Cofre") sai. Correção
  // pós-teste PR 3: justificativa embutida no detalhe do fechamento
  // ("... · justificativa: Teste falta · Teste falta") também sai —
  // segmento final já contido num segmento anterior não repete.
  const deduped = segments.filter((seg, i) => {
    if (i === 0) return true;
    const lower = seg.toLowerCase();
    if (segments[0].toLowerCase().startsWith(lower)) return false;
    return !segments
      .slice(0, i)
      .some((prev) => prev.toLowerCase().includes(lower));
  });
  text = deduped.join(" · ");
  // Destino cru dentro do texto ("destino: proximo_turno") vira rótulo.
  text = text
    .replace(/\bproximo_turno\b/g, AUDIT_CODE_LABELS.proximo_turno)
    .replace(/\bquebra_caixa\b/g, AUDIT_CODE_LABELS.quebra_caixa);
  // Papel entre parênteses em inglês: "Ana (manager)".
  text = text.replace(/\((manager|operator|owner)\)/g, (_, role) =>
    `(${AUDIT_CODE_LABELS[role]})`,
  );
  // Item 2 (limpeza boutique): método cru vira rótulo e dinheiro cru
  // do detalhe ("50.00000000000000000") vira BRL a partir dos centavos.
  text = humanizeRawMoney(kind, humanizePaymentMethods(text));
  return text;
}

/** Unidade do amount: declarada, ou inferida pelo tipo (linhas antigas). */
export function auditAmountUnit(item: {
  kind: string;
  unit?: AuditAmountUnit | null;
  detail?: string;
}): AuditAmountUnit {
  if (item.unit) return item.unit;
  switch (item.kind) {
    case "limite_desconto_alterado":
      return "pct";
    case "ajustar_estoque":
      // Quantidade, nunca dinheiro. Sem saber kg × un, mostra o número
      // puro — a tela preenche a unidade pelo cadastro do produto.
      return "un";
    case "produto_criado":
      return /\/kg/.test(item.detail ?? "") ? "brl_kg" : "brl";
    default:
      return "brl";
  }
}

/** Valor do evento já formatado com a unidade certa (kg ≠ R$). */
export function formatAuditAmount(item: {
  kind: string;
  amount: number | null;
  unit?: AuditAmountUnit | null;
  detail?: string;
  /** Delta assinado do estoque (metadata.delta): -2/+1, nunca ABS. */
  delta?: number | null;
}): string | null {
  // Item 4 (resíduos boutique): amount do ajuste é ABS(delta) no
  // banco — mostrar só o módulo escondia o sinal e o histórico lia
  // "+-2". Com delta assinado, um sinal só: -2 un / +1 un.
  if (item.kind === "ajustar_estoque" && item.delta != null && Number.isFinite(Number(item.delta))) {
    return formatStockDelta(Number(item.delta), item.unit === "kg" ? "kg" : "un");
  }
  if (item.amount == null || Number.isNaN(Number(item.amount))) return null;
  const value = Number(item.amount);
  // Dinheiro sempre via centavos inteiros: amount gravado como
  // cents/100 (numeric) nunca vaza escala longa nem ruído de float.
  const brl = (v: number) => formatAuditBrlFromCents(Math.round(v * 100));
  switch (auditAmountUnit(item)) {
    case "kg":
      return `${value.toLocaleString("pt-BR", { maximumFractionDigits: 3 })} kg`;
    case "un":
      // Estoque sem unidade conhecida: número puro, sem fingir R$ nem un.
      return item.kind === "ajustar_estoque" && !item.unit
        ? value.toLocaleString("pt-BR", { maximumFractionDigits: 3 })
        : `${value.toLocaleString("pt-BR", { maximumFractionDigits: 3 })} un`;
    case "pct":
      return `${value.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`;
    case "brl_kg":
      return `${brl(value)}/kg`;
    default:
      return brl(value);
  }
}

export interface PdvAuditEventInput {
  storeId: string;
  eventType: PdvAuditEventType;
  operatorId?: string | null;
  operatorName?: string | null;
  authorizedById?: string | null;
  authorizedByName?: string | null;
  amount?: number | null;
  /** Unidade do amount (padrão: dinheiro). Vai em metadata.unit. */
  unit?: AuditAmountUnit | null;
  reason?: string | null;
  detail?: string | null;
  /** Referência da venda/caixa/produto/operador quando houver. */
  referenceId?: string | null;
  sessionId?: string | null;
}

// Chamadas idênticas ainda em voo (duplo clique, retry do mesmo gesto)
// compartilham a mesma gravação em vez de duplicar o evento.
const inFlight = new Map<string, Promise<void>>();

/**
 * Executor de um gesto autorizado por PIN: quem está operando o
 * terminal. Sem operador selecionado por PIN, quem executa é o dono
 * autenticado ("Dono da loja", mesma regra da venda/cancelamento) —
 * nunca o gerente do PIN nem quem abriu o turno. Mandar o nome
 * explícito importa: sem ele, o servidor resolve o executor pela
 * sessão aberta e o gerente que abriu o turno vira executor
 * (bug do teste do PR 2, 30/12/2026, remoção de item).
 */
export function terminalExecutorName(
  operator: { name: string } | null | undefined,
  terminalName?: string | null,
): string {
  return operator?.name?.trim() || terminalName?.trim() || "Dono da loja";
}

/**
 * Grava o evento sensível. Fire-and-forget tolerante: sem a migration
 * aplicada (RPC inexistente) ou sem rede, resolve sem lançar — nunca
 * bloqueia nem desfaz a ação autorizada no caixa.
 */
export function logPdvAuditEvent(input: PdvAuditEventInput): Promise<void> {
  if (!input.storeId) return Promise.resolve();
  const payload = {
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
    metadata: input.unit ? { unit: input.unit } : {},
  };
  const key = JSON.stringify(payload);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const promise = (async () => {
    try {
      await supabase.rpc("pdv_log_audit_event" as any, {
        _payload: payload,
      } as any);
    } catch {
      // Pré-migration / offline: a auditoria legada segue valendo.
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, promise);
  return promise;
}

/** Item normalizado da tela de Auditoria (todas as fontes). */
export interface AuditItem {
  id: string;
  kind: string;
  at: string;
  operatorName: string;
  authorizedByName?: string;
  /** Garçom da comanda (campo separado do caixa e do autorizador). */
  waiterName?: string;
  detail: string;
  amount: number | null;
  /** Delta assinado do ajuste de estoque (metadata.delta). */
  delta?: number | null;
  beforeQty?: number | null;
  afterQty?: number | null;
  /** Unidade do amount quando a fonte sabe (metadata.unit / produto). */
  unit?: AuditAmountUnit | null;
  referenceId?: string | null;
  /** Rótulo humano da referência ("venda", "caixa", "operador"…). */
  referenceLabel?: string | null;
  /** Turno do evento, quando a fonte sabe (pareia desconto × pedido). */
  sessionId?: string | null;
}

const isMissingName = (name?: string | null) =>
  !name || name === "—" || name === "Não informado";

/** Junta dois registros do mesmo fato, ficando com o melhor de cada um. */
function mergePair(a: AuditItem, b: AuditItem): AuditItem {
  const base = a.authorizedByName && !b.authorizedByName ? a
    : b.authorizedByName && !a.authorizedByName ? b
    : a;
  const other = base === a ? b : a;
  return {
    ...base,
    operatorName: isMissingName(base.operatorName)
      ? other.operatorName
      : base.operatorName,
    authorizedByName: base.authorizedByName || other.authorizedByName,
    waiterName: base.waiterName || other.waiterName,
    // Detalhe mais completo vence (ex.: fechamento com justificativa).
    detail:
      (other.detail?.length ?? 0) > (base.detail?.length ?? 0)
        ? other.detail
        : base.detail,
    amount: base.amount ?? other.amount,
    delta: base.delta ?? other.delta,
    beforeQty: base.beforeQty ?? other.beforeQty,
    afterQty: base.afterQty ?? other.afterQty,
    unit: base.unit ?? other.unit,
    referenceId: base.referenceId ?? other.referenceId,
    referenceLabel: base.referenceLabel ?? other.referenceLabel,
    sessionId: base.sessionId ?? other.sessionId,
  };
}

const normalizeDetail = (detail: string) =>
  detail
    .toLowerCase()
    .replace(/\s*·\s*pin definido$/, "")
    .replace(/\s+/g, " ")
    .trim();

/** Nome do operador citado no detalhe ("Ana (gerente)", "PIN trocado: Ana"). */
function operatorSubject(detail: string): string | null {
  const pin = detail.match(/^pin trocado:\s*(.+)$/i);
  if (pin) return pin[1].trim().toLowerCase();
  const paren = detail.match(/^(.+?)\s*\((gerente|operador|manager|operator)\)/i);
  return paren ? paren[1].trim().toLowerCase() : null;
}

const minutesBetween = (a: AuditItem, b: AuditItem) =>
  Math.abs(new Date(a.at).getTime() - new Date(b.at).getTime()) / 60_000;

const amountCents = (item: AuditItem) =>
  item.amount == null ? null : Math.round(Number(item.amount) * 100);

// Tipos gravados por duas fontes para a MESMA ação (trigger do banco ×
// registro do front, RPC × legado). Fora daqui, repetição é fato novo:
// PIN recusado 3×, remover item 2× e liberar backoffice 2× continuam
// aparecendo 3×/2×/2×.
const DOUBLE_WRITER_KINDS = new Set([
  "sangria",
  "suprimento",
  "desconto_acima_limite",
  "cancelar_venda",
  "fechar_caixa",
  "alterar_preco",
  "ajustar_estoque",
  "produto_criado",
  "produto_editado",
  "produto_excluido",
  "operador_criado",
  "operador_editado",
  "operador_desativado",
  "operador_ativado",
  "barcode_link",
  "barcode_change",
  "limite_desconto_alterado",
  "teto_gaveta_alterado",
  "segmento_alterado",
]);

/**
 * O mesmo fato gravado duas vezes sem referência comum?
 * - desconto: autorização (front, com gerente, sem pedido ainda) ×
 *   pedido legado (com referência, sem gerente) — mesmo turno, valor
 *   igual no centavo (aceita 1 centavo de arredondamento do %);
 * - operador/produto/estoque: trigger (sem autorizador) × front (com
 *   autorizador) — mesmo assunto no detalhe, segundos de distância.
 * O pareamento é 1-para-1: dois fatos iguais de verdade (2 descontos
 * iguais, 2 operadores de mesmo nome) continuam sendo 2 linhas.
 */
function isSameFactWithoutReference(a: AuditItem, b: AuditItem): boolean {
  if (a.kind !== b.kind || !DOUBLE_WRITER_KINDS.has(a.kind)) return false;
  // Referências diferentes e presentes = fatos diferentes.
  if (a.referenceId && b.referenceId && a.referenceId !== b.referenceId) {
    return false;
  }
  const centsA = amountCents(a);
  const centsB = amountCents(b);

  if (a.kind === "desconto_acima_limite") {
    // Um lado é a autorização (tem gerente), o outro é o pedido legado.
    if (!!a.authorizedByName === !!b.authorizedByName) return false;
    if (centsA == null || centsB == null || Math.abs(centsA - centsB) > 1) {
      return false;
    }
    if (a.sessionId && b.sessionId) {
      if (a.sessionId !== b.sessionId) return false;
      // Autorização pode preceder o fechamento da venda no mesmo turno.
      return minutesBetween(a, b) <= 240;
    }
    return minutesBetween(a, b) <= 30;
  }

  // Trigger × front acontecem no mesmo gesto: janela curta.
  if (minutesBetween(a, b) > 2) return false;
  if (centsA != null && centsB != null && centsA !== centsB) return false;
  if (normalizeDetail(a.detail) === normalizeDetail(b.detail)) return true;
  if (a.kind.startsWith("operador_")) {
    const subjectA = operatorSubject(a.detail);
    return !!subjectA && subjectA === operatorSubject(b.detail);
  }
  return false;
}

/**
 * Junta as fontes da auditoria sem duplicar: o mesmo fato pode existir
 * na tabela nova (com autorizador), no trigger do banco e na fonte
 * legada (movimento, cancelamento, sessão, pedido com desconto).
 * Dedup por tipo+referência e, sem referência comum, por pareamento
 * 1-para-1 do mesmo fato — sempre preservando operador, autorizador,
 * valor, motivo e referência de quem tiver cada dado.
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
      // PR 3 do P0: recontagem, ajuste pós-fechamento e PIN recusado
      // são fatos repetíveis na mesma referência — cada linha é um
      // fato novo, nunca dedup por tipo+referência (só a mesma linha,
      // pelo id, colapsa se vier de duas fontes).
      const repeatable =
        item.kind === "recontagem_caixa" ||
        item.kind === "ajuste_fechamento" ||
        item.kind === "pin_recusado";
      const key = repeatable
        ? `${item.kind}:${item.referenceId}:${item.id}`
        : `${item.kind}:${item.referenceId}`;
      const prev = byKey.get(key);
      byKey.set(key, prev ? mergePair(prev, item) : item);
    }
  }

  const merged = [...byKey.values()];
  // Cada registro aceito pareia no máximo uma vez: dois fatos iguais
  // de verdade (2 descontos, 2 operadores de mesmo nome) não colapsam
  // num só porque o primeiro par ficou "perto" dos dois.
  const paired = new Set<number>();
  for (const item of loose) {
    // Procura o par mais próximo no tempo entre os já aceitos.
    let bestIndex = -1;
    let bestMinutes = Infinity;
    merged.forEach((candidate, index) => {
      if (paired.has(index)) return;
      if (!isSameFactWithoutReference(candidate, item)) return;
      const minutes = minutesBetween(candidate, item);
      if (minutes < bestMinutes) {
        bestMinutes = minutes;
        bestIndex = index;
      }
    });
    if (bestIndex >= 0) {
      paired.add(bestIndex);
      merged[bestIndex] = mergePair(merged[bestIndex], item);
    } else {
      merged.push(item);
    }
  }

  return merged.sort(
    (a, b) => new Date(b.at).getTime() - new Date(a.at).getTime(),
  );
}
