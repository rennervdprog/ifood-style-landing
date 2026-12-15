import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PUBLIC_QUERY_TIMEOUT_MS,
  QueryTimeoutError,
  withQueryTimeout,
} from "../queryTimeout";

describe("withQueryTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolve normalmente quando a consulta responde antes do limite", async () => {
    vi.useFakeTimers();
    const promise = withQueryTimeout(Promise.resolve("ok"));

    await expect(promise).resolves.toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejeita uma consulta pendurada ao atingir 8 segundos", async () => {
    vi.useFakeTimers();
    const promise = withQueryTimeout(new Promise<never>(() => {}));
    const expectation = expect(promise).rejects.toBeInstanceOf(QueryTimeoutError);

    await vi.advanceTimersByTimeAsync(PUBLIC_QUERY_TIMEOUT_MS - 1);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    await expectation;
  });

  it("propaga erro síncrono da operação", async () => {
    const error = new Error("falha imediata");

    await expect(withQueryTimeout(() => {
      throw error;
    })).rejects.toBe(error);
  });
});
