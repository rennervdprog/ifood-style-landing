import { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  isDuplicateBarcodeError,
  isMissingBarcodeColumnError,
  isValidBarcode,
  normalizeBarcode,
} from "@/lib/barcode";
import type { Product } from "@/pages/pdv/types";

interface Props {
  /** Código bipado/lido que não casou com nenhum produto. */
  code: string;
  products: Product[];
  onClose: () => void;
  /** Chamado após vincular: o pai adiciona o produto à venda. */
  onLinked: (product: Product) => void;
}

/**
 * Código bipado sem dono: oferece vincular a um produto existente em vez
 * de só avisar "não encontrado". Grava products.barcode; se a migration
 * ainda não foi aplicada no banco vivo, avisa sem quebrar a venda.
 */
export const PdvLinkBarcodeDialog = ({ code, products, onClose, onLinked }: Props) => {
  const [query, setQuery] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const normalized = normalizeBarcode(code);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? products.filter((p) => p.name.toLowerCase().includes(q))
      : products;
    return list.slice(0, 30);
  }, [products, query]);

  const link = async (product: Product) => {
    if (!isValidBarcode(normalized) || !normalized) {
      toast.error("Esse código não é um EAN válido (só números, 8 a 14 dígitos).");
      return;
    }
    setSavingId(product.id);
    const { error } = await (supabase.from("products") as any)
      .update({ barcode: normalized })
      .eq("id", product.id);
    setSavingId(null);
    if (error) {
      if (isMissingBarcodeColumnError(error)) {
        toast.error(
          "Código de barras ainda não liberado no banco. Cadastre o código no painel quando liberar.",
        );
      } else if (isDuplicateBarcodeError(error)) {
        toast.error("Esse código já está vinculado a outro produto desta loja.");
      } else {
        toast.error("Não deu para vincular o código. Tente de novo.");
      }
      return;
    }
    toast.success(`Código vinculado a ${product.name}`);
    onLinked({ ...product, barcode: normalized });
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-md bg-background rounded-t-3xl sm:rounded-3xl p-5 space-y-4 max-h-[85dvh] flex flex-col">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-black text-base">Produto não encontrado para o código {normalized}</h2>
            <p className="text-sm text-muted-foreground">
              O código <b className="text-foreground">{normalized}</b> ainda não é de
              nenhum produto. Vincule a um produto para o próximo bipe cair direto
              na venda.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="p-2 rounded-full hover:bg-muted shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            type="text"
            placeholder="Buscar produto pelo nome..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full bg-background text-foreground pl-9 pr-3 py-2.5 rounded-lg text-sm border border-border focus:border-primary focus:outline-none"
          />
        </div>

        <div className="overflow-y-auto space-y-1 pr-1">
          {results.length === 0 && (
            <p className="text-sm text-muted-foreground py-4 text-center">
              Nenhum produto com esse nome.
            </p>
          )}
          {results.map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={savingId !== null}
              onClick={() => link(p)}
              className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left hover:bg-muted disabled:opacity-50"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-bold">{p.name}</span>
                {p.barcode && (
                  <span className="block text-xs text-muted-foreground">
                    Já tem o código {p.barcode} — vincular troca
                  </span>
                )}
              </span>
              <span className="text-xs font-bold text-primary shrink-0">
                {savingId === p.id ? "Vinculando…" : "Vincular"}
              </span>
            </button>
          ))}
        </div>

        <a
          href={`/admin/cardapio?barcode=${encodeURIComponent(normalized)}`}
          className="w-full h-11 rounded-2xl bg-primary text-primary-foreground font-bold text-sm flex items-center justify-center"
        >
          Cadastrar produto novo com esse código
        </a>
        <button
          type="button"
          onClick={onClose}
          className="w-full h-11 rounded-2xl border border-border font-bold text-sm"
        >
          Agora não
        </button>
      </div>
    </div>
  );
};
