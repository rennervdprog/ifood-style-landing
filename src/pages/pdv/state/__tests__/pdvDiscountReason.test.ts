import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  discountDetailText,
  discountReasonAuditText,
  discountReasonLabel,
  discountReasonPayload,
  isDiscountReasonValid,
} from "../pdvDiscountReason";

describe("motivo do desconto (P0 PR2)", () => {
  it("categoria da lista é válida sem texto", () => {
    expect(isDiscountReasonValid({ category: "negociacao", text: "" })).toBe(true);
    expect(isDiscountReasonValid({ category: "cliente_fiel", text: "" })).toBe(true);
  });

  it("sem categoria ou categoria fora da lista é inválido", () => {
    expect(isDiscountReasonValid({ category: null, text: "" })).toBe(false);
    expect(isDiscountReasonValid(null)).toBe(false);
    expect(
      isDiscountReasonValid({ category: "qualquer" as never, text: "" }),
    ).toBe(false);
  });

  it("outro exige texto com 3+ caracteres", () => {
    expect(isDiscountReasonValid({ category: "outro", text: "" })).toBe(false);
    expect(isDiscountReasonValid({ category: "outro", text: "ab" })).toBe(false);
    expect(isDiscountReasonValid({ category: "outro", text: "  brinde  " })).toBe(true);
  });

  it("rótulo e texto de auditoria em português, sem slug cru", () => {
    expect(discountReasonLabel("erro_preco")).toBe("Erro de preço");
    expect(discountReasonAuditText({ category: "promocao", text: "" })).toBe("Promoção");
    expect(discountReasonAuditText({ category: "outro", text: "brinde" })).toBe(
      "Outro: brinde",
    );
    expect(discountReasonAuditText({ category: null, text: "" })).toBeNull();
  });

  it("detalhe da venda: motivo dentro do limite, motivo + autorizador acima", () => {
    expect(discountDetailText("negociacao", null, null)).toBe("Negociação");
    expect(discountDetailText("negociacao", null, "Gerente Teste")).toBe(
      "Negociação · autorizado por Gerente Teste",
    );
    expect(discountDetailText("outro", "brinde", "Gerente Teste")).toBe(
      "Outro: brinde · autorizado por Gerente Teste",
    );
    // Legada sem motivo: só o autorizador, sem inventar motivo.
    expect(discountDetailText(null, null, "Gerente Teste")).toBe(
      "autorizado por Gerente Teste",
    );
    // Sem desconto auditável: linha como antes.
    expect(discountDetailText(null, null, null)).toBeNull();
  });

  it("payload normaliza texto vazio para null", () => {
    expect(discountReasonPayload({ category: "negociacao", text: "  " })).toEqual({
      category: "negociacao",
      text: null,
    });
    expect(discountReasonPayload(null)).toEqual({ category: null, text: null });
  });

  it("migration grava evento no servidor e aposenta a overload antiga", () => {
    const sql = readFileSync(
      resolve(
        process.cwd(),
        "supabase/migrations/20261230130000_pdv_motivo_desconto_cancelamento.sql",
      ),
      "utf8",
    );
    expect(sql).toContain("pdv_discount_reason_category");
    expect(sql).toContain("checkout_discount_reason_category");
    expect(sql).toContain("'desconto_venda'");
    expect(sql).toContain("pdv_record_discount_audit");
    expect(sql).toContain("discount_reason_required");
    expect(sql).toContain(
      "DROP FUNCTION IF EXISTS public.pdv_cancel_sale(uuid, text, text)",
    );
    expect(sql).toContain(
      "DROP FUNCTION IF EXISTS public.pdv_remove_tab_item(uuid, text)",
    );
    const checkout = readFileSync(
      resolve(process.cwd(), "src/pages/pdv/state/usePdvCheckout.ts"),
      "utf8",
    );
    // Fila offline: motivo vai, PIN do desconto nunca persiste e
    // desconto autorizado por PIN não enfileira.
    expect(checkout).toContain("discount_reason_category");
    expect(checkout).toContain("manager_pin: _discountPin");
    expect(checkout).toContain("shouldQueueOffline && discountManagerPin");
    // Nenhum PIN é gravado em coluna/metadata pela migration.
    expect(sql).not.toMatch(/manager_pin\s*[,)]\s*\n?\s*(text|jsonb)/i);
  });
});
