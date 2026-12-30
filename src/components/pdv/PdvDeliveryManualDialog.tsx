import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, MapPin, Search, Truck, User, Phone, Lock, ShoppingCart, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL, addMoney } from "@/lib/utils";
import { fetchCep, formatCep } from "@/lib/location";
import { manualQuoteFailureGuidance, manualQuoteFailureMessage, type DeliveryQuoteFailure } from "@/lib/deliveryQuote";
import { printThermalReceipt } from "@/lib/thermalPrint";
import type { CartItem } from "@/pages/pdv/types";
import { splitCartItemId } from "@/pages/pdv/splitCartItemId";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { pdvErrorMessage } from "@/lib/pdvError";
import {
  discountNeedsManagerPin,
  parseDiscountLimitPct,
} from "@/pages/pdv/state/pdvDiscountLimit";
import {
  EMPTY_DISCOUNT_REASON,
  discountReasonPayload,
  isDiscountReasonValid,
  type PdvDiscountReason,
} from "@/pages/pdv/state/pdvDiscountReason";
import { PdvReasonPicker } from "@/pages/pdv/components/PdvReasonPicker";

/** TTL dos dados da loja (config de entrega) — Fase 4 item 4.8. */
const MANUAL_STORE_STALE_MS = 60_000;

interface Props {
  open: boolean;
  onClose: () => void;
  storeId: string;
  storeName?: string | null;
  storeSettings?: Record<string, any> | null;
  cart: CartItem[];
  subtotal: number;
  discountAmount: number;
  /** Motivo do desconto vindo do carrinho (P0 PR2); sem ele, o
   * diálogo pede o motivo antes de confirmar. */
  discountReason?: PdvDiscountReason | null;
  operatorId?: string | null;
  operatorName?: string | null;
  onSuccess: () => void;
  /**
   * D4 (Fase 3): id da sessão (turno) aberta no PDV. Quando presente, o
   * pedido manual grava `pdv_session_id` e o movimento de venda em
   * `pdv_movements`, e passa a aparecer no turno. Opcional: a tela de
   * Pedidos (ManualOrderFlow) não tem sessão — sem ela, o pedido é
   * criado como hoje (sem sessão, sem movimento).
   */
  sessionId?: string | null;
  /** Tela cheia (fluxo da tela de Pedidos). Padrão: janela central (PDV). */
  fullscreen?: boolean;
  /**
   * Apresentação em 3 passos do pedido manual (Pedidos/home do painel):
   * 1 itens (fora, no ManualOrderFlow) · 2 quem vai receber · 3 entrega e
   * pagamento. Sem esta prop, o diálogo mantém o visual único do PDV.
   */
  wizardSteps?: boolean;
  /** Voltar do passo 2 para a seleção de itens (só com wizardSteps). */
  onBackToItems?: () => void;
}

function genPin() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function formatPhoneBR(raw: string) {
  const d = raw.replace(/\D/g, "").slice(0, 11);
  if (d.length === 0) return "";
  if (d.length <= 2) return `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

export function PdvDeliveryManualDialog({
  open, onClose, storeId, storeName, storeSettings, cart, subtotal, discountAmount, discountReason, operatorId, operatorName, onSuccess, sessionId, fullscreen, wizardSteps, onBackToItems,
}: Props) {
  const queryClient = useQueryClient();

  // ── Form ──
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [pin, setPin] = useState(genPin());
  const [cep, setCep] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [street, setStreet] = useState("");
  const [number, setNumber] = useState("");
  const [neighborhood, setNeighborhood] = useState("");
  const [complement, setComplement] = useState("");
  const [reference, setReference] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("dinheiro");
  const [changeFor, setChangeFor] = useState("");

  const [loadingCep, setLoadingCep] = useState(false);
  const [fee, setFee] = useState<number | null>(null);
  const [feeBreakdown, setFeeBreakdown] = useState<string | null>(null);
  const [calcFee, setCalcFee] = useState(false);
  const [deliveryQuote, setDeliveryQuote] = useState<any | null>(null);
  // Motivo real da falha da cotação (item 3) + orientação (só sem-motoboy)
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteGuidance, setQuoteGuidance] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Desconto acima do limite da loja pede PIN de gerente (servidor
  // reverifica; fonte única em pdvDiscountLimit.ts, item 2).
  const [showDiscountGate, setShowDiscountGate] = useState(false);
  const [reasonLocal, setReasonLocal] = useState<PdvDiscountReason | null>(null);
  const effectiveReason = reasonLocal ?? discountReason ?? EMPTY_DISCOUNT_REASON;
  // Passo visível na apresentação em 3 passos (wizardSteps): 2 = cliente, 3 = entrega/pagamento
  const [wizardStep, setWizardStep] = useState<2 | 3>(2);

  // Reset ao abrir
  useEffect(() => {
    if (open) {
      setName(""); setPhone(""); setPin(genPin());
      setCep(""); setCity(""); setState(""); setStreet(""); setNumber(""); setNeighborhood("");
      setComplement(""); setReference("");
      setPaymentMethod("dinheiro"); setChangeFor("");
      setFee(null); setFeeBreakdown(null); setDeliveryQuote(null);
      setQuoteError(null); setQuoteGuidance(null);
      setWizardStep(2);
    }
  }, [open]);

  // Busca dados da loja (config de entrega)
  const { data: storeFull } = useQuery({
    queryKey: ["pdv-manual-store", storeId],
    queryFn: async () => {
      const { data } = await supabase
        .from("stores")
        .select("id, name, address_cep, latitude, longitude, delivery_mode, own_delivery_fee, delivery_fee_type, delivery_base_km, delivery_fee_base, delivery_fee_per_km, settings")
        .eq("id", storeId)
        .maybeSingle();
      return data;
    },
    enabled: open && !!storeId,
    staleTime: MANUAL_STORE_STALE_MS,
  });

  const handleCepChange = (v: string) => {
    const formatted = formatCep(v);
    setCep(formatted);
    const digits = v.replace(/\D/g, "");
    if (digits.length === 8) handleCepLookup(digits);
  };

  const handleCepLookup = async (digits?: string) => {
    const d = digits || cep.replace(/\D/g, "");
    if (d.length !== 8) {
      toast.error("CEP inválido."); return;
    }
    setLoadingCep(true);
    try {
      const r = await fetchCep(d);
      if (!r) { toast.error("CEP não encontrado."); return; }
      if (r.logradouro) setStreet(r.logradouro);
      if (r.bairro) setNeighborhood(r.bairro);
      if (r.localidade) setCity(r.localidade);
      if (r.uf) setState(r.uf.toUpperCase());
      if (r.complemento && !complement) setComplement(r.complemento);
    } catch {
      toast.error("Erro ao buscar CEP.");
    } finally {
      setLoadingCep(false);
    }
  };

  // A cotação central é a única fonte de preço e localização da entrega manual.
  // O PDV não aplica defaults locais, nem override manual de taxa.
  useEffect(() => {
    const cepDigits = cep.replace(/\D/g, "");
    if (!open || !storeId || cepDigits.length !== 8 || !street.trim() || !number.trim() || !neighborhood.trim()) {
      setFee(null);
      setFeeBreakdown(null);
      setDeliveryQuote(null);
      setQuoteError(null);
      setQuoteGuidance(null);
      return;
    }

    let cancelled = false;
    setCalcFee(true);
    setQuoteError(null);
    setQuoteGuidance(null);
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.access_token) throw new Error("session_expired");
        const response = await fetch("/api/quote-delivery", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({
            store_id: storeId,
            fulfillment: "delivery",
            subtotal: Math.max(0, subtotal - discountAmount),
            address: {
              street: street.trim(),
              number: number.trim(),
              complement: complement.trim() || undefined,
              neighborhood: neighborhood.trim(),
              city: city.trim(),
              state: state.trim().toUpperCase(),
              cep: cepDigits,
            },
          }),
        });
        const quote = await response.json().catch(() => null);
        if (!response.ok || !quote?.ok || !quote?.pricing || !quote?.destination) {
          // Falha COM payload: mostra o motivo real (item 3), não a frase
          // genérica. O payload preserva reason/message/distance da cotação.
          const failure: DeliveryQuoteFailure = {
            ok: false,
            reason: typeof quote?.reason === "string" ? quote.reason : "delivery_quote_failed",
            message: typeof quote?.message === "string" ? quote.message : undefined,
            distance: quote?.distance ?? undefined,
          };
          if (!cancelled) {
            setFee(null);
            setDeliveryQuote(null);
            setFeeBreakdown(null);
            setQuoteError(manualQuoteFailureMessage(failure));
            setQuoteGuidance(manualQuoteFailureGuidance(failure.reason));
          }
          return;
        }
        if (!cancelled) {
          const quotedFee = Number(quote.pricing.delivery_fee || 0);
          setDeliveryQuote(quote);
          setFee(quotedFee);
          const base = Number(quote.pricing.store_delivery_base || 0);
          const platform = Number(quote.pricing.platform_fee_customer || 0);
          const distance = Number(quote.distance?.km || 0);
          setFeeBreakdown(`Distância ${distance.toFixed(1)} km · Frete da loja ${formatBRL(base)} · Plataforma ${formatBRL(platform)}`);
          setQuoteError(null);
          setQuoteGuidance(null);
        }
      } catch (e) {
        // Sem payload (rede/sessão): sessão expirada tem mensagem própria;
        // o resto usa o genérico com retry da função compartilhada.
        const reason = e instanceof Error && e.message === "session_expired" ? "unauthorized" : "quote_unreachable";
        if (!cancelled) {
          setFee(null);
          setDeliveryQuote(null);
          setFeeBreakdown(null);
          setQuoteError(manualQuoteFailureMessage({ ok: false, reason }));
          setQuoteGuidance(null);
        }
      } finally {
        if (!cancelled) setCalcFee(false);
      }
    })();

    return () => { cancelled = true; };
  }, [open, storeId, cep, street, number, complement, neighborhood, city, state, subtotal, discountAmount]);

  const deliveryFee = fee ?? 0;
  const finalTotal = Math.max(0, addMoney(subtotal, deliveryFee, -discountAmount));

  const canSave = useMemo(() => {
    return (
      cart.length > 0 &&
      name.trim().length >= 2 &&
      street.trim().length > 0 &&
      number.trim().length > 0 &&
      pin.length === 4 &&
      !!deliveryQuote &&
      fee !== null
    );
  }, [cart.length, name, street, number, pin, deliveryQuote, fee]);

  // Passo 2 → 3 (wizard): nome e PIN são os obrigatórios de "Quem vai receber"
  const canWizardContinue = name.trim().length >= 2 && pin.length === 4;

  // Indicador dos 3 passos (só na apresentação wizardSteps)
  const wizardStepper = (
    <div className="flex items-start justify-center gap-2">
      {[
        { n: 1, t: "O que o cliente pediu" },
        { n: 2, t: "Quem vai receber" },
        { n: 3, t: "Entrega e pagamento" },
      ].map((s, i) => {
        const done = s.n < wizardStep || s.n === 1;
        const active = s.n === wizardStep;
        return (
          <div key={s.n} className="contents">
            {i > 0 && <span className="mt-3 h-px w-6 shrink-0 bg-border" />}
            <span className="flex w-24 flex-col items-center gap-1 text-center">
              <span
                className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                  active
                    ? "bg-primary text-primary-foreground"
                    : done
                      ? "bg-success text-white"
                      : "bg-muted text-muted-foreground"
                }`}
              >
                {done && !active ? "✓" : s.n}
              </span>
              <span
                className={`text-xs leading-tight ${
                  active ? "font-bold text-primary" : done ? "font-semibold text-success" : "font-semibold text-muted-foreground"
                }`}
              >
                {s.t}
              </span>
            </span>
          </div>
        );
      })}
    </div>
  );

  const handleConfirm = async () => {
    if (!canSave || saving) return;
    if (discountAmount > 0 && !isDiscountReasonValid(effectiveReason)) {
      toast.error("Escolha o motivo do desconto para criar o pedido.");
      return;
    }
    const discountLimitPct = parseDiscountLimitPct(
      ((storeFull as any)?.settings as Record<string, unknown>) ?? storeSettings,
    );
    if (discountNeedsManagerPin({ subtotal, discountAmount, limitPct: discountLimitPct })) {
      setShowDiscountGate(true);
      return;
    }
    await performConfirm(null);
  };

  const performConfirm = async (managerPin: string | null) => {
    if (saving) return;
    setSaving(true);
    try {
      const addressParts = [street, number];
      if (complement) addressParts.push(complement);
      if (reference) addressParts.push(`Ref: ${reference}`);
      const address = addressParts.join(", ");
      const needsChange = paymentMethod === "dinheiro" && changeFor.trim().length > 0;
      const changeValue = needsChange ? Number(changeFor.replace(",", ".")) : 0;
      const cepDigits = cep.replace(/\D/g, "");
      if (cepDigits.length !== 8 || !city.trim() || !/^[A-Za-z]{2}$/.test(state.trim())) {
        toast.error("Informe um CEP válido para completar cidade e UF.");
        return;
      }

      const resolvedAddress = deliveryQuote?.destination;
      const quotePricing = deliveryQuote?.pricing;
      if (!resolvedAddress || !quotePricing || !Number.isFinite(Number(resolvedAddress.lat)) || !Number.isFinite(Number(resolvedAddress.lng))) {
        toast.error("A cotação de entrega expirou. Aguarde o cálculo concluir e tente novamente.");
        return;
      }
      const quotedDeliveryFee = Number(quotePricing.delivery_fee || 0);
      const quotedStoreAbsorbedFee = Number(quotePricing.platform_fee_store_absorbed || 0);
      const quotedFinalTotal = Math.max(0, addMoney(subtotal, quotedDeliveryFee, -discountAmount));

      // Bloco 2 (E2E 18/12): pedido manual só pela RPC
      // pdv_create_manual_order — insert direto em orders/order_items/
      // pdv_movements está fechado no banco. A RPC valida dono, itens,
      // preço, desconto (PIN acima do limite da loja), sessão e grava pedido +
      // itens + movimento numa transação só.
      const { data: rpcRes, error: oe } = await supabase.rpc(
        "pdv_create_manual_order" as any,
        {
          _payload: {
            store_id: storeId,
            session_id: sessionId ?? null,
            subtotal,
            delivery_fee: quotedDeliveryFee,
            delivery_fee_absorbed_by_store: quotedStoreAbsorbedFee,
            pdv_discount: discountAmount,
            total_price: quotedFinalTotal,
            payment_method: paymentMethod,
            neighborhood: resolvedAddress.neighborhood || neighborhood,
            address_details: resolvedAddress.normalized_address || address,
            delivery_cep: resolvedAddress.cep || cepDigits,
            delivery_city: resolvedAddress.city || city.trim(),
            delivery_state: resolvedAddress.state || state.trim().toUpperCase(),
            client_lat: Number(resolvedAddress.lat),
            client_lng: Number(resolvedAddress.lng),
            needs_change: needsChange,
            change_for: changeValue,
            delivery_pin: pin,
            manager_pin: managerPin,
            discount_reason_category:
              discountReasonPayload(effectiveReason).category,
            discount_reason_text: discountReasonPayload(effectiveReason).text,
            operator_id: operatorId ?? null,
            operator_name: operatorName ?? null,
            metadata: {
              manual_customer: { name: name.trim(), phone: phone.trim() || null, pin },
              delivery_quote: {
                policy_version: deliveryQuote?.policy_version || 1,
                distance_km: Number(deliveryQuote?.distance?.km || 0),
                distance_source: deliveryQuote?.distance?.source || "haversine",
                max_delivery_km: deliveryQuote?.distance?.max_km ?? null,
                destination_precision: resolvedAddress?.precision || "cep",
                store_delivery_base: Number(quotePricing?.store_delivery_base || 0),
                platform_fee_customer: Number(quotePricing?.platform_fee_customer || 0),
                platform_fee_store_absorbed: quotedStoreAbsorbedFee,
                delivery_fee: quotedDeliveryFee,
                vip_override_applied: quotePricing?.vip_override_applied ?? null,
                split_mode: quotePricing?.split_mode ?? null,
                plan_type: quotePricing?.plan_type ?? null,
              },
            },
            items: cart.map((item) => {
              const split = splitCartItemId(item);
              return {
                product_id: split.productId,
                quantity: item.quantity,
                unit_price: item.price,
                addons: item.addons && item.addons.length > 0 ? item.addons : null,
                observations: item.observations || null,
                metadata: split.metadata,
              };
            }),
          },
        } as any,
      );
      if (oe) {
        const stockReason = /O produto .* está esgotado\./.exec(oe.message || "")?.[0];
        throw new Error(stockReason || oe.message || "Não foi possível criar o pedido manual.");
      }
      const order = { id: (rpcRes as any)?.order_id as string };
      if (sessionId) {
        queryClient.invalidateQueries({ queryKey: ["pdv-movements", sessionId] });
      }

      queryClient.invalidateQueries({ queryKey: ["store-orders", storeId] });

      // Impressão térmica — best-effort
      try {
        printThermalReceipt(
          {
            id: order.id,
            created_at: new Date().toISOString(),
            subtotal,
            delivery_fee: quotedDeliveryFee,
            total_price: finalTotal,
            payment_method: paymentMethod,
            neighborhood: resolvedAddress.neighborhood || neighborhood,
            address_details: resolvedAddress.normalized_address || address,
            delivery_cep: resolvedAddress.cep || cepDigits,
            delivery_city: resolvedAddress.city || city.trim(),
            delivery_state: resolvedAddress.state || state.trim().toUpperCase(),
            delivery_pin: pin,
            delivery_mode: "delivery",
            delivery_address: {
              street: street.trim(),
              number: number.trim(),
              complement: complement.trim() || null,
              neighborhood: resolvedAddress.neighborhood || neighborhood,
              city: resolvedAddress.city || city.trim(),
              state: resolvedAddress.state || state.trim().toUpperCase(),
              cep: resolvedAddress.cep || cepDigits,
              reference: reference.trim() || null,
            },
            needs_change: needsChange,
            change_for: changeValue,
            order_items: cart.map((item) => ({
              quantity: item.quantity,
              unit_price: item.price,
              products: { name: item.name },
              addons: item.addons && item.addons.length > 0 ? item.addons : null,
              observations: item.observations || null,
              metadata: item.metadata || null,
              printer_target: item.printer_target ?? null,
            })),
          } as any,
          storeName || "Loja",
          name.trim() || "Cliente",
          phone.trim() || null,
          {
            copies: (storeSettings as any)?.print_copies === 1 ? 1 : 2,
            paperWidth: (storeSettings as any)?.print_paper_width === 58 ? 58 : 80,
          },
        );
      } catch (e) {
        console.warn("Erro ao imprimir:", e);
      }

      toast.success(`Pedido manual criado! PIN: ${pin}`);
      onSuccess();
      onClose();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao criar pedido manual."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={fullscreen ? (wizardSteps ? "flex h-[100dvh] w-[100vw] max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 p-0" : "h-[100dvh] w-[100vw] max-w-none rounded-none border-0 overflow-y-auto p-0") : "max-w-2xl max-h-[90vh] overflow-y-auto"}>
        <div className={fullscreen ? (wizardSteps ? "mx-auto w-full max-w-2xl flex-1 overflow-y-auto px-4 py-4" : "mx-auto w-full max-w-2xl px-4 py-4") : undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Truck className="h-5 w-5 text-primary" />
            {wizardSteps ? "Pedido manual" : "Pedido Delivery Manual"}
          </DialogTitle>
          {wizardSteps && (
            <p className="text-xs text-muted-foreground">Para pedidos que chegam pelo WhatsApp ou telefone</p>
          )}
        </DialogHeader>

        {cart.length === 0 ? (
          <div className="py-6 space-y-4">
            {/* Stepper */}
            <div className="flex items-center justify-center gap-2 text-xs font-semibold">
              <span className="flex items-center gap-1 text-primary">
                <span className="h-6 w-6 rounded-full bg-primary text-primary-foreground flex items-center justify-center">1</span>
                Selecionar itens
              </span>
              <span className="h-px w-8 bg-border" />
              <span className="flex items-center gap-1 text-muted-foreground">
                <span className="h-6 w-6 rounded-full bg-muted text-muted-foreground flex items-center justify-center">2</span>
                Dados do cliente
              </span>
            </div>
            <div className="rounded-xl border-2 border-dashed border-primary/40 bg-primary/5 p-5 text-center space-y-3">
              <ShoppingCart className="h-10 w-10 text-primary mx-auto" />
              <div>
                <p className="text-sm font-bold text-foreground">Passo 1 · Adicione os produtos</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Feche este aviso, toque nos produtos que o cliente pediu e depois volte aqui para preencher nome, endereço e PIN.
                </p>
              </div>
              <Button onClick={onClose} className="w-full">
                Selecionar itens no PDV
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Stepper */}
            {wizardSteps ? (
              <div className="pt-4">{wizardStepper}</div>
            ) : (
              <div className="flex items-center justify-center gap-2 text-xs font-semibold">
                <span className="flex items-center gap-1 text-success">
                  <CheckCircle2 className="h-4 w-4" />
                  {cart.length} {cart.length === 1 ? "item" : "itens"}
                </span>
                <span className="h-px w-8 bg-border" />
                <span className="flex items-center gap-1 text-primary">
                  <span className="h-6 w-6 rounded-full bg-primary text-primary-foreground flex items-center justify-center">2</span>
                  Dados do cliente
                </span>
              </div>
            )}
          </div>
        )}
        {cart.length > 0 && (
          <div className="space-y-5">
            {wizardSteps && wizardStep === 2 && (
              <div className="pt-4">
                <h2 className="text-base font-black text-foreground">2. Quem vai receber?</h2>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  Só o nome é obrigatório. O WhatsApp ajuda se precisar falar com o cliente.
                </p>
              </div>
            )}
            {/* Cliente */}
            {(!wizardSteps || wizardStep === 2) && (
            <section className="space-y-3">
              <h3 className="text-sm font-bold flex items-center gap-2">
                <User className="h-4 w-4" /> Dados do cliente
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label>{wizardSteps ? "Nome de quem vai receber *" : "Nome *"}</Label>
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Dona Maria" />
                </div>
                <div>
                  <Label className="flex items-center gap-1"><Phone className="h-3 w-3" /> WhatsApp</Label>
                  <Input
                    value={phone}
                    onChange={(e) => setPhone(formatPhoneBR(e.target.value))}
                    placeholder="(14) 99999-9999"
                    inputMode="tel"
                    maxLength={16}
                  />
                </div>
                <div>
                  <Label className="flex items-center gap-1"><Lock className="h-3 w-3" /> {wizardSteps ? "Código de entrega (PIN) *" : "PIN do cliente *"}</Label>
                  <div className="flex gap-2">
                    <Input
                      value={pin}
                      onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                      maxLength={4}
                      className="font-mono text-center text-lg tracking-widest"
                    />
                    <Button type="button" variant="outline" size="sm" onClick={() => setPin(genPin())}>
                      {wizardSteps ? "Gerar outro" : "Gerar"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    {wizardSteps
                      ? "Passe esse código para o cliente. Na hora da entrega, o motoboy pede o código para confirmar que entregou para a pessoa certa."
                      : "Informe este PIN ao cliente — o motoboy vai confirmar na entrega."}
                  </p>
                </div>
              </div>
            </section>
            )}

            {wizardSteps && wizardStep === 3 && (
              <div>
                <h2 className="text-base font-black text-foreground">3. Entrega e pagamento</h2>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  Confira a taxa, escolha como o cliente vai pagar na entrega e crie o pedido. Ele entra direto em “Preparando”, igual aos pedidos do site.
                </p>
              </div>
            )}
            {/* Endereço + Pagamento + Resumo (passo 3 no wizard) */}
            {(!wizardSteps || wizardStep === 3) && (
            <>
            <section className="space-y-3">
              <h3 className="text-sm font-bold flex items-center gap-2">
                <MapPin className="h-4 w-4" /> Endereço de entrega
              </h3>
              {wizardSteps && (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Comece pelo CEP: a rua, o bairro e a cidade preenchem sozinhos. A taxa de entrega é calculada automaticamente com o endereço.
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-1">
                  <Label>{wizardSteps ? "CEP" : <>CEP <span className="text-muted-foreground text-xs">(opcional)</span></>}</Label>
                  <div className="flex gap-2">
                    <Input
                      value={cep}
                      onChange={(e) => handleCepChange(e.target.value)}
                      placeholder="00000-000"
                      maxLength={9}
                    />
                    <Button type="button" variant="outline" size="icon" onClick={() => handleCepLookup()} disabled={loadingCep}>
                      {loadingCep ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                    </Button>
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <Label>Rua *</Label>
                  <Input value={street} onChange={(e) => setStreet(e.target.value)} />
                </div>
                <div>
                  <Label>Número *</Label>
                  <Input value={number} onChange={(e) => setNumber(e.target.value)} />
                </div>
                <div className="sm:col-span-2">
                  <Label>Bairro</Label>
                  <Input value={neighborhood} onChange={(e) => setNeighborhood(e.target.value)} />
                </div>
                <div className="sm:col-span-1">
                  <Label>Complemento</Label>
                  <Input value={complement} onChange={(e) => setComplement(e.target.value)} />
                </div>
                <div className="sm:col-span-2">
                  <Label>Ponto de referência</Label>
                  <Input value={reference} onChange={(e) => setReference(e.target.value)} />
                </div>
              </div>

              <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Taxa de entrega calculada</span>
                  <span className="font-bold">
                    {calcFee ? <Loader2 className="h-4 w-4 animate-spin inline" /> : fee !== null ? formatBRL(fee) : "—"}
                  </span>
                </div>
                {feeBreakdown && (
                  <p className="text-xs text-muted-foreground mt-1">{feeBreakdown}</p>
                )}
                {quoteError && (
                  <p className="text-xs font-semibold text-foreground mt-1">{quoteError}</p>
                )}
                {quoteGuidance && (
                  <p className="text-xs text-muted-foreground mt-1">{quoteGuidance}</p>
                )}
                <p className="mt-2 text-xs text-muted-foreground">A taxa é calculada pelo sistema com o endereço do cliente e não pode ser alterada neste pedido.</p>
              </div>
            </section>

            {/* Pagamento */}
            <section className="space-y-3">
              <h3 className="text-sm font-bold">{wizardSteps ? "Como o cliente vai pagar na entrega?" : "Pagamento na entrega"}</h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  { id: "dinheiro", label: "Dinheiro" },
                  { id: "cartao_credito", label: "Crédito" },
                  { id: "cartao_debito", label: "Débito" },
                  { id: "pix_machine", label: "PIX maquininha" },
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setPaymentMethod(m.id)}
                    className={`rounded-lg border px-3 py-2 text-sm font-semibold transition ${
                      paymentMethod === m.id
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-card border-border hover:bg-muted"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              {paymentMethod === "dinheiro" && (
                <div>
                  <Label>Troco (opcional)</Label>
                  <Input
                    value={changeFor}
                    onChange={(e) => setChangeFor(e.target.value)}
                    placeholder="Ex.: 50,00"
                    inputMode="decimal"
                  />
                </div>
              )}
            </section>

            {discountAmount > 0 && (
              <section className="rounded-xl border border-border bg-card p-3">
                <PdvReasonPicker value={effectiveReason} onChange={setReasonLocal} />
              </section>
            )}

            {/* Resumo */}
            <section className="rounded-xl border border-border bg-card p-3 space-y-1 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Subtotal ({cart.length} {cart.length === 1 ? "item" : "itens"})</span>
                <span>{formatBRL(subtotal)}</span>
              </div>
              {discountAmount > 0 && (
                <div className="flex justify-between text-success">
                  <span>Desconto</span>
                  <span>− {formatBRL(discountAmount)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-muted-foreground">Entrega</span>
                <span>{formatBRL(deliveryFee)}</span>
              </div>
              <div className="flex justify-between font-bold text-base pt-1 border-t border-border">
                <span>Total</span>
                <span>{formatBRL(finalTotal)}</span>
              </div>
            </section>

            {/* Só "pronto" com cotação válida (item 3b): antes a caixa aparecia
                com a taxa falhada e o botão desabilitado. */}
            {wizardSteps && canSave && (
              <div className="rounded-xl border border-success/40 bg-success/5 p-3 text-xs leading-relaxed flex items-start gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-success mt-px" />
                <span><strong>Pronto para criar.</strong> Ao tocar em “Criar pedido”, ele aparece na tela de Pedidos como{" "}
                <strong>Preparando</strong>, a notinha imprime e o motoboy confirma a entrega com o PIN <strong>{pin}</strong>.</span>
              </div>
            )}
            </>
            )}

            {!wizardSteps && (
              <div className="flex gap-2 justify-end pt-2">
                <Button variant="outline" onClick={onClose} disabled={saving}>
                  Cancelar
                </Button>
                <Button onClick={handleConfirm} disabled={!canSave || saving}>
                  {saving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Truck className="h-4 w-4 mr-2" />}
                  Criar pedido manual
                </Button>
              </div>
            )}
          </div>
        )}
        </div>
        {wizardSteps && cart.length > 0 && (
          <div className="border-t border-border bg-background px-4 py-3">
            <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3">
              {wizardStep === 3 ? (
                <Button variant="outline" onClick={() => setWizardStep(2)} disabled={saving}>
                  ← Voltar
                </Button>
              ) : (
                <Button variant="outline" onClick={() => (onBackToItems ? onBackToItems() : onClose())}>
                  ← Voltar
                </Button>
              )}
              <p className="text-right text-xs text-muted-foreground">
                Total até agora
                <span className="block text-base font-black text-foreground">
                  {formatBRL(wizardStep === 3 ? finalTotal : Math.max(0, subtotal - discountAmount))}
                </span>
              </p>
              {wizardStep === 2 ? (
                <Button onClick={() => setWizardStep(3)} disabled={!canWizardContinue}>
                  Continuar →
                </Button>
              ) : (
                <Button onClick={handleConfirm} disabled={!canSave || saving}>
                  {saving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                  ✓ Criar pedido
                </Button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
      {showDiscountGate && (
        <PdvOperatorLoginDialog
          open={showDiscountGate}
          storeId={storeId}
          onClose={() => setShowDiscountGate(false)}
          onLogin={(_mgr, pin) => {
            setShowDiscountGate(false);
            void performConfirm(pin ?? null);
          }}
          requiredRole="gerente"
          title="Autorização do gerente"
          extraContent={
            <PdvReasonPicker value={effectiveReason} onChange={setReasonLocal} />
          }
          confirmBlocked={!isDiscountReasonValid(effectiveReason)}
        />
      )}
    </Dialog>
  );
}

export default PdvDeliveryManualDialog;