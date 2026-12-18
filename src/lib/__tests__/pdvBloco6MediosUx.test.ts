/**
 * Testes ESTÁTICOS do Bloco 6 do pacote E2E PDV (18/12/2026) — médios
 * e UX: M6 formas de pagamento fechadas + fiado com cliente; M7
 * cancelar pós-fechamento ajusta a diferença; M8 remover item só de
 * comanda aberta; M10 operadores; M1 sangria até o saldo da gaveta;
 * erros em português; textos de gravidade média.
 *
 * A prova comportamental é o gesto real na Loja Demonstração com
 * rollback (relatório da entrega); aqui travamos migration e front
 * para a correção não regredir em silêncio.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION = "20261218180000_pdv_bloco6_medios_ux.sql";
const sql = readFileSync(
  join(process.cwd(), "supabase", "migrations", MIGRATION),
  "utf8",
);
const sqlCode = sql
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n")
  .toLowerCase();

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("Bloco 6 — médios e UX (banco)", () => {
  it("M6: lista fechada normalizada nos três caminhos de venda", () => {
    expect(sqlCode).toContain("function public.pdv_normalize_payment_method");
    for (const fn of ["pdv_finalize_sale", "pdv_close_tab", "pdv_create_manual_order"]) {
      expect(sqlCode).toContain(`create or replace function public.${fn}`);
    }
    expect(sqlCode).toContain("invalid_payment_method");
    expect(sqlCode).toContain("fiado_requires_customer");
    // Principal derivado dos pagamentos (maior parcela), não declarado.
    expect(sqlCode).toContain("v_primary_amount");
    expect(sqlCode).toContain("_primary_amount");
    // Helpers internos sem EXECUTE público.
    expect(sqlCode).toContain("revoke all on function public.pdv_normalize_payment_method");
    expect(sqlCode).toContain("revoke all on function public.pdv_drawer_balance");
  });

  it("M7: cancelar após fechamento ajusta a diferença pela parte em dinheiro", () => {
    expect(sqlCode).toContain("create or replace function public.pdv_cancel_sale");
    expect(sqlCode).toContain("closing_difference = coalesce(closing_difference, 0) + _cash_amount");
    expect(sqlCode).toContain("'session_closed', true");
  });

  it("M8: remover item só de comanda aberta", () => {
    expect(sqlCode).toContain("create or replace function public.pdv_remove_tab_item");
    expect(sqlCode).toContain("tab_not_open: a comanda já foi fechada");
  });

  it("M10: PIN único, último gerente, id inexistente sem sucesso silencioso", () => {
    expect(sqlCode).toContain("function public.pdv_assert_operator_pin_unique");
    expect(sqlCode).toContain("pin_already_in_use");
    expect(sqlCode).toContain("operator_not_found");
    expect(sqlCode).toContain("create or replace function public.pdv_set_operator_active");
    expect(sqlCode).toContain("last_manager: cadastre outro gerente");
    // Overload de 4 args (ambíguo/inalcançável) derrubado.
    expect(sqlCode).toContain(
      "drop function if exists public.pdv_upsert_operator(uuid, uuid, text, text)",
    );
  });

  it("M1: sangria até o saldo da gaveta e operador válido", () => {
    expect(sqlCode).toContain("insufficient_drawer_balance");
    expect(sqlCode).toContain("pdv_drawer_balance(v_session_id, v_store_id)");
    expect(sqlCode).toContain("invalid_operator: operador não pertence a esta loja");
  });

  it("baixos: replay pós-fechamento, centavo, fracionado, resumo, estoque", () => {
    // Idempotência antes da checagem de sessão aberta no finalize.
    const fin = sqlCode.slice(sqlCode.indexOf("function public.pdv_finalize_sale"));
    expect(fin.indexOf("client_uuid_conflict")).toBeLessThan(
      fin.indexOf("sessão de pdv não está aberta"),
    );
    expect(sqlCode).toContain("round(v_payments_sum, 2) <> round(v_total, 2)");
    expect(sqlCode).toContain("quantidade fracionada só em produto vendido por peso");
    expect(sqlCode).toContain("invalid_closing_method");
    expect(sqlCode).toContain("'expected_cash'");
    expect(sqlCode).toContain("'sangria_total'");
    // stock_adjust zera (adjust 0) e recusa saída acima do saldo.
    expect(sqlCode).toContain("insufficient_stock: saída maior que o estoque atual");
    expect(sqlCode).toContain("v_mov_qty");
  });
});

describe("Bloco 6 — erros em português no PDV", () => {
  it("caminhos do PDV não jogam e.message cru no toast", () => {
    const files = [
      "src/pages/pdv/state/usePdvCheckout.ts",
      "src/pages/pdv/state/usePdvSession.ts",
      "src/pages/pdv/components/PdvMesasView.tsx",
      "src/pages/pdv/components/PdvOperatorsManager.tsx",
      "src/pages/pdv/components/PdvAberturaScreen.tsx",
      "src/components/pdv/PdvCancelSaleDialog.tsx",
      "src/components/pdv/PdvDeliveryManualDialog.tsx",
      "src/components/pdv/PdvOperatorLoginDialog.tsx",
      "src/pages/admin/tabs/StockTab.tsx",
    ];
    for (const f of files) {
      const src = read(f);
      expect(src, f).toContain("pdvErrorMessage");
      expect(src, f).not.toMatch(/toast\.error\([^)]*\.message/);
    }
  });
});

describe("Bloco 6 — textos de gravidade média", () => {
  it("tutoriais: GMV 60 dias abaixo de R$ 5.000 e R$ 0,99 configurável", () => {
    const t = read("src/components/TutoriaisPanel.tsx");
    expect(t).not.toContain("fatura até R$ 5.000");
    expect(t).toContain("abaixo de R$ 5.000");
    expect(t).toContain("por padrão o cliente paga R$ 0,99");
  });

  it("trial expirado: mesmo dia do mês e valor formatado", () => {
    const t = read("src/components/TrialExpiredGuard.tsx");
    expect(t).not.toContain("a cada 30 dias");
    expect(t).toContain("mesmo dia do mês");
    expect(t).toContain("{formatBRL(storePlan.monthlyFee)}");
  });

  it("comparativo: GMV com aceite e upsell com total", () => {
    const t = read("src/components/PlansComparisonTable.tsx");
    expect(t).not.toContain("permanecer até R$ 5.000");
    expect(t).toContain("aceite da loja");
    expect(t).toContain("total R$ 138,90");
    expect(t).not.toContain("Motoboy integrado");
  });

  it("/links, /download, blog, suporte sem promessa errada", () => {
    expect(read("src/pages/LinksPage.tsx")).not.toContain("Delivery rápido em Itatinga");
    expect(read("src/pages/DownloadApp.tsx")).not.toContain("Feito em Araruama");
    const blog = read("src/pages/blog/BlogPost.tsx");
    expect(blog).not.toContain("comissão mais baixa");
    expect(blog).not.toContain("na ItaSuper em 2 minutos");
    expect(read("src/pages/PerfilPage.tsx")).not.toContain("resposta em minutos");
  });

  it("estatísticas sem fonte viram exemplo; nada de tudo liberado/dia 7", () => {
    const landing = read("src/pages/PdvLandingPage.tsx");
    expect(landing).not.toContain("42%");
    expect(landing).not.toContain("perdas médias no varejo são de 1,5%");
    expect(landing).not.toContain("configura tudo com você");
    for (const f of [
      "src/pages/PdvLandingPage.tsx",
      "src/pages/PdvHomePage.tsx",
      "src/pages/CadastroLojista.tsx",
      "src/pages/PlanosPage.tsx",
    ]) {
      expect(read(f), f).not.toContain("tudo liberado");
    }
    expect(read("src/pages/CadastroLojista.tsx")).not.toContain(">Dia 7<");
  });

  it("llms-full e sitemap coerentes com o PDV", () => {
    const llms = read("public/llms-full.txt");
    expect(llms).not.toContain("exige 18+ e CNPJ ou MEI");
    expect(llms).toContain("CPF ou CNPJ");
    const sitemap = read("public/sitemap.xml");
    expect(sitemap).toContain("https://www.itasuper.com.br/pdv</loc>");
    expect(sitemap).not.toContain("itasuper.com.br/cliente</loc>");
    expect(sitemap).not.toContain("itasuper.com.br/portal-parceiro</loc>");
    // O sitemap servido é gerado no build: o gerador é a fonte.
    const generator = read("scripts/generate-sitemap.mjs");
    expect(generator).toContain('"/pdv"');
    expect(generator).not.toContain('"/cliente"');
    expect(generator).not.toContain('"/portal-parceiro"');
  });

  it("âmbar fora dos pontos nomeados e bot/lembrete sem promessa", () => {
    expect(read("src/pages/pdv/components/PdvCartSection.tsx")).not.toContain("bg-amber-500");
    expect(read("src/components/plans/VipBadge.tsx")).not.toContain("amber");
    const bot = read("supabase/functions/whatsapp-bot-handler/index.ts");
    expect(bot).not.toContain("Plataforma: grátis");
    const billing = read("supabase/functions/billing-reminders/index.ts");
    expect(billing).toContain("acerto_d_minus_3");
    expect(billing).toContain('plan_type === "pdv_only"');
  });

  it("rótulos fiado/cortesia no histórico", () => {
    const labels = read("src/lib/orderLabels.ts");
    expect(labels).toContain('fiado: "Fiado"');
    expect(labels).toContain('cortesia: "Cortesia"');
  });
});
