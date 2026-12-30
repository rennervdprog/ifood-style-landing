import { describe, it, expect } from "vitest";
import {
  buildMarkPaidConfirm,
  buildWhatsAppMessage,
  receivableKindOrigin,
  DELIVERY_FEE_LABEL,
  type StoreReceivable,
} from "@/lib/superAdminAReceber";

// brl() usa espaço inquebrável (U+00A0) depois do "R$" — normalizar
// antes de comparar literais com "R$ 29,70".
const norm = (s: string) => s.replace(/\u00A0/g, " ");
// Duda lanches Teste R$ 29,70 (30 entregas), Pastelão R$ 7,00
// (taxa R$ 6,00 + PDV R$ 1,00), PDV Only Teste R$ 18,00 (só PDV).
const DUDA: StoreReceivable = {
  store_id: "duda",
  name: "Duda lanches Teste",
  plan_type: "essencial",
  phone: null,
  mensalidade: 0,
  mensalidade_overdue_days: 0,
  comissao: 0,
  entrega_fee: 29.7,
  pdv_fee: 0,
  total: 29.7,
};

const PASTELAO: StoreReceivable = {
  store_id: "pastelao",
  name: "Pastelão Carioca",
  plan_type: "essencial",
  phone: null,
  mensalidade: 0,
  mensalidade_overdue_days: 0,
  comissao: 0,
  entrega_fee: 6,
  pdv_fee: 1,
  total: 7,
};

describe("DELIVERY_FEE_LABEL", () => {
  it("a taxa é R$ 0,99 — a tela original escreve 'R$2/entrega' (errado)", () => {
    expect(DELIVERY_FEE_LABEL).toBe("R$ 0,99/entrega");
  });
});

describe("buildWhatsAppMessage", () => {
  it("usa o rótulo correto R$ 0,99/entrega e nunca 'R$2'", () => {
    const msg = norm(buildWhatsAppMessage(DUDA));
    expect(msg).toContain("Taxa R$ 0,99/entrega");
    expect(msg).not.toContain("R$2");
    expect(msg).toContain("R$ 29,70");
    expect(msg).toContain("Duda lanches Teste");
  });

  it("mensalidade vencida mostra os dias de atraso", () => {
    const row: StoreReceivable = {
      ...DUDA,
      mensalidade: 89.9,
      mensalidade_overdue_days: 12,
      entrega_fee: 0,
      total: 89.9,
    };
    expect(norm(buildWhatsAppMessage(row))).toContain("Mensalidade: R$ 89,90 (12d atraso)");
  });

  it("lista todos os tipos devidos e o total", () => {
    const msg = buildWhatsAppMessage(PASTELAO);
    expect(msg).toContain("Taxa R$ 0,99/entrega");
    expect(msg).toContain("PDV:");
    expect(msg).toContain("7,00");
  });
});

describe("buildMarkPaidConfirm", () => {
  // Modal aprovado pelo Renner em 30/12/2026: título por tipo, loja,
  // tipo, valor, referência (só mensalidade com fatura) e as
  // consequências da baixa antes de confirmar.
  const LOJA: StoreReceivable = {
    ...DUDA,
    name: "Loja Completa",
    mensalidade: 120,
    comissao: 10,
    entrega_fee: 9.9,
    pdv_fee: 5,
    total: 144.9,
    pending_invoice_reference: "#ASSIN-573E6D95",
  };

  it("mensalidade com fatura: referência e as 4 consequências", () => {
    const c = buildMarkPaidConfirm(LOJA, "mensalidade", 120);
    expect(c.title).toBe("Baixar mensalidade?");
    expect(c.storeName).toBe("Loja Completa");
    expect(c.kindLabel).toBe("Mensalidade");
    expect(norm(c.amountLabel)).toBe("R$ 120,00");
    expect(c.reference).toBe("#ASSIN-573E6D95");
    expect(c.consequences).toHaveLength(4);
    expect(norm(c.consequences[0])).toContain("já recebeu R$ 120,00 por fora do Pix");
    expect(c.consequences[1]).toBe(
      "A cobrança Pix #ASSIN-573E6D95 será cancelada e deixa de ser pagável."
    );
    expect(c.consequences[2]).toBe("O vencimento anda um mês.");
    expect(c.consequences[3]).toContain("pago depois, o valor vira crédito");
  });

  it("mensalidade sem referência: honesto, sem inventar ref nem prometer cancelamento", () => {
    const c = buildMarkPaidConfirm(
      { ...LOJA, pending_invoice_reference: null },
      "mensalidade",
      120
    );
    expect(c.title).toBe("Baixar mensalidade?");
    expect(c.reference).toBeNull();
    expect(c.consequences).toHaveLength(2);
    expect(norm(c.consequences[0])).toContain("por fora do Pix");
    expect(c.consequences[1]).toBe("O vencimento anda um mês.");
    expect(c.consequences.join(" ")).not.toContain("cancelada");
    expect(c.consequences.join(" ")).not.toContain("#");
  });

  it("comissão, taxa e PDV: mesmo modal, saldo do tipo zera e registro por fora", () => {
    const comissao = buildMarkPaidConfirm(LOJA, "comissao", 10);
    expect(comissao.title).toBe("Baixar comissão?");
    expect(comissao.kindLabel).toBe("Comissão");
    expect(comissao.reference).toBeNull();
    expect(comissao.consequences).toContain("O saldo da comissão zera.");

    const taxa = buildMarkPaidConfirm(LOJA, "entrega_fee", 9.9);
    expect(taxa.title).toBe("Baixar taxa de entrega?");
    expect(taxa.kindLabel).toBe("Taxa de entrega");
    expect(taxa.consequences).toContain("O saldo da taxa de entrega zera.");

    const pdv = buildMarkPaidConfirm(LOJA, "pdv_fee", 5);
    expect(pdv.title).toBe("Baixar PDV?");
    expect(pdv.kindLabel).toBe("PDV");
    expect(pdv.consequences).toContain("O saldo do PDV zera.");

    for (const c of [comissao, taxa, pdv]) {
      expect(norm(c.consequences[0])).toContain("já recebeu");
      expect(c.consequences[0]).toContain("por fora do Pix");
      expect(c.consequences).toContain(
        "A baixa fica registrada como recebido por fora do Pix."
      );
    }
  });
});

describe("receivableKindOrigin", () => {
  it("taxa exata mostra a contagem (30 entregas)", () => {
    expect(receivableKindOrigin(DUDA, "entrega_fee")).toBe("30 entregas a R$ 0,99");
  });

  it("taxa residual não inventa contagem (Pastelão R$ 6,00)", () => {
    expect(receivableKindOrigin(PASTELAO, "entrega_fee")).toBe("Saldo acumulado da taxa");
  });

  it("mensalidade vencida mostra os dias; em dia, só o plano", () => {
    const vencida: StoreReceivable = { ...DUDA, mensalidade_overdue_days: 12 };
    expect(receivableKindOrigin(vencida, "mensalidade")).toBe("Vencida há 12d");
    expect(receivableKindOrigin(DUDA, "mensalidade")).toBe("Mensalidade do plano");
  });

  it("comissão e PDV têm origem fixa", () => {
    expect(receivableKindOrigin(DUDA, "comissao")).toBe("% sobre vendas físicas (dinheiro/cartão)");
    expect(receivableKindOrigin(DUDA, "pdv_fee")).toBe("Acumulado das vendas de balcão");
  });
});
