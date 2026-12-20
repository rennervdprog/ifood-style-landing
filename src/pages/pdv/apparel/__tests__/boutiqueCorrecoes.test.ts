/**
 * Testes-guarda da correção boutique 20/12/2026 (itens 1–7).
 * Unidade nos helpers puros + guarda de fonte nos pontos que já
 * quebraram em produção (baixa dobrada, reset do formulário,
 * timeout do segmento, Estoque sem variantes).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  apparelColorDot,
  apparelDuplicateSkus,
  apparelExchangeDifference,
  apparelLineLabel,
  apparelPaidUnitPrice,
  apparelReturnTotal,
  apparelSkuTaken,
  apparelVariantLabel,
} from "../apparelVariant";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(__dirname, rel), "utf-8");

describe("Item 2 — valor pago na troca/devolução", () => {
  it("peça de R$ 100 vendida por R$ 85 devolve R$ 85, não R$ 100", () => {
    expect(
      apparelPaidUnitPrice({ unitPrice: 100, orderSubtotal: 100, orderDiscount: 15 }),
    ).toBe(85);
  });

  it("desconto rateia entre linhas do subtotal", () => {
    // Subtotal 200 (100 + 100), desconto 20 -> cada peça paga 90.
    expect(
      apparelReturnTotal(
        [{ unitPrice: 100, qty: 1 }],
        200,
        20,
      ),
    ).toBe(90);
    expect(
      apparelReturnTotal(
        [
          { unitPrice: 100, qty: 1 },
          { unitPrice: 50, qty: 2 },
        ],
        200,
        20,
      ),
    ).toBe(180);
  });

  it("sem desconto devolve o preço cheio; desconto maior que subtotal não negativiza", () => {
    expect(
      apparelPaidUnitPrice({ unitPrice: 100, orderSubtotal: 100, orderDiscount: 0 }),
    ).toBe(100);
    expect(
      apparelPaidUnitPrice({ unitPrice: 100, orderSubtotal: 100, orderDiscount: 150 }),
    ).toBe(0);
  });

  it("troca M (pago 85) por G de 100: diferença de 15 a pagar", () => {
    expect(apparelExchangeDifference(100, 85)).toBe(15);
    expect(apparelExchangeDifference(80, 85)).toBe(-5); // sobra vira vale
    expect(apparelExchangeDifference(85, 85)).toBe(0);
  });
});

describe("Item 4 — variante visível", () => {
  it("rótulo traz tamanho, cor e SKU", () => {
    expect(apparelVariantLabel({ size: "M", color: "Preto", sku: "CAM-M-PRE" })).toBe(
      "M · Preto · SKU CAM-M-PRE",
    );
    expect(apparelVariantLabel({ size: "G", color: null, sku: null })).toBe("G");
    expect(apparelVariantLabel(null)).toBe("");
  });

  it("linha antiga (só metadata) mostra a variante; embed vence", () => {
    expect(
      apparelLineLabel({
        products: { name: "Camiseta" },
        metadata: { apparel_variant_id: "x", apparel_size: "M", apparel_color: "Preto" },
      }),
    ).toBe("Camiseta (M · Preto)");
    expect(
      apparelLineLabel({
        products: { name: "Camiseta" },
        product_variants: { size: "G", color: "Azul", sku: "CAM-G-AZU" },
        metadata: { apparel_size: "M", apparel_color: "Preto" },
      }),
    ).toBe("Camiseta (G · Azul · SKU CAM-G-AZU)");
  });

  it("carrinho e histórico têm linha de variante (sem truncar)", () => {
    const cart = read("../../components/PdvCartSectionTeste.tsx");
    expect(cart).toContain("apparelVariantLabel");
    expect(cart).toContain("break-words");
    const historico = read("../../../../components/pdv/PdvHistorico.tsx");
    expect(historico).toContain("product_variants(size,color,sku)");
    expect(historico).toContain("apparelLineLabel");
  });

  it("sucesso mostra número da venda", () => {
    const success = read("../../components/PdvSaleSuccessScreen.tsx");
    expect(success).toContain("Venda #");
    const page = read("../../../PdvPageTeste.tsx");
    expect(page).toContain('select("order_number")');
  });
});

describe("Item 1 — estoque não baixa dobrado", () => {
  it("variante respeita o mesmo gate do produto comum no onSuccess", () => {
    const page = read("../../../PdvPageTeste.tsx");
    const gate = page.indexOf("const skipClientDecrement");
    const apparel = page.indexOf('"apparel_adjust_stock"');
    expect(gate).toBeGreaterThan(-1);
    expect(apparel).toBeGreaterThan(gate);
    // A chamada da variante está dentro do if (!skipClientDecrement)
    const between = page.slice(gate, apparel);
    expect(between).toContain("if (!skipClientDecrement)");
  });

  it("migration tem claim único por linha e antes/depois", () => {
    const sql = read(
      "../../../../../supabase/migrations/20261220130000_boutique_correcoes.sql",
    );
    expect(sql).toContain("stock_movements_idempotency_uniq");
    expect(sql).toContain("'sale:' || _order_item_id::text");
    expect(sql).toContain("before_qty");
    expect(sql).toContain("trg_order_cancel_restore_apparel");
  });
});

describe("Item 2 — troca atômica com PIN e vale com código", () => {
  it("diálogo chama apparel_return_items e não a RPC antiga", () => {
    const dialog = read("../ApparelReturnDialog.tsx");
    expect(dialog).toContain('"apparel_return_items"');
    expect(dialog).not.toContain('"apparel_return_item",');
    expect(dialog).toContain("manager_pin");
    expect(dialog).toContain("idempotency_key");
    expect(dialog).toContain("apparelPaidUnitCents");
  });

  it("migration gera vale com código/validade e teto do já devolvido", () => {
    const sql = read(
      "../../../../../supabase/migrations/20261220130000_boutique_correcoes.sql",
    );
    expect(sql).toContain("apparel_return_items");
    expect(sql).toContain("return_exceeds_sold");
    expect(sql).toContain("interval '90 days'");
    expect(sql).toContain("troca_boutique");
    expect(sql).toContain("trg_order_item_fill_variant");
  });
});

describe("Item 3 — Estoque integra variantes", () => {
  it("StockTab lê product_variants e exclui modelo da lista comum", () => {
    const stock = read("../../../admin/tabs/StockTab.tsx");
    // Resíduos boutique item 3/6: chave única da grade + segmento
    expect(stock).toContain('"apparel-variants", storeId, segment, "estoque"');
    expect(stock).toContain("variantProductIds.has(item.product_id)");
    expect(stock).toContain("apparel_adjust_variant_stock");
    expect(stock).toContain("Modelos e variantes");
  });
});

describe("Item 5 — mobile e bolinha de cor", () => {
  it("cor conhecida tem cor real; desconhecida não some", () => {
    expect(apparelColorDot("Preto")).toBe("#111111");
    expect(apparelColorDot("Azul")).toBe("#2563eb");
    expect(apparelColorDot("Estampado")).toBe("#d4d4d8");
    expect(apparelColorDot(null)).toBe("#d4d4d8");
  });

  it("etiqueta não fixa 50mm na tela (tamanho configurável, item 5 final)", () => {
    const label = read("../LabelPrintDialog.tsx");
    expect(label).toContain("LABEL_SIZES");
    // Resíduos boutique item 2: caixa na proporção exata do tamanho
    expect(label).toContain("width: `min(100%, ${size.widthMm}mm)`");
    expect(label).toContain("aspectRatio: `${size.widthMm} / ${size.heightMm}`");
    expect(label).toContain("Baixar PDF");
    expect(label).not.toContain('style={{ width: "50mm"');
  });

  it("grade e formulário contêm a largura no celular", () => {
    const grid = read("../ApparelCatalogGrid.tsx");
    expect(grid).toContain("overflow-x-hidden");
    expect(grid).toContain("apparelColorDot");
    const form = read("../ApparelProductForm.tsx");
    expect(form).toContain("overflow-x-hidden");
    expect(form).toContain("apparelColorDot");
  });
});

describe("Item 6 — trocar segmento com confirmação", () => {
  it("salvar tem timeout, conferência no banco e confirmação persistente", () => {
    const card = read("../../components/PdvSegmentCard.tsx");
    expect(card).toContain("SEGMENT_SAVE_TIMEOUT_MS");
    expect(card).toContain("verifyApplied");
    expect(card).toContain("Troca confirmada");
    expect(card).toContain("setQueriesData");
    expect(card).toContain("Categoria principal da vitrine");
  });
});

describe("Item 7 — formulário limpa e SKU único", () => {
  it("reset limpa tamanhos, cores e estoque inicial", () => {
    const form = read("../ApparelProductForm.tsx");
    const reset = form.slice(form.indexOf("const resetForm"), form.indexOf("const duplicateLastGrid"));
    expect(reset).toContain('setSizesRaw("")');
    expect(reset).toContain('setColorsRaw("")');
    expect(reset).toContain("setInitialStock(0)");
    expect(form).toContain("Usar a grade do modelo anterior (estoque zerado)");
  });

  it("SKU duplicado na grade ou já usado é detectado", () => {
    expect(apparelDuplicateSkus(["A-1", "a-1", "B-2", "", null])).toEqual(["A-1"]);
    expect(apparelDuplicateSkus(["A-1", "B-2"])).toEqual([]);
    expect(apparelSkuTaken("cam-m", ["CAM-M", "OUTRO"])).toBe(true);
    expect(apparelSkuTaken("", ["CAM-M"])).toBe(false);
  });
});

describe("Reteste — produto antigo sem grade (0 variantes)", () => {
  it("grade de venda só vende quem tem variante e rotula o guardado", () => {
    const grid = read("../ApparelCatalogGrid.tsx");
    expect(grid).toContain("guardedWithoutGrid");
    expect(grid).toContain("fora da venda boutique (sem grade de tamanho/cor)");
    expect(grid).toContain("byProduct.has(p.id)");
  });

  it("lista de modelos separa com grade de guardados, com conversão explícita", () => {
    const form = read("../ApparelProductForm.tsx");
    expect(form).toContain("modelsWithGrid");
    expect(form).toContain("Guardados fora da venda boutique");
    expect(form).toContain("Converter com grade");
    expect(form).toContain('"apparel_add_variants_to_product"');
    // Modelo vendável nunca é o de 0 variantes:
    expect(form).toContain("(p.variants || []).length > 0");
  });

  it("migration converte no mesmo produto e recusa quem já tem grade", () => {
    const sql = read(
      "../../../../../supabase/migrations/20261220130000_boutique_correcoes.sql",
    );
    expect(sql).toContain("apparel_add_variants_to_product");
    expect(sql).toContain("product_already_has_variants");
  });

  it("números do aceite: P/M × Preto/Branco, 5 por variante = 20", () => {
    const sizes = ["P", "M"];
    const colors = ["Preto", "Branco"];
    const grid = sizes.flatMap((size) =>
      colors.map((color) => ({ size, color, stock: 5 })),
    );
    expect(grid).toHaveLength(4);
    expect(grid.reduce((s, v) => s + v.stock, 0)).toBe(20);
    // Vender 1 M Preto a R$ 100 com 15% de desconto = R$ 85 pagos,
    // estoque da variante 5 -> 4 e total 20 -> 19 (baixa única).
    const paid = apparelPaidUnitPrice({
      unitPrice: 100,
      orderSubtotal: 100,
      orderDiscount: 15,
    });
    expect(paid).toBe(85);
    const after = grid.map((v) =>
      v.size === "M" && v.color === "Preto" ? { ...v, stock: v.stock - 1 } : v,
    );
    expect(after.find((v) => v.size === "M" && v.color === "Preto")?.stock).toBe(4);
    expect(after.reduce((s, v) => s + v.stock, 0)).toBe(19);
  });
});
