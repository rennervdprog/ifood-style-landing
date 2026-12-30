import { useState, useEffect, useRef } from "react";
import {
  Check,
  ArrowRight,
  MessageCircle,
  Smartphone,
  QrCode,
  Bell,
  Shield,
  ChevronDown,
  CreditCard,
  BarChart3,
  Truck,
  Package,
  Globe,
  Info,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { useNavigate } from "react-router-dom";
import { PLANS, PLANS_ORDER, type PlanInfo } from "@/lib/plansInfo";
import PlansComparisonTable from "@/components/PlansComparisonTable";
import { formatBRL } from "@/lib/utils";

/* ─── animated counter hook ─── */
function useCountUp(end: number, duration = 2000, start = false) {
  const [val, setVal] = useState(0);
  useEffect(() => {
    if (!start) return;
    let startTime: number;
    const step = (ts: number) => {
      if (!startTime) startTime = ts;
      const p = Math.min((ts - startTime) / duration, 1);
      setVal(Math.floor(p * end));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, [end, duration, start]);
  return val;
}

/* ─── intersection observer hook ─── */
function useInView(threshold = 0.3) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(([e]) => { if (e.isIntersecting) setVisible(true); }, { threshold });
    obs.observe(el);
    return () => obs.disconnect();
  }, [threshold]);
  return { ref, visible };
}

/* ─── plan data centralizado em src/lib/plansInfo.ts ─── */
const plans: PlanInfo[] = PLANS_ORDER.map((id) => PLANS[id]);

/* Tradução do jargão dos bullets de plansInfo na 1ª aparição nesta página. */
const FEATURE_GLOSS: Record<string, string> = {
  "PDV completo (vendas, sangria, fechamento)":
    "PDV completo (vendas, sangria — tirada de dinheiro do caixa, com registro — e fechamento)",
  "Pix manual e cartão manual — sem conciliação automática":
    "Pix manual e cartão manual — sem conciliação automática (o sistema não confere sozinho se caiu; você confere na maquininha ou no seu Pix)",
  "Cupom não fiscal (sem nota fiscal nem NFC-e)":
    "Cupom não fiscal (sem nota fiscal nem NFC-e, a nota fiscal eletrônica do varejo)",
  "Sem vitrine pública, sem delivery":
    "Sem vitrine pública (página pública da loja), sem delivery",
};

// Plano Essencial em breve (estratégia PDV primeiro, 14/12/2026).
const WAITLIST_WHATSAPP_URL =
  "https://wa.me/5522992796291?text=" +
  encodeURIComponent("Olá! Quero entrar na lista de espera do plano Essencial (delivery) do ItaSuper. Me avisa quando liberar?");

const painPoints = [
  { emoji: "📸", pain: "Manda foto do cardápio pelo WhatsApp", solution: "Link profissional com fotos e preços atualizados" },
  { emoji: "📝", pain: "Anota pedido na mão e erra", solution: "Pedidos organizados e detalhados automaticamente" },
  { emoji: "💸", pain: "Confere comprovantes e pedidos manualmente", solution: "Pagamentos e pedidos organizados no painel" },
  { emoji: "🔇", pain: "Perde pedido porque não ouviu a mensagem", solution: "Alerta sonoro + aviso no celular" },
];

const features = [
  { icon: Package, title: "Gestão de pedidos", desc: "Cupom não fiscal do pedido e mensagem de atualização pro WhatsApp (abre o WhatsApp para envio manual). Não emitimos nota fiscal." },
  { icon: BarChart3, title: "Finanças e Relatórios", desc: "Tudo 100% detalhado: saiba qual produto mais vende, qual dia vendeu mais e tenha relatórios de todos os dias." },
  { icon: Truck, title: "Aviso pro seu motoboy", desc: "Ao marcar o pedido como pronto, um alerta sonoro avisa o motoboy da sua loja no aplicativo dele." },
  { icon: CreditCard, title: "Pagamentos claros", desc: "Pix Direto (o Pix que vai direto pra chave da loja) com comprovante, cartão ou dinheiro na hora de pagar, conforme a operação da loja." },
  { icon: Smartphone, title: "Cardápio no Celular", desc: "Link profissional com fotos em HD. O cliente abre e já pede, sem baixar nenhum app." },
  { icon: QrCode, title: "QR Code Exclusivo", desc: "O cliente aponta a câmera para o QR Code e faz o pedido digital sozinho." },
  { icon: Bell, title: "Alerta Instantâneo", desc: "Aviso no celular e alerta sonoro para você nunca perder um pedido novo." },
  { icon: Globe, title: "Disponível por cidade", desc: "Confira as cidades e lojas disponíveis na plataforma antes de começar a operar." },
];

const steps = [
  { step: "01", title: "Cadastre sua loja", desc: "Preencha os dados básicos e escolha o PDV ItaSuper." },
  { step: "02", title: "Use 7 dias grátis", desc: "Teste o caixa completo, sem cadastrar cartão." },
  { step: "03", title: "Configure com a gente", desc: "A gente ajuda a cadastrar produtos, operadores (quem usa o caixa, cada um com sua senha) e formas de pagamento." },
  { step: "04", title: "Venda no caixa", desc: "Registre vendas, sangrias (tirada de dinheiro do caixa, com registro) e fechamento com tudo organizado." },
];

const faqs = [
  { q: "Como funciona o teste grátis do PDV?", a: "Você cria a conta e usa o PDV completo por 7 dias, sem cadastrar cartão. A gente avisa no painel quando estiver acabando. No fim dos 7 dias, você escolhe: assina por Pix por R$ 120/mês e continua de onde parou, ou para por aí — sem dever nada e sem multa. Seus dados ficam guardados." },
  { q: "Preciso baixar algum aplicativo?", a: "Não. O PDV abre no navegador do celular ou computador, sem instalar nada." },
  { q: "Como funciona o Pix?", a: "O cliente paga 100% à loja. No Pix Direto (o Pix que vai direto pra chave da loja), o valor cai na chave da loja, sem taxa e sem divisão automática, com envio de comprovante conforme a configuração. O acerto da taxa por entrega do Essencial é separado — está explicado na seção sobre essa taxa, nesta página." },
  { q: "No PDV, o Pix e o cartão são automáticos? Emite nota fiscal?", a: "Não. No balcão é Pix manual e cartão manual: o cliente paga no Pix ou na maquininha da loja, você confere o recebimento lá e o PDV só registra a venda — sem gerar QR Code de Pix e sem conciliação automática (o sistema não confere sozinho se caiu). O cupom é não fiscal: o ItaSuper não emite nota fiscal nem NFC-e (a nota fiscal eletrônica do varejo)." },
  { q: "Posso trocar de plano depois?", a: "Hoje, o plano disponível para novas lojas é o PDV ItaSuper. O Essencial (delivery) está em breve, com lista de espera; quando ele liberar, as condições de migração serão apresentadas antes de qualquer mudança. Quem já usa o Essencial não é afetado." },
  { q: "O plano Essencial cobra alguma comissão?", a: "Quando liberar, o Essencial terá preço de referência de R$ 89,90/mês, sem comissão sobre pedidos, mais a taxa por entrega explicada na seção sobre essa taxa, nesta página. Ele ficará grátis enquanto as vendas de 60 dias da loja estiverem abaixo de R$ 5.000; para virar pago, haverá aviso de 30 dias e aceite da loja. Hoje ele está em breve, só com lista de espera." },
  { q: "Como funciona a taxa por entrega do Essencial?", a: "Ela vale só para o Essencial, que está em breve — o PDV ItaSuper não tem taxa por venda nem por entrega. A explicação completa, com exemplo numérico, está na seção sobre essa taxa, logo acima destas perguntas." },
  { q: "Precisa de internet pra vender no PDV?", a: "Sim. O PDV abre no navegador e precisa de internet pra vender (Wi-Fi ou dados do celular)." },
  { q: "Tem suporte?", a: "Tem, pelo WhatsApp, falando com gente, em horário comercial." },
  { q: "O ItaSuper traz clientes novos ou motoboy?", a: "Não. O ItaSuper organiza a operação e os clientes da sua loja; ele não promete trazer cliente novo. A entrega também é sempre própria da loja: você contrata e paga o seu motoboy." },
];

/* ─── comparison table data ─── */

 export default function PlanosPage() {
   const navigate = useNavigate();
   const [openFaq, setOpenFaq] = useState<number | null>(null);
   const statsRef = useInView(0.3);

  const handleCTA = () => navigate("/cadastro-lojista");
  const handleLogin = () => navigate("/auth");
  const handleWhatsApp = () =>
    window.open("https://wa.me/5522992796291?text=Olá! Tenho interesse em cadastrar minha loja na plataforma.", "_blank");

  useEffect(() => {
    document.title = "Planos e Preços — ItaSuper";
    const setMeta = (name: string, content: string, attr: "name" | "property" = "name") => {
      let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${name}"]`);
      if (!el) { el = document.createElement("meta"); el.setAttribute(attr, name); document.head.appendChild(el); }
      el.setAttribute("content", content);
    };
    const desc = "Planos do ItaSuper: PDV ItaSuper com 7 dias grátis sem cartão, depois R$ 120/mês fixos, sem taxa por venda. Plano Essencial (delivery) em breve — entre na lista de espera.";
    setMeta("description", desc);
    setMeta("og:title", "Planos e Preços — ItaSuper", "property");
    setMeta("og:description", desc, "property");
    setMeta("og:url", "https://www.itasuper.com.br/planos", "property");
    let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) { canonical = document.createElement("link"); canonical.rel = "canonical"; document.head.appendChild(canonical); }
    canonical.href = "https://www.itasuper.com.br/planos";

    const SCRIPT_ID = "faq-jsonld-planos";
    let s = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
    if (!s) {
      s = document.createElement("script");
      s.type = "application/ld+json";
      s.id = SCRIPT_ID;
      document.head.appendChild(s);
    }
    s.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: faqs.map((f) => ({
        "@type": "Question",
        name: f.q,
        acceptedAnswer: { "@type": "Answer", text: f.a },
      })),
    });
  }, []);

  return (
    <div className="min-h-screen bg-background overflow-x-hidden">
      {/* ══════ HERO ══════ */}
      <section className="relative py-20 md:py-28 px-4 overflow-hidden">
        {/* bg decorations */}
        <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-background to-accent/20 pointer-events-none" />
        <div className="absolute -top-40 -right-40 w-[500px] h-[500px] rounded-full bg-primary/5 blur-3xl pointer-events-none" />
        <div className="absolute -bottom-40 -left-40 w-[400px] h-[400px] rounded-full bg-accent/30 blur-3xl pointer-events-none" />

        <div className="relative mx-auto max-w-5xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full bg-primary/10 px-4 py-2 text-sm font-semibold text-primary mb-8 animate-fade-in">
            <Smartphone className="h-4 w-4" />
            PDV ItaSuper disponível agora · Essencial (delivery) em breve
          </div>

          <h1 className="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-foreground leading-[1.1] mb-6 animate-fade-in">
            Um plano pra vender hoje.
            <span className="block text-primary mt-2">Outro, em breve.</span>
            <span className="block text-xl sm:text-2xl lg:text-3xl mt-4 text-muted-foreground font-bold">O PDV ItaSuper — frente de caixa completa: registra a venda no balcão e organiza o fechamento do caixa da sua loja física.</span>
          </h1>

          <p className="text-lg md:text-xl text-muted-foreground max-w-2xl mx-auto mb-10 animate-fade-in leading-relaxed">
            <strong className="text-foreground">7 dias grátis, sem cartão pra começar.</strong> Depois, R$ 120/mês fixos, sem taxa por venda.
            <span className="block mt-2">O Essencial (delivery) está em breve, com lista de espera — ele aparece depois do PDV, mais abaixo nesta página.</span>
          </p>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-4 animate-fade-in">
            <Button size="lg" onClick={handleCTA} className="text-base px-8 py-6 rounded-2xl shadow-lg shadow-primary/20 hover:shadow-xl hover:shadow-primary/30 transition-all">
              Começar teste grátis — 7 dias <ArrowRight className="ml-2 h-5 w-5" />
            </Button>
            <Button size="lg" variant="outline" onClick={handleWhatsApp} className="text-base px-8 py-6 rounded-2xl">
              <MessageCircle className="mr-2 h-5 w-5" /> Tirar dúvidas
            </Button>
          </div>

          <div className="mx-auto mt-6 max-w-xl rounded-2xl border border-border bg-card p-4 text-left text-sm leading-relaxed text-muted-foreground animate-fade-in">
            <p><strong className="text-foreground">Cupom não fiscal</strong> — o ItaSuper não emite nota fiscal nem NFC-e (a nota fiscal eletrônica do varejo). Você recebe na sua maquininha ou no seu Pix, direto.</p>
            <p className="mt-2"><strong className="text-foreground">Precisa de internet pra vender</strong> (Wi-Fi ou dados do celular).</p>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm text-muted-foreground animate-fade-in">
            <span>Planos transparentes, custos apresentados antes da contratação</span>
            <span aria-hidden="true">·</span>
            <button type="button" onClick={handleLogin} className="font-bold text-primary underline underline-offset-4 hover:text-primary/80">Já tenho uma conta — entrar</button>
          </div>
        </div>
      </section>

      {/* ══════ HOW IT WORKS ══════ */}
      <section className="py-20 px-4">
        <div className="mx-auto max-w-5xl">
          <h2 className="text-3xl font-bold text-center text-foreground mb-4">
            Funciona em 4 passos simples
          </h2>
          <p className="text-center text-muted-foreground mb-14 max-w-xl mx-auto">
            Do cadastro aos 7 dias grátis do PDV, sem cadastrar cartão.
          </p>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-8">
            {steps.map((s, i) => (
              <div key={s.step} className="relative text-center group">
                {i < 3 && (
                  <div className="hidden lg:block absolute top-6 left-[60%] w-[80%] h-px bg-border" />
                )}
                <div className="relative mx-auto w-14 h-14 rounded-2xl bg-gradient-to-br from-primary to-orange-600 text-primary-foreground flex items-center justify-center text-lg font-bold mb-4 shadow-lg shadow-primary/20 group-hover:scale-110 transition-transform">
                  {s.step}
                </div>
                <h3 className="font-bold text-foreground mb-1">{s.title}</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">{s.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ══════ STATS ══════ */}
      <section ref={statsRef.ref} className="py-14 border-y border-border">
        <div className="mx-auto max-w-4xl grid grid-cols-2 md:grid-cols-4 gap-8 text-center px-4">
          {[
            { value: "1", label: "Plano disponível agora" },
            { value: "7 dias", label: "Grátis no PDV ItaSuper" },
            { value: "R$ 120", label: "Por mês fixos no PDV ItaSuper, sem taxa por venda" },
            { value: "WhatsApp", label: "Suporte em horário comercial" },
          ].map((s) => (
            <div key={s.label}>
              <p className="text-3xl md:text-4xl font-extrabold text-primary">{s.value}</p>
              <p className="text-sm text-muted-foreground mt-1">{s.label}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ══════ PLANS ══════ */}
      <section className="py-20 px-4" id="planos">
        <div className="mx-auto max-w-6xl">
          <h2 className="text-3xl md:text-4xl font-bold text-center text-foreground mb-4">
            Um plano pra vender hoje. Outro, em breve.
          </h2>
          <p className="text-center text-muted-foreground mb-14 max-w-2xl mx-auto">
            O PDV ItaSuper está disponível agora e vem primeiro. O Essencial (delivery) está em breve, menor, ao lado — entre na lista de espera e acompanhe todos os custos antes da contratação.
          </p>

          <div className="mx-auto grid max-w-5xl gap-6 md:grid-cols-5 items-start">
             {plans.map((plan) => {
               const Icon = plan.icon;
               const trialNote = plan.id === "pdv_only"
                 ? "7 dias grátis, depois R$ 120/mês — sem cartão pra começar."
                 : null;
               const isEssential = plan.id === "fixed";
               const isHighlighted = !isEssential;
               const planBadge = isEssential ? "Em breve — lista de espera" : "Disponível agora";
 
               return (
                 <Card
                   key={plan.id}
                   className={`relative flex flex-col rounded-3xl transition-all hover:shadow-xl ${
                     isHighlighted
                       ? "border-2 border-primary shadow-lg shadow-primary/10 ring-2 ring-primary/10 md:col-span-3"
                       : "border-border bg-muted/30 md:col-span-2"
                   }`}
                 >
                  {planBadge && (
                    <div className={`absolute -top-3.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full px-5 py-1.5 text-xs font-bold shadow-md transition-colors ${isEssential ? "bg-neutral-900 text-white" : "bg-primary text-primary-foreground"}`}>
                      {planBadge}
                    </div>
                  )}

                  <CardContent className={`flex flex-col flex-1 ${isEssential ? "p-5 pt-7" : "p-6 pt-8"}`}>
                    {/* Header */}
                    <div className={`${isEssential ? "w-10 h-10" : "w-12 h-12"} rounded-2xl ${plan.accentBg} flex items-center justify-center mb-4`}>
                      <Icon className={`${isEssential ? "h-5 w-5" : "h-6 w-6"} ${plan.accent}`} />
                    </div>
                    <h3 className={`${isEssential ? "text-lg" : "text-xl"} font-bold text-foreground`}>{plan.name}</h3>
                    <p className="text-xs text-muted-foreground mt-1 mb-4">{plan.tagline}</p>

                    {/* Price */}
                    <div className="mb-3">
                      <span className={`${isEssential ? "text-2xl" : "text-4xl"} font-extrabold text-foreground`}>
                        R$ {plan.monthlyFee.toFixed(2).replace(".", ",")}
                      </span>
                      <span className="text-muted-foreground text-sm">/mês</span>
                      {isEssential && (
                        <p className="mt-1 text-xs text-muted-foreground">Preço de referência, pra quando liberar — hoje é só lista de espera.</p>
                      )}
                    </div>

                    {trialNote && (
                      <div className="mb-3 rounded-xl bg-neutral-900 px-3 py-2.5">
                        <p className="text-xs font-extrabold text-white leading-tight">
                          {trialNote}
                        </p>
                      </div>
                    )}

                    {/* Quick costs panel — PDV é só caixa: sem comissão,
                        Pix ou entrega de pedido online no card dele. */}
                    <div className="rounded-xl border border-border bg-muted/30 p-3 mb-4 space-y-1.5">
                      {plan.id === "pdv_only" ? (
                        <>
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-muted-foreground">Taxa por venda</span>
                            <span className="font-bold text-foreground">Nenhuma</span>
                          </div>
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-muted-foreground">Mensalidade</span>
                            <span className="font-bold text-foreground">R$ 120 fixos após os 7 dias grátis</span>
                          </div>
                        </>
                      ) : (
                        <>
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">Comissão por pedido</span>
                        <span className="font-bold text-foreground">{plan.commissionRate === 0 ? "Grátis" : `${plan.commissionRate}%`}</span>
                      </div>
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">Entrega da plataforma</span>
                        <Popover>
                          <PopoverTrigger asChild>
                            <button type="button" className="font-bold text-foreground inline-flex items-center gap-1 underline decoration-dotted underline-offset-2">
                              {plan.deliveryFee > 0 ? `+ ${formatBRL(plan.deliveryFee)}` : "Não cobra"}
                              <Info className="h-3 w-3 text-muted-foreground" />
                            </button>
                          </PopoverTrigger>
                          <PopoverContent side="top" align="end" className="w-72 text-xs space-y-2">
                            {plan.deliveryFee > 0 ? (
                              <>
                                <p className="font-bold text-foreground">Taxa por entrega do Essencial</p>
                                <p className="text-muted-foreground leading-relaxed">Quem paga, como acumula e quando é cobrada: explicado uma única vez na <a href="#taxa-entrega" className="font-bold text-primary underline underline-offset-2">seção sobre essa taxa</a>, mais abaixo nesta página.</p>
                              </>
                            ) : (
                              <p className="text-muted-foreground leading-relaxed">Este plano não adiciona taxa da plataforma à entrega. A loja recebe integralmente a taxa de entrega que definir.</p>
                            )}
                          </PopoverContent>
                        </Popover>
                      </div>
                      <p className="text-xs text-muted-foreground leading-snug pt-1">
                        A taxa por entrega está explicada uma única vez, na <a href="#taxa-entrega" className="font-bold text-primary underline underline-offset-2">seção sobre essa taxa</a>, mais abaixo.
                      </p>
                        </>
                      )}
                    </div>

                    <p className="text-xs text-muted-foreground mb-3 leading-relaxed italic">
                      {plan.forWho}.
                    </p>

                    {/* Exemplo prático */}
                    <div className="rounded-lg bg-primary/5 border border-primary/15 p-2.5 mb-4">
                      <p className="text-[11px] text-foreground leading-relaxed">
                        {plan.id === "pdv_only" ? plan.example(50) : <><strong>Exemplo:</strong> {plan.example(50)}.</>}
                      </p>
                    </div>

                    {/* Features */}
                    <ul className="space-y-2.5 flex-1 mb-4">
                      {plan.features.map((f) => (
                        <li key={f} className="flex items-start gap-2 text-sm text-foreground">
                          <Check className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                          {FEATURE_GLOSS[f] ?? f}
                        </li>
                      ))}
                    </ul>

                    {!isEssential && (
                      <div className="mb-4 space-y-1.5 rounded-xl border border-border p-3 text-sm leading-relaxed text-muted-foreground">
                        <p><strong className="text-foreground">Cupom não fiscal</strong> — sem nota fiscal nem NFC-e.</p>
                        <p><strong className="text-foreground">Precisa de internet pra vender</strong> (Wi-Fi ou dados do celular).</p>
                        <p>Você recebe na sua maquininha ou no seu Pix — o PDV registra a forma de pagamento e fecha o caixa.</p>
                      </div>
                    )}

                     {isEssential ? (
                       <>
                         <Button
                           onClick={() => window.open(WAITLIST_WHATSAPP_URL, "_blank")}
                           className="w-full rounded-2xl py-5 text-base font-semibold"
                           variant="outline"
                         >
                           <MessageCircle className="mr-2 h-4 w-4" /> Entrar na lista de espera
                         </Button>
                         <p className="mt-3 text-center text-xs text-muted-foreground">
                           Quem já usa o Essencial não é afetado.
                         </p>
                       </>
                     ) : (
                       <Button
                         onClick={handleCTA}
                         className="w-full rounded-2xl py-5 text-base font-semibold shadow-lg shadow-primary/20"
                         variant="default"
                       >
                         <>
                           Começar teste grátis — 7 dias
                           <ArrowRight className="ml-2 h-4 w-4" />
                         </>
                       </Button>
                     )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      </section>

      {/* ══════ COMPARISON TABLE ══════ */}
      <section className="py-16 px-4 bg-muted/20">
        <div className="mx-auto max-w-4xl">
          <h2 className="text-2xl font-bold text-center text-foreground mb-3">
            Compare lado a lado
          </h2>
          <p className="text-center text-muted-foreground text-sm mb-10 max-w-xl mx-auto">
            Veja exatamente o que cada plano cobra e o que está incluso. Sem letras pequenas.
          </p>
          <PlansComparisonTable publicPreview />
        </div>
      </section>

      {/* ══════ PAIN POINTS ══════ */}
      <section className="py-12 px-4 border-y border-border bg-muted/30">
        <div className="mx-auto max-w-5xl">
          <h2 className="text-xl md:text-2xl font-bold text-center text-foreground mb-4">
            Problemas que o Essencial vai organizar
          </h2>
          <p className="text-center text-muted-foreground mb-10 max-w-xl mx-auto">
            O Essencial (delivery) está em breve. Hoje, o PDV ItaSuper organiza o caixa da loja física.
          </p>
          <div className="grid sm:grid-cols-2 gap-4">
            {painPoints.map((item) => (
              <div key={item.pain} className="group flex gap-4 items-start rounded-2xl border border-border bg-card p-5 hover:shadow-md transition-shadow">
                <span className="text-3xl flex-shrink-0">{item.emoji}</span>
                <div>
                  <p className="text-sm text-muted-foreground line-through mb-1">{item.pain}</p>
                  <p className="text-sm font-semibold text-primary">{item.solution}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ══════ FEATURES GRID ══════ */}
      <section className="py-12 px-4 bg-muted/20">
        <div className="mx-auto max-w-5xl">
          <h2 className="text-xl md:text-2xl font-bold text-center text-foreground mb-4">
            O que vem com o Essencial (em breve)
          </h2>
          <p className="text-center text-muted-foreground mb-10 max-w-xl mx-auto">
            Recursos de delivery previstos para quando o Essencial liberar. Quem já usa não é afetado.
          </p>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {features.map((f) => (
              <div key={f.title} className="rounded-2xl border border-border bg-card p-5 hover:shadow-md hover:-translate-y-1 transition-all">
                <div className="rounded-xl bg-primary/10 w-11 h-11 flex items-center justify-center mb-4">
                  <f.icon className="h-5 w-5 text-primary" />
                </div>
                <h3 className="font-bold text-foreground mb-1">{f.title}</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ══════ TAXA DE ENTREGA DO ESSENCIAL ══════ */}
      <section id="taxa-entrega" className="py-14 px-4 scroll-mt-20">
        <div className="mx-auto max-w-4xl">
          <h2 className="text-2xl font-bold text-center text-foreground mb-4">
            Como funciona a taxa de R$ 0,99 por entrega do Essencial (em breve)
          </h2>
          <p className="text-center text-muted-foreground mb-10 max-w-2xl mx-auto">
            Ela vale para o Essencial, que está em breve. O PDV ItaSuper não tem taxa por venda nem por entrega: são R$ 120/mês fixos, depois dos 7 dias grátis.
          </p>
          <div className="rounded-3xl border border-border bg-card p-6 md:p-8 space-y-5 text-sm leading-relaxed text-muted-foreground">
            <p>
              <strong className="text-foreground">Quem paga:</strong> por padrão, o cliente. Os R$ 0,99 são somados à taxa de entrega definida pela loja. Se a loja cobra R$ 5 de entrega, o cliente paga R$ 5,99 e os R$ 5 continuam da loja. A loja pode configurar a divisão meio a meio ou absorver esse valor.
            </p>
            <p>
              <strong className="text-foreground">Pagamento do pedido:</strong> o cliente paga 100% à loja. No Pix Direto (o Pix que vai direto pra chave da loja), o valor cai na chave da loja, sem taxa e sem divisão automática; o acerto dessa taxa é separado.
            </p>
            <p>
              <strong className="text-foreground">Acúmulo e cobrança:</strong> esse valor de cada entrega acumula no repasse (a conta do que a loja deve ao ItaSuper por essa taxa). A cobrança é feita por Pix na segunda de manhã quando o saldo passa de R$ 150.
            </p>
            <p>
              <strong className="text-foreground">Bloqueio:</strong> saldo de R$ 500 ou mais, ou mais de 30 dias sem pagar, bloqueia novos pedidos até a regularização.
            </p>
            <div className="rounded-2xl bg-muted/40 p-4">
              <p className="font-bold text-foreground mb-1">Exemplo numérico</p>
              <p>
                Uma loja com 20 entregas por dia, durante 30 dias, faz 600 entregas. Com o cliente pagando essa taxa, são R$ 594 acumulados no mês, cobrados em parcelas semanais conforme o saldo passa de R$ 150.
              </p>
            </div>
            <p>
              A entrega é sempre própria da loja: o ItaSuper não oferece motoboy. E ele organiza os clientes da loja, sem prometer trazer clientes novos.
            </p>
          </div>
        </div>
      </section>

      {/* ══════ FAQ ══════ */}
      <section className="py-20 px-4">
        <div className="mx-auto max-w-3xl">
          <h2 className="text-3xl font-bold text-center text-foreground mb-4">
            Perguntas frequentes
          </h2>
          <p className="text-center text-muted-foreground mb-12">
            Tire suas dúvidas antes de começar.
          </p>
          <div className="space-y-3">
            {faqs.map((faq, i) => (
              <div
                key={i}
                className="rounded-2xl border border-border bg-card overflow-hidden"
              >
                <button
                  onClick={() => setOpenFaq(openFaq === i ? null : i)}
                  className="w-full flex items-center justify-between p-5 text-left"
                >
                  <span className="font-semibold text-foreground text-sm pr-4">{faq.q}</span>
                  <ChevronDown
                    className={`h-5 w-5 text-muted-foreground shrink-0 transition-transform ${
                      openFaq === i ? "rotate-180" : ""
                    }`}
                  />
                </button>
                {openFaq === i && (
                  <div className="px-5 pb-5 text-sm text-muted-foreground leading-relaxed animate-fade-in">
                    {faq.a}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ══════ GUARANTEE ══════ */}
      <section className="py-14 px-4 bg-muted/30 border-y border-border">
        <div className="mx-auto max-w-3xl text-center">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-primary/10 mb-4">
            <Shield className="h-8 w-8 text-primary" />
          </div>
          <h2 className="text-2xl font-bold text-foreground mb-3">
            Comece com clareza.
          </h2>
          <p className="text-muted-foreground max-w-lg mx-auto leading-relaxed">
            Comece pelo PDV ItaSuper e organize o caixa da sua loja hoje. O Essencial (delivery) está em breve — entre na lista de espera para ser avisado. As condições de cancelamento e valores devidos aparecem antes da confirmação.
          </p>
        </div>
      </section>

      {/* ══════ FINAL CTA ══════ */}
      <section className="relative py-20 px-4 overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-background to-accent/20 pointer-events-none" />
        <div className="relative mx-auto max-w-2xl text-center">
          <h2 className="text-3xl md:text-4xl font-bold text-foreground mb-4">
            Seu caixa organizado ainda hoje
          </h2>
          <p className="text-muted-foreground mb-8 leading-relaxed">
            Cadastre sua loja agora e comece a vender no balcão com o PDV. O delivery (Essencial) está em breve.
            <span className="block mt-1 font-semibold text-primary">R$ 120/mês fixos, sem taxa por venda.</span>
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
            <Button size="lg" onClick={handleCTA} className="text-base px-8 py-6 rounded-2xl shadow-lg shadow-primary/20">
              Começar teste grátis — 7 dias <ArrowRight className="ml-2 h-5 w-5" />
            </Button>
            <Button size="lg" variant="outline" onClick={handleWhatsApp} className="text-base px-8 py-6 rounded-2xl">
              <MessageCircle className="mr-2 h-5 w-5" /> Falar no WhatsApp
            </Button>
          </div>
          <p className="mt-6 text-sm leading-relaxed text-muted-foreground">
            Precisa de internet pra vender (Wi-Fi ou dados do celular). Cupom não fiscal, sem nota fiscal nem NFC-e.
          </p>
        </div>
      </section>

      {/* ══════ FOOTER ══════ */}
      <footer className="py-8 text-center text-sm text-muted-foreground border-t border-border px-4">
        <p className="font-semibold text-foreground mb-1">Itasuper</p>
        <p>© {new Date().getFullYear()} — Todos os direitos reservados</p>
        <div className="mt-3 flex items-center justify-center gap-4 text-xs">
          <a href="/termos-de-uso" className="hover:text-primary transition-colors">Termos</a>
          <a href="/politica-de-privacidade" className="hover:text-primary transition-colors">Política</a>
          <a href="/cookies" className="hover:text-primary transition-colors">Cookies</a>
        </div>
      </footer>
    </div>
  );
}
