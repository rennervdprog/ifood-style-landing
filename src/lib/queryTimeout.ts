/**
 * Timeout curto para leituras públicas.
 *
 * O cliente Supabase já aborta REST em 25s, mas Edge Functions não têm esse
 * teto e várias telas encadeiam consultas/retries. Sem um limite na operação
 * inteira, uma queda do banco vira skeleton aparentemente infinito. Oito
 * segundos é tempo suficiente para uma leitura pública normal e garante que
 * a interface chegue a um estado de erro acionável.
 */
export const PUBLIC_QUERY_TIMEOUT_MS = 8_000;

export class QueryTimeoutError extends Error {
  constructor(message = "A consulta demorou demais para responder.") {
    super(message);
    this.name = "QueryTimeoutError";
  }
}

type QueryOperation<T> = PromiseLike<T> | (() => PromiseLike<T>);

export function withQueryTimeout<T>(
  operation: QueryOperation<T>,
  timeoutMs = PUBLIC_QUERY_TIMEOUT_MS,
  message?: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new QueryTimeoutError(message));
    }, timeoutMs);

    // Em Node (testes), não segurar o processo só por causa do timer.
    (timer as { unref?: () => void }).unref?.();

    let result: PromiseLike<T>;
    try {
      result = typeof operation === "function"
        ? (operation as () => PromiseLike<T>)()
        : operation;
    } catch (error) {
      clearTimeout(timer);
      reject(error);
      return;
    }

    Promise.resolve(result).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
