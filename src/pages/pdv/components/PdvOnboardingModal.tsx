import { useState } from "react";
import { Loader2, ShoppingCart, Store } from "lucide-react";
import { formatBRLDisplay, parseBRLCentsInput } from "@/hooks/useBRLInput";

// Modal pós-cadastro de uma tela já vendendo (PR 4 do pacote P0).
// Não substitui o wizard: documento, termos e segmento já foram
// coletados lá. Aqui é só o essencial para cair vendendo: nome da
// loja (pré-preenchido), produto que mais vende e preço. O caixa
// abre com troco inicial R$ 0 direto, sem PIN. Boutique pula a
// semeadura de produto e vai para a grade de modelos.
// Branco + laranja sólido só em botão/selo/ícone/borda.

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
  const price = parseBRLCentsInput(priceDisplay);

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

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Começar a vender"
    >
      <div className="w-full max-w-sm rounded-3xl bg-card p-5 shadow-xl">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary">
          <ShoppingCart className="h-6 w-6 text-primary-foreground" />
        </div>
        <h2 className="mt-3 text-lg font-black leading-tight">
          Começar a vender agora
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
          {isBoutique
            ? "Sua loja já nasce com o caixa aberto, sem troco inicial. Depois é só cadastrar seus modelos com tamanho e cor na grade."
            : "Preencha o produto que mais vende e o preço dele. Sua loja já cai na frente de caixa, com o caixa aberto sem troco inicial e o item lançado."}
        </p>

        <label className="mt-4 block">
          <span className="text-xs font-black uppercase tracking-wide text-muted-foreground">
            Nome da loja
          </span>
          <span className="mt-1 flex items-center gap-2 rounded-xl border border-border px-3">
            <Store className="h-4 w-4 shrink-0 text-primary" />
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
              autoComplete="organization"
              className="h-11 w-full bg-transparent text-sm font-bold outline-none"
              aria-label="Nome da loja"
            />
          </span>
        </label>

        {!isBoutique && (
          <>
            <label className="mt-3 block">
              <span className="text-xs font-black uppercase tracking-wide text-muted-foreground">
                Produto que mais vende
              </span>
              <input
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                maxLength={120}
                placeholder="Ex.: Coxinha"
                className="mt-1 h-11 w-full rounded-xl border border-border px-3 text-sm font-bold outline-none focus:border-primary"
                aria-label="Produto que mais vende"
              />
            </label>
            <label className="mt-3 block">
              <span className="text-xs font-black uppercase tracking-wide text-muted-foreground">
                Preço dele
              </span>
              <span className="mt-1 flex items-center gap-2 rounded-xl border border-border px-3 focus-within:border-primary">
                <span className="text-sm font-black text-primary">R$</span>
                <input
                  value={priceDisplay}
                  onChange={(e) => {
                    const v = parseBRLCentsInput(e.target.value);
                    setPriceDisplay(v > 0 ? formatBRLDisplay(v) : "");
                  }}
                  inputMode="numeric"
                  placeholder="0,00"
                  className="h-11 w-full bg-transparent text-sm font-bold outline-none"
                  aria-label="Preço do produto"
                />
              </span>
            </label>
          </>
        )}

        {error && (
          <p className="mt-3 rounded-xl border border-destructive/40 px-3 py-2 text-sm font-bold text-destructive">
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={submit}
          disabled={!canSubmit}
          className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-primary text-sm font-black text-primary-foreground transition-opacity disabled:opacity-40"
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
        <p className="mt-3 text-center text-xs leading-relaxed text-muted-foreground">
          Nada aqui é obrigatório. Pulando, você abre o caixa do jeito
          de sempre e cadastra os produtos quando quiser.
        </p>
      </div>
    </div>
  );
}
