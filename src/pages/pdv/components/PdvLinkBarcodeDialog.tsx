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
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";

interface Props {
  /** Código bipado/lido que não casou com nenhum produto. */
  code: string;
  products: Product[];
  /** Loja atual — sem ela não há como pedir PIN de gerente e o vínculo é barrado. */
  storeId?: string | null;
  /** Operador comum logado (auditoria: quem pediu o vínculo). */
  operatorId?: string | null;
  operatorName?: string | null;
  onClose: () => void;
  /** Chamado após vincular: o pai adiciona o produto à venda. */
  onLinked: (product: Product) => void;
}

/**
 * Código bipado sem dono: oferece vincular a um produto existente em vez
 * de só avisar "não encontrado".
 *
 * Item 4 (19/12/2026): vincular/trocar código é ação sensível — pede
 * PIN do gerente ANTES de gravar (operador comum não troca EAN em
 * silêncio) e registra auditoria. A gravação vai pela RPC
 * `pdv_link_product_barcode` (reverifica o PIN no servidor e grava o
 * evento); enquanto a migration não for aplicada, o fallback é o
 * update direto DEPOIS do gate de PIN já validado no servidor, com
 * tentativa de registro em `pdv_audit_events`.
 */
export const PdvLinkBarcodeDialog = ({ code, products, storeId, operatorId, operatorName, onClose, onLinked }: Props) => {
  const [query, setQuery] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [pendingProduct, setPendingProduct] = useState<Product | null>(null);
  const normalized = normalizeBarcode(code);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? products.filter((p) => p.name.toLowerCase().includes(q))
      : products;
    return list.slice(0, 30);
  }, [products, query]);

  /** Clique em "Vincular": valida o EAN e pede PIN do gerente antes de gravar. */
  const requestLink = (product: Product) => {
    if (!isValidBarcode(normalized) || !normalized) {
      toast.error("Esse código não é um EAN válido (só números, 8 a 14 dígitos).");
      return;
    }
    if (!storeId) {
      toast.error("Vincular código pede PIN do gerente — abra o caixa da loja para continuar.");
      return;
    }
    setPendingProduct(product);
  };

  const link = async (product: Product, manager: { id: string; name: string }, managerPin?: string) => {
    setSavingId(product.id);
    const previousBarcode = product.barcode || null;
    try {
      // Rota principal: RPC reverifica o PIN no servidor, troca o
      // barcode e grava o evento de auditoria na mesma transação.
      const { data, error } = await (supabase as any).rpc("pdv_link_product_barcode", {
        _store_id: storeId,
        _product_id: product.id,
        _barcode: normalized,
        _manager_pin: managerPin ?? null,
        _operator_id: operatorId ?? null,
      });
      if (!error) {
        const r = data as any;
        if (r && r.ok === false) {
          toast.error(
            r.error === "barcode_duplicate"
              ? "Esse código já está vinculado a outro produto desta loja."
              : r.error === "not_manager" || r.error === "pin_mismatch"
                ? "PIN não pertence a um gerente — código não vinculado."
                : "Não deu para vincular o código. Tente de novo.",
          );
          return;
        }
        toast.success(`Código vinculado a ${product.name}`);
        onLinked({ ...product, barcode: normalized });
        return;
      }
      const missingRpc =
        error.code === "PGRST202" ||
        /pdv_link_product_barcode/i.test(error.message || "");
      if (!missingRpc) throw error;

      // Fallback (migration ainda não aplicada): o PIN do gerente já
      // foi validado no servidor pelo gate; grava direto e tenta
      // registrar a auditoria se a tabela já existir.
      const { error: updError } = await (supabase.from("products") as any)
        .update({ barcode: normalized })
        .eq("id", product.id)
        .eq("store_id", storeId);
      if (updError) {
        if (isMissingBarcodeColumnError(updError)) {
          toast.error(
            "Código de barras ainda não liberado no banco. Cadastre o código no painel quando liberar.",
          );
        } else if (isDuplicateBarcodeError(updError)) {
          toast.error("Esse código já está vinculado a outro produto desta loja.");
        } else {
          toast.error("Não deu para vincular o código. Tente de novo.");
        }
        return;
      }
      await (supabase.from("pdv_audit_events" as any) as any)
        .insert({
          store_id: storeId,
          event_type: previousBarcode ? "barcode_change" : "barcode_link",
          operator_id: operatorId ?? null,
          operator_name: operatorName ?? null,
          authorized_by_operator_id: manager.id,
          authorized_by_name: manager.name,
          detail: previousBarcode
            ? `Código de ${product.name} trocado de ${previousBarcode} para ${normalized}`
            : `Código ${normalized} vinculado a ${product.name}`,
          reference_id: product.id,
          metadata: {
            product_id: product.id,
            product_name: product.name,
            previous_barcode: previousBarcode,
            barcode: normalized,
          },
        })
        .then(() => undefined, () => undefined);
      toast.success(`Código vinculado a ${product.name}`);
      onLinked({ ...product, barcode: normalized });
    } catch {
      toast.error("Não deu para vincular o código. Tente de novo.");
    } finally {
      setSavingId(null);
      setPendingProduct(null);
    }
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
              onClick={() => requestLink(p)}
              className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left hover:bg-muted disabled:opacity-50"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-bold">{p.name}</span>
                {p.barcode && (
                  <span className="block text-xs text-muted-foreground">
                    Já tem o código {p.barcode} — vincular troca (pede PIN do gerente)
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
      {pendingProduct && storeId && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          requiredRole="gerente"
          title="Autorização de gerente"
          onClose={() => setPendingProduct(null)}
          onLogin={(mgr, pin) => void link(pendingProduct, mgr, pin)}
        />
      )}
    </div>
  );
};
