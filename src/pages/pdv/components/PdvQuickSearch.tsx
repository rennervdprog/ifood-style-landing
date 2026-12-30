import { Search, Plus, Minus, Hash, X } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { toast } from "sonner";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Product } from "@/pages/pdv/types";
import { findProductByScan, matchesProductSearch, productInternalCode } from "@/lib/barcode";
import { formatStockLabel, isLowStock as isLowStockPeso } from "@/lib/pdvPesoEstoque";

interface Props {
  /** Lista bruta de produtos (a mesma do catálogo e do leitor de código). */
  products: Product[];
  getQty: (id: string) => number;
  addItem: (p: Product) => void;
  incrementItem?: (p: Product) => void;
  decItem: (id: string) => void;
  /** Mapa de estoque: product_id -> {quantity, min_quantity, track_stock} */
  stockMap?: Map<string, any>;
}

const MAX_RESULTS = 12;

/**
 * Busca rápida fixa na tela do caixa (pedido de lojista PDV): campo de código
 * curto + busca por nome/código SEM abrir a gaveta de produtos. Ao digitar,
 * os resultados aparecem numa lista logo abaixo; tocar adiciona à venda.
 * O botão "Ver produtos" continua existindo para o catálogo completo.
 * Visual e regras (trava de esgotado, toasts) espelham o PdvCatalogSection.
 */
export const PdvQuickSearch = ({ products, getQty, addItem, incrementItem, decItem, stockMap }: Props) => {
  const [query, setQuery] = useState("");
  const [code, setCode] = useState("");
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const results = useMemo(() => {
    if (!query.trim()) return [];
    // Item 4 (19/12): igual Produtos/Estoque — nome, EAN, código
    // interno (com/sem hífen, exato e parcial) e cód. curto. Antes a
    // busca rápida só olhava nome e código curto.
    return products.filter((p) => matchesProductSearch(p, query));
  }, [products, query]);

  // Fecha a lista ao clicar fora do componente.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open ]);

  /** Mesma trava de esgotado do card do catálogo (PdvProductCard.handleAdd). */
  const handleAdd = (p: Product, increment = false) => {
    const stock = stockMap?.get(p.id);
    if (stock?.track_stock === true && Number(stock.quantity) <= 0) {
      toast.error(`${p.name} está esgotado`);
      return;
    }
    // Fase 2 (L-22): mesma trava de saldo do card (peso fica de fora:
    // o carrinho conta pesagens, não gramas — validado no checkout).
    if (
      stock?.track_stock === true &&
      !p.sold_by_weight &&
      getQty(p.id) >= Number(stock.quantity)
    ) {
      toast.warning(`Estoque máximo de ${p.name} já está no carrinho`);
      return;
    }
    if (increment && incrementItem) incrementItem(p); else addItem(p);
  };

  /** Idêntico ao campo "# Cód" do catálogo: EAN, código interno ou curto. */
  const submitCode = () => {
    const c = code.trim();
    if (!c) return;
    const found = findProductByScan(products, c);
    if (found) {
      const stock = stockMap?.get(found.id);
      if (stock?.track_stock === true && Number(stock.quantity) <= 0) {
        toast.error(`${found.name} está esgotado`);
        return;
      }
      // Fase 2 (L-22): mesma trava de saldo do card.
      if (
        stock?.track_stock === true &&
        !found.sold_by_weight &&
        getQty(found.id) >= Number(stock.quantity)
      ) {
        toast.warning(`Estoque máximo de ${found.name} já está no carrinho`);
        return;
      }
      addItem(found);
      setCode("");
    } else {
      toast.error(`Produto não encontrado para o código "${c}"`);
    }
  };

  const showList = open && query.trim().length > 0;
  const visible = results.slice(0, MAX_RESULTS);

  return (
    <div ref={rootRef} className="relative shrink-0 border-b border-border z-30">
      {/* Busca + código curto — mesmos campos da gaveta de produtos */}
      <div className="px-3 py-2.5">
        <div className="flex gap-3">
          <div className="relative shrink-0">
            <Hash className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <input
              type="text" placeholder="Cód"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") submitCode(); }}
              className="w-20 h-full min-h-12 pl-9 pr-2 bg-[#F4F4F5] rounded-2xl text-sm font-black pdv-mono text-center text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              title="Código de barras, código interno ou cód. curto (Enter pra adicionar)"
            />
          </div>
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
            <input
              type="text" placeholder="Buscar produto ou código…"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
              onFocus={() => setOpen(true)}
              onKeyDown={(e) => {
                if (e.key === "Escape") { setQuery(""); setOpen(false); }
                if (e.key === "Enter" && results.length === 1) {
                  handleAdd(results[0]);
                  setQuery("");
                  setOpen(false);
                }
              }}
              className="w-full py-3 pl-11 pr-10 bg-[#F4F4F5] rounded-2xl text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
            {query && (
              <button
                type="button"
                onClick={() => { setQuery(""); setOpen(false); }}
                aria-label="Limpar busca"
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1"
              >
                <X className="h-4 w-4 text-muted-foreground" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Resultados em lista, logo abaixo da busca */}
      {showList && (
        <div className="absolute left-3 right-3 top-full -mt-0.5 bg-card border border-border rounded-2xl shadow-2xl overflow-hidden">
          {visible.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <Search className="h-7 w-7 mx-auto mb-2 opacity-20" />
              <p className="text-sm">Nenhum produto encontrado</p>
            </div>
          ) : (
            <div className="max-h-[336px] overflow-y-auto py-1.5">
              {visible.map((p) => {
                const qty = getQty(p.id);
                const stock = stockMap?.get(p.id);
                const hasStockControl = stock?.track_stock === true;
                const stockQty = hasStockControl ? Number(stock.quantity) : null;
                const isOutOfStock = hasStockControl && stockQty !== null && stockQty <= 0;
                const isLowStock = isLowStockPeso(p, stock);
                const priceStr = p.sold_by_weight ? `${formatBRL(Number(p.price_per_kg ?? p.price))}/kg` : formatBRL(Number(p.price));
                return (
                  <div
                    key={p.id}
                    onClick={() => handleAdd(p)}
                    className={`flex items-center gap-3 px-3 py-2 cursor-pointer select-none transition-colors hover:bg-muted/30 active:bg-muted/50 ${isOutOfStock ? "opacity-50" : ""}`}
                  >
                    <div className="w-11 h-11 rounded-xl flex items-center justify-center bg-zinc-200 text-zinc-700 text-base font-extrabold shrink-0">
                      {p.name[0]?.toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-bold text-foreground leading-tight truncate">{p.name}</p>
                      <p className={`text-sm font-extrabold ${isOutOfStock ? "text-muted-foreground" : "text-primary"}`}>
                        {priceStr}
                        {hasStockControl && (
                          <span className="font-medium text-muted-foreground">
                            {" "}· {formatStockLabel(p, stock)}
                          </span>
                        )}
                        {isLowStock && <span className="font-bold text-primary"> · baixo!</span>}
                      </p>
                      {(productInternalCode(p) || p.pdv_short_code) && (
                        <p className="text-xs text-muted-foreground font-semibold tracking-[0.04em] uppercase pdv-mono">
                          CÓD · {productInternalCode(p) || p.pdv_short_code}
                        </p>
                      )}
                    </div>
                    {qty > 0 ? (
                      <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => decItem(p.id)}
                          aria-label="Remover um"
                          className="w-9 h-9 rounded-full bg-muted flex items-center justify-center active:scale-90 transition-transform"
                        >
                          <Minus className="h-4 w-4" />
                        </button>
                        <span className="w-7 text-center text-sm font-extrabold tabular-nums">{qty}</span>
                        <button
                          type="button"
                          onClick={() => handleAdd(p, true)}
                          disabled={isOutOfStock}
                          aria-label="Adicionar um"
                          className={`w-9 h-9 rounded-full bg-primary flex items-center justify-center active:scale-90 transition-transform shadow-md shadow-primary/25 ${isOutOfStock ? "opacity-40" : ""}`}
                        >
                          <Plus className="h-4 w-4 text-primary-foreground" strokeWidth={2.5} />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); handleAdd(p); }}
                        disabled={isOutOfStock}
                        aria-label={`Adicionar ${p.name}`}
                        className={`w-9 h-9 rounded-full bg-primary flex items-center justify-center shrink-0 active:scale-90 transition-transform shadow-md shadow-primary/25 ${isOutOfStock ? "opacity-40" : ""}`}
                      >
                        <Plus className="h-4 w-4 text-primary-foreground" strokeWidth={2.5} />
                      </button>
                    )}
                  </div>
                );
              })}
              {results.length > MAX_RESULTS && (
                <p className="px-3 py-2 text-xs text-muted-foreground border-t border-border/60">
                  + {results.length - MAX_RESULTS} produtos — continue digitando pra refinar a busca
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
