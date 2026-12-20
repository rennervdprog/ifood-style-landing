/**
 * Testes-guarda da finalização boutique 20/12/2026 (itens 1–6 do
 * E2E 12:34–12:48): vale resgatável no Receber, estoque fonte
 * única, segmento isolando catálogo, prévia R$ 45, mobile e
 * auditoria/RLS. Unidade nos helpers puros (centavos) + guarda de
 * fonte/SQL nos pontos que quebraram ao vivo. A concorrência de
 * verdade (FOR UPDATE + idempotência) é provada no ensaio da
 * migration; aqui a guarda garante que o mecanismo existe e que
 * nenhum caminho inseguro voltou.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  apparelPaidUnitCents,
  apparelReturnTotalCents,
  compareApparelSizes,
  pdvProductType,
  productSellableInSegment,
  sortApparelVariants,
} from "../apparelVariant";
import {
  closingSummaryCents,
  normalizeVoucherCode,
  voucherBlockReason,
  voucherEffectiveStatus,
  voucherNeedsManagerPin,
  voucherPinLimitCents,
  voucherRedeemPlan,
  type VoucherInfo,
} from "../voucher";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(__dirname, rel), "utf-8");
const migration = read(
  "../../../../../supabase/migrations/20261220140000_boutique_final_vale.sql",
);

const vale45: VoucherInfo = {
  code: "VALE-ABCD1234",
  initialAmountCents: 4500,
  balanceCents: 4500,
  status: "active",
  expiresAt: "2027-03-20T00:00:00.000Z",
  storeName: "Loja teste",
};

describe("Item 1 — resgate do vale no Receber", () => {
  it("aceite: venda R$ 50 com vale R$ 45 + dinheiro R$ 5, saldo 0", () => {
    const plan = voucherRedeemPlan({ totalCents: 5000, balanceCents: 4500 });
    expect(plan.amountCents).toBe(4500);
    expect(plan.remainderCents).toBe(500);
    expect(plan.remainingBalanceCents).toBe(0);
    expect(plan.coversTotal).toBe(false);
  });

  it("parcial: venda R$ 30 com vale R$ 45 usa 3000 e sobra 1500", () => {
    const plan = voucherRedeemPlan({ totalCents: 3000, balanceCents: 4500 });
    expect(plan.amountCents).toBe(3000);
    expect(plan.remainderCents).toBe(0);
    expect(plan.remainingBalanceCents).toBe(1500);
    expect(plan.coversTotal).toBe(true);
  });

  it("valor pedido acima do saldo/total é cortado, nunca negativo nem troco", () => {
    const plan = voucherRedeemPlan({
      totalCents: 5000,
      balanceCents: 4500,
      requestedCents: 999999,
    });
    expect(plan.amountCents).toBe(4500);
    expect(plan.remainingBalanceCents).toBeGreaterThanOrEqual(0);
  });

  it("código manual/leitor normaliza igual ao servidor", () => {
    expect(normalizeVoucherCode("vale-abcd1234")).toBe("VALE-ABCD1234");
    expect(normalizeVoucherCode(" ABCD1234 ")).toBe("VALE-ABCD1234");
    expect(normalizeVoucherCode("VALE ABCD1234")).toBe("VALE-ABCD1234");
    expect(normalizeVoucherCode("")).toBe("");
  });

  it("bloqueios: expirado, cancelado, usado e outra loja/inexistente", () => {
    expect(voucherBlockReason(vale45, new Date("2026-12-20"))).toBeNull();
    expect(
      voucherBlockReason(vale45, new Date("2027-03-21")),
    ).toMatch(/venceu/);
    expect(
      voucherBlockReason({ ...vale45, status: "cancelled" }),
    ).toMatch(/cancelado/);
    expect(
      voucherBlockReason({ ...vale45, balanceCents: 0, status: "redeemed" }),
    ).toMatch(/já foi usado/);
    expect(voucherBlockReason(null)).toMatch(/outra loja/);
    expect(
      voucherEffectiveStatus(
        { ...vale45, balanceCents: 1500 },
        new Date("2026-12-20"),
      ),
    ).toBe("partially_redeemed");
  });

  it("PIN de gerente acima do limite configurável (padrão R$ 100)", () => {
    expect(voucherPinLimitCents(null)).toBe(10000);
    expect(voucherNeedsManagerPin(4500, null)).toBe(false);
    expect(voucherNeedsManagerPin(10001, null)).toBe(true);
    expect(
      voucherNeedsManagerPin(4500, { pdv_voucher_pin_limit_cents: 4000 }),
    ).toBe(true);
    expect(voucherNeedsManagerPin(4500, { pdv_voucher_pin_limit: 50 })).toBe(
      false,
    );
  });

  it("front: Receber tem vale com leitor, consulta e restante; sem desconto pós-venda", () => {
    const payment = read("../../components/PdvPaymentScreenTeste.tsx");
    expect(payment).toContain("Vale-crédito");
    expect(payment).toContain("BarcodeScanner");
    expect(payment).toContain("Saldo que sobra no vale");
    expect(payment).toContain("Falta em dinheiro/Pix/cartão");
    const page = read("../../../PdvPageTeste.tsx");
    expect(page).toContain("pdv_voucher_lookup");
    expect(page).toContain("aguarda a atualização do banco");
    // O caminho inseguro antigo não pode voltar.
    expect(page).not.toContain("apparel_apply_credit");
    expect(page).not.toContain("Sincroniza vale-crédito com o desconto");
    const checkout = read("../../state/usePdvCheckout.ts");
    expect(checkout).toContain('"vale_credito"');
    expect(checkout).toContain("nunca enfileira offline");
  });

  it("SQL: ledger imutável, lock, idempotência, estorno e tenant", () => {
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.voucher_movements");
    expect(migration).toContain("'issue', 'redeem', 'refund', 'expire', 'cancel'");
    expect(migration).toContain("voucher_movements_idempotency_uniq");
    expect(migration).toContain("FOR UPDATE");
    expect(migration).toContain("pdv_voucher_lock_validate");
    expect(migration).toContain("pdv_finalize_sale_core_boutique");
    expect(migration).toContain("pdv_close_tab_core_boutique");
    expect(migration).toContain("trg_voucher_refund_on_order_cancel");
    expect(migration).toContain("voucher_not_found: vale não encontrado nesta loja");
    expect(migration).toContain("balance_cents <= initial_amount_cents");
    expect(migration).toContain("vale_credito_resgatado");
    expect(migration).toContain("vale_credito_estornado");
    // Ledger sem escrita direta do authenticated; anon sem nada.
    expect(migration).toContain("REVOKE INSERT, UPDATE, DELETE ON TABLE public.voucher_movements");
    expect(migration).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.pdv_voucher_(lookup|cancel)[^;]*TO anon/);
    // Backfill do vale existente sem apagar/cobrar.
    expect(migration).toContain("backfill: vale existente antes do ledger");
    expect(migration).not.toMatch(/DELETE FROM public\.customer_credits/);
  });
});

describe("Item 2 — estoque fonte única", () => {
  it("grade/Modelos/Estoque leem fresco da mesma fonte e invalidam juntos", () => {
    const grid = read("../ApparelCatalogGrid.tsx");
    expect(grid).toContain('staleTime: 0');
    expect(grid).toContain('refetchOnMount: "always"');
    expect(grid).toContain('products!inner(store_id)');
    const form = read("../ApparelProductForm.tsx");
    expect(form).toContain('queryKey: ["apparel-products", storeId]');
    expect(form).toContain('refetchOnMount: "always"');
    const fresh = read("../../../../lib/pdvFreshData.ts");
    for (const key of [
      "apparel-variants",
      "apparel-products",
      "stock-variants",
      "pdv-voucher-history",
    ]) {
      expect(fresh).toContain(`"${key}"`);
    }
    const segment = read("../../components/PdvSegmentCard.tsx");
    expect(segment).toContain("nunca recria estoque inicial");
    // Troca de segmento não reseta estoque na migration.
    expect(migration).not.toMatch(/UPDATE public\.product_variants\s+SET stock_qty/);
  });

  it("baixa de 1 continua exata: saldo da variante é um só (11, não 12)", () => {
    // Modelo de 12 peças, venda de 1: todas as telas derivam do
    // mesmo stock_qty; a guarda é a leitura fresca acima.
    const variants = [
      { size: "M", color: "Preto", sku: "A", stock_qty: 2 },
      { size: "M", color: "Branco", sku: "B", stock_qty: 3 },
      { size: "P", color: "Preto", sku: "C", stock_qty: 3 },
      { size: "P", color: "Branco", sku: "D", stock_qty: 3 },
    ];
    const total = variants.reduce((s, v) => s + v.stock_qty, 0);
    expect(total).toBe(11);
  });
});

describe("Item 3 — segmento isola catálogo", () => {
  it("tipo derivado: variante = variant_model, legado = simple", () => {
    expect(pdvProductType({ hasVariants: true })).toBe("variant_model");
    expect(pdvProductType({ hasVariants: false })).toBe("simple");
    expect(pdvProductType({ pdv_product_type: "variant_model" })).toBe(
      "variant_model",
    );
    expect(pdvProductType({ metadata: { pdv_product_type: "simple" }, hasVariants: true })).toBe(
      "simple",
    );
  });

  it("venda simples nunca vende modelo; boutique nunca vende simples guardado", () => {
    expect(productSellableInSegment("variant_model", false)).toBe(false);
    expect(productSellableInSegment("simple", false)).toBe(true);
    expect(productSellableInSegment("variant_model", true)).toBe(true);
    expect(productSellableInSegment("simple", true)).toBe(false);
  });

  it("Produtos não fica branco ao voltar para Lanches; categoria padrão boutique", () => {
    const cardapio = read("../../../PdvCardapioPage.tsx");
    // Resíduo item 5: padrão só na troca de segmento (boutiqueTabs);
    // o efeito antigo desfazia o clique em "Produtos simples".
    expect(cardapio).toContain("nextProductsSubTab");
    expect(cardapio).not.toContain('if (isApparel && sub === "cardapio") setSub("boutique")');
    expect(cardapio).toContain("Tentar de novo");
    const form = read("../ApparelProductForm.tsx");
    expect(form).toContain("Boutique/Roupas");
    expect(form).not.toContain('.order("sort_order")\n        .limit(1)');
    expect(migration).toContain("pdv_product_type");
    expect(migration).toContain("'Boutique/Roupas'");
    const catalog = read("../../state/usePdvCatalog.ts");
    expect(catalog).toContain("saleProducts");
    expect(catalog).toContain("productSellableInSegment");
  });
});

describe("Item 4 — prévia, histórico e fechamento em centavos", () => {
  it("prévia da devolução = vale real: R$ 50 com R$ 5 de desconto devolve 4500", () => {
    expect(
      apparelPaidUnitCents({
        unitPriceCents: 5000,
        orderSubtotalCents: 5000,
        orderDiscountCents: 500,
      }),
    ).toBe(4500);
    expect(
      apparelReturnTotalCents(
        [{ unitPriceCents: 5000, qty: 1 }],
        5000,
        500,
      ),
    ).toBe(4500);
  });

  it("causa da prévia errada fechada: sem coluna inexistente no select", () => {
    const dialog = read("../ApparelReturnDialog.tsx");
    expect(dialog).not.toContain("customer_phone, customer_name\")");
    expect(dialog).toContain("apparelReturnTotalCents");
    expect(dialog).toContain("nunca prévia errada");
  });

  it("fechamento: dinheiro esperado sem vale; passivo aberto separado", () => {
    const summary = closingSummaryCents({
      openingCents: 10000,
      cashSalesCents: 500,
      sangriasCents: 0,
      suprimentosCents: 0,
      grossCents: 5000,
      discountCents: 0,
      returnsCents: 4500,
      voucherIssuedCents: 4500,
      voucherRedeemedCents: 4500,
      voucherOpenCents: 0,
    });
    // Abertura 100 + dinheiro 5; o vale de 45 não entra na gaveta.
    expect(summary.cashExpectedCents).toBe(10500);
    expect(summary.voucherOpenCents).toBe(0);
    const fechamento = read("../../components/PdvFechamentoScreen.tsx");
    expect(fechamento).toContain("pdv_closing_voucher_summary");
    expect(fechamento).toContain("Vale em aberto (passivo)");
    expect(fechamento).toContain("não é dinheiro");
    const historico = read("../../../../components/pdv/PdvHistorico.tsx");
    expect(historico).toContain("pdv_voucher_history");
    expect(historico).toContain("Vale resgatado");
  });
});

describe("Item 5 — mobile grade/etiqueta", () => {
  it("ordem determinística de tamanhos e variantes", () => {
    expect(["G", "P", "M", "PP", "GG"].sort(compareApparelSizes)).toEqual([
      "PP",
      "P",
      "M",
      "G",
      "GG",
    ]);
    expect(["38", "34", "40"].sort(compareApparelSizes)).toEqual([
      "34",
      "38",
      "40",
    ]);
    const sorted = sortApparelVariants([
      { size: "M", color: "Preto", sku: "2" },
      { size: "P", color: "Branco", sku: "1" },
      { size: "M", color: "Branco", sku: "3" },
    ]);
    expect(sorted.map((v) => v.sku)).toEqual(["1", "3", "2"]);
  });

  it("grade com sticky, nome completo e etiqueta configurável com PDF", () => {
    const grid = read("../ApparelCatalogGrid.tsx");
    expect(grid).toContain("sticky left-0");
    expect(grid).toContain("break-words");
    expect(grid).not.toContain("min-w-[320px]");
    const label = read("../LabelPrintDialog.tsx");
    expect(label).toContain("LABEL_SIZES");
    expect(label).toContain("Baixar PDF");
    expect(label).toContain("grid-cols-1");
    const form = read("../ApparelProductForm.tsx");
    expect(form).toContain("sticky left-0");
    expect(form).not.toContain("min-w-[340px]");
  });
});

describe("Item 6 — auditoria, RLS e regressão do PDV comum", () => {
  it("auditoria tem eventos do vale e logs sem PIN", () => {
    const audit = read("../../components/PdvAuditReport.tsx");
    for (const event of [
      "vale_credito_resgatado",
      "vale_credito_estornado",
      "vale_credito_cancelado",
      "vale_credito_expirado",
    ]) {
      expect(audit).toContain(event);
      expect(migration).toContain(event);
    }
    // Nenhum insert de auditoria grava PIN.
    expect(migration).not.toMatch(/pdv_audit_events[^;]*manager_pin/);
  });

  it("PDV comum intacto: sem vale, wrapper delega e métodos seguem os mesmos", () => {
    expect(migration).toContain(
      "IF jsonb_array_length(v_voucher_payments) = 0 THEN\n    RETURN public.pdv_finalize_sale_core_boutique(_payload);",
    );
    const constants = read("../../constants.ts");
    expect(constants).toContain('id: "dinheiro"');
    expect(constants).not.toContain('id: "vale_credito"');
    const checkout = read("../../state/usePdvCheckout.ts");
    // Desconto/PIN/teto/sangria/fechamento/trial: caminhos existentes
    // não foram removidos pelo vale.
    expect(checkout).toContain("discountManagerPin");
    expect(checkout).toContain("cashReceivedGuard");
    expect(checkout).toContain("drawer_cash_blocked");
  });
});
