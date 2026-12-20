/**
 * Testes-guarda dos resíduos boutique 20/12/2026 — itens 2 e 5.
 * Item 2: grade mobile 320–430px em cards (sem tabela cortando
 * SKU/remover), toque >=44px, etiqueta prévia = PDF com SKU
 * quebrando só no hífen.
 * Item 5: aba Produtos simples em boutique troca de tela (o efeito
 * antigo desfazia o clique), guardados com badge, vender bloqueado,
 * ida/volta 3x sem branco (keep-alive).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  defaultProductsSubTab,
  isGuardedSimpleProduct,
  nextProductsSubTab,
  type PdvProductsSubTab,
} from "../boutiqueTabs";
import { breakSkuLines, buildLabelLayout, fitFontPt } from "../labelLayout";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(__dirname, rel), "utf-8");

describe("Item 5 — aba Produtos simples em boutique", () => {
  it("clique ida/volta 3x nunca é desfeito dentro do segmento", () => {
    // Entra em boutique: padrão Modelos & Grade.
    let sub: PdvProductsSubTab = nextProductsSubTab({
      current: "cardapio",
      prevIsApparel: null,
      isApparel: true,
    });
    expect(sub).toBe("boutique");
    for (let i = 0; i < 3; i++) {
      sub = "cardapio"; // clique em Produtos simples
      sub = nextProductsSubTab({ current: sub, prevIsApparel: true, isApparel: true });
      expect(sub).toBe("cardapio");
      sub = "boutique"; // volta para Modelos & Grade
      sub = nextProductsSubTab({ current: sub, prevIsApparel: true, isApparel: true });
      expect(sub).toBe("boutique");
    }
  });

  it("trocar de segmento reaplica o padrão e nunca deixa branco", () => {
    expect(defaultProductsSubTab(true)).toBe("boutique");
    expect(defaultProductsSubTab(false)).toBe("cardapio");
    // Boutique -> Lanches estando em Modelos & Grade: Produtos.
    expect(
      nextProductsSubTab({ current: "boutique", prevIsApparel: true, isApparel: false }),
    ).toBe("cardapio");
    // Lanches -> Boutique: Modelos & Grade.
    expect(
      nextProductsSubTab({ current: "cardapio", prevIsApparel: false, isApparel: true }),
    ).toBe("boutique");
  });

  it("guardado = simples sem grade; sem prova, nada é guardado", () => {
    const withGrid = new Set(["modelo-1"]);
    expect(isGuardedSimpleProduct("arroz", withGrid)).toBe(true);
    expect(isGuardedSimpleProduct("modelo-1", withGrid)).toBe(false);
    expect(isGuardedSimpleProduct("arroz", null)).toBe(false);
    expect(isGuardedSimpleProduct("arroz", undefined)).toBe(false);
  });

  it("fonte: keep-alive, badge Guardado, vender bloqueado, sem grade rápida", () => {
    const page = read("../../../PdvCardapioPage.tsx");
    expect(page).toContain("nextProductsSubTab");
    expect(page).not.toContain('if (isApparel && sub === "cardapio")');
    expect(page).toContain("hidden={sub !== \"boutique\"}");
    expect(page).toContain("guardedBoutique={isApparel}");
    expect(page).toContain("Guardado");
    // Grade rápida de simples não aparece em boutique.
    expect(page).toMatch(/isApparel \? \([\s\S]*?Guardado[\s\S]*?\) : \(\s*<PdvQuickGridEditor/);
    expect(page).toContain("min-h-11");
    expect(page).toContain('role="tab"');

    const menu = read("../../../admin/sections/MenuBuilderReorg.tsx");
    expect(menu).toContain("guardedBoutique");
    expect(menu).toContain("Guardado · fora da venda boutique");
    expect(menu).toContain("guardedBlocked");
    // Editar continua; ativar/duplicar/excluir/criar bloqueados.
    expect(menu).toContain("onEdit={() => openEdit(product)}");
    expect(menu).toMatch(/toggleProductAvailable[\s\S]{0,120}guardedBlocked/);
    expect(menu).toMatch(/deleteProductConfirm[\s\S]{0,120}guardedBlocked/);
    expect(menu).toMatch(/openCreate[\s\S]{0,120}guardedBlocked/);
    // Loading/erro recuperável, lista só de simples sem grade.
    expect(menu).toContain("Carregando produtos guardados");
    expect(menu).toContain("Não foi possível carregar os guardados agora");
    expect(menu).toContain("!guardedVariantIds.has(String(p.id))");
    expect(menu).toContain("guarded-timeout");
  });
});

describe("Item 2 — grade mobile e etiqueta", () => {
  it("SKU quebra só no hífen: E2E1236-P-BRANCO nunca vira BR/ANCO", () => {
    for (const size of [
      { id: "50x30", label: "50 × 30 mm", widthMm: 50, heightMm: 30 },
      { id: "40x25", label: "40 × 25 mm", widthMm: 40, heightMm: 25 },
    ]) {
      const layout = buildLabelLayout(
        {
          productName: "Camiseta E2E",
          size: "P",
          color: "Branco",
          priceText: "R$ 49,90",
          sku: "E2E1236-P-BRANCO",
        },
        size,
      );
      const joined = layout.skuLines.join("");
      expect(joined).toBe("SKU E2E1236-P-BRANCO");
      for (const line of layout.skuLines) {
        // Nenhuma linha termina no meio de BRANCO.
        expect(line).not.toMatch(/BR$|BRA$|BRAN$|BRANC$/);
      }
      expect(layout.code).toBe("E2E1236-P-BRANCO");
      expect(layout.barcodeHeightMm).toBeGreaterThan(0);
    }
    expect(breakSkuLines("E2E1236-P-BRANCO", 12)).toEqual([
      "E2E1236-P-",
      "BRANCO",
    ]);
    // Segmento único longo: inteiro, fonte encolhe (não parte).
    expect(breakSkuLines("ABCDEFGHIJKLMNOP", 8)).toEqual([
      "ABCDEFGHIJKLMNOP",
    ]);
    expect(fitFontPt(["ABCDEFGHIJKLMNOP"], 20, 7, 4.5, true)).toBeLessThan(7);
  });

  it("prévia e PDF consomem o mesmo layout; PDF tem barcode de verdade", () => {
    const label = read("../LabelPrintDialog.tsx");
    // Um único cálculo de linhas/fonte para tela, impressão e PDF.
    expect(label.match(/buildLabelLayout/g)?.length).toBeGreaterThanOrEqual(3);
    expect(label).toContain("doc.addImage");
    expect(label).toContain("canvas.toDataURL");
    expect(label).toContain("displayValue: false");
    // Sem quebra no meio da palavra na prévia.
    expect(label).not.toContain("break-words");
    expect(label).toContain("whitespace-nowrap font-mono");
    // Tamanhos físicos e toque >=44px.
    expect(label).toContain('"50x30"');
    expect(label).toContain('"40x25"');
    expect(label).not.toContain("min-h-10");
    expect(label).toContain("min-h-11 min-w-11");
  });

  it("grade 320–430px é card empilhado; tabela só >=431px; toque >=44", () => {
    const form = read("../ApparelProductForm.tsx");
    expect(form).toContain('data-testid="grade-cards-mobile"');
    expect(form).toContain("min-[431px]:hidden");
    expect(form).toContain("hidden border border-border rounded-xl overflow-hidden max-w-full min-[431px]:block");
    // Tabela antiga que cortava SKU/remover no mobile morreu.
    expect(form).not.toContain("min-w-[300px]");
    // Campos do card: tamanho/cor/estoque/preço/SKU/remover.
    for (const label of [
      "Tamanho",
      "Cor",
      "Estoque",
      "Preço da variante (R$)",
      "SKU único",
      "Remover variante",
    ]) {
      expect(form).toContain(label);
    }
    expect(form).toContain("font-mono");
    expect(form).toContain("price_override");
    // Nenhum alvo de toque pequeno restante na grade.
    expect(form).not.toContain("w-6 h-6 rounded-md");
    expect(form).not.toContain('className="text-red-500/70 hover:text-red-500 p-1"');
    expect(form.match(/min-h-11 min-w-11/g)?.length).toBeGreaterThanOrEqual(6);
    expect(form).toContain("overflow-x-hidden");
  });

  it("branco/laranja: nenhum âmbar/amarelo nos arquivos do patch", () => {
    for (const rel of [
      "../../../PdvCardapioPage.tsx",
      "../ApparelProductForm.tsx",
      "../LabelPrintDialog.tsx",
      "../labelLayout.ts",
      "../boutiqueTabs.ts",
    ]) {
      const src = read(rel);
      expect(src).not.toMatch(/amber|yellow-/i);
    }
  });
});
