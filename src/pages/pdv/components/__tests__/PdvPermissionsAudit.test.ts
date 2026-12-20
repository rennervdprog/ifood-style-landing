import { describe, expect, it } from "vitest";
import {
  canAccessArea,
  isGrantValid,
  pdvProfileOf,
  requiresManagerPin,
  MANAGER_AREAS,
  type PdvArea,
} from "@/pages/pdv/permissions";
import { mergeAuditItems, type AuditItem } from "@/pages/pdv/auditLog";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Item 1 — matriz Operador/Gerente/Dono (19/12/2026)
describe("matriz de permissão do operador comum", () => {
  const backoffice: PdvArea[] = [
    "turnos", "estoque", "relatorios", "financeiro", "operadores",
    "auditoria", "meu_plano", "configuracoes", "produtos",
  ];

  it("operador comum só vende: backoffice inteiro pede PIN de gerente", () => {
    for (const area of backoffice) {
      expect(requiresManagerPin("operador", area)).toBe(true);
    }
    expect(canAccessArea("operador", "venda")).toBe(true);
    expect(canAccessArea("operador", "historico")).toBe(true);
    expect(canAccessArea("operador", "mesas")).toBe(true);
  });

  it("antes de selecionar operador nada sensível abre (sessão da conta não basta)", () => {
    for (const area of backoffice) {
      expect(requiresManagerPin("sem_operador", area)).toBe(true);
    }
  });

  it("gerente e dono acessam tudo", () => {
    for (const area of [...backoffice, "venda", "historico"] as PdvArea[]) {
      expect(canAccessArea("gerente", area)).toBe(true);
      expect(canAccessArea("dono", area)).toBe(true);
    }
  });

  it("MANAGER_AREAS cobre todo o backoffice da especificação", () => {
    expect([...MANAGER_AREAS].sort()).toEqual([...backoffice].sort());
  });

  it("perfil vem do role do servidor; legado sem role é fail-closed", () => {
    expect(pdvProfileOf({ role: "gerente" })).toBe("gerente");
    expect(pdvProfileOf({ role: "operador" })).toBe("operador");
    expect(pdvProfileOf({})).toBe("sem_operador");
    expect(pdvProfileOf(null)).toBe("sem_operador");
    expect(pdvProfileOf(undefined)).toBe("sem_operador");
  });

  it("sessão de gerente expira, cobre o backoffice inteiro e cai ao trocar de operador", () => {
    const grant = {
      area: "financeiro" as PdvArea,
      operatorId: "op-1",
      authorizedById: "mgr-1",
      authorizedByName: "Gerente",
      until: 1_000_000,
    };
    expect(isGrantValid(grant, "financeiro", "op-1", 999_999)).toBe(true);
    expect(isGrantValid(grant, "financeiro", "op-1", 1_000_001)).toBe(false);
    // Item 6: autorizar uma área libera navegar nas outras dentro da
    // janela (antes cada área pedia o PIN de novo segundos depois).
    expect(isGrantValid(grant, "relatorios", "op-1", 999_999)).toBe(true);
    expect(isGrantValid(grant, "operadores", "op-1", 999_999)).toBe(true);
    expect(isGrantValid(grant, "auditoria", "op-1", 999_999)).toBe(true);
    // Área de venda não usa liberação de gerente.
    expect(isGrantValid(grant, "venda", "op-1", 999_999)).toBe(false);
    expect(isGrantValid(grant, "financeiro", "op-2", 999_999)).toBe(false);
    expect(isGrantValid(grant, "financeiro", null, 999_999)).toBe(false);
    expect(isGrantValid(null, "financeiro", "op-1", 0)).toBe(false);
  });
});

// Item 2 — auditoria sem duplicar fontes
describe("mergeAuditItems", () => {
  const item = (partial: Partial<AuditItem>): AuditItem => ({
    id: "x",
    kind: "sangria",
    at: "2026-12-19T10:00:00Z",
    operatorName: "Operador",
    detail: "",
    amount: 30,
    ...partial,
  });

  it("sangria de R$ 30 aparece mesmo sem autorizador (fonte legada)", () => {
    const merged = mergeAuditItems([
      [],
      [item({ id: "mov-1", referenceId: "mov-1", amount: 30 })],
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].amount).toBe(30);
  });

  it("mesmo fato nas duas fontes não duplica e prefere quem tem autorizador", () => {
    const merged = mergeAuditItems([
      [item({ id: "ev-1", referenceId: "mov-1", authorizedByName: "Gerente" })],
      [item({ id: "mov-1", referenceId: "mov-1" })],
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].authorizedByName).toBe("Gerente");
  });

  it("desconto, remoção e PIN recusado convivem ordenados por data", () => {
    const merged = mergeAuditItems([
      [
        item({ id: "1", kind: "remover_item", at: "2026-12-19T11:00:00Z", referenceId: null }),
        item({ id: "2", kind: "desconto_acima_limite", at: "2026-12-19T12:00:00Z", referenceId: null }),
        item({ id: "3", kind: "pin_recusado", at: "2026-12-19T09:00:00Z", referenceId: null, amount: null }),
      ],
    ]);
    expect(merged.map((i) => i.kind)).toEqual([
      "desconto_acima_limite",
      "remover_item",
      "pin_recusado",
    ]);
  });
});

// Item 5 (reteste 19/12/2026) — toda liberação de backoffice por PIN
// registra evento, incluindo as próprias telas Auditoria e Operadores
// (antes liberavam pelo gate interno sem logar nada).
describe("toda área de gerente libera por gate que audita", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  const page = read("src/pages/PdvPageTeste.tsx");

  it("áreas do PdvManagerGate: gate loga backoffice_liberado com a área", () => {
    const gate = read("src/pages/pdv/components/PdvManagerGate.tsx");
    expect(gate).toContain('eventType: "backoffice_liberado"');
    expect(gate).toContain("Área liberada: ${title}");
    // Cada área de gerente renderizada na página passa pelo gate —
    // exceto operadores/auditoria, que têm gate interno próprio
    // (testado abaixo). Produtos mora no PdvCardapioPage, mesmo gate.
    for (const area of MANAGER_AREAS) {
      if (area === "operadores" || area === "auditoria") continue;
      const src = area === "produtos" ? read("src/pages/PdvCardapioPage.tsx") : page;
      expect(src).toContain(`area="${area}"`);
    }
  });

  it("Operadores e Auditoria logam a própria liberação", () => {
    const operators = read("src/pages/pdv/components/PdvOperatorsManager.tsx");
    expect(operators).toContain('eventType: "backoffice_liberado"');
    expect(operators).toContain('detail: "Área liberada: Operadores"');
    const audit = read("src/pages/pdv/components/PdvAuditReport.tsx");
    expect(audit).toContain('eventType: "backoffice_liberado"');
    expect(audit).toContain('detail: "Área liberada: Auditoria"');
    // Aguarda gravar antes de liberar, senão o evento não aparece na
    // abertura que o gerou.
    expect(audit).toContain("await logPdvAuditEvent({");
    // A página passa o operador ativo aos dois (autoria do evento).
    expect(page).toContain("<PdvOperatorsManager");
    expect(page).toContain("<PdvAuditReport");
    expect(page.match(/operator=\{pdvOperator \?/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
