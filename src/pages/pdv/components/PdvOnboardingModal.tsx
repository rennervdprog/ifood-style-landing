import { useEffect, useState } from "react";
import type { FocusEvent } from "react";
import { Loader2, ShoppingCart, Store } from "lucide-react";
import { formatBRLDisplay, parseBRLCentsInput } from "@/hooks/useBRLInput";

// Modal pós-cadastro de uma tela já vendendo (PR 4 do pacote P0).
// Não substitui o wizard: documento, termos e segmento já foram
// coletados lá. Aqui é só o essencial para cair vendendo: nome da
// loja (pré-preenchido), produto que mais vende e preço. O caixa
// abre com troco inicial R$ 0 direto, sem PIN. Boutique pula a
// semeadura de produto e vai para a grade de modelos.
// Branco + laranja sólido só em botão/selo/ícone/borda.
//
// Correção mobile (preview aprovado pelo Renner em 30/12/2026):
// folha de baixo em largura toda até 92% da altura visível, alça,
// título fixo no topo, miolo rolando com respiro final e botões
// fixos no rodapé — nunca por cima de campo. Campos empilhados em
// largura total, 52px de altura e fonte de 16px (abaixo disso o
// navegador dá zoom ao focar). Com o teclado aberto a folha
// encolhe para a área visível: o viewport do app já usa
// interactive-widget=resizes-content (dvh acompanha o teclado no
// Android) e o visualViewport capa a altura onde o dvh não
// acompanha (iOS), mantendo campo ativo e botão principal à vista.
// No PC a mesma folha vira cartão centrado.

export interface PdvOnboardingSubmit {
  storeName: string;
  productName: string | null;
  price: number | null;
}

interface Props {
  storeName: string;
  isBoutique: boolean;
  loading: boolean;
  error: string | null;
  onSubmit: (input: PdvOnboardingSubmit) => void;
  onSkip: () => void;
}

interface VisibleViewport {
  height: number;
  offsetTop: number;
}

export function PdvOnboardingModal({
  storeName,
  isBoutique,
  loading,
  error,
  onSubmit,
  onSkip,
}: Props) {
  const [name, setName] = useState(storeName);
  const [productName, setProductName] = useState("");
  const [priceDisplay, setPriceDisplay] = useState("");
  const [viewport, setViewport] = useState<VisibleViewport | null>(null);
  const price = parseBRLCentsInput(priceDisplay);

  // Área visível real (teclado aberto encolhe): acompanha resize e
  // scroll do visualViewport; sem suporte, o max-h em dvh resolve.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () =>
      setViewport({ height: vv.height, offsetTop: vv.offsetTop });
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);

  const nameValid = name.trim().length >= 3;
  const productValid =
    isBoutique || (productName.trim().length >= 2 && price > 0);
  const canSubmit = nameValid && productValid && !loading;

  const submit = () => {
    if (!canSubmit) return;
    onSubmit({
      storeName: name.trim(),
      productName: isBoutique ? null : productName.trim(),
      price: isBoutique ? null : price,
    });
  };

  // Ao focar, traz o campo para dentro do miolo rolável (o rodapé
  // é fixo no fluxo, nunca cobre o campo).
  const keepFieldVisible = (e: FocusEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    requestAnimationFrame(() => {
      el.scrollIntoView?.({ block: "nearest" });
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      style={
        viewport
          ? {
              height: viewport.height,
              transform: `translateY(${viewport.offsetTop}px)`,
            }
          : undefined
      }
      role="dialog"
      aria-modal="true"
      aria-label="Começar a vender"
    >
      <div
        data-testid="onboarding-sheet"
        className="flex max-h-[92dvh] w-full flex-col rounded-t-3xl bg-card shadow-xl sm:max-w-md sm:rounded-3xl"
        style={
          viewport
            ? { maxHeight: Math.round(viewport.height * 0.92) }
            : undefined
        }
      >
        <div className="shrink-0 px-5 pt-3 sm:pt-5">
          <div
            data-testid="onboarding-handle"
            aria-hidden="true"
            className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-border sm:hidden"
          />
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary">
              <ShoppingCart className="h-5 w-5 text-primary-foreground" />
            </div>
            <h2 className="min-w-0 text-lg font-black leading-tight">
              Começar a vender agora
            </h2>
          </div>
        </div>

        <div
          data-testid="onboarding-scroll"
          className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 pt-3"
        >
          <p className="text-sm leading-relaxed text-muted-foreground">
            {isBoutique
              ? "Sua loja já nasce com o caixa aberto, sem troco inicial. Depois é só cadastrar seus modelos com tamanho e cor na grade."
              : "Preencha o produto que mais vende e o preço dele. Sua loja já cai na frente de caixa, com o caixa aberto sem troco inicial e o item lançado."}
          </p>

          <div className="mt-4 space-y-4">
            <label className="block">
              <span className="text-xs font-black uppercase tracking-wide text-muted-foreground">
                Nome da loja
              </span>
              <span className="mt-1.5 flex h-[52px] items-center gap-2 rounded-xl border border-border px-3 focus-within:border-primary">
                <Store className="h-4 w-4 shrink-0 text-primary" />
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onFocus={keepFieldVisible}
                  maxLength={120}
                  autoComplete="organization"
                  className="h-full w-full bg-transparent text-base font-bold outline-none"
                  aria-label="Nome da loja"
                />
              </span>
            </label>

            {!isBoutique && (
              <>
                <label className="block">
                  <span className="text-xs font-black uppercase tracking-wide text-muted-foreground">
                    Produto que mais vende
                  </span>
                  <input
                    value={productName}
                    onChange={(e) => setProductName(e.target.value)}
                    onFocus={keepFieldVisible}
                    maxLength={120}
                    placeholder="Ex.: Coxinha"
                    className="mt-1.5 h-[52px] w-full rounded-xl border border-border px-3 text-base font-bold outline-none focus:border-primary"
                    aria-label="Produto que mais vende"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-black uppercase tracking-wide text-muted-foreground">
                    Preço dele
                  </span>
                  <span className="mt-1.5 flex h-[52px] items-center gap-2 rounded-xl border border-border px-3 focus-within:border-primary">
                    <span className="text-base font-black text-primary">
                      R$
                    </span>
                    <input
                      value={priceDisplay}
                      onChange={(e) => {
                        const v = parseBRLCentsInput(e.target.value);
                        setPriceDisplay(v > 0 ? formatBRLDisplay(v) : "");
                      }}
                      onFocus={keepFieldVisible}
                      inputMode="numeric"
                      placeholder="0,00"
                      className="h-full w-full bg-transparent text-base font-bold outline-none"
                      aria-label="Preço do produto"
                    />
                  </span>
                </label>
              </>
            )}
          </div>

          <p className="mt-4 text-center text-xs leading-relaxed text-muted-foreground">
            Nada aqui é obrigatório. Pulando, você abre o caixa do jeito
            de sempre e cadastra os produtos quando quiser.
          </p>
        </div>

        <div
          data-testid="onboarding-footer"
          className="shrink-0 border-t border-border bg-card px-5 pt-3"
          style={{
            paddingBottom: "calc(1rem + env(safe-area-inset-bottom))",
          }}
        >
          {error && (
            <p className="mb-3 rounded-xl border border-destructive/40 px-3 py-2 text-sm font-bold text-destructive">
              {error}
            </p>
          )}
          <button
            type="button"
            onClick={submit}
            disabled={!canSubmit}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-primary text-base font-black text-primary-foreground transition-opacity disabled:opacity-40"
          >
            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
            Começar a vender
          </button>
          <button
            type="button"
            onClick={onSkip}
            disabled={loading}
            className="mt-2 h-11 w-full rounded-2xl border border-border text-sm font-black disabled:opacity-40"
          >
            Pular por agora
          </button>
        </div>
      </div>
    </div>
  );
}
