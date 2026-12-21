import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { useBRLInput, formatBRLDisplay, parseBRLCentsInput } from "@/hooks/useBRLInput";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { readPizzaCatalogConfig, hasPizzaCatalog } from "@/types/pizza";
import { resolvePdvSegment } from "@/pages/pdv/state/pdvSegment";
import { effectiveFormCategory } from "@/pages/pdv/state/pdvSegmentForm";

interface CategoryProductFieldsProps {
  category: string;
  metadata: Record<string, any>;
  onChange: (metadata: Record<string, any>) => void;
  onNameChange?: (name: string) => void; // opcional — usado pelos templates de adega
  storeId?: string;
}

const ManagedTextField = ({
  label,
  value,
  placeholder,
  onCommit,
}: {
  label: string;
  value: string;
  placeholder: string;
  onCommit: (value: string) => void;
}) => {
  const [localValue, setLocalValue] = useState(value || "");

  useEffect(() => {
    setLocalValue(value || "");
  }, [value]);

  return (
    <div className="space-y-1">
      <label className="text-xs font-bold text-foreground/70">{label}</label>
      <input
        type="text"
        value={localValue}
        onChange={(e) => setLocalValue(e.target.value)}
        onBlur={() => onCommit(localValue)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onCommit(localValue);
            e.currentTarget.blur();
          }
        }}
        placeholder={placeholder}
        className="w-full bg-muted text-foreground px-3 py-1.5 rounded-lg text-xs border border-border focus:border-primary focus:outline-none"
      />
    </div>
  );
};

interface PizzaSize { name: string; price: number }

const BRLPriceRowInput = ({ value, onCommit }: { value: number; onCommit: (v: number) => void }) => {
  const [display, setDisplay] = useState(value > 0 ? formatBRLDisplay(value) : "");
  const [isEditing, setIsEditing] = useState(false);

  // Sincroniza apenas quando não está editando para evitar pular o cursor
  useEffect(() => {
    if (!isEditing) {
      setDisplay(value > 0 ? formatBRLDisplay(value) : "");
    }
  }, [value, isEditing]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    // Atualiza apenas o display local enquanto digita — NÃO propaga ao pai
    // (commit acontece no blur). Isso evita re-render em cascata do form
    // pai a cada tecla, que fecha o teclado no mobile.
    if (!raw.replace(/\D/g, "")) {
      setDisplay("");
      return;
    }
    const n = parseBRLCentsInput(raw);
    setDisplay(formatBRLDisplay(n));
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      value={display}
      onChange={handleChange}
      onFocus={() => setIsEditing(true)}
      onBlur={() => {
        setIsEditing(false);
        const n = display ? parseBRLCentsInput(display) : 0;
        setDisplay(n > 0 ? formatBRLDisplay(n) : "");
        if (n !== value) onCommit(n);
      }}
      placeholder="0,00"
      className="min-w-0 flex-1 bg-transparent text-right text-sm font-semibold text-foreground placeholder:text-muted-foreground focus:outline-none"
    />
  );
};

const PizzaSizesField = ({
  metadata,
  onChange,
}: {
  metadata: Record<string, any>;
  onChange: (metadata: Record<string, any>) => void;
}) => {
  const sizes: PizzaSize[] = Array.isArray(metadata.sizes) ? metadata.sizes : [];
  const [name, setName] = useState("");
  const price = useBRLInput(0);

  const update = (next: PizzaSize[]) => onChange({ ...metadata, sizes: next });

  const add = () => {
    const n = name.trim();
    const p = price.value;
    if (!n || !Number.isFinite(p) || p < 0) return;
    if (sizes.some(s => s.name.toLowerCase() === n.toLowerCase())) return;
    update([...sizes, { name: n, price: p }]);
    setName(""); price.reset(0);
  };

  const remove = (i: number) => update(sizes.filter((_, idx) => idx !== i));
  const editPrice = (i: number, p: number) => {
    if (!Number.isFinite(p) || p < 0) return;
    const next = [...sizes];
    next[i] = { ...next[i], price: p };
    update(next);
  };

  const presets = ["P", "M", "G", "Família", "Broto"].filter(p => !sizes.some(s => s.name === p));

  return (
    <div className="space-y-2">
      {sizes.length > 0 && (
        <div className="space-y-2">
          {sizes.map((s, i) => (
            <div key={`${s.name}-${i}`} className="flex items-center gap-2 sm:gap-3 rounded-xl border border-border bg-card p-2 sm:p-3 shadow-sm transition-all hover:border-primary/30">
              <div className="flex h-8 w-10 sm:w-12 items-center justify-center rounded-lg bg-primary/10 text-[10px] font-black uppercase tracking-wider text-primary flex-shrink-0">
                {s.name}
              </div>
              <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2 rounded-lg border border-border bg-muted/50 px-2 sm:px-3 py-2 sm:py-2.5 focus-within:border-primary focus-within:bg-background transition-colors">
                <span className="text-xs font-bold text-muted-foreground/70">R$</span>
                <BRLPriceRowInput value={s.price} onCommit={(v) => editPrice(i, v)} />
              </div>
              <button 
                type="button" 
                onClick={() => remove(i)} 
                className="flex h-8 w-8 sm:h-9 sm:w-9 flex-shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
                aria-label="Remover tamanho"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {presets.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {presets.map(p => (
            <button
              key={p}
              type="button"
              onClick={() => setName(p)}
              className="text-[11px] font-semibold px-2 py-1 rounded-lg border border-border bg-muted/40 hover:bg-muted hover:border-primary/30"
            >
              + {p}
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        <input
          type="text"
          placeholder="Tamanho (ex: P, M, G)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="flex-1 min-w-[120px] bg-muted text-foreground px-2.5 py-1.5 rounded-lg text-xs border border-border focus:border-primary focus:outline-none"
        />
        <div className="w-24 sm:w-28 flex items-center gap-1 bg-muted text-foreground px-2 py-1.5 rounded-lg text-xs border border-border focus-within:border-primary">
          <span className="text-muted-foreground">R$</span>
          <input
            type="text"
            inputMode="numeric"
            placeholder="0,00"
            value={price.display}
            onChange={(e) => price.onChange(e.target.value)}
            onBlur={() => { if (price.value > 0) price.reset(price.value); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
            className="flex-1 min-w-0 bg-transparent focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={add}
          className="bg-primary/20 text-primary px-2.5 py-1.5 rounded-lg text-xs font-bold flex-shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      <p className="text-[10px] text-muted-foreground">
        Se nenhum tamanho for cadastrado, o cliente verá apenas o preço base do produto.
      </p>
    </div>
  );
};

/**
 * Editor "catálogo profissional": escolhe categoria do sabor e (opcional) sobrescreve
 * preços por tamanho. Aparece quando a loja tem `pizza_sizes_catalog`+`pizza_flavor_categories`.
 */
const PizzaCatalogField = ({
  metadata,
  onChange,
  catalog,
}: {
  metadata: Record<string, any>;
  onChange: (metadata: Record<string, any>) => void;
  catalog: ReturnType<typeof readPizzaCatalogConfig>;
}) => {
  const categoryId: string | undefined = metadata.pizza_category_id;
  const overrides: Record<string, number> = (metadata.pizza_size_overrides || {}) as Record<string, number>;
  const unavailable: string[] = Array.isArray(metadata.pizza_unavailable_sizes) ? metadata.pizza_unavailable_sizes : [];

  const setCategory = (id: string) => onChange({ ...metadata, pizza_category_id: id });
  const setOverride = (sizeId: string, value: number) => {
    const next = { ...overrides };
    if (value > 0) next[sizeId] = value;
    else delete next[sizeId];
    onChange({ ...metadata, pizza_size_overrides: next });
  };
  const toggleUnavailable = (sizeId: string) => {
    const has = unavailable.includes(sizeId);
    const next = has ? unavailable.filter((id) => id !== sizeId) : [...unavailable, sizeId];
    onChange({ ...metadata, pizza_unavailable_sizes: next });
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label className="text-xs font-bold text-foreground/70">Categoria do sabor</label>
        <div className="flex flex-wrap gap-1.5">
          {catalog.categories.map((c) => {
            const sel = categoryId === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setCategory(c.id)}
                className={`text-xs font-bold px-3 py-1.5 rounded-full border-2 transition-colors ${
                  sel ? "bg-primary text-primary-foreground border-primary" : "bg-muted/40 border-transparent text-muted-foreground"
                }`}
              >
                {c.name}
              </button>
            );
          })}
        </div>
        {!categoryId && (
          <p className="text-[10px] text-amber-600 dark:text-amber-400">
            ⚠ Sem categoria, o sistema usa o preço base do produto.
          </p>
        )}
      </div>

      <details className="rounded-xl border border-border/60 bg-muted/20">
        <summary className="cursor-pointer list-none px-3 py-2 text-xs font-semibold text-foreground/80">
          Sobrescrever preço por tamanho (opcional)
        </summary>
        <div className="px-3 pb-3 pt-1 space-y-2 border-t border-border/40">
          {catalog.sizes.filter((s) => s.active).map((s) => {
            const base = (categoryId && catalog.priceMatrix[categoryId]?.[s.id]) || 0;
            const override = overrides[s.id] || 0;
            const isUnav = unavailable.includes(s.id);
            return (
              <div key={s.id} className="flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-foreground">{s.name}</p>
                  <p className="text-[10px] text-muted-foreground">
                    {isUnav ? "Indisponível neste tamanho" : base > 0 ? `Base: ${formatBRLDisplay(base)}` : "Sem preço base"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => toggleUnavailable(s.id)}
                  className={`text-[10px] px-2 py-1 rounded-md font-bold ${
                    isUnav ? "bg-destructive/15 text-destructive" : "bg-muted text-muted-foreground"
                  }`}
                >
                  {isUnav ? "Indisponível" : "Disponível"}
                </button>
                <div className="w-24 flex items-center gap-1 bg-background text-foreground px-2 py-1.5 rounded-lg text-xs border border-border focus-within:border-primary">
                  <span className="text-muted-foreground">R$</span>
                  <BRLPriceRowInput value={override} onCommit={(v) => setOverride(s.id, v)} />
                </div>
              </div>
            );
          })}
          <p className="text-[10px] text-muted-foreground">
            Deixe em branco para usar o preço base da matriz da loja.
          </p>
        </div>
      </details>
    </div>
  );
};

const CategoryProductFields = ({ category, metadata, onChange, onNameChange, storeId }: CategoryProductFieldsProps) => {
  const set = (key: string, value: any) => onChange({ ...metadata, [key]: value });

  // Lê configuração de "tamanho único" da loja (afeta apenas pizzaria)
  const { data: storeSettingsRow } = useQuery({
    queryKey: ["store-settings-for-category", storeId],
    enabled: !!storeId,
    queryFn: async () => {
      const { data } = await (supabase as any).from("stores").select("settings, category, categories, store_type, plan_type").eq("id", storeId!).single();
      return data;
    },
  });
  const pizzaSingleSize: boolean = !!(storeSettingsRow?.settings as any)?.pizza_single_size;
  const pastelSingleSize: boolean = !!(storeSettingsRow?.settings as any)?.pastel_single_size;
  const pizzaCatalog = readPizzaCatalogConfig((storeSettingsRow as any)?.settings);
  const pizzaCatalogActive = hasPizzaCatalog(pizzaCatalog);
  const storeCats: string[] = [
    (storeSettingsRow as any)?.category,
    ...(((storeSettingsRow as any)?.categories || []) as string[]),
  ].filter(Boolean);
  // Ajuste 21/12: loja Somente PDV segue o SEGMENTO, não a
  // categoria legada. Varejo com category='pasteis' não mostra
  // Tamanhos do Pastel nem "É sabor de pastel" — nem no produto
  // novo, nem editando produto antigo, nem após recarregar.
  // Loja com delivery mantém a leitura antiga (vitrine intacta).
  const isPdvOnlyStore = (storeSettingsRow as any)?.plan_type === "pdv_only";
  const pdvSegment = isPdvOnlyStore
    ? resolvePdvSegment(storeSettingsRow as any).segment
    : null;
  const effectiveCategory = pdvSegment
    ? effectiveFormCategory(pdvSegment, category)
    : category;
  const storeHasPastel = pdvSegment
    ? pdvSegment === "pastelaria"
    : storeCats.includes("pasteis");

  const addToList = (key: string, value: string) => {
    if (!value.trim()) return;
    set(key, [...(metadata[key] || []), value.trim()]);
  };

  const removeFromList = (key: string, index: number) => {
    const list = [...(metadata[key] || [])];
    list.splice(index, 1);
    set(key, list);
  };

  const [tempInputs, setTempInputs] = useState<Record<string, string>>({});

  const renderListField = (label: string, fieldKey: string, placeholder: string) => (
    <div className="space-y-1.5" key={fieldKey}>
      <label className="text-xs font-bold text-foreground/70">{label}</label>
      <div className="flex flex-wrap gap-1.5">
        {(metadata[fieldKey] || []).map((item: string, i: number) => (
          <span key={i} className="bg-primary/15 text-primary text-xs px-2.5 py-1 rounded-full flex items-center gap-1 font-medium">
            {item}
            <button onClick={() => removeFromList(fieldKey, i)} className="hover:text-destructive"><X className="h-3 w-3" /></button>
          </span>
        ))}
      </div>
      <div className="flex gap-1.5">
        <input
          type="text"
          placeholder={placeholder}
          value={tempInputs[fieldKey] || ""}
          onChange={(e) => setTempInputs({ ...tempInputs, [fieldKey]: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addToList(fieldKey, tempInputs[fieldKey] || "");
              setTempInputs({ ...tempInputs, [fieldKey]: "" });
            }
          }}
          className="flex-1 bg-muted text-foreground px-3 py-1.5 rounded-lg text-xs border border-border focus:border-primary focus:outline-none"
        />
        <button
          type="button"
          onClick={() => { addToList(fieldKey, tempInputs[fieldKey] || ""); setTempInputs({ ...tempInputs, [fieldKey]: "" }); }}
          className="bg-primary/20 text-primary px-2.5 py-1.5 rounded-lg text-xs font-bold"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );

  const renderToggle = (label: string, fieldKey: string) => (
    <div className="flex items-center justify-between" key={fieldKey}>
      <label className="text-xs font-bold text-foreground/70">{label}</label>
      <button
        type="button"
        role="switch"
        aria-checked={!!metadata[fieldKey]}
        aria-label={label}
        onClick={() => set(fieldKey, !metadata[fieldKey])}
        className={`w-10 h-5 rounded-full transition-colors relative ${metadata[fieldKey] ? "bg-primary" : "bg-muted-foreground/30"}`}
      >
        <div className={`w-4 h-4 bg-white rounded-full absolute top-0.5 transition-transform ${metadata[fieldKey] ? "translate-x-5" : "translate-x-0.5"}`} />
      </button>
    </div>
  );

  const renderTextField = (label: string, fieldKey: string, placeholder: string) => (
    <ManagedTextField
      key={fieldKey}
      label={label}
      value={metadata[fieldKey] || ""}
      placeholder={placeholder}
      onCommit={(value) => set(fieldKey, value)}
    />
  );

  const renderBeverageToggle = (categoryFields: React.ReactNode) => (
    <>
      <div className="bg-muted/50 border border-border rounded-xl p-3 space-y-2">
        {renderToggle("🥤 Este produto é uma bebida?", "is_beverage")}
        {metadata.is_beverage && (
          <div className="bg-accent/10 border border-accent/20 rounded-xl p-3 space-y-3 mt-2">
            {renderTextField("Volume", "drink_volume", "Ex: 350ml, 500ml, 1L...")}
          </div>
        )}
      </div>
      {storeHasPastel && effectiveCategory !== "pasteis" && !metadata.is_beverage && (
        <div className="bg-primary/5 border border-primary/20 rounded-xl p-3 space-y-1">
          {renderToggle("🥟 É sabor de pastel? (aparece no modal Monte seu Pastel)", "is_pastel_flavor")}
          <p className="text-[10px] text-muted-foreground">
            Ative para produtos que são <b>recheios de pastel</b> (ex.: Carne, Frango, Queijo), mesmo que estejam em outra categoria.
          </p>
          {metadata.is_pastel_flavor && (
            <div className="pt-2 mt-1 border-t border-primary/15 space-y-1">
              {renderToggle("👁️ Exibir apenas no modal do pastel?", "modal_only")}
              <p className="text-[10px] text-muted-foreground">
                Quando ativado, o produto <b>não aparece</b> no cardápio normal — só na seleção de sabores do modal. Se desativado, aparece nos dois lugares.
              </p>
            </div>
          )}
        </div>
      )}
      {!metadata.is_beverage && categoryFields}
    </>
  );

  const FieldBox = ({ emoji, title, children }: { emoji: string; title: string; children: React.ReactNode }) => (
    <div className="bg-primary/5 border border-primary/20 rounded-xl p-3 space-y-3">
      <div className="text-primary text-xs font-bold">{emoji} {title}</div>
      {children}
    </div>
  );

  const lancheFields = (
    <FieldBox emoji="🍔" title="Detalhes do Lanche">
      <div className="space-y-1.5">
        <label className="text-xs font-bold text-foreground/70">Tipo do item</label>
        <select
          value={metadata.snack_item_type || "lanche"}
          onChange={(e) =>
            onChange({
              ...metadata,
              snack_item_type: e.target.value,
              is_combo: e.target.value === "combo" ? true : metadata.is_combo,
            })
          }
          className="w-full rounded-lg border border-border bg-muted px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
        >
          <option value="lanche">Lanche</option>
          <option value="combo">Combo</option>
          <option value="adicional">Adicional</option>
          <option value="bebida">Bebida</option>
          <option value="acompanhamento">Acompanhamento</option>
          <option value="sobremesa">Sobremesa</option>
        </select>
      </div>
      {renderTextField("Observações padrão", "snack_default_observations", "Ex: sem cebola, ponto da carne...")}
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Adicionais (ex.: queijo extra) são cadastrados e vinculados na aba{" "}
        <b>Adicionais</b> de Produtos — o preço soma na venda, sem duplicar
        produto. Combo com preço fechado e itens que baixam do estoque é
        montado na aba <b>Combos</b>; aqui o tipo só classifica o item.
      </p>
    </FieldBox>
  );

  const pizzaFields = (
    <FieldBox emoji="🍕" title="Detalhes da Pizza">
      {/* Sabor antigo (com tamanhos/catálogo) já nasce ligado; simples não é forçado. */}
      <div className="flex items-center justify-between">
        <label className="text-xs font-bold text-foreground/70">É sabor de pizza?</label>
        <button
          type="button"
          role="switch"
          aria-checked={!!(metadata.is_pizza_flavor ?? ((Array.isArray(metadata.sizes) && metadata.sizes.length > 0) || metadata.pizza_category_id))}
          aria-label="É sabor de pizza?"
          onClick={() =>
            set(
              "is_pizza_flavor",
              !(metadata.is_pizza_flavor ?? ((Array.isArray(metadata.sizes) && metadata.sizes.length > 0) || metadata.pizza_category_id)),
            )
          }
          className={`w-10 h-5 rounded-full transition-colors relative ${(metadata.is_pizza_flavor ?? ((Array.isArray(metadata.sizes) && metadata.sizes.length > 0) || metadata.pizza_category_id)) ? "bg-primary" : "bg-muted-foreground/30"}`}
        >
          <div className={`w-4 h-4 bg-white rounded-full absolute top-0.5 transition-transform ${(metadata.is_pizza_flavor ?? ((Array.isArray(metadata.sizes) && metadata.sizes.length > 0) || metadata.pizza_category_id)) ? "translate-x-5" : "translate-x-0.5"}`} />
        </button>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Desligado, é produto simples da pizzaria (refrigerante, sobremesa) e
        vende pelo preço base. Ligado, informe o preço de cada tamanho —
        sabor sem preço num tamanho fica indisponível naquele tamanho,
        nunca vende por R$ 0,00. Bordas e a regra do meio a meio ficam na
        aba <b>Pizza</b> de Produtos.
      </p>
      {!!(metadata.is_pizza_flavor ?? ((Array.isArray(metadata.sizes) && metadata.sizes.length > 0) || metadata.pizza_category_id)) &&
        (pizzaSingleSize ? (
          <p className="text-[11px] text-muted-foreground">
            Sua pizzaria está configurada para <b>um único tamanho</b>: vale o
            preço base do produto. Para vender em vários tamanhos, desative
            essa opção na aba <b>Pizza → Regras</b>.
          </p>
        ) : pizzaCatalogActive ? (
          <PizzaCatalogField metadata={metadata} onChange={onChange} catalog={pizzaCatalog} />
        ) : (
          <PizzaSizesField metadata={metadata} onChange={onChange} />
        ))}
    </FieldBox>
  );

  const varejoFields = (
    <FieldBox emoji="🛒" title="Detalhes do Varejo">
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Unidade de venda, código/EAN, código interno, estoque e estoque
        mínimo ficam nos campos acima deste formulário. Produto por peso
        usa unidade <b>kg/g</b> e o preço por kg; a busca da venda encontra
        pelo código de barras e pelo código interno.
      </p>
      {renderTextField("Marca / fabricante", "brand", "Ex: marca do produto...")}
      {renderTextField("Local na loja (opcional)", "shelf_location", "Ex: corredor 2, prateleira B...")}
    </FieldBox>
  );

  const categoryFieldsMap: Record<string, React.ReactNode> = {
    pizzas: pizzaFields,
    pasteis: (
      <FieldBox emoji="🥟" title="Tamanhos do Pastel">
        {pastelSingleSize ? (
          <p className="text-[11px] text-muted-foreground -mt-1">
            Sua pastelaria está configurada para <b>um único tamanho</b>. O cliente verá apenas o preço base do produto.
            Para vender pastel em vários tamanhos, desative essa opção em <b>Pizzaria/Pastel → Regras de Combinação</b>.
          </p>
        ) : (
          <>
            <p className="text-[11px] text-muted-foreground -mt-1">
              Defina os tamanhos disponíveis (ex: Pequeno, Grande) com o preço de cada um.
              Aparecem para o cliente ao escolher 1 sabor e no modal meio-a-meio.
            </p>
            <PizzaSizesField metadata={metadata} onChange={onChange} />
          </>
        )}
        <div className="mt-3 pt-3 border-t border-primary/15 space-y-1">
          {renderToggle("🥟 É sabor de pastel? (aparece no modal Monte seu Pastel)", "is_pastel_flavor")}
          <p className="text-[10px] text-muted-foreground">
            Ative para produtos que são <b>recheios de pastel</b> (ex.: Carne, Frango, Queijo). Lanches, porções e bebidas devem ficar desativados para não aparecerem na seleção de sabores.
          </p>
          {metadata.is_pastel_flavor && (
            <div className="pt-2 mt-1 border-t border-primary/15 space-y-1">
              {renderToggle("👁️ Exibir apenas no modal do pastel?", "modal_only")}
              <p className="text-[10px] text-muted-foreground">
                Quando ativado, o produto <b>não aparece</b> no cardápio normal — só na seleção de sabores do modal.
              </p>
            </div>
          )}
        </div>
      </FieldBox>
    ),
    esfihas: (
      <FieldBox emoji="🫓" title="Detalhes da Esfiha">
        {renderListField("Tipo de massa", "dough_types", "Ex: Aberta, Fechada...")}
        {renderTextField("Quantidade (pacote)", "pack_quantity", "Ex: 10 unidades, 20 unidades...")}
        {renderToggle("Serve p/ compartilhar?", "shareable")}
        {renderToggle("Produto é um combo?", "is_combo")}
        {metadata.is_combo && renderListField("Itens do Combo", "combo_items", "Ex: 10 esfihas + Refri...")}
      </FieldBox>
    ),
    lanches: lancheFields,
    farmacias: (
      <FieldBox emoji="💊" title="Classificação e detalhes de farmácia">
        <p className="-mt-1 text-[11px] leading-relaxed text-muted-foreground">
          Informe somente dados objetivos do produto. Itens que dependem de receita ou validação da farmácia ficam visíveis no catálogo, mas não entram no checkout do ItaSuper.
        </p>

        <div className="space-y-1.5">
          <label className="text-xs font-bold text-foreground/70">Tipo de item</label>
          <select
            value={metadata.pharma_type || "other"}
            onChange={(event) => set("pharma_type", event.target.value)}
            className="w-full rounded-lg border border-border bg-muted px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
          >
            <option value="medicine">Medicamento</option>
            <option value="personal_care">Higiene e cuidados pessoais</option>
            <option value="baby">Bebê e infantil</option>
            <option value="vitamin_supplement">Vitaminas e suplementos</option>
            <option value="convenience">Conveniência</option>
            <option value="other">Outro item de farmácia</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-bold text-foreground/70">Modalidade de venda no app</label>
          <select
            value={metadata.sale_mode || (metadata.requires_prescription || metadata.controlled ? "pharmacy_validation" : "platform_checkout")}
            onChange={(event) => set("sale_mode", event.target.value)}
            className="w-full rounded-lg border border-border bg-muted px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
          >
            <option value="platform_checkout">Venda normal pelo checkout</option>
            <option value="pharmacy_validation">Validação pela farmácia (fora do checkout)</option>
            <option value="not_available_app">Somente consulta no catálogo</option>
          </select>
          <p className="text-[10px] leading-relaxed text-muted-foreground">
            Use checkout normal somente para itens liberados pela operação da loja. Não use esta tela para prometer validação de receita pela plataforma.
          </p>
        </div>

        <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <label className="text-xs font-bold text-foreground/80">📋 Receita obrigatória?</label>
            <button
              type="button"
              onClick={() => onChange({
                ...metadata,
                requires_prescription: !metadata.requires_prescription,
                sale_mode: !metadata.requires_prescription ? "pharmacy_validation" : (metadata.sale_mode === "pharmacy_validation" ? "platform_checkout" : metadata.sale_mode || "platform_checkout"),
              })}
              className={`relative h-5 w-10 rounded-full transition-colors ${metadata.requires_prescription ? "bg-primary" : "bg-muted-foreground/30"}`}
              aria-label="Alternar receita obrigatória"
            >
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${metadata.requires_prescription ? "translate-x-5" : "translate-x-0.5"}`} />
            </button>
          </div>
          <div className="flex items-center justify-between gap-3">
            <label className="text-xs font-bold text-foreground/80">🔒 Produto controlado?</label>
            <button
              type="button"
              onClick={() => onChange({
                ...metadata,
                controlled: !metadata.controlled,
                sale_mode: !metadata.controlled ? "pharmacy_validation" : (metadata.sale_mode === "pharmacy_validation" ? "platform_checkout" : metadata.sale_mode || "platform_checkout"),
              })}
              className={`relative h-5 w-10 rounded-full transition-colors ${metadata.controlled ? "bg-primary" : "bg-muted-foreground/30"}`}
              aria-label="Alternar produto controlado"
            >
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${metadata.controlled ? "translate-x-5" : "translate-x-0.5"}`} />
            </button>
          </div>
          {(metadata.requires_prescription || metadata.controlled) && (
            <p className="text-[10px] leading-relaxed text-amber-800 dark:text-amber-200">
              Este item será bloqueado no carrinho e no checkout comum. A farmácia deve seguir seu processo próprio de validação e dispensação.
            </p>
          )}
        </div>

        {renderTextField("Princípio ativo", "active_ingredient", "Ex: paracetamol...")}
        {renderTextField("Dosagem / concentração", "dosage", "Ex: 500 mg, 200 ml...")}
        {renderTextField("Forma farmacêutica", "pharma_form", "Ex: comprimido, cápsula, solução...")}
        {renderTextField("Fabricante / marca", "manufacturer", "Ex: EMS, Medley, Nivea...")}
        {renderTextField("Quantidade na embalagem", "pack_quantity", "Ex: 20 comprimidos, 100 ml...")}
        {renderToggle("Produto genérico?", "is_generic")}
      </FieldBox>
    ),
    sobremesas: (
      <FieldBox emoji="🍰" title="Detalhes do Doce">
        {renderListField("Sabores disponíveis", "flavors", "Ex: Chocolate, Morango, Baunilha...")}
        {renderTextField("Tamanho / Peso", "size_weight", "Ex: 300g, 500ml, fatia...")}
        {renderToggle("Vende por unidade?", "sells_unit")}
      </FieldBox>
    ),
    japonesa: (
      <FieldBox emoji="🍣" title="Detalhes do Prato">
        {renderTextField("Quantidade de peças", "pieces_count", "Ex: 4, 8, 10, 20...")}
        {renderListField("Proteínas", "proteins", "Ex: Salmão, Atum, Camarão...")}
        {renderToggle("Serve p/ compartilhar?", "shareable")}
      </FieldBox>
    ),
    cafeteria: (
      <FieldBox emoji="☕" title="Detalhes do Produto">
        {renderListField("Sabores disponíveis", "flavors", "Ex: Chocolate, Red Velvet...")}
        {renderToggle("Pode aquecer?", "can_heat")}
      </FieldBox>
    ),
    churrasco: (
      <FieldBox emoji="🥩" title="Detalhes do Churrasco">
        {renderTextField("Peso / Porção", "portion_weight", "Ex: 300g, 500g, 1kg...")}
        {renderListField("Ponto da carne", "meat_doneness", "Ex: Mal passado, Ao ponto...")}
        {metadata.is_combo && renderListField("Itens do Kit", "combo_items", "Ex: 500g Picanha, Farofa...")}
        {renderToggle("Produto é um combo/kit?", "is_combo")}
        {renderToggle("Serve p/ compartilhar?", "shareable")}
      </FieldBox>
    ),
    adegas: (
      <FieldBox emoji="🍷" title="Detalhes do Produto">

        {/* ── Templates rápidos (carrossel horizontal) ──────────────── */}
        <div className="space-y-1.5">
          <label className="text-[11px] text-muted-foreground">Atalhos (toque p/ preencher):</label>
          <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1 scrollbar-thin">
            {[
              { label: "🍺 Heineken 600ml",  name: "Heineken 600ml",   data: { drink_type: "Cerveja",     packaging: "Garrafa",   volume: "600ml", alcohol_content: "5%",  brand: "Heineken",  serve_cold: true, temp_option: "cold" } },
              { label: "🍺 Heineken Lata",    name: "Heineken Lata",    data: { drink_type: "Cerveja",     packaging: "Lata",      volume: "350ml", alcohol_content: "5%",  brand: "Heineken",  serve_cold: true, temp_option: "cold" } },
              { label: "🍺 Budweiser Lata",   name: "Budweiser Lata",   data: { drink_type: "Cerveja",     packaging: "Lata",      volume: "350ml", alcohol_content: "5%",  brand: "Budweiser", serve_cold: true, temp_option: "cold" } },
              { label: "🍺 Brahma Lata",      name: "Brahma Lata",      data: { drink_type: "Cerveja",     packaging: "Lata",      volume: "350ml", alcohol_content: "4.8%",brand: "Brahma",    serve_cold: true, temp_option: "cold" } },
              { label: "🍺 Corona Long Neck", name: "Corona Long Neck", data: { drink_type: "Cerveja",     packaging: "Long Neck", volume: "330ml", alcohol_content: "4.5%",brand: "Corona",    serve_cold: true, temp_option: "cold" } },
              { label: "🍺 Skol Lata",        name: "Skol Lata",        data: { drink_type: "Cerveja",     packaging: "Lata",      volume: "350ml", alcohol_content: "4.7%",brand: "Skol",      serve_cold: true, temp_option: "cold" } },
              { label: "🍷 Vinho Tinto",      name: "Vinho Tinto",      data: { drink_type: "Vinho",       packaging: "Garrafa",   volume: "750ml", alcohol_content: "13%", brand: "",          serve_cold: false, temp_option: "ambient" } },
              { label: "🥂 Vinho Branco",     name: "Vinho Branco",     data: { drink_type: "Vinho",       packaging: "Garrafa",   volume: "750ml", alcohol_content: "12%", brand: "",          serve_cold: true, temp_option: "cold" } },
              { label: "🥃 Vodka",            name: "Vodka",            data: { drink_type: "Destilado",   packaging: "Garrafa",   volume: "750ml", alcohol_content: "40%", brand: "",          serve_cold: false, temp_option: "ambient" } },
              { label: "🥃 Whisky",           name: "Whisky",           data: { drink_type: "Destilado",   packaging: "Garrafa",   volume: "750ml", alcohol_content: "40%", brand: "",          serve_cold: false, temp_option: "ambient" } },
              { label: "⚡ Red Bull",          name: "Red Bull 250ml",   data: { drink_type: "Energético",  packaging: "Lata",      volume: "250ml", alcohol_content: "",    brand: "Red Bull",  serve_cold: true, temp_option: "cold" } },
              { label: "⚡ Monster",           name: "Monster 473ml",    data: { drink_type: "Energético",  packaging: "Lata",      volume: "473ml", alcohol_content: "",    brand: "Monster",   serve_cold: true, temp_option: "cold" } },
              { label: "🥤 Coca-Cola Lata",   name: "Coca-Cola Lata",   data: { drink_type: "Refrigerante",packaging: "Lata",      volume: "350ml", alcohol_content: "",    brand: "Coca-Cola", serve_cold: true, temp_option: "cold" } },
              { label: "💧 Água Mineral",     name: "Água Mineral",     data: { drink_type: "Água",        packaging: "Garrafa",   volume: "500ml", alcohol_content: "",    brand: "",          serve_cold: true, temp_option: "cold" } },
            ].map((t) => (
              <button
                key={t.label}
                type="button"
                onClick={() => {
                  onChange({ ...metadata, ...t.data });
                  if (onNameChange && t.name) onNameChange(t.name);
                }}
                className="shrink-0 text-[11px] font-semibold px-2.5 py-1.5 rounded-full border border-border bg-muted/40 hover:bg-muted hover:border-primary/30 active:scale-95 transition-all whitespace-nowrap"
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="border-t border-border/40 pt-3 space-y-3">
          {/* Tipo + Embalagem em grid de 2 selects compactos */}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-xs font-bold text-foreground/70">Tipo</label>
              <select
                value={metadata.drink_type || ""}
                onChange={(e) => set("drink_type", e.target.value)}
                className="w-full text-xs px-2.5 py-2 rounded-xl border border-border bg-muted/40 text-foreground"
              >
                <option value="">Selecionar…</option>
                {["Cerveja","Vinho","Destilado","Energético","Refrigerante","Água","Outro"].map(t => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-foreground/70">Embalagem</label>
              <select
                value={metadata.packaging || ""}
                onChange={(e) => set("packaging", e.target.value)}
                className="w-full text-xs px-2.5 py-2 rounded-xl border border-border bg-muted/40 text-foreground"
              >
                <option value="">Selecionar…</option>
                {["Lata","Long Neck","Garrafa","Pack","Caixinha","Barril","Outro"].map(p => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Volume sempre visível (o mais usado) */}
          {renderTextField("Volume", "volume", "Ex: 350ml, 600ml, 1L...")}

          {/* Mais opções recolhidas por padrão */}
          <details className="group rounded-xl border border-border/60 bg-muted/20">
            <summary className="cursor-pointer list-none px-3 py-2 text-xs font-semibold text-foreground/80 flex items-center justify-between">
              <span>Mais opções (marca, pack, casco, temperatura…)</span>
              <span className="text-muted-foreground group-open:rotate-180 transition-transform">▾</span>
            </summary>
            <div className="px-3 pb-3 pt-1 space-y-3 border-t border-border/40">
              {/* Pack / fardo */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground/70">
                  Vem em pack/fardo? <span className="text-muted-foreground font-normal">(opcional)</span>
                </label>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => set("pack_qty", "")}
                    className={`text-xs px-3 py-1.5 rounded-xl border transition-all ${
                      !metadata.pack_qty
                        ? "bg-primary/10 border-primary/30 text-primary font-bold"
                        : "bg-muted/40 border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Unidade
                  </button>
                  {["6","8","12","15","24","30"].map(q => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => set("pack_qty", q)}
                      className={`text-xs px-3 py-1.5 rounded-xl border transition-all ${
                        metadata.pack_qty === q
                          ? "bg-primary/10 border-primary/30 text-primary font-bold"
                          : "bg-muted/40 border-border text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {q} un
                    </button>
                  ))}
                </div>
              </div>

              {renderTextField("Marca", "brand", "Ex: Heineken, Absolut...")}
              {metadata.drink_type && !["Água","Refrigerante","Energético"].includes(metadata.drink_type) &&
                renderTextField("Teor alcoólico", "alcohol_content", "Ex: 4.5%, 13%, 40%...")}
              {renderToggle("♻️ Casco retornável", "returnable_bottle")}
              {metadata.returnable_bottle && (() => {
                const pkg = String(metadata.packaging || "").toLowerCase().trim();
                const vol = String(metadata.volume || "").toLowerCase().replace(/\s+/g, "");
                const suggested = pkg && vol ? `${pkg}-${vol}` : "";
                const current = String(metadata.returnable_group || "").trim();
                return (
                  <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-3">
                    {renderTextField("Valor do casco (R$)", "deposit_price", "Ex: 3,00")}

                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-foreground/70">
                        Grupo do vasilhame
                      </label>
                      {suggested ? (
                        <button
                          type="button"
                          onClick={() => set("returnable_group", suggested)}
                          className={`w-full text-left text-xs px-3 py-2 rounded-lg border transition-all ${
                            current === suggested
                              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400 font-bold"
                              : "bg-muted/40 border-border text-foreground hover:border-primary/40"
                          }`}
                        >
                          {current === suggested ? "✓ " : "👉 Usar sugestão: "}
                          <span className="font-mono">{suggested}</span>
                        </button>
                      ) : (
                        <p className="text-[10px] text-amber-600 dark:text-amber-400">
                          ⚠️ Preencha <strong>Embalagem</strong> e <strong>Volume</strong> acima para gerar o grupo automaticamente.
                        </p>
                      )}
                      <input
                        type="text"
                        value={current}
                        onChange={(e) => set("returnable_group", e.target.value.toLowerCase().trim())}
                        placeholder="ou digite manualmente (ex: garrafa-600ml)"
                        className="w-full bg-muted text-foreground px-3 py-1.5 rounded-lg text-xs border border-border focus:border-primary focus:outline-none font-mono"
                      />
                    </div>

                    <div className="text-[10px] text-muted-foreground leading-relaxed space-y-1 border-t border-primary/10 pt-2">
                      <p>
                        💡 <strong>Como funciona:</strong> produtos com o <strong>mesmo grupo</strong> podem ser trocados entre si.
                      </p>
                      <p>
                        Ex: <code className="bg-muted px-1 rounded">garrafa-600ml</code> aceita troca de Heineken ↔ Brahma ↔ Skol (todas garrafa 600ml).
                      </p>
                      <p className="text-amber-600 dark:text-amber-400">
                        ⚠️ Use sempre o mesmo formato em todos os produtos — minúsculas, sem espaços.
                      </p>
                    </div>
                  </div>
                );
              })()}

              {/* Temperatura de serviço */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground/70">Temperatura</label>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { value: "cold",    label: "❄️ Gelado" },
                    { value: "ambient", label: "🌡️ Ambiente" },
                    { value: "both",    label: "❄️🔥 Os dois" },
                  ].map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => onChange({ ...metadata,
                        temp_option: opt.value,
                        serve_cold: opt.value === "cold" || opt.value === "both",
                      })}
                      className={`flex-1 min-w-[80px] text-xs px-2.5 py-2 rounded-xl border transition-all text-center ${
                        metadata.temp_option === opt.value ||
                        (!metadata.temp_option && opt.value === "cold" && metadata.serve_cold)
                          ? "bg-sky-500/10 border-sky-500/30 text-sky-700 dark:text-sky-400 font-bold"
                          : "bg-muted/40 border-border text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </details>
        </div>
      </FieldBox>
    ),
    saudavel: (
      <FieldBox emoji="🥗" title="Detalhes do Produto">
        {renderTextField("Peso / Tamanho", "size_weight", "Ex: 400g, 500ml...")}
        {renderTextField("Calorias", "calories", "Ex: 350 kcal")}
        {renderTextField("Proteínas (g)", "protein_grams", "Ex: 35g")}
        {renderTextField("Carboidratos (g)", "carbs_grams", "Ex: 40g")}
        {renderToggle("Vegano?", "is_vegan")}
        {renderToggle("Vegetariano?", "is_vegetarian")}
        {renderToggle("Sem glúten?", "is_gluten_free")}
        {renderToggle("Sem lactose?", "is_lactose_free")}
        {renderToggle("Low carb?", "is_low_carb")}
      </FieldBox>
    ),
    mercado: varejoFields,
    padaria: varejoFields,
    hortifruti: varejoFields,
    petshop: varejoFields,
    bebidas: null,
    acompanhamentos: lancheFields,
    restaurante: (
      <FieldBox emoji="🍽️" title="Detalhes do Prato">
        {renderTextField("Porção / Tamanho", "portion_size", "Ex: Individual, Família, 500g...")}
        {renderTextField("Acompanhamentos inclusos", "sides", "Ex: Arroz, feijão, salada...")}
        {renderToggle("Serve p/ compartilhar?", "shareable")}
        {renderToggle("Sem glúten?", "is_gluten_free")}
        {renderToggle("Sem lactose?", "is_lactose_free")}
        {renderToggle("Produto é um combo/kit?", "is_combo")}
        {metadata.is_combo && renderListField("Itens do Combo", "combo_items", "Ex: Prato, Suco, Sobremesa...")}
      </FieldBox>
    ),
  };

  // docerias usa os mesmos campos de sobremesas
  const normalizedCategory =
    effectiveCategory === "docerias" ? "sobremesas" : effectiveCategory;
  // No varejo, farmácia/adega são prateleira, não campo de comida:
  // Detalhes do Varejo, sem template de bebida nem classificação
  // farmacêutica (que segue valendo na loja com delivery).
  const categoryFields =
    pdvSegment === "varejo" &&
    ["farmacias", "adegas"].includes(normalizedCategory)
      ? varejoFields
      : categoryFieldsMap[normalizedCategory];

  // Adegas: tudo já é bebida — não exibir o toggle redundante
  if (effectiveCategory === "adegas" && pdvSegment !== "varejo") {
    return <>{categoryFields}</>;
  }

  // Se a categoria não estiver mapeada, ainda assim mostramos o toggle de bebida
  return renderBeverageToggle(categoryFields ?? null);
};

export default CategoryProductFields;
