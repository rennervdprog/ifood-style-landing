/**
 * Testes ESTÁTICOS do Bloco 3 do pacote E2E PDV (18/12/2026) —
 * operação que quebra venda:
 * A3 comanda com item avulso nunca fechava; A4 desconto 100%/total
 * zero/parcela zero quebrava com erro cru; A5 peso sem peso vendia a
 * R$ 0,01 e peso x quantidade baixava só uma pesagem; A6 baixa de
 * estoque dependia de flag do cliente; A7 variante apparel no balcão
 * não baixava nem travava; A8 client_uuid de outra loja = sucesso
 * falso. + mensagem clara da trava de colunas de stores (Parte A).
 *
 * A prova comportamental é o gesto real na Loja Demonstração com
 * rollback (relatório da entrega); aqui travamos a migration e o
 * front para a correção não regredir em silêncio.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261218160000_pdv_bloco3_operacao.sql";
const sql = readFileSync(
  join(process.cwd(), "supabase", "migrations", MIGRATION),
  "utf8",
);
const sqlCode = sql
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n")
  .toLowerCase();

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("Bloco 3 — operação que quebra venda", () => {
  it("A3: item avulso fecha comanda (guarda NULL + product_id aceita NULL)", () => {
    expect(sqlCode).toContain(
      "create or replace function public.block_restricted_pharmacy_order_item()",
    );
    expect(sqlCode).toContain("if new.product_id is null then");
    expect(sqlCode).toContain(
      "alter table public.order_items alter column product_id drop not null",
    );
    // Nome do avulso preservado no histórico.
    expect(sqlCode).toContain("'avulso_name', _item.name");
  });

  it("A4: cortesia/parcela zero sem movimento zero nem erro cru", () => {
    // Finalize e close_tab pulam parcela zero.
    expect(
      sqlCode.split("if (v_payment->>'amount')::numeric = 0 then continue;")
        .length - 1,
    ).toBe(1);
    expect(
      sqlCode.split("if (_payment->>'amount')::numeric = 0 then continue;")
        .length - 1,
    ).toBe(1);
    // Total zero pode vir sem pagamentos; total > 0 sem pagamentos recusa.
    expect(sqlCode).toContain("jsonb_array_length(v_payments) = 0 and v_expected_total > 0");
    expect(sqlCode).toContain("jsonb_array_length(_payments) = 0) and _total > 0");
    expect(sqlCode).toContain("'cortesia'");
    // A constraint do caixa NÃO é afrouxada.
    expect(sqlCode).not.toContain("pdv_movements_amount_positive");
  });

  it("A5: produto por peso exige peso > 0; baixa é peso x quantidade", () => {
    expect(sqlCode).toContain("invalid_weight: produto vendido por peso exige informar o peso");
    expect(sqlCode).toContain("invalid_weight: o peso precisa ser maior que zero");
    expect(sqlCode).toContain("return _weight_grams * _quantity / 1000");
    expect(sqlCode).toContain(
      "convert_stock_unit(_weight_grams * _quantity, 'g', v_unit)",
    );
    // Espelho da pré-checagem no front.
    const checkout = read("src/pages/pdv/state/usePdvCheckout.ts");
    expect(checkout).toContain("grams * Math.abs(item.quantity)");
  });

  it("A6: baixa de estoque sempre no servidor, sem flag do cliente", () => {
    expect(sqlCode).not.toContain("decrement_stock");
    expect(sqlCode).toContain(
      "perform public.pdv_decrement_order_items(v_order_id, true);",
    );
    expect(sqlCode).toContain("'stock_decremented', true");
  });

  it("A7: variante baixa e trava; apparel sem variante é recusado", () => {
    expect(sqlCode).toContain(
      "create or replace function public.apparel_decrement_sale_internal(",
    );
    expect(sqlCode).toContain("insufficient_stock: variant_id=%");
    // Claim idempotente por linha do pedido.
    expect(sqlCode).toContain("'pdv_sale:' || _order_item_id::text");
    expect(sqlCode).toContain(
      "missing_variant: escolha o tamanho/cor do produto antes de vender",
    );
    // Interna fechada para papéis de API.
    expect(sqlCode).toContain(
      "revoke execute on function public.apparel_decrement_sale_internal(uuid, uuid, numeric, uuid, uuid)",
    );
  });

  it("A8: client_uuid de outra loja é recusa clara, sem sucesso falso", () => {
    expect(
      sqlCode.split("client_uuid_conflict:").length - 1,
    ).toBeGreaterThanOrEqual(2);
    // Idempotência na mesma loja preservada.
    expect(sqlCode).toContain(
      "where client_uuid = v_client_uuid and store_id = v_store_id",
    );
    const checkout = read("src/pages/pdv/state/usePdvCheckout.ts");
    expect(checkout).toContain("client_uuid_conflict");
    expect(checkout).toContain("invalid_weight");
    expect(checkout).toContain("missing_variant");
  });

  it("Parte A: trava de colunas de stores com mensagem clara", () => {
    expect(sqlCode).toContain(
      "create or replace function public.guard_store_protected_columns()",
    );
    expect(sqlCode).toContain("array_append(v_changed, 'legacy_pdv')");
    // O padrão que gerava 'malformed array literal' não volta.
    expect(sqlCode).not.toContain("v_changed := v_changed ||");
  });
});
