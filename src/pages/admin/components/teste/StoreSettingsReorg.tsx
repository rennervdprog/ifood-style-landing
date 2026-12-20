/**
 * REORG FASE 5 — cópia de StoreSettingsTeste.
 * Idêntica à cópia Teste, EXCETO:
 *  a. SALVAR POR SEÇÃO: não existe mais um único "Salvar Alterações" no fim
 *     da página. Cada bloco (Loja e logo, Endereço, Entrega e taxas,
 *     Pagamentos, Impressão) tem seu próprio botão Salvar, que grava SÓ os
 *     campos daquele bloco — mesmos destinos (tabela stores, settings JSON
 *     e profiles.whatsapp_number) e mesmas validações do salvar original,
 *     só repartidas por seção. Nada de novo é salvo, nada muda de lugar.
 *  b. TOGGLES COM ESTADO VISÍVEL: os interruptores de Pagamentos usam
 *     ToggleTeste (botão + texto "Ligado"/"Desligado"), não só cor/posição.
 *  c. DOIS WHATSAPPS EXPLICADOS: o campo "WhatsApp de Atendimento" deixa
 *     claro que é o número exibido na vitrine — diferente do número
 *     conectado para avisos automáticos, que vive na aba WhatsApp.
 *  d. A logo continua com salvamento automático próprio (como no original).
 *  e. FASE 5: a prop onlySection renderiza UMA seção por vez (as 6 seções
 *     viraram sub-abas no SettingsTabReorg); o Salvar de cada seção é
 *     fixo (sticky) no rodapé da tela; o âmbar do slug inválido virou
 *     vermelho de erro (regra do Renner: nada de âmbar em layout).
 * Todo o resto (campos, rótulos, fluxos de CEP, slug, impressão) é idêntico.
 */
import { compressImage } from "@/lib/compressImage";
import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { pdvErrorMessage } from "@/lib/pdvError";
import { Camera, Upload, Store, Phone, Tag, MapPin, Link, Copy, Wallet, Search, Loader2, Bell, CreditCard, QrCode, Banknote, CheckCircle2, XCircle, Truck, Bike, MessageSquare, Eye, EyeOff, ExternalLink, Star, Volume2 } from "lucide-react";
import { isVoiceSupported, speakText, newOrderSpeech, attendantSpeech } from "@/lib/voiceAlerts";
import { requestPushPermissionAndRegister } from "@/lib/firebase";
import { isGoNative, registerGoNativePlayer } from "@/lib/gonative";
import { isCapacitorNative, registerCapacitorPush } from "@/lib/capacitorNative";
import { maskWhatsApp } from "@/lib/whatsapp";
import { formatCep, fetchCep, resolveAddress } from "@/lib/location";
import { generatePairingCode, pairingExpiryISO, printAgentStatus, type PrintAgentStatus } from "@/lib/printAgent";
import { isValidGoogleReviewUrl } from "@/lib/googleReview";

const AGENT_STATUS_LABEL: Record<PrintAgentStatus, string> = {
  aguardando: "Aguardando pareamento",
  conectado: "Conectado agora",
  offline: "Desconectado",
  revogado: "Revogado",
};
import { formatBRL } from "@/lib/utils";
import { parseBRL } from "@/hooks/useBRLInput";
import { useStorePlan } from "@/hooks/useStorePlan";
import { RefreshCw, Download } from "lucide-react";
import { copyToClipboard } from "@/lib/clipboard";
const CATEGORY_OPTIONS = [
  { value: "lanches", label: "Lanches" },
  { value: "pizzas", label: "Pizzas" },
  { value: "pasteis", label: "Pastéis" },
  { value: "adegas", label: "Adegas" },
  { value: "japonesa", label: "Japonesa" },
  { value: "saudavel", label: "Saudável" },
  { value: "sobremesas", label: "Sobremesas" },
  { value: "cafeteria", label: "Cafeteria" },
  { value: "churrasco", label: "Churrasco" },
  { value: "farmacias", label: "Farmácias" },
  { value: "docerias", label: "Docerias" },
  { value: "restaurante", label: "Restaurante" },
  { value: "esfihas", label: "Esfihas" },
  { value: "roupas", label: "Boutique/Roupas" },
];

type PizzaPriceMode = "maior" | "media" | "soma";

export type StoreSettingsSectionKey = "loja" | "endereco" | "entrega" | "pagamentos" | "notificacoes" | "impressao";

 interface StoreSettingsProps {
   storeId: string;
   storeName: string;
   storeCategory: string;
   storeCategories?: string[] | null;
   storeImageUrl: string | null;
   storeIsOpen: boolean;
   forceClosed: boolean;
   storeSlug?: string | null;
   storeAddressStreet?: string | null;
   storeAddressNumber?: string | null;
   storeAddressComplement?: string | null;
   storeAddressNeighborhood?: string | null;
   storeAddressReference?: string | null;
   storeAddressCity?: string | null;
   storeAddressState?: string | null;
   storeAddressCep?: string | null;
   storeDeliveryMode?: string | null;
   storeOwnDeliveryFee?: number | null;
   storeDeliveryFeeType?: string | null;
   storeDeliveryBaseKm?: number | null;
   storeDeliveryFeeBase?: number | null;
   storeDeliveryFeePerKm?: number | null;
  storeMinimumOrderValue?: number | null;
  storeEstimatedDeliveryTime?: string | null;
   storeSettings?: Record<string, any> | null;
  /** Quando true, oculta seções específicas de delivery (slug, WhatsApp, taxa de entrega, frete grátis, tempo estimado, auto-print delivery). */
  pdvOnly?: boolean;
  /** REORG FASE 5: quando presente, renderiza só esta seção (a sub-aba ativa). */
  onlySection?: StoreSettingsSectionKey;
 }
 

/** Interruptor com estado VISÍVEL em texto (não só cor/posição do botão). */
const ToggleTeste = ({ value, onChange, label }: { value: boolean; onChange: () => void; label: string }) => (
  <button
    type="button"
    onClick={onChange}
    aria-pressed={value}
    aria-label={`${label}: ${value ? "ligado" : "desligado"}`}
    className="flex items-center gap-2 shrink-0"
  >
    <span className={`relative w-11 h-6 rounded-full transition-colors ${value ? "bg-primary" : "bg-muted-foreground/30"}`}>
      <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${value ? "translate-x-5" : "translate-x-0"}`} />
    </span>
    <span className={`text-xs font-bold ${value ? "text-primary" : "text-muted-foreground"}`}>
      {value ? "Ligado" : "Desligado"}
    </span>
  </button>
);

/** Botão Salvar de UMA seção (o salvar único do fim da página não existe mais). */
const SectionSaveButtonReorg = ({ section, savingSection, onSave, label }: {
  section: string; savingSection: string | null; onSave: () => void; label: string;
}) => (
  <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] z-40 border-t border-border bg-card px-3 py-3 lg:inset-x-auto lg:right-6 lg:bottom-6 lg:w-[400px] lg:rounded-2xl lg:border lg:p-2 lg:shadow-lg">
    <button
      type="button"
      onClick={onSave}
      disabled={savingSection !== null}
      className="w-full bg-primary text-primary-foreground font-bold py-3 rounded-xl text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-50"
    >
      {savingSection === section ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
      {savingSection === section ? "Salvando..." : label}
    </button>
  </div>
);

 const StoreSettingsReorg = ({
   storeId, storeName, storeCategory, storeCategories, storeImageUrl, storeIsOpen, forceClosed,
   storeSlug, storeAddressStreet, storeAddressNumber, storeAddressComplement, storeAddressNeighborhood,
   storeAddressReference, storeAddressCity, storeAddressState, storeAddressCep, storeDeliveryMode,
   storeOwnDeliveryFee, storeDeliveryFeeType, storeDeliveryBaseKm, storeDeliveryFeeBase,
   storeDeliveryFeePerKm, storeSettings
  , storeMinimumOrderValue
  , storeEstimatedDeliveryTime
  , pdvOnly = false
  , onlySection
 }: StoreSettingsProps) => {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [name, setName] = useState(storeName);
  const [category, setCategory] = useState(storeCategory);
  const [categories, setCategories] = useState<string[]>(() => {
    const initial = (storeCategories && storeCategories.length > 0) ? storeCategories : [storeCategory];
    return Array.from(new Set(initial.filter(Boolean)));
  });
  const [slug, setSlug] = useState(storeSlug || storeName.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""));
  const [slugStatus, setSlugStatus] = useState<"idle" | "checking" | "available" | "taken" | "invalid">("idle");
  // Link de avaliação no Google (settings.google_review_url) — vazio = recurso desligado.
  const [googleReviewUrl, setGoogleReviewUrl] = useState<string>(
    (storeSettings as any)?.google_review_url || ""
  );
  const [whatsapp, setWhatsapp] = useState("");
  const [imageUrl, setImageUrl] = useState(storeImageUrl || "");
  const [addressStreet, setAddressStreet] = useState(storeAddressStreet || "");
  const [addressNumber, setAddressNumber] = useState(storeAddressNumber || "");
  const [addressComplement, setAddressComplement] = useState(storeAddressComplement || "");
  const [addressNeighborhood, setAddressNeighborhood] = useState(storeAddressNeighborhood || "");
  const [addressReference, setAddressReference] = useState(storeAddressReference || "");
  const [addressCity, setAddressCity] = useState(storeAddressCity || "Itatinga");
  const [addressState, setAddressState] = useState(storeAddressState || "SP");
  const [addressCep, setAddressCep] = useState(storeAddressCep || "");
  const [loadingCep, setLoadingCep] = useState(false);
  const [savingSection, setSavingSection] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
   const [deliveryMode, setDeliveryMode] = useState(storeDeliveryMode || "platform");
   const [ownDeliveryFee, setOwnDeliveryFee] = useState(storeOwnDeliveryFee?.toString() || "0");
   const [deliveryFeeType, setDeliveryFeeType] = useState(storeDeliveryFeeType || "fixed");
   const [deliveryBaseKm, setDeliveryBaseKm] = useState(storeDeliveryBaseKm?.toString() || "0");
   const [deliveryFeeBase, setDeliveryFeeBase] = useState(storeDeliveryFeeBase?.toString() || "0");
   const [deliveryFeePerKm, setDeliveryFeePerKm] = useState(storeDeliveryFeePerKm?.toString() || "0");
  const [minimumOrderValue, setMinimumOrderValue] = useState(storeMinimumOrderValue?.toString() || "0");
  const [estimatedDeliveryTime, setEstimatedDeliveryTime] = useState(storeEstimatedDeliveryTime || "");
  const [freeDeliveryEnabled, setFreeDeliveryEnabled] = useState(false);
  const [freeDeliveryThreshold, setFreeDeliveryThreshold] = useState("0");
  const [platformFeeSplit, setPlatformFeeSplit] = useState<"cliente" | "meio_a_meio" | "lojista">("cliente");
  const storePlan = useStorePlan(storeId);

  // Aliases anti-spam (slugs alternativos usados na saudação WhatsApp)
  const [slugAliases, setSlugAliases] = useState<string[]>([]);
  const [regeneratingAliases, setRegeneratingAliases] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("stores")
        .select("slug_aliases")
        .eq("id", storeId)
        .maybeSingle();
      if (!cancelled) setSlugAliases(((data as any)?.slug_aliases as string[]) || []);
    })();
    return () => { cancelled = true; };
  }, [storeId]);

  async function regenerateAliases() {
    if (!slug) { toast.error("Defina o link principal primeiro."); return; }
    setRegeneratingAliases(true);
    try {
      const prefix = slug.replace(/[^a-z0-9]/g, "").slice(0, 4) || "loja";
      const rand = () => Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0");
      const next = [`${prefix}-${rand()}`, `${prefix}-${rand()}`, `${prefix}-${rand()}`];
      const { error } = await (supabase.from("stores") as any)
        .update({ slug_aliases: next })
        .eq("id", storeId);
      if (error) throw error;
      setSlugAliases(next);
      toast.success("Novos links anti-spam gerados!");
    } catch (e: any) {
      toast.error(e?.message || "Falha ao regenerar aliases");
    } finally {
      setRegeneratingAliases(false);
    }
  }

  // Verifica disponibilidade do slug em tempo real (debounce 500ms)
  useEffect(() => {
    const cleanSlug = slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, "").replace(/--+/g, "-").replace(/^-|-$/g, "");
    if (!cleanSlug) { setSlugStatus("idle"); return; }
    if (cleanSlug.length < 3) { setSlugStatus("invalid"); return; }
    if (cleanSlug === (storeSlug || "")) { setSlugStatus("available"); return; }
    setSlugStatus("checking");
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from("stores")
        .select("id")
        .eq("slug", cleanSlug)
        .neq("id", storeId)
        .maybeSingle();
      setSlugStatus(data ? "taken" : "available");
    }, 500);
    return () => clearTimeout(t);
  }, [slug, storeId, storeSlug]);


  const [pizzaHalfEnabled, setPizzaHalfEnabled] = useState<boolean>(storeSettings?.pizza_half_enabled || false);
  const [pizzaPriceMode, setPizzaPriceMode] = useState<PizzaPriceMode>(storeSettings?.pizza_price_mode || "maior");

  // Métodos de pagamento aceitos — inicializados direto do storeSettings
  const [acceptCard,       setAcceptCard]       = useState<boolean>(storeSettings?.accept_card        !== false);
  const [acceptCash,       setAcceptCash]       = useState<boolean>(storeSettings?.accept_cash        !== false);

  // Pix Direto (chave PIX do lojista, comprovante manual). Campos top-level em `stores`.
  const [pixDiretoEnabled, setPixDiretoEnabled] = useState<boolean>(false);
  // Compra sem cadastro (guest): coluna guest_checkout_enabled da loja.
  const [guestCheckoutEnabled, setGuestCheckoutEnabled] = useState<boolean>(false);
  const [pixDiretoKey, setPixDiretoKey] = useState<string>("");
  const [pixDiretoKeyType, setPixDiretoKeyType] = useState<string>("cpf");
  const [pixDiretoBeneficiary, setPixDiretoBeneficiary] = useState<string>("");
  const [pixDiretoInstructions, setPixDiretoInstructions] = useState<string>("");

  // Quantas vias o cupom térmico imprime (1 = só cliente / 2 = cozinha + cliente)
  const [printCopies, setPrintCopies] = useState<1 | 2>(
    storeSettings?.print_copies === 1 ? 1 : 2
  );

  // Largura da bobina térmica (58mm ou 80mm)
  const [printPaperWidth, setPrintPaperWidth] = useState<58 | 80>(
    storeSettings?.print_paper_width === 58 ? 58 : 80
  );

  // Impressão automática — padrão ligado (comportamento atual das lojas).
  const [autoPrintPdv, setAutoPrintPdv] = useState<boolean>(
    storeSettings?.auto_print_pdv !== false
  );
  // Modo de impressão do delivery: 'auto' (ao chegar) | 'on_accept' (só ao
  // aceitar) | 'manual' (só no botão Imprimir). Sem a chave nova, herda do
  // auto_print_delivery: ligado -> 'auto', desligado -> 'on_accept'.
  const [printModeDelivery, setPrintModeDelivery] = useState<"auto" | "on_accept" | "manual">(
    (storeSettings as any)?.print_mode_delivery ??
      (storeSettings?.auto_print_delivery === false ? "on_accept" : "auto")
  );

  // Aceite automático do delivery (settings.auto_accept_orders). O avanço
  // pendente -> preparando acontece no servidor (trigger no banco); aqui só
  // mora o interruptor. (Espelho de StoreSettings.tsx.)
  const [autoAcceptOrders, setAutoAcceptOrders] = useState<boolean>(
    (storeSettings as any)?.auto_accept_orders === true
  );

  // Agente de impressão (programa instalado no PC da loja): pareamento por
  // código de 6 dígitos e status dos agentes desta loja.
  const [printAgents, setPrintAgents] = useState<any[]>([]);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const loadPrintAgents = useCallback(async () => {
    const { data } = await (supabase as any)
      .from("print_agents")
      .select("id, pairing_code, token_hash, printer_name, last_seen_at, revoked_at, created_at")
      .eq("store_id", storeId)
      .order("created_at", { ascending: false });
    setPrintAgents(data || []);
  }, [storeId]);
  useEffect(() => { loadPrintAgents(); }, [loadPrintAgents]);

  const handleGeneratePairing = async () => {
    setPairingBusy(true);
    try {
      const code = generatePairingCode();
      const { error } = await (supabase as any).from("print_agents").insert({
        store_id: storeId,
        pairing_code: code,
        pairing_expires_at: pairingExpiryISO(),
      });
      if (error) {
        toast.error("Não foi possível gerar o código de pareamento.");
        return;
      }
      setPairingCode(code);
      await loadPrintAgents();
    } finally {
      setPairingBusy(false);
    }
  };

  const handleRevokeAgent = async (id: string) => {
    await (supabase as any)
      .from("print_agents")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", id);
    await loadPrintAgents();
  };

  // Z-API foi substituído pela aba WhatsApp (Evolution API) — bloco removido.

  // Load whatsapp from profile
  useEffect(() => {
    if (!user) return;
    supabase
      .from("profiles")
      .select("whatsapp_number")
      .eq("user_id", user.id)
      .single()
      .then(({ data }) => {
        if (data?.whatsapp_number) setWhatsapp(data.whatsapp_number);
      });
  }, [user]);

  // Carrega o limiar de frete grátis da loja
  useEffect(() => {
    if (!storeId) return;
    (supabase as any)
      .from("stores")
      .select("free_delivery_threshold, platform_fee_split, pix_direto_enabled, pix_direto_key, pix_direto_key_type, pix_direto_beneficiary, pix_direto_instructions, guest_checkout_enabled")
      .eq("id", storeId)
      .maybeSingle()
      .then(({ data }: any) => {
        const v = data?.free_delivery_threshold;
        if (v != null && Number(v) > 0) {
          setFreeDeliveryEnabled(true);
          setFreeDeliveryThreshold(Number(v).toFixed(2));
        }
        const s = data?.platform_fee_split;
        if (s === "cliente" || s === "meio_a_meio" || s === "lojista") {
          setPlatformFeeSplit(s);
        }
        setPixDiretoEnabled(!!data?.pix_direto_enabled);
        setGuestCheckoutEnabled(!!data?.guest_checkout_enabled);
        if (data?.pix_direto_key) setPixDiretoKey(String(data.pix_direto_key));
        if (data?.pix_direto_key_type) setPixDiretoKeyType(String(data.pix_direto_key_type));
        if (data?.pix_direto_beneficiary) setPixDiretoBeneficiary(String(data.pix_direto_beneficiary));
        if (data?.pix_direto_instructions) setPixDiretoInstructions(String(data.pix_direto_instructions));
      });
  }, [storeId]);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;

    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
    if (!allowedTypes.includes(file.type)) {
      toast.error("Formato inválido. Use JPG, PNG ou WebP.");
      return;
    }

    setUploading(true);
    const compressed = await compressImage(file, { maxDim: 800, quality: 0.8, forceWebp: true }).catch(() => file);
    
    const ext = compressed.type === "image/webp" ? "webp" : (compressed.type === "image/png" ? "png" : "jpg");
    const filePath = `${user.id}/logo_${Date.now()}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from("store-assets")
      .upload(filePath, compressed, { upsert: true });

    if (uploadError) {
      console.error("Upload error:", uploadError);
      toast.error("Erro ao subir imagem. Verifique sua conexão ou tente um arquivo menor (até 2MB).");
      setUploading(false);
      return;
    }

    const { data: urlData } = supabase.storage
      .from("store-assets")
      .getPublicUrl(filePath);

    const newImageUrl = urlData.publicUrl;
    setImageUrl(newImageUrl);
    
    // Auto-save the image to the database
    try {
      const { error: updateError } = await supabase
        .from("stores")
        .update({ image_url: newImageUrl })
        .eq("id", storeId);

      if (updateError) throw updateError;
      
      queryClient.invalidateQueries({ queryKey: ["my-store"] });
      toast.success("Logo atualizada automaticamente!");
    } catch (err) {
      console.error("Error auto-saving logo:", err);
      toast.error("Erro ao salvar logo automaticamente.");
    } finally {
      setUploading(false);
    }
  };

  // ── Salvar POR SEÇÃO (Tela 5) ──────────────────────────────
  // Cada função grava SÓ os campos do seu bloco, nos mesmos destinos do
  // salvar único original (stores / stores.settings / profiles). O merge
  // de settings parte do snapshot da prop storeSettings, como o original.
  const finishSection = (section: string, ok: boolean, msg: string) => {
    queryClient.invalidateQueries({ queryKey: ["my-store"] });
    if (ok) toast.success(msg);
    setSavingSection(null);
  };

  const saveSectionLoja = async () => {
    if (!name.trim()) { toast.error("Nome do estabelecimento é obrigatório."); return; }
    if (whatsapp && whatsapp.replace(/\D/g, "").length < 10) { toast.error("WhatsApp inválido. Mínimo 10 dígitos."); return; }
    const cleanSlug = slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, "").replace(/--+/g, "-");
    if (cleanSlug && cleanSlug.length < 3) { toast.error("Link da loja muito curto. Mínimo 3 caracteres."); return; }
    if (cleanSlug) {
      const { data: slugTaken } = await supabase.from("stores").select("id").eq("slug", cleanSlug).neq("id", storeId).maybeSingle();
      if (slugTaken) { toast.error(`O link "${cleanSlug}" já está em uso por outra loja. Edite o campo "Link da loja" e escolha um nome diferente.`); return; }
    }
    if (googleReviewUrl.trim() && !isValidGoogleReviewUrl(googleReviewUrl)) { toast.error("Link de avaliação do Google inválido. Cole o link completo, começando com https://"); return; }
    const finalCategories = Array.from(new Set([category, ...categories].filter(Boolean)));
    setSavingSection("loja");
    const { error } = await supabase.from("stores").update({
      name: name.trim(), category: (finalCategories[0] || category) as any,
      categories: finalCategories as any, image_url: imageUrl || null, slug: cleanSlug || null,
      settings: { ...(storeSettings || {}), google_review_url: googleReviewUrl.trim() || null },
    } as any).eq("id", storeId);
    if (error) { toast.error(pdvErrorMessage(error, "Erro ao salvar. Verifique os dados.")); setSavingSection(null); return; }
    if (user) {
      const cleanWhatsapp = whatsapp.replace(/\D/g, "");
      await supabase.from("profiles").update({ whatsapp_number: cleanWhatsapp || null }).eq("user_id", user.id);
    }
    finishSection("loja", true, "Loja salva!");
  };

  const saveSectionEndereco = async () => {
    setSavingSection("endereco");
    const payload: Record<string, any> = {
      address_street: addressStreet.trim() || null, address_number: addressNumber.trim() || null,
      address_complement: addressComplement.trim() || null, address_neighborhood: addressNeighborhood.trim() || null,
      address_reference: addressReference.trim() || null, address_city: addressCity.trim() || "Itatinga",
      address_state: addressState.trim() || "SP", address_cep: addressCep.replace(/\D/g, "") || null,
    };
    try {
      const resolved = await resolveAddress({
        prefer: "address", fallback: ["cep"],
        address: { street: addressStreet.trim() || null, number: addressNumber.trim() || null,
          neighborhood: addressNeighborhood.trim() || null, city: addressCity.trim() || "Itatinga",
          state: addressState.trim() || "SP", postalcode: addressCep.replace(/\D/g, "") || null, country: "Brasil" },
      });
      if (resolved.coords) { payload.latitude = resolved.coords.lat; payload.longitude = resolved.coords.lng; }
    } catch (e) { console.warn("[StoreSettingsTeste] geocode falhou:", e); }
    const { error } = await supabase.from("stores").update(payload as any).eq("id", storeId);
    if (error) { toast.error(pdvErrorMessage(error, "Erro ao salvar. Verifique os dados.")); setSavingSection(null); return; }
    finishSection("endereco", true, "Endereço salvo!");
  };

  const saveSectionEntrega = async () => {
    const parsedOwnFee = parseBRL(ownDeliveryFee.toString());
    const parsedBaseKm = parseBRL(deliveryBaseKm.toString());
    const parsedFeeBase = parseBRL(deliveryFeeBase.toString());
    const parsedFeePerKm = parseBRL(deliveryFeePerKm.toString());
    const parsedMinOrder = parseBRL(minimumOrderValue.toString());
    const parsedFreeThreshold = parseBRL(freeDeliveryThreshold.toString());
    if ([parsedOwnFee, parsedBaseKm, parsedFeeBase, parsedFeePerKm, parsedMinOrder, parsedFreeThreshold].some((v) => !Number.isFinite(v) || v < 0)) {
      toast.error("Valores inválidos. Verifique as taxas e valores informados."); return;
    }
    if (freeDeliveryEnabled && parsedFreeThreshold <= 0) { toast.error("Informe um valor maior que zero para o frete grátis."); return; }
    setSavingSection("entrega");
    const { error } = await supabase.from("stores").update({
      settings: { ...(storeSettings || {}), pizza_half_enabled: pizzaHalfEnabled, pizza_price_mode: pizzaPriceMode,
        delivery_fee_type: deliveryFeeType, delivery_base_km: parsedBaseKm, delivery_fee_base: parsedFeeBase,
        delivery_fee_per_km: parsedFeePerKm },
      delivery_mode: deliveryMode, own_delivery_fee: parsedOwnFee, platform_fee_split: platformFeeSplit,
      delivery_fee_type: deliveryFeeType, delivery_base_km: parsedBaseKm, delivery_fee_base: parsedFeeBase,
      delivery_fee_per_km: parsedFeePerKm, minimum_order_value: parsedMinOrder,
      estimated_delivery_time: estimatedDeliveryTime.trim() || null,
      free_delivery_threshold: freeDeliveryEnabled ? parsedFreeThreshold : null,
    } as any).eq("id", storeId);
    if (error) { toast.error(pdvErrorMessage(error, "Erro ao salvar. Verifique os dados.")); setSavingSection(null); return; }
    finishSection("entrega", true, "Entrega e taxas salvas!");
  };

  const saveSectionPagamentos = async () => {
    if (pixDiretoEnabled && !pixDiretoKey.trim()) { toast.error("Preencha a chave PIX para ativar o Pix Direto."); return; }
    setSavingSection("pagamentos");
    const { error } = await supabase.from("stores").update({
      settings: { ...(storeSettings || {}), accept_pix_online: false, accept_pix_machine: false,
        accept_card: acceptCard, accept_cash: acceptCash },
      pix_direto_enabled: pixDiretoEnabled && !!pixDiretoKey.trim(),
      // Compra sem cadastro (guest) ligada/desligada pela loja.
      guest_checkout_enabled: guestCheckoutEnabled,
      pix_direto_key: pixDiretoKey.trim() || null,
      pix_direto_key_type: pixDiretoKey.trim() ? pixDiretoKeyType : null,
      pix_direto_beneficiary: pixDiretoBeneficiary.trim() || null,
      pix_direto_instructions: pixDiretoInstructions.trim() || null,
    } as any).eq("id", storeId);
    if (error) { toast.error(pdvErrorMessage(error, "Erro ao salvar. Verifique os dados.")); setSavingSection(null); return; }
    finishSection("pagamentos", true, "Pagamentos salvos!");
  };

  const saveSectionImpressao = async () => {
    setSavingSection("impressao");
    const { error } = await supabase.from("stores").update({
      settings: { ...(storeSettings || {}), print_copies: printCopies, print_paper_width: printPaperWidth,
        auto_print_pdv: autoPrintPdv, print_mode_delivery: printModeDelivery,
        auto_print_delivery: printModeDelivery === "auto",
        auto_accept_orders: autoAcceptOrders },
    } as any).eq("id", storeId);
    if (error) { toast.error(pdvErrorMessage(error, "Erro ao salvar. Verifique os dados.")); setSavingSection(null); return; }
    finishSection("impressao", true, "Impressão salva!");
  };


  // REORG FASE 5: sem onlySection, mostra tudo (comportamento original).
  const showSection = (sec: StoreSettingsSectionKey) => !onlySection || onlySection === sec;

  return (
    <div className="space-y-6 pb-44">
      {showSection("loja") && (<>
      {/* Logo Upload */}
      <div id="config-loja" className="flex items-center gap-4 scroll-mt-24">
        <div className="relative">
          <div className="w-16 h-16 rounded-full bg-muted border-2 border-border overflow-hidden flex items-center justify-center">
            {imageUrl ? (
              <img loading="lazy" decoding="async" src={imageUrl} alt="Logo" className="w-full h-full object-cover" />
            ) : (
              <Store className="h-6 w-6 text-muted-foreground/70" />
            )}
          </div>
          <label className="absolute bottom-0 right-0 bg-primary text-primary-foreground w-7 h-7 rounded-full flex items-center justify-center cursor-pointer shadow-lg active:scale-95 transition-transform">
            <Camera className="h-3.5 w-3.5" />
            <input
              type="file"
              accept="image/*"
              onChange={handleImageUpload}
              className="hidden"
            />
          </label>
        </div>
        <div>
          <p className="text-sm font-bold text-foreground/80">Logo da loja</p>
          <p className="text-xs text-muted-foreground">
            {uploading ? "Enviando..." : "Toque na câmera para alterar a logo"}
          </p>
        </div>
      </div>

      {/* Store Name */}
      <div className="space-y-2">
        <label className="text-sm font-bold text-foreground/80 flex items-center gap-2">
          <Store className="h-4 w-4 text-primary" />
          Nome do Estabelecimento
        </label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Ex: Nata Lanches"
          maxLength={100}
          className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
        />
      </div>

      {/* Category */}
      <div className="space-y-2">
        <label className="text-sm font-bold text-foreground/80 flex items-center gap-2">
          <Tag className="h-4 w-4 text-primary" />
          Categorias da Loja
        </label>
        <p className="text-xs text-muted-foreground">
          Selecione todas as categorias que sua loja atende. A <strong>categoria principal</strong> é usada como destaque.
        </p>
        <div className="flex flex-wrap gap-2">
          {CATEGORY_OPTIONS.map((opt) => {
            const checked = categories.includes(opt.value);
            const isPrimary = category === opt.value;
            return (
              <button
                type="button"
                key={opt.value}
                onClick={() => {
                  if (checked) {
                    // Don't allow removing the last category
                    if (categories.length === 1) {
                      toast.error("Selecione pelo menos uma categoria.");
                      return;
                    }
                    const next = categories.filter((c) => c !== opt.value);
                    setCategories(next);
                    if (isPrimary) setCategory(next[0]);
                  } else {
                    setCategories([...categories, opt.value]);
                    if (categories.length === 0) setCategory(opt.value);
                  }
                }}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-full border text-xs font-bold transition-all active:scale-95 ${
                  checked
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-card text-muted-foreground hover:border-primary/40"
                }`}
              >
                {checked && (
                  <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full bg-primary text-[10px] leading-none text-primary-foreground">✓</span>
                )}
                <span className="truncate">{opt.label}</span>
                {isPrimary && checked && (
                  <span className="bg-primary text-primary-foreground text-[10px] px-1.5 py-0.5 rounded-full font-black uppercase tracking-wide">
                    Principal
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {categories.length > 1 && (
          <div className="space-y-1.5 pt-2">
            <label className="text-xs font-bold text-foreground/70">Categoria principal (destaque):</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full bg-card border border-border rounded-xl px-3 py-2 text-foreground text-xs focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary appearance-none"
            >
              {categories.map((c) => {
                const opt = CATEGORY_OPTIONS.find((o) => o.value === c);
                return (
                  <option key={c} value={c}>{opt?.label || c}</option>
                );
              })}
            </select>
          </div>
        )}
      </div>

      {/* WhatsApp */}
      {!pdvOnly && (
      <div className="space-y-2">
        <label className="text-sm font-bold text-foreground/80 flex items-center gap-2">
          <Phone className="h-4 w-4 text-primary" />
          WhatsApp de Atendimento
        </label>
        <input 
          type="tel" 
          inputMode="tel" 
          value={whatsapp} 
          onChange={(e) => setWhatsapp(maskWhatsApp(e.target.value))} 
          placeholder="(14) 99999-9999" 
          className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary" 
        />
        <p className="text-xs text-muted-foreground">Este é o WhatsApp de atendimento: o número que aparece na vitrine para clientes e entregadores chamarem a loja. Ele é diferente do número conectado para avisos automáticos (pedido aceito, pronto, saiu para entrega), que você conecta na aba WhatsApp.</p>
      </div>
      )}

      {/* Store Link (Slug) */}
      {!pdvOnly && (
      <div className="space-y-2">
        <label className="text-sm font-bold text-foreground/80 flex items-center gap-2">
          <Link className="h-4 w-4 text-primary" />
          Link Exclusivo da Loja
        </label>
        <div className="flex gap-2">
          <div className={`flex-1 flex items-center bg-secondary border rounded-xl overflow-hidden ${
            slugStatus === "taken" ? "border-red-500" :
            slugStatus === "available" ? "border-emerald-500" :
            slugStatus === "invalid" ? "border-destructive" : "border-border"
          }`}>
            <span className="text-xs text-muted-foreground/70 pl-3 whitespace-nowrap">itasuper.com.br/</span>
            <input
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9-]/g, "").replace(/--+/g, "-"))}
              placeholder="nome-da-loja"
              maxLength={50}
              className="flex-1 bg-transparent px-1 py-3 text-foreground text-sm focus:outline-none"
            />
            <span className="pr-3 text-xs font-bold flex items-center gap-1">
              {slugStatus === "checking" && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
              {slugStatus === "available" && <span className="text-emerald-500">Disponível</span>}
              {slugStatus === "taken" && <span className="text-red-500">Em uso</span>}
              {slugStatus === "invalid" && <span className="text-destructive">Curto</span>}
            </span>
          </div>
        </div>
        {slugStatus === "taken" && (
          <p className="text-xs font-bold text-red-500">
            Este link já pertence a outra loja. Escolha outro (ex.: {slug}-{storeId.slice(0, 4)}).
          </p>
        )}
        {slugStatus === "invalid" && (
          <p className="text-xs font-bold text-destructive">Mínimo 3 caracteres.</p>
        )}
        {slug && (
          <div className="flex items-center gap-2 bg-primary/10 border border-primary/30 rounded-xl p-3">
            <Link className="h-4 w-4 text-primary flex-shrink-0" />
            <span className="text-xs text-primary font-bold truncate">
              itasuper.com.br/{slug}
            </span>
            <button
              onClick={async () => {
                const ok = await copyToClipboard(`https://www.itasuper.com.br/${slug}`);
                ok ? toast.success("Link copiado!") : toast.error("Não foi possível copiar");
              }}
              className="ml-auto flex items-center gap-1 bg-primary/20 text-primary font-bold px-2.5 py-1.5 rounded-lg text-xs active:scale-95 transition-transform"
            >
              <Copy className="h-3 w-3" />
              Copiar
            </button>
          </div>
        )}
        <p className="text-xs text-muted-foreground/70">Compartilhe esse link para clientes acessarem direto seu cardápio.</p>
      </div>
      )}

      {/* Avaliação no Google */}
      <div className="space-y-2">
        <label className="text-sm font-bold text-foreground/80 flex items-center gap-2">
          <Star className="h-4 w-4 text-primary" />
          Link de avaliação no Google
        </label>
        <input
          type="url"
          inputMode="url"
          value={googleReviewUrl}
          onChange={(e) => setGoogleReviewUrl(e.target.value)}
          placeholder="https://g.page/r/..."
          className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
        />
        <p className="text-xs text-muted-foreground/70">
          Opcional. Com o link preenchido, ao concluir o pedido o cliente recebe no WhatsApp o convite para avaliar sua loja no Google, e o botão "Avaliar no Google" aparece no app após a avaliação. Pegue o link no Perfil da Empresa no Google, em "Solicitar avaliações".
        </p>
      </div>

      {/* Slugs alias — anti-spam WhatsApp */}
      {!pdvOnly && (
      <div className="space-y-2">
        <label className="text-sm font-bold text-muted-foreground flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-primary" />
          Links anti-spam (WhatsApp)
        </label>
        <p className="text-xs text-muted-foreground -mt-1">
          A saudação automática sorteia entre estes links para o WhatsApp não marcar como spam. Todos abrem seu cardápio.
        </p>
        <div className="space-y-1.5">
          {slugAliases.length === 0 && (
            <p className="text-xs text-muted-foreground italic">Nenhum alias gerado ainda.</p>
          )}
          {slugAliases.map((a) => (
            <div key={a} className="flex items-center gap-2 bg-muted/40 border border-border rounded-lg px-3 py-2">
              <Link className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
              <span className="text-xs font-mono truncate">itasuper.com.br/{a}</span>
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyToClipboard(`https://www.itasuper.com.br/${a}`);
                  ok ? toast.success("Link copiado!") : toast.error("Não foi possível copiar");
                }}
                className="ml-auto text-primary text-xs font-bold active:scale-95"
              >
                Copiar
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={regenerateAliases}
          disabled={regeneratingAliases}
          className="w-full flex items-center justify-center gap-2 bg-primary/10 text-primary font-bold text-xs px-3 py-2 rounded-lg active:scale-95 disabled:opacity-50"
        >
          {regeneratingAliases ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Regenerar aliases
        </button>
      </div>
      )}

      <SectionSaveButtonReorg section="loja" savingSection={savingSection} onSave={saveSectionLoja} label="Salvar loja e logo" />
      </>)}

      {showSection("endereco") && (<>
      {/* Store Address */}
      <div id="config-endereco" className="space-y-3 scroll-mt-24">
        <label className="text-sm font-bold text-muted-foreground flex items-center gap-2">
          <MapPin className="h-4 w-4 text-primary" />
          Endereço da Loja
        </label>
        <p className="text-xs text-muted-foreground -mt-1">
          Endereço físico para entregadores navegarem até sua loja. O CEP é usado para calcular a taxa de entrega.
        </p>
        {/* CEP field */}
        <label className="mb-1 block text-xs font-bold text-foreground/70">CEP</label>
        <div className="flex gap-2">
          <input
            type="text"
            value={formatCep(addressCep)}
            onChange={(e) => {
              const formatted = formatCep(e.target.value);
              setAddressCep(formatted);
            }}
            inputMode="numeric"
            maxLength={9}
            placeholder="CEP (ex: 18690-000)"
            className="flex-1 bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary placeholder:text-muted-foreground"
          />
          <button
            onClick={() => {
              const digits = addressCep.replace(/\D/g, "");
              if (digits.length !== 8) { toast.error("CEP inválido."); return; }
              setLoadingCep(true);
              fetchCep(digits).then((result) => {
                if (result) {
                  setAddressStreet(result.logradouro || "");
                  setAddressNeighborhood(result.bairro || "");
                  setAddressCity(result.localidade || "Itatinga");
                  setAddressState(result.uf || "SP");
                  toast.success("Endereço preenchido!");
                } else { toast.error("CEP não encontrado."); }
                setLoadingCep(false);
              }).catch(() => setLoadingCep(false));
            }}
            disabled={loadingCep}
            className="px-3 py-3 rounded-xl bg-primary text-primary-foreground text-sm font-bold disabled:opacity-50"
          >
            {loadingCep ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          </button>
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold text-foreground/70">Rua / Avenida</label>
          <input
            type="text"
            value={addressStreet}
            onChange={(e) => setAddressStreet(e.target.value)}
            maxLength={200}
            className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary placeholder:text-muted-foreground"
          />
        </div>
        <div className="grid grid-cols-[1fr_2fr] gap-2">
          <div>
            <label className="mb-1 block text-xs font-bold text-foreground/70">Número</label>
            <input
              type="text"
              value={addressNumber}
              onChange={(e) => setAddressNumber(e.target.value)}
              inputMode="numeric"
              maxLength={10}
              className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary placeholder:text-muted-foreground"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold text-foreground/70">Complemento (opcional)</label>
            <input
              type="text"
              value={addressComplement}
              onChange={(e) => setAddressComplement(e.target.value)}
              maxLength={100}
              className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary placeholder:text-muted-foreground"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-xs font-bold text-foreground/70">Bairro</label>
            <input
              type="text"
              value={addressNeighborhood}
              onChange={(e) => setAddressNeighborhood(e.target.value)}
              maxLength={100}
              className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary placeholder:text-muted-foreground"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold text-foreground/70">Ponto de referência (opcional)</label>
            <input
              type="text"
              value={addressReference}
              onChange={(e) => setAddressReference(e.target.value)}
              maxLength={200}
              className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary placeholder:text-muted-foreground"
            />
          </div>
        </div>
        <div className="grid grid-cols-[2fr_1fr] gap-2">
          <div>
            <label className="mb-1 block text-xs font-bold text-foreground/70">Cidade</label>
            <input
              type="text"
              value={addressCity}
              onChange={(e) => setAddressCity(e.target.value)}
              maxLength={100}
              className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary placeholder:text-muted-foreground"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold text-foreground/70">UF</label>
            <input
              type="text"
              value={addressState}
              onChange={(e) => setAddressState(e.target.value.toUpperCase().slice(0, 2))}
              maxLength={2}
              className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary placeholder:text-muted-foreground"
            />
          </div>
        </div>
        {addressStreet && addressNumber && (
          <div className="bg-primary/10 border border-primary/30 rounded-xl p-3 flex items-start gap-2">
            <MapPin className="h-4 w-4 text-primary flex-shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="text-xs text-primary font-bold">Endereço cadastrado</p>
              <p className="text-xs text-muted-foreground">
                {addressStreet}, {addressNumber}{addressComplement ? ` - ${addressComplement}` : ""} — {addressNeighborhood || "Sem bairro"}, {addressCity}/{addressState}
              </p>
            </div>
          </div>
        )}
      </div>


      <SectionSaveButtonReorg section="endereco" savingSection={savingSection} onSave={saveSectionEndereco} label="Salvar endereço" />
      </>)}

      {showSection("entrega") && (<>
      {/* Delivery Mode — motoboy da plataforma oculto, forçar "own" */}
      {!pdvOnly && (<>
      <div id="config-entrega" className="bg-muted/50 border border-border rounded-2xl p-4 space-y-3 scroll-mt-24">
        <label className="text-sm font-bold text-foreground/80 flex items-center gap-2">
          <Truck className="h-4 w-4 text-primary" />
          Modo de Entrega
        </label>
        <p className="text-xs text-muted-foreground/70">
          Você gerencia seus próprios motoboys. Cadastre-os na aba <strong>Motoboys</strong>.
        </p>
        {deliveryMode === "own" && (
          <div className="space-y-3">
            <div className="bg-muted border border-border rounded-xl p-3 flex items-start gap-2">
              <Truck className="h-4 w-4 text-muted-foreground flex-shrink-0 mt-0.5" />
              <p className="text-xs text-muted-foreground">
                Cadastre seus motoboys próprios no painel "Motoboys". Quando um pedido ficar pronto, ele é enviado aos seus motoboys vinculados e o motoboy escolhido aceita a corrida para sair para entrega.
              </p>
            </div>
             <div className="flex flex-col gap-2">
               <label className="text-xs font-bold text-foreground/80">Modelo de Cobrança</label>
               <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
                 <button
                   onClick={() => setDeliveryFeeType("fixed")}
                   className={`py-2 px-3 rounded-lg text-xs font-bold transition-all ${deliveryFeeType === "fixed" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"}`}
                 >
                   Taxa Fixa
                 </button>
                 <button
                   onClick={() => setDeliveryFeeType("km")}
                   className={`py-2 px-3 rounded-lg text-xs font-bold transition-all ${deliveryFeeType === "km" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"}`}
                 >
                   Por KM
                 </button>
               </div>
             </div>
 
             {deliveryFeeType === "fixed" ? (
               <div>
                 <label className="text-xs font-bold text-foreground/80 mb-1 block">Taxa de entrega fixa (R$)</label>
                 <input
                   type="text"
                   inputMode="decimal"
                   value={ownDeliveryFee}
                   onChange={(e) => setOwnDeliveryFee(e.target.value.replace(/[^0-9.,]/g, ""))}
                   placeholder="Ex: 5.00"
                   className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
                 />
                 <p className="text-xs text-muted-foreground mt-1">Este valor é o que <strong>você</strong> recebe pela entrega.</p>
               </div>
             ) : (
               <div className="space-y-3 p-3 bg-secondary/50 rounded-xl border border-border">
                 <div className="grid grid-cols-2 gap-3">
                   <div>
                     <label className="text-xs font-bold text-foreground/80 mb-1 block uppercase">Taxa Base (R$)</label>
                     <input
                       type="text"
                       inputMode="decimal"
                       value={deliveryFeeBase}
                        onChange={(e) => setDeliveryFeeBase(e.target.value.replace(/[^0-9.,]/g, ""))}
                       className="w-full bg-card border border-border rounded-lg px-3 py-2 text-sm"
                     />
                   </div>
                   <div>
                     <label className="text-xs font-bold text-foreground/80 mb-1 block uppercase">Até quantos KM?</label>
                     <input
                       type="text"
                       inputMode="numeric"
                       value={deliveryBaseKm}
                        onChange={(e) => setDeliveryBaseKm(e.target.value.replace(/[^0-9.,]/g, ""))}
                       className="w-full bg-card border border-border rounded-lg px-3 py-2 text-sm"
                     />
                   </div>
                 </div>
                 <div>
                   <label className="text-xs font-bold text-foreground/80 mb-1 block uppercase">Valor por KM Adicional (R$)</label>
                   <input
                     type="text"
                     inputMode="decimal"
                     value={deliveryFeePerKm}
                      onChange={(e) => setDeliveryFeePerKm(e.target.value.replace(/[^0-9.,]/g, ""))}
                       className="w-full bg-card border border-border rounded-lg px-3 py-2 text-sm"
                   />
                   <p className="text-xs text-muted-foreground mt-1">Ex: {formatBRL(parseBRL(deliveryFeeBase) || 0)} até {deliveryBaseKm}km, depois +{formatBRL(parseBRL(deliveryFeePerKm) || 0)} p/ cada km extra.</p>
                 </div>
               </div>
             )}

             {/* Preview: como vai aparecer pro cliente */}
             {(() => {
               let lojistaFee = 0;
               let previewLabel = "Sua taxa de entrega:";
               
               if (deliveryFeeType === "fixed") {
                 lojistaFee = parseBRL(ownDeliveryFee) || 0;
               } else {
                 lojistaFee = parseBRL(deliveryFeeBase) || 0;
                 previewLabel = `Sua taxa base (até ${deliveryBaseKm}km):`;
               }
 
               const baseFee = storePlan.platformDeliverySplit || 0;
               const storeAbsorb =
                 platformFeeSplit === "lojista" ? baseFee :
                 platformFeeSplit === "meio_a_meio" ? Math.round((baseFee / 2) * 100) / 100 :
                 0;
               const platformFee = Math.max(0, baseFee - storeAbsorb);
               const totalCliente = lojistaFee + platformFee;
               
               return (
                 <div className="bg-primary/5 border border-primary/20 rounded-xl p-3 space-y-2">
                   <p className="text-xs font-bold text-primary flex items-center gap-1.5">
                     👁️ Como o cliente vai ver
                   </p>
                   <div className="space-y-1 text-xs">
                     <div className="flex justify-between text-muted-foreground">
                       <span>{previewLabel}</span>
                       <span className="font-bold text-foreground">{formatBRL(lojistaFee)}</span>
                     </div>
                     {deliveryFeeType === "km" && (
                       <div className="flex justify-between text-muted-foreground italic opacity-70">
                         <span>Km adicional:</span>
                         <span>+{formatBRL(parseBRL(deliveryFeePerKm) || 0)}/km</span>
                       </div>
                     )}
                     {platformFee > 0 && (
                       <div className="flex justify-between text-muted-foreground">
                         <span>+ Taxa da plataforma:</span>
                         <span className="font-bold text-foreground">{formatBRL(platformFee)}</span>
                       </div>
                     )}
                     <div className="flex justify-between pt-2 border-t border-primary/20">
                       <span className="font-bold text-foreground">Total cobrado do cliente:</span>
                       <span className="font-bold text-primary text-sm">
                         {formatBRL(totalCliente)}
                         {deliveryFeeType === "km" && " + km extra"}
                       </span>
                     </div>
                   </div>
                   {baseFee > 0 ? (
                     <p className="text-xs text-muted-foreground/80 leading-relaxed">
                       ℹ️ Taxa da plataforma: <strong>{formatBRL(baseFee)}</strong>/pedido.
                       {storeAbsorb > 0
                         ? <> Você absorve <strong>{formatBRL(storeAbsorb)}</strong> (acumula no seu repasse) e o cliente vê <strong>+{formatBRL(platformFee)}</strong>.</>
                         : <> Cobrada 100% do cliente — você recebe os <strong>{formatBRL(lojistaFee)}</strong> integrais.</>}
                     </p>
                   ) : (
                     <p className="text-xs text-muted-foreground/80 leading-relaxed">
                       ℹ️ Você recebe a taxa integral. Sem split de plataforma no seu plano.
                     </p>
                   )}
                 </div>
               );
             })()}

              {/* Divisão da taxa da plataforma — só aparece se houver split > 0 */}
              {(storePlan.platformDeliverySplit || 0) > 0 && (() => {
                const _base = storePlan.platformDeliverySplit;
                const _half = Math.round((_base / 2) * 100) / 100;
                const _fmt = (n: number) => formatBRL(n);
                return (
                <div className="space-y-2 pt-2 border-t border-border">
                  <label className="text-xs font-bold text-foreground/80">Quem paga a taxa de {_fmt(_base)} da plataforma?</label>
                  <div className="grid grid-cols-1 gap-2">
                    {([
                      { v: "cliente",     t: "Cliente paga",     d: `Cliente vê +${_fmt(_base)} no checkout. Você não absorve nada.` },
                      { v: "meio_a_meio", t: "Meio a meio",      d: `Cliente vê +${_fmt(_half)} e você absorve ${_fmt(_half)} (acumula no repasse).` },
                      { v: "lojista",     t: "Você paga (loja)", d: `Cliente não vê acréscimo. Você absorve ${_fmt(_base)} por pedido (acumula no repasse).` },
                    ] as const).map(opt => (
                   <button
                     key={opt.v}
                     type="button"
                     onClick={() => setPlatformFeeSplit(opt.v)}
                     className={`text-left p-3 rounded-xl border-2 transition-all ${
                       platformFeeSplit === opt.v
                         ? "border-primary bg-primary/10"
                         : "border-border bg-card"
                     }`}
                   >
                     <div className="text-xs font-bold text-foreground">{opt.t}</div>
                     <div className="text-xs text-muted-foreground mt-0.5">{opt.d}</div>
                   </button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground/70">
                    O valor absorvido por você acumula em <strong>Repasse à plataforma</strong> e é cobrado junto com sua comissão/PIX da plataforma.
                  </p>
                </div>
                );
              })()}
          </div>
        )}
      </div>

       {/* Pedido mínimo */}
       <div className="bg-muted/50 border border-border rounded-2xl p-4 space-y-3">
         <label className="text-sm font-bold text-foreground/80 flex items-center gap-2">
           💰 Pedido mínimo
         </label>
         <p className="text-xs text-muted-foreground -mt-1">
           Valor mínimo do subtotal (sem taxa) para o cliente conseguir finalizar. Deixe <strong>0</strong> para desativar.
         </p>
         <div>
           <label className="text-xs font-bold text-foreground/80 mb-1 block">Valor mínimo (R$)</label>
           <input
             type="text"
             inputMode="decimal"
             value={minimumOrderValue}
             onChange={(e) => setMinimumOrderValue(e.target.value.replace(/[^0-9.,]/g, ""))}
             placeholder="Ex: 20,00"
             className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
           />
         </div>
       </div>

       {/* Frete grátis acima de X */}
       {/* Tempo estimado de entrega */}
       <div className="bg-muted/50 border border-border rounded-2xl p-4 space-y-3">
         <label className="text-sm font-bold text-foreground/80 flex items-center gap-2">
           ⏱️ Tempo estimado de entrega
         </label>
         <p className="text-xs text-muted-foreground -mt-1">
           Aparece no card <strong>TEMPO</strong> da página da loja. Use um intervalo curto (ex: <strong>30–45 min</strong>) ou deixe vazio para esconder.
         </p>
         <div className="grid grid-cols-3 gap-2">
           {["20–30 min", "30–45 min", "45–60 min"].map((preset) => (
             <button
               key={preset}
               type="button"
               onClick={() => setEstimatedDeliveryTime(preset)}
               className={`text-xs font-bold py-2 rounded-xl border transition-colors ${
                 estimatedDeliveryTime === preset
                   ? "bg-primary text-primary-foreground border-primary"
                   : "bg-card border-border text-foreground/70 hover:border-primary/50"
               }`}
             >
               {preset}
             </button>
           ))}
         </div>
         <input
           type="text"
           value={estimatedDeliveryTime}
           onChange={(e) => setEstimatedDeliveryTime(e.target.value.slice(0, 30))}
           placeholder="Ex: 30–45 min"
           className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
         />
       </div>

       <div className="bg-muted/50 border border-border rounded-2xl p-4 space-y-3">
         <label className="text-sm font-bold text-foreground/80 flex items-center gap-2">
           🚚 Frete grátis acima de um valor
         </label>
         <p className="text-xs text-muted-foreground -mt-1">
           Quando o cliente atingir o subtotal definido, o frete fica <strong>R$ 0,00</strong> para ele. A taxa da entrega (motoboy/bairro) fica por sua conta como cortesia. A <strong>taxa da plataforma (R$ 0,99)</strong> continua sendo cobrada normalmente.
         </p>
         <label className="flex items-center gap-2 cursor-pointer select-none">
           <input
             type="checkbox"
             checked={freeDeliveryEnabled}
             onChange={(e) => setFreeDeliveryEnabled(e.target.checked)}
             className="h-4 w-4 accent-primary"
           />
           <span className="text-xs font-bold text-foreground">Ativar frete grátis acima de um valor</span>
         </label>
         {freeDeliveryEnabled && (
           <div>
             <label className="text-xs font-bold text-foreground/80 mb-1 block">Subtotal mínimo para frete grátis (R$)</label>
             <input
               type="text"
               inputMode="decimal"
               value={freeDeliveryThreshold}
               onChange={(e) => setFreeDeliveryThreshold(e.target.value.replace(/[^0-9.,]/g, ""))}
               placeholder="Ex: 200,00"
               className="w-full bg-card border border-border rounded-xl px-4 py-3 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
             />
           </div>
         )}
       </div>
       <SectionSaveButtonReorg section="entrega" savingSection={savingSection} onSave={saveSectionEntrega} label="Salvar entrega e taxas" />

       </>)}

      {/* Pizza Half-and-Half Settings */}
      {category === "pizzas" && (
        <div className="bg-muted/30 border border-dashed border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground">
            🍕 As configurações de pizza (sabores, meio a meio e cálculo de preço) ficam na aba <strong>Pizzaria</strong>.
          </p>
        </div>
      )}

      {/* Pastel Settings hint */}
      {(category === "pasteis" || (storeCategories || []).includes("pasteis")) && (
        <div className="bg-muted/30 border border-dashed border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground">
            🥟 As configurações de pastel (sabores, meio a meio, bordas e cálculo de preço) ficam na aba <strong>Pizzaria/Pastel</strong>.
          </p>
        </div>
      )}


      </>)}

      {showSection("pagamentos") && (<>
      {/* ─── Métodos de Pagamento (loja online/delivery) — oculto no PDV Only ─── */}
      {!pdvOnly && (
      <div id="config-pagamentos" className="rounded-2xl border border-border bg-card p-5 space-y-4 scroll-mt-24">
        <div>
          <h3 className="text-sm font-black text-foreground flex items-center gap-2">
            <QrCode className="h-4 w-4 text-primary" />
            Métodos de Pagamento
          </h3>
          <p className="text-xs text-muted-foreground mt-1">
            Ative ou desative como seus clientes podem pagar. Apenas os métodos ativos aparecem no checkout.
          </p>
        </div>

        {/* Box informativo sobre repasse */}
        <div className="bg-muted border border-border rounded-xl p-3 space-y-1.5">
          <p className="text-xs font-bold text-foreground">Como funciona o repasse</p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            <strong className="text-foreground">Os pagamentos do pedido são recebidos diretamente por você</strong> (dinheiro, cartão ou Pix Direto na sua chave).
          </p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            <strong className="text-foreground">Dinheiro, Cartão e Pix Direto:</strong> o cliente paga diretamente à loja. A taxa ItaSuper de R$ 0,99 por entrega aplicável acumula no painel e gera cobrança via PIX toda <strong className="text-foreground">segunda-feira</strong> a partir de R$ 150,00.
          </p>
        </div>

        {/* Cartão */}
        <div className={`rounded-xl border p-3.5 ${acceptCard ? "border-primary/30 bg-primary/5" : "border-border bg-muted/20"}`}>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <CreditCard className="h-4 w-4 text-primary shrink-0" />
              <div>
                <p className="text-sm font-bold text-foreground">Cartão na Entrega</p>
                <p className="text-xs text-muted-foreground">Débito ou crédito pela maquininha na entrega.</p>
              </div>
            </div>
            <ToggleTeste value={acceptCard} onChange={() => setAcceptCard(!acceptCard)} label="Cartão na Entrega" />
          </div>
        </div>

        {/* Pix Direto (chave do lojista + comprovante manual) */}
        <div className={`rounded-xl border p-3.5 space-y-3 ${pixDiretoEnabled ? "border-primary/30 bg-primary/5" : "border-border bg-muted/20"}`}>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <QrCode className="h-4 w-4 text-primary shrink-0" />
              <div>
                <p className="text-sm font-bold text-foreground">Pix Direto (com comprovante)</p>
                <p className="text-xs text-muted-foreground">Cliente paga na sua chave PIX e envia o comprovante. Você confirma manualmente no painel.</p>
              </div>
            </div>
            <ToggleTeste value={pixDiretoEnabled} onChange={() => setPixDiretoEnabled(!pixDiretoEnabled)} label="Pix Direto" />
          </div>
          {pixDiretoEnabled && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={pixDiretoKeyType}
                  onChange={(e) => setPixDiretoKeyType(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-border bg-background text-sm"
                >
                  <option value="cpf">CPF</option>
                  <option value="cnpj">CNPJ</option>
                  <option value="email">E-mail</option>
                  <option value="phone">Telefone</option>
                  <option value="random">Aleatória</option>
                </select>
                <input
                  type="text"
                  value={pixDiretoBeneficiary}
                  onChange={(e) => setPixDiretoBeneficiary(e.target.value)}
                  placeholder="Beneficiário (nome)"
                  className="px-3 py-2 rounded-lg border border-border bg-background text-sm"
                />
              </div>
              <input
                type="text"
                value={pixDiretoKey}
                onChange={(e) => setPixDiretoKey(e.target.value)}
                placeholder="Sua chave PIX"
                className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm font-mono"
              />
              <textarea
                value={pixDiretoInstructions}
                onChange={(e) => setPixDiretoInstructions(e.target.value)}
                placeholder="Instruções extras para o cliente (opcional)"
                rows={2}
                className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
              />
              <p className="text-xs text-muted-foreground">⏱️ O cliente tem 20 minutos para enviar o comprovante. Você confirma o recebimento no painel de pedidos.</p>
            </div>
          )}
        </div>

        {/* Dinheiro */}
        <div className={`rounded-xl border p-3.5 ${acceptCash ? "border-primary/30 bg-primary/5" : "border-border bg-muted/20"}`}>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Banknote className="h-4 w-4 text-primary shrink-0" />
              <div>
                <p className="text-sm font-bold text-foreground">Dinheiro</p>
                <p className="text-xs text-muted-foreground">Pagamento em espécie na entrega.</p>
              </div>
            </div>
            <ToggleTeste value={acceptCash} onChange={() => setAcceptCash(!acceptCash)} label="Dinheiro" />
          </div>
        </div>

        {/* Aviso mínimo — 4.12: Pix Direto também conta como método ativo */}
        {!acceptCard && !acceptCash && !pixDiretoEnabled && (
          <div className="bg-destructive/10 border border-destructive/20 rounded-xl px-3 py-2.5">
            <p className="text-xs font-bold text-destructive">⚠️ Nenhum método ativo — os clientes não conseguirão finalizar pedidos.</p>
          </div>
        )}
      </div>
      )}

      <SectionSaveButtonReorg section="pagamentos" savingSection={savingSection} onSave={saveSectionPagamentos} label="Salvar pagamentos" />
      </>)}

      {/* Notifications Section — avisos de pedidos online; oculto no PDV Only */}
      {!pdvOnly && showSection("notificacoes") && <NotificationSection />}

      {/* Avisos por voz — o painel fala o pedido novo e o chamado de atendente */}
      {!pdvOnly && showSection("notificacoes") && (
        <VoiceAlertsSection storeId={storeId} storeSettings={storeSettings} />
      )}

      {showSection("impressao") && (<>
      {/* Impressão térmica */}
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <h3 className="text-base font-bold text-foreground">Impressão Térmica</h3>
        </div>
        <p className="text-xs text-muted-foreground">
          Defina quantas vias do cupom serão impressas a cada pedido (delivery e PDV).
        </p>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setPrintCopies(1)}
            className={`rounded-xl border p-3 text-left transition ${
              printCopies === 1
                ? "border-primary bg-primary/10"
                : "border-border bg-muted/20 hover:border-primary/40"
            }`}
          >
            <p className="text-sm font-bold text-foreground">1 via</p>
            <p className="text-xs text-muted-foreground">Somente cliente</p>
          </button>
          <button
            type="button"
            onClick={() => setPrintCopies(2)}
            className={`rounded-xl border p-3 text-left transition ${
              printCopies === 2
                ? "border-primary bg-primary/10"
                : "border-border bg-muted/20 hover:border-primary/40"
            }`}
          >
            <p className="text-sm font-bold text-foreground">2 vias</p>
            <p className="text-xs text-muted-foreground">Cozinha + cliente</p>
          </button>
        </div>

        <p className="text-xs text-muted-foreground pt-2">
          Tamanho da bobina da sua impressora térmica.
        </p>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setPrintPaperWidth(58)}
            className={`rounded-xl border p-3 text-left transition ${
              printPaperWidth === 58
                ? "border-primary bg-primary/10"
                : "border-border bg-muted/20 hover:border-primary/40"
            }`}
          >
            <p className="text-sm font-bold text-foreground">58 mm</p>
            <p className="text-xs text-muted-foreground">Bobina compacta</p>
          </button>
          <button
            type="button"
            onClick={() => setPrintPaperWidth(80)}
            className={`rounded-xl border p-3 text-left transition ${
              printPaperWidth === 80
                ? "border-primary bg-primary/10"
                : "border-border bg-muted/20 hover:border-primary/40"
            }`}
          >
            <p className="text-sm font-bold text-foreground">80 mm</p>
            <p className="text-xs text-muted-foreground">Padrão (recomendado)</p>
          </button>
        </div>

        <div className="pt-4 border-t border-border/60 space-y-3">
          <div>
            <h4 className="text-sm font-bold text-foreground">Impressão automática</h4>
            <p className="text-xs text-muted-foreground">
              Quando ligado, o cupom sai sozinho — sem precisar clicar em "Imprimir".
            </p>
          </div>

          <label className="flex items-start gap-3 rounded-xl border border-border bg-muted/20 p-3 cursor-pointer">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 accent-primary"
              checked={autoPrintPdv}
              onChange={(e) => setAutoPrintPdv(e.target.checked)}
            />
            <div>
              <p className="text-sm font-bold text-foreground">PDV — imprimir ao finalizar venda</p>
              <p className="text-xs text-muted-foreground">
                O cupom sai automaticamente assim que você fecha a venda no balcão.
              </p>
            </div>
          </label>

          {!pdvOnly && (
          <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-3">
            <div>
              <p className="text-sm font-bold text-foreground">Delivery — quando a notinha imprime</p>
              <p className="text-xs text-muted-foreground">
                Escolha se o cupom do pedido sai sozinho, só quando você aceita, ou só no botão Imprimir.
              </p>
              {autoAcceptOrders && (
                <p className="text-xs font-semibold text-primary">
                  Aceite automático ligado: a notinha sai assim que o pedido chega.
                </p>
              )}
            </div>
            {[
              { v: "auto", t: "Ao chegar o pedido", d: "Assim que um pedido entra no painel, o cupom sai sozinho na térmica." },
              { v: "on_accept", t: "Somente ao aceitar", d: "Nada sai na chegada. A notinha imprime uma vez, quando você clica em Aceitar pedido." },
              { v: "manual", t: "Manual", d: "Nunca imprime sozinha. Só sai quando você clica em Imprimir no pedido." },
            ].map((o) => (
              <label key={o.v} className="flex items-start gap-3 cursor-pointer">
                <input
                  type="radio"
                  name="print-mode-delivery"
                  className="mt-1 h-4 w-4 accent-primary"
                  disabled={autoAcceptOrders && o.v !== "auto"}
                  checked={(autoAcceptOrders ? "auto" : printModeDelivery) === o.v}
                  onChange={() => setPrintModeDelivery(o.v as "auto" | "on_accept" | "manual")}
                />
                <div>
                  <p className="text-sm font-bold text-foreground">{o.t}</p>
                  <p className="text-xs text-muted-foreground">{o.d}</p>
                </div>
              </label>
            ))}
          </div>
          )}

          {!pdvOnly && (
          <>
          <label className="flex items-start gap-3 rounded-xl border border-border bg-muted/20 p-3 cursor-pointer">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 accent-primary"
              checked={autoAcceptOrders}
              onChange={(e) => {
                setAutoAcceptOrders(e.target.checked);
                if (e.target.checked) setPrintModeDelivery("auto");
              }}
            />
            <div>
              <p className="text-sm font-bold text-foreground">Delivery — aceitar pedidos automaticamente</p>
              <p className="text-xs text-muted-foreground">
                O pedido já entra aceito e em preparo, sem clicar em Aceitar — e o cliente recebe o aviso no WhatsApp. Se algo der errado, o cancelamento continua disponível.
              </p>
            </div>
          </label>

          <label className="flex items-start gap-3 rounded-xl border border-border bg-muted/20 p-3 cursor-pointer">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 accent-primary"
              checked={guestCheckoutEnabled}
              onChange={(e) => setGuestCheckoutEnabled(e.target.checked)}
            />
            <div>
              <p className="text-sm font-bold text-foreground">Delivery — compra sem cadastro (guest)</p>
              <p className="text-xs text-muted-foreground">
                O cliente compra só com nome e WhatsApp, sem criar conta nem senha. Quem já pediu é reconhecido pelo número e o último endereço preenche sozinho. Desligado, ele precisa entrar ou criar conta para comprar.
              </p>
            </div>
          </label>

          <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-3">
            <div>
              <p className="text-sm font-bold text-foreground">ItaSuper Painel — o painel como programa (Windows)</p>
              <p className="text-xs text-muted-foreground">
                Programa gratuito para o computador da loja: as telas são as mesmas do painel, mas a notinha sai direto na impressora quando o pedido chega, sem abrir a janela de impressão do navegador. Na primeira abertura, é só escolher a impressora e imprimir o teste.
              </p>
              <a
                href="https://qkjhguziuchqsbxzruea.supabase.co/storage/v1/object/public/downloads/ItaSuper-Painel-Setup-1.0.0.exe"
                download
                className="mt-2 inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-bold text-primary-foreground transition-colors hover:bg-primary/90"
              >
                <Download className="h-4 w-4" /> Baixar o ItaSuper Painel (Windows)
              </a>
              <p className="mt-1 text-xs text-muted-foreground">
                Baixe no computador da loja e instale como um programa normal: ele cria atalho na área de trabalho e no menu Iniciar. Se o Windows mostrar um aviso de segurança, toque em "Mais informações" e depois em "Executar assim mesmo". Tamanho: 74 MB.
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-3">
            <div>
              <p className="text-sm font-bold text-foreground">Agente de impressão — imprime sem o painel aberto</p>
              <p className="text-xs text-muted-foreground">
                Programa gratuito instalado no computador da loja. Com ele, a notinha sai sozinha quando o pedido chega — mesmo com o painel fechado ou você em outra aba. Ele segue o modo de impressão escolhido acima.
              </p>
              <a
                href="/downloads/ItaSuperAgente.exe"
                download
                className="mt-2 inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-bold text-primary-foreground transition-colors hover:bg-primary/90"
              >
                <Download className="h-4 w-4" /> Baixar o agente (Windows)
              </a>
              <p className="mt-1 text-xs text-muted-foreground">
                Baixe no computador da loja, abra o programa e digite o código de pareamento gerado abaixo. Tamanho: 14,6 MB.
              </p>
            </div>

            {printAgents.filter((a) => !a.revoked_at).length > 0 && (
              <div className="space-y-2">
                {printAgents.filter((a) => !a.revoked_at).map((a) => {
                  const st = printAgentStatus(a);
                  return (
                    <div key={a.id} className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-foreground">
                          {AGENT_STATUS_LABEL[st]}
                          {a.printer_name ? <span className="font-normal text-muted-foreground"> · {a.printer_name}</span> : null}
                        </p>
                        {a.last_seen_at && st !== "aguardando" && (
                          <p className="text-xs text-muted-foreground">
                            Último contato: {new Date(a.last_seen_at).toLocaleString("pt-BR")}
                          </p>
                        )}
                      </div>
                      {a.token_hash && (
                        <button
                          type="button"
                          onClick={() => handleRevokeAgent(a.id)}
                          className="shrink-0 text-xs font-bold text-destructive"
                        >
                          Desconectar
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {pairingCode ? (
              <div className="rounded-lg border border-primary/40 bg-primary/5 px-3 py-3 text-center">
                <p className="text-xs text-muted-foreground">Digite este código no agente instalado no computador da loja:</p>
                <p className="text-3xl font-black tracking-[0.35em] text-primary">{pairingCode}</p>
                <p className="text-xs text-muted-foreground">Vale por 30 minutos e só pode ser usado uma vez.</p>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleGeneratePairing}
                disabled={pairingBusy}
                className="w-full rounded-xl border border-primary py-2.5 text-sm font-bold text-primary transition active:scale-[0.98] disabled:opacity-50"
              >
                {pairingBusy ? "Gerando..." : "Gerar código de pareamento"}
              </button>
            )}
          </div>
          </>
          )}
        </div>
      </div>

      <SectionSaveButtonReorg section="impressao" savingSection={savingSection} onSave={saveSectionImpressao} label="Salvar impressão" />
      </>)}

      {/* REORG FASE 5: cada sub-aba tem seu próprio Salvar, fixo no rodapé. */}
    </div>
  );
};


const VoiceAlertsSection = ({ storeId, storeSettings }: {
  storeId: string;
  storeSettings?: Record<string, any> | null;
}) => {
  const queryClient = useQueryClient();
  const [voiceOrders, setVoiceOrders] = useState<boolean>(
    (storeSettings as any)?.voice_alerts_orders === true,
  );
  const [voiceAttendant, setVoiceAttendant] = useState<boolean>(
    (storeSettings as any)?.voice_alerts_attendant === true,
  );
  const [savingVoice, setSavingVoice] = useState(false);
  const supported = isVoiceSupported();

  const saveVoice = async () => {
    setSavingVoice(true);
    const { error } = await (supabase.from("stores") as any)
      .update({
        settings: {
          ...(storeSettings || {}),
          voice_alerts_orders: voiceOrders,
          voice_alerts_attendant: voiceAttendant,
        },
      })
      .eq("id", storeId);
    setSavingVoice(false);
    if (error) {
      toast.error("Erro ao salvar os avisos por voz.");
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["my-store"] });
    toast.success("Avisos por voz salvos!");
  };

  const testVoice = () => {
    speakText(newOrderSpeech(12, 45.9));
    speakText(attendantSpeech());
  };

  return (
    <div className="bg-muted/50 border border-border rounded-2xl p-4 space-y-3">
      <label className="text-sm font-bold text-foreground/80 flex items-center gap-2">
        <Volume2 className="h-4 w-4 text-primary" />
        Avisos por voz
      </label>
      <p className="text-xs text-muted-foreground">
        Com o painel aberto e o som ativado, este aparelho fala os avisos em
        voz alta — usando a voz do próprio computador ou celular, sem custo.
      </p>

      {!supported && (
        <p className="text-xs text-destructive font-bold">
          Este aparelho não tem voz disponível no navegador.
        </p>
      )}

      <div className="flex items-center justify-between gap-3 bg-background/60 border border-border rounded-xl p-3">
        <div>
          <p className="text-xs font-bold">Pedido novo</p>
          <p className="text-[10px] text-muted-foreground">
            Fala "Novo pedido", o número e o valor quando um pedido chega pelo
            site ou pelo WhatsApp.
          </p>
        </div>
        <ToggleTeste
          value={voiceOrders}
          onChange={() => setVoiceOrders((v) => !v)}
          label="Voz de pedido novo"
        />
      </div>

      <div className="flex items-center justify-between gap-3 bg-background/60 border border-border rounded-xl p-3">
        <div>
          <p className="text-xs font-bold">Atendimento no WhatsApp</p>
          <p className="text-[10px] text-muted-foreground">
            Fala "Cliente solicitando atendimento no WhatsApp" quando um
            cliente pede um atendente.
          </p>
        </div>
        <ToggleTeste
          value={voiceAttendant}
          onChange={() => setVoiceAttendant((v) => !v)}
          label="Voz de atendimento no WhatsApp"
        />
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={testVoice}
          disabled={!supported}
          className="flex-1 border border-border bg-background font-bold py-3 rounded-xl text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-50"
        >
          <Volume2 className="h-4 w-4" />
          Ouvir teste
        </button>
        <button
          type="button"
          onClick={saveVoice}
          disabled={savingVoice}
          className="flex-1 bg-primary text-primary-foreground font-bold py-3 rounded-xl text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-50"
        >
          {savingVoice ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {savingVoice ? "Salvando..." : "Salvar"}
        </button>
      </div>
    </div>
  );
};

const NotificationSection = () => {
  const [notifStatus, setNotifStatus] = useState<"checking" | "granted" | "denied" | "default" | "unsupported">("checking");
  const [enabling, setEnabling] = useState(false);
  const native = isGoNative();
  const capacitorNative = isCapacitorNative();

  useEffect(() => {
    if (native) {
      // In GoNative, notifications are always available via OneSignal
      setNotifStatus("granted");
      return;
    }
    if (capacitorNative) {
      import("@capacitor/push-notifications").then(({ PushNotifications }) => {
        PushNotifications.checkPermissions().then((result) => {
          if (result.receive === "prompt" || result.receive === "prompt-with-rationale") {
            setNotifStatus("default");
            return;
          }
          setNotifStatus(result.receive === "granted" ? "granted" : "denied");
        }).catch(() => setNotifStatus("default"));
      }).catch(() => setNotifStatus("default"));
      return;
    }
    if (!("Notification" in window)) {
      setNotifStatus("unsupported");
      return;
    }
    setNotifStatus(Notification.permission as any);
  }, [native, capacitorNative]);

  const handleEnable = async () => {
    setEnabling(true);
    try {
      if (native) {
        await registerGoNativePlayer();
        toast.success("Notificações nativas ativadas!");
        setNotifStatus("granted");
      } else if (capacitorNative) {
        const token = await registerCapacitorPush();
        if (token) {
          toast.success("Notificações ativadas!");
          setNotifStatus("granted");
        } else {
          setNotifStatus("denied");
          toast.error("Permissão negada. Ative nas configurações do app.");
        }
      } else {
        const token = await requestPushPermissionAndRegister();
        const result = Notification.permission;
        setNotifStatus(result as any);
        if (result === "granted" && token) {
          toast.success("Notificações ativadas!");
        } else {
          toast.error("Permissão negada. Ative nas configurações do navegador.");
        }
      }
    } catch (e) {
      console.error("Notification enable error:", e);
      toast.error("Erro ao ativar notificações.");
    }
    setEnabling(false);
  };

  return (
    <div className="bg-muted/50 border border-border rounded-2xl p-4 space-y-3">
      <label className="text-sm font-bold text-foreground/80 flex items-center gap-2">
        <Bell className="h-4 w-4 text-primary" />
        Notificações
      </label>

      {notifStatus === "granted" ? (
        <div className="flex items-center gap-2 bg-primary/10 border border-primary/30 rounded-xl p-3">
          <CheckCircle2 className="h-4 w-4 text-primary flex-shrink-0" />
          <div>
            <p className="text-xs font-bold text-primary">Notificações ativas</p>
          <p className="text-xs text-muted-foreground">Você receberá alertas de novos pedidos.</p>
          </div>
        </div>
      ) : notifStatus === "denied" ? (
        <div className="flex items-center gap-2 bg-destructive/10 border border-destructive/30 rounded-xl p-3">
          <XCircle className="h-4 w-4 text-destructive flex-shrink-0" />
          <div>
            <p className="text-xs font-bold text-destructive">Notificações bloqueadas</p>
            <p className="text-xs text-muted-foreground">Acesse as configurações do navegador ou do app para desbloquear.</p>
          </div>
        </div>
      ) : notifStatus === "unsupported" ? (
        <p className="text-xs text-muted-foreground">Notificações não suportadas neste navegador.</p>
      ) : notifStatus === "checking" ? (
        <p className="text-xs text-muted-foreground">Verificando...</p>
      ) : (
        <button
          onClick={handleEnable}
          disabled={enabling}
          className="w-full bg-primary text-primary-foreground font-bold py-3 rounded-xl text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-50"
        >
          <Bell className="h-4 w-4" />
          {enabling ? "Ativando..." : "Ativar Notificações"}
        </button>
      )}
    </div>
  );
};

export default StoreSettingsReorg;
