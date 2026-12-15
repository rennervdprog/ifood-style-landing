/**
 * Guarda de copy pública dos planos (auditoria 15/12/2026, itens P1 5–9).
 * A vitrine vende o Somente PDV agora; o Essencial fica em breve, sem
 * simulador comparativo, sem módulo PDV e sem promessa de divisão do Pix.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (...parts: string[]) =>
  readFileSync(join(process.cwd(), ...parts), "utf8");

const planos = read("src", "pages", "PlanosPage.tsx");
const plansInfo = read("src", "lib", "plansInfo.ts");
const llms = read("public", "llms.txt");
const llmsFull = read("public", "llms-full.txt");

describe("copy pública dos planos", () => {
  it("não recomenda plano em breve em simulador comparativo", () => {
    expect(planos).not.toContain("ROICalculator");
    expect(planos).not.toContain("Faça as contas");
    expect(planos).not.toContain("AddonsSection");
    expect(planos).not.toContain("+ R$ 49/mês");
  });

  it("explica o fluxo completo dos R$ 0,99 com exemplo numérico", () => {
    expect(planos).toContain('id="taxa-entrega"');
    expect(planos).toContain("20 entregas por dia, durante 30 dias, faz 600 entregas");
    expect(planos).toContain("R$ 594 acumulados no mês");
    expect(planos).toContain("segunda de manhã quando o saldo passa de R$ 150");
    expect(planos).toContain("saldo de R$ 500 ou mais");
    expect(planos).toContain("mais de 30 dias sem pagar, bloqueia novos pedidos");
  });

  it("mantém Pix Direto sem divisão automática", () => {
    expect(planos).toContain("O cliente paga 100% à loja");
    expect(planos).toContain("sem taxa e sem divisão automática");
    expect(llmsFull).not.toContain("subconta");
    expect(llmsFull).not.toContain("Split automático");
    expect(llms).not.toContain("repasse rápido");
  });

  it("Essencial público é em breve e sem módulo PDV no card", () => {
    const fixed = plansInfo.slice(
      plansInfo.indexOf("const fixed: PlanInfo"),
      plansInfo.indexOf("const supporter: PlanInfo"),
    );
    expect(fixed).toContain('badge: "Em breve"');
    expect(fixed).not.toContain("PDV: módulo opcional");
    expect(fixed).not.toContain("Grátis na análise");
  });
});
