import { useEffect, useMemo, useState } from "react";
import { Scale, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { formatBRL } from "@/lib/utils";
import { useBRLInput } from "@/hooks/useBRLInput";
import type { Product } from "@/pages/pdv/types";
import { formatKg, stockAvailableKg, type StockLike } from "@/lib/pdvPesoEstoque";

interface Props {
  product: Product | null;
  open: boolean;
  /** Estoque do produto (product_stock) — saldo mostrado em kg e teto da pesagem. */
  stock?: StockLike | null;
  onClose: () => void;
  onAdd: (
    product: Product,
    addons: any[],
    observations: string,
    quantity: number,
    totalUnitPrice: number,
    metadata?: Record<string, any>,
  ) => void;
}

/**
 * Modal para venda por peso (PDV).
 * Dois modos: "Por peso (g)" — entrada manual em gramas, total proporcional
 * ao preço por kg; "Por valor (R$)" — a operadora digita o valor direto e as
 * gramas são derivadas dele (o total cobrado é exatamente o valor digitado).
 */
export const PdvWeightDialog = ({ product, open, stock, onClose, onAdd }: Props) => {
  const [mode, setMode] = useState<"weight" | "value">("weight");
  const [grams, setGrams] = useState("");
  const {
    display: amountDisplay,
    value: amountValue,
    onChange: amountOnChange,
    reset: amountReset,
  } = useBRLInput(0);
  const [reading, setReading] = useState(false);
  const [scaleSupported, setScaleSupported] = useState(false);

  useEffect(() => {
    if (!open) return;
    // Feature-flag lida do settings da loja injetado em window (opt-in).
    // Se o navegador não suportar Web Serial, esconde o botão de leitura.
    let cancelled = false;
    (async () => {
      try {
        const flag = (window as any).__pdvScaleEnabled === true;
        if (!flag) return;
        const { isScaleSupported } = await import("@/lib/toledoScale");
        if (!cancelled) setScaleSupported(isScaleSupported());
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [open]);

  useEffect(() => {
    if (open) {
      setGrams("");
      setMode("weight");
      amountReset(0);
    }
  }, [open, product?.id, amountReset]);

  const handleReadScale = async () => {
    setReading(true);
    try {
      const { readScaleGrams } = await import("@/lib/toledoScale");
      const g = await readScaleGrams();
      if (g == null) { toast.error("Balança não respondeu. Verifique a conexão."); return; }
      setGrams(String(g));
      toast.success(`Peso lido: ${g} g`);
    } finally { setReading(false); }
  };

  const pricePerKg = useMemo(
    () => Number(product?.price_per_kg ?? product?.price ?? 0) || 0,
    [product],
  );
  const gramsNum = Number((grams || "").replace(/[^0-9]/g, "")) || 0;
  const total = useMemo(
    () => Math.round(((gramsNum / 1000) * pricePerKg) * 100) / 100,
    [gramsNum, pricePerKg],
  );
  // Modo "Por valor": gramas derivadas do valor digitado. O total da linha é o
  // valor digitado — nunca recalculado a partir das gramas arredondadas.
  const derivedGrams = useMemo(
    () => (pricePerKg > 0 && amountValue > 0 ? Math.round((amountValue / pricePerKg) * 1000) : 0),
    [amountValue, pricePerKg],
  );
  const effectiveGrams = mode === "value" ? derivedGrams : gramsNum;
  const finalTotal = mode === "value" ? amountValue : total;

  if (!open || !product) return null;

  // Item 3 (19/12): saldo em kg na tela e pesagem acima do estoque
  // bloqueia aqui, com mensagem clara (o checkout/finalize conferem
  // de novo somando as pesagens já no carrinho).
  const availableKg = stockAvailableKg(stock);
  const overStock =
    availableKg !== null && effectiveGrams > 0 && effectiveGrams / 1000 > availableKg + 1e-9;
  const canAdd = !overStock && (mode === "value"
    ? amountValue > 0 && pricePerKg > 0 && derivedGrams > 0
    : gramsNum > 0 && total > 0);
  const per100g = pricePerKg / 10;

  const handleAdd = () => {
    if (!canAdd) return;
    onAdd(
      product,
      [],
      `${effectiveGrams} g`,
      1,
      finalTotal,
      { weight_grams: effectiveGrams, price_per_kg: pricePerKg, weight_unit: "kg" },
    );
    onClose();
  };

  const presets = [100, 200, 250, 500, 750, 1000];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
      <div className="bg-card rounded-2xl border border-border w-full max-w-sm p-5 space-y-4 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
            <Scale className="h-5 w-5 text-primary" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="font-black text-base truncate">{product.name}</h3>
            <p className="text-xs text-muted-foreground">
              {formatBRL(pricePerKg)} / kg ·{" "}
              <span className="text-foreground/70">{formatBRL(per100g)} a cada 100 g</span>
              {availableKg !== null && (
                <span className="block font-bold text-foreground/80">
                  Estoque: {formatKg(availableKg)}
                </span>
              )}
            </p>
          </div>
        </div>

        {/* Seletor de modo: por peso ou por valor */}
        <div className="flex rounded-xl overflow-hidden border border-border">
          <button
            type="button"
            onClick={() => setMode("weight")}
            className={`flex-1 py-2 text-xs font-black transition-colors ${mode === "weight" ? "bg-primary text-primary-foreground" : "bg-muted/50 text-muted-foreground"}`}
          >
            Por peso (g)
          </button>
          <button
            type="button"
            onClick={() => setMode("value")}
            className={`flex-1 py-2 text-xs font-black transition-colors ${mode === "value" ? "bg-primary text-primary-foreground" : "bg-muted/50 text-muted-foreground"}`}
          >
            Por valor (R$)
          </button>
        </div>

        {mode === "weight" ? (
        <div>
          <label className="text-xs font-bold text-muted-foreground">Peso (gramas)</label>
          <div className="relative mt-1.5">
            <input
              type="text"
              inputMode="numeric"
              autoFocus
              placeholder="0"
              value={grams}
              onChange={(e) => setGrams(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
              className="w-full px-4 py-3 bg-muted/40 rounded-xl text-2xl font-black text-center focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">
              g
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5 mt-2">
            {presets.map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGrams(String(g))}
                className="text-xs font-bold bg-muted/60 hover:bg-muted px-2.5 py-1 rounded-lg transition-colors"
              >
                {g >= 1000 ? `${(g / 1000).toFixed(g % 1000 ? 2 : 0)} kg` : `${g} g`}
              </button>
            ))}
          </div>
          {scaleSupported && (
            <button
              type="button"
              onClick={handleReadScale}
              disabled={reading}
              className="w-full mt-2 h-10 rounded-xl bg-primary/10 text-primary border border-primary/30 text-xs font-black flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {reading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Scale className="h-3.5 w-3.5" />}
              Ler balança
            </button>
          )}
        </div>
        ) : (
        <div>
          <label className="text-xs font-bold text-muted-foreground">Valor (R$)</label>
          <div className="relative mt-1.5">
            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">
              R$
            </span>
            <input
              type="text"
              inputMode="decimal"
              autoFocus
              placeholder="0,00"
              value={amountDisplay}
              onChange={(e) => amountOnChange(e.target.value)}
              className="w-full pl-12 pr-4 py-3 bg-muted/40 rounded-xl text-2xl font-black text-center focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          {amountValue > 0 && derivedGrams > 0 && (
            <p className="mt-2 text-xs text-muted-foreground text-center">
              ≈ {derivedGrams} g × {formatBRL(pricePerKg)}/kg
            </p>
          )}
        </div>
        )}

        {overStock && availableKg !== null && (
          <p className="text-xs font-bold text-red-500 bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">
            Estoque insuficiente: tem {formatKg(availableKg)}, a pesagem pede{" "}
            {formatKg(effectiveGrams / 1000)}.
          </p>
        )}

        <div className="rounded-xl bg-primary/8 border border-primary/20 p-3 flex items-center justify-between">
          <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
            Total
          </span>
          <span className="text-2xl font-black text-primary pdv-mono">{formatBRL(finalTotal)}</span>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 h-11 rounded-xl border border-border text-sm font-bold text-muted-foreground hover:bg-muted transition-colors"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleAdd}
            disabled={!canAdd}
            className="flex-1 h-11 rounded-xl bg-primary text-primary-foreground text-sm font-black hover:bg-primary/90 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
          >
            <Loader2 className="h-4 w-4 hidden" />
            Adicionar
          </button>
        </div>
      </div>
    </div>
  );
};