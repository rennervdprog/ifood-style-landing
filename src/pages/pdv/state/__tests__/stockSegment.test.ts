/**
 * Testes-guarda — resíduos boutique 20/12/2026, Frente C (itens 3, 4, 6).
 *
 * Item 3: Estoque boutique listava/somava Arroz/X-Burger (simples de
 * outro segmento). Item 4: placeholder "Sem gerente cadastrado"
 * havendo gerente real + histórico "+-2/+-1". Item 6: fonte única
 * grade=Estoque=venda e histórico/fechamento com vale separado do
 * dinheiro esperado.
 *
 * Unidade nos helpers puros + guarda de fonte/SQL nos pontos que
 * quebraram ao vivo. A prova final é o gesto no aparelho com a
 * migration aplicada (arquivo apenas nesta entrega).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  activeManagers,
  filterLowStockToCurrent,
  formatStockDelta,
  formatStockMovement,
  managerPinPlaceholder,
  newStockAdjustIdempotencyKey,
  partitionStockBySegment,
  partitionVariantsBySegment,
  stockMovementDelta,
  validateVariantAdjust,
} from "@/pages/pdv/state/stockSegment";
import { formatAuditAmount } from "@/pages/pdv/auditLog";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const stockTab = read("src/pages/admin/tabs/StockTab.tsx");
const migration = read(
  "supabase/migrations/20261220160000_boutique_estoque_segmento_ajuste.sql",
);

const arroz = { product_id: "arroz", pdv_product_type: "simple" };
const xburger = { product_id: "xburger", pdv_product_type: "simple" };
const vestido = { product_id: "vestido", pdv_product_type: "variant_model" };
const insumoArroz = {
  product_id: "insumo-arroz",
  pdv_product_type: "simple",
  is_ingredient: true,
};
const variantIds = new Set(["vestido"]);

describe("item 3 — estoque filtrado por segmento", () => {
  it("boutique: só modelo com grade é atual; simples/insumo guardados", () => {
    const { current, guarded } = partitionStockBySegment(
      [arroz, xburger, vestido, insumoArroz],
      true,
      variantIds,
    );
    expect(current.map((i) => i.product_id)).toEqual(["vestido"]);
    expect(guarded.map((i) => i.product_id)).toEqual([
      "arroz",
      "xburger",
      "insumo-arroz",
    ]);
  });

  it("Lanches/comum: só simples (+insumo) é atual; modelo guardado", () => {
    const { current, guarded } = partitionStockBySegment(
      [arroz, xburger, vestido, insumoArroz],
      false,
      variantIds,
    );
    expect(current.map((i) => i.product_id)).toEqual([
      "arroz",
      "xburger",
      "insumo-arroz",
    ]);
    expect(guarded.map((i) => i.product_id)).toEqual(["vestido"]);
  });

  it("sem coluna pdv_product_type: variante decide o tipo (legado)", () => {
    const legado = [
      { product_id: "vestido" },
      { product_id: "arroz", metadata: {} },
    ];
    expect(
      partitionStockBySegment(legado, true, variantIds).current.map(
        (i) => i.product_id,
      ),
    ).toEqual(["vestido"]);
    expect(
      partitionStockBySegment(legado, false, variantIds).current.map(
        (i) => i.product_id,
      ),
    ).toEqual(["arroz"]);
  });

  it("grade só soma/alerta em boutique; no comum é guardada", () => {
    const vars = [{ id: "v1", stock_qty: 5 }];
    expect(partitionVariantsBySegment(vars, true).current).toHaveLength(1);
    expect(partitionVariantsBySegment(vars, false).current).toHaveLength(0);
    expect(partitionVariantsBySegment(vars, false).guarded).toHaveLength(1);
  });

  it("alerta de estoque baixo recortado ao conjunto atual", () => {
    const low = [
      { product_id: "arroz" },
      { product_id: "vestido" },
      { product_id: "xburger" },
    ];
    expect(
      filterLowStockToCurrent(low, new Set(["vestido"])).map(
        (r) => r.product_id,
      ),
    ).toEqual(["vestido"]);
  });

  it("StockTab: totais/alertas só do filtrado, guardados leitura, cache por segmento", () => {
    // Totais usam o conjunto atual, nunca items/variants crus.
    expect(stockTab).toContain("partitionStockBySegment(items, isApparel");
    expect(stockTab).toContain("lowStockCurrent.length + lowVariants.length");
    expect(stockTab).not.toContain("{lowStock.length + lowVariants.length}");
    expect(stockTab).toContain("currentVariants.length");
    expect(stockTab).not.toContain("{(allTracked.length > 0 || variants.length > 0)");
    // Aba guardados explícita e somente leitura (badge, sem Ajustar).
    expect(stockTab).toContain("Ver guardados ({guardedCount})");
    expect(stockTab).toContain('stockView === "guardados"');
    expect(stockTab).toContain(">Guardado</Badge>");
    // Busca respeita o recorte de cada aba.
    expect(stockTab).toContain("guardedFiltered");
    expect(stockTab).toContain("guardedVariantsFiltered");
    // Troca de segmento entra na chave das queries (invalida cache).
    expect(stockTab).toContain('queryKey: ["stock-list", storeId, segment]');
    expect(stockTab).toContain('queryKey: ["low-stock", storeId, segment]');
    expect(stockTab).toContain("resolvePdvSegment");
  });
});

describe("item 4 — delta nunca é '+-'", () => {
  it("formatStockDelta: -2 un / +1 un / 0 un", () => {
    expect(formatStockDelta(-2)).toBe("-2 un");
    expect(formatStockDelta(1)).toBe("+1 un");
    expect(formatStockDelta(0)).toBe("0 un");
    expect(formatStockDelta(-2)).not.toContain("+-");
    expect(formatStockDelta(1.5, "kg")).toBe("+1,5 kg");
  });

  it("movimento legado out 2 (quantity módulo) vira -2 un, não +-2", () => {
    expect(
      formatStockMovement({ type: "out", quantity: 2, balance_after: 3 }),
    ).toBe("-2 un · saldo 3 un");
    expect(
      formatStockMovement({ type: "in", quantity: 1, balance_after: 4 }),
    ).toBe("+1 un · saldo 4 un");
  });

  it("ledger com antes/depois mostra delta e transição", () => {
    expect(
      formatStockMovement({ delta: -2, before_qty: 5, after_qty: 3 }),
    ).toBe("-2 un (5 → 3 un)");
    expect(stockMovementDelta({ before_qty: 3, after_qty: 4 })).toBe(1);
    // Ajuste legado sem antes: não inventa sinal.
    expect(formatStockMovement({ type: "adjust", balance_after: 7 })).toBe(
      "saldo definido em 7 un",
    );
  });

  it("Auditoria usa o delta assinado, não o ABS do amount", () => {
    expect(
      formatAuditAmount({ kind: "ajustar_estoque", amount: 2, delta: -2, unit: "un" }),
    ).toBe("-2 un");
    expect(
      formatAuditAmount({ kind: "ajustar_estoque", amount: 1, delta: 1, unit: "un" }),
    ).toBe("+1 un");
  });

  it("StockTab não monta mais o sinal à mão no histórico", () => {
    expect(stockTab).not.toContain('m.quantity > 0 ? "+" : ""');
    expect(stockTab).toContain("formatStockMovement(");
  });
});

describe("item 4 — gerente real, select e placeholder", () => {
  const ops = [
    { id: "g1", name: "Gerente Teste", role: "gerente", active: true },
    { id: "g2", name: "Gerente Inativo", role: "gerente", active: false },
    { id: "o1", name: "Operador", role: "operador", active: true },
  ];

  it("só gerente ativo entra no select", () => {
    expect(activeManagers(ops).map((m) => m.id)).toEqual(["g1"]);
  });

  it("placeholder afirma só o que a lista sustenta", () => {
    expect(managerPinPlaceholder("has_managers")).toBe(
      "Digite o PIN do gerente",
    );
    expect(managerPinPlaceholder("loading")).not.toContain("Sem gerente");
    expect(managerPinPlaceholder("error")).not.toContain("Sem gerente");
    expect(managerPinPlaceholder("no_managers")).toContain("Sem gerente");
  });

  it("StockTab carrega gerentes reais e não tem placeholder fixo mentiroso", () => {
    expect(stockTab).toContain('rpc("pdv_list_operators"');
    expect(stockTab).toContain("activeManagers(");
    expect(stockTab).toContain("managerPinPlaceholder(managersState)");
    expect(stockTab).not.toContain(
      'placeholder="Sem gerente cadastrado, deixe vazio"',
    );
    expect(stockTab).toContain("Gerente que autoriza");
  });

  it("validação: motivo obrigatório, gerente+PIN, operador sem PIN bloqueado", () => {
    const base = {
      delta: -2,
      reason: "perda",
      managers: activeManagers(ops),
      managerId: "g1",
      pin: "1234",
      managersState: "has_managers" as const,
    };
    expect(validateVariantAdjust(base)).toBeNull();
    expect(validateVariantAdjust({ ...base, reason: "  " })).toContain("motivo");
    expect(validateVariantAdjust({ ...base, managerId: null })).toContain(
      "Selecione o gerente",
    );
    expect(validateVariantAdjust({ ...base, pin: "" })).toContain("PIN");
    expect(validateVariantAdjust({ ...base, delta: 0 })).toContain("ajuste");
    expect(validateVariantAdjust({ ...base, delta: 1.5 })).toContain("inteiras");
    // Sem gerente na loja: dono confirma sem PIN (regra vigente).
    expect(
      validateVariantAdjust({
        ...base,
        managers: [],
        managerId: null,
        pin: "",
        managersState: "no_managers",
      }),
    ).toBeNull();
  });

  it("chave de idempotência do gesto não deriva de PIN", () => {
    const key = newStockAdjustIdempotencyKey("v1", () => "abc");
    expect(key).toBe("adjust:v1:abc");
    expect(stockTab).toContain("_idempotency_key: idempotencyKey");
    expect(stockTab).toContain("_manager_id: variantManagerId");
    expect(stockTab).toContain("_operator_id: operatorId ?? null");
  });
});

describe("item 4/6 — migration: ledger, idempotência, antes/depois", () => {
  it("motivo obrigatório, delta inteiro, saldo nunca negativo", () => {
    expect(migration).toContain("stock_adjust_reason_required");
    expect(migration).toContain("_delta <> trunc(_delta)");
    expect(migration).toContain("insufficient_stock");
    expect(migration).toContain("FOR UPDATE OF v");
  });

  it("gerente selecionado conferido contra o PIN, erro sem vazar", () => {
    expect(migration).toContain("apparel_assert_selected_manager");
    expect(migration).toContain("IS DISTINCT FROM _manager_id");
    expect(migration).toContain("manager_pin_invalid");
    // PIN nunca gravado no ledger/auditoria.
    expect(migration).not.toMatch(/INSERT INTO public\.stock_movements[\s\S]{0,400}_manager_pin/);
  });

  it("ledger imutável + autoria operator/manager + replay idempotente", () => {
    expect(migration).toContain("stock_movements_immutable");
    expect(migration).toContain("pdv_operator_id");
    expect(migration).toContain("manager_operator_id");
    expect(migration).toContain("idempotent_replay");
    expect(migration).toContain("before_qty, after_qty, idempotency_key");
    expect(migration).toContain("'delta', _delta");
  });
});

describe("item 6 — fonte única e fechamento/histórico", () => {
  it("Estoque e grade invalidam juntos; saldo é product_variants.stock_qty", () => {
    expect(stockTab).toContain('queryKey: ["apparel-variants", storeId, segment, "estoque"]');
    expect(stockTab).toContain(
      'queryClient.invalidateQueries({ queryKey: ["apparel-variants", storeId] })',
    );
    expect(stockTab).toContain("product_variants");
    expect(stockTab).toContain("stock_qty");
  });

  it("PDV passa segmento+operador para o Estoque (duas entradas)", () => {
    const page = read("src/pages/PdvPageTeste.tsx");
    expect(page.match(/segment=\{pdvSegment\.segment\}/g)).toHaveLength(2);
    expect(page).toContain("operatorId={pdvOperator?.id ?? null}");
  });

  it("histórico: bruto/desconto por pedido, vale fora do dinheiro", () => {
    const historico = read("src/components/pdv/PdvHistorico.tsx");
    expect(historico).toContain("voucherRedeemed");
    expect(historico).toContain('m.payment_method === "vale_credito"');
    expect(historico).toContain('m.payment_method === "dinheiro"');
    expect(historico).toContain("seenOrders");
  });

  it("fechamento: esperado explícito sem vale/Pix/cartão", () => {
    const fechamento = read("src/pages/pdv/components/PdvFechamentoScreen.tsx");
    expect(fechamento).toContain("Dinheiro esperado na gaveta");
    expect(fechamento).toContain("Vale, Pix e cartão ficam fora");
    expect(fechamento).toContain("voucher_open_cents");
    expect(fechamento).toContain("returns_cents");
  });
});
