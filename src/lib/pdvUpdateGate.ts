/**
 * Gate do aviso "Nova versão disponível" nas rotas do PDV.
 *
 * Regra (decisão do Renner, 19/12/2026): o toast de atualização NÃO é
 * mais suprimido na tela do PDV só por estar na rota — isso prendia o
 * aparelho na versão antiga, porque lojista de balcão pode passar o dia
 * inteiro no PDV e nunca via o aviso. O aviso só espera quando há venda
 * em andamento: caixa aberto E carrinho com itens. Caixa fechado ou
 * carrinho vazio, o toast aparece normalmente (o reload só acontece no
 * toque em "Atualizar", e o carrinho em rascunho é restaurado).
 *
 * A página do PDV publica o estado aqui (setPdvSaleState); o
 * versionWatcher consulta shouldHoldUpdateToast antes de mostrar.
 */

export interface PdvSaleState {
  /** Caixa (sessão/turno) aberto. */
  cashOpen: boolean;
  /** Itens no carrinho da venda atual. */
  cartItemCount: number;
  /** Comanda aberta na tela de divisão/fechamento (item 6). */
  tabCheckoutOpen?: boolean;
}

export const PDV_SALE_STATE_EVENT = "itasuper:pdv-sale-state";

// PDV de balcão (admin e admin-teste). A rota pública /pdv e as demais
// rotas críticas seguem guardadas como antes.
const PDV_ROUTE = /^\/(admin|admin-teste)\/pdv(\/|$)/;
const OTHER_CRITICAL_ROUTES = [
  /^\/checkout/,
  /^\/cart/,
  /^\/pdv/,
  /^\/motoboy/,
  /^\/driver/,
];

let currentState: PdvSaleState | null = null;

/** A página do PDV chama a cada mudança de caixa/carrinho; null ao sair. */
export function setPdvSaleState(state: PdvSaleState | null): void {
  currentState = state;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(PDV_SALE_STATE_EVENT));
  }
}

export function getPdvSaleState(): PdvSaleState | null {
  return currentState;
}

/**
 * true = guardar o toast por enquanto (não interromper).
 * No PDV, só guarda com venda em andamento: caixa aberto e carrinho com
 * itens ou comanda em fechamento/divisão. Sem estado publicado
 * (PDV ainda montando ou fora dele), não há
 * venda montada para interromper — mostra.
 */
export function shouldHoldUpdateToast(
  pathname: string,
  state: PdvSaleState | null = currentState,
): boolean {
  if (PDV_ROUTE.test(pathname)) {
    return !!state && state.cashOpen
      && (state.cartItemCount > 0 || !!state.tabCheckoutOpen);
  }
  return OTHER_CRITICAL_ROUTES.some((re) => re.test(pathname));
}

/**
 * Decisão no CLIQUE em "Atualizar" (item 4, resíduos 23h): o gate é
 * re-checado na hora do clique, não só quando o toast apareceu. Se
 * uma venda começou depois que o aviso surgiu, o clique NÃO
 * recarrega no meio dela: guarda o update e reapresenta quando a
 * venda liberar (flushPending no versionWatcher). Preserva o #977:
 * caixa fechado/carrinho vazio continua aplicando na hora.
 */
export function updateClickDecision(
  pathname: string,
  state: PdvSaleState | null = currentState,
): "hold" | "apply" {
  return shouldHoldUpdateToast(pathname, state) ? "hold" : "apply";
}

/**
 * Resultado tipado da tentativa de aplicar a atualização (item 4,
 * resíduos 23h) — o chamador decide reload/retry pela causa, não por
 * um boolean que mistura tudo:
 * - "activated": o SW novo assumiu (controllerchange) — recarregar.
 * - "already-active": não há SW em espera nem instalando; a versão
 *   nova já assumiu (ex.: outra aba aplicou) — recarregar entra nela.
 * - "still-waiting": há SW em espera/instalando que não assumiu no
 *   prazo — vale 1 retry antes de desistir.
 * - "no-registration": sem SW do app registrado — retry pode
 *   registrar/baixar; persistindo, só o reload manual resolve.
 * Mora aqui (módulo puro) para ser testável sem o virtual:pwa-register.
 */
export type ApplyServiceWorkerUpdateResult =
  | "activated"
  | "already-active"
  | "still-waiting"
  | "no-registration";

/** Retry de 1 ciclo: só a primeira falha transitória tenta de novo. */
export function shouldRetryServiceWorkerUpdate(
  result: ApplyServiceWorkerUpdateResult,
  attemptsDone: number,
): boolean {
  return (
    attemptsDone < 1 &&
    (result === "still-waiting" || result === "no-registration")
  );
}

/** true = pode recarregar já na versão nova. */
export function isServiceWorkerUpdateApplied(
  result: ApplyServiceWorkerUpdateResult,
): boolean {
  return result === "activated" || result === "already-active";
}
