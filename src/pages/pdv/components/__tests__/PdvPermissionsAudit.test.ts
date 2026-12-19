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

  it("liberação por PIN expira, é por área e cai ao trocar de operador", () => {
    const grant = {
      area: "financeiro" as PdvArea,
      operatorId: "op-1",
      authorizedById: "mgr-1",
      authorizedByName: "Gerente",
      until: 1_000_000,
    };
    expect(isGrantValid(grant, "financeiro", "op-1", 999_999)).toBe(true);
    expect(isGrantValid(grant, "financeiro", "op-1", 1_000_001)).toBe(false);
    expect(isGrantValid(grant, "relatorios", "op-1", 999_999)).toBe(false);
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
