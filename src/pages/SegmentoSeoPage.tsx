import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Helmet } from "react-helmet-async";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import {
  PRECO_MENSAL,
  PAGINAS_DOR_SEO,
  SEGMENTOS_SEO,
  WHATSAPP_URL,
  segmentoPorSlug,
  type SegmentoSeo,
} from "@/pages/seo/segmentosSeo";
import "./pdv-home.css";
import "./seo-segmentos.css";

const SITE = "https://www.itasuper.com.br";

const fmt = (v: number) =>
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function Ico({
  children,
  size = 22,
  width = 2,
}: {
  children: ReactNode;
  size?: number;
  width?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const CheckIco = ({ size = 16 }: { size?: number }) => (
  <Ico size={size} width={2.8}>
    <path d="M20 6 9 17l-5-5" />
  </Ico>
);

const WhatsIco = ({ size = 18 }: { size?: number }) => (
  <Ico size={size} width={2.1}>
    <path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2.1-5.4A8.5 8.5 0 1 1 21 11.5Z" />
    <path d="M9 9.5c.5 2.5 3 5 5.5 5.5l1-1.5 2.5 1c-.3 1.2-1.3 2-2.6 1.9C10.6 15.9 8.1 13.4 7.6 8.6 7.5 7.3 8.3 6.3 9.5 6L10.5 8.5 9 9.5Z" />
  </Ico>
);

/**
 * Botão "Acessar painel" de quem está logado, igual à home nova:
 * enquanto o destino por papel resolve em segundo plano, renderiza
 * desabilitado (sem href chutado); resolvido, vira o link laranja.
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

function SairButton({
  className,
  signingOut,
  onSignOut,
}: {
  className: string;
  signingOut: boolean;
  onSignOut: () => void;
}) {
  return (
    <button type="button" className={className} onClick={onSignOut} disabled={signingOut}>
      {signingOut ? "Saindo…" : "Sair"}
    </button>
  );
}

/* ---------- rotina do segmento vendendo sozinha (demonstração) ---------- */

const PAYMENTS = ["Dinheiro", "Pix", "Cartão"] as const;
type Payment = (typeof PAYMENTS)[number];

function FrenteDeCaixaDemo({ segmento }: { segmento: SegmentoSeo }) {
  const produtos = segmento.demoProdutos;
  const [reduced] = useState(prefersReducedMotion);
  // Sem animação (prefers-reduced-motion), a venda já nasce montada.
  const [cart, setCart] = useState<Record<number, number>>(() => {
    if (!reduced) return {};
    const inicial: Record<number, number> = {};
    segmento.demoSequencia.forEach((i) => {
      inicial[i] = (inicial[i] || 0) + 1;
    });
    return inicial;
  });
  const [pay, setPay] = useState<Payment>(() =>
    reduced ? segmento.demoPagamento : "Dinheiro",
  );
  const [done, setDone] = useState(false);
  const [doneText, setDoneText] = useState(segmento.demoRodape);
  const [hint, setHint] = useState(() =>
    reduced
      ? "Toque nos produtos pra montar uma venda"
      : "Olha ele vendendo sozinho — toque pra testar você",
  );
  const [ready, setReady] = useState(false);
  const [tapIdx, setTapIdx] = useState<number | null>(null);
  const [payTap, setPayTap] = useState<Payment | null>(null);
  const [lastChanged, setLastChanged] = useState<number | null>(null);

  const totalDe = (c: Record<number, number>) =>
    Object.keys(c).reduce((acc, k) => acc + produtos[Number(k)].preco * c[Number(k)], 0);
  const total = totalDe(cart);
  const [shownTotal, setShownTotal] = useState(() =>
    reduced ? totalDe(cart) : 0,
  );
  const cartKeys = Object.keys(cart)
    .map(Number)
    .filter((k) => cart[k] > 0);

  const cartRef = useRef(cart);
  const payRef = useRef(pay);
  const autoRef = useRef(!reduced);
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const shownRef = useRef(shownTotal);

  const updateCart = (next: Record<number, number>) => {
    cartRef.current = next;
    setCart(next);
  };
  const updatePay = (next: Payment) => {
    payRef.current = next;
    setPay(next);
  };

  // Total contando até o valor, sem pular.
  useEffect(() => {
    if (reduced) {
      shownRef.current = total;
      setShownTotal(total);
      return;
    }
    const from = shownRef.current;
    let raf = 0;
    let start: number | null = null;
    const frame = (ts: number) => {
      if (!start) start = ts;
      const p = Math.min(1, (ts - start) / 700);
      const v = from + (total - from) * (1 - Math.pow(1 - p, 3));
      shownRef.current = v;
      setShownTotal(v);
      if (p < 1) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [total, reduced]);

  const stopAuto = () => {
    if (!autoRef.current) return;
    autoRef.current = false;
    timersRef.current.forEach(clearTimeout);
    timersRef.current = [];
    setReady(false);
    setHint("Sua vez: toque nos produtos");
  };

  const tapProduct = (i: number) => {
    setTapIdx(i);
    timersRef.current.push(setTimeout(() => setTapIdx(null), 450));
    setLastChanged(i);
    updateCart({ ...cartRef.current, [i]: (cartRef.current[i] || 0) + 1 });
  };

  const finishSale = () => {
    const current = cartRef.current;
    const saleTotal = totalDe(current);
    const items = Object.keys(current).reduce((acc, k) => acc + current[Number(k)], 0);
    const recebido = segmento.demoRecebido;
    const troco =
      payRef.current === "Dinheiro" && recebido && recebido > saleTotal
        ? " Troco de " + fmt(recebido - saleTotal) + "."
        : "";
    setDoneText(
      items +
        (items === 1 ? " item" : " itens") +
        " · " +
        fmt(saleTotal) +
        " em " +
        payRef.current.toLowerCase() +
        "." +
        troco +
        " " +
        segmento.demoRodape,
    );
    setReady(false);
    setDone(true);
  };

  const resetSale = () => {
    updateCart({});
    updatePay("Dinheiro");
    setLastChanged(null);
    setReady(false);
    setDone(false);
  };

  // Modo automático LENTO, igual à home: ~1,35s por item, pausa no
  // total e no cupom. Qualquer toque assume o caixa.
  useEffect(() => {
    if (reduced) return;
    const later = (fn: () => void, ms: number) => {
      timersRef.current.push(setTimeout(fn, ms));
    };
    const autoLoop = () => {
      if (!autoRef.current) return;
      resetSale();
      let t = 1250;
      segmento.demoSequencia.forEach((i) => {
        later(() => tapProduct(i), t);
        t += 1350;
      });
      later(() => {
        setPayTap(segmento.demoPagamento);
        timersRef.current.push(setTimeout(() => setPayTap(null), 450));
        updatePay(segmento.demoPagamento);
      }, t);
      t += 1150;
      later(() => setReady(true), t);
      t += 1300;
      later(() => {
        if (autoRef.current) finishSale();
      }, t);
      // Pausa longa no cupom antes de recomeçar.
      later(() => {
        if (autoRef.current) autoLoop();
      }, t + 6050);
    };
    later(autoLoop, 700);
    const timers = timersRef.current;
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced]);

  return (
    <figure className="demo-figure">
      <div
        className="pdv-shell reveal in"
        style={{ "--d": ".2s" } as CSSProperties}
        role="img"
        aria-label={segmento.demoAlt}
      >
        <div className="pdv-bar">
          <span className="b-dot"></span>
          <span className="b-dot"></span>
          <span className="b-dot"></span>
          <span>{segmento.demoTitulo}</span>
          <span className="live">
            <i></i> Caixa aberto
          </span>
        </div>
        <div className="pdv-body">
          {!done && (
            <div>
              <p className="pdv-hint">
                <Ico size={15} width={2.2}>
                  <path d="M9 11.5V6a2 2 0 1 1 4 0v5" />
                  <path d="M13 10a2 2 0 1 1 4 0v1" />
                  <path d="M17 11a2 2 0 1 1 4 0v3a7 7 0 0 1-7 7h-1a7 7 0 0 1-6-3.3L4.6 13a2 2 0 0 1 3.4-2L9 12.5" />
                </Ico>{" "}
                <span>{hint}</span>
              </p>
              <div className="prod-grid">
                {produtos.map((p, i) => (
                  <button
                    key={p.nome}
                    type="button"
                    className={"prod" + (tapIdx === i ? " tap" : "")}
                    onClick={() => {
                      stopAuto();
                      tapProduct(i);
                    }}
                  >
                    <span className="p-name">{p.nome}</span>
                    <span className="p-price">{fmt(p.preco)}</span>
                  </button>
                ))}
              </div>
              <div className="cart">
                {cartKeys.length === 0 ? (
                  <p className="cart-empty">Nenhum item ainda.</p>
                ) : (
                  cartKeys.map((k) => {
                    const p = produtos[k];
                    const q = cart[k];
                    const isNew = k === lastChanged;
                    return (
                      <div
                        key={k}
                        className={"cart-row" + (isNew && q === 1 ? " new" : "")}
                      >
                        <span className={"qty" + (isNew && q > 1 ? " bump" : "")}>
                          {q}×
                        </span>
                        <span className="c-name">{p.nome}</span>
                        <span className="c-val">{fmt(p.preco * q)}</span>
                        <button
                          type="button"
                          className="rm"
                          aria-label={"Tirar um " + p.nome}
                          onClick={() => {
                            stopAuto();
                            updateCart({
                              ...cartRef.current,
                              [k]: Math.max(0, (cartRef.current[k] || 0) - 1),
                            });
                          }}
                        >
                          −
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
              <div className="pay-row" role="group" aria-label="Forma de pagamento">
                {PAYMENTS.map((name) => (
                  <button
                    key={name}
                    type="button"
                    className={"pay-chip" + (payTap === name ? " tap" : "")}
                    aria-pressed={pay === name}
                    onClick={() => {
                      stopAuto();
                      updatePay(name);
                    }}
                  >
                    {name}
                  </button>
                ))}
              </div>
              {pay === "Dinheiro" && segmento.demoRecebido && total > 0 && (
                <p className="demo-troco">
                  Recebido {fmt(segmento.demoRecebido)} · troco{" "}
                  <b>{fmt(Math.max(0, segmento.demoRecebido - total))}</b>
                </p>
              )}
              <div className="pdv-total">
                <span className="t-label">Total da venda</span>
                <span className="t-val">{fmt(shownTotal)}</span>
              </div>
              <button
                type="button"
                className={"btn btn-primary pdv-finish" + (ready ? " ready" : "")}
                disabled={cartKeys.length === 0}
                onClick={() => {
                  stopAuto();
                  finishSale();
                }}
              >
                {cartKeys.length ? "Finalizar venda · " + fmt(total) : "Finalizar venda"}
              </button>
            </div>
          )}
          {done && (
            <div className="pdv-done show">
              <svg className="check-draw" viewBox="0 0 52 52" aria-hidden="true">
                <circle cx="26" cy="26" r="24" />
                <path d="M15 27l7.5 7.5L37 19" />
              </svg>
              <h3>Venda registrada</h3>
              <p>{doneText}</p>
              <div className="receipt-slot" aria-hidden="true">
                <div className="receipt">
                  <div className="r-head">
                    ItaSuper PDV
                    <br />
                    cupom não fiscal
                  </div>
                  {cartKeys.map((k) => (
                    <div className="r-row" key={k}>
                      <span>
                        {cart[k]}× {produtos[k].nome}
                      </span>
                      <span>{fmt(produtos[k].preco * cart[k])}</span>
                    </div>
                  ))}
                  <div className="r-row r-total">
                    <span>Total · {pay}</span>
                    <span>{fmt(total)}</span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  stopAuto();
                  resetSale();
                }}
              >
                Fazer outra venda
              </button>
            </div>
          )}
        </div>
      </div>
      <figcaption className="demo-note">
        Demonstração com dados de exemplo — não é print de cliente.
      </figcaption>
    </figure>
  );
}

/**
 * Página pública de segmento (SEO) como página de vendas, no
 * estilo da home nova do PDV: mesma identidade branco e laranja,
 * mesma lógica visitante/logado, conteúdo nascendo visível.
 * Não toca em PDV, trial, cobrança, banco nem na home do delivery.
 */
export default function SegmentoSeoPage({ slug }: { slug: string }) {
  const segmento = segmentoPorSlug(slug);
  const { user, loading: authLoading, signOut } = useAuth();
  const [panelPath, setPanelPath] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [stickyShow, setStickyShow] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [printOpen, setPrintOpen] = useState(false);
  const printOpenRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const isLoggedIn = !!user;

  const url = `${SITE}${segmento.path}`;
  const ogImage = `${SITE}${segmento.ogImage}`;
  const whatsapp = `${WHATSAPP_URL}?text=${encodeURIComponent(segmento.whatsappTexto)}`;
  const outros = [...SEGMENTOS_SEO, ...PAGINAS_DOR_SEO].filter((s) => s.slug !== segmento.slug);
  const [h1Antes, h1Depois] = segmento.h1.split(segmento.h1Destaque);

  const softwareLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "ItaSuper PDV",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url,
    description: segmento.description,
    offers: {
      "@type": "Offer",
      price: String(PRECO_MENSAL),
      priceCurrency: "BRL",
      description: `R$ ${PRECO_MENSAL}/mês fixos, sem taxa por venda e sem fidelidade`,
    },
  };
  const faqLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: segmento.faqs.map((faq) => ({
      "@type": "Question",
      name: faq.pergunta,
      acceptedAnswer: { "@type": "Answer", text: faq.resposta },
    })),
  };

  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Início", item: SITE },
      { "@type": "ListItem", position: 2, name: segmento.nome, item: url },
    ],
  };

  // Manrope já vem do index.html; Poppins (títulos da home) entra
  // por aqui, na mesma origem de fontes que a CSP já libera.
  useEffect(() => {
    if (document.getElementById("pdv-home-fonts")) return;
    const link = document.createElement("link");
    link.id = "pdv-home-fonts";
    link.rel = "stylesheet";
    link.href =
      "https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&family=Poppins:wght@500;600;700&display=swap";
    document.head.appendChild(link);
  }, []);

  // Visitante/logado igual à home nova: ninguém é redirecionado;
  // só resolve, em segundo plano, o destino do "Acessar painel"
  // pelo papel. A página renderiza na hora, sem spinner.
  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setPanelPath(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { data: adminRole } = await supabase
          .from("user_roles")
          .select("role")
          .eq("user_id", user.id)
          .eq("role", "admin")
          .maybeSingle();
        if (cancelled) return;
        if (adminRole) {
          setPanelPath("/admin");
          return;
        }
        const { data: profile } = await supabase
          .from("profiles")
          .select("role")
          .eq("user_id", user.id)
          .maybeSingle();
        if (cancelled) return;
        switch ((profile?.role ?? "") as string) {
          case "admin":
          case "lojista":
          case "lojista_matriz":
          case "lojista_unidade":
            setPanelPath("/admin");
            return;
          case "motoboy":
            setPanelPath("/entregador");
            return;
          case "moderador":
            setPanelPath("/moderador");
            return;
          case "suporte":
            setPanelPath("/suporte");
            return;
          default:
            setPanelPath("/cliente");
            return;
        }
      } catch (error) {
        console.error("SegmentoSeoPage panel path error:", error);
        if (!cancelled) setPanelPath("/cliente");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, authLoading]);

  // "Sair": desloga e a página volta a ser a do visitante, sem sair dela.
  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setMenuOpen(false);
    try {
      await signOut();
      setPanelPath(null);
    } catch (error) {
      console.error("SegmentoSeoPage sign out error:", error);
    } finally {
      setSigningOut(false);
    }
  };

  // Entrada suave ao rolar + contadores, com conteúdo visível por
  // padrão: nada nasce escondido — a animação só roda quando o
  // bloco se aproxima da tela, e se qualquer mecanismo falhar o
  // card continua cheio (defeito dos cards vazios já visto).
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reduced = prefersReducedMotion();
    const counted = new WeakSet<HTMLElement>();
    const rafs: number[] = [];

    const animateCount = (el: HTMLElement) => {
      const target = parseFloat(el.getAttribute("data-count") || "0");
      const dec = parseInt(el.getAttribute("data-dec") || "0", 10);
      const prefix = el.getAttribute("data-prefix") || "";
      if (reduced) return; // texto final já está no HTML
      let start: number | null = null;
      const frame = (ts: number) => {
        if (!start) start = ts;
        const p = Math.min(1, (ts - start) / 1300);
        const eased = 1 - Math.pow(1 - p, 3);
        el.textContent =
          prefix +
          (target * eased).toLocaleString("pt-BR", {
            minimumFractionDigits: dec,
            maximumFractionDigits: dec,
          });
        if (p < 1) rafs.push(requestAnimationFrame(frame));
      };
      rafs.push(requestAnimationFrame(frame));
    };

    const revealIn = (el: HTMLElement) => {
      el.classList.add("in");
      el.querySelectorAll<HTMLElement>("[data-count]").forEach((c) => {
        if (!counted.has(c)) {
          counted.add(c);
          animateCount(c);
        }
      });
      if (el.hasAttribute("data-count") && !counted.has(el)) {
        counted.add(el);
        animateCount(el);
      }
    };

    const revealEls = Array.from(root.querySelectorAll<HTMLElement>(".reveal:not(.in)"));
    let io: IntersectionObserver | null = null;
    if (!reduced && typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (entries) => {
          entries.forEach((e) => {
            if (e.isIntersecting) {
              revealIn(e.target as HTMLElement);
              io?.unobserve(e.target);
            }
          });
        },
        { threshold: 0, rootMargin: "0px 0px 12% 0px" },
      );
      revealEls.forEach((el) => io?.observe(el));
    } else {
      revealEls.forEach(revealIn);
    }

    // Garantia anti-card-vazio: além do IntersectionObserver, a
    // rolagem e uma verificação periódica revelam tudo que já
    // entrou na tela.
    let tickQueued = false;
    const checkReveals = () => {
      tickQueued = false;
      let pending = 0;
      revealEls.forEach((el) => {
        if (el.classList.contains("in")) return;
        const r = el.getBoundingClientRect();
        if (r.top < window.innerHeight * 1.12 && r.bottom > 0) revealIn(el);
        else pending++;
      });
      return pending;
    };
    const queueCheck = () => {
      if (!tickQueued) {
        tickQueued = true;
        rafs.push(requestAnimationFrame(checkReveals));
      }
    };
    window.addEventListener("scroll", queueCheck, { passive: true });
    window.addEventListener("resize", queueCheck);
    document.addEventListener("visibilitychange", queueCheck);
    checkReveals();
    const revealTimer = setInterval(() => {
      if (checkReveals() === 0) clearInterval(revealTimer);
    }, 500);

    return () => {
      io?.disconnect();
      clearInterval(revealTimer);
      rafs.forEach(cancelAnimationFrame);
      window.removeEventListener("scroll", queueCheck);
      window.removeEventListener("resize", queueCheck);
      document.removeEventListener("visibilitychange", queueCheck);
    };
  }, []);

  // Menu mobile: Esc fecha e tela larga fecha.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    const onResize = () => {
      if (window.innerWidth >= 860) setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  // Barra fixa mobile só depois do hero.
  useEffect(() => {
    const root = rootRef.current;
    const onScroll = () => {
      const hero = root?.querySelector<HTMLElement>(".hero");
      setStickyShow(window.scrollY > (hero ? hero.offsetHeight * 0.8 : 480));
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Imprimir: abre todas as respostas e devolve como estava.
  useEffect(() => {
    const before = () => {
      printOpenRef.current = true;
      setPrintOpen(true);
    };
    const after = () => {
      printOpenRef.current = false;
      setPrintOpen(false);
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);

  const handleFaqToggle = (idx: number, open: boolean) => {
    if (printOpenRef.current) return;
    setOpenFaq((prev) => {
      if (!open && prev !== idx) return prev;
      return open ? idx : null;
    });
  };

  return (
    <div className="pdv-home seo-segmento" ref={rootRef}>
      <Helmet>
        <title>{segmento.title}</title>
        <meta name="description" content={segmento.description} />
        <link rel="canonical" href={url} />
        <meta property="og:type" content="website" />
        <meta property="og:locale" content="pt_BR" />
        <meta property="og:site_name" content="ItaSuper" />
        <meta property="og:title" content={segmento.title} />
        <meta property="og:description" content={segmento.description} />
        <meta property="og:url" content={url} />
        <meta property="og:image" content={ogImage} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={segmento.title} />
        <meta name="twitter:description" content={segmento.description} />
        <meta name="twitter:url" content={url} />
        <meta name="twitter:image" content={ogImage} />
        <script type="application/ld+json">{JSON.stringify(softwareLd)}</script>
        <script type="application/ld+json">{JSON.stringify(faqLd)}</script>
        <script type="application/ld+json">{JSON.stringify(breadcrumbLd)}</script>
      </Helmet>

      <header className={"top" + (menuOpen ? " open" : "")}>
        <div className="wrap top-inner">
          <Link to="/" aria-label="ItaSuper — início">
            <img className="logo" src="/itasuper-logo-horizontal.webp?v=2" alt="ItaSuper" />
          </Link>
          <nav className="main" aria-label="Navegação da página">
            <a href="#como-funciona">Como funciona</a>
            <a href="#recursos">Recursos</a>
            <a href="#preco">Preço</a>
            <a href="#perguntas">Perguntas</a>
          </nav>
          <div className="top-actions">
            {isLoggedIn ? (
              <>
                <SairButton
                  className="btn-link auth-secondary"
                  signingOut={signingOut}
                  onSignOut={handleSignOut}
                />
                <AcessarPainelButton panelPath={panelPath} className="btn btn-primary btn-sm" />
              </>
            ) : (
              <>
                <Link className="btn-link auth-secondary" to="/auth">
                  Entrar
                </Link>
                <Link className="btn btn-primary btn-sm" to="/cadastro-lojista">
                  Testar 7 dias grátis
                </Link>
              </>
            )}
            <button
              type="button"
              className="menu-btn"
              id="menuBtn"
              aria-label={menuOpen ? "Fechar menu" : "Abrir menu"}
              aria-expanded={menuOpen}
              aria-controls="mobileMenu"
              onClick={() => setMenuOpen((v) => !v)}
            >
              <svg className="ico-open" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
              <svg className="ico-close" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </div>
        </div>
        <div className="mobile-menu" id="mobileMenu">
          <div className="wrap">
            <a className="mm-link" href="#como-funciona" onClick={() => setMenuOpen(false)}>Como funciona</a>
            <a className="mm-link" href="#recursos" onClick={() => setMenuOpen(false)}>Recursos</a>
            <a className="mm-link" href="#preco" onClick={() => setMenuOpen(false)}>Preço</a>
            <a className="mm-link" href="#perguntas" onClick={() => setMenuOpen(false)}>Perguntas</a>
            <div className="mm-auth">
              {isLoggedIn ? (
                <>
                  <AcessarPainelButton panelPath={panelPath} className="btn btn-primary" />
                  <SairButton className="btn btn-ghost" signingOut={signingOut} onSignOut={handleSignOut} />
                </>
              ) : (
                <>
                  <Link className="btn btn-primary" to="/cadastro-lojista">Testar 7 dias grátis</Link>
                  <Link className="btn btn-ghost" to="/auth">Entrar</Link>
                </>
              )}
            </div>
          </div>
        </div>
      </header>

      <main id="inicio">
        {/* HERO — dor do segmento + rotina animada */}
        <div className="hero">
          <div className="wrap hero-grid">
            <div>
              <span className="badge reveal in">
                <span className="dot"></span> {segmento.badge}
              </span>
              <h1 className="reveal in" style={{ "--d": ".08s" } as CSSProperties}>
                {h1Antes}
                <span className="hl">{segmento.h1Destaque}</span>
                {h1Depois}
              </h1>
              <p className="sub reveal in" style={{ "--d": ".16s" } as CSSProperties}>
                {segmento.heroSub}
              </p>
              <div className="hero-ctas reveal in" style={{ "--d": ".24s" } as CSSProperties}>
                {isLoggedIn ? (
                  <>
                    <AcessarPainelButton panelPath={panelPath} className="btn btn-primary" />
                    <SairButton className="btn btn-ghost" signingOut={signingOut} onSignOut={handleSignOut} />
                  </>
                ) : (
                  <>
                    <Link className="btn btn-primary" to="/cadastro-lojista">
                      Testar 7 dias grátis
                    </Link>
                    <a className="btn btn-ghost" href={whatsapp} target="_blank" rel="noreferrer">
                      <WhatsIco /> Pedir demonstração
                    </a>
                  </>
                )}
              </div>
              {isLoggedIn ? (
                <p className="hero-note reveal in" style={{ "--d": ".3s" } as CSSProperties}>
                  Você já está logado — seu caixa está te esperando
                </p>
              ) : (
                <p className="hero-note reveal in" style={{ "--d": ".3s" } as CSSProperties}>
                  Sem cartão · depois R$ {PRECO_MENSAL}/mês fixos · sem fidelidade
                </p>
              )}
              <div className="seals reveal in" style={{ "--d": ".38s" } as CSSProperties}>
                {segmento.selos.map((selo) => (
                  <span className="seal" key={selo}>
                    <CheckIco size={18} /> {selo}
                  </span>
                ))}
              </div>
            </div>

            <FrenteDeCaixaDemo segmento={segmento} />
          </div>
        </div>

        {/* PASSOS — carrossel no celular, grade no PC */}
        <section id="como-funciona" className="alt">
          <div className="wrap">
            <div className="sec-head center reveal">
              <p className="kicker">Como funciona</p>
              <h2>{segmento.passosTitulo}</h2>
            </div>
            <ol className="passos-track reveal">
              {segmento.passos.map((passo, indice) => (
                <li className="passo-card" key={passo.titulo}>
                  <span className="passo-num" aria-hidden="true">{indice + 1}</span>
                  <h3>{passo.titulo}</h3>
                  <p>{passo.texto}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* BLOCOS ALTERNADOS — 1 frase + visual */}
        <section id="recursos" style={{ paddingTop: 24, paddingBottom: 24 }}>
          <div className="wrap">
            {segmento.blocos.map((bloco, indice) => (
              <article
                className={"feature reveal" + (indice % 2 === 1 ? " flip" : "")}
                key={bloco.titulo}
              >
                <div className="f-text">
                  <p className="kicker">{bloco.kicker}</p>
                  <h2>{bloco.titulo}</h2>
                  <p>{bloco.texto}</p>
                </div>
                <div className="f-visual seq" aria-hidden="true">
                  <div className="mock-title">
                    <b>{bloco.visualTitulo}</b>
                    <span>{bloco.visualNota}</span>
                  </div>
                  {bloco.linhas.map((linha) => (
                    <div className="mock-row" key={linha.rotulo}>
                      <div className="m-main">
                        <b>{linha.rotulo}</b>
                        <span>{linha.detalhe}</span>
                        {typeof linha.barra === "number" && (
                          <div className="stock-bar">
                            <i style={{ "--w": linha.barra + "%" } as CSSProperties}></i>
                          </div>
                        )}
                      </div>
                      <span className="m-val">{linha.valor}</span>
                    </div>
                  ))}
                  <div className="mock-foot">
                    <CheckIco size={16} />
                    <span>{bloco.rodape}</span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* GUIA — conteúdo próprio do segmento/dor (SEO) */}
        <section className="alt">
          <div className="wrap">
            <div className="sec-head center reveal">
              <p className="kicker">Guia rápido</p>
              <h2>{segmento.guiaTitulo}</h2>
            </div>
            <div className="guia-grid">
              {segmento.guia.map((secao) => (
                <article className="guia-card reveal" key={secao.titulo}>
                  <h3>{secao.titulo}</h3>
                  <p>{secao.texto}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* NÚMEROS VERDADEIROS */}
        <section className="alt">
          <div className="wrap">
            <div className="sec-head center reveal">
              <p className="kicker">Sem número inventado</p>
              <h2>Só o que dá pra conferir no teste</h2>
            </div>
            <div className="stats">
              <div className="stat reveal"><div className="n" data-count="7">7</div><div className="d">dias grátis</div><div className="s">sem pedir cartão</div></div>
              <div className="stat reveal" style={{ "--d": ".1s" } as CSSProperties}><div className="n" data-count="120" data-prefix="R$ ">R$ 120</div><div className="d">por mês, fixo</div><div className="s">um preço só</div></div>
              <div className="stat reveal" style={{ "--d": ".2s" } as CSSProperties}><div className="n">R$ 0</div><div className="d">de taxa por venda</div><div className="s">vendeu, é seu</div></div>
              <div className="stat reveal" style={{ "--d": ".3s" } as CSSProperties}><div className="n">0</div><div className="d">programa pra instalar</div><div className="s">abre no navegador</div></div>
            </div>
          </div>
        </section>

        {/* PREÇO + BLOCO HONESTO */}
        <section id="preco">
          <div className="wrap">
            <div className="sec-head center reveal">
              <p className="kicker">Preço</p>
              <h2>Um preço. Tudo dentro.</h2>
              <p>Sem versão capada pra te empurrar pra outra mais cara.</p>
            </div>

            <div className="price-card reveal">
              <span className="price-tag">PDV ItaSuper</span>
              <div className="price-big">
                <span className="cur">R$</span>
                <span className="val" data-count="120">120</span>
                <span className="per">/mês</span>
              </div>
              {isLoggedIn ? (
                <p className="price-trial">Preço fixo, sem taxa por venda</p>
              ) : (
                <p className="price-trial">Primeiros 7 dias grátis, sem cartão</p>
              )}
              <ul className="price-includes">
                {segmento.incluido.map((item) => (
                  <li key={item}>
                    <CheckIco />
                    {item}
                  </li>
                ))}
              </ul>
              {isLoggedIn ? (
                <AcessarPainelButton panelPath={panelPath} className="btn btn-primary" />
              ) : (
                <Link className="btn btn-primary" to="/cadastro-lojista">
                  Começar os 7 dias grátis
                </Link>
              )}
              {isLoggedIn ? (
                <p className="price-fine">
                  Você já tem conta. O preço segue fixo: R$ {PRECO_MENSAL}/mês, sem taxa por venda.
                </p>
              ) : (
                <p className="price-fine">
                  Não quer continuar? É só não assinar. Nada é cobrado sozinho.
                </p>
              )}
            </div>

            <article className="honest-card reveal" aria-labelledby="ainda-nao-faz">
              <h3 id="ainda-nao-faz">O que ele ainda não faz</h3>
              <p>Melhor saber antes de assinar do que descobrir depois:</p>
              <ul>
                {segmento.naoFaz.map((item) => (
                  <li key={item.slice(0, 40)}>{item}</li>
                ))}
              </ul>
            </article>
          </div>
        </section>

        {/* FAQ DO SEGMENTO */}
        <section id="perguntas" className="alt">
          <div className="wrap">
            <div className="sec-head center reveal">
              <p className="kicker">Perguntas</p>
              <h2>Pergunta de quem tá no balcão</h2>
              <p>Resposta curta e direta — inclusive o que ele ainda não faz.</p>
            </div>
            <div className="faq reveal">
              <div className="faq-group">
                <div className="faq-group-head">
                  <span className="g-num">?</span>
                  <h3>{segmento.nome}</h3>
                  <span>{segmento.faqs.length} perguntas</span>
                </div>
                {segmento.faqs.map((faq, indice) => (
                  <details
                    key={faq.pergunta}
                    open={printOpen || openFaq === indice}
                    onToggle={(e) => handleFaqToggle(indice, e.currentTarget.open)}
                  >
                    <summary>
                      {faq.pergunta}
                      <span className="plus">
                        <Ico size={14} width={2.6}><path d="M12 5v14M5 12h14" /></Ico>
                      </span>
                    </summary>
                    <p className="a">{faq.resposta}</p>
                  </details>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* FECHAMENTO */}
        <section>
          <div className="wrap">
            <div className="closing reveal">
              <img className="logo-big" src="/itasuper-logo-horizontal.webp?v=2" alt="ItaSuper" />
              {isLoggedIn ? (
                <>
                  <h2>
                    Seu caixa está
                    <br />
                    te esperando
                  </h2>
                  <p>Sua loja já está dentro. Abre o painel e volta pro balcão.</p>
                  <AcessarPainelButton panelPath={panelPath} className="btn btn-primary" />
                  <p className="hero-note">Você já está logado · é só abrir o painel e vender</p>
                </>
              ) : (
                <>
                  <h2>
                    Sete dias pra ver
                    <br />
                    seu caixa fechar certo
                  </h2>
                  <p>Vende de verdade por uma semana. Se não convencer, você não pagou nada.</p>
                  <div className="closing-ctas">
                    <Link className="btn btn-primary" to="/cadastro-lojista">
                      Começar os 7 dias grátis
                    </Link>
                    <a className="btn btn-ghost" href={whatsapp} target="_blank" rel="noreferrer">
                      <WhatsIco /> Falar no WhatsApp
                    </a>
                  </div>
                  <p className="hero-note">Sem cartão · sem fidelidade · depois R$ {PRECO_MENSAL}/mês</p>
                </>
              )}
              <nav className="outros" aria-label="Páginas relacionadas">
                <p>Veja também</p>
                <ul>
                  <li>
                    <Link to="/">Página inicial</Link>
                  </li>
                  {outros.map((outro) => (
                    <li key={outro.slug}>
                      <Link to={outro.path}>{outro.nome}</Link>
                    </li>
                  ))}
                  <li>
                    <Link to="/planos">Planos e preços</Link>
                  </li>
                </ul>
              </nav>
            </div>
          </div>
        </section>
      </main>

      <footer>
        <div className="wrap">
          <div className="foot-inner">
            <img className="logo" src="/itasuper-logo-horizontal.webp?v=2" alt="ItaSuper" />
            <nav className="foot-links" aria-label="Links do rodapé">
              <Link to="/planos">Planos</Link>
              <Link to="/termos-de-uso">Termos</Link>
              <Link to="/politica-de-privacidade">Privacidade</Link>
              <Link to="/cookies">Cookies</Link>
              <a href={whatsapp} target="_blank" rel="noreferrer">Contato</a>
            </nav>
            <p>ItaSuper PDV · feito no Brasil</p>
          </div>
          <div className="foot-legal">
            <span>ItaSuper © 2026</span>
            <span>RENNER VINICIUS DIAS (MEI) — CNPJ 66.155.289/0001-26 — Itatinga/SP</span>
            <span>R$ {PRECO_MENSAL}/mês fixos, sem taxa por venda</span>
          </div>
        </div>
      </footer>

      <div className={"sticky-cta" + (stickyShow ? " show" : "")}>
        {isLoggedIn ? (
          <>
            <div className="sc-text">
              <b>Você está logado</b>
              <span>seu caixa te espera no painel</span>
            </div>
            <AcessarPainelButton panelPath={panelPath} className="btn btn-primary" />
          </>
        ) : (
          <>
            <div className="sc-text">
              <b>7 dias grátis</b>
              <span>sem cartão · depois R$ {PRECO_MENSAL}/mês</span>
            </div>
            <Link className="btn btn-primary" to="/cadastro-lojista">
              Testar agora
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
