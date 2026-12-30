import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { managerPinRequired } from "../../state/pdvManagerPinActions";

// QA2 — o PIN de sangria/suprimento segue a configuração do gerente
// (padrão aprovado: sangria ligada, suprimento desligado). Nenhum
// texto pode prometer "sempre PIN": o diálogo reflete a prop, a tela
// de Operadores reflete a configuração da loja e o bootstrap fala
// genérico. Guarda de fonte, no padrão dos testes-guarda do PDV.
const source = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const movementDialog = source("../PdvMovementDialog.tsx");
const operatorsManager = source("../PdvOperatorsManager.tsx");
const loginDialog = source("../../../../components/pdv/PdvOperatorLoginDialog.tsx");
const movementState = source("../../state/pdvMovement.ts");

describe("QA2 — padrão da configuração do gerente (não revogar)", () => {
  it("sangria pede PIN e suprimento não, sem configuração salva", () => {
    expect(managerPinRequired(null, "sangria")).toBe(true);
    expect(managerPinRequired(null, "suprimento")).toBe(false);
    expect(managerPinRequired({}, "sangria")).toBe(true);
    expect(managerPinRequired({}, "suprimento")).toBe(false);
  });

  it("a loja pode ligar/desligar cada um", () => {
    const settings = {
      pdv_manager_pin_actions: { sangria: false, suprimento: true },
    };
    expect(managerPinRequired(settings, "sangria")).toBe(false);
    expect(managerPinRequired(settings, "suprimento")).toBe(true);
  });
});

describe("QA2 — textos de sangria/suprimento", () => {
  it("diálogo recebe pinRequired e alterna o texto ligado/desligado", () => {
    expect(movementDialog).toContain("pinRequired?: boolean");
    expect(movementDialog).toContain('pinRequired = type === "sangria"');
    expect(movementDialog).toContain(
      "O PIN do gerente será pedido para autorizar.",
    );
    expect(movementDialog).toContain(
      "Não pede PIN do gerente nesta loja; fica registrada na Auditoria.",
    );
  });

  it("Operadores monta a frase pela configuração da loja", () => {
    expect(operatorsManager).toContain(
      'import { managerPinRequired } from "@/pages/pdv/state/pdvManagerPinActions";',
    );
    expect(operatorsManager).toContain(
      'managerPinRequired(storeSettings, "sangria")',
    );
    expect(operatorsManager).toContain(
      'managerPinRequired(storeSettings, "suprimento")',
    );
    expect(operatorsManager).toContain(
      'sangriaPinRequired ? "pede" : "não pede"',
    );
    expect(operatorsManager).toContain(
      'suprimentoPinRequired ? "pede" : "não pede"',
    );
  });

  it("nenhum dos arquivos promete PIN sempre", () => {
    for (const src of [
      movementDialog,
      operatorsManager,
      loginDialog,
      movementState,
    ]) {
      expect(src).not.toContain("sempre pedem");
      expect(src).not.toContain("sempre exigem");
      expect(src).not.toContain("sempre com PIN");
      expect(src).not.toContain("sempre PIN");
    }
  });

  it("bootstrap do gerente fala genérico, sem sangria sempre com PIN", () => {
    expect(loginDialog).toContain("conforme a configuração de PIN");
    expect(loginDialog).not.toContain(
      "Gerente autoriza sangrias e suprimentos",
    );
  });
});
