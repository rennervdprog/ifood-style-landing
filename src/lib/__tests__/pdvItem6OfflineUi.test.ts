/**
 * Testes ESTATICOS do item 6 do teste como operador comum (19/12/2026):
 * offline/sincronizacao e UI. A prova comportamental e o gesto no
 * aparelho; aqui travamos as correcoes para nao regredirem em silencio.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("Item 6 — offline/UI", () => {
  it("venda online nao cai na fila por timeout curto nem sem explicacao", () => {
    const checkout = read("src/pages/pdv/state/usePdvCheckout.ts");
    expect(checkout).toContain("const RPC_TIMEOUT_MS = 10_000");
    expect(checkout).toContain("Servidor demorou a responder");
    expect(checkout).toContain("Sem conexão — venda salva na fila");
    // Auth do autor sem round-trip por venda.
    expect(checkout).toContain("supabase.auth.getSession()");
    expect(checkout).not.toContain("supabase.auth.getUser()");
    // Estoque de Produtos invalidado apos a venda (item 1 19/12 21h:
    // invalidação completa via pdvFreshData, prefixos product-stock e
    // pdv-stock cobertos na lib).
    expect(checkout).toContain("invalidatePdvFreshData(queryClient)");
    const fresh = read("src/lib/pdvFreshData.ts");
    expect(fresh).toContain('"product-stock"');
    expect(fresh).toContain('"pdv-stock"');
  });

  it("toast nasce no topo, fecha sozinho e nao cobre o rodape", () => {
    const sonner = read("src/components/ui/sonner.tsx");
    expect(sonner).toContain('position={isMobile ? "top-center" : "top-right"}');
    expect(sonner).toContain("duration={3500}");
    expect(sonner).not.toContain('position="bottom-center"');
  });

  it("novo operador nasce Operador comum; gerente so no bootstrap", () => {
    const dialog = read("src/components/pdv/PdvOperatorLoginDialog.tsx");
    expect(dialog).toContain('setNewRole("operador"); setManagerPin(""); setManagerGatePurpose("open_create"); load();');
    expect(dialog).toContain('if (!all.some((o) => o.role === "gerente")) setNewRole("gerente");');
  });

  it("varejo Somente PDV sem mesas/comandas no carrinho", () => {
    const cart = read("src/pages/pdv/components/PdvCartSectionTeste.tsx");
    expect(cart).toContain("isPdvOnlyStore ? (");
    expect(cart).toContain("Venda no balcão");
    const page = read("src/pages/PdvPageTeste.tsx");
    expect(page).toContain('tab === "mesas" && store?.id && pdvAccess.source !== "pdv_only"');
  });

  it("operador visivel na venda, historico e turnos, sem quebrar a topbar", () => {
    const topbar = read("src/pages/pdv/components/PdvTopbar.tsx");
    expect(topbar).toContain("Operador: {operatorName}");
    // Regressao 19/12 (print 17:01): break-words num bloco espremido pelos
    // botoes shrink-0 rendeu o nome na vertical, letra a letra, vazando da
    // altura fixa. Nome trunca com reticencias e a topbar quebra de linha.
    expect(topbar).not.toContain("break-words");
    expect(topbar).toContain("flex-wrap sm:flex-nowrap");
    expect(topbar).toContain("min-w-[7.5rem]");
    expect(topbar).toContain("truncate sm:hidden");
    const cart = read("src/pages/pdv/components/PdvCartSectionTeste.tsx");
    // Boutique 20/12: nome/variante do item quebra em vez de truncar
    // (operador sabe a peca); nome do operador segue truncado acima.
    expect(cart).toContain("break-words");
    expect(cart).toContain("truncate min-w-0");
    // Sugestao do Renner: mobile com Fechar caixa e Sair no menu, topbar
    // livre para Online/Suprimento/Sangria/Trial; PC mantem os botoes.
    // Pedido 19/12 17:44: nome da loja e operador tambem no menu nas
    // telas menores (bloco hidden sm:block no Somente PDV), legiveis no
    // cabecalho do menu; delivery sem menu mantem o bloco truncado.
    expect(topbar).toContain('isPdvOnly ? "hidden sm:block" : ""');
    expect(topbar).toContain("whitespace-normal");
    expect(topbar).toContain("max-w-[calc(100vw-2rem)]");
    expect(topbar).toContain('className="sm:hidden"');
    expect(topbar).toContain("Fechar caixa");
    expect(topbar).toContain('isPdvOnly ? "hidden sm:flex" : "flex"');
    expect(topbar).toContain('className="hidden sm:flex flex-col');
    const historico = read("src/components/pdv/PdvHistorico.tsx");
    expect(historico).toContain("useOperatorNames");
    expect(historico).toContain("opened_by_operator_id");
    expect(historico).toContain("Operador: ${operatorName}");
  });

  it("sessao do operador consistente ao navegar, com expiracao", () => {
    const hook = read("src/hooks/usePdvOperator.ts");
    expect(hook).toContain("readStoredOperator(storeId),\n  );");
    expect(hook).toContain("pdvOperatorExpiresAt");
    expect(hook).toContain('window.addEventListener("focus", reread)');
  });

  it("banner de atencao so problema real, sem falta de foto", () => {
    const menu = read("src/pages/admin/sections/MenuBuilderReorg.tsx");
    expect(menu).toContain("{(outOfStockCount > 0 || unsectionedProducts.length > 0) && (");
    expect(menu).not.toContain("!p.image_url || !p.section_id");
    // Estoque fresco ao abrir Produtos.
    expect(menu).toContain('refetchOnMount: "always"');
    // FAB nao cobre o preco da Lista.
    expect(menu).toContain("pr-16");
  });

  it("Pix manual nomeado certo e explicado", () => {
    expect(read("src/pages/pdv/constants.ts")).toContain('label: "Pix manual"');
    expect(read("src/components/pdv/PdvRelatorios.tsx")).toContain('label: "Pix manual"');
    expect(read("src/pages/pdv/components/PdvPaymentScreenTeste.tsx"))
      .toContain("O PDV não gera QR Code nem chave Pix");
    const sql = read("supabase/migrations/20261219140000_pdv_operador_comum_itens_1_a_7.sql");
    expect(sql).toContain("'pix_manual'");
  });

  it("conferencia por cedula com 0,05 e 0,01", () => {
    const count = read("src/components/pdv/PdvDenominationCount.tsx");
    expect(count).toContain('{ value: 0.05, label: "R$ 0,05" }');
    expect(count).toContain('{ value: 0.01, label: "R$ 0,01" }');
  });

  it("textos: motivo da sangria, salvo em categoria, extrato com troco", () => {
    expect(read("src/pages/PdvPageTeste.tsx")).toContain("Selecione o motivo da sangria.");
    expect(read("src/pages/admin/components/teste/ProductSheetTeste.tsx"))
      .toContain("allSections.find((section) => section.id === targetSectionId)");
    const extrato = read("src/pages/pdv/components/PdvExtratoCaixaCard.tsx");
    expect(extrato).toContain('reforco_troco: "Troco"');
    expect(extrato).toContain("reason_category");
  });

  it("carregamento: abas pesadas fora do chunk inicial da venda", () => {
    const page = read("src/pages/PdvPageTeste.tsx");
    expect(page).toContain("const lazyTab =");
    expect(page).toContain('import("@/components/pdv/PdvRelatorios")');
    expect(page).not.toContain('import { PdvRelatorios } from "@/components/pdv/PdvRelatorios";');
    expect(page).not.toContain('import StockTab from "@/pages/admin/tabs/StockTab";');
  });
});
