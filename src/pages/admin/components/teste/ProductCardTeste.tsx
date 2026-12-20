/**
 * TELA 3 — CÓPIA DE TESTE (/admin-teste) de src/components/menu/ProductCard.tsx.
 * Idêntica ao original, EXCETO (só apresentação/usabilidade, sem mudar
 * dados, cálculos, preços nem o fluxo de salvar — o gate de validação
 * continua sendo o validateProductForm do MenuBuilderTeste):
 *  1. Selo de status SEMPRE visível no card (Ativo/Pausado/Esgotado) com
 *     o vocabulário de badges da Tela 1: Ativo = "entregue" (verde),
 *     Pausado = "aviso" (âmbar), Esgotado = "novo" (vermelho).
 *  2. Botão "Pausar"/"Reativar" VISÍVEL no card, em 1 toque direto em
 *     onToggleAvailable — sem abrir o menu "Mais ações" (o item do menu
 *     continua existindo, como antes).
 *  3. Botão "Editar" COM RÓTULO visível (não só o ícone de lápis).
 *  4. Foto em destaque no formulário (primeiro bloco, borda tracejada
 *     em destaque); card sem foto mostra o aviso "Adicionar foto".
 *  5. Campo de preço ROTULADO "Preço" (antes só "R$" solto) e nome com
 *     rótulo visível (antes só placeholder).
 *  6. Erro INLINE no campo: nome/preço sem valor mostra o erro junto ao
 *     campo na tentativa de salvar (o toast do MenuBuilderTeste continua
 *     existindo; o formulário continua chamando onSave como antes).
 *  7. Card mostra a seção do produto ("Seção: X" ou "Sem seção").
 *  8. Preço do card usa AdminMoneyTeste (fonte tabular, Tela 1) e o
 *     botão "Salvar Produto" usa AdminButtonTeste (h-12, Tela 1).
 * A seção obrigatória em si vive no ProductSheetTeste (modo criar).
 */
import { memo, useRef, useState, useEffect } from "react";
import { AdminBadgeTeste, AdminMoneyTeste, AdminButtonTeste } from "./AdminBaseTeste";
import { formatBRL } from "@/lib/utils";
import { formatBRLDisplay, parseBRLCentsInput } from "@/hooks/useBRLInput";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { compressImage } from "@/lib/compressImage";
import {
  Trash2, Edit2, Package, PackageX, Pause, Play, ArrowRightLeft, Link2, X, Upload, Loader2, MoreVertical, ChevronDown, ChevronUp, Link as LinkIcon, Copy, ChefHat,
} from "lucide-react";
import CategoryProductFields from "@/components/CategoryProductFields";
import { BarcodeField } from "./BarcodeField";
import { useIsPdvOnlyStore } from "@/hooks/useIsPdvOnlyStore";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

// ---------- Upload helper ----------
const uploadProductImage = async (file: File): Promise<string | null> => {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { toast.error("Faça login primeiro"); return null; }
  const ext = file.name.split(".").pop()?.toLowerCase() || "png";
  if (!["png", "jpg", "jpeg", "webp"].includes(ext)) { toast.error("Use PNG, JPG ou WEBP."); return null; }
  const compressed = await compressImage(file, { maxDim: 1024, quality: 0.75, forceWebp: true }).catch(() => file);
  const finalExt = compressed.type === "image/webp" ? "webp" : (compressed.type === "image/png" ? "png" : "jpg");
  const filePath = `${user.id}/products/${Date.now()}.${finalExt}`;
  const { error } = await supabase.storage.from("store-assets").upload(filePath, compressed, { upsert: true });
  if (error) { toast.error("Erro ao enviar imagem"); return null; }
  const { data: urlData } = supabase.storage.from("store-assets").getPublicUrl(filePath);
  return urlData.publicUrl;
};

// ---------- Price helpers ----------
const formatPriceInput = (value: string) => {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? `R$ ${formatBRLDisplay(num)}` : "";
};
const normalizePriceInput = (value: string) => {
  const nextValue = parseBRLCentsInput(value);
  return nextValue > 0 ? nextValue.toFixed(2) : "";
};

// ---------- Product Form (estado 100% local) ----------
export interface ProductFormData {
  name: string;
  price: string;
  description: string;
  image_url: string;
  metadata: Record<string, any>;
  // Promoção editável no próprio formulário (antes só na aba Promoções).
  // Espelha as colunas promo_active/promo_price que a aba grava.
  promo_active?: boolean;
  promo_price?: string;
  // Código de barras (EAN) da embalagem — bipe/câmera no PDV.
  barcode?: string;
  // Código interno/SKU da loja (separado do EAN).
  internal_code?: string;
  // Custo de compra (product_costs; nunca aparece pro cliente).
  cost_price?: string;
  // Ativo/inativo (products.is_available).
  is_available?: boolean;
}
const EMPTY_FORM: ProductFormData = { name: "", price: "", description: "", image_url: "", metadata: {} };

// ---------- Vender por peso (PDV) ----------
const WeightToggleField = ({
  metadata,
  onChange,
}: {
  metadata: Record<string, any>;
  onChange: (m: Record<string, any>) => void;
}) => {
  const enabled = !!metadata?.sold_by_weight;
  const priceKg = Number(metadata?.price_per_kg ?? 0);
  const [display, setDisplay] = useState(priceKg > 0 ? formatBRLDisplay(priceKg) : "");

  const setEnabled = (v: boolean) => {
    const next: Record<string, any> = { ...metadata, sold_by_weight: v };
    if (!v) {
      delete next.price_per_kg;
      delete next.weight_unit;
    } else {
      next.weight_unit = "kg";
      // Produto por peso nasce com controle definido (ligado); desligar
      // depois é escolha visível no switch de estoque, com aviso.
      if (next.track_stock === undefined) next.track_stock = true;
    }
    onChange(next);
  };

  const setPricePerKg = (raw: string) => {
    if (!raw.replace(/\D/g, "")) {
      setDisplay("");
      onChange({ ...metadata, price_per_kg: 0, sold_by_weight: true, weight_unit: "kg" });
      return;
    }
    const n = parseBRLCentsInput(raw);
    setDisplay(formatBRLDisplay(n));
    onChange({ ...metadata, price_per_kg: n, sold_by_weight: true, weight_unit: "kg" });
  };

  const per100 = priceKg / 10;

  return (
    <div className="bg-background border border-border rounded-lg p-3 space-y-2">
      <label className="flex items-center justify-between gap-2 cursor-pointer">
        <span className="text-xs font-bold text-foreground">⚖️ Vender por peso (PDV)</span>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          className="h-4 w-4 accent-primary cursor-pointer"
        />
      </label>
      {enabled && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 bg-muted/40 px-3 py-2 rounded-lg border border-border focus-within:border-primary">
            <span className="text-muted-foreground font-bold text-xs">R$</span>
            <input
              type="text"
              inputMode="numeric"
              placeholder="0,00"
              value={display}
              onChange={(e) => setPricePerKg(e.target.value)}
              className="flex-1 min-w-0 bg-transparent focus:outline-none text-sm"
            />
            <span className="text-[11px] text-muted-foreground">por kg</span>
          </div>
          {priceKg > 0 && (
            <p className="text-[11px] text-muted-foreground">
              Equivale a <b>R$ {formatBRLDisplay(per100)}</b> a cada 100 g.
            </p>
          )}
          <p className="text-[10px] text-muted-foreground">
            No PDV o operador digita o peso em gramas e o sistema calcula o valor.
          </p>
        </div>
      )}
    </div>
  );
};

interface ProductFormInlineProps {
  initial?: ProductFormData;
  onSave: (data: ProductFormData) => void;
  onCancel: () => void;
  storeCategory?: string;
  storeId?: string;
  storeCategories?: string[];
  onChange?: (data: ProductFormData) => void;
  // No painel lateral (ProductSheetTeste), o Salvar mora num rodapé fixo:
  // o formulário esconde os próprios botões e registra o seu salvar.
  hideFooter?: boolean;
  /** Seletor de categoria/seção (vem do sheet, entra na ordem do form). */
  categorySlot?: React.ReactNode;
  onRegisterSave?: (fn: () => void) => void;
}

const CATEGORY_LABELS: Record<string, string> = {
  lanches: "🍔 Lanches",
  pizzas: "🍕 Pizzas",
  pasteis: "🥟 Pastéis",
  restaurante: "🍽️ Restaurante",
  bebidas: "🥤 Bebidas",
  doces: "🍰 Doces",
  mercado: "🛒 Mercado",
  farmacias: "💊 Farmácia",
  petshop: "🐾 Petshop",
  adegas: "🍷 Adegas",
  padaria: "🥖 Padaria",
  acai: "🍨 Açaí",
  sorvetes: "🍦 Sorvetes",
  hortifruti: "🥬 Hortifruti",
  salao: "💇 Salão",
  roupas: "👗 Roupas",
};

export const ProductFormInlineTeste = ({ initial, onSave, onCancel, storeCategory, storeId, storeCategories, onChange, hideFooter, onRegisterSave, categorySlot }: ProductFormInlineProps) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [form, setForm] = useState<ProductFormData>(initial || EMPTY_FORM);
  // Tela 3, item 7: erro INLINE. "attempted" marca que o lojista tentou
  // salvar; os erros aparecem junto aos campos, sem mudar o fluxo: o
  // onSave continua sendo chamado e o gate segue no MenuBuilderTeste.
  const [attempted, setAttempted] = useState(false);
  const nameError = attempted && !form.name.trim() ? "Preencha o nome do produto" : undefined;
  const priceError =
    attempted &&
    (!form.price || Number(form.price) <= 0) &&
    !((form.metadata as any)?.sold_by_weight && Number((form.metadata as any)?.price_per_kg ?? 0) > 0)
      ? "Preencha o preço do produto"
      : undefined;
  const weightError =
    attempted && (form.metadata as any)?.sold_by_weight && !(Number((form.metadata as any)?.price_per_kg ?? 0) > 0)
      ? "Defina o preço por kg para vender por peso"
      : undefined;
  const handleSave = () => {
    setAttempted(true);
    // Foco no primeiro erro, na ordem do formulário.
    const firstErrorId = !form.name.trim()
      ? "product-name-teste"
      : (!form.price || Number(form.price) <= 0) &&
          !((form.metadata as any)?.sold_by_weight && Number((form.metadata as any)?.price_per_kg ?? 0) > 0)
        ? "product-price-teste"
        : null;
    if (firstErrorId) {
      requestAnimationFrame(() => document.getElementById(firstErrorId)?.focus());
    }
    onSave(form);
  };

  // Promoção no formulário: mesmo padrão de máscara de centavos do preço.
  const [promoDisplay, setPromoDisplay] = useState(
    initial?.promo_price ? formatBRLDisplay(Number(initial.promo_price)) : ""
  );
  const promoOn = !!form.promo_active;
  const promoValue = Number(form.promo_price || 0);
  const baseValue = Number(form.price || 0);
  const promoError =
    attempted && promoOn && (!(promoValue > 0) || (baseValue > 0 && promoValue >= baseValue))
      ? "O preço da promoção precisa ser menor que o preço normal"
      : undefined;
  const promoDiscount =
    promoOn && promoValue > 0 && baseValue > promoValue
      ? Math.round((1 - promoValue / baseValue) * 100)
      : 0;
  const handlePromoPriceChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    if (!raw.replace(/\D/g, "")) {
      setPromoDisplay("");
      setForm((p) => ({ ...p, promo_price: "" }));
      return;
    }
    const n = parseBRLCentsInput(raw);
    setPromoDisplay(formatBRLDisplay(n));
    setForm((p) => ({ ...p, promo_price: n.toFixed(2) }));
  };

  // Registra o salvar para o rodapé fixo do painel lateral, sempre com o
  // estado mais recente do formulário.
  useEffect(() => {
    onRegisterSave?.(handleSave);
  });

  const availableCategories = (storeCategories && storeCategories.length > 0)
    ? Array.from(new Set(storeCategories.filter(Boolean)))
    : (storeCategory ? [storeCategory] : []);
  const effectiveCategory: string | undefined =
    (form.metadata as any)?.product_category
    || (availableCategories.length > 0 ? availableCategories[0] : storeCategory);

  useEffect(() => { onChange?.(form); }, [form, onChange]);

  // Em lojas multi-categoria, garante que `metadata.product_category` seja
  // gravado no produto mesmo que o usuário NÃO abra o seletor — sem isso,
  // "Monte a Pizza" no PDV nunca acha produtos (o filtro exige a tag).
  useEffect(() => {
    if (availableCategories.length <= 1) return;
    const current = (form.metadata as any)?.product_category;
    if (current) return;
    const initialCat = availableCategories[0];
    if (!initialCat) return;
    setForm((p) => ({ ...p, metadata: { ...(p.metadata || {}), product_category: initialCat } }));
  }, [availableCategories, form.metadata]);
  
  // Estado local para o display do preço para evitar saltos e fechamento do teclado
  const [priceDisplay, setPriceDisplay] = useState(
    initial?.price ? formatBRLDisplay(Number(initial.price)) : ""
  );
  const isPdvOnlyStore = useIsPdvOnlyStore(storeId);
  const [costDisplay, setCostDisplay] = useState(
    initial?.cost_price ? formatBRLDisplay(Number(initial.cost_price)) : ""
  );
  const handleCostChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    if (!raw.replace(/\D/g, "")) {
      setCostDisplay("");
      setForm((p) => ({ ...p, cost_price: "" }));
      return;
    }
    const n = parseBRLCentsInput(raw);
    setCostDisplay(formatBRLDisplay(n));
    setForm((p) => ({ ...p, cost_price: n.toFixed(2) }));
  };
  // Loja Somente PDV, produto novo: nasce "Somente PDV" ligado e com
  // controle de estoque ligado — aparece no caixa sem caçar switch.
  useEffect(() => {
    if (!isPdvOnlyStore) return;
    setForm((p) => {
      const meta = (p.metadata || {}) as Record<string, any>;
      // Loja Somente PDV: canal travado no PDV, abrir e salvar não muda.
      if (meta.pdv_only === true && (initial || meta.track_stock !== undefined)) return p;
      return { ...p, metadata: { ...meta, pdv_only: true, track_stock: meta.track_stock ?? true } };
    });
  }, [initial, isPdvOnlyStore]);

  // Se houver override de preço por tamanho, o preço base do produto vira o MENOR override.
  useEffect(() => {
    const ov = (form.metadata?.pizza_size_overrides || {}) as Record<string, number>;
    const vals = Object.values(ov).map((v) => Number(v)).filter((n) => n > 0);
    if (!vals.length) return;
    const min = Math.min(...vals);
    const current = Number(form.price) || 0;
    if (Math.abs(current - min) < 0.005) return;
    setForm((p) => ({ ...p, price: min.toFixed(2) }));
    setPriceDisplay(formatBRLDisplay(min));
  }, [form.metadata?.pizza_size_overrides, form.price]);

  const handlePriceChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    if (!raw.replace(/\D/g, "")) {
      setPriceDisplay("");
      setForm(p => ({ ...p, price: "" }));
      return;
    }
    const n = parseBRLCentsInput(raw);
    const newDisplay = formatBRLDisplay(n);
    setPriceDisplay(newDisplay);
    setForm(p => ({ ...p, price: n.toFixed(2) }));
  };

  const handleRemoveImage = () => {
    const updatedForm = { ...form, image_url: "" };
    setForm(updatedForm);
    if (initial) onSave(updatedForm);
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    const url = await uploadProductImage(file);
    if (url) {
      const updatedForm = { ...form, image_url: url };
      setForm(updatedForm);
      if (initial) onSave(updatedForm);
    }
    setUploading(false);
  };

  return (
    <div className="bg-secondary/50 border border-border rounded-xl p-4 space-y-3">
      <div className="space-y-1.5">
        <label htmlFor="product-name-teste" className="text-sm font-bold text-foreground">Nome do produto *</label>
        <input
          id="product-name-teste"
          type="text"
          placeholder={isPdvOnlyStore ? "Ex.: Arroz 5kg" : "Nome do produto *"}
          value={form.name}
          onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
          aria-invalid={!!nameError}
          className={`w-full bg-background text-foreground px-3 py-2.5 rounded-lg text-sm border focus:border-primary focus:outline-none font-medium ${nameError ? "border-destructive" : "border-border"}`}
        />
        {nameError && <p role="alert" className="text-sm font-medium text-destructive">{nameError}</p>}
      </div>
      {/* EAN + código interno lado a lado no PC, empilhados no mobile */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="min-w-0">
      <BarcodeField
        value={form.barcode || ""}
        onChange={(barcode) => setForm((p) => ({ ...p, barcode }))}
      />
      </div>

      {/* Código interno/SKU: produto sem código de fábrica */}
      <div className="space-y-1.5 min-w-0">
        <label htmlFor="product-internal-code" className="text-sm font-bold text-foreground">Código interno (opcional)</label>
        <input
          id="product-internal-code"
          type="text"
          placeholder="Ex.: ARROZ5 (código da sua loja)"
          value={form.internal_code || ""}
          onChange={(e) => setForm((p) => ({ ...p, internal_code: e.target.value }))}
          className="w-full bg-background text-foreground px-3 py-2.5 rounded-lg text-sm border border-border focus:border-primary focus:outline-none font-medium"
        />
        <p className="text-xs text-muted-foreground">Diferente do código de barras: é o código que a sua loja inventa. Também encontra o produto no caixa.</p>
      </div>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="space-y-1.5 min-w-0">
        <label htmlFor="product-price-teste" className="text-sm font-bold text-foreground">Preço</label>
        <div className={`flex items-center gap-1.5 bg-background text-foreground px-3 py-2.5 rounded-lg text-sm border focus-within:border-primary ${priceError ? "border-destructive" : "border-border"}`}>
          <span className="text-muted-foreground font-bold">R$</span>
          <input
            id="product-price-teste"
            type="text"
            placeholder="0,00"
            value={priceDisplay}
            onChange={handlePriceChange}
            aria-invalid={!!priceError}
            className="flex-1 min-w-0 bg-transparent focus:outline-none"
            inputMode="numeric"
          />
        </div>
        {priceError && <p role="alert" className="text-sm font-medium text-destructive">{priceError}</p>}
      </div>

      {/* Custo + margem automática (nunca aparece pro cliente) */}
      <div className="space-y-1.5">
        <label htmlFor="product-cost" className="text-sm font-bold text-foreground">Custo (opcional)</label>
        <div className="flex items-center gap-1.5 bg-background text-foreground px-3 py-2.5 rounded-lg text-sm border border-border focus-within:border-primary">
          <span className="text-muted-foreground font-bold">R$</span>
          <input
            id="product-cost"
            type="text"
            placeholder="0,00"
            value={costDisplay}
            onChange={handleCostChange}
            className="flex-1 min-w-0 bg-transparent focus:outline-none"
            inputMode="decimal"
          />
        </div>
        {Number(form.cost_price || 0) > 0 && Number(form.price || 0) > 0 ? (
          <p className="text-xs text-muted-foreground">
            Margem: <b className="text-foreground">{formatBRL(Number(form.price) - Number(form.cost_price))}</b>
            {" "}({Math.round(((Number(form.price) - Number(form.cost_price)) / Number(form.price)) * 100)}% do preço de venda). O custo não aparece pro cliente.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">Quanto você paga no produto. Com custo, os relatórios mostram o lucro. Não aparece pro cliente.</p>
        )}
      </div>
      </div>
      {/* Unidade de venda */}
      <div className="space-y-1.5">
        <label htmlFor="product-unit" className="text-sm font-bold text-foreground">Unidade</label>
        <select
          id="product-unit"
          value={String((form.metadata as any)?.unit || "un")}
          onChange={(e) => {
            const unit = e.target.value;
            setForm((p) => ({
              ...p,
              metadata: {
                ...(p.metadata || {}),
                unit,
                ...(unit === "kg"
                  ? {
                      sold_by_weight: true,
                      weight_unit: "kg",
                      price_per_kg: Number(p.price || 0),
                      // Por peso nasce com controle definido; o switch
                      // abaixo mostra e permite desligar com aviso.
                      track_stock: true,
                    }
                  : { sold_by_weight: false }),
              },
            }));
          }}
          className="w-full bg-background text-foreground px-3 py-2.5 rounded-lg text-sm border border-border focus:border-primary focus:outline-none"
        >
          <option value="un">un — unidade</option>
          <option value="kg">kg — quilo (vende por peso no caixa)</option>
          <option value="g">g — grama</option>
          <option value="L">L — litro</option>
          <option value="ml">ml — mililitro</option>
          <option value="caixa">caixa</option>
          <option value="pacote">pacote</option>
        </select>
        {String((form.metadata as any)?.unit || "un") === "kg" && (
          <p className="text-xs text-muted-foreground">Preço acima é o preço do quilo; no caixa o peso entra na venda. O controle de estoque nasce ligado em kg — confira a quantidade inicial abaixo.</p>
        )}
      </div>
      {/* Controle de estoque - simples */}
      <div className="bg-muted/50 rounded-lg p-3 space-y-2">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-bold">Controlar estoque</p>
            <p className="text-xs text-muted-foreground">Baixa sozinho a cada venda</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={!!(form.metadata as any)?.track_stock}
            onClick={() => setForm((p) => ({
              ...p,
              metadata: { ...(p.metadata || {}), track_stock: !(p.metadata as any)?.track_stock }
            }))}
            className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors shrink-0 ${!!(form.metadata as any)?.track_stock ? "bg-green-600" : "bg-gray-300"}`}
          >
            <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${!!(form.metadata as any)?.track_stock ? "translate-x-6" : "translate-x-1"}`} />
          </button>
        </div>
        {!!(form.metadata as any)?.sold_by_weight &&
          !(form.metadata as any)?.track_stock && (
            <p role="alert" className="rounded-lg border border-border bg-background px-3 py-2 text-xs font-bold leading-relaxed text-foreground">
              Produto por peso sem controle de estoque: a venda não baixa
              kg nenhum e o sistema não avisa quando acabar.
            </p>
          )}
        {true && (
          <div className="space-y-2 pt-1">
            {(form.metadata as any)?.current_stock !== undefined ? (
              /* Modo edição: mostra estoque atual (somente leitura) */
              <div className="bg-background rounded-lg p-3 border">
                <p className="text-xs text-muted-foreground">Estoque atual</p>
                <p className="text-2xl font-bold">
                  {(form.metadata as any).current_stock}{" "}
                  <span className="text-sm font-normal">
                    {(form.metadata as any)?.sold_by_weight ? "kg" : "unidades"}
                  </span>
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  Para ajustar, use a aba <strong>Estoque</strong>
                </p>
              </div>
            ) : (
              /* Modo criação: permite definir estoque inicial */
              <div>
                <label className="text-xs font-medium">
                  {(form.metadata as any)?.sold_by_weight
                    ? "Quantos kg tem agora?"
                    : "Quantas tem agora?"}
                </label>
                <input
                  type="number"
                  min="0"
                  value={(form.metadata as any)?.initial_stock || ""}
                  onChange={(e) => setForm((p) => ({
                    ...p,
                    metadata: { ...(p.metadata || {}), initial_stock: e.target.value }
                  }))}
                  placeholder={(form.metadata as any)?.sold_by_weight ? "Ex: 12,5" : "Ex: 50"}
                  className="w-full bg-background px-3 py-2.5 rounded-lg text-base border border-border focus:border-primary focus:outline-none"
                />
              </div>
            )}
            <div>
              <label className="text-xs font-medium">
                {(form.metadata as any)?.sold_by_weight
                  ? "Avisar quando chegar em (kg)"
                  : "Avisar quando chegar em"}
              </label>
              <input
                type="number"
                min="0"
                value={(form.metadata as any)?.min_stock || ""}
                onChange={(e) => setForm((p) => ({
                  ...p,
                  metadata: { ...(p.metadata || {}), min_stock: e.target.value }
                }))}
                placeholder={(form.metadata as any)?.sold_by_weight ? "Ex: 2" : "Ex: 10"}
                className="w-full bg-background px-3 py-2.5 rounded-lg text-base border border-border focus:border-primary focus:outline-none"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Vamos avisar quando faltar pouco
              </p>
            </div>
          </div>
        )}
      
        <div className="flex items-center justify-between pt-1">
          <p className="text-sm font-bold">Vender mesmo sem estoque?</p>
          <button
            type="button"
            role="switch"
            aria-checked={!!(form.metadata as any)?.allow_oversell}
            aria-label="Vender mesmo sem estoque"
            onClick={() => setForm((p) => ({ ...p, metadata: { ...(p.metadata || {}), allow_oversell: !(p.metadata as any)?.allow_oversell } }))}
            className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors shrink-0 ${!!(form.metadata as any)?.allow_oversell ? "bg-green-600" : "bg-gray-300"}`}
          >
            <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${!!(form.metadata as any)?.allow_oversell ? "translate-x-6" : "translate-x-1"}`} />
          </button>
        </div>
      </div>
      {categorySlot}
      {/* Onde aparece: loja Somente PDV não tem delivery — travado. */}
      {isPdvOnlyStore ? (
        <div className="bg-muted/50 rounded-lg p-3 space-y-1">
          <p className="text-sm font-bold">Onde aparece: somente no PDV</p>
          <p className="text-xs text-muted-foreground">Delivery não faz parte deste plano. O produto aparece só no caixa.</p>
        </div>
      ) : (
      <div className="bg-muted/50 rounded-lg p-3 space-y-2">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-bold">Onde vende: somente no PDV</p>
            <p className="text-xs text-muted-foreground">Aparece só no caixa — some da loja online e dos apps</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={!!(form.metadata as any)?.pdv_only}
            onClick={() => setForm((p) => ({
              ...p,
              metadata: { ...(p.metadata || {}), pdv_only: !(p.metadata as any)?.pdv_only }
            }))}
            className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors shrink-0 ${!!(form.metadata as any)?.pdv_only ? "bg-green-600" : "bg-gray-300"}`}
          >
            <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${!!(form.metadata as any)?.pdv_only ? "translate-x-6" : "translate-x-1"}`} />
          </button>
        </div>
      </div>

            )}

      {/* Tela 3, item 4: foto em DESTAQUE — primeiro bloco do formulário. */}
      <div className="rounded-xl border-2 border-dashed border-primary/40 bg-primary/5 p-3 space-y-2">
        <label className="text-sm font-bold text-foreground">Foto do produto (opcional)</label>
        <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={handleFileSelect} className="hidden" />
        {form.image_url ? (
          <div className="flex items-center gap-3">
            <img loading="lazy" decoding="async" src={form.image_url} alt="" className="w-20 h-20 rounded-xl object-cover flex-shrink-0" />
            <div className="flex flex-col items-start gap-1">
              <button type="button" onClick={() => fileInputRef.current?.click()} className="text-primary text-sm font-bold hover:underline">Trocar foto</button>
              <button type="button" onClick={handleRemoveImage} className="text-destructive text-sm hover:underline">Remover foto</button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="w-full flex items-center justify-center gap-2 bg-background text-foreground px-3 py-3.5 rounded-xl text-sm font-bold border border-border hover:border-primary hover:text-primary transition-colors"
          >
            {uploading ? <><Loader2 className="h-4 w-4 animate-spin" /> Enviando...</> : <><Upload className="h-4 w-4" /> Adicionar foto do produto</>}
          </button>
        )}
        <p className="text-xs text-muted-foreground">PNG, JPG ou WEBP. Produto sem foto vende igual no caixa.</p>
      </div>
      <div className="space-y-1.5">
        <label htmlFor="product-description-teste" className="text-sm font-bold text-foreground">Descrição (opcional)</label>
        <input
          id="product-description-teste"
          type="text"
          placeholder={isPdvOnlyStore ? "Ex.: pacote de 5kg (opcional)" : "Ex.: Açaí 500ml com leite ninho e morango"}
          value={form.description}
          onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
          className="w-full bg-background text-foreground px-3 py-2.5 rounded-lg text-sm border border-border focus:border-primary focus:outline-none"
        />
      </div>

      {/* Ativo/inativo */}
      <div className="bg-muted/50 rounded-lg p-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-bold">Produto ativo</p>
            <p className="text-xs text-muted-foreground">Desligado, ele some do caixa até você ligar de novo</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={form.is_available !== false}
            aria-label="Produto ativo"
            onClick={() => setForm((p) => ({ ...p, is_available: p.is_available === false }))}
            className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors shrink-0 ${form.is_available !== false ? "bg-green-600" : "bg-gray-300"}`}
          >
            <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${form.is_available !== false ? "translate-x-6" : "translate-x-1"}`} />
          </button>
        </div>
      </div>

      {/* Raros recolhidos: promoção, validade, bebida alcoólica, categorias especiais */}
      <details className="bg-muted/50 rounded-lg p-3">
        <summary className="text-sm font-bold cursor-pointer">Mais opções</summary>
        <div className="space-y-3 pt-3">
      {/* Promoção: liga/desliga e preço promocional aqui mesmo (antes era
          preciso sair do produto e caçar a aba Promoções). */}
      <div className="bg-muted/50 rounded-lg p-3 space-y-2">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-bold">Produto em promoção</p>
            <p className="text-xs text-muted-foreground">O cliente vê o preço novo e o antigo riscado</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={promoOn}
            aria-label="Produto em promoção"
            onClick={() => setForm((p) => ({ ...p, promo_active: !p.promo_active }))}
            className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors shrink-0 ${promoOn ? "bg-green-600" : "bg-gray-300"}`}
          >
            <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${promoOn ? "translate-x-6" : "translate-x-1"}`} />
          </button>
        </div>
        {promoOn && (
          <div className="space-y-1.5 pt-1">
            <label htmlFor="product-promo-price-teste" className="text-xs font-medium">Preço da promoção</label>
            <div className={`flex items-center gap-1.5 bg-background text-foreground px-3 py-2.5 rounded-lg text-sm border focus-within:border-primary ${promoError ? "border-destructive" : "border-border"}`}>
              <span className="text-muted-foreground font-bold">R$</span>
              <input
                id="product-promo-price-teste"
                type="text"
                placeholder="0,00"
                value={promoDisplay}
                onChange={handlePromoPriceChange}
                aria-invalid={!!promoError}
                className="flex-1 min-w-0 bg-transparent focus:outline-none"
                inputMode="numeric"
              />
            </div>
            {promoError && <p role="alert" className="text-sm font-medium text-destructive">{promoError}</p>}
            {promoDiscount > 0 && (
              <p className="text-xs text-muted-foreground">
                Desconto de <b className="text-foreground">{promoDiscount}%</b> — o cliente economiza <b className="text-foreground">{formatBRL(baseValue - promoValue)}</b>
              </p>
            )}
          </div>
        )}
      </div>
      {availableCategories.length > 1 && (
        <div className="space-y-1">
          <label htmlFor="product-category" className="text-xs font-bold text-foreground/70">Categoria do produto</label>
          <select
            id="product-category"
            value={effectiveCategory || ""}
            onChange={(e) => setForm((p) => ({ ...p, metadata: { ...(p.metadata || {}), product_category: e.target.value } }))}
            className="w-full bg-background text-foreground px-3 py-2.5 rounded-lg text-sm border border-border focus:border-primary focus:outline-none"
          >
            {availableCategories.map((c) => (
              <option key={c} value={c}>{CATEGORY_LABELS[c] || c}</option>
            ))}
          </select>
          <p className="text-[10px] text-muted-foreground">Escolha a qual categoria da loja este produto pertence.</p>
        </div>
      )}

      {effectiveCategory && (
        <CategoryProductFields
          category={effectiveCategory}
          metadata={form.metadata || {}}
          onChange={(metadata: Record<string, any>) => setForm((p) => ({ ...p, metadata }))}
          onNameChange={(name: string) => {
            // Só preenche o nome se estiver vazio (não sobrescreve edição manual)
            setForm((p) => ({ ...p, name: p.name.trim() ? p.name : name }));
          }}

          storeId={storeId}
        />
      )}

      {weightError && <p role="alert" className="text-sm font-medium text-destructive">{weightError}</p>}

      {/* Por peso: criar é na tela do PDV ("Novo produto por peso"); aqui
          só aparece para quem JÁ é por peso, para editar o preço do kg. */}
      {!!(form.metadata as any)?.sold_by_weight && (
        <WeightToggleField
          metadata={form.metadata || {}}
          onChange={(metadata) => setForm((p) => ({ ...p, metadata }))}
        />
      )}


          <div className="space-y-1.5">
            <label htmlFor="product-valid-until" className="text-sm font-bold text-foreground">Validade (opcional)</label>
            <input
              id="product-valid-until"
              type="date"
              value={String((form.metadata as any)?.valid_until || "")}
              onChange={(e) => setForm((p) => ({ ...p, metadata: { ...(p.metadata || {}), valid_until: e.target.value || undefined } }))}
              className="w-full bg-background text-foreground px-3 py-2.5 rounded-lg text-sm border border-border focus:border-primary focus:outline-none"
            />
          </div>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-bold">Bebida alcoólica</p>
              <p className="text-xs text-muted-foreground">Marca o produto como bebida com álcool</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={!!(form.metadata as any)?.alcoholic}
              aria-label="Bebida alcoólica"
              onClick={() => setForm((p) => ({ ...p, metadata: { ...(p.metadata || {}), alcoholic: !(p.metadata as any)?.alcoholic } }))}
              className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors shrink-0 ${!!(form.metadata as any)?.alcoholic ? "bg-green-600" : "bg-gray-300"}`}
            >
              <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${!!(form.metadata as any)?.alcoholic ? "translate-x-6" : "translate-x-1"}`} />
            </button>
          </div>
        </div>
      </details>
      {!hideFooter && (
        <div className="flex gap-2 pt-1">
          <AdminButtonTeste type="button" onClick={handleSave} className="flex-1">
            Salvar Produto
          </AdminButtonTeste>
          <AdminButtonTeste type="button" variant="ghost" onClick={onCancel}>
            Cancelar
          </AdminButtonTeste>
        </div>
      )}
    </div>
  );
};

// ---------- Product Card ----------
interface ProductCardProps {
  product: any;
  sections: any[];
  addonGroups: any[];
  linkedGroups: any[];
  storeAddonGroups: any[];
  linkedGroupIds: string[];
  selected: boolean;
  onToggleSelect: () => void;
  onLinkGroup: (gId: string) => void;
  onUnlinkGroup: (gId: string) => void;
  showLinkAddon: boolean;
  setShowLinkAddon: (v: boolean) => void;
  onToggleAvailable: () => void;
  onToggleOutOfStock: () => void;
  onDelete: () => void;
  onEdit: () => void;
  onDuplicate?: () => void;
  onCopyLink?: () => void;
  onOpenRecipe?: () => void;
  isEditing: boolean;
  initialEditForm?: ProductFormData;
  onSaveEdit: (data: ProductFormData) => void;
  onCancelEdit: () => void;
  showAddonForm: boolean;
  setShowAddonForm: (v: boolean) => void;
  addonGroupForm: { name: string; min_select: string; max_select: string };
  setAddonGroupForm: (f: any) => void;
  onAddAddonGroup: () => void;
  onDeleteAddonGroup: (id: string) => void;
  showAddonItemForm: string | null;
  setShowAddonItemForm: (v: string | null) => void;
  addonItemForm: { name: string; price: string };
  setAddonItemForm: (f: any) => void;
  onAddAddonItem: (groupId: string) => void;
  onDeleteAddonItem?: (id: string) => void;
  storeCategory?: string;
  storeId?: string;
  storeCategories?: string[];
  isMoving: boolean;
  onStartMove: () => void;
  onCancelMove: () => void;
  onMoveProduct: (productId: string, targetSectionId: string | null) => void;
}

/** Selo de status do produto (Tela 3, item 1) no vocabulário da Tela 1:
 *  Ativo = "entregue" (verde), Pausado = "neutro" (cinza — regra do
 *  Renner 2026-11-01: nada de âmbar/amarelo em layout),
 *  Esgotado = "novo" (vermelho). Precedência igual à original: pausado
 *  vence esgotado quando os dois estão marcados. */
const getProductStatusTeste = (product: any): { variant: "entregue" | "neutro" | "novo"; label: string } => {
  const isOOS = !!product?.metadata?.out_of_stock;
  if (isOOS && product.is_available) return { variant: "novo", label: "Esgotado" };
  if (!product.is_available) return { variant: "neutro", label: "Pausado" };
  return { variant: "entregue", label: "Ativo" };
};

const ProductCardTesteImpl = (props: ProductCardProps) => {
  const {
    product, sections, addonGroups, linkedGroups, storeAddonGroups, linkedGroupIds,
    selected, onToggleSelect, onLinkGroup, onUnlinkGroup, showLinkAddon, setShowLinkAddon,
    onToggleAvailable, onToggleOutOfStock, onDelete, onEdit, onDuplicate, onOpenRecipe, isEditing, initialEditForm, onSaveEdit, onCancelEdit,
    onCopyLink,
    showAddonForm, setShowAddonForm, addonGroupForm, setAddonGroupForm,
    onAddAddonGroup, onDeleteAddonGroup, showAddonItemForm, setShowAddonItemForm,
    addonItemForm, setAddonItemForm, onAddAddonItem, onDeleteAddonItem,
    storeCategory, storeId, storeCategories, isMoving, onStartMove, onCancelMove, onMoveProduct,
  } = props;

  const isOOS = !!product?.metadata?.out_of_stock;
  const [showAddonActions, setShowAddonActions] = useState(false);
  const isPdvOnlyStore = useIsPdvOnlyStore(storeId);
  const hasAnyAddons = (linkedGroups?.length || 0) + (addonGroups?.length || 0) > 0;
  // Adicionais recolhidos por padrão: a lista sempre expandida deixava o
  // cartão 2-3x mais alto que os vizinhos e quebrava a grade.
  const [addonsOpen, setAddonsOpen] = useState(false);
  const totalAddonGroups = (linkedGroups?.length || 0) + (addonGroups?.length || 0);
  const totalAddonItems = [...(linkedGroups || []), ...(addonGroups || [])].reduce(
    (acc: number, g: any) => acc + (g.addon_items?.length || 0),
    0,
  );

  if (isEditing) {
    return (
      <ProductFormInlineTeste
        initial={initialEditForm}
        onSave={onSaveEdit}
        onCancel={onCancelEdit}
        storeCategory={storeCategory}
        storeId={storeId}
        storeCategories={storeCategories}
      />
    );
  }

  return (
    <div className={`bg-background rounded-xl p-3 border transition-all ${selected ? "border-primary ring-1 ring-primary" : isOOS ? "border-destructive/40" : "border-border"} ${!product.is_available ? "bg-muted/40" : ""} ${isMoving ? "ring-2 ring-primary" : ""}`}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelect}
          className="mt-1 h-4 w-4 accent-primary cursor-pointer flex-shrink-0 self-start"
          aria-label="Selecionar produto"
        />
        {product.image_url ? (
          <img loading="lazy" decoding="async" src={product.image_url} alt={product.name} className={`w-full h-28 sm:w-[72px] sm:h-[72px] rounded-lg object-cover flex-shrink-0${!product.is_available ? " opacity-60 grayscale" : ""}`} />
        ) : (
          <button
            type="button"
            onClick={onEdit}
            aria-label="Adicionar foto"
            title="Adicionar foto"
            className={`w-full h-28 sm:w-[72px] sm:h-[72px] rounded-lg bg-muted flex items-center justify-center flex-shrink-0 border border-dashed border-border hover:bg-muted/70 transition-colors${!product.is_available ? " opacity-60" : ""}`}
          >
            <Package className="h-6 w-6 text-muted-foreground/50" />
          </button>
        )}
        <div className={`flex-1 min-w-0${!product.is_available ? " opacity-60" : ""}`}>
          <h4 className="text-sm font-bold text-foreground line-clamp-2 break-words">{product.name}</h4>
          <div className="flex items-center gap-1.5 flex-wrap mt-1">
            {(() => {
              const status = getProductStatusTeste(product);
              return <AdminBadgeTeste variant={status.variant}>{status.label}</AdminBadgeTeste>;
            })()}
            {(product.metadata as any)?.pdv_only && (
              <span className="text-[10px] font-bold uppercase bg-primary text-primary-foreground px-1.5 py-0.5 rounded">Somente PDV</span>
            )}
            {product.promo_active && Number(product.promo_price) > 0 && (
              <span className="text-[10px] font-bold uppercase bg-primary text-primary-foreground px-1.5 py-0.5 rounded">Promoção</span>
            )}
          </div>
          {product.description && <p className="text-xs text-muted-foreground line-clamp-2">{product.description}</p>}
          {/* Tela 3, item 6: o card mostra a seção do produto. */}
          <p className="text-xs text-muted-foreground">
            {isPdvOnlyStore ? "Categoria:" : "Seção:"}{" "}
            <span className="font-bold text-foreground">
              {sections?.find((s: any) => s.id === product.section_id)?.name || (isPdvOnlyStore ? "Sem categoria" : "Sem seção")}
            </span>
          </p>
          {(product.barcode || product.internal_code || product.metadata?.internal_code) && (
            <p className="text-xs text-muted-foreground break-all">
              {product.barcode ? <>Cód. barras: <span className="font-bold text-foreground">{product.barcode}</span></> : null}
              {product.barcode && (product.internal_code || product.metadata?.internal_code) ? " · " : null}
              {(product.internal_code || product.metadata?.internal_code) ? <>Cód. interno: <span className="font-bold text-foreground">{product.internal_code || product.metadata?.internal_code}</span></> : null}
            </p>
          )}
          {(() => {
            const st = (product as any)._stock;
            if (!st?.track_stock) return null;
            const q = Number(st.quantity ?? 0);
            const low = q <= Number(st.min_quantity ?? 0);
            return (
              <p className={`text-xs ${low ? "font-bold text-destructive" : "text-muted-foreground"}`}>
                Estoque: <span className="font-bold">{q} un</span>{low ? " — acabando" : ""}
              </p>
            );
          })()}
        </div>
      </div>
      {/* Preço + ações em linha própria, na largura toda do card: a linha
          antiga dividia espaço com a foto e o botão ⋮ ficava cortado. */}
      <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-1 mt-2">
            <span className={!product.is_available ? "opacity-60" : undefined}>
            {product.promo_active && Number(product.promo_price) > 0 ? (
              <span className="flex items-baseline gap-1.5 min-w-0">
                <AdminMoneyTeste value={formatBRL(Number(product.promo_price))} className="text-primary font-black" />
                <span className="text-xs text-muted-foreground line-through">{formatBRL(Number(product.price))}</span>
              </span>
            ) : (product as any).sold_by_weight || (product.metadata as any)?.sold_by_weight ? (
              <AdminMoneyTeste
                value={`${formatBRL(Number((product as any).price_per_kg ?? (product.metadata as any)?.price_per_kg ?? product.price))}/kg`}
                className="text-primary font-black"
              />
            ) : (
              <AdminMoneyTeste value={formatBRL(Number(product.price))} className="text-primary font-black" />
            )}
            </span>
            <div className="flex items-center gap-0.5 flex-shrink-0">
              {/* Tela 3, item 2: pausar em 1 toque, sem abrir o menu. */}
              <button
                onClick={onToggleAvailable}
                className="inline-flex items-center gap-1 px-2 py-2 rounded-lg hover:bg-muted transition-colors text-xs font-bold text-foreground"
                title={product.is_available ? "Pausar produto" : "Reativar produto"}
              >
                {product.is_available ? (
                  <><Pause className="h-4 w-4" /> Pausar</>
                ) : (
                  <><Play className="h-4 w-4 text-primary" /> Reativar</>
                )}
              </button>
              {/* Tela 3, item 3: "Editar" com rótulo visível. */}
              <button onClick={onEdit} className="inline-flex items-center gap-1 px-2 py-2 rounded-lg hover:bg-muted transition-colors text-xs font-bold text-foreground" title="Editar produto">
                <Edit2 className="h-4 w-4" /> Editar
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="p-2 rounded-lg hover:bg-muted transition-colors" title="Mais ações">
                    <MoreVertical className="h-4 w-4 text-muted-foreground" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  {/* Pausar/Reativar já é botão direto no card — fora do menu
                      para não duplicar a mesma ação. */}
                  <DropdownMenuItem onClick={onToggleOutOfStock}>
                    {isOOS
                      ? <><Package className="h-4 w-4 mr-2 text-primary" /> Repor estoque</>
                      : <><PackageX className="h-4 w-4 mr-2 text-destructive" /> Marcar esgotado</>}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onStartMove}>
                    <ArrowRightLeft className="h-4 w-4 mr-2 text-muted-foreground" /> {isPdvOnlyStore ? "Mover de categoria" : "Mover de seção"}
                  </DropdownMenuItem>
                  {onOpenRecipe && (
                    <DropdownMenuItem onClick={onOpenRecipe}>
                      <ChefHat className="h-4 w-4 mr-2 text-orange-600" /> Ficha técnica
                    </DropdownMenuItem>
                  )}
                  {onDuplicate && (
                    <DropdownMenuItem onClick={onDuplicate}>
                      <Copy className="h-4 w-4 mr-2 text-muted-foreground" /> Duplicar produto
                    </DropdownMenuItem>
                  )}
                  {onCopyLink && (
                    <DropdownMenuItem onClick={onCopyLink}>
                      <LinkIcon className="h-4 w-4 mr-2 text-muted-foreground" /> Copiar link público
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={onDelete} className="text-destructive focus:text-destructive">
                    <Trash2 className="h-4 w-4 mr-2" /> Excluir produto
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
      </div>

      {/* Move to section picker */}
      {isMoving && sections && sections.length > 0 && (
        <div className="mt-3 bg-primary/5 border border-primary/20 rounded-lg p-3 space-y-1.5">
          <p className="text-xs font-bold text-primary">Mover para:</p>
          <div className="flex flex-wrap gap-1.5">
            {product.section_id && (
              <button onClick={() => onMoveProduct(product.id, null)} className="text-xs bg-muted text-muted-foreground px-3 py-1.5 rounded-lg hover:bg-muted/80 transition-colors">
                {isPdvOnlyStore ? "Sem categoria" : "Sem Seção"}
              </button>
            )}
            {sections.filter((s: any) => s.id !== product.section_id).map((s: any) => (
              <button key={s.id} onClick={() => onMoveProduct(product.id, s.id)} className="text-xs bg-primary/10 text-primary px-3 py-1.5 rounded-lg hover:bg-primary/20 transition-colors font-medium">
                {s.name}
              </button>
            ))}
          </div>
          <button onClick={onCancelMove} className="text-xs text-muted-foreground hover:text-foreground mt-1">Cancelar</button>
        </div>
      )}

      {/* Resumo dos adicionais: recolhido por padrão, com a contagem.
          Um toque abre a edição (blocos abaixo). */}
      {!isPdvOnlyStore && hasAnyAddons && (
        <button
          type="button"
          onClick={() => setAddonsOpen((v) => !v)}
          aria-expanded={addonsOpen}
          className="mt-2 flex w-full items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs font-bold text-foreground transition-colors hover:bg-muted"
        >
          <span>
            Adicionais{" "}
            <span className="font-semibold text-muted-foreground">
              · {totalAddonGroups} grupo{totalAddonGroups === 1 ? "" : "s"} · {totalAddonItems} ite{totalAddonItems === 1 ? "m" : "ns"}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-primary">
            {addonsOpen ? (
              <>Recolher <ChevronUp className="h-3.5 w-3.5" /></>
            ) : (
              <>Ver <ChevronDown className="h-3.5 w-3.5" /></>
            )}
          </span>
        </button>
      )}
      {!isPdvOnlyStore && (!hasAnyAddons || addonsOpen) && (
      <>
      {/* Linked addon groups */}
      {linkedGroups && linkedGroups.length > 0 && (
        <div className="mt-2 space-y-2">
          {linkedGroups.map((group: any) => (
            <div key={group.id} className="rounded-xl border border-primary/25 bg-primary/5 p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-foreground/80 font-bold">{group.name}</span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold uppercase text-primary"><Link2 className="h-3 w-3" /> Vinculado</span>
              </div>
              <div className="mt-0.5 flex items-center justify-between gap-2">
                <span className="text-muted-foreground/70">{group.min_select > 0 ? `mín ${group.min_select}` : "opcional"}, máx {group.max_select} · {(group.addon_items?.length || 0) === 1 ? "1 item" : `${group.addon_items?.length || 0} itens`}</span>
                <button onClick={() => onUnlinkGroup(group.id)} className="shrink-0 font-bold text-muted-foreground transition-colors hover:text-destructive">Desvincular</button>
              </div>
              {group.addon_items?.map((item: any) => (
                <div key={item.id} className="flex items-center justify-between py-0.5 pl-2">
                  <span className="text-muted-foreground">{item.name}</span>
                  <span className="text-muted-foreground/70">+{formatBRL(Number(item.price))}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {/* Direct addon groups */}
      {addonGroups.length > 0 && (
        <div className="mt-2 space-y-2">
          {addonGroups.map((group: any) => (
            <div key={group.id} className="rounded-xl border border-border bg-muted/30 p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-foreground/80 font-bold">{group.name}</span>
                <button onClick={() => onDeleteAddonGroup(group.id)} className="inline-flex shrink-0 items-center gap-1 font-bold text-muted-foreground transition-colors hover:text-destructive"><Trash2 className="h-3.5 w-3.5" /> Excluir grupo</button>
              </div>
              <p className="mt-0.5 text-muted-foreground/70">{group.min_select > 0 ? `mín ${group.min_select}` : "opcional"}, máx {group.max_select} · {(group.addon_items?.length || 0) === 1 ? "1 item" : `${group.addon_items?.length || 0} itens`}</p>
              {group.addon_items?.map((item: any) => (
                <div key={item.id} className="flex items-center justify-between py-0.5 pl-2">
                  <span className="text-muted-foreground">{item.name}</span>
                  <div className="flex items-center gap-1">
                    <span className="text-muted-foreground/70">+{formatBRL(Number(item.price))}</span>
                    <button onClick={() => onDeleteAddonItem?.(item.id)} className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive" title="Excluir item"><X className="h-3.5 w-3.5" /></button>
                  </div>
                </div>
              ))}
              {showAddonItemForm === group.id ? (
                <div className="flex gap-1 mt-1">
                  <input type="text" placeholder="Nome" value={addonItemForm.name}
                    onChange={(e: any) => setAddonItemForm({ ...addonItemForm, name: e.target.value })}
                    className="flex-1 bg-muted text-foreground px-2 py-1 rounded text-xs border border-border focus:outline-none" autoFocus />
                  <div className="w-20 flex items-center gap-1 bg-muted text-foreground px-2 py-1 rounded text-xs border border-border focus-within:border-primary">
                    <span className="text-muted-foreground font-bold">R$</span>
                    <input
                      type="text"
                      placeholder="0,00"
                      value={formatBRLDisplay(Number(addonItemForm.price))}
                      onChange={(e) => {
                        const n = parseBRLCentsInput(e.target.value);
                        setAddonItemForm({ ...addonItemForm, price: n.toFixed(2) });
                      }}
                      className="flex-1 min-w-0 bg-transparent focus:outline-none"
                      inputMode="numeric"
                    />
                  </div>
                  <button onClick={() => onAddAddonItem(group.id)} className="bg-primary text-primary-foreground px-2 py-1 rounded text-xs font-bold">+</button>
                  <button onClick={() => setShowAddonItemForm(null)} className="text-muted-foreground px-1 text-xs">✕</button>
                </div>
              ) : (
                <button onClick={() => setShowAddonItemForm(group.id)} className="mt-1 w-full rounded-lg border border-dashed border-primary/40 px-2 py-1.5 text-xs font-bold text-primary transition-colors hover:bg-primary/5">+ Adicionar item</button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Link / Create addon */}
      {showLinkAddon ? (
        <div className="mt-2 bg-primary/5 border border-primary/20 rounded-lg p-2 space-y-1">
          <p className="text-xs text-primary font-bold flex items-center gap-1"><Link2 className="h-3 w-3" /> Vincular Grupo</p>
          {storeAddonGroups.filter((g: any) => !linkedGroupIds.includes(g.id)).length > 0 ? (
            storeAddonGroups.filter((g: any) => !linkedGroupIds.includes(g.id)).map((g: any) => (
              <button key={g.id} onClick={() => { onLinkGroup(g.id); setShowLinkAddon(false); }}
                className="w-full text-left bg-background hover:bg-muted text-foreground px-3 py-2 rounded-lg text-xs transition-colors border border-border">
                <span className="font-bold">{g.name}</span>
                <span className="text-muted-foreground ml-2">({(g.addon_items as any[])?.length || 0} itens)</span>
              </button>
            ))
          ) : (
            <p className="text-xs text-muted-foreground py-2">Nenhum grupo disponível. Crie na aba "Adicionais".</p>
          )}
          <button onClick={() => setShowLinkAddon(false)} className="text-muted-foreground text-xs">Cancelar</button>
        </div>
      ) : null}
      </>
      )}

      {/* Action row */}
      {!isPdvOnlyStore && !hasAnyAddons && !showAddonActions && !showLinkAddon && !showAddonForm && (
        <button
          onClick={() => setShowAddonActions(true)}
          className="mt-2 text-xs text-primary hover:underline flex items-center gap-1"
        >
          <ChevronDown className="h-3 w-3" /> Adicionais deste produto
        </button>
      )}
      {!isPdvOnlyStore && ((hasAnyAddons && addonsOpen) || showAddonActions || showLinkAddon || showAddonForm) && (
      <div className="mt-2 flex flex-wrap gap-2">
        <button onClick={() => { setAddonsOpen(true); setShowLinkAddon(true); }} className="inline-flex items-center gap-1 rounded-lg border border-primary/40 px-2.5 py-1.5 text-xs font-bold text-primary transition-colors hover:bg-primary/5" title="Reutiliza um grupo de adicionais já criado em outro produto">
          <Link2 className="h-3 w-3" /> Usar adicional existente
        </button>
        {showAddonForm ? (
          <div className="flex-1 bg-muted/30 rounded-lg p-2 space-y-1">
            <input type="text" placeholder="Nome do grupo (ex: Molhos)" value={addonGroupForm.name}
              onChange={(e) => setAddonGroupForm({ ...addonGroupForm, name: e.target.value })}
              className="w-full bg-background text-foreground px-2 py-1.5 rounded text-xs border border-border focus:outline-none" autoFocus />
            <div className="flex gap-2">
              <div className="flex-1">
                <label className="text-[10px] text-muted-foreground">Mín</label>
                <input type="number" value={addonGroupForm.min_select}
                  onChange={(e) => setAddonGroupForm({ ...addonGroupForm, min_select: e.target.value })}
                  className="w-full bg-background text-foreground px-2 py-1 rounded text-xs border border-border" />
              </div>
              <div className="flex-1">
                <label className="text-[10px] text-muted-foreground">Máx</label>
                <input type="number" value={addonGroupForm.max_select}
                  onChange={(e) => setAddonGroupForm({ ...addonGroupForm, max_select: e.target.value })}
                  className="w-full bg-background text-foreground px-2 py-1 rounded text-xs border border-border" />
              </div>
            </div>
            <div className="flex gap-1">
              <button onClick={onAddAddonGroup} className="flex-1 bg-primary text-primary-foreground py-1.5 rounded text-xs font-bold">Criar</button>
              <button onClick={() => setShowAddonForm(false)} className="px-3 text-muted-foreground text-xs">Cancelar</button>
            </div>
          </div>
        ) : (
          <button onClick={() => setShowAddonForm(true)} className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs font-bold text-foreground transition-colors hover:bg-muted" title="Cria adicionais que só aparecem neste produto">+ Criar adicional só deste produto</button>
        )}
      </div>
      )}
    </div>
  );
};

export const ProductCardTeste = memo(ProductCardTesteImpl);
