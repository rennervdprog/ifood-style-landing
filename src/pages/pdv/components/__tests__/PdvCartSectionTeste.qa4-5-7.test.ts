import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plural } from "@/lib/plural";

// QA 30/12, itens 4/5/7 no carrinho. O helper de plural é exercitado
// de verdade; as ligações de tela (gate, snapshot, stepper) são
// guardas de fonte — mesmo padrão do PdvResiduos23h — porque importar
// o componente arrasta a árvore inteira do PDV. A prova final é o
// aparelho, com o pai ligando onIncItem/onDecItem.
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const cartSection = () =>
  read("src/pages/pdv/components/PdvCartSectionTeste.tsx");

describe("item 7 — plural de totalItems", () => {
  it("1 item, 0/2 itens (nunca 'items')", () => {
    expect(plural(1, "item", "itens")).toBe("1 item");
    expect(plural(0, "item", "itens")).toBe("0 itens");
    expect(plural(2, "item", "itens")).toBe("2 itens");
  });

  it("cabeçalho e botão da comanda usam o helper", () => {
    const src = cartSection();
    expect(src).toContain('import { plural } from "@/lib/plural"');
    expect(src).toContain('plural(totalItems, "item", "itens")');
    expect(src).not.toContain("{totalItems} itens");
  });
});

describe("item 4 — +/− por linha, − atrás do gate do gerente", () => {
  it("props opcionais onIncItem/onDecItem por índice", () => {
    const src = cartSection();
    expect(src).toContain("onIncItem?: (index: number) => void");
    expect(src).toContain("onDecItem?: (index: number) => void");
  });

  it("+ é livre (chama o handler direto) e peso não tem stepper", () => {
    const src = cartSection();
    expect(src).toContain("onClick={() => onIncItem(idx)}");
    expect(src).toContain(
      "const showStepper = !isWeightItem && (!!onIncItem || !!onDecItem)",
    );
  });

  it("− abre o gate (gatePurpose dec) e só chama onDecItem no aprovado", () => {
    const src = cartSection();
    expect(src).toContain('useState<"clear" | "remove" | "dec" | null>');
    expect(src).toContain(
      'onClick={() => { setRemovalReason(EMPTY_DISCOUNT_REASON); setPendingDecIndex(idx); setGatePurpose("dec"); }}',
    );
    expect(src).toContain(
      'else if (gatePurpose === "dec" && pendingDecIndex !== null) onDecItem?.(pendingDecIndex)',
    );
    // Cancelar o gate limpa o pendente sem mutar o carrinho.
    expect(src).toContain(
      "onClose={() => { setGatePurpose(null); setPendingRemoveIndex(null); setPendingDecIndex(null); }}",
    );
  });

  it("dec aprovado audita a linha (antes → depois) como remover_item", () => {
    const src = cartSection();
    expect(src).toContain('Quantidade diminuída pelo botão "-":');
    expect(src).toContain("${decreased.quantity}x ${decreased.name}");
  });
});

describe("item 5 — cancelar o gate de desconto restaura o anterior", () => {
  it("snapshot (input + tipo) é tirado antes de abrir o gate", () => {
    const src = cartSection();
    expect(src).toContain(
      "setDiscountSnapshot({ input: discountInput, type: discountType })",
    );
    expect(src).toContain("setPendingDiscount(candidate)");
  });

  it("cancelar restaura input + tipo do snapshot", () => {
    const src = cartSection();
    expect(src).toContain("setDiscountType(discountSnapshot.type)");
    expect(src).toContain("setDiscountInput(discountSnapshot.input)");
  });

  it("aprovar aplica o pendente inteiro (input + tipo)", () => {
    const src = cartSection();
    expect(src).toContain("setDiscountType(pendingDiscount.type)");
    expect(src).toContain("setDiscountInput(pendingDiscount.input)");
  });

  it("digitar e trocar R$/% passam pela mesma regra de limite", () => {
    const src = cartSection();
    expect(src).toContain("export function discountExceedsManagerLimit");
    expect(src).toContain("handleDiscountTypeChange");
    expect(src).not.toContain('onClick={() => setDiscountType(');
  });
});
