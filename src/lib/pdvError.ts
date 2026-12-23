/**
 * Mensagens de erro em português para o PDV e o painel do lojista.
 *
 * Bloco 6 (E2E PDV 18/12/2026): dezenas de `toast.error(e.message)`
 * jogavam erro cru do banco na tela ("violates check constraint...",
 * "invalid_payment_method: ...", "numeric field overflow"). Esta função
 * traduz os códigos das RPCs do PDV (blocos 1–6) e os erros crus mais
 * comuns do Postgres/PostgREST. Mensagem já em português passa limpa
 * (sem o código); o que não dá pra traduzir vira o fallback — nunca
 * inglês cru pro lojista.
 */

const CODE_MESSAGES: Record<string, string> = {
  // Pagamento / venda (M6)
  invalid_payment_method: "Forma de pagamento não aceita. Escolha uma das formas do PDV.",
  invalid_payment: "Pagamento sem valor ou forma. Confira e tente de novo.",
  payments_mismatch: "A soma dos pagamentos não fecha com o total da venda.",
  no_payments: "Informe como o cliente pagou para concluir a venda.",
  fiado_requires_customer: "Venda fiado precisa do nome do cliente.",
  empty_items: "A venda precisa de ao menos 1 item.",
  invalid_item: "Item sem produto, quantidade ou preço válido.",
  invalid_quantity: "Quantidade inválida para este produto.",
  invalid_price: "Preço do item inválido.",
  invalid_discount: "Desconto fora do intervalo permitido.",
  invalid_commission_rate: "Comissão fora do intervalo permitido.",
  subtotal_mismatch: "O subtotal não bate com os itens. Refaça a venda.",
  total_mismatch: "O total não bate com os itens. Refaça a venda.",
  price_mismatch: "Preço abaixo do cadastro. Confira o valor do item.",
  product_not_found_or_other_store: "Produto não encontrado nesta loja.",
  product_unavailable: "Produto indisponível no momento.",
  missing_required_addon: "Escolha o adicional obrigatório antes de vender.",
  unknown_addon: "Adicional não está no cadastro do produto.",
  invalid_addon_price: "Preço de adicional inválido.",
  missing_variant: "Escolha o tamanho/cor do produto antes de vender.",
  invalid_variant: "Variante não pertence a este produto.",
  invalid_weight: "Informe o peso do produto para vender.",
  insufficient_stock: "Estoque insuficiente para esta venda.",
  client_uuid_conflict: "Esta venda já foi registrada. Confira o histórico antes de refazer.",
  trial_expired: "Período de teste encerrado. Assine um plano para continuar vendendo.",
  invalid_delivery_fee: "Taxa de entrega inválida.",
  invalid_delivery_pin: "PIN de entrega precisa ter 4 dígitos.",
  // Caixa / sessão
  session_not_open: "O caixa não está aberto. Abra o caixa para continuar.",
  session_not_found: "Sessão de caixa não encontrada.",
  session_already_open: "Já existe um caixa aberto para esta loja.",
  session_already_closed: "Este caixa já foi fechado.",
  session_store_mismatch: "A sessão de caixa não pertence a esta loja.",
  // Item 2 (resíduos 23h): frase completa — o limite configurável
  // (padrão R$ 1.000) é o limiar que pede PIN de gerente; acima do
  // máximo de R$ 1.000.000,00 não abre, nem com PIN. Quando o
  // servidor manda o detalhe com os valores da loja, ele vence
  // (ver pdvErrorMessage abaixo).
  invalid_opening_amount:
    "Troco inicial acima do máximo de R$ 1.000.000,00: o caixa não abre com esse valor, nem com PIN de gerente. Confira a contagem — acima do limite da loja (padrão R$ 1.000,00) a abertura já pede confirmação extra e PIN do gerente.",
  // Item 1 (resíduos 23h): valor recebido absurdo. Faixa B sem PIN,
  // PIN errado e teto duro têm código próprio — nunca caem na frase
  // genérica de desconto/PIN.
  cash_received_too_high:
    "Valor recebido acima do máximo de R$ 1.000.000,00: a venda não confirma com esse valor, nem com PIN de gerente. Confira o valor digitado.",
  cash_received_below_total:
    "Valor recebido menor que o que falta pagar. Confira o valor entregue pelo cliente.",
  cash_manager_pin_required:
    "Valor recebido muito alto: um gerente precisa autorizar o recebimento com o PIN.",
  cash_manager_pin_invalid:
    "PIN de gerente incorreto para autorizar o valor recebido alto.",
  invalid_amount: "Valor inválido. Confira e tente de novo.",
  invalid_closing_method: "Forma de fechamento inválida.",
  invalid_denomination_count: "Contagem de cédulas inválida.",
  invalid_reason_category: "Motivo do movimento inválido.",
  invalid_limit: "Limite de sangria inválido.",
  insufficient_drawer_balance: "Sangria maior que o saldo da gaveta.",
  drawer_cash_blocked: "Dinheiro bloqueado: gaveta acima do dobro do teto. Faça sangria ou peça a liberação do gerente. Pix e cartão continuam.",
  opening_manager_pin_required: "Troco inicial muito alto: um gerente precisa autorizar a abertura com o PIN.",
  // Comanda / mesa
  empty_tab: "A comanda está vazia.",
  tab_not_found: "Comanda não encontrada.",
  tab_not_found_or_closed: "Comanda não encontrada ou já fechada.",
  tab_not_open: "A comanda já foi fechada; o item faz parte do histórico da venda.",
  item_not_found: "Item não encontrado.",
  invalid_tab_item: "A comanda tem item com quantidade ou preço inválido. Remova o item e tente de novo.",
  // Operadores / PIN (M10)
  pin_already_in_use: "PIN de gerente precisa ser diferente do de outro gerente, porque a autorização é só pelo PIN. Escolha outro PIN.",
  pin_mismatch: "PIN incorreto.",
  refund_legs_required: "Escolha como o cliente recebe o reembolso.",
  refund_reason_required: "Informe o motivo do reembolso.",
  refund_method_invalid: "Forma de reembolso inválida.",
  refund_amount_invalid: "Valor do reembolso precisa fechar em centavos.",
  refund_legs_mismatch: "As formas não somam o valor devolvido.",
  refund_cash_session_required: "Reembolso em dinheiro exige caixa aberto.",
  refund_exceeds_drawer: "Reembolso em dinheiro maior que a gaveta. Faça um suprimento com o gerente ou reembolse por outra forma.",
  refund_credit_already_used: "O vale deste reembolso já foi usado.",
  refund_not_found: "Reembolso não encontrado.",
  refund_operator_required: "Selecione o operador do terminal antes de reembolsar.",
  refund_exceeds_sold: "Quantidade maior que o restante reembolsável desta venda.",
  refund_form_change_reason_required: "Trocar a forma do reembolso exige motivo e PIN do gerente.",
  order_cancelled: "Venda cancelada não reembolsa de novo.",
  sale_partially_refunded: "Venda já tem reembolso parcial: reembolse os itens restantes.",
  manager_pin_invalid: "PIN de gerente incorreto.",
  manager_pin_actions_invalid:
    "Configuração do gerente inválida: confira as ações marcadas e tente de novo.",
  manager_pin_required: "Esta ação exige o PIN de gerente.",
  manager_pin_locked: "PIN bloqueado após tentativas erradas. Tente mais tarde.",
  pin_locked: "PIN bloqueado após tentativas erradas. Tente mais tarde.",
  pin_required: "Informe um PIN para o operador.",
  invalid_pin: "PIN precisa ter de 4 a 8 dígitos.",
  invalid_name: "Nome do operador inválido.",
  invalid_role: "Função do operador inválida.",
  invalid_operator: "Operador não pertence a esta loja ou está inativo.",
  operator_not_found: "Operador não encontrado nesta loja.",
  last_manager: "Cadastre outro gerente antes de remover o único gerente ativo.",
  not_manager: "PIN de gerente incorreto.",
  // Cancelamento
  already_canceled: "Esta venda já foi cancelada.",
  order_not_found: "Venda não encontrada.",
  reason_required: "Descreva o motivo do cancelamento.",
  // Estoque
  invalid_stock_type: "Tipo de ajuste de estoque inválido.",
  // Acesso / escrita
  forbidden: "Sem permissão para esta ação.",
  direct_write_forbidden: "Esta alteração precisa ser feita pela tela do PDV.",
  store_not_found: "Loja não encontrada.",
  store_protected_columns: "Este dado não pode ser alterado por aqui. Fale com o suporte.",
  // Segmento da loja (20/12/2026)
  invalid_segment: "Segmento inválido. Escolha um dos segmentos da lista.",
  segment_unchanged: "A loja já está nesse segmento.",
  cash_session_open: "Feche o caixa para trocar o segmento da loja.",
  open_tabs_exist: "Feche ou cancele as comandas abertas para trocar o segmento.",
  // Vale-crédito (finalização boutique 20/12/2026)
  voucher_not_found: "Vale não encontrado nesta loja. Confira o código — vale de outra loja não é aceito aqui.",
  voucher_expired: "Este vale venceu e não pode ser usado.",
  voucher_cancelled: "Este vale foi cancelado e não pode ser usado.",
  voucher_redeemed: "Este vale já foi usado por completo.",
  voucher_insufficient_balance: "O saldo do vale é menor que o valor pedido. Confira o saldo e tente de novo.",
  voucher_invalid_amount: "Informe quanto do vale entra nesta venda.",
  voucher_code_required: "Informe o código do vale-crédito.",
  voucher_multiple: "Use um vale por venda.",
  voucher_other_store: "Este vale é de outra loja e não pode ser usado aqui.",
  credit_not_found: "Vale não encontrado nesta loja.",
  credit_expired: "Este vale venceu e não pode ser usado.",
  category_segment_mismatch:
    "A categoria principal não combina com o segmento da loja. Para mudar de segmento, use Trocar segmento nas Configurações do PDV — pede o PIN do gerente.",
};

/** Erros crus do Postgres/PostgREST/rede mais comuns no PDV. */
const RAW_PATTERNS: Array<[RegExp, string]> = [
  [/duplicate key|unique constraint|already exists/i,
    "Já existe um registro com esse código. Confira e tente de novo."],
  [/violates check constraint|check constraint/i,
    "Valor fora do permitido. Confira os dados e tente de novo."],
  [/numeric field overflow|out of range/i,
    "Valor grande demais. Confira e tente de novo."],
  [/permission denied|row-level security|rls/i,
    "Sem permissão para esta ação."],
  [/invalid input syntax for type uuid/i,
    "Registro não encontrado. Atualize a tela e tente de novo."],
  [/jwt|token.*expired|not authenticated|unauthorized/i,
    "Sua sessão expirou. Entre de novo para continuar."],
  [/failed to fetch|network|load failed|timeout|timed out/i,
    "Sem conexão com o servidor. Confira a internet e tente de novo."],
  [/foreign key constraint/i,
    "Este registro está ligado a outro e não pode ser alterado assim."],
];

const PT_HINT = /[ãõçáéíóúâêôà]|(não|precisa|inválid|obrigat|caixa|venda|produto|operador|senha|permissão|estoque|comanda|loja)/i;

function rawMessage(error: unknown): string {
  if (!error) return "";
  if (typeof error === "string") return error;
  const e = error as { message?: unknown; error?: unknown; details?: unknown };
  if (typeof e.message === "string" && e.message) return e.message;
  if (typeof e.error === "string" && e.error) return e.error;
  return "";
}

/**
 * Traduz um erro (Error, PostgrestError, string ou {error: 'codigo'})
 * para uma frase em português pronta pro toast.
 */
export function pdvErrorMessage(error: unknown, fallback = "Algo deu errado. Tente de novo."): string {
  const raw = rawMessage(error).trim();
  if (!raw) return fallback;

  // Código puro ou "codigo: detalhe em português" das RPCs.
  const codeMatch = raw.match(/^([a-z][a-z0-9_]*)(?::\s*(.*))?$/s);
  if (codeMatch && CODE_MESSAGES[codeMatch[1]]) {
    // Detalhe com valor útil (ex.: saldo da gaveta) fica; o resto, não.
    if (codeMatch[1] === "insufficient_drawer_balance" && codeMatch[2]) {
      const value = codeMatch[2].match(/R\$\s*([\d.,]+)/);
      if (value) return `Sangria maior que o saldo da gaveta (R$ ${value[1].replace(".", ",")}).`;
    }
    // Item 2: o servidor enriquece invalid_opening_amount com os
    // valores reais da loja (troco, máximo e limite) — o detalhe em
    // português é a frase completa e vence a genérica acima.
    if (
      (codeMatch[1] === "invalid_opening_amount" ||
        codeMatch[1] === "cash_received_too_high" ||
        // O servidor manda "faltam R$ X ..." com o valor exato da
        // falta (total − vale − recebido): a frase dele vence.
        codeMatch[1] === "cash_received_below_total" ||
        codeMatch[1] === "cash_manager_pin_required") &&
      codeMatch[2] &&
      PT_HINT.test(codeMatch[2])
    ) {
      const detail = codeMatch[2].trim().replace(/\.$/, "");
      return detail.charAt(0).toUpperCase() + detail.slice(1) + ".";
    }
    if (codeMatch[1] === "insufficient_stock" && codeMatch[2]?.includes("estoque atual")) {
      const detail = codeMatch[2].trim().replace(/\.$/, "");
      return detail.charAt(0).toUpperCase() + detail.slice(1) + ".";
    }
    return CODE_MESSAGES[codeMatch[1]];
  }

  for (const [pattern, message] of RAW_PATTERNS) {
    if (pattern.test(raw)) return message;
  }

  // Já é português legível (mensagem do próprio front/RPC): mostra limpa,
  // sem prefixo de código e sem UUID solto.
  if (PT_HINT.test(raw) && !/^[a-z_]+:/.test(raw)) {
    return raw.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "").replace(/\s{2,}/g, " ").trim();
  }
  if (codeMatch?.[2] && PT_HINT.test(codeMatch[2])) {
    return codeMatch[2].replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "").replace(/\s{2,}/g, " ").trim();
  }

  return fallback;
}
