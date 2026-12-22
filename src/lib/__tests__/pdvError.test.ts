/**
 * Bloco 6 (E2E PDV 18/12/2026): erro cru do banco não vai pra tela do
 * lojista — códigos das RPCs e erros do Postgres viram português.
 */
import { describe, it, expect } from "vitest";
import { pdvErrorMessage } from "@/lib/pdvError";

describe("pdvErrorMessage", () => {
  it("traduz códigos novos do bloco 6", () => {
    expect(pdvErrorMessage(new Error("invalid_payment_method: forma de pagamento não aceita no PDV (bitcoin_xyz)")))
      .toBe("Forma de pagamento não aceita. Escolha uma das formas do PDV.");
    expect(pdvErrorMessage({ message: "fiado_requires_customer: venda fiado precisa do nome do cliente" }))
      .toBe("Venda fiado precisa do nome do cliente.");
    // Item 2 (reteste 22h): mensagem exata, sem revelar o dono.
    expect(pdvErrorMessage("pin_already_in_use: este PIN já é de outro operador"))
      .toBe("PIN de gerente precisa ser diferente do de outro gerente, porque a autorização é só pelo PIN. Escolha outro PIN.");
    expect(pdvErrorMessage("last_manager")).toContain("único gerente");
    expect(pdvErrorMessage("operator_not_found")).toContain("não encontrado");
    expect(pdvErrorMessage("tab_not_open: a comanda já foi fechada"))
      .toContain("histórico");
  });

  it("mantém o saldo na sangria acima da gaveta", () => {
    expect(pdvErrorMessage("insufficient_drawer_balance: sangria maior que o saldo da gaveta (R$ 50.00)"))
      .toBe("Sangria maior que o saldo da gaveta (R$ 50,00).");
  });

  it("traduz códigos dos blocos 1–4", () => {
    expect(pdvErrorMessage("trial_expired: período de teste encerrado"))
      .toContain("teste encerrado");
    expect(pdvErrorMessage("manager_pin_required: desconto acima de 10% exige PIN de gerente"))
      .toContain("PIN de gerente");
    expect(pdvErrorMessage("session_store_mismatch: a sessão não pertence à loja"))
      .toContain("não pertence");
    expect(pdvErrorMessage("missing_required_addon: grupo Molho exige ao menos 1 escolha(s)"))
      .toContain("adicional obrigatório");
    expect(pdvErrorMessage("no_payments")).toContain("como o cliente pagou");
  });

  it("traduz erro cru do Postgres/rede", () => {
    expect(pdvErrorMessage('new row violates check constraint "pdv_movements_amount_positive"'))
      .not.toContain("constraint");
    expect(pdvErrorMessage("numeric field overflow")).toContain("grande demais");
    expect(pdvErrorMessage('duplicate key value violates unique constraint "x"'))
      .toContain("Já existe");
    expect(pdvErrorMessage("permission denied for table pdv_operators"))
      .toContain("Sem permissão");
    expect(pdvErrorMessage("Failed to fetch")).toContain("Sem conexão");
  });

  it("mensagem já em português passa limpa, sem UUID", () => {
    expect(pdvErrorMessage(new Error("Sessão de PDV não está aberta")))
      .toBe("Sessão de PDV não está aberta");
    expect(pdvErrorMessage("Produto 6f42eac4-e8bb-4b9c-b11c-f0598c826632 está esgotado."))
      .not.toContain("6f42eac4");
  });

  it("desconhecido em inglês vira fallback, nunca cru", () => {
    expect(pdvErrorMessage(new Error("Something went terribly wrong"), "Erro ao salvar"))
      .toBe("Erro ao salvar");
    expect(pdvErrorMessage(null, "Erro ao salvar")).toBe("Erro ao salvar");
    expect(pdvErrorMessage({ error: "invalid_amount" })).toContain("Valor inválido");
  });
});
