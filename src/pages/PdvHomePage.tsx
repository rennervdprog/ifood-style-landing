import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import "./pdv-home.css";

/**
 * Nova home do PDV, aprovada pelo Renner em 17/12/2026 a partir do
 * preview-nova-home-itasuper: estrutura e UI/UX da home antiga do
 * delivery (StoreDirectory, guardada e intacta para quando o delivery
 * voltar) com as escritas do Somente PDV, branco e laranja, Inter
 * única, animações e carrossel mobile de recursos.
 *
 * A página pública renderiza imediatamente, sem esperar auth/banco
 * (lição de 14/12/2026: o portão antigo prendia a home num spinner
 * eterno com sessão salva e banco inacessível).
 *
 * Home logada (aprovada pelo Renner em 20/12/2026 a partir do
 * preview-menu-home-logado): ninguém é mais redirecionado ao abrir
 * a home — nem lojista, nem cliente, nem motoboy aprovado (antes
 * caía na visão de parceiro), nem admin. Quem está logado vê a
 * mesma home com "Acessar painel" (laranja) + "Sair" no topo do
 * PC, no menu mobile e no CTA do hero, sem botão de cadastro nem
 * "Entrar". O destino do painel resolve em segundo plano pelo
 * papel: lojista/admin→/admin, cliente/sem papel→/cliente,
 * motoboy→/entregador. Visitante não muda: "Testar 7 dias grátis"
 * + "Entrar". "Sair" desloga e a home volta a ser a do visitante,
 * sem sair da página.
 */

const WHATSAPP_URL =
  "https://wa.me/5522992796291?text=" +
  encodeURIComponent("Olá! Tenho interesse no PDV do ItaSuper. Pode me passar mais informações?");

const WAITLIST_WHATSAPP_URL =
  "https://wa.me/5522992796291?text=" +
  encodeURIComponent("Olá! Quero entrar na lista de espera do plano Essencial (delivery) do ItaSuper. Me avisa quando liberar?");

/**
 * Botão "Acessar painel" da home logada. Enquanto o destino por
 * papel ainda resolve em segundo plano, renderiza desabilitado
 * (sem href chutado); resolvido, vira o link laranja do preview.
 */
function AcessarPainelButton({
  panelPath,
  className,
  children,
}: {
  panelPath: string | null;
  className: string;
  children?: ReactNode;
}) {
  if (!panelPath) {
    return (
      <span className={className} aria-disabled="true" aria-busy="true">
        Acessar painel{children}
      </span>
    );
  }
  return (
    <Link className={className} to={panelPath}>
      Acessar painel{children}
    </Link>
  );
}

export default function PdvHomePage() {
  const { user, loading: authLoading, signOut } = useAuth();
  // Destino do "Acessar painel" pelo papel; null enquanto resolve
  // (ou deslogado). A home nunca redireciona sozinha.
  const [panelPath, setPanelPath] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const isLoggedIn = !!user;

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

  // Home logada (20/12/2026): sem redirecionamento automático.
  // Só resolve, em segundo plano, o destino do "Acessar painel"
  // pelo papel — a página abaixo renderiza na hora, sem spinner
  // bloqueante, e quem está logado já vê o menu logado.
  useEffect(() => {
    if (authLoading) return;
    if (!user) { setPanelPath(null); return; }
    let cancelled = false;
    (async () => {
      try {
        const { data: adminRole } = await supabase.from("user_roles").select("role").eq("user_id", user.id).eq("role", "admin").maybeSingle();
        if (cancelled) return;
        if (adminRole) { setPanelPath("/admin"); return; }
        const { data: profile } = await supabase.from("profiles").select("role").eq("user_id", user.id).maybeSingle();
        if (cancelled) return;
        // role pode trazer valores fora da união tipada (admin/moderador
        // legados): compara como string para não perder esses destinos.
        switch ((profile?.role ?? "") as string) {
          case "admin":
          case "lojista":
          case "lojista_matriz":
          case "lojista_unidade":
            setPanelPath("/admin");
            return;
          case "motoboy":
            // Aprovado ou não: mesma regra da home logada, sem
            // visão de parceiro nem redirecionamento forçado.
            setPanelPath("/entregador");
            return;
          case "moderador":
            setPanelPath("/moderador");
            return;
          case "suporte":
            setPanelPath("/suporte");
            return;
          default:
            // cliente ou sem papel
            setPanelPath("/cliente");
            return;
        }
      } catch (error) {
        console.error("PdvHomePage panel path error:", error);
        // Banco fora do ar não pode prender o botão desabilitado:
        // cai no destino padrão de quem está logado sem papel
        // de parceiro, igual ao comportamento anterior.
        if (!cancelled) setPanelPath("/cliente");
      }
    })();
    return () => { cancelled = true; };
  }, [user, authLoading]);

  // "Sair": desloga e a home volta a ser a do visitante, sem
  // sair da página (o AuthContext zera o user e o menu troca).
  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    // Fecha o menu mobile (o handler de clique dele só fecha em <a>).
    const root = rootRef.current;
    root?.querySelector("#mobileMenu")?.classList.remove("open");
    const menuBtn = root?.querySelector("#menuBtn");
    menuBtn?.setAttribute("aria-expanded", "false");
    menuBtn?.setAttribute("aria-label", "Abrir menu");
    try {
      await signOut();
      setPanelPath(null);
    } catch (error) {
      console.error("PdvHomePage sign out error:", error);
    } finally {
      setSigningOut(false);
    }
  };

  // Interações e animações do preview aprovado, escopadas na raiz da
  // página, com cleanup completo. Sem JS/observer ou com
  // prefers-reduced-motion, o conteúdo nasce visível e parado.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const cleanups: Array<() => void> = [];
    const on = (
      target: Window | HTMLElement,
      type: string,
      handler: EventListener,
      options?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, handler, options);
      cleanups.push(() => target.removeEventListener(type, handler, options));
    };

    // Barra de progresso de scroll
    const progress = root.querySelector<HTMLElement>("#progress");
    const updateProgress = () => {
      if (!progress) return;
      const h = document.documentElement;
      const max = h.scrollHeight - h.clientHeight;
      progress.style.width = (max > 0 ? (h.scrollTop / max) * 100 : 0) + "%";
    };
    on(window, "scroll", updateProgress, { passive: true });
    updateProgress();

    // Menu mobile
    const menuBtn = root.querySelector<HTMLButtonElement>("#menuBtn");
    const mobileMenu = root.querySelector<HTMLElement>("#mobileMenu");
    if (menuBtn && mobileMenu) {
      on(menuBtn, "click", () => {
        const open = mobileMenu.classList.toggle("open");
        menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
        menuBtn.setAttribute("aria-label", open ? "Fechar menu" : "Abrir menu");
      });
      on(mobileMenu, "click", (e) => {
        if ((e.target as HTMLElement).closest("a")) {
          mobileMenu.classList.remove("open");
          menuBtn.setAttribute("aria-expanded", "false");
          menuBtn.setAttribute("aria-label", "Abrir menu");
        }
      });
    }

    // Mock do PDV: formas de pagamento
    const notes: Record<string, string> = {
      dinheiro: "<strong>Dinheiro no caixa:</strong> o troco é calculado sozinho e o valor entra no fechamento do dia, no nome de quem operou.",
      cartao: "<strong>Cartão manual, na sua maquininha:</strong> você recebe direto nela, do jeito que já recebe hoje, e confere a aprovação nela. O PDV só registra a venda e fecha a conta — sem conciliação automática.",
      pix: "<strong>Pix manual, no seu Pix:</strong> o dinheiro cai direto na sua conta e você confere no banco. O PDV só registra a venda — sem gerar QR Code, sem taxa por venda e sem conciliação automática.",
    };
    const payNote = root.querySelector<HTMLElement>("#payNote");
    const mock = root.querySelector<HTMLElement>(".mock");
    const setNote = (html: string) => {
      if (!payNote) return;
      // Seguro: `html` vem só do literal `notes` acima, sem dado de
      // usuário, banco ou URL.
      payNote.innerHTML = html;
      payNote.classList.remove("pop");
      void payNote.offsetWidth;
      payNote.classList.add("pop");
    };
    const payBtns = Array.from(root.querySelectorAll<HTMLButtonElement>(".pay-btn"));
    payBtns.forEach((btn) => {
      on(btn, "click", () => {
        payBtns.forEach((b) => b.classList.remove("selected"));
        btn.classList.add("selected");
        const note = notes[btn.getAttribute("data-pay") || ""];
        if (note) setNote(note);
      });
    });

    const receiveBtn = root.querySelector<HTMLButtonElement>("#receiveBtn");
    let receiveTimer: ReturnType<typeof setTimeout> | null = null;
    if (receiveBtn && mock) {
      on(receiveBtn, "click", () => {
        if (receiveBtn.classList.contains("done")) return;
        receiveBtn.classList.add("done");
        mock.classList.add("paid");
        receiveBtn.textContent = "Venda registrada ✓";
        setNote("<strong>Pronto:</strong> venda lançada, estoque baixado e valor no fechamento. É assim, em segundos, a cada cliente.");
        if (receiveTimer) clearTimeout(receiveTimer);
        receiveTimer = setTimeout(() => {
          receiveBtn.classList.remove("done");
          mock.classList.remove("paid");
          receiveBtn.textContent = "Receber R$ 24,70";
        }, 3200);
      });
      cleanups.push(() => { if (receiveTimer) clearTimeout(receiveTimer); });
    }

    // Slider: perda de 1,5% × R$ 120
    const revenue = root.querySelector<HTMLInputElement>("#revenue");
    const revenueOut = root.querySelector<HTMLElement>("#revenueOut");
    const lossOut = root.querySelector<HTMLElement>("#lossOut");
    const verdict = root.querySelector<HTMLElement>("#sliderVerdict");
    if (revenue && revenueOut && lossOut && verdict) {
      const fmt = (n: number) => n.toLocaleString("pt-BR");
      const shown = { rev: 20000, loss: 300 };
      const target = { rev: 20000, loss: 300 };
      let sliderRaf: number | null = null;
      const renderSlider = () => {
        revenueOut.innerHTML = "R$ <span>" + fmt(Math.round(shown.rev / 100) * 100) + "</span>";
        lossOut.textContent = "−R$ " + fmt(Math.round(shown.loss)) + "/mês";
        const pct = ((shown.rev - 5000) / 95000) * 100;
        revenue.style.background =
          "linear-gradient(90deg, var(--orange) " + pct + "%, #E0E0E0 " + pct + "%)";
      };
      const sliderTick = () => {
        shown.rev += (target.rev - shown.rev) * 0.22;
        shown.loss += (target.loss - shown.loss) * 0.22;
        if (Math.abs(target.rev - shown.rev) < 60 && Math.abs(target.loss - shown.loss) < 1) {
          shown.rev = target.rev;
          shown.loss = target.loss;
          sliderRaf = null;
        } else {
          sliderRaf = requestAnimationFrame(sliderTick);
        }
        renderSlider();
      };
      const updateSlider = () => {
        const v = parseInt(revenue.value, 10);
        const loss = Math.round(v * 0.015);
        target.rev = v;
        target.loss = loss;
        if (loss > 120) {
          const times = (loss / 120).toFixed(1).replace(".", ",").replace(",0", "");
          verdict.textContent = "O que some é " + times + "x o preço do PDV.";
        } else if (loss === 120) {
          verdict.textContent = "O que some já paga o PDV inteiro.";
        } else {
          verdict.textContent = "Mesmo assim, o PDV sai por menos de R$ 4 por dia — e o preço não muda quando você crescer.";
        }
        if (reducedMotion) {
          shown.rev = target.rev;
          shown.loss = target.loss;
          renderSlider();
        } else if (!sliderRaf) {
          sliderRaf = requestAnimationFrame(sliderTick);
        }
      };
      on(revenue, "input", updateSlider);
      renderSlider();
      updateSlider();
      cleanups.push(() => { if (sliderRaf) cancelAnimationFrame(sliderRaf); });
    }

    // Dica de rolagem some assim que a pessoa desce
    const scrollCue = root.querySelector<HTMLElement>("#scrollCue");
    if (scrollCue) {
      const cueVisibility = () => {
        scrollCue.classList.toggle("hide", window.scrollY > 70);
      };
      on(window, "scroll", cueVisibility, { passive: true });
      cueVisibility();
      const cueTimer = setTimeout(() => scrollCue.classList.add("settled"), 1800);
      cleanups.push(() => clearTimeout(cueTimer));
    }

    // Revelação ao rolar: só prepara quem está abaixo da dobra.
    const revealTargets = Array.from(
      root.querySelectorAll<HTMLElement>(
        ".metrics-card, .segment, .sec-head, .pillar, .practice, .versus-row," +
          ".big-card, .bento > li, .steps li, .steps-final, .cost, .compare," +
          ".plans-head, .plan-main, .plan-soon, .faq-card, .final-card," +
          ".footer-top, .footer-legal",
      ),
    );
    if (!reducedMotion && "IntersectionObserver" in window) {
      const matched = new Set(revealTargets);
      let pending: HTMLElement[] = [];
      revealTargets.forEach((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.top <= window.innerHeight * 0.92) return;
        const siblings = Array.from(el.parentElement?.children || []).filter((c) =>
          matched.has(c as HTMLElement),
        );
        const delay = Math.min(siblings.indexOf(el) * 70, 350);
        el.style.setProperty("--rd", delay + "ms");
        el.dataset.rd = String(delay);
        el.classList.add("reveal");
        pending.push(el);
      });
      const showReveal = (el: HTMLElement) => {
        const i = pending.indexOf(el);
        if (i === -1) return;
        pending.splice(i, 1);
        revealIO.unobserve(el);
        el.classList.add("in");
        setTimeout(() => {
          el.classList.remove("reveal", "in");
          el.style.removeProperty("--rd");
        }, 1050 + parseInt(el.dataset.rd || "0", 10));
      };
      const revealIO = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) showReveal(entry.target as HTMLElement);
          });
        },
        { threshold: 0.1, rootMargin: "0px 0px -4% 0px" },
      );
      pending.forEach((el) => revealIO.observe(el));
      let checkQueued = false;
      on(window, "scroll", () => {
        if (checkQueued || !pending.length) return;
        checkQueued = true;
        requestAnimationFrame(() => {
          checkQueued = false;
          pending.slice().forEach((el) => {
            if (el.getBoundingClientRect().top < window.innerHeight * 0.96) showReveal(el);
          });
        });
      }, { passive: true });
      cleanups.push(() => {
        revealIO.disconnect();
        pending.forEach((el) => {
          el.classList.remove("reveal", "in");
          el.style.removeProperty("--rd");
        });
        pending = [];
      });
    }

    // Contadores da faixa de números, uma vez só, terminando no valor certo
    const metricsCard = root.querySelector<HTMLElement>(".metrics-card");
    const counters = Array.from(root.querySelectorAll<HTMLElement>("[data-count]"));
    let counted = false;
    let counterRaf: number | null = null;
    const runCounters = () => {
      if (counted) return;
      counted = true;
      if (reducedMotion) return;
      const duration = 1150;
      let start: number | null = null;
      const frame = (now: number) => {
        if (!start) start = now;
        const t = Math.min((now - start) / duration, 1);
        const eased = 1 - Math.pow(1 - t, 3);
        counters.forEach((el) => {
          const end = parseInt(el.getAttribute("data-count") || "0", 10);
          el.textContent = String(Math.round(end * eased));
        });
        if (t < 1) {
          counterRaf = requestAnimationFrame(frame);
        } else {
          counters.forEach((el) => {
            el.textContent = el.getAttribute("data-count");
            if (el.getAttribute("data-count") === "0") {
              el.closest(".big")?.classList.add("pop");
            }
          });
        }
      };
      counterRaf = requestAnimationFrame(frame);
    };
    if (metricsCard && "IntersectionObserver" in window) {
      const countIO = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              runCounters();
              countIO.disconnect();
            }
          });
        },
        { threshold: 0.35 },
      );
      countIO.observe(metricsCard);
      cleanups.push(() => countIO.disconnect());
    } else {
      runCounters();
    }
    cleanups.push(() => { if (counterRaf) cancelAnimationFrame(counterRaf); });

    // Carrossel mobile: destaca o card em foco conforme arrasta
    const bento = root.querySelector<HTMLElement>("#bento");
    if (bento) {
      const bentoCards = Array.from(bento.querySelectorAll<HTMLElement>(":scope > li"));
      let focusQueued = false;
      const focusCard = () => {
        focusQueued = false;
        if (reducedMotion || window.innerWidth > 680) {
          bentoCards.forEach((c) => c.classList.remove("in-focus"));
          return;
        }
        const box = bento.getBoundingClientRect();
        let best: HTMLElement | null = null;
        let bestDist = Infinity;
        bentoCards.forEach((card) => {
          const pos = card.getBoundingClientRect().left - box.left + bento.scrollLeft - 20;
          const dist = Math.abs(pos - bento.scrollLeft);
          if (dist < bestDist) { bestDist = dist; best = card; }
        });
        bentoCards.forEach((c) => c.classList.toggle("in-focus", c === best));
      };
      on(bento, "scroll", () => {
        if (!focusQueued) {
          focusQueued = true;
          requestAnimationFrame(focusCard);
        }
      }, { passive: true });
      on(window, "resize", focusCard);
      focusCard();
    }

    // FAQ abrindo e fechando suave (sem JS, o details nativo continua valendo)
    root.querySelectorAll<HTMLDetailsElement>(".faq-card details").forEach((item) => {
      const summary = item.querySelector("summary");
      const answer = item.querySelector<HTMLElement>(".answer");
      if (!summary || !answer) return;
      let animating = false;
      on(summary, "click", (e) => {
        if (reducedMotion || animating) {
          if (animating) e.preventDefault();
          return;
        }
        e.preventDefault();
        animating = true;
        if (item.open) {
          item.classList.add("closing");
          const fromH = answer.getBoundingClientRect().height;
          answer.style.height = fromH + "px";
          answer.style.overflow = "hidden";
          requestAnimationFrame(() => {
            answer.style.transition = "height .32s cubic-bezier(.2,.7,.2,1), opacity .25s ease";
            answer.style.height = "0px";
            answer.style.opacity = "0";
          });
          setTimeout(() => {
            item.open = false;
            item.classList.remove("closing");
            answer.removeAttribute("style");
            animating = false;
          }, 340);
        } else {
          item.open = true;
          const toH = answer.getBoundingClientRect().height;
          answer.style.height = "0px";
          answer.style.overflow = "hidden";
          answer.style.opacity = "0";
          requestAnimationFrame(() => {
            answer.style.transition = "height .36s cubic-bezier(.2,.7,.2,1), opacity .3s ease";
            answer.style.height = toH + "px";
            answer.style.opacity = "1";
          });
          setTimeout(() => {
            answer.removeAttribute("style");
            animating = false;
          }, 380);
        }
      });
    });

    return () => cleanups.forEach((fn) => fn());
  }, []);

  return (
    <div className="pdv-home" ref={rootRef}>
      <div id="progress" aria-hidden="true"></div>

      <header className="nav">
        <div className="nav-inner">
          <Link className="nav-logo" to="/" aria-label="ItaSuper — início">
            <img src="/itasuper-logo-horizontal.webp?v=2" alt="ItaSuper" />
          </Link>
          <nav className="nav-links" aria-label="Seções da página">
            <a href="#recursos">Recursos</a>
            <a href="#planos">Planos</a>
            <a href="#como-funciona">Como funciona</a>
            <a href="#duvidas">Dúvidas</a>
          </nav>
          {isLoggedIn ? (
            <>
              <AcessarPainelButton panelPath={panelPath} className="btn btn-orange btn-pill" />
              <button type="button" className="btn btn-outline btn-pill" onClick={handleSignOut} disabled={signingOut}>
                {signingOut ? "Saindo…" : "Sair"}
              </button>
            </>
          ) : (
            <Link className="btn btn-orange btn-pill" to="/cadastro-lojista">Testar 7 dias grátis</Link>
          )}
          <button className="menu-btn" id="menuBtn" aria-label="Abrir menu" aria-expanded={false} aria-controls="mobileMenu">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
          </button>
        </div>
        <nav className="mobile-menu" id="mobileMenu" aria-label="Menu">
          <a href="#recursos">Recursos</a>
          <a href="#planos">Planos</a>
          <a href="#como-funciona">Como funciona</a>
          <a href="#duvidas">Dúvidas</a>
          {isLoggedIn ? (
            <>
              <AcessarPainelButton panelPath={panelPath} className="btn btn-orange" />
              <button type="button" className="btn btn-outline" onClick={handleSignOut} disabled={signingOut}>
                {signingOut ? "Saindo…" : "Sair"}
              </button>
            </>
          ) : (
            <Link className="btn btn-orange" to="/cadastro-lojista">Testar 7 dias grátis</Link>
          )}
        </nav>
      </header>

      <main>
        {/* Hero */}
        <div className="hero">
          <div className="hero-dots" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></div>
          <div className="wrap hero-grid">
            <div className="hero-copy">
              <span className="hero-badge"><i aria-hidden="true"></i> PDV para restaurante e lanchonete</span>
              <h1>Seu caixa.<br />Sua loja.<br /><span className="hl">Seu controle.</span></h1>
              <p className="lead">Frente de caixa no navegador, estoque que baixa sozinho a cada venda e fechamento que aponta sobra e falta. Por R$ 120/mês fixos, sem taxa por venda.</p>
              <div className="hero-ctas">
                {isLoggedIn ? (
                  <AcessarPainelButton panelPath={panelPath} className="btn btn-orange btn-shine">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                  </AcessarPainelButton>
                ) : (
                  <Link className="btn btn-orange btn-shine" to="/cadastro-lojista">Testar 7 dias grátis
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                  </Link>
                )}
                <a className="btn btn-outline" href={WHATSAPP_URL} target="_blank" rel="noreferrer">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
                  Falar no WhatsApp</a>
              </div>
              {!isLoggedIn && (
                <p className="hero-login">Já tem uma conta? <Link to="/auth">Entrar</Link></p>
              )}
              <ul className="hero-seals">
                <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>Sem cartão</li>
                <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>Pronto em 10 min</li>
                <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Cancele quando quiser</li>
              </ul>
            </div>

            <div className="mock" aria-label="Exemplo da frente de caixa do ItaSuper">
              <div className="mock-head">
                <span className="title">
                  <span className="dot"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg></span>
                  Frente de caixa
                </span>
                <span className="status"><i aria-hidden="true"></i>Caixa aberto</span>
              </div>
              <div className="mock-items">
                <div className="mock-item">
                  <span className="thumb"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/></svg></span>
                  <span><span className="name">Marmita P — Frango</span><br /><span className="qty">1 unidade</span></span>
                  <span className="price">R$ 18,00</span>
                </div>
                <div className="mock-item">
                  <span className="thumb"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 8h1a4 4 0 1 1 0 8h-1"/><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><path d="M6 2v2M10 2v2M14 2v2"/></svg></span>
                  <span><span className="name">Suco natural 500ml</span><br /><span className="qty">1 unidade</span></span>
                  <span className="price">R$ 8,00</span>
                </div>
              </div>
              <div className="mock-line"><span>Subtotal</span><span>R$ 26,00</span></div>
              <div className="mock-line"><span>Desconto 5%</span><span className="disc">−R$ 1,30</span></div>
              <div className="mock-total"><span className="label">Total</span><span className="value">R$ 24,70</span></div>
              <div className="pay-btns" role="group" aria-label="Forma de pagamento">
                <button type="button" className="pay-btn" data-pay="dinheiro">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 12h.01M18 12h.01"/></svg>
                  Dinheiro</button>
                <button type="button" className="pay-btn" data-pay="cartao">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>
                  Cartão</button>
                <button type="button" className="pay-btn" data-pay="pix">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5L13 2z"/></svg>
                  Pix</button>
              </div>
              <button type="button" className="receive-btn" id="receiveBtn">Receber R$ 24,70</button>
              <p className="pay-note" id="payNote">Toque numa forma de pagamento: <strong>você recebe na sua maquininha ou no seu Pix</strong> — o PDV só registra a venda e fecha a conta do dia.</p>
            </div>
          </div>
          <a className="scroll-cue" id="scrollCue" href="#numeros">Continue descendo
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg>
          </a>
        </div>

        {/* Métricas */}
        <div className="wrap metrics" id="numeros">
          <div className="metrics-card">
            <div className="metric">
              <div className="big">R$ <span data-count="120">120</span><span className="unit">/mês</span></div>
              <div className="cap">fixos, sem surpresa no boleto</div>
            </div>
            <div className="metric">
              <div className="big"><span data-count="7">7</span> dias <span className="unit">grátis</span></div>
              <div className="cap">sem cartão, sem compromisso</div>
            </div>
            <div className="metric">
              <div className="big">R$ <span data-count="0">0</span> <span className="unit">por venda</span></div>
              <div className="cap">vendeu mais, paga o mesmo</div>
            </div>
          </div>
        </div>

        {/* Segmentos */}
        <div className="wrap segments">
          <div className="segments-card">
            <div className="segment">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 11h.01M11 15h.01M16 16h.01M2 16.6A20 20 0 0 1 18 2.2"/><path d="M5.7 5.7a20 20 0 0 0 12.6 12.6L22 22 2 2l3.7 3.7z"/></svg>
              <span>Pizzarias</span>
            </div>
            <div className="segment">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5a9 9 0 0 1 9 5H3a9 9 0 0 1 9-5z"/><path d="M3 14h18"/><path d="M5 18a7 7 0 0 0 14 0H5z"/></svg>
              <span>Lanches</span>
            </div>
            <div className="segment">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m2 7 4.4-4h11.2L22 7"/><path d="M2 7v3a3 3 0 0 0 6 0 3 3 0 0 0 8 0 3 3 0 0 0 6 0V7"/><path d="M4 12v9h16v-9"/><path d="M9 21v-6h6v6"/></svg>
              <span>Mercados</span>
            </div>
            <div className="segment">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1"/><path d="M2 21h20"/><path d="M7 8v2M12 8v2M17 8v2M7 4h.01M12 4h.01M17 4h.01"/></svg>
              <span>Docerias</span>
            </div>
            <div className="segment">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 11h1a3 3 0 0 1 0 6h-1"/><path d="M9 12v6"/><path d="M13 12v6"/><path d="M5 3v18h12V3"/><path d="M5 7h12"/></svg>
              <span>Bares</span>
            </div>
            <div className="segment">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
              <span>Loja física</span>
            </div>
          </div>
        </div>

        {/* Dois pilares */}
        <section className="white">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Dois problemas, um sistema</p>
              <h2>Vender rápido. <span className="hl">Fechar sem desvio.</span></h2>
              <p>É no balcão que a fila anda — e é no fechamento que o dinheiro some. O PDV cuida dos dois lados do dia.</p>
            </div>
            <div className="pillars">
              <article className="pillar">
                <img className="photo photo-atendente" src="/home/atendente-balcao.webp" width={1200} height={800} loading="lazy" decoding="async" alt="Atendente sorrindo enquanto registra uma venda no balcão de uma lanchonete" />
                <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5L13 2z"/></svg></span>
                <h3>Venda no balcão</h3>
                <p>Frente de caixa no navegador, sem instalar nada. Busca o produto, lança, recebe — com troco calculado sozinho e conta dividida por pessoa quando a mesa pede.</p>
                <span className="seal"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Mesas e comandas incluídas</span>
              </article>
              <article className="pillar featured">
                <img className="photo photo-casal" src="/home/casal-pizzaria-caixa.webp" width={1200} height={800} loading="lazy" decoding="async" alt="Casal dono de pizzaria sorrindo no balcão ao fechar o caixa no fim do dia" />
                <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 13c0 5-3.5 7.5-7.7 9a.6.6 0 0 1-.6 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.2-2.7a1.2 1.2 0 0 1 1.6 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></svg></span>
                <h3>Fechamento sem desvio</h3>
                <p>Cada operador entra com seu PIN e cada venda fica registrada no nome dele. No fim do dia, o fechamento cego mostra o que deveria ter no caixa — sobra ou falta, aparece.</p>
                <span className="seal"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Auditoria de cancelamentos e descontos</span>
              </article>
            </div>
            <p className="practice"><strong>Exemplo:</strong> se some 1,5% do faturamento entre erro, desconto sem registro e venda não lançada, uma loja que fatura R$ 20 mil/mês perde <span className="hl">R$ 300 todo mês</span> — quase 3x o preço do PDV.</p>
          </div>
        </section>

        {/* A diferença */}
        <section>
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">A diferença</p>
              <h2>Do caderno pro <span className="hl">controle de verdade</span></h2>
              <p>O caderno deu conta até aqui. O problema é o que ele não mostra: quem vendeu, o que saiu do estoque e quanto deveria ter no caixa.</p>
            </div>
            <div className="versus">
              <div className="versus-head">
                <div className="before">Antes, no caderno</div>
                <div className="after">Depois, no ItaSuper</div>
              </div>
              <div className="versus-row">
                <div><svg className="x" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Não dá pra saber quem vendeu o quê</div>
                <div className="after-cell"><svg className="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Cada venda registrada com operador e PIN</div>
              </div>
              <div className="versus-row">
                <div><svg className="x" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>O dinheiro não bate no fim do dia — e ninguém sabe por quê</div>
                <div className="after-cell"><svg className="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Fechamento cego que aponta sobra e falta na hora</div>
              </div>
              <div className="versus-row">
                <div><svg className="x" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Estoque controlado no olho, falta descobre na hora do pedido</div>
                <div className="after-cell"><svg className="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Baixa automática dos ingredientes pela ficha técnica</div>
              </div>
              <div className="versus-row">
                <div><svg className="x" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Sem saber o que mais vende nem o horário de pico</div>
                <div className="after-cell"><svg className="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Relatórios de horário de pico e curva ABC dos produtos</div>
              </div>
            </div>
          </div>
        </section>

        {/* Recursos */}
        <section className="band" id="recursos">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Recursos</p>
              <h2>Tudo que o caixa precisa, <span className="hl">num lugar só</span></h2>
              <p>Sem módulo pago à parte e sem função escondida atrás de plano maior. O que está aqui vem nos R$ 120.</p>
            </div>
            <div className="bento-layout">
              <article className="big-card">
                <div className="big-top">
                  <h3>Resumo da sua loja</h3>
                  <span className="open-badge"><i aria-hidden="true"></i>Caixa aberto</span>
                </div>
                <p>Acompanhe o dia acontecendo: cada venda entra no resumo na hora, com itens, forma de pagamento e quem operou.</p>
                <div className="mini-sale">
                  <div className="ms-head"><span>Venda nova</span><span className="when">agora</span></div>
                  <p className="ms-items">1× Marmita P — Frango<br />1× Suco natural 500ml</p>
                  <div className="ms-foot"><span className="pay">Pago no Pix da loja</span><span className="total">R$ 24,70</span></div>
                </div>
                <div className="chips">
                  <span className="chip">Estoque <b>baixou sozinho</b></span>
                  <span className="chip">Operador <b>registrado</b></span>
                  <span className="chip">Taxa por venda <b>R$ 0</b></span>
                </div>
              </article>
              <ul className="bento" id="bento">
              <li>
                <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5L13 2z"/></svg></span>
                <h3>Venda em segundos</h3>
                <p>Troco automático, desconto com registro e conta dividida por pessoa.</p>
              </li>
              <li>
                <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg></span>
                <h3>Ficha técnica vira estoque</h3>
                <p>Vendeu a marmita, baixa o arroz, o frango e a embalagem. Sem contar na mão.</p>
              </li>
              <li>
                <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 13c0 5-3.5 7.5-7.7 9a.6.6 0 0 1-.6 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.2-2.7a1.2 1.2 0 0 1 1.6 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></svg></span>
                <h3>Fechamento anti-desvio</h3>
                <p>Fechamento cego: o operador declara, o sistema confere e aponta a diferença.</p>
              </li>
              <li>
                <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m2 2 20 20"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 4.17-2.65"/><path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"/><path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"/><path d="M5 13a10 10 0 0 1 5.24-2.76"/><path d="M12 20h.01"/></svg></span>
                <h3>Se a internet cair, tem fila</h3>
                <p>A venda pode ficar numa fila no aparelho e tenta sincronizar quando a conexão volta. É uma ajuda, não uma garantia: se o aparelho desligar ou a fila encher, a venda pode não chegar.</p>
              </li>
              <li className="wide">
                <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>
                <h3>Operadores com PIN</h3>
                <p>Cada funcionário com seu acesso e suas permissões. Cancelou ou deu desconto, fica registrado quem foi.</p>
              </li>
              <li className="wide">
                <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg></span>
                <h3>Relatórios que decidem</h3>
                <p>Horário de pico, curva ABC e o que realmente dá lucro — pra montar escala e cardápio com número, não com achismo.</p>
              </li>
              </ul>
            </div>
            <p className="drag-hint">Arraste pro lado pra ver todos <span className="arrow" aria-hidden="true">→</span></p>
          </div>
        </section>

        {/* Como funciona */}
        <section className="white" id="como-funciona">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Como funciona</p>
              <h2>Do cadastro ao primeiro fechamento <span className="hl">em um dia</span></h2>
              <p>Sem visita de técnico, sem equipamento novo. Se o computador abre o navegador, ele vira seu caixa.</p>
            </div>
            <div className="steps-card">
              <ol className="steps">
                <li>
                  <span className="num">1</span>
                  <h3>Crie a conta e teste grátis</h3>
                  <p>7 dias de PDV completo, sem pedir cartão. Se não servir, é só não continuar.</p>
                </li>
                <li>
                  <span className="num">2</span>
                  <h3>Cadastre os produtos</h3>
                  <p>Você cadastra em minutos — ou manda o cardápio no WhatsApp que a gente ajuda a montar.</p>
                </li>
                <li>
                  <span className="num">3</span>
                  <h3>Abra o caixa e venda</h3>
                  <p>Cada operador entra com seu PIN e a venda já nasce registrada, com estoque baixando.</p>
                </li>
                <li>
                  <span className="num">4</span>
                  <h3>Feche o dia batendo</h3>
                  <p>O fechamento mostra o que entrou em dinheiro, cartão e Pix. Sobra ou falta, você vê na hora.</p>
                </li>
              </ol>
              <p className="steps-final">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>
                No 8º dia, só continua se você quiser: R$ 120/mês fixos, sem cobrança surpresa e sem fidelidade.
              </p>
            </div>
          </div>
        </section>

        {/* Transparência */}
        <section>
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Transparência</p>
              <h2>Quanto custa, <span className="hl">sem letra miúda</span></h2>
              <p>Três coisas que você precisa saber antes de testar. O resto é conversa.</p>
            </div>
            <div className="costs">
              <article className="cost">
                <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg></span>
                <h3>Seu plano</h3>
                <p>7 dias grátis sem cartão. Depois, R$ 120/mês fixos — e cancele quando quiser, sem multa e sem fidelidade.</p>
                <p className="example">Testou, não serviu? <span className="hl">Não paga nada.</span> Seus dados ficam guardados se um dia voltar.</p>
              </article>
              <article className="cost">
                <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 12h.01M18 12h.01"/></svg></span>
                <h3>Sem taxa por venda</h3>
                <p>Você recebe na sua maquininha ou no seu Pix, direto. O PDV registra a forma de pagamento e fecha o caixa — não fica com um centavo da venda. Pix e cartão são manuais, sem conciliação automática, e o cupom é não fiscal: não emitimos nota fiscal nem NFC-e.</p>
                <p className="example">Vendeu R$ 100, <span className="green">fica R$ 100</span> na sua conta.</p>
              </article>
              <article className="cost">
                <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 6h8"/><path d="M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 19h.01M12 19h.01M16 19h.01"/></svg></span>
                <h3>A conta</h3>
                <p>Menos de R$ 4 por dia. Venda R$ 10 mil ou R$ 100 mil no mês: a mensalidade é a mesma. Faça a conta com o seu faturamento:</p>
                <div className="slider-box">
                  <label htmlFor="revenue">Sua loja fatura por mês</label>
                  <div className="readout" id="revenueOut">R$ <span>20.000</span></div>
                  <input type="range" id="revenue" min="5000" max="100000" step="1000" defaultValue={20000} aria-describedby="sliderVerdict" />
                  <div className="slider-result">
                    <div className="row"><span>Se some 1,5% no caixa (exemplo)</span><span className="v loss" id="lossOut">−R$ 300/mês</span></div>
                    <div className="row"><span>ItaSuper PDV</span><span className="v pdv">R$ 120/mês</span></div>
                  </div>
                  <p className="slider-verdict" id="sliderVerdict">O que some é 2,5x o preço do PDV.</p>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* Comparativo */}
        <section className="band">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Comparativo</p>
              <h2>ItaSuper, caderno <span className="hl">ou planilha?</span></h2>
              <p>Sem rodeio: o que cada um faz — e o que não faz — pelo seu caixa.</p>
            </div>
            <div className="compare">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Recurso</th>
                    <th scope="col" className="brand">ItaSuper</th>
                    <th scope="col" className="dim">Caderno</th>
                    <th scope="col" className="dim">Planilha</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Registro de quem vendeu</td>
                    <td className="brand"><span className="cell"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Com PIN</span></td>
                    <td><span className="cell"><svg className="no" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Não</span></td>
                    <td><span className="cell"><svg className="no" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Manual</span></td>
                  </tr>
                  <tr>
                    <td>Baixa de estoque</td>
                    <td className="brand"><span className="cell"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Automática</span></td>
                    <td><span className="cell"><svg className="no" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>No olho</span></td>
                    <td><span className="cell"><svg className="no" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Manual</span></td>
                  </tr>
                  <tr>
                    <td>Fechamento de caixa</td>
                    <td className="brand"><span className="cell"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Cego, com diferença</span></td>
                    <td><span className="cell"><svg className="no" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Na calculadora</span></td>
                    <td><span className="cell"><svg className="no" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Se preencher</span></td>
                  </tr>
                  <tr>
                    <td>Relatórios</td>
                    <td className="brand"><span className="cell"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Pico e curva ABC</span></td>
                    <td><span className="cell"><svg className="no" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Não</span></td>
                    <td><span className="cell"><svg className="no" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Você monta</span></td>
                  </tr>
                  <tr>
                    <td>Sem internet</td>
                    <td className="brand"><span className="cell"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Fila no aparelho, sem garantia</span></td>
                    <td><span className="cell"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Sim</span></td>
                    <td><span className="cell"><svg className="no" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Depende</span></td>
                  </tr>
                  <tr>
                    <td>Custo por venda</td>
                    <td className="brand"><span className="cell"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>R$ 0</span></td>
                    <td><span className="cell"><svg className="no" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>O que some</span></td>
                    <td><span className="cell"><svg className="no" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>Seu tempo</span></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* Planos */}
        <section className="white" id="planos">
          <div className="wrap">
            <div className="plans-head">
              <div className="sec-head">
                <p className="eyebrow">Planos</p>
                <h2>Um preço. <span className="hl">Sem pegadinha.</span></h2>
                <p>Comece pelo PDV hoje. O delivery entra quando estiver pronto — sem você pagar por promessa.</p>
              </div>
              <Link className="btn btn-outline btn-pill" to="/planos">Ver todos os planos</Link>
            </div>
            <div className="plans">
              <article className="plan-main">
                <span className="plan-badge">7 dias grátis</span>
                <h3>Somente PDV</h3>
                <p className="plan-sub">Pra quem vende no balcão e quer o caixa sob controle.</p>
                <div className="plan-price"><span className="value">R$ 120</span><span className="per">/mês fixos</span></div>
                <ul className="plan-list">
                  <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Frente de caixa completa no navegador</li>
                  <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Estoque com baixa automática</li>
                  <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Ficha técnica dos produtos</li>
                  <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Fechamento anti-fraude, com sobra e falta</li>
                  <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Operadores com PIN e auditoria</li>
                  <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Relatórios de pico e curva ABC</li>
                  <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Mesas e comandas</li>
                </ul>
                {isLoggedIn ? (
                  <AcessarPainelButton panelPath={panelPath} className="btn btn-orange" />
                ) : (
                  <Link className="btn btn-orange" to="/cadastro-lojista">Testar 7 dias grátis</Link>
                )}
                <p className="plan-micro">Sem cartão · Sem taxa por venda · Cancele quando quiser</p>
              </article>
              <article className="plan-soon">
                <span className="soon-tag">Em breve</span>
                <h3>Essencial — delivery</h3>
                <p>Delivery com a sua entrega, sem pagar por promessa. Ainda estamos preparando — quando abrir, quem está na lista fica sabendo primeiro.</p>
                <ul className="soon-list">
                  <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Cardápio online e link da sua loja</li>
                  <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Pedidos com entregador próprio</li>
                  <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>Pix Direto: 100% na conta da loja</li>
                </ul>
                <p className="soon-price">R$ 89,90/mês <span>+ R$ 0,99 por entrega</span>, paga pelo cliente.</p>
                <div className="btn-wrap">
                  <a className="btn btn-outline" href={WAITLIST_WHATSAPP_URL} target="_blank" rel="noreferrer">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
                    Entrar na lista de espera</a>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="duvidas">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Dúvidas</p>
              <h2>Perguntaram, <span className="hl">a gente responde</span></h2>
              <p>As dúvidas de quem está saindo do caderno — respondidas direto, sem enrolação.</p>
            </div>
            <div className="faq-card">
              <details>
                <summary>Como funciona o teste grátis?<span className="chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg></span></summary>
                <p className="answer">Você cria a conta e usa o <strong>PDV completo por 7 dias, sem cadastrar cartão</strong>. No 8º dia, só continua se quiser assinar os R$ 120/mês. Se não assinar, o acesso pausa e seus dados ficam guardados — nada é cobrado sem você decidir.</p>
              </details>
              <details>
                <summary>Sou ruim com tecnologia. Vou conseguir usar?<span className="chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg></span></summary>
                <p className="answer">Se você usa WhatsApp, usa o PDV. A tela de venda foi feita pra ser rápida e óbvia: busca o produto, lança, recebe. E no cadastro dos produtos, você pode <strong>mandar o cardápio no WhatsApp</strong> que a gente ajuda a montar.</p>
              </details>
              <details>
                <summary>Meu caderno já funciona. Pra que mudar?<span className="chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg></span></summary>
                <p className="answer">Se o caixa sempre bate, o estoque nunca falta e você sabe exatamente o que mais vende, o caderno está dando conta. O PDV entra quando uma dessas respostas é "não sei": <strong>quem vendeu, quanto deveria ter no caixa e o que saiu do estoque</strong> passam a ter resposta todo dia.</p>
              </details>
              <details>
                <summary>E se a internet cair no meio do movimento?<span className="chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg></span></summary>
                <p className="answer">A venda pode ficar numa <strong>fila no aparelho</strong> e tenta sincronizar quando a conexão volta. Sendo direto: é uma ajuda, <strong>não uma garantia</strong> — se o aparelho desligar, a fila encher ou o app fechar, a venda pode não chegar. Pra movimento forte, o certo é ter internet estável no caixa.</p>
              </details>
              <details>
                <summary>O que é ficha técnica? Preciso montar?<span className="chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg></span></summary>
                <p className="answer">É a receita do produto: marmita leva tanto de arroz, tanto de frango, uma embalagem. Montando uma vez, <strong>cada venda baixa os ingredientes do estoque sozinha</strong>. É opcional — sem ficha, o PDV controla o produto pronto do mesmo jeito.</p>
              </details>
              <details>
                <summary>O Pix e o cartão são automáticos? E a nota fiscal?<span className="chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg></span></summary>
                <p className="answer">Não — e é melhor saber antes de assinar. <strong>Pix manual e cartão manual:</strong> o cliente paga no seu Pix ou na sua maquininha, você confere o recebimento lá e o PDV só registra a venda, <strong>sem conciliação automática</strong> e sem gerar QR Code de Pix. O cupom é <strong>não fiscal</strong>: o ItaSuper <strong>não emite nota fiscal nem NFC-e</strong>. Se a sua loja precisa emitir nota, isso continua por fora do ItaSuper.</p>
              </details>
              <details>
                <summary>Tem fidelidade ou multa pra cancelar?<span className="chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg></span></summary>
                <p className="answer">Não. <strong>Sem fidelidade, sem multa, sem taxa de cancelamento.</strong> Você cancela quando quiser e seus dados ficam guardados caso um dia queira voltar.</p>
              </details>
              <details>
                <summary>Funciona com mais de um caixa?<span className="chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg></span></summary>
                <p className="answer">Sendo direto: hoje o PDV é pensado pra <strong>um caixa por loja</strong>, com vários operadores se revezando nele, cada um com seu PIN. Se a sua operação precisa de dois caixas ao mesmo tempo, fale com a gente antes de assinar pra não comprar errado.</p>
              </details>
              <details>
                <summary>Meus dados ficam seguros?<span className="chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg></span></summary>
                <p className="answer">Sim. Cada operador entra com seu PIN, você controla quem pode cancelar venda ou dar desconto, e <strong>tudo fica registrado na auditoria</strong>. Os dados da loja são seus — o ItaSuper não vende nem compartilha.</p>
              </details>
            </div>
          </div>
        </section>

        {/* CTA final */}
        <section className="white final-section" id="cta-final">
          <div className="wrap">
            <div className="final-card">
              <img className="final-photo" src="/home/lojista-lanchonete.webp" width={1200} height={800} loading="lazy" decoding="async" alt="Dona de lanchonete sorrindo atrás do balcão, com o celular na mão e a vitrine de salgados ao lado" />
              <p className="eyebrow">Comece hoje</p>
              <h2>Teste 7 dias. <span className="hl">O caixa decide.</span></h2>
              <p>Sem cartão, sem instalar nada e sem compromisso. Se em uma semana o fechamento não ficar mais claro, você não paga nada.</p>
              <div className="final-btns">
                {isLoggedIn ? (
                  <AcessarPainelButton panelPath={panelPath} className="btn btn-orange">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                  </AcessarPainelButton>
                ) : (
                  <Link className="btn btn-orange" to="/cadastro-lojista">Testar 7 dias grátis
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                  </Link>
                )}
                <a className="btn btn-outline" href={WHATSAPP_URL} target="_blank" rel="noreferrer">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
                  Falar no WhatsApp</a>
              </div>
              <p className="final-micro">Sem cartão · Sem taxa por venda · Cancele quando quiser</p>
            </div>
          </div>
        </section>
      </main>

      <footer>
        <div className="wrap">
          <div className="footer-top">
            <div className="footer-brand">
              <img src="/itasuper-logo-horizontal.webp?v=2" alt="ItaSuper" />
              <p>PDV para restaurante e lanchonete</p>
            </div>
            <nav className="footer-links" aria-label="Links do rodapé">
              <Link to="/planos">Planos</Link>
              <Link to="/termos-de-uso">Termos</Link>
              <Link to="/politica-de-privacidade">Privacidade</Link>
              <Link to="/cookies">Cookies</Link>
              <a href={WHATSAPP_URL} target="_blank" rel="noreferrer">Contato</a>
            </nav>
          </div>
          <div className="footer-legal"><span>ItaSuper © 2026</span><span>RENNER VINICIUS DIAS (MEI) — CNPJ 66.155.289/0001-26 — Itatinga/SP</span><span>R$ 120/mês fixos, sem taxa por venda</span></div>
        </div>
      </footer>

    </div>
  );
}
