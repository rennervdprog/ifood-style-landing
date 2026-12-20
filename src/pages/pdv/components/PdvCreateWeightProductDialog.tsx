import { useEffect, useMemo, useState } from "react";
import { Scale, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { formatBRLDisplay, parseBRLCentsInput } from "@/hooks/useBRLInput";
import { pdvErrorMessage } from "@/lib/pdvError";
import { isMissingBarcodeColumnError } from "@/lib/barcode";

export interface CreatedWeightProduct {
  id: string;
  name: string;
  pricePerKg: number;
}

interface Props {
  open: boolean;
  onClose: () => void;
  storeId: string;
  /** Categorias (seções) da loja para o produto já nascer classificado. */
  sections?: { id: string; name: string }[];
  /** Produtos já carregados na página — validar código curto/interno. */
  products?: {
    pdv_short_code?: string | null;
    internal_code?: string | null;
    metadata?: Record<string, any> | null;
  }[];
  onCreated: (created: CreatedWeightProduct) => void;
}

const normCode = (v: unknown) => String(v ?? "").trim().toLowerCase();

/** Próximo código curto numérico livre entre os produtos da página. */
export function nextFreeShortCode(taken: Set<string>): string {
  let max = 0;
  taken.forEach((code) => {
    if (/^\d+$/.test(code)) max = Math.max(max, Number(code));
  });
  let candidate = max + 1;
  while (taken.has(String(candidate)) || taken.has(String(candidate).padStart(2, "0"))) {
    candidate += 1;
  }
  return candidate < 100 ? String(candidate).padStart(2, "0") : String(candidate);
}

/**
 * Cria um produto exclusivo do PDV vendido por peso (kg).
 * O produto recebe `metadata.pdv_only = true` para NÃO aparecer no cardápio do cliente.
 *
 * Nascimento completo (item 3 do reteste): `price` grava o espelho do
 * preço/kg (convenção de Produtos — antes nascia 0 e aparecia
 * R$ 0,00 em Mais vendidos/Estoque), categoria escolhida na tela,
 * código curto gerado livre se vazio, código interno opcional
 * validado contra os produtos da página e controle de estoque
 * definido (toggle visível + kg inicial/mínimo, unidade kg).
 * Quem abre este diálogo já passou pelo PIN do gerente (item 4, na
 * página); a auditoria da criação também é da página, via onCreated.
 */
export const PdvCreateWeightProductDialog = ({
  open, onClose, storeId, sections = [], products = [], onCreated,
}: Props) => {
  const [name, setName] = useState("");
  const [pricePerKg, setPricePerKg] = useState(0);
  const [priceDisplay, setPriceDisplay] = useState("");
  const [sectionId, setSectionId] = useState<string>("");
  const [internalCode, setInternalCode] = useState("");
  const [shortCode, setShortCode] = useState("");
  const [trackStock, setTrackStock] = useState(true);
  const [initialKg, setInitialKg] = useState("");
  const [minKg, setMinKg] = useState("");
  const [saving, setSaving] = useState(false);

  const takenShortCodes = useMemo(
    () => new Set(products.map((p) => normCode(p.pdv_short_code)).filter(Boolean)),
    [products],
  );
  const takenInternalCodes = useMemo(
    () =>
      new Set(
        products
          .map((p) => normCode(p.internal_code ?? p.metadata?.internal_code))
          .filter(Boolean),
      ),
    [products],
  );
  const suggestedShortCode = useMemo(
    () => nextFreeShortCode(takenShortCodes),
    [takenShortCodes],
  );

  useEffect(() => {
    if (open) {
      setName("");
      setPricePerKg(0);
      setPriceDisplay("");
      // Categoria padrão clara: primeira categoria da loja, visível no
      // seletor (dá para trocar ou deixar sem categoria).
      setSectionId(sections[0]?.id ?? "");
      setInternalCode("");
      setShortCode("");
      setTrackStock(true);
      setInitialKg("");
      setMinKg("");
    }
    // sections muda de identidade a cada render da página; só o abrir importa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const canSave = name.trim().length > 1 && pricePerKg > 0 && !saving;

  const handlePrice = (raw: string) => {
    if (!raw.replace(/\D/g, "")) {
      setPriceDisplay("");
      setPricePerKg(0);
      return;
    }
    const n = parseBRLCentsInput(raw);
    setPricePerKg(n);
    setPriceDisplay(formatBRLDisplay(n));
  };

  const parseKg = (raw: string) => {
    const v = Number(raw.replace(",", "."));
    return Number.isFinite(v) && v > 0 ? v : 0;
  };

  const handleSave = async () => {
    if (!canSave) return;
    const code = internalCode.trim();
    if (code && takenInternalCodes.has(normCode(code))) {
      toast.error(`O código interno "${code}" já está em outro produto.`);
      return;
    }
    const short = shortCode.trim() || suggestedShortCode;
    if (takenShortCodes.has(normCode(short))) {
      toast.error(`O código curto "${short}" já está em outro produto.`);
      return;
    }
    setSaving(true);
    try {
      const payload: any = {
        store_id: storeId,
        section_id: sectionId || null,
        name: name.trim(),
        // Espelho do preço/kg: é o que Mais vendidos, Estoque e a
        // lista de Produtos leem (convenção do MenuBuilder).
        price: pricePerKg,
        is_available: true,
        sold_by_weight: true,
        price_per_kg: pricePerKg,
        weight_unit: "kg",
        pdv_short_code: short,
        ...(code ? { internal_code: code } : {}),
        metadata: {
          pdv_only: true,
          sold_by_weight: true,
          price_per_kg: pricePerKg,
          weight_unit: "kg",
          track_stock: trackStock,
          ...(code ? { internal_code: code } : {}),
        },
      };
      let { data: inserted, error } = await supabase
        .from("products")
        .insert(payload)
        .select("id")
        .single();
      if (error && code && isMissingBarcodeColumnError(error)) {
        // Coluna internal_code ainda não liberada no banco: salva sem
        // ela (o código fica no metadata, como em Produtos).
        delete payload.internal_code;
        ({ data: inserted, error } = await supabase
          .from("products")
          .insert(payload)
          .select("id")
          .single());
      }
      if (error) throw error;
      const productId = String((inserted as any)?.id ?? "");

      if (trackStock && productId) {
        try {
          const { error: e1 } = await supabase.rpc("stock_toggle_tracking" as any, {
            _product_id: productId,
            _track: true,
          });
          if (e1) throw e1;
          const { error: eUnit } = await (supabase as any).rpc("stock_set_unit", {
            _product_id: productId,
            _unit: "kg",
          });
          if (eUnit) throw eUnit;
          const initial = parseKg(initialKg);
          if (initial > 0) {
            const { error: e2 } = await supabase.rpc("stock_adjust" as any, {
              _product_id: productId,
              _quantity: initial,
              _type: "in",
              _reason: "Estoque inicial",
            });
            if (e2) throw e2;
          }
          const min = parseKg(minKg);
          if (min > 0) {
            await supabase.rpc("stock_set_min" as any, {
              _product_id: productId,
              _min_quantity: min,
            });
          }
        } catch {
          toast.warning(
            "Produto criado, mas o controle de estoque não ligou. Ative na aba Estoque.",
          );
        }
      }

      toast.success("Produto por peso criado");
      onCreated({ id: productId, name: name.trim(), pricePerKg });
      onClose();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao criar produto"));
    } finally {
      setSaving(false);
    }
  };

  const inputClass =
    "w-full px-3 py-2.5 bg-muted/40 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/40";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
      <div className="bg-card rounded-2xl border border-border w-full max-w-sm p-5 space-y-4 shadow-2xl max-h-[92vh] overflow-y-auto">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
            <Scale className="h-5 w-5 text-primary" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="font-black text-base">Novo produto por peso</h3>
            <p className="text-xs text-muted-foreground">Exclusivo do PDV · não aparece no cardápio</p>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-bold text-muted-foreground">Nome</label>
          <input
            type="text"
            autoFocus
            placeholder="Ex.: Tomate"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-bold text-muted-foreground">Preço por kg</label>
          <div className="flex items-center gap-1.5 bg-muted/40 px-3 py-2.5 rounded-xl focus-within:ring-2 focus-within:ring-primary/40">
            <span className="text-muted-foreground font-bold text-sm">R$</span>
            <input
              type="text"
              inputMode="numeric"
              placeholder="0,00"
              value={priceDisplay}
              onChange={(e) => handlePrice(e.target.value)}
              className="flex-1 bg-transparent text-sm font-bold focus:outline-none"
            />
            <span className="text-xs font-bold text-muted-foreground">/ kg</span>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-bold text-muted-foreground">Categoria</label>
          <select
            value={sectionId}
            onChange={(e) => setSectionId(e.target.value)}
            className={inputClass}
          >
            <option value="">Sem categoria</option>
            {sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-muted-foreground">
              Código curto
            </label>
            <input
              type="text"
              placeholder={suggestedShortCode}
              value={shortCode}
              onChange={(e) => setShortCode(e.target.value.slice(0, 6))}
              className={inputClass}
            />
            <p className="text-xs text-muted-foreground">
              Vazio = gera o {suggestedShortCode}
            </p>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-muted-foreground">
              Código interno (opcional)
            </label>
            <input
              type="text"
              placeholder="Ex.: 1042"
              value={internalCode}
              onChange={(e) => setInternalCode(e.target.value)}
              className={inputClass}
            />
          </div>
        </div>

        <div className="rounded-xl bg-muted/40 p-3 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold">Controlar estoque</p>
              <p className="text-xs text-muted-foreground">
                Baixa em kg a cada venda por peso
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={trackStock}
              aria-label="Controlar estoque"
              onClick={() => setTrackStock((v) => !v)}
              className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors shrink-0 ${trackStock ? "bg-green-600" : "bg-gray-300"}`}
            >
              <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${trackStock ? "translate-x-6" : "translate-x-1"}`} />
            </button>
          </div>
          {!trackStock && (
            <p role="alert" className="rounded-xl border border-border bg-card px-3 py-2 text-xs font-bold leading-relaxed text-foreground">
              Sem controle de estoque: a venda por peso não baixa kg nenhum
              e o sistema não avisa quando acabar. Dá para ligar depois na
              aba Estoque.
            </p>
          )}
          {trackStock && (
            <>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-muted-foreground">
                  Estoque inicial (kg)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex.: 12,5"
                  value={initialKg}
                  onChange={(e) => setInitialKg(e.target.value.replace(/[^0-9.,]/g, ""))}
                  className="w-full px-3 py-2.5 bg-card rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-muted-foreground">
                  Avisar em (kg)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex.: 2"
                  value={minKg}
                  onChange={(e) => setMinKg(e.target.value.replace(/[^0-9.,]/g, ""))}
                  className="w-full px-3 py-2.5 bg-card rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
            </div>
            {!initialKg.trim() && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                Estoque inicial vazio = o produto nasce com 0 kg controlado.
                Se já tem produto na prateleira, digite quantos kg são
                (ex.: 12,5) para a venda não travar por falta de estoque.
              </p>
            )}
            </>
          )}
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="flex-1 h-11 rounded-xl border border-border text-sm font-bold text-muted-foreground hover:bg-muted transition-colors disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!canSave}
            className="flex-1 h-11 rounded-xl bg-primary text-primary-foreground text-sm font-black hover:bg-primary/90 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Criar
          </button>
        </div>
      </div>
    </div>
  );
};
