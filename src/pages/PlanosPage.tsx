import { useState, useEffect, useRef } from "react";
import {
  Check,
  Zap,
  ArrowRight,
  MessageCircle,
  Smartphone,
  QrCode,
  Clock,
  TrendingUp,
  Utensils,
  Bell,
  Shield,
  ChevronDown,
  Users,
  CreditCard,
  BarChart3,
  Gift,
  Truck,
  X,
   BadgePercent,
   Crown,
   Rocket,
   Package,
   Globe,
   Loader2,
   Info,
 } from "lucide-react";
 import { Button } from "@/components/ui/button";
 import { supabase } from "@/integrations/supabase/client";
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

// Plano Essencial em breve (estratégia PDV primeiro, 14/12/2026).
const WAITLIST_WHATSAPP_URL =
  "https://wa.me/5522992796291?text=" +
  encodeURIComponent("Olá! Quero entrar na lista de espera do plano Essencial (delivery) do ItaSuper. Me avisa quando liberar?");

const painPoints = [
  { emoji: "📸", pain: "Manda foto do cardápio pelo WhatsApp", solution: "Link profissional com fotos e preços atualizados" },
  { emoji: "📝", pain: "Anota pedido na mão e erra", solution: "Pedidos organizados e detalhados automaticamente" },
  { emoji: "💸", pain: "Confere comprovantes e pedidos manualmente", solution: "Pagamentos e pedidos organizados no painel" },
  { emoji: "🔇", pain: "Perde pedido porque não ouviu a mensagem", solution: "Alerta sonoro + notificação push no celular" },
];

const features = [
  { icon: Package, title: "Gestão de pedidos", desc: "Cupom não fiscal do pedido e mensagem de atualização pro WhatsApp (abre o WhatsApp para envio manual). Não emitimos nota fiscal." },
  { icon: BarChart3, title: "Finanças e Relatórios", desc: "Tudo 100% detalhado: saiba qual produto mais vende, qual dia vendeu mais e tenha relatórios de todos os dias." },
  { icon: Truck, title: "Motoboy Integrado", desc: "Ao marcar pedido como pronto, um alerta sonoro avisa instantaneamente o motoboy no aplicativo." },
  { icon: CreditCard, title: "Pagamentos claros", desc: "Pix Direto com comprovante, cartão ou dinheiro no checkout, conforme a operação da loja." },
  { icon: Smartphone, title: "Cardápio no Celular", desc: "Link profissional com fotos em HD. O cliente abre e já pede, sem baixar nenhum app." },
  { icon: QrCode, title: "QR Code Exclusivo", desc: "O cliente aponta a câmera para o QR Code e faz o pedido digital sozinho." },
  { icon: Bell, title: "Alerta Instantâneo", desc: "Notificação push e alerta sonoro no celular para você nunca perder um pedido novo." },
  { icon: Globe, title: "Disponível por cidade", desc: "Confira as cidades e lojas disponíveis na plataforma antes de começar a operar." },
];

const steps = [
  { step: "01", title: "Cadastre sua loja", desc: "Preencha os dados básicos e escolha o Somente PDV." },
  { step: "02", title: "Use 7 dias grátis", desc: "Teste o caixa completo, sem cadastrar cartão." },
  { step: "03", title: "Configure com a gente", desc: "A gente ajuda a cadastrar produtos, operadores e formas de pagamento." },
  { step: "04", title: "Venda no caixa", desc: "Registre vendas, sangrias e fechamento com tudo organizado." },
];

const faqs = [
  { q: "Como funciona o teste grátis do PDV?", a: "Você cria a conta e usa o PDV completo por 7 dias, sem cadastrar cartão. A gente avisa no painel quando estiver acabando. No fim dos 7 dias, você escolhe: assina por Pix por R$ 120/mês e continua de onde parou, ou para por aí — sem dever nada e sem multa. Seus dados ficam guardados." },
  { q: "Preciso baixar algum aplicativo?", a: "Não. O PDV abre no navegador do celular ou computador, sem instalar nada." },
  { q: "Como funciona o Pix?", a: "O cliente paga 100% à loja. No Pix Direto, o valor vai para a chave da loja, sem taxa e sem divisão automática, com envio de comprovante conforme a configuração. Não há divisão automática do Pix: o acerto dos R$ 0,99 por entrega do Essencial é separado, pelo fluxo de repasse." },
  { q: "No PDV, o Pix e o cartão são automáticos? Emite nota fiscal?", a: "Não. No balcão é Pix manual e cartão manual: o cliente paga no Pix ou na maquininha da loja, você confere o recebimento lá e o PDV só registra a venda — sem gerar QR Code de Pix e sem conciliação automática. O cupom é não fiscal: o ItaSuper não emite nota fiscal nem NFC-e." },
  { q: "Posso trocar de plano depois?", a: "Hoje, o plano disponível para novas lojas é o Somente PDV. O Essencial (delivery) está em breve, com lista de espera; quando ele liberar, as condições de migração serão apresentadas antes de qualquer mudança. Quem já usa o Essencial não é afetado." },
  { q: "O plano Essencial cobra alguma comissão?", a: "Quando liberar, o Essencial terá preço de referência de R$ 89,90/mês, sem comissão sobre pedidos, mais R$ 0,99 por entrega. Ele ficará grátis enquanto o GMV de 60 dias estiver abaixo de R$ 5.000; para virar pago, haverá aviso de 30 dias e aceite da loja. Hoje ele está em breve, só com lista de espera." },
  { q: "Como funciona a taxa de R$ 0,99 por entrega?", a: "Ela vale para o Essencial. Por padrão, o cliente paga os R$ 0,99 somados à taxa de entrega da loja: se a loja cobra R$ 5, o cliente paga R$ 5,99 e os R$ 5 continuam da loja. A loja pode configurar meio a meio ou absorver. Os R$ 0,99 acumulam no repasse e são cobrados por Pix na segunda de manhã quando o saldo passa de R$ 150. Saldo de R$ 500 ou mais, ou mais de 30 dias sem pagar, bloqueia novos pedidos. Exemplo: 20 entregas por dia durante 30 dias são 600 entregas; com o cliente pagando, são R$ 594 acumulados no mês, cobrados em parcelas semanais conforme o saldo." },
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
    const desc = "Planos do ItaSuper: Somente PDV com 7 dias grátis sem cartão, depois R$ 120/mês fixos, sem taxa por venda. Plano Essencial (delivery) em breve — entre na lista de espera.";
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
            Seu cardápio digital profissional em minutos
          </div>

          <h1 className="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-foreground leading-[1.1] mb-6 animate-fade-in">
            Planos e preços do{" "}
            <span className="relative inline-block">
              <span className="relative z-10 text-primary">ItaSuper</span>
              <span className="absolute bottom-1 left-0 w-full h-3 bg-primary/15 -z-0 rounded" />
            </span>
            <span className="block text-2xl sm:text-3xl lg:text-4xl mt-2 text-muted-foreground font-bold">Cardápio digital, pagamentos e PDV com regras claras por plano</span>
          </h1>

          <p className="text-lg md:text-xl text-muted-foreground max-w-2xl mx-auto mb-10 animate-fade-in leading-relaxed">
            Escolha o plano adequado para sua operação: <strong className="text-foreground">cardápio digital, pedidos e PDV</strong> conforme a opção contratada.
            Confira custos, recursos e condições antes de finalizar.
            <span className="block mt-2 text-primary font-semibold">O Somente PDV tem 7 dias grátis, depois R$ 120/mês fixos, sem taxa por venda. O Essencial (delivery) está em breve.</span>
          </p>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-4 animate-fade-in">
            <Button size="lg" onClick={handleCTA} className="text-base px-8 py-6 rounded-2xl shadow-lg shadow-primary/20 hover:shadow-xl hover:shadow-primary/30 transition-all">
              Começar teste grátis — 7 dias <ArrowRight className="ml-2 h-5 w-5" />
            </Button>
            <Button size="lg" variant="outline" onClick={handleWhatsApp} className="text-base px-8 py-6 rounded-2xl">
              <MessageCircle className="mr-2 h-5 w-5" /> Tirar dúvidas
            </Button>
          </div>

          <div className="mt-10 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm text-muted-foreground animate-fade-in">
            <span>Planos transparentes, custos apresentados antes da contratação</span>
            <span aria-hidden="true">·</span>
            <button type="button" onClick={handleLogin} className="font-bold text-primary underline underline-offset-4 hover:text-primary/80">Já tenho uma conta — entrar</button>
          </div>
        </div>
      </section>

      {/* ══════ PAIN POINTS ══════ */}
      <section className="py-16 px-4 border-y border-border bg-muted/30">
        <div className="mx-auto max-w-5xl">
          <h2 className="text-2xl md:text-3xl font-bold text-center text-foreground mb-4">
            Problemas que o Essencial vai organizar
          </h2>
          <p className="text-center text-muted-foreground mb-10 max-w-xl mx-auto">
            O Essencial (delivery) está em breve. Hoje, o Somente PDV organiza o caixa da loja física.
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

      {/* ══════ FEATURES GRID ══════ */}
      <section className="py-20 px-4 bg-muted/20">
        <div className="mx-auto max-w-5xl">
          <h2 className="text-3xl font-bold text-center text-foreground mb-4">
            O que vem com o Essencial (em breve)
          </h2>
          <p className="text-center text-muted-foreground mb-14 max-w-xl mx-auto">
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

      {/* ══════ STATS ══════ */}
      <section ref={statsRef.ref} className="py-14 border-y border-border">
        <div className="mx-auto max-w-4xl grid grid-cols-2 md:grid-cols-4 gap-8 text-center px-4">
          {[
            { value: "1", label: "Plano disponível agora" },
            { value: "7 dias", label: "Grátis no Somente PDV" },
            { value: "0%", label: "Comissão no Essencial" },
            { value: "WhatsApp", label: "Suporte disponível" },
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
            Escolha o plano ideal para sua loja
          </h2>
          <p className="text-center text-muted-foreground mb-14 max-w-2xl mx-auto">
            O Somente PDV está disponível agora. O Essencial (delivery) está em breve — entre na lista de espera e acompanhe todos os custos antes da contratação.
          </p>

          <div className="grid gap-6 md:grid-cols-2 items-start">
             {plans.map((plan) => {
               const Icon = plan.icon;
               const trialNote = plan.id === "pdv_only"
                 ? "7 dias grátis, depois R$ 120/mês — sem cartão pra começar."
                 : null;
               const isEssential = plan.id === "fixed";
               const isHighlighted = !isEssential;
               const planBadge = isEssential ? "Em breve" : "Disponível agora";
 
               return (
                 <Card
                   key={plan.id}
                   className={`relative flex flex-col rounded-3xl transition-all hover:shadow-xl ${
                     isHighlighted
                       ? "border-2 border-primary shadow-lg shadow-primary/10 ring-2 ring-primary/10 scale-[1.02]"
                       : "border-border hover:border-primary/30"
                   }`}
                 >
                  {planBadge && (
                    <div className={`absolute -top-3.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full px-5 py-1.5 text-xs font-bold shadow-md transition-colors ${isEssential ? "bg-neutral-900 text-white" : "bg-primary text-primary-foreground"}`}>
                      {planBadge}
                    </div>
                  )}

                  <CardContent className="flex flex-col flex-1 p-6 pt-8">
                    {/* Header */}
                    <div className={`w-12 h-12 rounded-2xl ${plan.accentBg} flex items-center justify-center mb-4`}>
                      <Icon className={`h-6 w-6 ${plan.accent}`} />
                    </div>
                    <h3 className="text-xl font-bold text-foreground">{plan.name}</h3>
                    <p className="text-xs text-muted-foreground mt-1 mb-4">{plan.tagline}</p>

                    {/* Price */}
                    <div className="mb-3">
                      <span className="text-4xl font-extrabold text-foreground">
                        R$ {plan.monthlyFee.toFixed(2).replace(".", ",")}
                      </span>
                      <span className="text-muted-foreground text-sm">/mês</span>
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
                          <p className="text-[10px] text-muted-foreground italic leading-snug pt-1">
                            Você recebe na sua maquininha ou no seu Pix — o PDV registra a forma de pagamento e fecha o caixa. Pix manual e cartão manual, sem conciliação automática; cupom não fiscal, sem nota fiscal nem NFC-e.
                          </p>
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
                                <p className="font-bold text-foreground">Taxa de {formatBRL(plan.deliveryFee)} por entrega</p>
                                <p className="text-muted-foreground leading-relaxed"><strong className="text-foreground">Paga pelo cliente</strong>, somada à taxa de entrega informada pela loja no checkout.</p>
                                <p className="text-muted-foreground leading-relaxed">Em vendas pagas em dinheiro, cartão na entrega ou PIX maquininha, a parte da plataforma é acompanhada no Financeiro.</p>
                                <p className="text-muted-foreground leading-relaxed pt-1 border-t border-border">Em pedidos recebidos diretamente pelo Lojista em dinheiro ou PIX, a parte da plataforma acumula no Financeiro. A cobrança do acumulado é gerada via PIX às segundas-feiras, conforme o ciclo e as regras exibidas no painel.</p>
                              </>
                            ) : (
                              <p className="text-muted-foreground leading-relaxed">Este plano não adiciona taxa da plataforma à entrega. A loja recebe integralmente a taxa de entrega que definir.</p>
                            )}
                          </PopoverContent>
                        </Popover>
                      </div>
                      <p className="text-[10px] text-muted-foreground italic leading-snug pt-1">
                        No Essencial, por padrão o cliente paga os R$ 0,99 somados à taxa da loja; a loja pode dividir meio a meio ou absorver. <a href="#taxa-entrega" className="font-bold text-primary underline underline-offset-2">Fluxo completo</a>.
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
                    <ul className="space-y-2.5 flex-1 mb-6">
                      {plan.features.map((f) => (
                        <li key={f} className="flex items-start gap-2 text-sm text-foreground">
                          <Check className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                          {f}
                        </li>
                      ))}
                    </ul>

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

      {/* ══════ TAXA DE ENTREGA DO ESSENCIAL ══════ */}
      <section id="taxa-entrega" className="py-20 px-4 scroll-mt-20">
        <div className="mx-auto max-w-4xl">
          <h2 className="text-3xl font-bold text-center text-foreground mb-4">
            Como funciona a taxa de R$ 0,99 por entrega
          </h2>
          <p className="text-center text-muted-foreground mb-10 max-w-2xl mx-auto">
            Ela vale para o Essencial, que está em breve. O Somente PDV não tem taxa por venda nem por entrega: são R$ 120/mês fixos, depois dos 7 dias grátis.
          </p>
          <div className="rounded-3xl border border-border bg-card p-6 md:p-8 space-y-5 text-sm leading-relaxed text-muted-foreground">
            <p>
              <strong className="text-foreground">Quem paga:</strong> por padrão, o cliente. Os R$ 0,99 são somados à taxa de entrega definida pela loja. Se a loja cobra R$ 5 de entrega, o cliente paga R$ 5,99 e os R$ 5 continuam da loja. A loja pode configurar o rateio meio a meio ou absorver os R$ 0,99.
            </p>
            <p>
              <strong className="text-foreground">Pagamento do pedido:</strong> o cliente paga 100% à loja. No Pix Direto, o valor vai para a chave da loja, sem taxa e sem divisão automática; o acerto dos R$ 0,99 é separado.
            </p>
            <p>
              <strong className="text-foreground">Acúmulo e cobrança:</strong> os R$ 0,99 de cada entrega acumulam no repasse. A cobrança é feita por Pix na segunda de manhã quando o saldo passa de R$ 150.
            </p>
            <p>
              <strong className="text-foreground">Bloqueio:</strong> saldo de R$ 500 ou mais, ou mais de 30 dias sem pagar, bloqueia novos pedidos até a regularização.
            </p>
            <div className="rounded-2xl bg-muted/40 p-4">
              <p className="font-bold text-foreground mb-1">Exemplo numérico</p>
              <p>
                Uma loja com 20 entregas por dia, durante 30 dias, faz 600 entregas. Com o cliente pagando os R$ 0,99, são R$ 0,99 a mais por pedido e R$ 594 acumulados no mês, cobrados em parcelas semanais conforme o saldo passa de R$ 150.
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
            Comece pelo Somente PDV e organize o caixa da sua loja hoje. O Essencial (delivery) está em breve — entre na lista de espera para ser avisado. As condições de cancelamento e valores devidos aparecem antes da confirmação.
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
