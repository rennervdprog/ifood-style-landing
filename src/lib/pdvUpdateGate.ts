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
 * itens. Sem estado publicado (PDV ainda montando ou fora dele), não há
 * venda montada para interromper — mostra.
 */
export function shouldHoldUpdateToast(
  pathname: string,
  state: PdvSaleState | null = currentState,
): boolean {
  if (PDV_ROUTE.test(pathname)) {
    return !!state && state.cashOpen && state.cartItemCount > 0;
  }
  return OTHER_CRITICAL_ROUTES.some((re) => re.test(pathname));
}
