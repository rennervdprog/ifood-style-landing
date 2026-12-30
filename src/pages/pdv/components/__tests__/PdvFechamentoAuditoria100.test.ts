import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyClosing,
  classifyClosingDiff,
  closingManagerPinRequired,
  isValidClosingJustification,
  isValidManagerPin,
} from "@/pages/pdv/fechamentoCego";
import {
  auditEventLabel,
  formatAuditAmount,
  formatAuditBrlFromCents,
  humanizeAuditDetail,
  mergeAuditItems,
  type AuditItem,
} from "@/pages/pdv/auditLog";
import { calcPdvTurnoResumo } from "@/components/pdv/usePdvTurnoResumo";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

// Itens 3 e 4 do pacote "PDV 100% funcional" (19/12/2026):
// fechamento cego sem tolerância escondida e auditoria limpa
// (evento único, português, ícone/unidade certos, autorizador).

describe("item 3 — fechamento cego sem tolerância", () => {
  it("diferença zero é conferido, sem pedir justificativa", () => {
    const closing = classifyClosing(49.75, 49.75);
    expect(closing.isOk).toBe(true);
    expect(closing.status).toBe("conferido");
    expect(closing.diffCents).toBe(0);
    expect(closing.requiresJustification).toBe(false);
    expect(isValidClosingJustification(closing, "")).toBe(true);
  });

  it("contar R$ 0,01 a menos é divergência, nunca verde conferido", () => {
    const closing = classifyClosing(49.74, 49.75);
    expect(closing.isOk).toBe(false);
    expect(closing.status).toBe("falta");
    expect(closing.diffCents).toBe(-1);
    expect(closing.diffAmount).toBe(-0.01);
    expect(closing.label).toContain("Divergência");
    expect(closing.requiresJustification).toBe(true);
    expect(isValidClosingJustification(closing, "")).toBe(false);
    expect(isValidClosingJustification(closing, "  ")).toBe(false);
    expect(
      isValidClosingJustification(closing, "troco dado a mais"),
    ).toBe(true);
  });

  it("sobra de R$ 0,01 também é divergência com justificativa", () => {
    const closing = classifyClosing(50.01, 50);
    expect(closing.isOk).toBe(false);
    expect(closing.status).toBe("sobra");
    expect(closing.diffCents).toBe(1);
    expect(closing.requiresJustification).toBe(true);
  });

  it("ruído de float não vira divergência, centavo de verdade vira", () => {
    expect(classifyClosingDiff(0.1 + 0.2 - 0.3).isOk).toBe(true);
    expect(classifyClosingDiff(-0.01).isOk).toBe(false);
    expect(classifyClosingDiff(0.04).isOk).toBe(false);
  });

  it("resumo do turno: -R$ 0,01 não é conferido; zero é", () => {
    const session = {
      id: "s1",
      status: "closed",
      closed_at: "2026-12-19T21:00:00Z",
      opening_amount: 50,
      closing_amount: 49.99,
    };
    const falta = calcPdvTurnoResumo(session, [], new Set());
    expect(falta.diff).toBe(-0.01);
    expect(falta.isOk).toBe(false);

    const zero = calcPdvTurnoResumo(
      { ...session, closing_amount: 50 },
      [],
      new Set(),
    );
    expect(zero.diff).toBe(0);
    expect(zero.isOk).toBe(true);
  });

  it("nenhuma tela/cupom mantém a tolerância escondida de R$ 0,05", () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
    for (const file of [
      "src/pages/pdv/components/PdvFechamentoScreen.tsx",
      "src/components/pdv/usePdvTurnoResumo.ts",
      "src/lib/thermalPrint.ts",
    ]) {
      expect(read(file)).not.toContain("Math.abs(diff) < 0.05");
      expect(read(file)).not.toContain("Math.abs(diffAmount) < 0.05");
    }
    const screen = read("src/pages/pdv/components/PdvFechamentoScreen.tsx");
    expect(screen).toContain("Justificativa da diferença");
    expect(screen).toContain("Sem tolerância");
    expect(screen).toContain("classifyClosing");
    // Bug 30/12/2026: passo 3 sem campo de PIN e hook bloqueando sem PIN
    // com o interruptor desligado. Campo inline + validação antes do modal.
    expect(screen).toContain('id="fechamento-pin-gerente"');
    expect(screen).toContain("closingManagerPinRequired");
    expect(screen).not.toContain("Resumo do turno salvo");
    const hook = read("src/pages/pdv/state/usePdvSession.ts");
    expect(hook).not.toContain("PIN de gerente é obrigatório para fechar o caixa.");
  });
});

const item = (partial: Partial<AuditItem>): AuditItem => ({
  id: "x",
  kind: "sangria",
  at: "2026-12-19T21:00:00Z",
  operatorName: "Operador",
  detail: "",
  amount: 30,
  ...partial,
});

describe("PIN no fechamento segue o interruptor (bug 30/12/2026)", () => {
  it("divergência +0,16 e -0,16 com interruptor ligado exigem PIN; desligado, não", () => {
    expect(closingManagerPinRequired(classifyClosing(393.5, 393.34), true)).toBe(true);
    expect(closingManagerPinRequired(classifyClosing(393.18, 393.34), true)).toBe(true);
    expect(closingManagerPinRequired(classifyClosing(393.5, 393.34), false)).toBe(false);
  });
  it("diferença zero nunca exige PIN, mesmo com interruptor ligado", () => {
    expect(closingManagerPinRequired(classifyClosing(393.34, 393.34), true)).toBe(false);
  });
  it("PIN válido é 4 a 8 dígitos", () => {
    expect(isValidManagerPin("")).toBe(false);
    expect(isValidManagerPin("123")).toBe(false);
    expect(isValidManagerPin("1234")).toBe(true);
    expect(isValidManagerPin("12345678")).toBe(true);
    expect(isValidManagerPin("123456789")).toBe(false);
    expect(isValidManagerPin("12a4")).toBe(false);
  });
});

describe("item 4 — auditoria sem duplicar", () => {
  it("desconto autorizado (front) + pedido legado = um evento com autorizador e referência", () => {
    const merged = mergeAuditItems([
      [
        item({
          id: "ev-1",
          kind: "desconto_acima_limite",
          at: "2026-12-19T20:58:00Z",
          operatorName: "Ana Operadora",
          authorizedByName: "Gerente Maria",
          detail: "Desconto de 15% sobre R$ 100,00 (limite sem PIN: 10%)",
          amount: 15,
          referenceId: null,
          sessionId: "sessao-1",
        }),
      ],
      [
        item({
          id: "disc-pedido-1",
          kind: "desconto_acima_limite",
          at: "2026-12-19T21:00:00Z",
          operatorName: "Não informado",
          detail: "Desconto de R$ 15,00 em venda de R$ 100,00",
          amount: 15,
          referenceId: "pedido-1",
          referenceLabel: "venda",
          sessionId: "sessao-1",
        }),
      ],
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].authorizedByName).toBe("Gerente Maria");
    expect(merged[0].operatorName).toBe("Ana Operadora");
    expect(merged[0].referenceId).toBe("pedido-1");
  });

  it("dois descontos iguais de verdade continuam sendo dois eventos", () => {
    const autorizacao = (id: string, at: string) =>
      item({
        id,
        kind: "desconto_acima_limite",
        at,
        authorizedByName: "Gerente Maria",
        detail: "Desconto de 15% sobre R$ 100,00",
        amount: 15,
        referenceId: null,
        sessionId: "sessao-1",
      });
    const legado = (id: string, at: string) =>
      item({
        id: `disc-${id}`,
        kind: "desconto_acima_limite",
        at,
        operatorName: "Não informado",
        detail: "Desconto de R$ 15,00 em venda de R$ 100,00",
        amount: 15,
        referenceId: id,
        sessionId: "sessao-1",
      });
    const merged = mergeAuditItems([
      [
        autorizacao("ev-1", "2026-12-19T20:00:00Z"),
        autorizacao("ev-2", "2026-12-19T20:30:00Z"),
      ],
      [legado("pedido-1", "2026-12-19T20:02:00Z"), legado("pedido-2", "2026-12-19T20:32:00Z")],
    ]);
    expect(merged).toHaveLength(2);
    expect(merged.every((i) => i.authorizedByName === "Gerente Maria")).toBe(true);
  });

  it("operador criado pelo trigger + front = um evento com autorizador", () => {
    const merged = mergeAuditItems([
      [
        item({
          id: "ev-trigger",
          kind: "operador_criado",
          at: "2026-12-19T21:00:01Z",
          operatorName: "—",
          detail: "João Novo (operador)",
          amount: null,
          referenceId: "operador-1",
        }),
        item({
          id: "ev-front",
          kind: "operador_criado",
          at: "2026-12-19T21:00:02Z",
          operatorName: "Ana Operadora",
          authorizedByName: "Gerente Maria",
          detail: "João Novo (operador) · PIN definido",
          amount: null,
          referenceId: null,
        }),
      ],
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].authorizedByName).toBe("Gerente Maria");
    expect(merged[0].referenceId).toBe("operador-1");
  });

  it("sangria RPC + front + movimento legado = um evento", () => {
    const merged = mergeAuditItems([
      [
        item({ id: "ev-rpc", referenceId: "mov-1", authorizedByName: "Gerente Maria", detail: "Cofre" }),
        item({ id: "ev-front", referenceId: "mov-1", authorizedByName: "Gerente Maria", detail: "Cofre — retirada" }),
      ],
      [item({ id: "mov-1", referenceId: "mov-1", detail: "Cofre" })],
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].authorizedByName).toBe("Gerente Maria");
  });

  it("PIN recusado repetido é fato novo: não deduplica", () => {
    const merged = mergeAuditItems([
      [
        item({ id: "1", kind: "pin_recusado", at: "2026-12-19T21:00:00Z", detail: "PIN recusado", amount: null }),
        item({ id: "2", kind: "pin_recusado", at: "2026-12-19T21:00:30Z", detail: "PIN recusado", amount: null }),
        item({ id: "3", kind: "pin_recusado", at: "2026-12-19T21:01:00Z", detail: "PIN recusado", amount: null }),
      ],
    ]);
    expect(merged).toHaveLength(3);
  });
});

describe("item 4 — auditoria legível", () => {
  it("estoque em kg não vira R$; limite de desconto é %", () => {
    expect(
      formatAuditAmount({ kind: "ajustar_estoque", amount: 1.5, unit: "kg" }),
    ).toBe("1,5 kg");
    expect(
      formatAuditAmount({ kind: "ajustar_estoque", amount: 3, unit: "un" }),
    ).toBe("3 un");
    expect(
      formatAuditAmount({ kind: "ajustar_estoque", amount: 1.5 }),
    ).not.toContain("R$");
    expect(
      formatAuditAmount({ kind: "limite_desconto_alterado", amount: 10 }),
    ).toBe("10%");
    expect(formatAuditAmount({ kind: "sangria", amount: 30 })).toContain("30");
    expect(formatAuditAmount({ kind: "sangria", amount: 30 })).toContain("R$");
  });

  it("detalhe de estoque em inglês vira português com unidade", () => {
    expect(
      humanizeAuditDetail("ajustar_estoque", "Queijo: in 1.500 (saldo 2.000)", "kg"),
    ).toBe("Queijo: entrada de 1,5 kg (saldo 2 kg)");
    expect(
      humanizeAuditDetail("ajustar_estoque", "Leite: loss 3 (saldo 7)", "un"),
    ).toBe("Leite: perda de 3 un (saldo 7 un)");
  });

  it("códigos crus viram português e tipo desconhecido não aparece cru", () => {
    expect(humanizeAuditDetail("pin_recusado", "PIN de gerente recusado · pin_mismatch"))
      .toBe("PIN de gerente recusado · PIN incorreto");
    expect(humanizeAuditDetail("sangria", "retirada_dono — semana · retirada_dono"))
      .toBe("Retirada do dono — semana");
    expect(auditEventLabel("barcode_link")).toBe("Código de barras vinculado");
    expect(auditEventLabel("codigo_novo_do_banco")).toBe("Registro do caixa");
  });

  it("tela usa ícone de descida para sangria e mostra autorizador/referência", () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
    const report = read("src/pages/pdv/components/PdvAuditReport.tsx");
    expect(report).toContain("sangria: ArrowDownToLine");
    expect(report).toContain("suprimento: ArrowUpFromLine");
    expect(report).toContain("formatAuditAmount");
    expect(report).toContain("autorizador não registrado");
    expect(report).toContain("shortReference");
    expect(report).not.toContain("AUDIT_EVENT_LABELS[it.kind] || it.kind");
  });
});


describe("limpeza boutique item 2 — auditoria: dinheiro BRL e método legível", () => {
  // Intl usa espaço não separável depois de "R$".
  const norm = (t: string) => t.replace(/\u00a0/g, " ");

  it("detalhe do vale resgatado: numeric cru vira BRL a partir dos centavos", () => {
    // Formato exato gravado pela RPC (cents / 100.0 com format('%s')).
    const detail = humanizeAuditDetail(
      "vale_credito_resgatado",
      "Vale VALE-ABC123 resgatado: 50.00000000000000000 (saldo 85.00000000000000000 → 35.00000000000000000)",
    );
    expect(norm(detail)).toBe(
      "Vale VALE-ABC123 resgatado: R$ 50,00 (saldo R$ 85,00 → R$ 35,00)",
    );
    expect(detail).not.toContain("50.00000000000000000");
  });

  it("devolução/troca: pago, crédito, vale e diferença em BRL", () => {
    expect(
      norm(
        humanizeAuditDetail(
          "devolucao_boutique",
          "Devolução: 1 × Camisa M (pago 85.00) · crédito 85.00 · vale VALE-XYZ de 85.00 até 20/03/2027",
        ),
      ),
    ).toBe(
      "Devolução: 1 × Camisa M (pago R$ 85,00) · crédito R$ 85,00 · vale VALE-XYZ de R$ 85,00 até 20/03/2027",
    );
    expect(
      norm(
        humanizeAuditDetail(
          "troca_boutique",
          "Troca: 1 × Camisa M (pago 85.00) · crédito 85.00 · levou 1 × Calça G (50.00) · diferença -35.00",
        ),
      ),
    ).toContain("diferença -R$ 35,00");
  });

  it("método nunca aparece cru: vale_credito e demais slugs viram rótulo", () => {
    const detail = humanizeAuditDetail(
      "vale_credito_resgatado",
      "Pagamento vale_credito + maquininha_pix + cartao_credito",
    );
    expect(detail).toBe("Pagamento Vale-crédito + Pix manual + Crédito manual");
    expect(detail).not.toContain("vale_credito");
    expect(humanizeAuditDetail("cancelar_venda", "vale_credito")).toBe(
      "Vale-crédito",
    );
  });

  it("rótulos dos eventos boutique existem (não caem em Registro do caixa)", () => {
    expect(auditEventLabel("troca_boutique")).toBe("Troca boutique");
    expect(auditEventLabel("devolucao_boutique")).toBe("Devolução boutique");
    expect(auditEventLabel("vale_credito_gerado")).toBe("Vale-crédito gerado");
    expect(auditEventLabel("vale_credito_resgatado")).toBe(
      "Vale-crédito resgatado",
    );
    expect(auditEventLabel("vale_credito_estornado")).toBe(
      "Vale-crédito estornado",
    );
    expect(auditEventLabel("vale_credito_cancelado")).toBe(
      "Vale-crédito cancelado",
    );
    expect(auditEventLabel("vale_credito_expirado")).toBe(
      "Vale-crédito expirado",
    );
  });

  it("valor do evento formata de centavos inteiros, sem escala longa", () => {
    expect(norm(formatAuditBrlFromCents(5000))).toBe("R$ 50,00");
    expect(norm(formatAuditBrlFromCents(1))).toBe("R$ 0,01");
    expect(
      norm(formatAuditAmount({ kind: "vale_credito_resgatado", amount: 50 })!),
    ).toBe("R$ 50,00");
    expect(
      norm(formatAuditAmount({ kind: "devolucao_boutique", amount: 85 })!),
    ).toBe("R$ 85,00");
  });

  it("quantidade de estoque e percentual não viram dinheiro", () => {
    expect(
      humanizeAuditDetail("ajustar_estoque", "Queijo: in 1.500 (saldo 2.000)", "kg"),
    ).toBe("Queijo: entrada de 1,5 kg (saldo 2 kg)");
    expect(
      humanizeAuditDetail(
        "desconto_acima_limite",
        "Desconto de 10.00% sobre a venda",
      ),
    ).toBe("Desconto de 10.00% sobre a venda");
  });
});
