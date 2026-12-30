import { Search, Plus, Minus, Layers, Loader2, X, Hash } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { toast } from "sonner";
import { useState, type RefObject, type ReactNode } from "react";
import { findProductByScan } from "@/lib/barcode";
import { formatStockLabel, isLowStock as isLowStockPeso } from "@/lib/pdvPesoEstoque";
import type { Product, MenuSection } from "@/pages/pdv/types";
import { ProductViewToggle } from "@/components/ProductViewToggle";
import { useProductViewMode } from "@/lib/productViewMode";

/** Tempo que o destaque "adicionado" fica visível no card — Fase 4 item 4.8. */
const JUST_ADDED_HIGHLIGHT_MS = 350;

interface Props {
  search: string;
  setSearch: (v: string) => void;
  sections: MenuSection[];
  activeSection: string | null;
  setActiveSection: (id: string | null) => void;
  grouped: Record<string, Product[]>;
  prodLoading: boolean;
  getQty: (id: string) => number;
  addItem: (p: Product) => void;
  incrementItem?: (p: Product) => void;
  decItem: (id: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** Slot opcional renderizado acima da busca (ex.: Monte sua Pizza/Pastel). */
  topSlot?: ReactNode;
  /** Slot renderizado DENTRO da área rolável, antes dos produtos (scrolla junto). */
  scrollTopSlot?: ReactNode;
  /** Esconde as pills de categoria (quando já há sidebar externa). */
  hideSectionTabs?: boolean;
  /** Lista bruta de produtos, pra lookup por pdv_short_code. */
  allProducts?: Product[];
  /** Mapa de estoque: product_id -> {quantity, min_quantity, track_stock} */
  stockMap?: Map<string, any>;
  /** Código digitado/bipado sem produto: abre vincular/cadastrar. */
  onUnknownCode?: (code: string) => void;
  storeId?: string | null;
}

interface ProductCardProps {
  product: Product;
  qty: number;
  stock?: any;
  addItem: (p: Product) => void;
  incrementItem?: (p: Product) => void;
  decItem: (id: string) => void;
}

/** Card individual do produto com feedback visual ao adicionar. */
export const PdvProductCard = ({ product, qty, stock, addItem, incrementItem, decItem }: ProductCardProps) => {
  const [justAdded, setJustAdded] = useState(false);
  const hasStockControl = stock?.track_stock === true;
  const stockQty = hasStockControl ? Number(stock.quantity) : null;
  const isOutOfStock = hasStockControl && stockQty !== null && stockQty <= 0;
  const isLowStock = isLowStockPeso(product, stock);

  const handleAdd = (increment = false) => {
    if (isOutOfStock) {
      toast.error(`${product.name} está esgotado`);
      return;
    }
    // Fase 2 (L-22): não permite adicionar além do saldo (espelha o grid
    // boutique). Produtos por peso ficam de fora: o carrinho conta pesagens,
    // não gramas — o peso é validado no checkout (L-10) e no finalize.
    if (
      hasStockControl &&
      stockQty !== null &&
      !product.sold_by_weight &&
      qty >= stockQty
    ) {
      toast.warning(`Estoque máximo de ${product.name} já está no carrinho`);
      return;
    }
    if (increment && incrementItem) incrementItem(product); else addItem(product);
    setJustAdded(true);
    setTimeout(() => setJustAdded(false), JUST_ADDED_HIGHLIGHT_MS);
  };

  const priceStr = product.sold_by_weight
    ? `${formatBRL(Number(product.price_per_kg ?? product.price))}/kg`
    : formatBRL(Number(product.price));
  const stockStr = hasStockControl ? formatStockLabel(product, stock) : "";

  return (
    <div
      onClick={() => handleAdd()}
      role="button"
      tabIndex={0}
      aria-label={`Adicionar ${product.name} à venda`}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleAdd();
        }
      }}
      className={`relative flex min-w-0 flex-col gap-2 p-3 rounded-2xl border-2 min-h-36 bg-card cursor-pointer select-none transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
        justAdded
          ? "border-primary ring-2 ring-primary/25 scale-[0.97]"
          : "border-border"
      } ${isOutOfStock ? "opacity-50" : "active:scale-[0.97]"}`}>
      {/* Bloco neutro com a inicial (Y-01: sem gradiente, sem âmbar) */}
      {(product as any).image_url ? (
        <img src={(product as any).image_url} alt="" loading="lazy" className="h-16 w-full rounded-xl object-cover shrink-0" />
      ) : (
        <div className="h-16 rounded-xl flex items-center justify-center bg-zinc-200 text-zinc-700 text-2xl font-extrabold shrink-0" aria-hidden>
          {product.name[0]?.toUpperCase()}
        </div>
      )}
      <div className="flex-1 min-w-0">
        <p className="text-sm font-bold text-foreground leading-[1.3] line-clamp-2">{product.name}</p>
        <p className={`text-base font-extrabold mt-0.5 ${isOutOfStock ? "text-muted-foreground" : "text-primary"}`}>
          {priceStr}
          {stockStr && <span className="font-medium text-muted-foreground"> · {stockStr}</span>}
          {isLowStock && <span className="font-bold text-primary"> · baixo!</span>}
        </p>
        {product.pdv_short_code && (
          <p className="text-xs text-muted-foreground font-semibold tracking-[0.04em] uppercase pdv-mono mt-0.5">
            CÓD · {product.pdv_short_code}
          </p>
        )}
      </div>
      {/* Controles −/+ (não disparam o toque de adicionar do card) */}
      {qty > 0 && (
        <div className="flex items-center justify-end gap-1.5 mt-auto" onClick={(e) => e.stopPropagation()}>
          <button
            onClick={() => decItem(product.id)}
            aria-label="Remover um"
            className="w-9 h-9 rounded-full bg-muted flex items-center justify-center active:scale-90 transition-transform">
            <Minus className="h-4 w-4" />
          </button>
          <span className="w-7 text-center text-sm font-extrabold tabular-nums">{qty}</span>
          <button
            onClick={() => handleAdd(true)}
            disabled={isOutOfStock}
            aria-label="Adicionar um"
            className={`w-9 h-9 rounded-full flex items-center justify-center active:scale-90 transition-all ${
              justAdded ? "bg-green-600" : "bg-primary"
            } ${isOutOfStock ? "opacity-40" : "shadow-md shadow-primary/25"}`}>
            <Plus className="h-4 w-4 text-primary-foreground" strokeWidth={2.5} />
          </button>
        </div>
      )}
    </div>
  );
};

/** Linha compacta da venda (modo Lista): toque adiciona, igual ao card. */
export const PdvProductRow = ({ product, qty, stock, addItem, incrementItem, decItem }: ProductCardProps) => {
  const hasStockControl = stock?.track_stock === true;
  const stockQty = hasStockControl ? Number(stock.quantity) : null;
  const isOutOfStock = hasStockControl && stockQty !== null && stockQty <= 0;
  const isLowStock = isLowStockPeso(product, stock);
  const handleAdd = (increment = false) => {
    if (isOutOfStock) { toast.error(`${product.name} está esgotado`); return; }
    if (hasStockControl && stockQty !== null && !product.sold_by_weight && qty >= stockQty) {
      toast.warning(`Estoque máximo de ${product.name} já está no carrinho`); return;
    }
    if (increment && incrementItem) incrementItem(product); else addItem(product);
  };
  return (
    <div className={`flex min-h-14 min-w-0 items-center gap-3 border-b border-border bg-card px-3 py-2 ${isOutOfStock ? "opacity-60" : ""}`}>
      <button type="button" onClick={() => handleAdd()} className="flex min-w-0 flex-1 items-center gap-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-lg">
        {(product as any).image_url ? (
          <img src={(product as any).image_url} alt="" loading="lazy" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
        ) : (
          <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-zinc-200 text-sm font-extrabold text-zinc-700">{product.name[0]?.toUpperCase()}</span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-bold text-foreground">{product.name}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {hasStockControl ? (isOutOfStock ? "Esgotado" : `Estoque: ${formatStockLabel(product, stock)}${isLowStock ? " · baixo!" : ""}`) : ""}
            {product.pdv_short_code ? `${hasStockControl ? " · " : ""}CÓD ${product.pdv_short_code}` : ""}
          </span>
        </span>
        <span className={`shrink-0 text-sm font-extrabold ${isOutOfStock ? "text-muted-foreground" : "text-primary"}`}>{product.sold_by_weight ? `${formatBRL(Number(product.price_per_kg ?? product.price))}/kg` : formatBRL(Number(product.price))}</span>
      </button>
      {qty > 0 && (
        <span className="flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={() => decItem(product.id)} aria-label="Remover um" className="flex h-9 w-9 items-center justify-center rounded-full bg-muted active:scale-90"><Minus className="h-4 w-4" /></button>
          <span className="w-7 text-center text-sm font-extrabold tabular-nums">{qty}</span>
          <button type="button" onClick={() => handleAdd(true)} disabled={isOutOfStock} aria-label="Adicionar um" className="flex h-9 w-9 items-center justify-center rounded-full bg-primary active:scale-90 disabled:opacity-40"><Plus className="h-4 w-4 text-primary-foreground" strokeWidth={2.5} /></button>
        </span>
      )}
    </div>
  );
};

export const PdvCatalogSection = ({
  search, setSearch, sections, activeSection, setActiveSection,
  grouped, prodLoading, getQty, addItem, incrementItem, decItem, searchInputRef, topSlot,
  scrollTopSlot, hideSectionTabs, allProducts, stockMap, onUnknownCode, storeId,
}: Props) => {
  const [productView, setProductView] = useProductViewMode("venda", storeId);
  const [code, setCode] = useState("");
  const submitCode = () => {
    const c = code.trim();
    if (!c || !allProducts) return;
    // EAN exato, código interno e cód. curto — digitar o código da
    // embalagem + Enter funciona igual ao leitor de beep.
    const found = findProductByScan(allProducts, c);
    if (found) {
      // Mesma trava de esgotado do card (PdvProductCard.handleAdd).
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
    } else if (onUnknownCode) {
      onUnknownCode(c);
    } else {
      toast.error(`Produto não encontrado para o código ${c}`);
    }
  };
  return (
  <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
    {topSlot && <div className="shrink-0">{topSlot}</div>}
    {/* Busca fixa + código curto */}
    <div className="px-4 pt-3 pb-2 shrink-0">
      <div className="flex gap-3">
        <div className="relative shrink-0 min-w-0">
          <Hash className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            type="text" placeholder="Código"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") submitCode(); }}
            className="w-28 sm:w-32 h-full min-h-12 pl-9 pr-2 bg-[#F4F4F5] rounded-2xl text-sm font-black pdv-mono text-center text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            title="Código de barras, código interno ou cód. curto (Enter pra adicionar)"
          />
        </div>
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
          <input
            ref={searchInputRef}
            type="text" placeholder="Buscar produto ou código…"
            value={search} onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !allProducts) return;
              const found = findProductByScan(allProducts, search.trim());
              if (found) { addItem(found); setSearch(""); }
            }}
            className="w-full py-3 pl-11 pr-10 bg-[#F4F4F5] rounded-2xl text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
          {search && (
            <button onClick={() => setSearch("")} aria-label="Limpar busca" className="absolute right-3 top-1/2 -translate-y-1/2 p-1">
              <X className="h-4 w-4 text-muted-foreground" />
            </button>
          )}
        </div>
      </div>
    </div>

    <div className="flex items-center justify-between gap-2 px-4 pb-2 shrink-0">
      <span className="text-xs font-bold text-muted-foreground">Produtos</span>
      <ProductViewToggle mode={productView} onChange={setProductView} />
    </div>

    {/* Abas de seção */}
    {!hideSectionTabs && sections.length > 0 && !search && (
      <div className="flex gap-1.5 px-4 pb-2 overflow-x-auto no-scrollbar shrink-0">
        <button
          onClick={() => setActiveSection(null)}
          className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-colors border ${!activeSection ? "bg-primary text-primary-foreground border-primary" : "bg-muted/50 text-muted-foreground border-border"}`}>
          Todos
        </button>
        {sections.map((s) => (
          <button key={s.id}
            onClick={() => setActiveSection(activeSection === s.id ? null : s.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-colors border ${activeSection === s.id ? "bg-primary text-primary-foreground border-primary" : "bg-muted/50 text-muted-foreground border-border"}`}>
            {s.name}
          </button>
        ))}
      </div>
    )}

    {/* Produtos */}
    <div className="flex-1 overflow-y-auto px-4 pb-3 space-y-4">
      {scrollTopSlot}
      {prodLoading ? (
        <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      ) : Object.keys(grouped).length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <Search className="h-8 w-8 mx-auto mb-2 opacity-20" />
          <p className="text-sm">Nenhum produto encontrado</p>
        </div>
      ) : (
        Object.entries(grouped).map(([section, items]) => (
          <div key={section}>
            {Object.keys(grouped).length > 1 && (
              <div className="flex items-center gap-2 px-1 mb-1.5 mt-2">
                <Layers className="h-3 w-3 text-muted-foreground" />
                <p className="text-xs font-black text-muted-foreground uppercase tracking-widest">{section}</p>
                <div className="flex-1 h-px bg-border/50" />
              </div>
            )}
            {productView === "lista" ? (
              <div className="overflow-hidden rounded-2xl border border-border">
                {items.map((product) => (
                  <PdvProductRow key={product.id} product={product} qty={getQty(product.id)} stock={stockMap?.get(product.id)} addItem={addItem} incrementItem={incrementItem} decItem={decItem} />
                ))}
              </div>
            ) : (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
              {items.map((product) => (
                <PdvProductCard
                  key={product.id}
                  product={product}
                  qty={getQty(product.id)}
                  stock={stockMap?.get(product.id)}
                  addItem={addItem}
                  incrementItem={incrementItem}
                  decItem={decItem}
                />
              ))}
            </div>
            )}
          </div>
        ))
      )}
    </div>
  </div>
);
};
