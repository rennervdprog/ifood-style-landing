import { formatBRL } from "@/lib/utils";
import { useState, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Upload, Download, FileSpreadsheet, Loader2, X, AlertTriangle, FileText, Sparkles, ClipboardPaste, FileDown, Edit2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { parseProductCsv, type ParsedCsvProduct } from "@/lib/productCsv";

interface MenuImportCSVProps {
  storeId: string;
}

type ParsedProduct = ParsedCsvProduct;

type ImportMode = "csv" | "ai" | "itasuper";

const ITASUPER_SIGNATURE = "itasuper_menu_v1";

function parseCSV(text: string): ParsedProduct[] {
  return parseProductCsv(text);
}

function parseItaSuperJSON(text: string): { products: ParsedProduct[]; storeName?: string } | null {
  try {
    const data = JSON.parse(text);
    if (data?.signature !== ITASUPER_SIGNATURE) return null;
    const products: ParsedProduct[] = (data.products || []).map((p: any) => ({
      section: p.section || "Geral",
      name: p.name || "",
      description: p.description || "",
      price: Number(p.price) || 0,
      available: p.available !== false,
      valid: (p.name || "").length > 0 && (Number(p.price) || 0) > 0,
      error: !(p.name || "").length ? "Nome vazio" : (Number(p.price) || 0) <= 0 ? "Preço inválido" : undefined,
    }));
    return { products, storeName: data.store_name };
  } catch {
    return null;
  }
}

export async function exportStoreMenu(storeId: string) {
  const { data: sections } = await supabase
    .from("menu_sections")
    .select("id, name, sort_order")
    .eq("store_id", storeId)
    .order("sort_order");

  const { data: products } = await supabase
    .from("products")
    .select("name, description, price, is_available, section_id, metadata")
    .eq("store_id", storeId)
    .order("name");

  const { data: store } = await supabase
    .from("stores")
    .select("name, category")
    .eq("id", storeId)
    .single();

  const sectionMap: Record<string, string> = {};
  for (const s of sections || []) {
    sectionMap[s.id] = s.name;
  }

  const exportProducts = (products || []).map(p => ({
    section: p.section_id ? sectionMap[p.section_id] || "Geral" : "Sem Seção",
    name: p.name,
    description: p.description || "",
    price: p.price,
    available: p.is_available,
    metadata: p.metadata || {},
  }));

  const exportData = {
    signature: ITASUPER_SIGNATURE,
    exported_at: new Date().toISOString(),
    store_name: store?.name || "Loja",
    store_category: store?.category || "",
    sections: (sections || []).map(s => s.name),
    products: exportProducts,
    total: exportProducts.length,
  };

  const json = JSON.stringify(exportData, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const safeName = (store?.name || "cardapio").replace(/[^a-zA-Z0-9]/g, "_").toLowerCase();
  a.download = `cardapio_${safeName}.itasuper.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast.success(`Cardápio exportado com ${exportProducts.length} produtos!`);
}

export default function MenuImportCSV({ storeId }: MenuImportCSVProps) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<ImportMode | null>(null);
  const [parsed, setParsed] = useState<ParsedProduct[] | null>(null);
  const [importing, setImporting] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [itasuperSource, setItasuperSource] = useState<string | null>(null);
  const [editingPriceIdx, setEditingPriceIdx] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pdfRef = useRef<HTMLInputElement>(null);
  const itasuperRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();

  const handleCSVFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      // Check if it's an ItaSuper file
      const itasuper = parseItaSuperJSON(text);
      if (itasuper) {
        setParsed(itasuper.products);
        setItasuperSource(itasuper.storeName || null);
        setMode("itasuper");
        toast.success(`Cardápio ItaSuper detectado! Origem: ${itasuper.storeName || "desconhecida"}`);
        return;
      }
      const items = parseCSV(text);
      if (items.length === 0) {
        toast.error("Planilha vazia ou formato inválido.");
        return;
      }
      setParsed(items);
    };
    reader.readAsText(file, "UTF-8");
    e.target.value = "";
  };

  const handleItaSuperFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const itasuper = parseItaSuperJSON(text);
      if (!itasuper) {
        toast.error("Arquivo não é um cardápio ItaSuper válido.");
        return;
      }
      setParsed(itasuper.products);
      setItasuperSource(itasuper.storeName || null);
      setMode("itasuper");
      toast.success(`Cardápio detectado de "${itasuper.storeName}"! Ajuste os preços se necessário.`);
    };
    reader.readAsText(file, "UTF-8");
    e.target.value = "";
  };

  const handlePDFFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";

    const text = await file.text();
    let menuText = text;

    if (text.startsWith("%PDF")) {
      const textParts: string[] = [];
      const matches = text.match(/\(([^)]+)\)/g);
      if (matches) {
        for (const m of matches) {
          const clean = m.slice(1, -1).replace(/\\[()\\]/g, "");
          if (clean.length > 2 && /[a-zA-ZÀ-ÿ]/.test(clean)) {
            textParts.push(clean);
          }
        }
      }
      menuText = textParts.join(" ");
    }

    if (menuText.trim().length < 10) {
      toast.error("Não foi possível extrair texto do arquivo. Tente copiar e colar o conteúdo manualmente.");
      return;
    }

    await processWithAI(menuText);
  };

  const processWithAI = async (menuText: string) => {
    setAiLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("parse-menu-pdf", {
        body: { menuText },
      });

      if (error) {
        toast.error("Erro ao processar: " + error.message);
        return;
      }

      if (!data?.success || !data.products?.length) {
        toast.error(data?.error || "Nenhum produto encontrado no texto.");
        return;
      }

      const items: ParsedProduct[] = data.products.map((p: any) => ({
        section: p.section || "Geral",
        name: p.name || "",
        description: p.description || "",
        price: p.price || 0,
        available: true,
        valid: (p.name || "").length > 0 && (p.price || 0) > 0,
        error: !(p.name || "").length ? "Nome vazio" : (p.price || 0) <= 0 ? "Preço inválido" : undefined,
      }));

      setParsed(items);
      toast.success(`${items.filter(i => i.valid).length} produtos identificados pela IA!`);
    } catch (err: any) {
      toast.error("Erro: " + (err.message || "Tente novamente"));
    } finally {
      setAiLoading(false);
    }
  };

  const updateProductPrice = (idx: number, newPrice: number) => {
    if (!parsed) return;
    const updated = [...parsed];
    updated[idx] = {
      ...updated[idx],
      price: newPrice,
      valid: updated[idx].name.length > 0 && newPrice > 0,
      error: newPrice <= 0 ? "Preço inválido" : undefined,
    };
    setParsed(updated);
    setEditingPriceIdx(null);
  };

  const doImport = async () => {
    if (!parsed) return;
    const valid = parsed.filter(p => p.valid);
    if (valid.length === 0) {
      toast.error("Nenhum produto válido para importar.");
      return;
    }

    setImporting(true);
    try {
      const sectionNames = [...new Set(valid.map(p => p.section))];
      const { data: existingSections } = await supabase
        .from("menu_sections")
        .select("id, name")
        .eq("store_id", storeId);

      const sectionMap: Record<string, string> = {};
      for (const es of existingSections || []) {
        sectionMap[es.name.toLowerCase()] = es.id;
      }

      for (const sName of sectionNames) {
        if (!sectionMap[sName.toLowerCase()]) {
          const { data: newSec, error } = await supabase
            .from("menu_sections")
            .insert({ store_id: storeId, name: sName, sort_order: Object.keys(sectionMap).length })
            .select("id")
            .single();
          if (error) throw error;
          sectionMap[sName.toLowerCase()] = newSec.id;
        }
      }

      // Códigos já existentes na loja: a linha duplicada entra no
      // relatório de erros sem derrubar as outras.
      const { data: existingProducts } = await supabase
        .from("products")
        .select("name, barcode, metadata")
        .eq("store_id", storeId);
      const existingBarcodes = new Map<string, string>();
      const existingInternals = new Map<string, string>();
      for (const ep of (existingProducts || []) as any[]) {
        if (ep.barcode) existingBarcodes.set(String(ep.barcode), ep.name);
        const internal = ep.metadata?.internal_code;
        if (internal) existingInternals.set(String(internal).toLowerCase(), ep.name);
      }

      let imported = 0;
      const failures: string[] = [];
      for (const p of valid) {
        if (p.barcode && existingBarcodes.has(p.barcode)) {
          failures.push(`"${p.name}": código de barras ${p.barcode} já é de "${existingBarcodes.get(p.barcode)}"`);
          continue;
        }
        if (p.internalCode && existingInternals.has(p.internalCode.toLowerCase())) {
          failures.push(`"${p.name}": código interno "${p.internalCode}" já é de "${existingInternals.get(p.internalCode.toLowerCase())}"`);
          continue;
        }
        const payload: Record<string, any> = {
          store_id: storeId,
          section_id: sectionMap[p.section.toLowerCase()] || null,
          name: p.name,
          description: p.description || null,
          price: p.price,
          is_available: p.available,
          metadata: {
            ...(p.pdvOnly ? { pdv_only: true } : {}),
            ...(p.internalCode ? { internal_code: p.internalCode } : {}),
            ...(p.unit ? { unit: p.unit } : {}),
            ...(p.stock !== undefined ? { track_stock: true } : {}),
          },
          ...(p.barcode ? { barcode: p.barcode } : {}),
          ...(p.internalCode ? { internal_code: p.internalCode } : {}),
        };
        let { data: inserted, error: prodErr } = await (supabase.from("products") as any)
          .insert(payload).select("id").single();
        if (prodErr && /internal_code|barcode/.test(String(prodErr.message || ""))) {
          delete payload.internal_code;
          ({ data: inserted, error: prodErr } = await (supabase.from("products") as any)
            .insert(payload).select("id").single());
        }
        if (prodErr || !inserted) {
          failures.push(`"${p.name}": ${prodErr?.message || "erro ao importar"}`);
          continue;
        }
        imported++;
        if (p.barcode) existingBarcodes.set(p.barcode, p.name);
        if (p.internalCode) existingInternals.set(p.internalCode.toLowerCase(), p.name);
        if (p.cost && p.cost > 0) {
          await (supabase.from("product_costs" as any) as any).upsert(
            { product_id: inserted.id, store_id: storeId, cost_price: p.cost },
            { onConflict: "product_id" },
          );
        }
        if (p.stock !== undefined) {
          try {
            await supabase.rpc("stock_toggle_tracking" as any, { _product_id: inserted.id, _track: true });
            if (p.stock > 0) {
              await supabase.rpc("stock_adjust" as any, {
                _product_id: inserted.id, _quantity: p.stock, _type: "in", _reason: "Estoque inicial (importação CSV)",
              });
            }
            if (p.minStock !== undefined) {
              await supabase.rpc("stock_set_min" as any, { _product_id: inserted.id, _min_quantity: p.minStock });
            }
          } catch {}
        }
      }

      if (imported > 0) toast.success(`${imported} produtos importados com sucesso!`);
      if (failures.length > 0) {
        toast.error(`${failures.length} linha(s) não importada(s): ${failures.slice(0, 3).join(" · ")}${failures.length > 3 ? "…" : ""}`, { duration: 10000 });
      }
      if (imported === 0) return;
      queryClient.invalidateQueries({ queryKey: ["menu-sections", storeId] });
      queryClient.invalidateQueries({ queryKey: ["store-products", storeId] });
      setParsed(null);
      setMode(null);
      setOpen(false);
      setItasuperSource(null);
    } catch (err: any) {
      toast.error("Erro ao importar: " + (err.message || "Tente novamente"));
    } finally {
      setImporting(false);
    }
  };

  const downloadTemplate = () => {
    const csv = "nome;preco;custo;codigo_barras;codigo_interno;estoque;estoque_minimo;unidade;categoria;descricao;somente_pdv\nArroz 5kg;24.90;18.00;7894900011517;ARROZ5;20;5;un;Mercearia;Pacote de 5kg;sim\nCoca-Cola 350ml;6.00;3.50;;COCA350;48;12;un;Bebidas;Lata gelada;sim";
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "modelo_produtos.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const validCount = parsed?.filter(p => p.valid).length || 0;
  const invalidCount = parsed?.filter(p => !p.valid).length || 0;

  if (!open) {
    return (
      <div className="flex gap-2">
        <button
          onClick={() => setOpen(true)}
          className="flex items-center gap-1.5 bg-accent/50 text-accent-foreground px-3 py-2 rounded-xl text-xs font-bold hover:bg-accent/70 transition-colors"
        >
          <FileSpreadsheet className="h-3.5 w-3.5" /> Importar
        </button>
        <button
          onClick={() => exportStoreMenu(storeId)}
          className="flex items-center gap-1.5 bg-accent/50 text-accent-foreground px-3 py-2 rounded-xl text-xs font-bold hover:bg-accent/70 transition-colors"
        >
          <FileDown className="h-3.5 w-3.5" /> Exportar
        </button>
      </div>
    );
  }

  return (
    <div className="bg-card border border-border rounded-2xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="font-bold text-sm flex items-center gap-2">
          <FileSpreadsheet className="h-4 w-4 text-primary" />
          Importar produtos
        </h3>
        <button onClick={() => { setOpen(false); setParsed(null); setMode(null); setPasteText(""); setItasuperSource(null); }} className="text-muted-foreground hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Mode selection */}
      {!mode && !parsed && (
        <div className="grid grid-cols-3 gap-2">
          <button
            onClick={() => setMode("csv")}
            className="flex flex-col items-center gap-2 p-4 rounded-xl border border-border hover:border-primary hover:bg-primary/5 transition-all"
          >
            <FileSpreadsheet className="h-6 w-6 text-primary" />
            <span className="text-xs font-bold">Planilha CSV</span>
            <span className="text-[10px] text-muted-foreground text-center">Arquivo CSV padronizado</span>
          </button>
          <button
            onClick={() => setMode("ai")}
            className="flex flex-col items-center gap-2 p-4 rounded-xl border border-border hover:border-primary hover:bg-primary/5 transition-all"
          >
            <Sparkles className="h-6 w-6 text-primary" />
            <span className="text-xs font-bold">IA (Texto/PDF)</span>
            <span className="text-[10px] text-muted-foreground text-center">Cole texto ou envie arquivo</span>
          </button>
          <button
            onClick={() => itasuperRef.current?.click()}
            className="flex flex-col items-center gap-2 p-4 rounded-xl border border-primary/50 bg-primary/5 hover:border-primary hover:bg-primary/10 transition-all relative"
          >
            <div className="absolute -top-1.5 -right-1.5 bg-primary text-primary-foreground text-[8px] px-1.5 py-0.5 rounded-full font-bold">REDE</div>
            <FileDown className="h-6 w-6 text-primary" />
            <span className="text-xs font-bold">ItaSuper</span>
            <span className="text-[10px] text-muted-foreground text-center">De outra loja da rede</span>
          </button>
          <input ref={itasuperRef} type="file" accept=".json" onChange={handleItaSuperFile} className="hidden" />
        </div>
      )}

      {/* CSV Mode */}
      {mode === "csv" && !parsed && (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            Envie um CSV com: <strong>nome, preco, custo, codigo_barras, codigo_interno, estoque, estoque_minimo, unidade, categoria, descricao, somente_pdv</strong> (o modelo antigo de 5 colunas também funciona)
          </p>
          <div className="flex gap-2">
            <button onClick={downloadTemplate} className="flex items-center gap-1.5 bg-muted text-muted-foreground px-3 py-2 rounded-lg text-xs hover:bg-muted/80">
              <Download className="h-3.5 w-3.5" /> Baixar Modelo
            </button>
            <button onClick={() => fileRef.current?.click()} className="flex items-center gap-1.5 bg-primary text-primary-foreground px-4 py-2 rounded-lg text-xs font-bold">
              <Upload className="h-3.5 w-3.5" /> Enviar CSV
            </button>
            <input ref={fileRef} type="file" accept=".csv,.txt,.json,text/csv,text/plain,application/json,application/vnd.ms-excel" onChange={handleCSVFile} className="hidden" />
          </div>
          <button onClick={() => setMode(null)} className="text-xs text-muted-foreground hover:underline">← Voltar</button>
        </div>
      )}

      {/* AI Mode */}
      {mode === "ai" && !parsed && !aiLoading && (
        <div className="space-y-3">
          <div className="bg-primary/5 border border-primary/20 rounded-lg p-3">
            <p className="text-xs text-foreground font-medium mb-1">💡 Como usar:</p>
            <ol className="text-[11px] text-muted-foreground space-y-1 list-decimal list-inside">
              <li>Abra o <strong>sistema onde está seu cardápio atual</strong> → Cardápio → selecione tudo e copie</li>
              <li>Cole o texto abaixo e clique em "Processar com IA"</li>
              <li>Ou envie um arquivo PDF/texto do cardápio</li>
            </ol>
          </div>

          <textarea
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
             placeholder="Cole aqui o texto do seu cardápio atual..."
            className="w-full h-32 bg-secondary text-foreground text-xs px-3 py-2 rounded-lg border border-border focus:border-primary focus:outline-none resize-none"
          />

          <div className="flex gap-2 flex-wrap">
            <button
              onClick={() => pasteText.trim().length >= 10 && processWithAI(pasteText)}
              disabled={pasteText.trim().length < 10}
              className="flex items-center gap-1.5 bg-primary text-primary-foreground px-4 py-2 rounded-lg text-xs font-bold disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" /> Processar com IA
            </button>
            <button onClick={() => pdfRef.current?.click()} className="flex items-center gap-1.5 bg-muted text-muted-foreground px-3 py-2 rounded-lg text-xs hover:bg-muted/80">
              <FileText className="h-3.5 w-3.5" /> Enviar Arquivo
            </button>
            <input ref={pdfRef} type="file" accept=".pdf,.txt,.csv,application/pdf,text/csv,text/plain,application/vnd.ms-excel" onChange={handlePDFFile} className="hidden" />
          </div>
          <button onClick={() => { setMode(null); setPasteText(""); }} className="text-xs text-muted-foreground hover:underline">← Voltar</button>
        </div>
      )}

      {/* AI Loading */}
      {aiLoading && (
        <div className="flex flex-col items-center gap-3 py-6">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-xs text-muted-foreground">Analisando cardápio com IA...</p>
          <p className="text-[10px] text-muted-foreground/60">Isso pode levar alguns segundos</p>
        </div>
      )}

      {/* ItaSuper Source Banner */}
      {parsed && mode === "itasuper" && itasuperSource && (
        <div className="bg-primary/10 border border-primary/30 rounded-lg p-3 flex items-center gap-2">
          <FileDown className="h-4 w-4 text-primary flex-shrink-0" />
          <div>
            <p className="text-xs font-bold text-foreground">Cardápio importado de: {itasuperSource}</p>
            <p className="text-[10px] text-muted-foreground">Clique no preço de qualquer produto para ajustar antes de importar</p>
          </div>
        </div>
      )}

      {/* Results Preview */}
      {parsed && (
        <div className="space-y-3">
          <div className="flex gap-3 text-xs">
            <span className="text-green-600 dark:text-green-400 font-bold">✓ {validCount} válidos</span>
            {invalidCount > 0 && (
              <span className="text-destructive font-bold flex items-center gap-1">
                <AlertTriangle className="h-3 w-3" /> {invalidCount} com erro
              </span>
            )}
          </div>

          <div className="max-h-60 overflow-auto rounded-lg border border-border">
            <table className="w-full text-xs">
              <thead className="bg-muted sticky top-0">
                <tr>
                  <th className="text-left px-2 py-1.5 font-medium">Seção</th>
                  <th className="text-left px-2 py-1.5 font-medium">Nome</th>
                  <th className="text-right px-2 py-1.5 font-medium">Preço</th>
                  <th className="text-center px-2 py-1.5 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {parsed.map((p, i) => (
                  <tr key={i} className={`border-t border-border ${!p.valid ? "bg-destructive/10" : ""}`}>
                    <td className="px-2 py-1.5 text-muted-foreground">{p.section}</td>
                    <td className="px-2 py-1.5">{p.name || "—"}</td>
                    <td className="px-2 py-1.5 text-right">
                      {editingPriceIdx === i ? (
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          defaultValue={p.price.toFixed(2)}
                          className="w-20 bg-secondary text-foreground text-right text-xs px-1.5 py-0.5 rounded border border-primary focus:outline-none"
                          autoFocus
                          onBlur={(e) => updateProductPrice(i, parseFloat(e.target.value) || 0)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") updateProductPrice(i, parseFloat((e.target as HTMLInputElement).value) || 0);
                            if (e.key === "Escape") setEditingPriceIdx(null);
                          }}
                        />
                      ) : (
                        <button
                          onClick={() => setEditingPriceIdx(i)}
                          className="hover:bg-primary/10 px-1.5 py-0.5 rounded transition-colors group inline-flex items-center gap-1"
                          title="Clique para editar preço"
                        >
                          {formatBRL(p.price)}
                          <Edit2 className="h-2.5 w-2.5 text-muted-foreground opacity-0 group-hover:opacity-100" />
                        </button>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-center">
                      {p.valid ? (
                        <span className="text-green-600 dark:text-green-400">✓</span>
                      ) : (
                        <span className="text-destructive text-[10px]">{p.error}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex gap-2">
            <button
              onClick={doImport}
              disabled={importing || validCount === 0}
              className="flex items-center gap-1.5 bg-primary text-primary-foreground px-4 py-2 rounded-lg text-xs font-bold disabled:opacity-50"
            >
              {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              Importar {validCount} Produtos
            </button>
            <button onClick={() => { setParsed(null); setMode(null); setPasteText(""); setItasuperSource(null); }} className="text-muted-foreground text-xs px-3 py-2">
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
