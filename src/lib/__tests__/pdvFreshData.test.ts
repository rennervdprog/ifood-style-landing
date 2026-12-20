/**
 * Item 1 (teste do operador 19/12/2026) — dado velho na primeira
 * pintura: Relatórios/Financeiro/Estoque abriam com a linha de base
 * antiga e o Financeiro dizia "Caixa fechado" com o caixa aberto.
 *
 * A causa não era falta de invalidação sozinha: com dado em cache o
 * React Query pinta o valor antigo (isLoading=false) enquanto o
 * refetch roda. Estes testes travam a regra: antes do primeiro fetch
 * da abertura terminar, skeleton; depois, refetch só com aviso.
 */
import { describe, it, expect, vi } from "vitest";
import {
  PDV_FRESH_QUERY_OPTIONS,
  PDV_FRESH_QUERY_PREFIXES,
  invalidatePdvFreshData,
  pdvFreshGate,
  pdvFreshGateAll,
} from "@/lib/pdvFreshData";

describe("pdvFreshGate — primeira pintura nunca é dado velho", () => {
  it("cache de antes da venda/abertura (isLoading=false) vira skeleton", () => {
    // Era exatamente este estado que pintava "Caixa fechado": dado em
    // cache, sem loading, refetch em andamento.
    const gate = pdvFreshGate({
      data: { open: false },
      isLoading: false,
      isFetching: true,
      isFetchedAfterMount: false,
      fetchStatus: "fetching",
    });
    expect(gate.showSkeleton).toBe(true);
    expect(gate.showUpdating).toBe(false);
  });

  it("primeira abertura sem cache também é skeleton", () => {
    const gate = pdvFreshGate({
      data: undefined,
      isLoading: true,
      isFetching: true,
      isFetchedAfterMount: false,
      fetchStatus: "fetching",
    });
    expect(gate.showSkeleton).toBe(true);
  });

  it("dado confirmado nesta abertura pinta; refetch posterior só avisa", () => {
    expect(
      pdvFreshGate({
        data: { open: true },
        isFetching: false,
        isFetchedAfterMount: true,
        fetchStatus: "idle",
      }),
    ).toEqual({ showSkeleton: false, showUpdating: false });
    expect(
      pdvFreshGate({
        data: { open: true },
        isFetching: true,
        isFetchedAfterMount: true,
        fetchStatus: "fetching",
      }),
    ).toEqual({ showSkeleton: false, showUpdating: true });
  });

  it("erro sem dado não vira skeleton eterno (a tela mostra o erro)", () => {
    const gate = pdvFreshGate({
      data: undefined,
      isError: true,
      isFetching: false,
      isFetchedAfterMount: true,
      fetchStatus: "idle",
    });
    expect(gate.showSkeleton).toBe(false);
  });

  it("query desligada (comparativo no drill-down) não trava a tela", () => {
    const gate = pdvFreshGate({
      data: undefined,
      isFetching: false,
      isFetchedAfterMount: false,
      fetchStatus: "idle",
    });
    expect(gate).toEqual({ showSkeleton: false, showUpdating: false });
  });

  it("tela com várias queries espera todas confirmarem", () => {
    const fresh = {
      data: [],
      isFetching: false,
      isFetchedAfterMount: true,
      fetchStatus: "idle",
    };
    const stale = {
      data: [],
      isFetching: true,
      isFetchedAfterMount: false,
      fetchStatus: "fetching",
    };
    expect(pdvFreshGateAll([fresh, stale]).showSkeleton).toBe(true);
    expect(pdvFreshGateAll([fresh, fresh]).showSkeleton).toBe(false);
  });
});

describe("opções e invalidação do dado fresco", () => {
  it("abrir a tela sempre busca de novo (sem janela de cache válido)", () => {
    expect(PDV_FRESH_QUERY_OPTIONS.staleTime).toBe(0);
    expect(PDV_FRESH_QUERY_OPTIONS.refetchOnMount).toBe("always");
  });

  it("invalidação cobre Financeiro, Relatórios, caixa e Estoque inteiros", () => {
    // Chaves que ficavam de fora da invalidação pós-venda e só
    // corrigiam segundos depois (valor médio, extrato, lucro,
    // operadores, insumos, estoque baixo).
    for (const prefix of [
      "pdv-financeiro-gaveta",
      "pdv-financeiro-fluxo-mes",
      "pdv-financeiro-lucro-mes",
      "pdv-financeiro-recebido-mes",
      "pdv-financeiro-ticket-mes",
      "pdv-financeiro-extrato-mes",
      "pdv-relatorio-orders",
      "pdv-relatorio-movements",
      "pdv-relatorio-operators",
      "pdv-relatorio-prev",
      "pdv-relatorio-custos",
      "pdv-session",
      "pdv-session-mov",
      "stock-list",
      "stock-insumos",
      "stock-costs",
      "low-stock",
    ]) {
      expect(PDV_FRESH_QUERY_PREFIXES).toContain(prefix);
    }
  });

  it("invalidatePdvFreshData invalida cada prefixo uma vez", () => {
    const invalidateQueries = vi.fn();
    invalidatePdvFreshData({ invalidateQueries });
    expect(invalidateQueries).toHaveBeenCalledTimes(
      PDV_FRESH_QUERY_PREFIXES.length,
    );
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["pdv-financeiro-gaveta"],
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["stock-list"],
    });
  });
});
