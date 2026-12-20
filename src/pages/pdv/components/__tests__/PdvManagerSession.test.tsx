import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PdvManagerGate } from "../PdvManagerGate";
import { PdvOperatorsManager } from "../PdvOperatorsManager";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import {
  formatManagerSessionRemaining,
  getManagerSessionTtlMinutes,
  isManagerSessionValid,
  lockManagerSession,
  readManagerSession,
  setManagerSessionTtlMinutes,
  startManagerSession,
} from "@/pages/pdv/managerSession";
import { isSelfPromotion } from "@/pages/pdv/operatorAdmin";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Itens 2 e 6 (19/12/2026):
// - 6: PIN pedido de novo em cada área segundos após autorizar;
//   teclado com 8 pontinhos para PIN de 6 dígitos. Agora uma sessão
//   curta de gerente (padrão 5 min, configurável) cobre navegar pelo
//   backoffice, com expiração visível e "Bloquear agora"; expirar ou
//   bloquear pede PIN de novo. Teclado mostra só os dígitos digitados.
// - 2: criar/editar/desativar operador, trocar função e trocar PIN
//   pedem PIN fresco AO SALVAR (a sessão cobre abrir, não escrever),
//   com auditoria do autorizador e sem autopromoção.

const MANAGER = { id: "m1", name: "Gerente", active: true, role: "gerente" };
const OPERATOR = {
  id: "op1",
  name: "Maria",
  loggedAt: Date.now(),
  role: "operador" as const,
};

const rpcMock = vi.fn();
rpcMock.mockImplementation(async (name: string) => {
  if (name === "pdv_list_operators") return { data: [MANAGER], error: null };
  if (name === "pdv_verify_manager_pin")
    return {
      data: { ok: true, operator_id: "m1", operator_name: "Gerente", role: "gerente" },
      error: null,
    };
  if (name === "pdv_upsert_operator_secure")
    return { data: { ok: true, id: "novo1" }, error: null };
  return { data: null, error: null };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: any[]) => rpcMock(...args) },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  rpcMock.mockClear();
});

async function typePin1234(user: ReturnType<typeof userEvent.setup>) {
  // O gerente do diálogo de PIN é o último botão "Gerente" da tela
  // (o formulário de operador também tem um botão de função Gerente).
  const gerenteButtons = await screen.findAllByRole("button", { name: /Gerente/ });
  await user.click(gerenteButtons[gerenteButtons.length - 1]);
  for (const d of ["1", "2", "3", "4"]) {
    await user.click(screen.getByRole("button", { name: d }));
  }
  await user.click(screen.getByRole("button", { name: /Entrar/ }));
}

describe("sessão de gerente — lógica (item 6)", () => {
  it("padrão 5 min, configurável, e encurtar pode expirar na hora", () => {
    expect(getManagerSessionTtlMinutes("loja1")).toBe(5);
    const s = startManagerSession("loja1", "op1", { id: "m1", name: "Gerente" }, 1_000_000);
    expect(s.until).toBe(1_000_000 + 5 * 60 * 1000);
    expect(isManagerSessionValid(s, "op1", 1_000_001)).toBe(true);
    // Trocar de operador invalida; expirar invalida.
    expect(isManagerSessionValid(s, "op2", 1_000_001)).toBe(false);
    expect(isManagerSessionValid(s, null, 1_000_001)).toBe(false);
    expect(isManagerSessionValid(s, "op1", s.until + 1)).toBe(false);

    setManagerSessionTtlMinutes("loja1", 2);
    expect(getManagerSessionTtlMinutes("loja1")).toBe(2);
    expect(readManagerSession("loja1")?.until).toBe(1_000_000 + 2 * 60 * 1000);
    // Valor fora das opções é ignorado (não vira sessão infinita).
    setManagerSessionTtlMinutes("loja1", 999);
    expect(getManagerSessionTtlMinutes("loja1")).toBe(2);
  });

  it("bloquear agora encerra na hora; contagem formata mm:ss", () => {
    startManagerSession("loja1", "op1", { id: "m1", name: "Gerente" });
    expect(readManagerSession("loja1")).not.toBeNull();
    lockManagerSession("loja1");
    expect(readManagerSession("loja1")).toBeNull();
    expect(formatManagerSessionRemaining(4 * 60 * 1000 + 32 * 1000)).toBe("4:32");
    expect(formatManagerSessionRemaining(0)).toBe("0:00");
  });

  it("autopromoção é barrada; promoção por outro gerente não", () => {
    expect(
      isSelfPromotion({ id: "op1", currentRole: "operador", nextRole: "gerente", authorizedById: "op1" })
    ).toBe(true);
    expect(
      isSelfPromotion({ id: "op1", currentRole: "operador", nextRole: "gerente", authorizedById: "m1" })
    ).toBe(false);
    expect(
      isSelfPromotion({ id: "m1", currentRole: "gerente", nextRole: "operador", authorizedById: "m1" })
    ).toBe(false);
  });
});

describe("sessão de gerente — navegar sem repetir PIN (item 6)", () => {
  it("autoriza 1x e a outra área abre direto, com expiração visível", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <PdvManagerGate storeId="loja1" area="financeiro" title="Financeiro" operator={OPERATOR}>
        <p>conteúdo financeiro</p>
      </PdvManagerGate>
    );
    expect(screen.queryByText("conteúdo financeiro")).not.toBeInTheDocument();
    await typePin1234(user);
    expect(await screen.findByText("conteúdo financeiro")).toBeInTheDocument();
    // Expiração visível + bloquear agora.
    expect(screen.getByText(/expira em/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Bloquear agora/ })).toBeInTheDocument();

    // Trocar de área dentro da janela: sem novo PIN.
    rerender(
      <PdvManagerGate storeId="loja1" area="relatorios" title="Relatórios" operator={OPERATOR}>
        <p>conteúdo relatórios</p>
      </PdvManagerGate>
    );
    expect(await screen.findByText("conteúdo relatórios")).toBeInTheDocument();
    expect(screen.queryByText(/Gerente: abrir/)).not.toBeInTheDocument();
  });

  it("bloquear agora pede PIN de novo", async () => {
    const user = userEvent.setup();
    startManagerSession("loja1", "op1", { id: "m1", name: "Gerente" });
    render(
      <PdvManagerGate storeId="loja1" area="estoque" title="Estoque" operator={OPERATOR}>
        <p>conteúdo estoque</p>
      </PdvManagerGate>
    );
    expect(await screen.findByText("conteúdo estoque")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Bloquear agora/ }));
    await waitFor(() =>
      expect(screen.queryByText("conteúdo estoque")).not.toBeInTheDocument()
    );
    expect(await screen.findByText(/Estoque — área do gerente/)).toBeInTheDocument();
  });

  it("sessão expirada pede PIN de novo", async () => {
    sessionStorage.setItem(
      "pdv:manager-session:loja1",
      JSON.stringify({
        operatorId: "op1",
        authorizedById: "m1",
        authorizedByName: "Gerente",
        authorizedAt: Date.now() - 10 * 60 * 1000,
        until: Date.now() - 1000,
        ttlMinutes: 5,
      })
    );
    render(
      <PdvManagerGate storeId="loja1" area="financeiro" title="Financeiro" operator={OPERATOR}>
        <p>conteúdo financeiro</p>
      </PdvManagerGate>
    );
    expect(screen.queryByText("conteúdo financeiro")).not.toBeInTheDocument();
    expect(await screen.findByText(/Financeiro — área do gerente/)).toBeInTheDocument();
  });
});

describe("teclado de PIN sem prometer quantidade (item 6)", () => {
  it("PIN de 6 dígitos mostra 6 pontinhos, não 8", async () => {
    const user = userEvent.setup();
    render(
      <PdvOperatorLoginDialog
        open
        storeId="loja1"
        requiredRole="gerente"
        title="Autorização do gerente"
        onClose={() => {}}
        onLogin={() => {}}
      />
    );
    // O gerente do diálogo de PIN é o último botão "Gerente" da tela
  // (o formulário de operador também tem um botão de função Gerente).
  const gerenteButtons = await screen.findAllByRole("button", { name: /Gerente/ });
  await user.click(gerenteButtons[gerenteButtons.length - 1]);
    expect(screen.getByText(/Digite seu PIN \(4 a 8 dígitos\)/)).toBeInTheDocument();
    expect(screen.queryAllByTestId("pin-dot")).toHaveLength(0);
    for (const d of ["1", "2", "3", "4", "5", "6"]) {
      await user.click(screen.getByRole("button", { name: d }));
    }
    expect(screen.queryAllByTestId("pin-dot")).toHaveLength(6);
  });
});

describe("operadores — PIN fresco ao salvar (item 2)", () => {
  it("criar operador: sessão abre o formulário, salvar pede PIN e audita via RPC segura", async () => {
    const user = userEvent.setup();
    render(
      <PdvOperatorsManager
        storeId="loja1"
        operator={{ id: "op1", name: "Maria", role: "operador" }}
      />
    );
    // Gate da área (PIN antes de abrir).
    await typePin1234(user);
    await user.click(await screen.findByRole("button", { name: /Novo/ }));

    await user.type(screen.getByPlaceholderText("Ex: Maria"), "Carlos");
    await user.type(screen.getByPlaceholderText("••••"), "4321");
    await user.click(screen.getByRole("button", { name: /Criar operador/ }));

    // PIN fresco ao salvar; nada gravado ainda.
    expect(await screen.findByText("Gerente: confirmar e salvar")).toBeInTheDocument();
    expect(rpcMock).not.toHaveBeenCalledWith(
      "pdv_upsert_operator_secure",
      expect.anything()
    );
    expect(rpcMock).not.toHaveBeenCalledWith("pdv_upsert_operator", expect.anything());

    await typePin1234(user);
    await waitFor(() =>
      expect(rpcMock).toHaveBeenCalledWith(
        "pdv_upsert_operator_secure",
        expect.objectContaining({
          _name: "Carlos",
          _role: "operador",
          _manager_pin: "1234",
          _operator_id: "op1",
        })
      )
    );
  });
});

describe("ações críticas não consultam a sessão (itens 2 e 6)", () => {
  it("sangria/desconto/fechamento seguem com gate próprio na página", () => {
    const page = readFileSync(
      join(process.cwd(), "src/pages/PdvPageTeste.tsx"),
      "utf8"
    );
    // A sessão não foi ligada aos gates críticos: eles continuam
    // abrindo o diálogo de PIN do gerente a cada ação.
    expect(page).not.toContain("useManagerSession");
    expect(page).toContain('title="Autorização de gerente"');
  });

  it("migration segura reverifica PIN, barra autopromoção e fecha a RPC antiga", () => {
    const sql = readFileSync(
      join(
        process.cwd(),
        "supabase/migrations/20261219210000_pdv_operador_pin_servidor.sql"
      ),
      "utf8"
    );
    expect(sql).toContain("pdv_upsert_operator_secure");
    expect(sql).toContain("pdv_verify_manager_pin");
    expect(sql).toContain("self_promotion");
    expect(sql).toContain("operador_criado");
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.pdv_upsert_operator\(uuid, uuid, text, text, text\)/
    );
  });
});
