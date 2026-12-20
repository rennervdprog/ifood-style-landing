import { useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Loader2, Plus, Shirt, Trash2, Upload, X, Check } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { compressImage } from "@/lib/compressImage";
import { pdvErrorMessage } from "@/lib/pdvError";
import { apparelColorDot, apparelDuplicateSkus, apparelSkuTaken, sortApparelVariants } from "./apparelVariant";
import { isMissingRpcError } from "@/pages/pdv/state/pdvRpcFallback";

interface Props {
  storeId: string;
}

interface Variant {
  size: string;
  color: string;
  stock: number;
  sku?: string;
  barcode?: string;
  price?: number;
}

const SIZE_PRESETS: { label: string; sizes: string }[] = [
  { label: "P–GG", sizes: "PP, P, M, G, GG" },
  { label: "P–G", sizes: "P, M, G" },
  { label: "34–46", sizes: "34, 36, 38, 40, 42, 44, 46" },
  { label: "Único", sizes: "Único" },
  { label: "Infantil", sizes: "2, 4, 6, 8, 10, 12" },
];

const COLOR_SUGGESTIONS = [
  "Preto", "Branco", "Azul", "Vermelho", "Verde",
  "Amarelo", "Rosa", "Roxo", "Cinza", "Marrom", "Bege", "Estampado",
];

/**
 * Cadastro de modelo (SKU-pai) + gerador automático de variantes tamanho × cor.
 * Ao salvar chama `apparel_create_product_with_variants` no Supabase.
 */
export default function ApparelProductForm({ storeId }: Props) {
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [sizesRaw, setSizesRaw] = useState("P, M, G, GG");
  const [colorsRaw, setColorsRaw] = useState("Preto, Branco");
  const [initialStock, setInitialStock] = useState(0);
  const [saving, setSaving] = useState(false);
  const [manual, setManual] = useState<Variant[]>([]);
  const [imageUrl, setImageUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  // Item 7: grade do modelo recém-salvo, só para duplicar EXPLÍCITO.
  const [lastSaved, setLastSaved] = useState<{
    name: string; sizesRaw: string; colorsRaw: string; initialStock: number;
  } | null>(null);
  // Reteste 20/12: produto antigo sem grade convertido de forma
  // EXPLÍCITA — a grade nasce no MESMO produto (histórico e id
  // preservados), nunca um modelo novo duplicado nem vendável sem
  // variante. Sem converter, ele fica guardado fora da venda.
  const [converting, setConverting] = useState<{ id: string; name: string } | null>(null);

  const sizes = useMemo(
    () => sizesRaw.split(",").map((s) => s.trim()).filter(Boolean),
    [sizesRaw],
  );
  const colors = useMemo(
    () => colorsRaw.split(",").map((s) => s.trim()).filter(Boolean),
    [colorsRaw],
  );

  const grid: Variant[] = useMemo(() => {
    if (manual.length) return manual;
    if (!sizes.length && !colors.length) return [];
    const s = sizes.length ? sizes : [""];
    const c = colors.length ? colors : [""];
    const out: Variant[] = [];
    for (const sz of s) for (const cl of c) out.push({ size: sz, color: cl, stock: initialStock });
    return out;
  }, [sizes, colors, initialStock, manual]);

  const totalStock = grid.reduce((sum, v) => sum + (Number(v.stock) || 0), 0);

  // Item 3: categoria padrão do segmento boutique. Antes pegava a
  // PRIMEIRA seção da loja (ex.: Mercearia) e o modelo caía nela.
  // Agora só seção de boutique/roupas/modelos; se não existir, o
  // salvar cria "Boutique/Roupas" (e o servidor faz o mesmo).
  const { data: boutiqueSection } = useQuery({
    queryKey: ["apparel-default-section", storeId],
    queryFn: async () => {
      const { data } = await supabase
        .from("menu_sections")
        .select("id, name")
        .eq("store_id", storeId)
        .order("sort_order");
      const rows = ((data || []) as any[]).filter((r) =>
        /boutique|roupa|modelo/i.test(String(r.name || "")),
      );
      return rows[0] ? { id: rows[0].id, name: rows[0].name } : null;
    },
    enabled: !!storeId,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const ensureBoutiqueSection = async (): Promise<string | null> => {
    if (boutiqueSection?.id) return boutiqueSection.id;
    const { data, error } = await (supabase as any)
      .from("menu_sections")
      .insert({ store_id: storeId, name: "Boutique/Roupas", sort_order: 0 })
      .select("id")
      .single();
    if (error) return null; // servidor cria a seção padrão na RPC nova
    return data?.id ?? null;
  };

  const {
    data: products,
    refetch: refetchProducts,
    isError: productsError,
    isLoading: productsLoading,
  } = useQuery({
    queryKey: ["apparel-products", storeId],
    enabled: !!storeId,
    // Item 2: mesma fonte da grade/Estoque, lida fresca ao abrir —
    // sem isso Modelos & Grade mostrava 12 onde o PDV mostrava 11.
    staleTime: 0,
    refetchOnMount: "always",
    retry: 1,
    queryFn: async () => {
      const { data: prods, error: prodsError } = await supabase
        .from("products")
        .select("id, name, price, image_url")
        .eq("store_id", storeId)
        .order("created_at", { ascending: false });
      if (prodsError) throw prodsError;
      const ids = (prods || []).map((p: any) => p.id);
      if (!ids.length) return [];
      const { data: vars, error: varsError } = await supabase
        .from("product_variants" as any)
        .select("product_id, size, color, stock_qty, sku")
        .in("product_id", ids);
      if (varsError) throw varsError;
      const byProd = new Map<string, any[]>();
      (vars || []).forEach((v: any) => {
        if (!byProd.has(v.product_id)) byProd.set(v.product_id, []);
        byProd.get(v.product_id)!.push(v);
      });
      return (prods || []).map((p: any) => ({
        ...p,
        variants: sortApparelVariants(byProd.get(p.id) || []),
      }));
    },
  });

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { toast.error("Faça login primeiro"); return; }
      const compressed = await compressImage(file, { maxDim: 1024, quality: 0.75, forceWebp: true }).catch(() => file);
      const ext = compressed.type === "image/webp" ? "webp" : "jpg";
      const path = `${user.id}/products/${Date.now()}.${ext}`;
      const { error } = await supabase.storage.from("store-assets").upload(path, compressed, { upsert: true });
      if (error) throw error;
      const { data: urlData } = supabase.storage.from("store-assets").getPublicUrl(path);
      setImageUrl(urlData.publicUrl);
      toast.success("Foto enviada!");
    } catch {
      toast.error("Erro ao enviar foto");
    } finally {
      setUploading(false);
    }
  };

  const updateVariant = (i: number, patch: Partial<Variant>) => {
    const next = [...grid];
    next[i] = { ...next[i], ...patch };
    setManual(next);
  };

  // Item 7 CRÍTICO de usabilidade: resetForm antigo limpava só
  // nome/preço/manual/foto — tamanhos, cores e estoque inicial
  // ficavam, a grade regenerava igual e o próximo modelo herdava a
  // grade anterior (risco de duplicar estoque sem perceber).
  // Agora limpa TUDO; repetir a grade é gesto explícito (botão
  // "Usar a grade do modelo anterior", que não traz estoque).
  const resetForm = () => {
    setName("");
    setPrice("");
    setSizesRaw("");
    setColorsRaw("");
    setInitialStock(0);
    setManual([]);
    setImageUrl("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const duplicateLastGrid = () => {
    if (!lastSaved) return;
    setSizesRaw(lastSaved.sizesRaw);
    setColorsRaw(lastSaved.colorsRaw);
    setInitialStock(0); // estoque nunca é herdado
    setManual([]);
    setLastSaved(null);
    toast.info("Grade anterior carregada com estoque zerado — confira antes de salvar.");
  };

  async function save() {
    if (!name.trim() || !price) return toast.error("Preencha nome e preço.");
    if (!grid.length) return toast.error("Defina tamanhos e/ou cores.");
    // Item 7: SKU único — repetido na grade ou já usado em outro
    // modelo da loja recusa ANTES de gravar (o servidor também trava).
    const dupSkus = apparelDuplicateSkus(grid.map((v) => v.sku));
    if (dupSkus.length) {
      return toast.error(`SKU repetido na grade: ${dupSkus.join(", ")}. Cada variante precisa de um SKU único.`);
    }
    const existingSkus = (products || []).flatMap((p: any) =>
      (p.variants || []).map((v: any) => v.sku),
    );
    const taken = grid.map((v) => v.sku).find((sku) => apparelSkuTaken(sku, existingSkus));
    if (taken) {
      return toast.error(`SKU ${taken} já existe em outro modelo desta loja. Use um SKU único.`);
    }
    setSaving(true);
    try {
      if (converting) {
        const { error } = await supabase.rpc("apparel_add_variants_to_product" as any, {
          _store_id: storeId,
          _product_id: converting.id,
          _price: Number(price),
          _variants: grid.map((v) => ({
            size: v.size || null,
            color: v.color || null,
            stock_qty: v.stock ?? 0,
            sku: v.sku ?? null,
            barcode: v.barcode ?? null,
            price_override: v.price != null && Number(v.price) > 0 ? Number(v.price) : null,
          })),
        });
        if (error) {
          if (isMissingRpcError(error)) {
            toast.error(
              "A conversão ainda aguarda a atualização do banco. O produto continua guardado fora da venda boutique, sem grade — nada foi alterado.",
            );
            return;
          }
          throw error;
        }
        toast.success(
          `"${converting.name}" convertido com ${grid.length} variantes — agora vende na grade da boutique.`,
        );
        setConverting(null);
        resetForm();
        qc.invalidateQueries({ queryKey: ["apparel-products", storeId] });
        qc.invalidateQueries({ queryKey: ["pdv-products", storeId] });
        qc.invalidateQueries({ queryKey: ["apparel-variants", storeId] });
        qc.invalidateQueries({ queryKey: ["stock-variants", storeId] });
        refetchProducts();
        return;
      }
      const { error } = await supabase.rpc("apparel_create_product_with_variants" as any, {
        _store_id: storeId,
        _name: name.trim(),
        _price: Number(price),
        _section_id: await ensureBoutiqueSection(),
        _image_url: imageUrl || null,
        _variants: grid.map((v) => ({
          size: v.size || null,
          color: v.color || null,
          stock_qty: v.stock ?? 0,
          sku: v.sku ?? null,
          barcode: v.barcode ?? null,
          price_override: v.price != null && Number(v.price) > 0 ? Number(v.price) : null,
        })),
      });
      if (error) throw error;
      toast.success(`Modelo "${name}" criado com ${grid.length} variantes. Formulário limpo para o próximo.`);
      setLastSaved({ name: name.trim(), sizesRaw, colorsRaw, initialStock });
      resetForm();
      qc.invalidateQueries({ queryKey: ["apparel-products", storeId] });
      qc.invalidateQueries({ queryKey: ["pdv-products", storeId] });
      refetchProducts();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao salvar."));
    } finally {
      setSaving(false);
    }
  }

  // Reteste 20/12: modelo vendável na boutique é quem TEM grade.
  // Produto antigo com 0 variantes fica na seção de guardados,
  // rotulado fora da venda — nunca misturado como modelo.
  const modelsWithGrid = (products || []).filter((p: any) => (p.variants || []).length > 0);
  const guardedWithoutGrid = (products || []).filter((p: any) => !(p.variants || []).length);

  const startConversion = (p: any) => {
    setConverting({ id: p.id, name: p.name });
    setName(p.name || "");
    setPrice(p.price != null ? String(p.price) : "");
    setSizesRaw("");
    setColorsRaw("");
    setInitialStock(0);
    setManual([]);
    setLastSaved(null);
    toast.info(
      `Convertendo "${p.name}": defina tamanhos, cores e estoque da grade. Só entra na venda boutique depois de salvar a grade.`,
    );
  };

  return (
    <div className="space-y-6 min-w-0 max-w-full overflow-x-hidden">
      <div className="bg-card border border-border rounded-2xl p-4 sm:p-5 space-y-4 min-w-0">
        <div className="flex items-center gap-2">
          <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center">
            <Shirt className="h-5 w-5 text-primary" />
          </div>
          <div>
            <h3 className="text-sm font-bold">
              {converting ? `Converter "${converting.name}" com grade` : "Novo modelo"}
            </h3>
            <p className="text-xs text-muted-foreground">
              {converting
                ? "Produto antigo guardado fora da venda boutique. A grade nasce neste mesmo produto — histórico preservado, sem duplicar."
                : "Cadastre o modelo e gere a grade de tamanhos × cores"}
            </p>
            <p className="text-xs text-muted-foreground">
              Categoria: <b className="text-foreground">{boutiqueSection?.name || "Boutique/Roupas"}</b>{" "}
              (padrão do segmento — o modelo não cai em outra categoria)
            </p>
            {converting && (
              <button
                type="button"
                onClick={() => { setConverting(null); resetForm(); }}
                className="mt-1 inline-flex min-h-11 items-center text-xs font-bold text-primary underline underline-offset-2"
              >
                Cancelar conversão (continua guardado fora da venda)
              </button>
            )}
          </div>
        </div>

        {/* Foto + Nome + Preço */}
        <div className="flex gap-3 min-w-0">
          <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={handleFileSelect} className="hidden" />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="relative w-20 h-20 rounded-xl border-2 border-dashed border-border hover:border-primary transition-colors overflow-hidden shrink-0 bg-muted/30"
          >
            {imageUrl ? (
              <>
                <img src={imageUrl} alt="" className="w-full h-full object-cover" />
                <span
                  onClick={(e) => { e.stopPropagation(); setImageUrl(""); }}
                  className="absolute top-0 right-0 w-11 h-11 rounded-full bg-black/50 text-white flex items-center justify-center"
                >
                  <X className="h-3 w-3" />
                </span>
              </>
            ) : uploading ? (
              <Loader2 className="h-6 w-6 animate-spin text-primary mx-auto" />
            ) : (
              <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
                <Upload className="h-5 w-5" />
                <span className="text-xs font-bold mt-1">Foto</span>
              </div>
            )}
          </button>
          <div className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-xs font-bold">
              Nome do modelo *
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex.: Camiseta Básica"
                className="mt-1 w-full min-h-11 px-3 py-2.5 rounded-xl border border-border bg-muted/40 text-sm font-normal focus:border-primary focus:outline-none"
              />
            </label>
            <label className="text-xs font-bold">
              Preço base (R$) *
              <div className="mt-1 flex items-center gap-1.5 min-h-11 px-3 py-2.5 rounded-xl border border-border bg-muted/40 focus-within:border-primary">
                <span className="text-muted-foreground font-bold text-sm">R$</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  placeholder="49,90"
                  className="flex-1 min-w-0 bg-transparent text-sm font-normal focus:outline-none"
                />
              </div>
            </label>
          </div>
        </div>

        {lastSaved && !sizesRaw && !colorsRaw && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2">
            <p className="text-xs text-muted-foreground">
              Modelo “{lastSaved.name}” salvo e formulário limpo.
            </p>
            <button
              type="button"
              onClick={duplicateLastGrid}
              className="inline-flex min-h-11 items-center text-xs font-bold text-primary underline underline-offset-2"
            >
              Usar a grade do modelo anterior (estoque zerado)
            </button>
          </div>
        )}

        {/* Tamanhos com presets */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-xs font-bold">Tamanhos</label>
            <div className="flex gap-1 flex-wrap">
              {SIZE_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => { setSizesRaw(p.sizes); setManual([]); }}
                  className={`inline-flex min-h-11 items-center text-xs font-bold px-3 py-2 rounded-full border transition-colors ${
                    sizesRaw === p.sizes
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-muted/40 text-muted-foreground border-border hover:border-primary"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          <input
            value={sizesRaw}
            onChange={(e) => { setSizesRaw(e.target.value); setManual([]); }}
            placeholder="P, M, G, GG"
            className="w-full min-h-11 px-3 py-2.5 rounded-xl border border-border bg-muted/40 text-sm focus:border-primary focus:outline-none"
          />
        </div>

        {/* Cores com sugestões */}
        <div>
          <label className="text-xs font-bold block mb-1.5">Cores</label>
          <input
            value={colorsRaw}
            onChange={(e) => { setColorsRaw(e.target.value); setManual([]); }}
            placeholder="Preto, Branco, Azul..."
            className="w-full min-h-11 px-3 py-2.5 rounded-xl border border-border bg-muted/40 text-sm focus:border-primary focus:outline-none"
          />
          <div className="flex gap-1 flex-wrap mt-1.5">
            {COLOR_SUGGESTIONS.map((c) => {
              const active = colors.includes(c);
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => {
                    const next = active ? colors.filter((x) => x !== c) : [...colors, c];
                    setColorsRaw(next.join(", "));
                    setManual([]);
                  }}
                  className={`inline-flex min-h-11 items-center gap-1 text-xs font-bold px-3 py-2 rounded-full border transition-colors ${
                    active
                      ? "bg-primary/10 text-primary border-primary/50"
                      : "bg-muted/40 text-muted-foreground border-border hover:border-primary/50"
                  }`}
                >
                  <span
                    aria-hidden
                    className="inline-block h-3 w-3 shrink-0 rounded-full border border-border"
                    style={{ backgroundColor: apparelColorDot(c) }}
                  />
                  {active ? <Check className="h-3 w-3 inline" /> : null}{c}
                </button>
              );
            })}
          </div>
        </div>

        <label className="text-xs font-bold block">
          Estoque inicial por variante
          <input
            type="number"
            min="0"
            value={initialStock}
            onChange={(e) => { setInitialStock(Number(e.target.value) || 0); setManual([]); }}
            className="mt-1 w-32 min-h-11 px-3 py-2.5 rounded-xl border border-border bg-muted/40 text-sm font-normal focus:border-primary focus:outline-none"
          />
        </label>

        {/* Grade de variantes */}
        {grid.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-black uppercase text-muted-foreground tracking-wider">
                Grade — {grid.length} variantes
              </p>
              <p className="text-xs text-muted-foreground">
                Estoque total: <b className="text-foreground">{totalStock}</b> peças
              </p>
            </div>
            {/* Item 2 (resíduo 20/12): 320–430px = card por variante,
                campos empilhados, sem tabela e sem overflow-x da
                página; >=431px mantém a tabela. Toque >=44px em
                todos os controles; SKU monospace em largura total. */}
            <div className="space-y-2 min-[431px]:hidden" data-testid="grade-cards-mobile">
              {grid.map((v, i) => (
                <div key={i} className="min-w-0 rounded-xl border border-border bg-card p-3 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 text-sm font-black break-words">
                      {v.size || "—"} · {v.color || "—"}
                    </p>
                    <button
                      type="button"
                      onClick={() => setManual(grid.filter((_, j) => j !== i))}
                      className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-border text-red-500"
                      aria-label={`Remover variante ${v.size || ""} ${v.color || ""}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs font-bold">
                      Tamanho
                      <input
                        value={v.size || ""}
                        onChange={(e) => updateVariant(i, { size: e.target.value })}
                        aria-label={`Tamanho da variante ${i + 1}`}
                        className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border bg-muted/40 px-3 text-sm font-normal focus:border-primary focus:outline-none"
                      />
                    </label>
                    <label className="text-xs font-bold">
                      Cor
                      <input
                        value={v.color || ""}
                        onChange={(e) => updateVariant(i, { color: e.target.value })}
                        aria-label={`Cor da variante ${i + 1}`}
                        className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border bg-muted/40 px-3 text-sm font-normal focus:border-primary focus:outline-none"
                      />
                    </label>
                  </div>
                  <div>
                    <span className="text-xs font-bold">Estoque</span>
                    <div className="mt-1 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => updateVariant(i, { stock: Math.max(0, (Number(v.stock) || 0) - 1) })}
                        className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border text-base font-bold"
                        aria-label={`Diminuir estoque da variante ${i + 1}`}
                      >−</button>
                      <input
                        type="number"
                        min="0"
                        inputMode="numeric"
                        value={v.stock}
                        onChange={(e) => updateVariant(i, { stock: Number(e.target.value) || 0 })}
                        aria-label={`Estoque da variante ${i + 1}`}
                        className="min-h-11 w-full min-w-0 rounded-lg border border-border bg-muted/40 px-3 text-center text-sm focus:border-primary focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => updateVariant(i, { stock: (Number(v.stock) || 0) + 1 })}
                        className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border text-base font-bold"
                        aria-label={`Aumentar estoque da variante ${i + 1}`}
                      >+</button>
                    </div>
                  </div>
                  {/* Item 6 (limpeza 20/12): preço e SKU empilhados
                      em largura total no card mobile — em 2 colunas
                      (360–430px) o SKU longo ficava cortado dentro
                      do campo. Sem overflow: campo min-w-0. */}
                  <div className="grid grid-cols-1 gap-2">
                    <label className="text-xs font-bold">
                      Preço da variante (R$)
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        inputMode="decimal"
                        value={v.price ?? ""}
                        onChange={(e) => updateVariant(i, { price: e.target.value === "" ? undefined : Number(e.target.value) })}
                        placeholder={price ? `Base ${price}` : "Preço base"}
                        aria-label={`Preço da variante ${i + 1}`}
                        className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border bg-muted/40 px-3 text-sm font-normal focus:border-primary focus:outline-none"
                      />
                    </label>
                    <label className="text-xs font-bold">
                      SKU único
                      <input
                        value={v.sku || ""}
                        onChange={(e) => updateVariant(i, { sku: e.target.value })}
                        placeholder="Ex.: CAM-P-BRANCO"
                        aria-label={`SKU da variante ${i + 1}`}
                        title={v.sku || undefined}
                        data-testid="sku-mobile"
                        className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border bg-muted/40 px-3 font-mono text-[13px] font-normal focus:border-primary focus:outline-none"
                      />
                    </label>
                  </div>
                </div>
              ))}
            </div>
            <div className="hidden border border-border rounded-xl overflow-hidden max-w-full min-[431px]:block">
              <div className="overflow-x-auto max-h-96 overflow-y-auto max-w-full">
                <table className="w-full min-w-[560px] text-xs">
                  <thead className="sticky top-0 bg-muted/60 backdrop-blur">
                    <tr className="text-left text-muted-foreground">
                      <th className="sticky left-0 z-10 bg-muted/60 py-2 px-2 font-bold">Tamanho</th>
                      <th className="py-2 px-2 font-bold">Cor</th>
                      <th className="py-2 px-2 font-bold w-36">Estoque</th>
                      <th className="py-2 px-2 font-bold w-32">Preço (R$)</th>
                      <th className="py-2 px-2 font-bold">SKU</th>
                      <th className="py-2 px-2 w-12"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {grid.map((v, i) => (
                      <tr key={i} className="border-t border-border/40 hover:bg-muted/20">
                        <td className="sticky left-0 z-10 bg-card py-1.5 px-2 font-bold whitespace-nowrap">{v.size || "—"}</td>
                        <td className="py-1.5 px-2 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">
                            {v.color && (
                              <span
                                aria-hidden
                                className="inline-block h-3 w-3 shrink-0 rounded-full border border-border"
                                style={{ backgroundColor: apparelColorDot(v.color) }}
                              />
                            )}
                            {v.color || "—"}
                          </span>
                        </td>
                        <td className="py-1.5 px-2">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => updateVariant(i, { stock: Math.max(0, (Number(v.stock) || 0) - 1) })}
                              className="flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border text-sm font-bold hover:bg-muted"
                              aria-label={`Diminuir estoque da variante ${i + 1}`}
                            >−</button>
                            <input
                              type="number"
                              min="0"
                              value={v.stock}
                              onChange={(e) => updateVariant(i, { stock: Number(e.target.value) || 0 })}
                              aria-label={`Estoque da variante ${i + 1}`}
                              className="min-h-11 w-16 px-1.5 rounded-md border border-border bg-muted/40 text-center text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => updateVariant(i, { stock: (Number(v.stock) || 0) + 1 })}
                              className="flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border text-sm font-bold hover:bg-muted"
                              aria-label={`Aumentar estoque da variante ${i + 1}`}
                            >+</button>
                          </div>
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={v.price ?? ""}
                            onChange={(e) => updateVariant(i, { price: e.target.value === "" ? undefined : Number(e.target.value) })}
                            placeholder={price || "Base"}
                            aria-label={`Preço da variante ${i + 1}`}
                            className="min-h-11 w-full min-w-20 px-2 rounded-md border border-border bg-muted/40 text-xs"
                          />
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            value={v.sku || ""}
                            onChange={(e) => updateVariant(i, { sku: e.target.value })}
                            placeholder="SKU único"
                            aria-label={`SKU da variante ${i + 1}`}
                            className="min-h-11 w-full min-w-32 px-2 rounded-md border border-border bg-muted/40 font-mono text-xs"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          <button
                            type="button"
                            onClick={() => setManual(grid.filter((_, j) => j !== i))}
                            className="flex min-h-11 min-w-11 items-center justify-center rounded-md text-red-500/70 hover:text-red-500"
                            title="Remover variante"
                            aria-label={`Remover variante ${v.size || ""} ${v.color || ""}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 pt-1">
          <p className="text-xs text-muted-foreground">
            Preço base: <b className="text-foreground">{formatBRL(Number(price || 0))}</b>
          </p>
          <button
            onClick={save}
            disabled={saving || !name.trim() || !price || !grid.length}
            className="flex min-h-11 items-center gap-2 bg-primary text-primary-foreground font-bold px-5 py-2.5 rounded-xl text-sm active:scale-95 disabled:opacity-40 shadow-sm"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {converting ? "Salvar grade e liberar para venda" : "Salvar modelo"}
          </button>
        </div>
      </div>

      {/* Modelos cadastrados */}
      <div className="bg-card border border-border rounded-2xl p-4 sm:p-5 space-y-3 min-w-0">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold">Modelos cadastrados</h3>
          <span className="text-xs text-muted-foreground">
            {modelsWithGrid.length} {modelsWithGrid.length === 1 ? "modelo" : "modelos"} com grade
          </span>
        </div>
        {productsError ? (
          <div role="alert" className="space-y-3 py-8 text-center">
            <p className="text-sm font-bold text-foreground">
              Não foi possível carregar os modelos agora.
            </p>
            <p className="text-xs text-muted-foreground">
              O estoque não foi alterado. Confira a conexão e tente de novo.
            </p>
            <button
              type="button"
              onClick={() => refetchProducts()}
              className="min-h-11 rounded-xl bg-primary px-4 text-sm font-extrabold text-primary-foreground"
            >
              Tentar de novo
            </button>
          </div>
        ) : productsLoading && !products ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
          </div>
        ) : !modelsWithGrid.length ? (
          <div className="text-center py-8 text-muted-foreground">
            <Shirt className="h-10 w-10 mx-auto mb-2 opacity-20" />
            <p className="text-xs font-medium">Nenhum modelo cadastrado ainda</p>
            <p className="text-xs mt-1">Use o formulário acima para criar o primeiro</p>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 min-w-0">
            {modelsWithGrid.map((p: any) => {
              const stockTotal = p.variants.reduce((s: number, v: any) => s + (Number(v.stock_qty) || 0), 0);
              return (
                <div key={p.id} className="border border-border rounded-xl p-3 hover:border-primary/30 transition-colors min-w-0 overflow-hidden">
                  <div className="flex gap-3">
                    {p.image_url ? (
                      <img src={p.image_url} alt="" className="w-14 h-14 rounded-lg object-cover shrink-0" />
                    ) : (
                      <div className="w-14 h-14 rounded-lg bg-muted/40 flex items-center justify-center shrink-0">
                        <Shirt className="h-6 w-6 text-muted-foreground/40" />
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-bold break-words">{p.name}</p>
                        <p className="text-sm font-black text-primary whitespace-nowrap">{formatBRL(Number(p.price))}</p>
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {p.variants.length} variantes · {stockTotal} peças em estoque
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1 mt-2.5">
                    {p.variants.map((v: any, i: number) => (
                      <span
                        key={i}
                        title={v.sku ? `SKU: ${v.sku}` : undefined}
                        className={`max-w-full min-w-0 text-xs px-2 py-1 rounded-xl font-bold border ${
                          Number(v.stock_qty) > 0
                            ? "bg-emerald-500/10 text-emerald-700 border-emerald-500/30 dark:text-emerald-400"
                            : "bg-red-500/10 text-red-600 border-red-500/30"
                        }`}
                      >
                        {v.size || "—"}/{v.color || "—"} · {v.stock_qty}
                        {v.sku ? (
                          <span className="block max-w-full font-mono text-[11px] font-semibold [overflow-wrap:anywhere]">
                            SKU {v.sku}
                          </span>
                        ) : null}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Reteste 20/12: produtos antigos sem grade — guardados,
          visíveis e rotulados fora da venda boutique. Converter é
          gesto explícito; nada some e nada vende sem variante. */}
      {guardedWithoutGrid.length > 0 && (
        <div className="bg-card border border-border rounded-2xl p-4 sm:p-5 space-y-3 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold">Guardados fora da venda boutique</h3>
            <span className="text-xs text-muted-foreground">
              {guardedWithoutGrid.length}{" "}
              {guardedWithoutGrid.length === 1 ? "produto" : "produtos"} sem grade
            </span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            São produtos do segmento anterior, sem tamanhos/cores. Eles não
            aparecem na grade de venda da boutique e não foram apagados.
            Para vender aqui, converta com grade; para vender como antes,
            volte ao segmento anterior.
          </p>
          <div className="space-y-2">
            {guardedWithoutGrid.map((p: any) => (
              <div
                key={p.id}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-border px-3 py-2 min-w-0"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold break-words">{p.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatBRL(Number(p.price || 0))} · sem grade · fora da venda boutique
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => startConversion(p)}
                  className="inline-flex min-h-11 shrink-0 items-center rounded-lg bg-primary px-4 py-2 text-xs font-black text-primary-foreground"
                >
                  Converter com grade
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
