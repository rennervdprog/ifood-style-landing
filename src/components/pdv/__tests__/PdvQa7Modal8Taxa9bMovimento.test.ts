import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// QA7 (modal) + QA8 (taxa de serviço) + QA9b (movimento expansível).
// Guarda de fonte, no padrão dos testes-guarda do PDV: a cópia de QA
// não roda o app inteiro, então o teste trava o comportamento no
// código que o produz.
const source = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const modal = source("../../ProductDetailModal.tsx");
const historico = source("../PdvHistorico.tsx");
const fechamento = source(
  "../../../pages/pdv/components/PdvFechamentoScreen.tsx",
);

describe("QA7 — modal fora de comida", () => {
  it("varejo/mercado usam emoji neutro, nunca hambúrguer", () => {
    expect(modal).toContain('varejo: "🛒"');
    expect(modal).toContain('mercado: "🛒"');
    // O hambúrguer continua sendo só da categoria lanches.
    expect(modal).toContain('lanches: "🍔"');
    expect(modal.match(/🍔/g)).toHaveLength(1);
  });

  it("categoria desconhecida cai em caixa neutra, não talher", () => {
    expect(modal).toContain('categoryEmoji[cat] || "📦"');
    expect(modal).not.toContain('"🍴"');
  });

  it("placeholder de observação genérico fora de comida", () => {
    expect(modal).toContain("FOOD_CATEGORIES");
    expect(modal).toContain("isFoodCategory");
    expect(modal).toContain('"Ex: Alguma observação sobre este item..."');
    // Comida mantém o exemplo de preparo.
    expect(modal).toContain('"Ex: Sem cebola, bem passado..."');
    const genericAt = modal.indexOf("Alguma observação sobre este item");
    const foodAt = modal.indexOf("Sem cebola, bem passado");
    expect(foodAt).toBeGreaterThan(-1);
    expect(genericAt).toBeGreaterThan(foodAt);
  });

  it("produto nunca é acompanhamento de si mesmo", () => {
    // Filtra por id do item e por product_id vinculado ao produto.
    expect(modal).toContain("item.id === product.id");
    expect(modal).toContain("(item as any).product_id === product.id");
    // Grupo que substitui o preço (sabor) preserva a escolha do
    // próprio sabor; grupo que só tinha o produto some junto.
    expect(modal).toContain("price_replaces_base");
    expect(modal).toContain("rawAddonGroups.filter(");
    expect(modal).toContain("(keptCount.get(g.id) || 0) > 0");
  });
});

describe("QA8 — taxa de serviço no Histórico e no fechamento", () => {
  it("soma metadata.service_fee uma vez por pedido distinto", () => {
    const seenAt = historico.indexOf("seenOrders.add(oid)");
    const feeAt = historico.indexOf(
      "serviceFee += Number(order.metadata?.service_fee ?? 0) || 0;",
    );
    expect(seenAt).toBeGreaterThan(-1);
    // Dentro do laço de pedidos distintos: perna dividida não duplica.
    expect(feeAt).toBeGreaterThan(seenAt);
    expect(historico).toContain("gross, discount, serviceFee,");
  });

  it("chip Taxa serviço com +valor logo após o desconto", () => {
    const discountAt = historico.indexOf('<Kpi label="Desconto"');
    const chipAt = historico.indexOf('<Kpi label="Taxa serviço"');
    expect(discountAt).toBeGreaterThan(-1);
    expect(chipAt).toBeGreaterThan(discountAt);
    expect(historico).toContain(
      "{kpis.serviceFee > 0 && <Kpi label=\"Taxa serviço\" value={`+${formatBRL(kpis.serviceFee)}`} />}",
    );
  });

  it("detalhe da venda mostra a taxa com + na equação do total", () => {
    expect(historico).toContain(
      "+{formatBRL(Number(order.metadata.service_fee))}",
    );
  });

  it("fechamento mostra a linha da taxa só se service_fee_cents existir", () => {
    expect(fechamento).toContain(
      "...(voucherSummary.service_fee_cents",
    );
    expect(fechamento).toContain(
      '["Taxa de serviço", voucherSummary.service_fee_cents]',
    );
    // Na ordem da equação: brutas, descontos, taxa.
    const grossAt = fechamento.indexOf('["Vendas brutas"');
    const discountAt = fechamento.indexOf('["Descontos"');
    const feeAt = fechamento.indexOf('["Taxa de serviço"');
    expect(grossAt).toBeGreaterThan(-1);
    expect(discountAt).toBeGreaterThan(grossAt);
    expect(feeAt).toBeGreaterThan(discountAt);
    expect(fechamento).toContain('label === "Taxa de serviço" ? "+" : ""');
  });
});

describe("QA9b — movimento não-venda expansível", () => {
  it("toda linha alterna a expansão, com chevron", () => {
    expect(historico).toContain("onClick={onToggle}");
    expect(historico).toContain("aria-expanded={expanded}");
    expect(historico).not.toContain("onClick={isSale ? onToggle : undefined}");
    expect(historico).not.toContain('isSale ? "" : "cursor-default"');
    // Chevron da MovementRow fora do gate de venda.
    const rowAt = historico.indexOf("const MovementRow");
    const chevronAt = historico.indexOf("<ChevronDown", rowAt);
    expect(rowAt).toBeGreaterThan(-1);
    expect(chevronAt).toBeGreaterThan(-1);
    expect(historico.slice(chevronAt - 80, chevronAt)).not.toContain(
      "isSale &&",
    );
  });

  it("painel do não-venda detalha motivo/descrição/operador/data/valor", () => {
    expect(historico).toContain("{!isSale && expanded && (");
    expect(historico).toContain("movementDetailRows.map(");
    for (const label of ["Motivo", "Descrição", "Operador", "Data", "Valor"]) {
      expect(historico).toContain(`["${label}",`);
    }
    expect(historico).toContain("formatDateTime(m.created_at)");
    expect(historico).toContain('operatorName || "Não informado"');
    expect(historico).toContain("REASON_LABELS[m.reason_category]");
  });
});
