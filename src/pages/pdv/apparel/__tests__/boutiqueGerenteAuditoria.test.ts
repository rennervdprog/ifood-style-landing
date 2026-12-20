/**
 * Testes-guarda da limpeza boutique 20/12/2026 — itens 1, 3 e 4.
 * 1) "Sem gerente cadastrado" só quando a lista real de gerentes
 *    ativos está vazia (devolução era texto fixo; ajuste já lia).
 * 3) Auditoria com operador + gerente autorizador em
 *    ajuste/devolução/vale — nunca "Operador não informado" com
 *    sessão ativa.
 * 4) Select de gerente abre no clique/toque e no teclado: select
 *    nativo acessível (o Radix abria atrás do Dialog, z-50 <
 *    z-[110]) + SelectContent acima do Dialog para os demais.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  activeManagers,
  managerPinPlaceholder,
  validateManagerPinSelection,
} from "../../state/stockSegment";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(__dirname, rel), "utf-8");

const returnDialog = read("../ApparelReturnDialog.tsx");
const stockTab = read("../../../admin/tabs/StockTab.tsx");
const historico = read("../../../../components/pdv/PdvHistorico.tsx");
const pdvPage = read("../../../PdvPageTeste.tsx");
const selectUi = read("../../../../components/ui/select.tsx");
const dialogUi = read("../../../../components/ui/dialog.tsx");
const migration = read(
  "../../../../../supabase/migrations/20261220173000_boutique_auditoria_autoria_gerente.sql",
);

const ops = [
  { id: "g1", name: "Gerente Teste", role: "gerente", active: true },
  { id: "g2", name: "Gerente Inativo", role: "gerente", active: false },
  { id: "o1", name: "Operador", role: "operador", active: true },
];

describe("item 1 — gerente real na devolução e no ajuste", () => {
  it("placeholder exato e só afirma o que a lista sustenta", () => {
    expect(managerPinPlaceholder("has_managers")).toBe(
      "Digite PIN do gerente",
    );
    expect(managerPinPlaceholder("loading")).not.toContain("Sem gerente");
    expect(managerPinPlaceholder("error")).not.toContain("Sem gerente");
    expect(managerPinPlaceholder("no_managers")).toContain("Sem gerente");
  });

  it("validação compartilhada: gerente da lista + PIN obrigatórios", () => {
    const base = {
      managers: activeManagers(ops),
      managerId: "g1",
      pin: "1234",
      managersState: "has_managers" as const,
      action: "a devolução",
    };
    expect(validateManagerPinSelection(base)).toBeNull();
    expect(
      validateManagerPinSelection({ ...base, managerId: null }),
    ).toContain("Selecione o gerente que autoriza a devolução");
    expect(
      validateManagerPinSelection({ ...base, managerId: "g2" }),
    ).toContain("não está ativo");
    expect(validateManagerPinSelection({ ...base, pin: "" })).toContain(
      "PIN",
    );
    expect(
      validateManagerPinSelection({ ...base, managersState: "loading" }),
    ).toContain("Aguarde");
    expect(
      validateManagerPinSelection({ ...base, managersState: "error" }),
    ).toContain("Não deu para carregar");
    // Sem gerente ativo: dono confirma sem PIN (regra vigente).
    expect(
      validateManagerPinSelection({
        ...base,
        managers: [],
        managerId: null,
        pin: "",
        managersState: "no_managers",
      }),
    ).toBeNull();
  });

  it("devolução carrega gerentes reais e não tem texto fixo mentiroso", () => {
    expect(returnDialog).toContain('rpc(\n        "pdv_list_operators"');
    expect(returnDialog).toContain("activeManagers(");
    expect(returnDialog).toContain("managerPinPlaceholder(managersState)");
    expect(returnDialog).not.toContain(
      "Sem gerente cadastrado, o dono confirma sem PIN",
    );
    expect(returnDialog).not.toContain('placeholder="PIN de quem autoriza');
    // O aviso de sem gerente só no estado comprovado.
    expect(returnDialog).toMatch(
      /managersState === "no_managers" \? \([\s\S]*?Sem gerente cadastrado nesta loja/,
    );
    expect(stockTab).toMatch(
      /managersState === "no_managers" \? \([\s\S]*?Sem gerente cadastrado nesta loja/,
    );
  });
});

describe("item 4 — select de gerente abre (toque, clique e teclado)", () => {
  it("devolução e ajuste usam select nativo com label e 44px", () => {
    for (const [src, id] of [
      [returnDialog, "apparel-return-manager"],
      [stockTab, "stock-adjust-manager"],
    ] as const) {
      expect(src).toContain(`htmlFor="${id}"`);
      expect(src).toContain(`id="${id}"`);
      expect(src).toMatch(
        new RegExp(`<select[\\s\\S]*?id="${id}"[\\s\\S]*?min-h-11`),
      );
      expect(src).toContain("focus-visible:ring-2");
      expect(src).toContain("Selecione o gerente");
    }
    // Nada de Radix no select de gerente do ajuste.
    expect(stockTab).not.toMatch(
      /<SelectTrigger[^>]*aria-label="Gerente que autoriza o ajuste"/,
    );
  });

  it("SelectContent (Radix) fica acima do Dialog", () => {
    const selectZ = Number(selectUi.match(/relative z-\[(\d+)\]/)?.[1]);
    const dialogZ = Number(dialogUi.match(/z-\[(\d+)\] grid/)?.[1]);
    expect(selectZ).toBeGreaterThan(dialogZ);
  });
});

describe("item 3 — operador e autorizador na Auditoria", () => {
  it("devolução envia operator_id/manager_id e lê a sessão do terminal", () => {
    expect(returnDialog).toContain("manager_id: managerId");
    expect(returnDialog).toContain("operator_id: actorOperatorId");
    expect(returnDialog).toContain("usePdvOperator(order?.store_id");
    // Chamador passa o operador; histórico repassa ao diálogo.
    expect(pdvPage).toContain("operatorId={pdvOperator?.id ?? null}");
    expect(historico).toContain("operatorId={operatorId ?? null}");
  });

  it("ajuste usa prop ou sessão do terminal como autor", () => {
    expect(stockTab).toContain("usePdvOperator(storeId)");
    expect(stockTab).toContain("_operator_id: actorOperatorId");
    expect(stockTab).toContain("actorOperatorName");
  });

  it("migration grava operador+nome e autorizador nos três caminhos", () => {
    // Devolução/troca e vale gerado.
    expect(migration).toContain("apparel_return_items");
    expect(migration).toMatch(
      /'troca_boutique'[\s\S]*?v_operator_id, v_operator_name/,
    );
    expect(migration).toMatch(
      /'vale_credito_gerado',\s*\n\s*v_operator_id, v_operator_name/,
    );
    // PIN conferido contra o gerente selecionado.
    expect(migration).toContain("apparel_assert_selected_manager(");
    // Ajuste e vale cancelado ganham operator_name.
    expect(migration).toMatch(
      /'ajustar_estoque', _operator_id, v_operator_name/,
    );
    expect(migration).toMatch(
      /'vale_credito_cancelado', v_operator_id,\s*\n\s*v_operator_name/,
    );
    // Só autoria: nada de apagar dado nem mudar saldo/estoque.
    expect(migration).not.toMatch(/DROP TABLE|DELETE FROM|TRUNCATE/);
  });
});
