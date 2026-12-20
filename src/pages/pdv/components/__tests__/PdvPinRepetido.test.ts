import { describe, it, expect, vi, beforeEach } from "vitest";

// Item 2 (reteste 19/12/2026 22h): cadastrar operador com PIN já
// usado era barrado só com "Erro ao cadastrar". Agora a mensagem é
// a específica, sem revelar de quem é o PIN, nenhum operador é
// criado e a tentativa entra na Auditoria sem gravar o PIN.

const rpcMock = vi.fn();
const auditMock = vi.fn(async (_input: any) => {});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: any[]) => rpcMock(...args) },
}));

vi.mock("@/pages/pdv/auditLog", () => ({
  logPdvAuditEvent: (input: any) => auditMock(input),
}));

import {
  PIN_ALREADY_IN_USE_MESSAGE,
  operatorAdminErrorMessage,
  saveOperatorWithManagerPin,
} from "@/pages/pdv/operatorAdmin";

const input = {
  storeId: "store-1",
  id: null,
  name: "Maria",
  pin: "4321",
  role: "operador" as const,
  currentRole: null,
  operator: { id: "op-ana", name: "Ana" },
  authorizedBy: { id: "op-joao", name: "João" },
  managerPin: "1234",
  detail: "Maria (operador) · PIN definido",
};

beforeEach(() => {
  rpcMock.mockReset();
  auditMock.mockClear();
});

describe("PIN repetido — mensagem exata e segura", () => {
  it("código do servidor vira a mensagem específica, sem dono", () => {
    expect(
      operatorAdminErrorMessage(
        { ok: false, errorCode: "pin_already_in_use" },
        "Erro ao cadastrar",
      ),
    ).toBe("Este PIN já está em uso por outro operador. Escolha outro PIN.");
    expect(PIN_ALREADY_IN_USE_MESSAGE).toBe(
      "Este PIN já está em uso por outro operador. Escolha outro PIN.",
    );
    // Exceção antiga do servidor também traduz.
    expect(
      operatorAdminErrorMessage(
        {
          ok: false,
          errorCode:
            "pin_already_in_use: este PIN já é de outro operador desta loja; escolha outro",
        },
        "Erro ao cadastrar",
      ),
    ).toBe(PIN_ALREADY_IN_USE_MESSAGE);
  });

  it("servidor atual (exceção): nenhum operador criado, auditoria sem PIN", async () => {
    rpcMock.mockResolvedValue({
      data: null,
      error: {
        message:
          "pin_already_in_use: este PIN já é de outro operador desta loja; escolha outro",
      },
    });
    const result = await saveOperatorWithManagerPin(input);
    expect(result.ok).toBe(false);
    expect(operatorAdminErrorMessage(result, "Erro ao cadastrar")).toBe(
      PIN_ALREADY_IN_USE_MESSAGE,
    );
    // Só a RPC segura foi chamada — nenhum caminho criou operador.
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith(
      "pdv_upsert_operator_secure",
      expect.anything(),
    );
    // Tentativa auditada, sem o PIN digitado e sem o dono do PIN.
    expect(auditMock).toHaveBeenCalledTimes(1);
    const event = auditMock.mock.calls[0][0];
    expect(event.eventType).toBe("pin_recusado");
    expect(event.detail).toContain("Maria");
    expect(JSON.stringify(event)).not.toContain("4321");
  });

  it("servidor novo já auditou (audited:true): cliente não duplica", async () => {
    rpcMock.mockResolvedValue({
      data: { ok: false, error: "pin_already_in_use", audited: true },
      error: null,
    });
    const result = await saveOperatorWithManagerPin(input);
    expect(result.ok).toBe(false);
    expect(operatorAdminErrorMessage(result, "Erro ao cadastrar")).toBe(
      PIN_ALREADY_IN_USE_MESSAGE,
    );
    expect(auditMock).not.toHaveBeenCalled();
  });
});
