import { describe, it, expect, vi } from "vitest";
import { recordMovement, movementKeyFor } from "../pdvMovement";

// Fase 2 item 2.2 (A2, F9): a sangria/suprimento passa a ir pela RPC
// `pdv_record_movement` com client_uuid. O lado do servidor (índice único
// em client_uuid + ON CONFLICT, limite e PIN no corpo da RPC) não pode ser
// provado aqui — o banco está pausado e a prova ao vivo fica para a Fase 5.
// O que este teste prova, no lado do front:
//   1. o payload que sai daqui carrega client_uuid + manager_pin;
//   2. o retry do mesmo gesto reutiliza a mesma chave (é isso que deixa o
//      servidor dedupar o duplo clique/retry em 1 movimento só);
//   3. erro da RPC vira exceção — o chamador não mostra "Sangria de R$ X"
//      quando o banco recusa (F9).

const BASE = {
  storeId: "store-a2",
  sessionId: "session-a2",
  type: "sangria" as const,
  amount: 250,
  description: "Troco — Sangria",
  reasonCategory: "troco",
  operatorId: "op-1",
  managerPin: "1234",
  clientUuid: "uuid-gesto-1",
};

function rpcOk(data: any) {
  return vi.fn(async (_payload: any) => ({ data, error: null }));
}

describe("recordMovement (A2/F9)", () => {
  it("chama a RPC com o payload completo, incluindo client_uuid e manager_pin", async () => {
    const rpc = rpcOk({ movement_id: "mov-1", idempotent: false });
    const res = await recordMovement(rpc, BASE);
    expect(res).toEqual({ movementId: "mov-1", idempotent: false });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]![0]).toMatchObject({
      store_id: "store-a2",
      session_id: "session-a2",
      type: "sangria",
      amount: 250,
      client_uuid: "uuid-gesto-1",
      manager_pin: "1234",
    });
  });

  it("repassa idempotent=true do replay (retry do mesmo gesto)", async () => {
    const rpc = rpcOk({ movement_id: "mov-1", idempotent: true });
    const res = await recordMovement(rpc, BASE);
    expect(res).toEqual({ movementId: "mov-1", idempotent: true });
  });

  it("lança quando a RPC devolve error — sem confirmação falsa (F9)", async () => {
    const rpc = vi.fn(async () => ({
      data: null,
      error: { message: "manager_pin_invalid" },
    }));
    await expect(recordMovement(rpc, BASE)).rejects.toThrow("manager_pin_invalid");
  });

  it("lança o erro de limite sem PIN (sangria acima de R$ 200 sem gerente)", async () => {
    const rpc = vi.fn(async () => ({
      data: null,
      error: { message: "manager_pin_required: sangria acima de R$ 200 exige PIN de gerente" },
    }));
    await expect(
      recordMovement(rpc, { ...BASE, managerPin: null }),
    ).rejects.toThrow("manager_pin_required");
  });

  it("lança quando a resposta não traz movement_id", async () => {
    const rpc = rpcOk({ idempotent: false });
    await expect(recordMovement(rpc, BASE)).rejects.toThrow();
  });
});

describe("movementKeyFor (chave de idempotência do gesto)", () => {
  const SIG = "sangria|250|troco|Troco|session-a2";

  it("reutiliza a chave no retry do mesmo gesto (mesma assinatura)", () => {
    const first = movementKeyFor(SIG, null);
    const retry = movementKeyFor(SIG, first);
    expect(retry.uuid).toBe(first.uuid);
  });

  it("gera chave nova quando qualquer campo do gesto muda", () => {
    const first = movementKeyFor(SIG, null);
    const changed = movementKeyFor("sangria|300|troco|Troco|session-a2", first);
    expect(changed.uuid).not.toBe(first.uuid);
  });

  it("duplo envio do mesmo gesto carrega o mesmo client_uuid (o servidor dedupa)", async () => {
    const key = movementKeyFor(SIG, null);
    const rpc1 = rpcOk({ movement_id: "mov-1", idempotent: false });
    await recordMovement(rpc1, { ...BASE, clientUuid: key.uuid });
    // Retry: mesma chave, servidor responde idempotent=true.
    const rpc2 = rpcOk({ movement_id: "mov-1", idempotent: true });
    const res = await recordMovement(rpc2, { ...BASE, clientUuid: key.uuid });
    expect(res.idempotent).toBe(true);
    expect(rpc1.mock.calls[0]![0].client_uuid).toBe(rpc2.mock.calls[0]![0].client_uuid);
  });
});
