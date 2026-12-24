import { describe, expect, it } from "vitest";
import {
  allocateOperatorSale,
  allocateWaiterSale,
  tabSaleContextLabel,
} from "@/lib/pdvOperatorAttribution";
import { calcPdvTurnoFaturamento } from "@/components/pdv/usePdvTurnoResumo";
import { parseManagerPinConfig } from "@/pages/pdv/state/pdvManagerPinActions";

// Cenários A/B do prompt técnico de 23/12/2026: garçom Renner,
// caixa Dono da loja (sem operador selecionado), autorizador
// Gerente Teste — nenhum papel sobrescreve o outro.
const vendaA = {
  total_price: 15.2,
  subtotal: 19,
  pdv_tab_id: "tab-a",
  metadata: {
    table_label: "QA Reteste 2312",
    waiter_operator_id: "g-renner",
    waiter_operator_name: "Renner",
    waiter_breakdown: [
      { operator_id: "g-renner", operator_name: "Renner", amount: 19 },
    ],
    cashier_operator_id: null,
    cashier_operator_name: "Dono da loja",
    authorized_by_operator_id: "gerente",
    authorized_by_name: "Gerente Teste",
    discount_authorized_by_name: "Gerente Teste",
  },
};
const vendaB = {
  total_price: 22.2,
  subtotal: 20,
  pdv_tab_id: "tab-b",
  metadata: {
    table_label: "QA Reteste 2312",
    service_fee: 2.2,
    waiter_operator_id: "g-renner",
    waiter_operator_name: "Renner",
    waiter_breakdown: [
      { operator_id: "g-renner", operator_name: "Renner", amount: 20 },
    ],
    cashier_operator_id: null,
    cashier_operator_name: "Dono da loja",
  },
};

describe("atribuição garçom × caixa × autorizador (23/12/2026)", () => {
  it("cenário A: histórico mostra garçom, caixa e autorizador separados", () => {
    expect(tabSaleContextLabel(vendaA)).toBe(
      "QA Reteste 2312 · garçom Renner · caixa Dono da loja · autorizado por Gerente Teste",
    );
  });

  it("cenários A+B: relatório do garçom soma 2 comandas e R$ 37,40", () => {
    const shares = [...allocateWaiterSale(vendaA), ...allocateWaiterSale(vendaB)];
    expect(shares).toHaveLength(2);
    expect(shares.every((s) => s.name === "Renner")).toBe(true);
    expect(shares.reduce((a, s) => a + s.amount, 0)).toBeCloseTo(37.4, 2);
    expect(shares[0].amount).toBeCloseTo(15.2, 2);
    expect(shares[1].amount).toBeCloseTo(22.2, 2);
  });

  it("caixa é quem fechou; autorizador e garçom não viram caixa", () => {
    const share = allocateOperatorSale({
      amount: 15.2,
      operator_id: null,
      created_by: "dono",
      orders: { metadata: vendaA.metadata },
    });
    expect(share).toEqual([
      { key: "nome:Dono da loja", operatorId: null, userId: "dono",
        name: "Dono da loja", amount: 15.2 },
    ]);
  });

  it("venda antiga sem garçom não ganha garçom inventado", () => {
    expect(allocateWaiterSale({
      total_price: 30, subtotal: 30,
      metadata: { cashier_operator_name: "Caixa Ana" },
    })).toEqual([]);
    expect(tabSaleContextLabel({
      pdv_tab_id: "tab-old",
      metadata: { cashier_operator_name: "Caixa Ana" },
    })).toBe("Comanda · caixa Caixa Ana");
  });

  it("bruto não é o líquido: bruto − desconto + taxa − devoluções", () => {
    // Exemplo do prompt: bruto 662,50; descontos 51,66; taxa 18,35.
    const f = calcPdvTurnoFaturamento(662.5, 0, {
      descontosReais: 51.66,
      taxaServicoReais: 18.35,
    });
    expect(f.bruto).toBe(662.5);
    expect(f.liquido).toBe(629.19);
  });

  it("Dono no caixa 0/11 desliga o PIN de desconto acima do limite", () => {
    const dono = parseManagerPinConfig({
      pdv_manager_pin_actions: {
        sangria: false, suprimento: false, desconto_acima_limite: false,
        cancelar_venda: false, reembolso: false,
        criar_editar_produto: false, ajustar_estoque: false,
        fechar_com_diferenca: false, recebido_alto: false,
        vale_acima_limite: false, trocar_segmento: false,
      },
    });
    expect(dono.desconto_acima_limite).toBe(false);
    expect(parseManagerPinConfig(null).desconto_acima_limite).toBe(true);
  });
});
