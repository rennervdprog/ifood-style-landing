import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  allocatePaidCents,
  refundQtyCents,
  saleRefundStatus,
} from "@/pages/pdv/refundItems";
import { auditEventLabel } from "@/pages/pdv/auditLog";
import {
  suggestRefundLegs,
  validateRefundLegs,
  refundCashCents,
} from "@/pages/pdv/apparel/refund";
import { findForbiddenBoutiqueTerms, pdvSegmentLabels } from "@/pages/pdv/state/pdvSegmentLabels";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("reembolso parcial por item — cálculo em centavos", () => {
  it("2 × R$ 3,25 dinheiro: reembolsa 1 = R$ 3,25, líquido R$ 3,25, restante zera", () => {
    const [line] = allocatePaidCents(
      [{ id: "a", quantity: 2, unitPrice: 3.25 }],
      650,
    );
    expect(line.paidCents).toBe(650);
    expect(refundQtyCents(line, 1)).toBe(325);
    const after = allocatePaidCents(
      [{ id: "a", quantity: 2, unitPrice: 3.25, refundedQuantity: 1, refundedCents: 325 }],
      650,
    )[0];
    expect(after.remainingQuantity).toBe(1);
    expect(after.remainingCents).toBe(325);
    expect(refundQtyCents(after, 1)).toBe(325);
    expect(saleRefundStatus({ totalPaidCents: 650, refundedCents: 325 })).toEqual({
      status: "parcialmente_reembolsada",
      label: "Parcialmente reembolsada",
      remainingCents: 325,
    });
    expect(saleRefundStatus({ totalPaidCents: 650, refundedCents: 650 }).status)
      .toBe("reembolsada");
  });

  it("desconto rateado determinístico: soma das linhas = total pago, centavo exato", () => {
    // Bruto 3×10 + 1×7 = 37, desconto de 10% -> pago 33,30.
    const lines = allocatePaidCents(
      [
        { id: "a", quantity: 3, unitPrice: 10 },
        { id: "b", quantity: 1, unitPrice: 7 },
      ],
      3330,
    );
    expect(lines.reduce((s, l) => s + l.paidCents, 0)).toBe(3330);
    expect(lines[0].paidCents).toBe(2700);
    expect(lines[1].paidCents).toBe(630);
    // 1 de 3 da linha a: 900; depois mais 1: 900; última: 900.
    expect(refundQtyCents(lines[0], 1)).toBe(900);
  });

  it("centavo ímpar não sobra nem falta na última unidade", () => {
    const [line] = allocatePaidCents(
      [{ id: "a", quantity: 3, unitPrice: 3.33 }],
      1000,
    );
    const first = refundQtyCents(line, 1);
    const second = refundQtyCents(
      { ...line, refundedQuantity: 1, refundedCents: first, remainingQuantity: 2, remainingCents: 1000 - first },
      1,
    );
    const third = refundQtyCents(
      { ...line, refundedQuantity: 2, refundedCents: first + second, remainingQuantity: 1, remainingCents: 1000 - first - second },
      1,
    );
    expect(first + second + third).toBe(1000);
  });
});

describe("auditoria e rótulos (item 2)", () => {
  it("reembolso/cancelamento têm rótulo em português, nunca código cru", () => {
    expect(auditEventLabel("reembolso_itens")).toBe("Reembolso de itens");
    expect(auditEventLabel("reembolso_boutique")).toBe("Reembolso boutique");
    expect(auditEventLabel("cancelar_venda")).toBe("Venda cancelada");
  });

  it("histórico: retorno nunca é Suprimento e vales só na aba Vales", () => {
    const src = read("src/components/pdv/PdvHistorico.tsx");
    expect(src).toContain('m.type === "refund" ? "Reembolso"');
    expect(src).toContain('m.type === "cancellation" ? "Cancelamento de venda"');
    expect(src).toContain('{ id: "vales", label: "Vales" }');
    expect(src).toContain('filter === "vales" && (voucherEvents.length > 0');
    expect(src).toContain("max-h-[38dvh] overflow-y-auto");
    expect(src).toContain("Reembolsar itens");
    expect(src).toContain("cancelada");
  });

  it("migration: operador obrigatório, PIN fora da auditoria, idempotência", () => {
    const sql = read("supabase/migrations/20261220230000_pdv_reembolso_parcial_itens.sql");
    expect(sql).toContain("refund_operator_required");
    expect(sql).toContain("apparel_assert_selected_manager");
    expect(sql).toContain("UNIQUE (store_id, idempotency_key)");
    expect(sql).toContain("'reembolso_itens'");
    expect(sql).toContain("refund_exceeds_drawer");
    expect(sql).toContain("sale_partially_refunded");
    // PIN nunca entra em detalhe/metadata gravado.
    expect(sql).not.toMatch(/jsonb_build_object\([^)]*manager_pin/);
    expect(sql).not.toContain("'pin',");
  });
});

describe("linguagem boutique (item 4)", () => {
  it("dicionário boutique sem termos proibidos; lanches mantém os seus", () => {
    const boutique = pdvSegmentLabels("boutique");
    const text = Object.values(boutique).flat().join(" ");
    expect(findForbiddenBoutiqueTerms(text)).toEqual([]);
    expect(boutique.productsLabel).toBe("Modelos");
    expect(pdvSegmentLabels("lanches").storeNamePlaceholder).toContain("Lanches");
  });

  it("diálogo de reembolso sem texto de alimentação", () => {
    const src = read("src/components/pdv/PdvRefundItemsDialog.tsx");
    expect(findForbiddenBoutiqueTerms(src)).toEqual([]);
  });
});

describe("lacunas da auditoria do PR (20/12, itens 1/2/7)", () => {
  it("dividido com desconto: sugestão na forma original soma exata, soma errada bloqueia", () => {
    // Venda dividida dinheiro 30 + Pix 20, devolve R$ 3,25 (com desconto).
    const legs = suggestRefundLegs({
      returnTotalCents: 325,
      originalLegs: [
        { method: "dinheiro", amount: 30 },
        { method: "pix_manual", amount: 20 },
      ],
      primaryMethod: "dinheiro",
    });
    expect(legs.reduce((sum, l) => sum + l.amount_cents, 0)).toBe(325);
    expect(validateRefundLegs(legs, 325)).toBeNull();
    expect(refundCashCents(legs)).toBe(195); // 60% dinheiro sai da gaveta
    // Um centavo a menos bloqueia.
    const wrong = legs.map((l, i) =>
      i === 0 ? { ...l, amount_cents: l.amount_cents - 1 } : l);
    expect(validateRefundLegs(wrong, 325)).not.toBeNull();
    // Pix puro não mexe na gaveta.
    expect(refundCashCents([{ method: "pix_manual", amount_cents: 325 }])).toBe(0);
  });

  it("rateio determinístico no empate de resto (mesma entrada, mesma saída)", () => {
    const input = [
      { id: "a", quantity: 1, unitPrice: 10 },
      { id: "b", quantity: 1, unitPrice: 10 },
      { id: "c", quantity: 1, unitPrice: 10 },
    ];
    const first = allocatePaidCents(input, 1000).map((l) => l.paidCents);
    const second = allocatePaidCents(input, 1000).map((l) => l.paidCents);
    expect(first).toEqual(second);
    expect(first.reduce((x, y) => x + y, 0)).toBe(1000);
  });

  it("migration: coluna refund_status, item duplicado recusado, autorizador nunca em branco", () => {
    const sql = read("supabase/migrations/20261220230000_pdv_reembolso_parcial_itens.sql");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS refund_status");
    expect(sql).toContain("item repetido no reembolso");
    expect(sql).toContain("Dono da loja (sem gerente cadastrado)");
    // Auditoria com estoque e gaveta antes/depois, forma no cancelamento.
    expect(sql).toContain("estoque %s → %s");
    expect(sql).toContain("gaveta R$ %s → R$ %s");
    expect(sql).toContain("forma: %s");
    // Concorrência: venda travada FOR UPDATE + chave única.
    expect(sql).toContain("FROM public.orders WHERE id = v_order_id FOR UPDATE");
  });

  it("diálogo: bruto/líquido/restante visíveis e sem depender de coluna pré-migration", () => {
    const src = read("src/components/pdv/PdvRefundItemsDialog.tsx");
    expect(src).toContain("Bruto da venda");
    expect(src).toContain("Líquido atual");
    expect(src).toContain("Restante reembolsável");
    expect(src).not.toContain("payments, refund_status");
  });
});
