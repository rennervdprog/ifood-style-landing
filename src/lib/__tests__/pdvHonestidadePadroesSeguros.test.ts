/**
 * Teste-guarda dos itens 7 e 8 (PDV 100%, 19/12/2026):
 * 7) Pix/cartão manuais, sem conciliação automática, cupom não fiscal
 *    (sem nota fiscal/NFC-e) explícitos em home, /pdv, planos,
 *    cadastro/onboarding, Meu Plano e na venda.
 * 8) Padrões seguros: teto de gaveta desligado por padrão com
 *    sugestão (sem ligar escondido), valor em estoque rotulado
 *    venda × custo, produto por peso nasce com controle ou aviso, e
 *    abertura de caixa sem troco pré-preenchido, com confirmação do
 *    valor contado.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const PUBLICAS = [
  "src/pages/PdvHomePage.tsx",
  "src/pages/PdvLandingPage.tsx",
  "src/pages/PlanosPage.tsx",
  "src/pages/CadastroLojista.tsx",
  "src/pages/PartnerOnboarding.tsx",
];

describe("item 7 — Pix/cartão/fiscal honesto", () => {
  for (const rel of PUBLICAS) {
    it(`${rel} diz manual, sem conciliação e sem nota/NFC-e`, () => {
      const src = read(rel);
      expect(src).toMatch(/Pix manual/);
      expect(src).toMatch(/cartão manual/i);
      expect(src).toMatch(/sem conciliação automática/);
      expect(src).toMatch(/não fiscal/);
      expect(src).toMatch(/não emite nota fiscal nem NFC-e|sem nota fiscal nem NFC-e|não emitimos nota fiscal nem NFC-e/);
      // Nenhuma promessa fiscal/automática nem concorrente em copy pública.
      expect(src).not.toMatch(/cupom fiscal|emissão de nota|pix automático/i);
      expect(src).not.toMatch(/ifood|99food|anota aí|anota ai|brendi|goomer|menudino|rappi/i);
    });
  }

  it("venda rotula Pix e cartão como manuais e explica na tela", () => {
    const constants = read("src/pages/pdv/constants.ts");
    expect(constants).toContain('label: "Pix manual"');
    expect(constants).toContain('label: "Crédito manual"');
    expect(constants).toContain('label: "Débito manual"');

    const payment = read("src/pages/pdv/components/PdvPaymentScreenTeste.tsx");
    expect(payment).toMatch(/Pix manual:/);
    expect(payment).toMatch(/Cartão manual:/);
    expect(payment).toMatch(/sem conciliação automática/);
    expect(payment).toMatch(/cupom desta venda é não fiscal/);

    const split = read("src/components/pdv/PdvSplitPayment.tsx");
    expect(split).toContain('label: "Crédito manual"');
    expect(split).toMatch(/Pix manual e cartão manual/);

    const success = read("src/pages/pdv/components/PdvSaleSuccessScreen.tsx");
    expect(success).toMatch(/Cupom não fiscal — o ItaSuper não emite nota fiscal nem NFC-e/);
  });

  it("Meu Plano e plansInfo declaram o manual e o não fiscal", () => {
    const plano = read("src/components/StoreSubscription.tsx");
    expect(plano).toMatch(/O que é manual no seu PDV/);
    expect(plano).toMatch(/Pix manual e cartão manual/);
    expect(plano).toMatch(/não emite nota fiscal nem NFC-e/);

    const plans = read("src/lib/plansInfo.ts");
    expect(plans).toMatch(/Pix manual e cartão manual — sem conciliação automática/);
    expect(plans).toMatch(/Cupom não fiscal \(sem nota fiscal nem NFC-e\)/);
  });
});

describe("item 8 — padrões seguros", () => {
  it("teto de gaveta: desligado por padrão, sugestão sem ligar escondido", () => {
    const card = read("src/pages/pdv/components/PdvDrawerLimitCard.tsx");
    expect(card).toMatch(/Estado atual: DESLIGADO/);
    expect(card).toMatch(/nasce desligado e a gente não liga por você/);
    expect(card).toMatch(/Sugestão para começar/);
    // Ligar continua exigindo salvar (com PIN do gerente no clique).
    expect(card).toMatch(/Salvar teto de gaveta/);

    const abertura = read("src/pages/pdv/components/PdvAberturaScreen.tsx");
    expect(abertura).toMatch(/teto de gaveta/);
    expect(abertura).toMatch(/sugestão: R\$ 300/);
    expect(abertura).toMatch(/nasce desligado/);
  });

  it("valor em estoque rotulado a venda × a custo, com cobertura", () => {
    const stock = read("src/pages/admin/tabs/StockTab.tsx");
    expect(stock).toContain("Valor em estoque (a preço de venda)");
    expect(stock).toMatch(/A custo:/);
    expect(stock).toMatch(/produto\(s\) sem custo cadastrado/);
    expect(stock).toMatch(/product_costs/);
    // Falha ao ler custo não derruba a aba nem finge total a custo.
    expect(stock).toMatch(/não deu para ler os custos agora/);
  });

  it("produto por peso nasce com controle definido ou aviso claro", () => {
    const dialog = read("src/pages/pdv/components/PdvCreateWeightProductDialog.tsx");
    expect(dialog).toMatch(/useState\(true\)/); // trackStock nasce ligado
    expect(dialog).toMatch(/Sem controle de estoque: a venda por peso não baixa kg/);
    expect(dialog).toMatch(/nasce com 0 kg controlado/);

    const form = read("src/pages/admin/components/teste/ProductCardTeste.tsx");
    expect(form).toMatch(/track_stock: true/);
    expect(form).toMatch(/Produto por peso sem controle de estoque/);
    expect(form).toMatch(/Quantos kg tem agora\?/);
  });

  it("abertura não pré-preenche troco e exige valor contado confirmado", () => {
    const abertura = read("src/pages/pdv/components/PdvAberturaScreen.tsx");
    // Limpa qualquer valor herdado do turno anterior ao montar.
    expect(abertura).toMatch(/setOpeningAmount\(""\)/);
    expect(abertura).toMatch(/a gente não repete o\s+troco do turno passado/);
    expect(abertura).toMatch(/Contei o dinheiro da gaveta agora/);
    // Sem confirmação, o submit não abre e o botão fica desabilitado.
    expect(abertura).toMatch(/if \(!countedConfirmed\)/);
    expect(abertura).toMatch(/!!operator && !countedConfirmed/);
    // Item 3 (reteste 22h): valor alto também trava sem confirmação extra.
    expect(abertura).toMatch(/guard\.needsManagerPin && !extraConfirmed/);
    // Mudar o valor desfaz a confirmação anterior.
    expect(abertura).toMatch(/setCountedConfirmed\(false\);\s*\}, \[openingAmount\]\)/);
  });
});
