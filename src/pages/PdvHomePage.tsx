import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { AlertTriangle, Banknote, BarChart3, Bean, Check, CreditCard, Crown, CupSoda, Drumstick, Lock, Menu, MessageCircle, Monitor, NotebookPen, Receipt, Salad, ShieldCheck, ShoppingBag, Tag, Users, Wheat, WifiOff, X, Zap, ArrowRight, ChefHat } from "lucide-react";
import { MAX_ENTRIES } from "@/pages/pdv/state/pdvOutbox";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import PartnerClientView from "@/components/PartnerClientView";
import { PLANS } from "@/lib/plansInfo";

/**
 * Home dedicada do PDV (estratégia PDV primeiro, aprovada em 14/12/2026).
 *
 * A home anterior (delivery/Essencial) continua guardada e intacta em
 * src/pages/StoreDirectory.tsx. Quando o Essencial voltar, a volta é
 * trocar a rota "/" de volta para <StoreDirectory /> em
 * src/routes/domains/public.routes.tsx — nada aqui apaga a home antiga.
 *
 * Conteúdo reaproveitado da landing real do PDV (src/pages/PdvLandingPage.tsx,
 * que segue viva na rota /pdv), com navbar/footer da home anterior e a
 * seção "Em breve" do Essencial com lista de espera.
 */

const WAITLIST_WHATSAPP_URL =
  "https://wa.me/5522992796291?text=" +
  encodeURIComponent("Olá! Quero entrar na lista de espera do plano Essencial (delivery) do ItaSuper. Me avisa quando liberar?");

const ScrollProgress = () => {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const update = () => {
      const root = document.documentElement;
      const total = Math.max(1, root.scrollHeight - root.clientHeight);
      setProgress(Math.min(100, (root.scrollTop / total) * 100));
    };

    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  return (
    <div className="fixed inset-x-0 top-0 z-[80] h-[2px] pointer-events-none">
      <div className="h-full bg-primary transition-[width] duration-150" style={{ width: `${progress}%` }} />
    </div>
  );
};

function Navbar({ onNavigate, isLoggedIn }: { onNavigate: (path: string) => void; isLoggedIn: boolean }) {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const links = [
    { label: "Recursos", href: "#recursos" },
    { label: "Preço", href: "#preco" },
    { label: "Como funciona", href: "#como-funciona" },
    { label: "Dúvidas", href: "#faq" },
  ];

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const scrollTo = (href: string) => {
    setOpen(false);
    document.querySelector(href)?.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <nav className={`sticky top-0 z-[70] transition-all duration-200 ${scrolled ? "border-b border-border bg-background/95 shadow-[0_8px_28px_-22px_hsl(var(--foreground)/0.36)] backdrop-blur-xl" : "bg-background/75 backdrop-blur-md"}`}>
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 md:px-6">
        <button onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} aria-label="Início ItaSuper" className="shrink-0">
          <img src="/itasuper-logo-horizontal.webp?v=2" alt="ItaSuper" width={170} height={40} className="h-7 w-auto md:h-8" decoding="async" />
        </button>

        <div className="hidden items-center gap-1 md:flex">
          {links.map((link) => (
            <button key={link.href} onClick={() => scrollTo(link.href)} className="rounded-full px-3 py-2 text-sm font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground">
              {link.label}
            </button>
          ))}
        </div>

        <div className="hidden items-center gap-2 md:flex">
          {isLoggedIn ? (
            <Button onClick={() => onNavigate("/pedidos")} className="rounded-full px-5 font-bold">
              <ShoppingBag className="mr-2 h-4 w-4" /> Meus pedidos
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => onNavigate("/auth")} className="rounded-full font-semibold">Entrar</Button>
              <Button onClick={() => onNavigate("/cadastro-lojista")} className="rounded-full px-5 font-bold shadow-[0_12px_26px_-14px_hsl(var(--primary)/0.85)]">
                Criar loja grátis
              </Button>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 md:hidden">
          <Button size="sm" onClick={() => onNavigate("/cadastro-lojista")} className="h-9 rounded-full px-4 text-xs font-bold">Começar</Button>
          <button onClick={() => setOpen((value) => !value)} aria-label={open ? "Fechar menu" : "Abrir menu"} className="grid h-9 w-9 place-items-center rounded-full border border-border bg-card">
            {open ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {open && (
        <div className="border-t border-border bg-background px-4 py-3 md:hidden">
          <div className="grid grid-cols-2 gap-2">
            {links.map((link) => (
              <button key={link.href} onClick={() => scrollTo(link.href)} className="rounded-xl border border-border bg-card px-3 py-3 text-left text-sm font-semibold">
                {link.label}
              </button>
            ))}
          </div>
          {!isLoggedIn && <Button variant="outline" onClick={() => onNavigate("/auth")} className="mt-3 h-11 w-full rounded-xl font-bold">Entrar</Button>}
        </div>
      )}
    </nav>
  );
}

const FAQS = [
  {
    q: "Como funciona o teste grátis?",
    a: "Você cria a conta e usa o PDV completo por **7 dias, com tudo liberado e sem cadastrar cartão**. A gente avisa no painel quando estiver acabando. No fim dos 7 dias, você escolhe: assina por Pix por R$ 120/mês e continua de onde parou, ou para por aí — sem dever nada e sem multa. Seus dados ficam guardados.",
  },
  {
    q: "É caro?",
    a: "Menos de R$ 4 por dia. E considere: perdas médias no varejo são de 1,5% do faturamento em erros e desvios — numa loja de R$ 20 mil/mês, R$ 300 somem todo mês. O PDV se paga só no controle.",
  },
  {
    q: "Sou ruim com tecnologia. Vou conseguir usar?",
    a: "Sim. Nada para instalar — abre no navegador. Vender é tocar no produto e escolher a forma de pagamento. E no teste grátis, a gente configura tudo com você no WhatsApp.",
  },
  {
    q: "Meu caderno já funciona. Por que mudar?",
    a: "Até o dia em que o dinheiro não bate. O caderno não registra quem vendeu, não dá baixa no estoque e não mostra sobra ou falta por turno. Segundo o SEBRAE, 42% das empresas que fecharam não acompanhavam receitas e despesas.",
  },
  {
    q: "E se a internet cair no meio do rush?",
    a: "Você continua vendendo. O PDV tem modo offline de verdade: as vendas entram na fila e sincronizam sozinhas quando a internet volta — sem duplicar.",
  },
  {
    q: "Como funciona a ficha técnica?",
    a: "Você cadastra os ingredientes de cada prato uma vez (ex: marmita = 150g de arroz + 100g de feijão + 120g de frango). A cada venda, o sistema desconta automaticamente do estoque e avisa quando algo zera. E nunca trava a venda por isso.",
  },
  {
    q: "Tem fidelidade ou multa?",
    a: "Não. Sem fidelidade, sem multa, sem taxa de adesão. Cancele quando quiser — e seus dados são exportáveis.",
  },
  {
    q: "Serve para o meu tipo de comércio?",
    a: "Restaurantes, lanchonetes, padarias, pizzarias, mercadinhos, sorveterias, cafeterias e lojas de roupa (com modo vestuário: grade tamanho × cor, vales-troca e etiquetas com código de barras). O sistema também gerencia mesas e comandas.",
  },
  {
    q: "Posso abrir o caixa em mais de um computador ao mesmo tempo?",
    a: "Hoje o PDV é feito para lojas com **1 caixa**: fica um turno aberto por vez, e vários operadores podem se revezar nele — cada um com seu PIN, e os relatórios mostram as vendas por operador. Se a sua loja trabalha com 2 ou mais caixas simultâneos, esse plano ainda não é o ideal.",
  },
  {
    q: "Meus dados estão seguros?",
    a: "Sim. Tudo em nuvem com backup automático — se o computador quebrar, nada se perde. E você pode exportar seus dados quando quiser.",
  },
];

const FEATURES = [
  {
    num: "1",
    icon: Receipt,
    title: "Venda em segundos, do jeito do balcão",
    desc: "Tocar no produto, escolher a forma de pagamento, receber. O troco calcula sozinho — e se o cliente quiser dividir a conta, o sistema divide por pessoa.",
    bullets: [
      "Troco automático — painel verde \"Troco\" / vermelho \"Falta\"",
      "Dividir por pessoa — a conta racha em até 12 partes, cada um paga como quiser",
      "Atalhos de teclado — F2 busca, F8 finaliza, F10 fecha o caixa",
      "Leitor de código de barras USB funciona direto",
    ],
  },
  {
    num: "2",
    icon: ChefHat,
    title: "Ficha técnica: sua receita vira estoque",
    desc: "Cadastre os ingredientes uma vez. A cada marmita vendida, arroz, feijão e frango descontam sozinhos — na medida certa. PDV comum só controla o produto final.",
    bullets: [
      "Baixa automática de ingredientes a cada venda",
      "Alerta na hora quando o ingrediente zera ou fica baixo",
      "Unidades: g, kg, ml, L ou un — com conversão automática",
      "Nunca trava a venda — só avisa, você decide",
    ],
  },
  {
    num: "3",
    icon: Lock,
    title: "Fechamento de caixa à prova de desvio",
    desc: "Em 4 passos guiados: conta o dinheiro, confere com o esperado, o gerente autoriza. E no modo cego, o operador conta sem ver o valor esperado — sem viés, sem \"ajeitadinha\".",
    bullets: [
      "Fechamento cego anti-fraude — conta sem ver o esperado",
      "Contagem por cédula e moeda — o sistema soma sozinho",
      "Mostra \"Sobra\" ou \"Falta\" por turno e por operador",
      "Sangria com limite — acima do limite, só com PIN do gerente",
    ],
  },
  {
    num: "4",
    icon: WifiOff,
    title: "Vende até sem internet",
    desc: "Caiu a internet no meio do rush? Continua vendendo. As vendas ficam na fila e sincronizam sozinhas quando volta — sem duplicar nada.",
    bullets: [
      `Modo offline real — fila de até ${MAX_ENTRIES} vendas`,
      "Sincronização automática, sem duplicar",
      "Indicador Online/Offline sempre visível",
    ],
  },
];

const SECURITY_ITEMS = [
  { icon: Users, title: "PIN por operador", desc: "Cada funcionário tem o seu. Sessão expira em 8h." },
  { icon: ShieldCheck, title: "Anti-força-bruta", desc: "5 PINs errados = bloqueio de 15 minutos." },
  { icon: Lock, title: "Fechamento cego", desc: "Operador conta sem ver o valor esperado." },
  { icon: Receipt, title: "Cancelamento auditado", desc: "Motivo obrigatório + PIN do gerente + comprovante." },
  { icon: BarChart3, title: "Sangria controlada", desc: "Limite por loja; acima dele, só o gerente autoriza." },
  { icon: Check, title: "Auditoria completa", desc: "Quem cancelou, quem autorizou, quando e quanto." },
];

const PRICE_FEATURES = [
  "Frente de caixa completa",
  "Estoque com baixa automática",
  "Ficha técnica de ingredientes",
  "Fechamento de caixa anti-fraude",
  "Operadores com PIN + auditoria",
  "Relatórios: curva ABC, horário de pico, ranking por operador",
  "Modo offline",
  "Mesas e comandas",
];

function PhoneMock() {
  return (
    <div className="bg-neutral-900 rounded-3xl p-3 shadow-2xl max-w-xs w-full mx-auto">
      <div className="bg-white rounded-3xl overflow-hidden flex flex-col min-h-[540px]">
        <div className="bg-primary text-white px-5 py-4">
          <p className="text-xs opacity-80 uppercase tracking-wide">ItaSuper PDV · Turno manhã</p>
          <h3 className="text-xl font-extrabold">Nova venda</h3>
        </div>
        <div className="p-4 flex-1 bg-neutral-50 space-y-2.5">
          <div className="bg-white rounded-xl px-3.5 py-3 flex justify-between items-center shadow-sm text-sm">
            <span className="flex items-center gap-2"><Drumstick className="h-4 w-4 shrink-0 text-muted-foreground" />Marmita P — Frango</span><b>R$ 18,00</b>
          </div>
          <div className="bg-white rounded-xl px-3.5 py-3 flex justify-between items-center shadow-sm text-sm">
            <span className="flex items-center gap-2"><CupSoda className="h-4 w-4 shrink-0 text-muted-foreground" />Suco natural 500ml</span><b>R$ 8,00</b>
          </div>
          <div className="bg-white rounded-xl px-3.5 py-3 flex justify-between items-center shadow-sm text-sm">
            <span className="flex items-center gap-2"><Tag className="h-4 w-4 shrink-0 text-muted-foreground" />Desconto 5%</span><b className="text-green-600">−R$ 1,30</b>
          </div>
          <div className="bg-white rounded-xl p-4 shadow-sm">
            <div className="flex justify-between text-sm text-muted-foreground py-0.5"><span>Subtotal</span><span>R$ 26,00</span></div>
            <div className="flex justify-between text-sm text-muted-foreground py-0.5"><span>Desconto</span><span>−R$ 1,30</span></div>
            <div className="flex justify-between text-xl font-extrabold mt-2 pt-2 border-t-2 border-dashed"><span>Total</span><span>R$ 24,70</span></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {[
              { icon: Banknote, label: "Dinheiro" },
              { icon: Zap, label: "Pix" },
              { icon: CreditCard, label: "Crédito" },
              { icon: CreditCard, label: "Débito" },
            ].map(({ icon: Icon, label }, i) => (
              <div key={label} className={`rounded-xl py-3 text-center text-sm font-bold border-2 ${i === 1 ? "border-primary bg-white text-primary" : "bg-white border-neutral-200"}`}><span className="inline-flex items-center justify-center gap-1.5"><Icon className="h-4 w-4" />{label}</span></div>
            ))}
          </div>
        </div>
        <div className="bg-primary text-white text-center font-extrabold text-lg py-4">Receber R$ 24,70 →</div>
      </div>
    </div>
  );
}


export default function PdvHomePage() {
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const [partnerRole, setPartnerRole] = useState<string | null>(null);
  const [roleChecked, setRoleChecked] = useState(false);

  const handleWhatsApp = () => window.open("https://wa.me/5522992796291?text=Olá! Tenho interesse em cadastrar minha loja no ItaSuper.", "_blank");

  useEffect(() => {
    document.title = "ItaSuper PDV — Sistema de frente de caixa para sua loja | R$ 120/mês";
    const setMeta = (name: string, content: string, attr: "name" | "property" = "name") => {
      let element = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${name}"]`);
      if (!element) { element = document.createElement("meta"); element.setAttribute(attr, name); document.head.appendChild(element); }
      element.setAttribute("content", content);
    };
    const description = "PDV online para restaurante, lanchonete e loja física: frente de caixa no navegador, estoque que baixa sozinho e fechamento de caixa anti-desvio. 7 dias grátis sem cartão, depois R$ 120/mês fixos, sem taxa por venda. Delivery (plano Essencial) em breve.";
    setMeta("description", description);
    setMeta("og:title", "ItaSuper PDV — O caixa da sua loja sob controle", "property");
    setMeta("og:description", description, "property");
    setMeta("og:type", "website", "property");
    setMeta("twitter:card", "summary_large_image");
  }, []);

  useEffect(() => { import("@/lib/pageView").then((module) => module.trackPageView("pdv_home")); }, []);

  // Mesmo roteamento por papel da home anterior (StoreDirectory): quem já
  // está logado cai no seu painel, não na página pública.
  useEffect(() => {
    if (authLoading) return;
    if (!user) { setPartnerRole(null); setRoleChecked(true); return; }
    let cancelled = false;
    (async () => {
      try {
        const { data: adminRole } = await supabase.from("user_roles").select("role").eq("user_id", user.id).eq("role", "admin").maybeSingle();
        if (cancelled) return;
        if (adminRole) { setPartnerRole(null); setRoleChecked(true); return; }
        const { data: profile } = await supabase.from("profiles").select("role, is_approved").eq("user_id", user.id).maybeSingle();
        if (cancelled) return;
        if (profile?.role === "lojista") { navigate("/admin", { replace: true }); return; }
        if (profile?.role === "motoboy") {
          if (!profile.is_approved) {
            const { data: storeDriver } = await supabase.from("store_drivers").select("id").eq("driver_user_id", user.id).limit(1).maybeSingle();
            if (!storeDriver) { navigate("/entregador", { replace: true }); return; }
          }
          setPartnerRole(profile.role);
          if (!cancelled) setRoleChecked(true);
          return;
        }
        if (!profile?.role || profile.role === "cliente") { navigate("/cliente", { replace: true }); return; }
      } catch (error) { console.error("PdvHomePage role check error:", error); }
      if (!cancelled) setRoleChecked(true);
    })();
    return () => { cancelled = true; };
  }, [user, authLoading, navigate]);

  // A página pública renderiza imediatamente, sem esperar auth/papel:
  // com sessão salva e banco inacessível, o portão antigo prendia a home
  // num spinner eterno (vídeo do Renner, 14/12/2026). O roteamento por
  // papel acima continua em segundo plano e redireciona quando resolver;
  // a navbar mostra Entrar/Começar até a sessão resolver.
  if (roleChecked && partnerRole) return <PartnerClientView />;

  const essential = PLANS.fixed;

  return (
    <div className="min-h-screen overflow-x-hidden bg-white text-neutral-900 antialiased">
      <ScrollProgress />
      <Navbar onNavigate={navigate} isLoggedIn={!!user} />

      <main>
        {/* 1. HERO */}
        <header className="py-12 sm:py-16 md:py-20">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 grid md:grid-cols-2 gap-10 md:gap-14 items-center">
            <div className="text-center md:text-left">
              <div className="flex flex-wrap items-center gap-2 justify-center md:justify-start mb-5">
                <span className="inline-flex items-center gap-2 bg-neutral-900 text-white text-xs font-bold px-4 py-1.5 rounded-full"><Monitor className="h-3.5 w-3.5" />SISTEMA PDV PARA O PEQUENO COMÉRCIO</span>
                <span className="inline-flex items-center bg-primary text-white text-xs font-bold px-4 py-1.5 rounded-full">7 dias grátis, sem cartão</span>
              </div>
              <h1 className="text-4xl sm:text-5xl font-black tracking-tight leading-[1.1] mb-5">
                O caixa da sua loja sob controle por <span className="text-primary">R$ 120/mês.</span> Sem taxa por venda: vendeu R$ 100, fica R$ 100.
              </h1>
              <p className="text-lg text-muted-foreground mb-6 max-w-xl mx-auto md:mx-0">
                Frente de caixa no navegador, <b className="text-neutral-900">estoque que baixa sozinho</b> e fechamento de caixa à prova de desvio. <b className="text-neutral-900">Venda em segundos</b> — do jeito que o balcão pede.
              </p>
              <div className="inline-flex flex-wrap items-center justify-center md:justify-start gap-3 bg-green-50 border-2 border-green-200 rounded-2xl px-5 py-3 mb-6 font-bold">
                <span className="line-through text-muted-foreground font-medium text-sm sm:text-base">PDVs completos: R$ 200–400/mês</span>
                <span className="text-2xl text-green-600">R$ 120 fixos</span>
              </div>
              <div className="flex flex-col sm:flex-row gap-3 justify-center md:justify-start">
                <Link to="/cadastro-lojista"><Button size="lg" className="w-full sm:w-auto text-base px-8">Começar teste grátis — 7 dias <ArrowRight className="ml-1 h-4 w-4" /></Button></Link>
              </div>
              <p className="text-sm text-muted-foreground mt-3">Sem cartão pra começar · Depois R$ 120/mês · Cancele quando quiser</p>
              <div className="flex flex-wrap gap-x-5 gap-y-2 mt-5 text-sm font-semibold text-muted-foreground justify-center md:justify-start">
                <span className="flex items-center gap-1.5"><Check className="h-4 w-4 text-green-600" strokeWidth={3} /> Sem instalar nada</span>
                <span className="flex items-center gap-1.5"><Check className="h-4 w-4 text-green-600" strokeWidth={3} /> R$ 0 por venda</span>
                <span className="flex items-center gap-1.5"><Check className="h-4 w-4 text-green-600" strokeWidth={3} /> Vende até sem internet</span>
              </div>
            </div>
            <div><PhoneMock /></div>
          </div>
        </header>

        {/* 2. DOR */}
        <section className="py-16 md:py-20 bg-neutral-900 text-white">
          <div className="max-w-6xl mx-auto px-4 sm:px-6">
            <h2 className="text-3xl md:text-4xl font-extrabold tracking-tight text-center mb-4">Chega de adivinhar para onde foi o dinheiro do caixa.</h2>
            <p className="text-center text-neutral-400 max-w-2xl mx-auto mb-10 md:mb-12 text-base sm:text-lg">
              Perdas no varejo somem <b className="text-orange-300">1,5% do faturamento todo ano</b> em erros e desvios. Numa loja de R$ 20 mil/mês, são <b className="text-orange-300">R$ 300 jogados fora</b> — quase 3x o preço deste PDV.
            </p>
            <div className="grid md:grid-cols-2 gap-5 max-w-4xl mx-auto">
              <div className="rounded-2xl p-6 sm:p-8 bg-[#231a14] border-2 border-[#4a2f1d]">
                <h3 className="text-lg font-bold mb-4 flex items-center gap-2"><NotebookPen className="h-5 w-5 shrink-0 text-neutral-400" />Sem o ItaSuper PDV</h3>
                <ul className="space-y-2.5 text-base text-neutral-300">
                  {["Dinheiro não bate no fim do dia — e ninguém sabe por quê", "Estoque contado no \"olhômetro\", no fim do mês", "Desconto dado sem controle, sangria sem registro", "Ingredientes acabam no meio do rush", "Qualquer um cancela venda, ninguém responde por nada"].map((t) => (
                    <li key={t} className="flex gap-3"><X className="h-5 w-5 text-red-500 shrink-0 mt-0.5" strokeWidth={3} />{t}</li>
                  ))}
                </ul>
              </div>
              <div className="rounded-2xl p-6 sm:p-8 bg-[#12241a] border-2 border-[#1f5c36]">
                <h3 className="text-lg font-bold mb-4 flex items-center gap-2"><Monitor className="h-5 w-5 shrink-0 text-green-400" />Com o ItaSuper PDV</h3>
                <ul className="space-y-2.5 text-base text-green-100">
                  {["Fechamento mostra sobra ou falta — por turno, por operador", "Estoque baixa sozinho a cada venda", "Desconto alto e sangria exigem PIN do gerente", "Alerta na hora quando o ingrediente zera", "Cancelamento com motivo + auditoria completa"].map((t) => (
                    <li key={t} className="flex gap-3"><Check className="h-5 w-5 text-green-500 shrink-0 mt-0.5" strokeWidth={3} />{t}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* 3. RECURSOS */}
        <section id="recursos" className="py-16 md:py-20 scroll-mt-20">
          <div className="max-w-6xl mx-auto px-4 sm:px-6">
            <div className="text-center max-w-2xl mx-auto mb-12 md:mb-16">
              <p className="text-primary font-extrabold text-sm uppercase tracking-widest mb-3">Recursos</p>
              <h2 className="text-3xl md:text-4xl font-extrabold tracking-tight mb-4">Tudo que o balcão precisa. Nada que ele não entenda.</h2>
              <p className="text-muted-foreground text-base sm:text-lg">Cada tela foi desenhada para quem nunca usou um PDV: botões grandes, fluxo guiado, zero treinamento.</p>
            </div>
            <div className="space-y-14 md:space-y-20">
              {FEATURES.map((f, i) => (
                <div key={f.num} className="grid md:grid-cols-2 gap-8 md:gap-14 items-center">
                  <div className={i % 2 === 1 ? "md:order-2" : ""}>
                    <span className="inline-flex w-11 h-11 rounded-xl bg-neutral-100 text-primary font-black text-xl items-center justify-center mb-4">{f.num}</span>
                    <h3 className="text-2xl sm:text-2xl font-extrabold tracking-tight mb-3">{f.title}</h3>
                    <p className="text-muted-foreground text-base sm:text-base mb-4">{f.desc}</p>
                    <ul className="space-y-2">
                      {f.bullets.map((b) => (
                        // Item 7 (auditoria 40 itens): seguro — `b` vem do
                        // literal estático FEATURES no topo deste arquivo; o
                        // replace só envolve `**texto**` em <b>, sem inserir
                        // dado de usuário, banco ou URL.
                        <li key={b} className="flex gap-3 text-base sm:text-base"><Check className="h-5 w-5 text-green-600 shrink-0 mt-0.5" strokeWidth={3} /><span dangerouslySetInnerHTML={{ __html: b.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>") }} /></li>
                      ))}
                    </ul>
                  </div>
                  <div className={`bg-neutral-100 rounded-2xl border border-neutral-200 min-h-72 flex items-center justify-center p-5 sm:p-7 ${i % 2 === 1 ? "md:order-1" : ""}`}>
                    <div className="bg-white rounded-xl shadow-lg w-full max-w-sm overflow-hidden">
                      <div className="bg-primary text-white px-4 py-3 font-extrabold text-sm flex items-center gap-2">
                        <f.icon className="h-4 w-4" /> {f.title.split(":")[0]}
                      </div>
                      <div className="p-4 text-sm text-muted-foreground">
                        {f.num === "1" && (
                          <>
                            <div className="grid grid-cols-2 gap-2 mb-3">
                              {[
                                { icon: Banknote, label: "Dinheiro" },
                                { icon: Zap, label: "Pix" },
                                { icon: CreditCard, label: "Crédito" },
                                { icon: CreditCard, label: "Débito" },
                              ].map(({ icon: Icon, label }, j) => (
                                <div key={label} className={`rounded-lg py-2.5 text-center text-sm font-bold border-2 ${j === 1 ? "border-primary bg-white text-primary" : "border-neutral-200"}`}><span className="inline-flex items-center justify-center gap-1"><Icon className="h-3.5 w-3.5" />{label}</span></div>
                              ))}
                            </div>
                            <div className="flex gap-1.5 mb-3 flex-wrap">
                              {["R$ 10", "R$ 20", "R$ 50", "Exato"].map((c) => (
                                <span key={c} className="text-xs font-bold bg-neutral-100 rounded-full px-3 py-1.5">{c}</span>
                              ))}
                            </div>
                            <div className="bg-green-50 rounded-lg p-3 text-center font-extrabold text-green-700 text-base">Troco: R$ 5,30</div>
                          </>
                        )}
                        {f.num === "2" && (
                          <>
                            <div className="flex flex-wrap gap-1.5 mb-3">
                              {[
                                { icon: Wheat, label: "Arroz 150g" },
                                { icon: Bean, label: "Feijão 100g" },
                                { icon: Drumstick, label: "Frango 120g" },
                                { icon: Salad, label: "Salada 50g" },
                              ].map(({ icon: Icon, label }) => (
                                <span key={label} className="inline-flex items-center gap-1.5 text-xs font-semibold bg-green-50 text-green-800 rounded-full px-3 py-1.5"><Icon className="h-3.5 w-3.5" />{label}</span>
                              ))}
                            </div>
                            <div className="bg-neutral-100 rounded-lg p-3 text-sm mb-2.5"><b>↓ Vendeu 1 marmita</b><br />Estoque: Arroz −150g · Feijão −100g · Frango −120g</div>
                            <div className="bg-red-50 rounded-lg p-3 text-sm text-red-700 font-semibold flex items-center gap-2"><AlertTriangle className="h-4 w-4 shrink-0" />Frango atingiu o estoque mínimo (0,8 kg)</div>
                          </>
                        )}
                        {f.num === "3" && (
                          <>
                            <div className="grid grid-cols-2 gap-2 mb-3">
                              {[["R$ 640", "Dinheiro"], ["R$ 380", "Cartão"], ["R$ 220", "Pix"], ["R$ 1.240 ✓", "Total bateu"]].map(([v, l]) => (
                                <div key={l} className="bg-neutral-100 rounded-lg p-3 text-center"><b className="text-base">{v}</b><br /><span className="text-xs text-muted-foreground">{l}</span></div>
                              ))}
                            </div>
                            <p className="text-center text-sm flex items-center justify-center gap-1.5"><Lock className="h-4 w-4 text-muted-foreground" />Aguardando PIN do gerente…</p>
                          </>
                        )}
                        {f.num === "4" && (
                          <>
                            <div className="space-y-2 mb-3">
                              {[["#141", "R$ 32,00"], ["#142", "R$ 24,70"], ["#143", "R$ 15,00"]].map(([n, v]) => (
                                <div key={n} className="bg-neutral-100 rounded-lg px-3 py-2.5 flex justify-between items-center text-sm"><span className="inline-flex items-center gap-1.5"><Receipt className="h-4 w-4 text-muted-foreground" />Venda {n}</span><b>{v}</b></div>
                              ))}
                            </div>
                            <div className="bg-green-50 rounded-lg p-3 text-center text-sm text-green-700 font-bold">✓ Sincronizado — 0 duplicadas</div>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 4. SEGURANÇA */}
        <section className="py-16 md:py-20 bg-neutral-900 text-white">
          <div className="max-w-6xl mx-auto px-4 sm:px-6">
            <div className="text-center max-w-2xl mx-auto mb-10 md:mb-12">
              <p className="text-orange-300 font-extrabold text-sm uppercase tracking-widest mb-3">Segurança</p>
              <h2 className="text-3xl md:text-4xl font-extrabold tracking-tight mb-4">Só quem pode, mexe.</h2>
              <p className="text-neutral-400 text-base sm:text-lg">7 ações sensíveis exigem o PIN do gerente. Se faltar dinheiro, você sabe exatamente de qual turno — e de qual operador.</p>
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 max-w-4xl mx-auto">
              {SECURITY_ITEMS.map((s) => (
                <div key={s.title} className="bg-white/[.06] border border-white/10 rounded-2xl p-5 sm:p-6">
                  <s.icon className="h-7 w-7 text-orange-400 mb-3" />
                  <h4 className="font-bold mb-1.5">{s.title}</h4>
                  <p className="text-sm text-neutral-400">{s.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 5. COMO FUNCIONA */}
        <section id="como-funciona" className="py-16 md:py-20 bg-neutral-50 scroll-mt-20">
          <div className="max-w-6xl mx-auto px-4 sm:px-6">
            <div className="text-center max-w-2xl mx-auto mb-12">
              <p className="text-primary font-extrabold text-sm uppercase tracking-widest mb-3">Como funciona</p>
              <h2 className="text-3xl md:text-4xl font-extrabold tracking-tight">Da conta à primeira venda no mesmo dia.</h2>
            </div>
            <div className="grid md:grid-cols-3 gap-5 max-w-4xl mx-auto">
              {[
                ["1", "Crie sua conta", "Sem cartão de crédito, sem instalar nada. Abre no navegador do computador, tablet ou celular."],
                ["2", "Cadastre os produtos", "Ou mande seu cardápio no WhatsApp e a gente cadastra com você."],
                ["3", "Venda hoje", "Abra o caixa, toque nos produtos, receba. O estoque e o financeiro se atualizam sozinhos."],
              ].map(([n, t, d]) => (
                <div key={n} className="bg-white rounded-2xl p-7 pt-9 shadow-sm relative">
                  <span className="absolute -top-5 left-7 w-11 h-11 rounded-full bg-primary text-white font-black text-xl flex items-center justify-center shadow-lg">{n}</span>
                  <h4 className="text-lg font-bold mb-2 mt-1">{t}</h4>
                  <p className="text-muted-foreground text-base">{d}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 6. PREÇO */}
        <section id="preco" className="py-16 md:py-20 text-center scroll-mt-20">
          <div className="max-w-6xl mx-auto px-4 sm:px-6">
            <div className="max-w-2xl mx-auto mb-10">
              <p className="text-primary font-extrabold text-sm uppercase tracking-widest mb-3">Preço</p>
              <h2 className="text-3xl md:text-4xl font-extrabold tracking-tight mb-4">Um plano. Tudo incluído.</h2>
              <p className="text-muted-foreground text-base sm:text-lg">Menos de <b className="text-neutral-900">R$ 4 por dia</b>. Venda R$ 10 mil ou R$ 100 mil no mês: você paga os mesmos R$ 120.</p>
            </div>
            <div className="flex justify-center gap-4 flex-wrap mb-9">
              <div className="bg-neutral-100 rounded-xl px-6 py-3.5 text-sm text-muted-foreground"><b className="block text-xl text-neutral-900 line-through">R$ 50–150/mês</b>PDVs simples</div>
              <div className="bg-neutral-100 rounded-xl px-6 py-3.5 text-sm text-muted-foreground"><b className="block text-xl text-neutral-900 line-through">R$ 200–400/mês</b>PDVs completos</div>
            </div>
            <div className="bg-white border-4 border-primary rounded-3xl max-w-md mx-auto p-8 sm:p-10 shadow-2xl relative">
              <span className="absolute -top-4 left-1/2 -translate-x-1/2 bg-primary text-white font-extrabold text-sm px-6 py-1.5 rounded-full whitespace-nowrap shadow-lg">SOMENTE PDV · 7 DIAS GRÁTIS</span>
              <h3 className="text-xl font-bold mb-1">Plano único, sem pegadinha</h3>
              <p className="text-sm font-bold text-foreground">7 dias grátis, depois</p>
              <div className="text-6xl font-black tracking-tight my-2">R$ 120<small className="text-lg text-muted-foreground font-semibold">/mês</small></div>
              <p className="text-green-600 font-extrabold text-lg mb-1">R$ 0 de taxa por venda — vendeu R$ 100, fica R$ 100.</p>
              <p className="text-muted-foreground text-sm mb-6">Sem taxa de adesão · Sem fidelidade · Sem multa</p>
              <ul className="text-left mb-7 space-y-0">
                {PRICE_FEATURES.map((f) => (
                  <li key={f} className="flex gap-3 py-2 text-base border-b border-neutral-200 last:border-0"><Check className="h-5 w-5 text-green-600 shrink-0" strokeWidth={3} />{f}</li>
                ))}
              </ul>
              <Link to="/cadastro-lojista" className="block"><Button size="lg" className="w-full text-lg">Começar teste grátis — 7 dias</Button></Link>
              <p className="text-sm text-muted-foreground mt-2.5">Sem cartão pra começar · Depois R$ 120/mês · Cancele quando quiser</p>
            </div>
            <p className="text-sm text-muted-foreground mt-6 max-w-xl mx-auto"><b className="text-neutral-900">Feito para lojas com 1 caixa:</b> abertura, venda e fechamento num turno só — com vários operadores se revezando, cada um com seu PIN.</p>
            <p className="flex items-center justify-center gap-3 mt-7 text-muted-foreground text-base"><ShieldCheck className="h-5 w-5 text-green-600" /><span><b className="text-neutral-900">Sem fidelidade.</b> Cancele quando quiser, sem multa. Seus dados são exportáveis.</span></p>
          </div>
        </section>

        {/* 6b. EM BREVE — Essencial/delivery (lista de espera) */}
        <section id="em-breve" className="py-16 md:py-20 bg-neutral-50 border-y border-border scroll-mt-20">
          <div className="max-w-6xl mx-auto px-4 sm:px-6">
            <div className="grid md:grid-cols-2 gap-10 md:gap-14 items-center max-w-4xl mx-auto">
              <div>
                <p className="mb-3 text-[11px] font-black uppercase tracking-[0.18em] text-primary">Em breve</p>
                <h2 className="text-3xl font-black leading-[1.03] tracking-tight text-foreground md:text-5xl">
                  O delivery vem aí.
                  <br />
                  <span className="text-primary">Seu canal, sem comissão.</span>
                </h2>
                <p className="mt-4 text-base leading-relaxed text-muted-foreground md:text-lg">
                  Estamos focando primeiro no PDV para deixar o caixa da sua loja redondo. Na sequência, liberamos o plano Essencial: seu delivery no seu próprio canal, sem depender de marketplace.
                </p>
                <ul className="mt-6 space-y-2.5">
                  {[
                    "Cardápio digital próprio, com seu link",
                    "Pedidos organizados direto no painel",
                    "Pix Direto 100% pra loja, sem desconto no pedido",
                    "Entrega feita pela sua loja, com o seu motoboy",
                  ].map((item) => (
                    <li key={item} className="flex items-start gap-2 text-sm text-foreground">
                      <Check className="h-4 w-4 text-primary mt-0.5 shrink-0" strokeWidth={3} />
                      {item}
                    </li>
                  ))}
                </ul>
                <p className="mt-6 text-xs text-muted-foreground">
                  Quem já usa o plano Essencial não é afetado — segue operando normalmente.
                </p>
              </div>

              <article className="relative rounded-3xl border border-border bg-card p-6 md:p-7">
                <span className="absolute -top-3.5 left-6 whitespace-nowrap rounded-full bg-neutral-900 px-4 py-1.5 text-xs font-bold text-white shadow-md">
                  Em breve
                </span>
                <span className="grid h-11 w-11 place-items-center rounded-2xl bg-muted text-primary">
                  <Crown className="h-5 w-5" />
                </span>
                <h3 className="mt-6 text-2xl font-black text-foreground">Plano {essential.name}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{essential.forWho}</p>
                <p className="mt-6 text-3xl font-black text-foreground">
                  R$ {essential.monthlyFee.toFixed(2).replace(".", ",")}
                  <span className="text-sm font-semibold text-muted-foreground">/mês</span>
                </p>
                <p className="mt-1 text-xs font-bold text-primary">Preço de referência quando liberar — hoje, só lista de espera</p>
                <ul className="mt-6 space-y-2">
                  {essential.features.map((feature) => (
                    <li key={feature} className="flex gap-2 text-sm text-foreground">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={3} />
                      {feature}
                    </li>
                  ))}
                </ul>
                <p className="mt-4 text-xs text-muted-foreground leading-relaxed">
                  Taxa de R$ 0,99 por entrega. Por padrão, o cliente paga somado à taxa da sua loja (R$ 5 → R$ 5,99); a loja pode dividir meio a meio ou absorver.{" "}
                  <a href="/planos#taxa-entrega" className="font-bold text-primary underline underline-offset-2">Veja o fluxo completo</a>.
                </p>
                <Button
                  variant="outline"
                  onClick={() => window.open(WAITLIST_WHATSAPP_URL, "_blank")}
                  className="mt-7 h-11 w-full rounded-2xl font-black"
                >
                  <MessageCircle className="mr-2 h-4 w-4" /> Entrar na lista de espera
                </Button>
              </article>
            </div>
          </div>
        </section>

        {/* 7. FAQ */}
        <section id="faq" className="py-16 md:py-20 scroll-mt-20">
          <div className="max-w-3xl mx-auto px-4 sm:px-6">
            <div className="text-center mb-10">
              <p className="text-primary font-extrabold text-sm uppercase tracking-widest mb-3">Dúvidas</p>
              <h2 className="text-3xl md:text-4xl font-extrabold tracking-tight">Perguntas frequentes</h2>
            </div>
            <Accordion type="single" collapsible className="space-y-3">
              {FAQS.map((f, i) => (
                <AccordionItem key={i} value={`q${i}`} className="border-2 border-neutral-200 rounded-2xl px-5 sm:px-6 bg-white data-[state=open]:border-primary">
                  <AccordionTrigger className="font-bold text-left text-base sm:text-base py-4 sm:py-5 hover:no-underline">{f.q}</AccordionTrigger>
                  <AccordionContent className="text-muted-foreground text-sm sm:text-base pb-5">
                    {/* Item 7 (auditoria 40 itens): seguro — `f.a` vem do
                        literal estático FAQS no topo deste arquivo; o replace
                        só envolve `**texto**` em <b>, sem inserir dado de
                        usuário, banco ou URL. */}
                    <div dangerouslySetInnerHTML={{ __html: f.a.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>") }} />
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </div>
        </section>

        {/* 8. CTA FINAL */}
        <section className="bg-primary text-white text-center px-6 py-16 md:py-20 relative overflow-hidden">
          <h2 className="text-3xl md:text-4xl font-black tracking-tight mb-4 relative">Pronto para organizar seu caixa?</h2>
          <p className="text-lg opacity-95 mb-8 relative">Em minutos você já está registrando vendas. Sem cartão, sem instalação, sem complicação.</p>
          <Link to="/cadastro-lojista" className="relative inline-block"><Button size="lg" variant="secondary" className="text-primary text-lg px-10 font-extrabold">Começar teste grátis — 7 dias</Button></Link>
          <p className="text-sm mt-4 opacity-85 relative flex items-center justify-center gap-2"><MessageCircle className="h-4 w-4" /> Ou chame no WhatsApp e a gente cadastra seus produtos com você.</p>
        </section>

        {/* STICKY MOBILE CTA */}
        <div className="md:hidden fixed bottom-0 left-0 right-0 bg-white border-t p-3 z-40 shadow-[0_-8px_24px_rgba(0,0,0,.08)]">
          <Link to="/cadastro-lojista" className="block"><Button className="w-full">Começar teste grátis — 7 dias</Button></Link>
        </div>
        <div className="h-20 md:hidden" />

      </main>

        <footer className="border-t border-border bg-card px-5 py-10 md:px-6">
          <div className="mx-auto flex max-w-6xl flex-col justify-between gap-6 md:flex-row md:items-center">
            <div>
              <img src="/itasuper-logo-horizontal.webp?v=2" alt="ItaSuper" width={140} height={32} className="h-7 w-auto" />
              <p className="mt-2 text-xs text-muted-foreground">Plataforma independente para delivery e loja física.</p>
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm font-semibold text-muted-foreground">
              <button onClick={() => navigate("/planos")} className="hover:text-foreground">Planos</button>
              <button onClick={() => navigate("/termos-de-uso")} className="hover:text-foreground">Termos</button>
              <button onClick={() => navigate("/politica-de-privacidade")} className="hover:text-foreground">Privacidade</button>
              <button onClick={() => navigate("/cookies")} className="hover:text-foreground">Cookies</button>
              <button onClick={handleWhatsApp} className="hover:text-foreground">Contato</button>
            </div>
          </div>
          <p className="mx-auto mt-6 max-w-6xl text-center text-xs text-muted-foreground">RENNER VINICIUS DIAS (MEI) — CNPJ 66.155.289/0001-26 — Itatinga/SP</p>
        </footer>
    </div>
  );
}
