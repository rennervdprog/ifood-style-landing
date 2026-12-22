import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  KeyRound,
  Loader2,
  Shirt,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/utils";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { pdvErrorMessage } from "@/lib/pdvError";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";
import { managerPinRequired } from "@/pages/pdv/state/pdvManagerPinActions";
import {
  applySegmentResultToStore,
  PDV_SEGMENTS,
  pdvSegmentInfo,
  resolvePdvSegment,
  segmentCategoriesRemoved,
  segmentStoreQueryKeys,
  storeCategoryLabel,
  type PdvSegment,
  type PdvStoreSegmentInput,
} from "@/pages/pdv/state/pdvSegment";

interface Props {
  storeId: string;
  /** Linha da loja (store_type/category/categories/settings). */
  store: PdvStoreSegmentInput;
  /** Caixa aberto bloqueia: troca é ato de implantação, não de turno. */
  cashOpen: boolean;
  /** Itens na venda em andamento (carrinho nunca é convertido). */
  cartItemCount: number;
  /** Vendas offline aguardando sincronização (trava só da tela). */
  outboxCount: number;
}

/**
 * Segmento da loja (Configurações do PDV) — seletor de 20/12/2026.
 *
 * Troca lanches/restaurante/pizzaria/pastelaria/varejo ⇄
 * Boutique/Roupas num ato só: a RPC `pdv_set_store_segment` muda
 * store_type + categoria principal da vitrine, limpa as secundárias
 * que religariam o segmento antigo e grava `segmento_alterado` na
 * Auditoria, tudo na mesma transação, com PIN de gerente
 * reverificado no servidor (bootstrap sem gerente: dono salva
 * direto, mesmo padrão dos outros cards). Nada é apagado nem
 * convertido: produtos, variantes, vale-crédito, histórico, trial
 * e plano ficam como estão.
 *
 * Sem fallback de UPDATE direto: store_type é coluna protegida e a
 * troca sem PIN/auditoria é exatamente o furo que este seletor
 * fecha. Enquanto a migration não é aplicada, a tela diz isso com
 * todas as letras e não troca nada.
 */
export function PdvSegmentCard({
  storeId,
  store,
  cashOpen,
  cartItemCount,
  outboxCount,
}: Props) {
  const queryClient = useQueryClient();
  // Item 7 (limpeza 20/12): o cartão pinta o resultado da RPC na
  // hora, sem esperar o refetch da loja nem reload. A prop `store`
  // vem de ["pdv-store-full", storeId] no painel; enquanto ela não
  // alcança a troca, vale a linha aplicada localmente. Quando a
  // prop alcança (mesmo segmento e categoria), o override sai.
  const [appliedStore, setAppliedStore] = useState<
    (PdvStoreSegmentInput & { id?: string }) | null
  >(null);
  const effectiveStore = appliedStore ?? store;
  const current = resolvePdvSegment(effectiveStore).segment;
  const currentInfo = pdvSegmentInfo(current);
  useEffect(() => {
    if (
      appliedStore &&
      resolvePdvSegment(store).segment ===
        resolvePdvSegment(appliedStore).segment &&
      (store.category ?? null) === (appliedStore.category ?? null)
    ) {
      setAppliedStore(null);
    }
  }, [store, appliedStore]);

  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<PdvSegment | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  // Item 6 (20/12): confirmação PERSISTENTE no cartão (toast some) —
  // segmento + categoria principal depois da troca, conferidos no banco.
  const [lastChange, setLastChange] = useState<{
    segmentLabel: string;
    categoryLabel: string;
  } | null>(null);

  // Comandas abertas: mesma query/chave da tela de mesas.
  const { data: openTabs = [] } = useQuery({
    queryKey: ["pdv-tabs-open", storeId],
    enabled: !!storeId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("pdv_tabs")
        .select("id,store_id,table_id,code,customer_name,status,opened_at,closed_at")
        .eq("store_id", storeId)
        .eq("status", "open")
        .order("opened_at", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
  });

  const blockers: string[] = [];
  if (cashOpen)
    blockers.push("Feche o caixa para trocar o segmento da loja.");
  if (cartItemCount > 0)
    blockers.push("Termine ou limpe a venda atual para trocar o segmento.");
  if (openTabs.length > 0)
    blockers.push(
      `Feche ou cancele ${openTabs.length === 1 ? "a comanda aberta" : `as ${openTabs.length} comandas abertas`} para trocar o segmento.`,
    );
  if (outboxCount > 0)
    blockers.push(
      `Sincronize ${outboxCount === 1 ? "a venda offline pendente" : `as ${outboxCount} vendas offline pendentes`} para trocar o segmento.`,
    );
  const blocked = blockers.length > 0;

  // Consequências reais da loja (só leitura), geradas ao escolher o
  // destino: produtos, variantes, vale-crédito em aberto.
  const { data: consequences, isLoading: consequencesLoading } = useQuery({
    queryKey: ["pdv-segment-consequences", storeId, target],
    enabled: open && !!target,
    queryFn: async () => {
      const [products, variants, credits] = await Promise.all([
        supabase
          .from("products")
          .select("id", { count: "exact", head: true })
          .eq("store_id", storeId),
        (supabase as any)
          .from("product_variants")
          .select("id, products!inner(store_id)", { count: "exact", head: true })
          .eq("products.store_id", storeId),
        (supabase as any)
          .from("customer_credits")
          .select("balance")
          .eq("store_id", storeId)
          .gt("balance", 0),
      ]);
      const creditRows = (credits.data as { balance: number }[] | null) || [];
      return {
        productCount: products.count ?? 0,
        variantCount: variants.count ?? 0,
        creditCount: creditRows.length,
        creditTotal: creditRows.reduce(
          (sum, r) => sum + (Number(r.balance) || 0),
          0,
        ),
      };
    },
  });

  const targetInfo = target ? pdvSegmentInfo(target) : null;
  const newPrimary = targetInfo
    ? targetInfo.primaryCategory ?? effectiveStore.category ?? null
    : null;
  const removedCategories = target
    ? segmentCategoriesRemoved(effectiveStore, target)
    : [];

  const close = () => {
    setOpen(false);
    setTarget(null);
    setUnderstood(false);
    setReason("");
  };

  const invalidate = (result: any) => {
    // Item 7 (limpeza 20/12): grava o resultado direto em TODAS as
    // caches da loja — inclusive ["pdv-store-full", storeId], que é
    // de onde este cartão lê via prop. Antes só ["pdv-store"] era
    // gravada (chave diferente, não alcança a do painel) e o resto
    // dependia do refetch: no banco lento o cartão seguia no
    // segmento antigo até recarregar a página. O estado local
    // aplicado garante a pintura imediata mesmo se alguma cache
    // tiver outro formato; as invalidações abaixo só confirmam.
    const applied = applySegmentResultToStore(
      { id: storeId, ...effectiveStore },
      storeId,
      result,
    );
    if (applied) setAppliedStore(applied);
    for (const queryKey of segmentStoreQueryKeys(storeId)) {
      queryClient.setQueriesData({ queryKey }, (old: any) =>
        applySegmentResultToStore(old, storeId, result),
      );
    }
    queryClient.invalidateQueries({ queryKey: ["pdv-store"] });
    queryClient.invalidateQueries({ queryKey: ["pdv-store-full", storeId] });
    queryClient.invalidateQueries({ queryKey: ["pdv-cardapio-store"] });
    queryClient.invalidateQueries({ queryKey: ["my-store"] });
    // Itens 2/3: catálogo, grade e estoque relêem da fonte única
    // depois da troca — sem resetar saldo nenhum (trocar segmento
    // nunca recria estoque inicial) e sem pintar modelo do
    // segmento anterior como vendável no novo.
    queryClient.invalidateQueries({ queryKey: ["pdv-products", storeId] });
    queryClient.invalidateQueries({ queryKey: ["pdv-sections", storeId] });
    queryClient.invalidateQueries({ queryKey: ["apparel-variants", storeId] });
    queryClient.invalidateQueries({ queryKey: ["apparel-products", storeId] });
    queryClient.invalidateQueries({ queryKey: ["apparel-variant-product-ids", storeId] });
    queryClient.invalidateQueries({ queryKey: ["stock-variants", storeId] });
    queryClient.invalidateQueries({ queryKey: ["pdv-stock", storeId] });
    // Cache local da loja: atualiza em vez de deixar o segmento
    // antigo reaparecer no próximo carregamento.
    try {
      const raw = localStorage.getItem("pdv_store_v1");
      if (raw) {
        const cached = JSON.parse(raw);
        if (cached?.id === storeId) {
          localStorage.setItem(
            "pdv_store_v1",
            JSON.stringify({
              ...cached,
              store_type: result?.store_type ?? cached.store_type,
              category: result?.category ?? cached.category,
              categories: result?.categories ?? cached.categories,
              settings: {
                ...(cached.settings || {}),
                pdv_segment: result?.segment ?? cached.settings?.pdv_segment,
              },
            }),
          );
        }
      }
    } catch {
      /* cache é só atalho; a query invalidada busca o fresco */
    }
  };

  // Item 6: "Salvando" sem confirmação — a RPC não tinha timeout e,
  // no banco lento, a tela ficava girando sem dizer se trocou. Agora:
  // timeout de 20s, conferência da linha da loja no banco (a troca é
  // atômica: ou está gravada inteira, categoria incluída, ou não
  // está) e confirmação persistente no cartão.
  const SEGMENT_SAVE_TIMEOUT_MS = 20_000;

  const verifyApplied = async (): Promise<any | null> => {
    try {
      const { data } = await supabase
        .from("stores")
        .select("id, store_type, category, categories, settings")
        .eq("id", storeId)
        .maybeSingle();
      if (!data) return null;
      return resolvePdvSegment(data as any).segment === target
        ? {
            segment: target,
            store_type: (data as any).store_type,
            category: (data as any).category,
            categories: (data as any).categories,
          }
        : null;
    } catch {
      return null;
    }
  };

  const confirmApplied = (result: any) => {
    if (!target) return;
    invalidate(result);
    setLastChange({
      segmentLabel: pdvSegmentInfo(target).label,
      categoryLabel: storeCategoryLabel(
        result?.category ?? effectiveStore.category,
      ),
    });
    toast.success(
      `Segmento alterado para ${pdvSegmentInfo(target).label} · categoria principal ${storeCategoryLabel(result?.category ?? effectiveStore.category)}.`,
    );
    close();
  };

  const save = async (managerPin?: string) => {
    if (!target || saving) return;
    setSaving(true);
    try {
      const rpcPromise = supabase.rpc(
        "pdv_set_store_segment" as any,
        {
          _store_id: storeId,
          _segment: target,
          _manager_pin: managerPin ?? null,
          _reason: reason.trim() || null,
        } as any,
      );
      const timeout = new Promise<{ data: null; error: Error }>((resolve) =>
        setTimeout(
          () => resolve({ data: null, error: new Error("segment_save_timeout") }),
          SEGMENT_SAVE_TIMEOUT_MS,
        ),
      );
      const { data, error } = (await Promise.race([rpcPromise, timeout])) as any;
      if (error) {
        if (String(error.message || error) === "segment_save_timeout") {
          // Não afirma nem nega: confere no banco se a troca entrou.
          const applied = await verifyApplied();
          if (applied) {
            confirmApplied(applied);
            return;
          }
          toast.error(
            "O banco demorou para responder e a troca NÃO foi confirmada. Confira o segmento atual acima antes de tentar de novo — nada foi trocado pela metade.",
          );
          return;
        }
        if (isMissingRpcError(error)) {
          toast.error(
            "A troca de segmento ainda aguarda a atualização do banco. Nada foi alterado — tente de novo depois que ela entrar.",
          );
          return;
        }
        throw error;
      }
      confirmApplied(data);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao trocar o segmento da loja"));
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmClick = async () => {
    if (!target || !understood || blocked) return;
    // Aba do gerente: interruptor desligado troca sem PIN.
    if (!managerPinRequired((store as any)?.settings, "trocar_segmento")) {
      void save();
      return;
    }
    // Mesmo bootstrap dos outros cards: com gerente cadastrado, PIN
    // fresco antes de gravar; sem gerente, o dono salva direto.
    // Falha ao listar = não salva (fail-closed).
    try {
      const { data, error } = await supabase.rpc("pdv_list_operators" as any, {
        _store_id: storeId,
      } as any);
      if (error) throw error;
      const hasManager = ((data as any[]) || []).some(
        (o: any) => o?.active && o?.role === "gerente",
      );
      if (hasManager) {
        setGateOpen(true);
        return;
      }
    } catch {
      toast.error("Não foi possível confirmar os gerentes da loja. Tente de novo.");
      return;
    }
    void save();
  };

  return (
    <div className="mb-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center gap-2">
        <Shirt className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-black">Segmento da loja</h3>
      </div>

      <p className="mt-2 rounded-xl bg-muted/50 px-3 py-2 text-xs font-bold leading-relaxed text-foreground">
        Segmento atual: {currentInfo.label} — {currentInfo.description}
        <span className="block font-semibold text-muted-foreground">
          Categoria principal da vitrine: {storeCategoryLabel(effectiveStore.category)}
        </span>
      </p>
      {lastChange && (
        <p className="mt-2 flex items-start gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3 py-2 text-xs font-bold leading-relaxed text-foreground">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
          Troca confirmada: segmento {lastChange.segmentLabel} · categoria
          principal {lastChange.categoryLabel}. Produtos do segmento
          anterior continuam guardados.
        </p>
      )}
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
        {current === "boutique"
          ? "O segmento define a cara da tela de venda — grade de modelos com tamanho e cor, troca, vale-crédito e etiqueta — e a categoria principal da vitrine. Trocar não apaga produto, não muda histórico, trial nem mensalidade — e pede o caixa fechado e o PIN do gerente."
          : "O segmento define a cara da tela de venda (grade de modelos da boutique, combos, prato do dia, Monte a Pizza/Pastel ou a grade comum do varejo) e a categoria principal da vitrine. Trocar não apaga produto, não muda histórico, trial nem mensalidade — e pede o caixa fechado e o PIN do gerente."}
      </p>

      {blocked && (
        <div className="mt-3 space-y-1.5">
          {blockers.map((b) => (
            <p
              key={b}
              className="flex items-start gap-1.5 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-bold leading-relaxed text-foreground"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
              {b}
            </p>
          ))}
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={blocked}
        className="mt-3 flex h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-primary text-sm font-black text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
      >
        <ArrowRight className="h-4 w-4" />
        Trocar segmento
      </button>

      {open && (
        <div className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md max-h-[92dvh] overflow-y-auto bg-card rounded-3xl border border-border shadow-2xl">
            <div className="h-12 border-b border-border flex items-center justify-between px-4 sticky top-0 bg-card">
              <p className="text-sm font-black">
                {target ? `Trocar para ${targetInfo?.label}` : "Trocar segmento"}
              </p>
              <button
                onClick={close}
                className="p-1 rounded hover:bg-muted"
                aria-label="Fechar"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              {!target && (
                <>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Hoje a loja está em{" "}
                    <strong className="text-foreground">{currentInfo.label}</strong>.
                    Escolha o segmento novo — na próxima tela você vê o que
                    muda antes de confirmar com o PIN do gerente.
                  </p>
                  {PDV_SEGMENTS.filter((s) => s.segment !== current).map((s) => (
                    <button
                      key={s.segment}
                      type="button"
                      onClick={() => {
                        setTarget(s.segment);
                        setUnderstood(false);
                      }}
                      className="w-full rounded-2xl border border-border bg-card px-3 py-3 text-left transition-colors hover:border-primary active:scale-[0.99]"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-sm font-black">{s.label}</span>
                        <ArrowRight className="h-4 w-4 shrink-0 text-primary" />
                      </span>
                      {current !== "boutique" && (
                        <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                          {s.description}
                        </span>
                      )}
                    </button>
                  ))}
                </>
              )}

              {target && targetInfo && (
                <>
                  {consequencesLoading || !consequences ? (
                    <p className="flex items-center gap-2 text-xs font-bold text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin text-primary" />
                      Conferindo produtos, variantes e vale-crédito da loja…
                    </p>
                  ) : (
                    <div className="space-y-1.5 text-xs leading-relaxed text-foreground">
                      <p className="rounded-xl bg-muted/50 px-3 py-2">
                        Você tem{" "}
                        <strong>
                          {consequences.productCount}{" "}
                          {consequences.productCount === 1
                            ? "produto cadastrado"
                            : "produtos cadastrados"}
                        </strong>
                        {consequences.variantCount > 0 && (
                          <>
                            {" "}e{" "}
                            <strong>
                              {consequences.variantCount}{" "}
                              {consequences.variantCount === 1
                                ? "variante"
                                : "variantes"}{" "}
                              de tamanho/cor
                            </strong>
                          </>
                        )}
                        . Nada é apagado nem convertido — produto do
                        segmento antigo continua guardado e reaparece se
                        você voltar.{" "}
                        {target === "boutique"
                          ? "Roupa precisa de tamanho e cor cadastrados para vender na grade de modelos."
                          : "Cadastre os produtos do segmento novo do jeito que ele vende."}
                      </p>
                      {consequences.creditCount > 0 && (
                        <p className="rounded-xl bg-muted/50 px-3 py-2">
                          <strong>
                            {consequences.creditCount}{" "}
                            {consequences.creditCount === 1
                              ? "vale-crédito"
                              : "vales-crédito"}{" "}
                            em aberto ({formatBRL(consequences.creditTotal)})
                          </strong>{" "}
                          continuam valendo e guardados.{" "}
                          {target !== "boutique"
                            ? "O resgate acontece na boutique — fora dela o valor fica reservado para quando voltar."
                            : "O resgate continua na tela de venda da boutique."}
                        </p>
                      )}
                      <p className="rounded-xl bg-muted/50 px-3 py-2">
                        Na vitrine, a categoria principal{" "}
                        {newPrimary && newPrimary !== effectiveStore.category ? (
                          <>
                            muda de{" "}
                            <strong>{storeCategoryLabel(effectiveStore.category)}</strong>{" "}
                            para <strong>{storeCategoryLabel(newPrimary)}</strong>{" "}
                            — a loja passa a aparecer nesse filtro do app.
                          </>
                        ) : (
                          <>
                            continua{" "}
                            <strong>{storeCategoryLabel(effectiveStore.category)}</strong>{" "}
                            (o varejo não reescreve a vitrine; no
                            formulário de produtos do PDV, produto novo
                            nasce em <strong>Mercado</strong> e nenhum
                            campo de outro segmento aparece).
                          </>
                        )}
                        {removedCategories.length > 0 && (
                          <>
                            {" "}Saem das categorias:{" "}
                            <strong>
                              {removedCategories
                                .map((c) => storeCategoryLabel(c))
                                .join(", ")}
                            </strong>{" "}
                            (senão o segmento antigo religava por baixo).
                          </>
                        )}
                      </p>
                      <p className="rounded-xl bg-muted/50 px-3 py-2">
                        Histórico, relatórios, trial e mensalidade não
                        mudam. A troca fica registrada na Auditoria.
                      </p>
                    </div>
                  )}

                  {blocked && (
                    <div className="space-y-1.5">
                      {blockers.map((b) => (
                        <p
                          key={b}
                          className="flex items-start gap-1.5 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-bold leading-relaxed text-foreground"
                        >
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                          {b}
                        </p>
                      ))}
                    </div>
                  )}

                  <label className="flex items-start gap-2 rounded-2xl border border-border px-3 py-3 text-xs font-bold leading-relaxed text-foreground">
                    <input
                      type="checkbox"
                      checked={understood}
                      onChange={(e) => setUnderstood(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                    />
                    Entendi que preciso cadastrar os produtos do novo
                    segmento e que os atuais ficam guardados, sem conversão.
                  </label>

                  <label className="block text-xs font-bold text-muted-foreground">
                    Motivo da troca (opcional, vai para a Auditoria)
                    <input
                      type="text"
                      value={reason}
                      onChange={(e) => setReason(e.target.value.slice(0, 200))}
                      placeholder="Ex.: loja virou boutique de lingerie"
                      className="mt-1.5 w-full rounded-xl border border-border/50 bg-muted/40 px-3 py-3 text-sm font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                    />
                  </label>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setTarget(null);
                        setUnderstood(false);
                      }}
                      className="h-11 flex-1 rounded-xl border border-border bg-card text-sm font-black text-foreground transition-colors hover:bg-muted/50"
                    >
                      Voltar
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmClick}
                      disabled={!understood || blocked || saving}
                      className="flex h-11 flex-[2] items-center justify-center gap-1.5 rounded-xl bg-primary text-sm font-black text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
                    >
                      {saving ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Salvando e conferindo…
                        </>
                      ) : (
                        <>
                          <KeyRound className="h-4 w-4" />
                          Confirmar com PIN do gerente
                        </>
                      )}
                    </button>
                  </div>
                  <p className="flex items-center gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                    Se a loja ainda não tiver gerente cadastrado, quem está na
                    conta da loja confirma direto.
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {gateOpen && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          requiredRole="gerente"
          title="Gerente: trocar segmento da loja"
          onClose={() => setGateOpen(false)}
          onLogin={(_mgr, pin) => {
            setGateOpen(false);
            if (pin) void save(pin);
          }}
        />
      )}
    </div>
  );
}
