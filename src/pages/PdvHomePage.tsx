import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import "./pdv-home.css";

/**
 * Home nova do PDV, aprovada pelo Renner em 21/12/2026 a partir do
 * preview-home-pdv-itasuper: branco e laranja, Manrope + Poppins,
 * fonte mobile menor, frente de caixa que vende sozinha em ritmo
 * lento (toque assume), segmentos andando, 5 recursos com mocks
 * animados, números verdadeiros, preço único e FAQ em 5 grupos.
 * Conteúdo nasce visível: animação nenhuma esconde card.
 *
 * A página pública renderiza imediatamente, sem esperar auth/banco
 * (lição de 14/12/2026: o portão antigo prendia a home num spinner
 * eterno com sessão salva e banco inacessível).
 *
 * Home logada (aprovada pelo Renner em 20/12/2026): ninguém é
 * redirecionado ao abrir a home — nem lojista, nem cliente, nem
 * motoboy, nem admin. Quem está logado vê a mesma home com
 * "Acessar painel" (laranja) + "Sair" no topo, no menu mobile, no
 * hero, no preço, no fechamento e na barra fixa, sem botão de
 * cadastro nem "Entrar". O destino do painel resolve em segundo
 * plano pelo papel. Visitante vê "Testar 7 dias grátis" + "Entrar".
 * "Sair" desloga e a home volta a ser a do visitante, sem sair da
 * página.
 */

const WHATSAPP_URL =
  "https://wa.me/5522992796291?text=" +
  encodeURIComponent("Olá! Tenho interesse no PDV do ItaSuper. Pode me passar mais informações?");

const WAITLIST_WHATSAPP_URL =
  "https://wa.me/5522992796291?text=" +
  encodeURIComponent("Olá! Quero entrar na lista de espera do plano Essencial (delivery) do ItaSuper. Me avisa quando liberar?");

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

/* ---------- frente de caixa que vende sozinha ---------- */

const PRODUCTS = [
  { name: "Arroz 5 kg", price: 24.9 },
  { name: "Leite 1 L", price: 5.49 },
  { name: "Café 500 g", price: 18.9 },
  { name: "Refrigerante 2 L", price: 9.99 },
  { name: "Pão de forma", price: 8.5 },
  { name: "Açúcar 1 kg", price: 4.79 },
];
const PAYMENTS = ["Dinheiro", "Pix", "Cartão"] as const;
type Payment = (typeof PAYMENTS)[number];

function FrenteDeCaixa() {
  const [reduced] = useState(prefersReducedMotion);
  // Sem animação (prefers-reduced-motion), a venda já nasce montada.
  const [cart, setCart] = useState<Record<number, number>>(() =>
    reduced ? { 0: 1, 3: 2 } : {},
  );
  const [pay, setPay] = useState<Payment>(() => (reduced ? "Pix" : "Dinheiro"));
  const [done, setDone] = useState(false);
  const [doneText, setDoneText] = useState(
    "Cupom não fiscal pronto e estoque já baixado.",
  );
  const [hint, setHint] = useState(() =>
    reduced
      ? "Toque nos produtos pra montar uma venda"
      : "Olha ele vendendo sozinho — toque pra testar você",
  );
  const [ready, setReady] = useState(false);
  const [tapIdx, setTapIdx] = useState<number | null>(null);
  const [payTap, setPayTap] = useState<Payment | null>(null);
  const [lastChanged, setLastChanged] = useState<number | null>(null);
  const [shownTotal, setShownTotal] = useState(() =>
    reduced ? PRODUCTS[0].price + PRODUCTS[3].price * 2 : 0,
  );

  const cartRef = useRef(cart);
  const payRef = useRef(pay);
  const autoRef = useRef(!reduced);
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const shownRef = useRef(shownTotal);

  const total = Object.keys(cart).reduce(
    (acc, k) => acc + PRODUCTS[Number(k)].price * cart[Number(k)],
    0,
  );
  const cartKeys = Object.keys(cart)
    .map(Number)
    .filter((k) => cart[k] > 0);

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
    setHint("Sua vez: toque nos produtos — o total e o finalizar ficam aqui embaixo");
  };

  const tapProduct = (i: number) => {
    setTapIdx(i);
    timersRef.current.push(setTimeout(() => setTapIdx(null), 450));
    setLastChanged(i);
    updateCart({ ...cartRef.current, [i]: (cartRef.current[i] || 0) + 1 });
  };

  const finishSale = () => {
    const current = cartRef.current;
    const saleTotal = Object.keys(current).reduce(
      (acc, k) => acc + PRODUCTS[Number(k)].price * current[Number(k)],
      0,
    );
    const items = Object.keys(current).reduce((acc, k) => acc + current[Number(k)], 0);
    setDoneText(
      items +
        (items === 1 ? " item" : " itens") +
        " · " +
        fmt(saleTotal) +
        " em " +
        payRef.current.toLowerCase() +
        ". Estoque já baixado.",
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

  // Modo automático lento: ~1,35s por item, pausa no total e no
  // cupom, ciclo de 13,8s. Qualquer toque assume o caixa.
  useEffect(() => {
    if (reduced) return;
    const later = (fn: () => void, ms: number) => {
      timersRef.current.push(setTimeout(fn, ms));
    };
    const autoLoop = () => {
      if (!autoRef.current) return;
      resetSale();
      later(() => tapProduct(0), 1250);
      later(() => tapProduct(3), 2600);
      later(() => tapProduct(3), 3950);
      later(() => {
        setPayTap("Pix");
        timersRef.current.push(setTimeout(() => setPayTap(null), 450));
        updatePay("Pix");
      }, 5300);
      later(() => setReady(true), 6450);
      later(() => {
        if (autoRef.current) finishSale();
      }, 7750);
      later(() => {
        if (autoRef.current) autoLoop();
      }, 13800);
    };
    later(autoLoop, 700);
    const timers = timersRef.current;
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced]);

  return (
    <div className="pdv-shell reveal in" style={{ "--d": ".2s" } as CSSProperties} aria-label="Demonstração da frente de caixa">
      <div className="pdv-bar">
        <span className="b-dot"></span>
        <span className="b-dot"></span>
        <span className="b-dot"></span>
        <span>Frente de Caixa</span>
        <span className="live">
          <i></i> Caixa aberto
        </span>
      </div>
      {/* Rolagem interna do card: o rodapé (total + finalizar) fica
          sticky e visível sem rolar a página, inclusive no celular. */}
      <div
        className="pdv-body"
        style={{ maxHeight: "min(600px, 78vh)", overflowY: "auto" }}
      >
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
              {PRODUCTS.map((p, i) => (
                <button
                  key={p.name}
                  type="button"
                  className={"prod" + (tapIdx === i ? " tap" : "")}
                  onClick={() => {
                    stopAuto();
                    tapProduct(i);
                  }}
                >
                  <span className="p-name">{p.name}</span>
                  <span className="p-price">{fmt(p.price)}</span>
                </button>
              ))}
            </div>
            <div className="cart">
              {cartKeys.length === 0 ? (
                <p className="cart-empty">Nenhum item ainda.</p>
              ) : (
                cartKeys.map((k) => {
                  const p = PRODUCTS[k];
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
                      <span className="c-name">{p.name}</span>
                      <span className="c-val">{fmt(p.price * q)}</span>
                      <button
                        type="button"
                        className="rm"
                        aria-label={"Tirar um " + p.name}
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
            <div
              style={{
                position: "sticky",
                bottom: 0,
                background: "#fff",
                paddingTop: 12,
                paddingBottom: 4,
                borderTop: "1px solid #e8e8ea",
                zIndex: 2,
              }}
            >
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
                      {cart[k]}× {PRODUCTS[k].name}
                    </span>
                    <span>{fmt(PRODUCTS[k].price * cart[k])}</span>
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
  );
}

/* ---------- busca digitando sozinha (mock da frente de caixa) ---------- */

function TypedSearch() {
  const [reduced] = useState(prefersReducedMotion);
  const [text, setText] = useState("refrigerante 2L");
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (reduced) return;
    const words = ["refrigerante 2L", "7891000100103", "queijo muçarela 350g", "x-bacon + cheddar"];
    let wi = 0;
    let ci = words[0].length;
    let deleting = false;
    let visible = typeof IntersectionObserver === "undefined";
    let timer: ReturnType<typeof setTimeout> | null = null;
    let io: IntersectionObserver | null = null;
    if (!visible && ref.current) {
      io = new IntersectionObserver((entries) => {
        visible = entries[0].isIntersecting;
      });
      io.observe(ref.current);
    }
    const loop = () => {
      let delay = deleting ? 34 : 72;
      if (visible) {
        const word = words[wi];
        if (!deleting && ci === word.length) {
          deleting = true;
          delay = 1500;
        } else if (deleting && ci === 0) {
          deleting = false;
          wi = (wi + 1) % words.length;
          delay = 350;
        } else {
          ci += deleting ? -1 : 1;
          setText(words[wi].slice(0, ci) || " ");
        }
      }
      timer = setTimeout(loop, delay);
    };
    timer = setTimeout(loop, 72);
    return () => {
      if (timer) clearTimeout(timer);
      if (io) io.disconnect();
    };
  }, [reduced]);

  return (
    <span className="typed" ref={ref}>
      {text}
    </span>
  );
}

/* ---------- segmentos ---------- */

const SEGMENTS: Array<{ name: string; desc: string; icon: ReactNode; href?: string }> = [
  {
    name: "Mercado e varejo",
    desc: "Código de barras e peso",
    href: "/sistema-pdv-para-varejo",
    icon: (
      <>
        <path d="M3 9l1.7-5h14.6L21 9" />
        <path d="M4 9v11a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9" />
        <path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" />
        <path d="M9.5 21v-6h5v6" />
      </>
    ),
  },
  {
    name: "Padaria",
    desc: "Por peso, fila rápida",
    icon: (
      <>
        <path d="M4 10a4 4 0 0 1 3-3.9A5 5 0 0 1 12 4a5 5 0 0 1 5 2.1A4 4 0 0 1 20 10c0 1.7-1 2.6-2 3.4V19a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-5.6C5 12.6 4 11.7 4 10Z" />
        <path d="m9 9 1.5 2M13.5 9 15 11" />
      </>
    ),
  },
  {
    name: "Farmácia",
    desc: "Estoque item a item",
    icon: (
      <>
        <path d="M12 3v18M3 12h18" />
        <rect x="3" y="3" width="18" height="18" rx="4" />
      </>
    ),
  },
  {
    name: "Pet shop",
    desc: "Ração por peso",
    icon: (
      <>
        <circle cx="5.5" cy="10" r="2" />
        <circle cx="10" cy="5.5" r="2" />
        <circle cx="15.5" cy="5.5" r="2" />
        <circle cx="19.5" cy="10.5" r="2" />
        <path d="M12 11c3.2 0 6 2.7 6 5.4 0 1.9-1.4 3.1-3.2 3.1-1 0-1.7-.4-2.8-.4s-1.8.4-2.8.4C7.4 19.5 6 18.3 6 16.4 6 13.7 8.8 11 12 11Z" />
      </>
    ),
  },
  {
    name: "Oficina",
    desc: "Peça e serviço juntos",
    icon: <path d="M14.7 6.3a4.5 4.5 0 0 0-6 6L3 18l3 3 5.7-5.7a4.5 4.5 0 0 0 6-6L14 13l-3-3 3.7-3.7Z" />,
  },
  {
    name: "Boutique e roupas",
    desc: "Tamanhos e vale da troca",
    href: "/sistema-pdv-para-loja-de-roupa",
    icon: <path d="M8 3 3 7l2.5 3L8 8.5V21h8V8.5L18.5 10 21 7l-5-4a4 4 0 0 1-8 0Z" />,
  },
  {
    name: "Lanches",
    desc: "Adicional e combo",
    icon: (
      <>
        <path d="M4 10a8 8 0 0 1 16 0Z" />
        <path d="M3 14h18" />
        <path d="M4 18a8 3.5 0 0 0 16 0Z" />
      </>
    ),
  },
  {
    name: "Pizzaria",
    desc: "Meio a meio e borda",
    icon: (
      <>
        <path d="M12 21 3.5 5.5a15 15 0 0 1 17 0L12 21Z" />
        <circle cx="9.5" cy="9" r="1.4" />
        <circle cx="14.5" cy="11" r="1.4" />
        <circle cx="12" cy="14.5" r="1.4" />
      </>
    ),
  },
  {
    name: "Pastelaria",
    desc: "Sabor e adicional",
    icon: (
      <>
        <path d="M3 15a9 6.5 0 0 1 18 0Z" />
        <path d="M3 15c1.5 1.6 3 1.6 4.5 0s3-1.6 4.5 0 3 1.6 4.5 0 3-1.6 4.5 0" />
        <path d="M6 20h12" />
      </>
    ),
  },
  {
    name: "Depósito de bebidas",
    desc: "Grade e engradado",
    icon: (
      <>
        <path d="M10 2h4M10.5 2v5L8 10v11a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V10l-2.5-3V2" />
        <path d="M8 15h8" />
      </>
    ),
  },
];

const BARCODE_WIDTHS = [3, 1, 2, 1, 4, 1, 1, 3, 2, 2, 1, 4, 1, 2, 1, 1, 3, 1, 2, 4, 1, 1, 2, 1, 3, 2, 1, 1, 4, 2, 1, 3, 1, 2, 1, 1, 3, 1, 4, 1, 2, 2, 1, 3];

/* ---------- FAQ: 19 perguntas em 5 grupos ---------- */

const FAQ_GROUPS: Array<{
  title: string;
  items: Array<{ q: string; a: ReactNode }>;
}> = [
  {
    title: "Começar sem medo",
    items: [
      {
        q: "Como funcionam os 7 dias grátis?",
        a: (
          <>
            Você cadastra a loja e vende de verdade por <b>7 dias, sem pedir cartão</b>. Não
            gostou, é só não assinar: nada é cobrado sozinho.
          </>
        ),
      },
      {
        q: "Preciso instalar alguma coisa?",
        a: (
          <>
            Não. Abre no navegador e já vende — <b>sem baixar programa</b> e sem técnico pra
            configurar.
          </>
        ),
      },
      {
        q: "Funciona no celular ou só no PC?",
        a: (
          <>
            Nos dois — e no tablet também. Começa no <b>celular do balcão</b> e, se quiser, passa
            pro PC depois, com tudo no mesmo lugar.
          </>
        ),
      },
      {
        q: "Não sou bom de tecnologia. Vou travar?",
        a: "A tela vem pronta pro seu tipo de loja: tocou no produto, fechou a venda. E se travar, você chama a gente no WhatsApp.",
      },
    ],
  },
  {
    title: "Dinheiro",
    items: [
      {
        q: "Quanto custa depois do teste?",
        a: (
          <>
            <b>R$ 120 por mês, fixo, sem taxa por venda.</b> Vendeu R$ 10 ou R$ 10 mil no mês, o
            preço é o mesmo.
          </>
        ),
      },
      {
        q: "Pix e cartão entram onde?",
        a: (
          <>
            Direto pra sua loja, na <b>sua maquininha ou no seu Pix</b>. É Pix manual e cartão manual, sem conciliação automática: você confere o recebimento lá e o ItaSuper só
            registra a forma de pagamento — o dinheiro não passa pela gente.
          </>
        ),
      },
      {
        q: "Emite nota fiscal?",
        a: (
          <>
            <b>Não.</b> Sai cupom não fiscal — o ItaSuper não emite nota fiscal nem NFC-e. Se a sua
            loja é obrigada a emitir NFC-e, confirma com seu contador antes de assinar.
          </>
        ),
      },
      {
        q: "Dá pra vender fiado?",
        a: (
          <>
            <b>Ainda não tem fiado na tela.</b> Hoje a venda fecha com dinheiro, Pix ou cartão
            recebido na hora.
          </>
        ),
      },
    ],
  },
  {
    title: "Caixa e estoque",
    items: [
      {
        q: "Lê código de barras?",
        a: (
          <>
            Lê pela <b>câmera do celular</b> e também com leitor USB ou Bluetooth. Código novo?
            Você vincula ao produto uma vez e depois é só bipar.
          </>
        ),
      },
      {
        q: "Vendo por peso. Funciona?",
        a: (
          <>
            Funciona: cadastra o <b>preço do quilo</b>, digita o peso na venda e o valor sai
            calculado, com o estoque baixando em kg.
          </>
        ),
      },
      {
        q: "Meu funcionário pode mexer em tudo?",
        a: (
          <>
            Não. <b>Cada funcionário (operador) vende com a sua senha;</b> tirar dinheiro da
            gaveta (sangria), desconto alto e outras liberações pedem a senha do gerente (PIN) —
            e fica registrado quem autorizou (auditoria).
          </>
        ),
      },
      {
        q: "Como fecha o caixa no fim do dia?",
        a: (
          <>
            Você conta a gaveta <b>sem ver o esperado</b> (fechamento cego). Bateu, fechou; faltou
            centavo, ele mostra a diferença e pede a justificativa.
          </>
        ),
      },
      {
        q: "E se a internet cair?",
        a: (
          <>
            Pra fechar a venda precisa de internet, Wi-Fi ou dados do celular —{" "}
            <b>venda 100% offline ainda não tem</b>. Se a conexão cair no meio, a venda pode ficar
            numa fila no aparelho e tenta sincronizar quando ela volta — é uma ajuda, não uma garantia. O que já vendeu fica guardado na nuvem: quebrou o aparelho, entra de outro.
          </>
        ),
      },
    ],
  },
  {
    title: "Seu segmento",
    items: [
      {
        q: "Boutique: controla tamanho e vale?",
        a: (
          <>
            Controla a <b>grade (P, M, G…)</b> com estoque por tamanho, e o vale da troca
            (vale-crédito) fica registrado pra resgatar na próxima compra.
          </>
        ),
      },
      {
        q: "Pizzaria: meio a meio calcula sozinho?",
        a: (
          <>
            Calcula: <b>dois sabores, tamanho e borda</b> entram na conta na hora, sem você fazer
            preço de cabeça.
          </>
        ),
      },
      {
        q: "Lanche e pastel: adicional e combo?",
        a: (
          <>
            Tem os dois. O adicional soma na hora e o <b>combo vende pelo preço fechado</b>,
            baixando cada item do estoque.
          </>
        ),
      },
    ],
  },
  {
    title: "Suporte e cancelar",
    items: [
      {
        q: "Travei no meio do movimento. E aí?",
        a: (
          <>
            Chama no WhatsApp e <b>fala com gente, não com robô</b>. A ideia é você voltar pro
            balcão rápido.
          </>
        ),
      },
      {
        q: "Posso cancelar quando quiser?",
        a: (
          <>
            Pode, <b>sem fidelidade, sem multa e sem dívida acumulando</b>. Parou de pagar, o caixa
            bloqueia — mas seus dados ficam guardados.
          </>
        ),
      },
      {
        q: "E se eu só testar e não assinar?",
        a: (
          <>
            Nada acontece: <b>sem cartão cadastrado, sem cobrança</b>. Se um dia quiser voltar,
            seus dados continuam lá.
          </>
        ),
      },
    ],
  },
];

const PRICE_INCLUDES = [
  "Frente de caixa completa",
  "Resumo do dia (dashboard)",
  "Estoque automático",
  "Fechamento e registro de tudo (auditoria)",
  "Cada funcionário com sua senha (operadores com PIN)",
  "Reembolso e vale da troca (vale-crédito)",
];

export default function PdvHomePage() {
  const { user, loading: authLoading, signOut } = useAuth();
  // Destino do "Acessar painel" pelo papel; null enquanto resolve
  // (ou deslogado). A home nunca redireciona sozinha.
  const [panelPath, setPanelPath] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [stickyShow, setStickyShow] = useState(false);
  const [openFaq, setOpenFaq] = useState<Record<number, number | null>>({ 0: 0 });
  const [printOpen, setPrintOpen] = useState(false);
  const printOpenRef = useRef(false);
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

  // Manrope já vem do index.html; Poppins (títulos do preview) entra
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
    setMenuOpen(false);
    try {
      await signOut();
      setPanelPath(null);
    } catch (error) {
      console.error("PdvHomePage sign out error:", error);
    } finally {
      setSigningOut(false);
    }
  };

  // Entrada suave ao rolar + contadores, com conteúdo visível por
  // padrão: nada nasce escondido — a animação só roda quando o
  // bloco se aproxima da tela, e se qualquer mecanismo falhar o
  // card continua cheio.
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

  const handleFaqToggle = (group: number, idx: number, open: boolean) => {
    if (printOpenRef.current) return;
    setOpenFaq((prev) => {
      // Fechamento do irmão pelo estado não fecha quem acabou de abrir.
      if (!open && prev[group] !== idx) return prev;
      return { ...prev, [group]: open ? idx : null };
    });
  };

  return (
    <div className="pdv-home" ref={rootRef}>
      <header className={"top" + (menuOpen ? " open" : "")}>
        <div className="wrap top-inner">
          <Link to="/" aria-label="ItaSuper — início">
            <img className="logo" src="/itasuper-logo-horizontal.webp?v=2" alt="ItaSuper" />
          </Link>
          <nav className="main" aria-label="Navegação da página">
            <a href="#segmentos">Pra quem é</a>
            <a href="#recursos">Como funciona</a>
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
            <a className="mm-link" href="#segmentos" onClick={() => setMenuOpen(false)}>Pra quem é</a>
            <a className="mm-link" href="#recursos" onClick={() => setMenuOpen(false)}>Como funciona</a>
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
        {/* HERO */}
        <div className="hero">
          <div className="wrap hero-grid">
            <div>
              <span className="badge reveal in">
                <span className="dot"></span> PDV pro balcão da sua loja
              </span>
              <h1 className="reveal in" style={{ "--d": ".08s" } as CSSProperties}>
                Vendeu. Registrou.
                <br />O caixa <span className="hl">bateu</span>.
              </h1>
              <p className="sub reveal in" style={{ "--d": ".16s" } as CSSProperties}>
                Venda rápida no balcão e fechamento certo no fim do dia — sem caderninho, sem conta
                de cabeça.
              </p>
              <div className="hero-ctas reveal in" style={{ "--d": ".24s" } as CSSProperties}>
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
              {isLoggedIn ? (
                <p className="hero-note reveal in" style={{ "--d": ".3s" } as CSSProperties}>
                  Você já está logado — seu caixa está te esperando
                </p>
              ) : (
                <p className="hero-note reveal in" style={{ "--d": ".3s" } as CSSProperties}>
                  Sem cartão · depois R$ 120/mês fixos · sem fidelidade
                </p>
              )}
              {/* Limitações legíveis perto do CTA, não só no FAQ/preço. */}
              <div
                className="reveal in"
                style={{
                  "--d": ".34s",
                  marginTop: 18,
                  border: "1.5px solid #e8e8ea",
                  borderRadius: 14,
                  padding: "12px 16px",
                  background: "#fff",
                  maxWidth: 560,
                } as CSSProperties}
                aria-label="Limitações importantes"
              >
                <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5 }}>
                  <b>Cupom não fiscal</b> — o ItaSuper não emite nota fiscal nem NFC-e. Se a sua
                  loja é obrigada a emitir, confirma com seu contador antes.
                </p>
                <p style={{ margin: "6px 0 0", fontSize: 15, lineHeight: 1.5 }}>
                  <b>Precisa de internet pra vender</b> (Wi-Fi ou dados do celular). Venda 100%
                  offline ainda não tem.
                </p>
              </div>
              <div className="seals reveal in" style={{ "--d": ".38s" } as CSSProperties}>
                <span className="seal">
                  <Ico size={18} width={2.4}><path d="M20 6 9 17l-5-5" /></Ico> Sem taxa por venda
                </span>
                <span className="seal">
                  <Ico size={18} width={2.2}>
                    <rect x="7" y="2" width="10" height="20" rx="2" />
                    <path d="M12 18h.01" />
                  </Ico>{" "}
                  Celular, tablet ou PC
                </span>
                <span className="seal">
                  <Ico size={18} width={2.2}>
                    <path d="M4 6v12M8 6v12M11 6v12M15 6v12M17.5 6v12M20 6v12" />
                  </Ico>{" "}
                  Código de barras pela câmera
                </span>
              </div>
            </div>

            <FrenteDeCaixa />
          </div>
        </div>

        {/* DO ZERO À PRIMEIRA VENDA */}
        <section id="passos">
          <div className="wrap">
            <div className="sec-head center reveal">
              <p className="kicker">Do zero à primeira venda</p>
              <h2>Como seu produto entra, vende e o caixa fecha</h2>
              <p>Sem mistério: é esse o caminho inteiro, do primeiro cadastro ao fim do dia.</p>
            </div>
            <div
              style={{
                display: "grid",
                gap: 18,
                marginTop: 24,
                gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              }}
            >
              <article
                className="reveal"
                style={{ border: "1.5px solid #e8e8ea", borderRadius: 18, padding: 18, background: "#fff" }}
              >
                <span
                  style={{
                    display: "flex", width: 30, height: 30, borderRadius: "50%",
                    background: "#FF6A00", color: "#fff", fontWeight: 900,
                    alignItems: "center", justifyContent: "center", marginBottom: 10,
                  }}
                >
                  1
                </span>
                <h3>Cadastre o produto</h3>
                <p style={{ marginTop: 6 }}>
                  Nome e preço. Se tiver código de barras, a câmera do celular lê.{" "}
                  <b>Comece pelos produtos que mais vendem</b> e já abra o caixa — o resto você
                  cadastra depois, com calma.
                </p>
                <div style={{ border: "1.5px solid #e8e8ea", borderRadius: 14, padding: 14, marginTop: 14, background: "#fff" }}>
                  <span style={{ display: "inline-block", fontSize: 12, fontWeight: 800, letterSpacing: ".04em", textTransform: "uppercase", border: "1px solid #e8e8ea", borderRadius: 999, padding: "3px 9px", marginBottom: 10 }}>
                    Ilustração da tela — não é print real
                  </span>
                  <div className="mock-row"><div className="m-main"><span>Nome do produto</span><b>Refrigerante lata 350ml</b></div></div>
                  <div className="mock-row"><div className="m-main"><span>Preço de venda</span><b>R$ 6,00</b></div></div>
                  <div className="mock-row"><div className="m-main"><span>Código de barras (opcional)</span><b>Ler com a câmera</b></div></div>
                  <span className="btn btn-primary btn-sm" style={{ display: "block", textAlign: "center", marginTop: 10 }} aria-hidden="true">
                    Salvar produto
                  </span>
                </div>
              </article>

              <article
                className="reveal"
                style={{ border: "1.5px solid #e8e8ea", borderRadius: 18, padding: 18, background: "#fff" }}
              >
                <span
                  style={{
                    display: "flex", width: 30, height: 30, borderRadius: "50%",
                    background: "#FF6A00", color: "#fff", fontWeight: 900,
                    alignItems: "center", justifyContent: "center", marginBottom: 10,
                  }}
                >
                  2
                </span>
                <h3>Venda tocando no produto</h3>
                <p style={{ marginTop: 6 }}>
                  Tocou, entrou na venda. O total fica sempre visível, você escolhe como o
                  cliente pagou — dinheiro, Pix ou cartão na sua maquininha — e finaliza. O
                  estoque baixa sozinho.
                </p>
                <div style={{ border: "1.5px solid #e8e8ea", borderRadius: 14, padding: 14, marginTop: 14, background: "#fff" }}>
                  <span style={{ display: "inline-block", fontSize: 12, fontWeight: 800, letterSpacing: ".04em", textTransform: "uppercase", border: "1px solid #e8e8ea", borderRadius: 999, padding: "3px 9px", marginBottom: 10 }}>
                    Ilustração da tela — não é print real
                  </span>
                  <div className="mock-row"><div className="m-main"><b>2× Refrigerante lata</b></div><span className="m-val">R$ 12,00</span></div>
                  <div className="mock-row"><div className="m-main"><b>1× Salgado assado</b></div><span className="m-val">R$ 8,50</span></div>
                  <div className="mock-row"><div className="m-main"><b>Total · Pix</b></div><span className="m-val">R$ 20,50</span></div>
                  <span className="btn btn-primary btn-sm" style={{ display: "block", textAlign: "center", marginTop: 10 }} aria-hidden="true">
                    Finalizar venda · R$ 20,50
                  </span>
                </div>
              </article>

              <article
                className="reveal"
                style={{ border: "1.5px solid #e8e8ea", borderRadius: 18, padding: 18, background: "#fff" }}
              >
                <span
                  style={{
                    display: "flex", width: 30, height: 30, borderRadius: "50%",
                    background: "#FF6A00", color: "#fff", fontWeight: 900,
                    alignItems: "center", justifyContent: "center", marginBottom: 10,
                  }}
                >
                  3
                </span>
                <h3>Feche o caixa sem discussão</h3>
                <p style={{ marginTop: 6 }}>
                  No fim do dia, você <b>conta o dinheiro da gaveta sem ver o esperado</b> (é a
                  contagem cega: ninguém ajusta a conta pra bater). Bateu, fechou. Faltou ou
                  sobrou, ele mostra a diferença e pede a justificativa.
                </p>
                <div style={{ border: "1.5px solid #e8e8ea", borderRadius: 14, padding: 14, marginTop: 14, background: "#fff" }}>
                  <span style={{ display: "inline-block", fontSize: 12, fontWeight: 800, letterSpacing: ".04em", textTransform: "uppercase", border: "1px solid #e8e8ea", borderRadius: 999, padding: "3px 9px", marginBottom: 10 }}>
                    Ilustração da tela — não é print real
                  </span>
                  <div className="mock-row"><div className="m-main"><span>Quanto você contou na gaveta?</span><b>R$ 412,30</b></div></div>
                  <div className="mock-row"><div className="m-main"><b>O sistema esperava</b></div><span className="m-val">R$ 412,30</span></div>
                  <div className="mock-row"><div className="m-main"><b>Diferença</b></div><span className="m-val">R$ 0,00</span></div>
                  <span className="btn btn-primary btn-sm" style={{ display: "block", textAlign: "center", marginTop: 10 }} aria-hidden="true">
                    Fechar caixa
                  </span>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* SEGMENTOS */}
        <section id="segmentos" className="alt">
          <div className="wrap">
            <div className="sec-head center reveal">
              <p className="kicker">Pra quem é</p>
              <h2>Pra sua loja, do seu jeito</h2>
              <p>
                Escolhe o tipo de loja e a tela já vem pronta pro seu balcão. Os cartões com
                seta abrem a página daquele segmento; os outros são só exemplos.
              </p>
            </div>
          </div>
          <div className="marquee reveal" aria-label="Tipos de loja atendidos">
            <div className="marquee-track">
              {[0, 1].map((copy) => (
                <div
                  key={copy}
                  style={{ display: "contents" }}
                  aria-hidden={copy === 1 ? true : undefined}
                >
                  {SEGMENTS.map((s) => {
                    const card = (
                      <>
                        <span className="seg-ico">
                          <Ico size={22}>{s.icon}</Ico>
                        </span>
                        <h3>{s.name}</h3>
                        <p>{s.desc}</p>
                        {s.href ? (
                          <span
                            style={{
                              display: "block",
                              marginTop: 10,
                              fontWeight: 800,
                              fontSize: 13,
                            }}
                          >
                            Ver página →
                          </span>
                        ) : null}
                      </>
                    );
                    // Com página: link nas DUAS cópias do marquee (cópia
                    // coerente), mas a cópia decorativa sai da tabulação.
                    // Sem página: não parece botão — sem cursor de clique,
                    // sem hover (transform/sombra anulados) e sem seta.
                    return s.href ? (
                      <Link
                        className="seg-card"
                        key={s.name}
                        to={s.href}
                        tabIndex={copy === 1 ? -1 : undefined}
                      >
                        {card}
                      </Link>
                    ) : (
                      <div
                        className="seg-card"
                        key={s.name}
                        style={{
                          cursor: "default",
                          transform: "none",
                          boxShadow: "none",
                          transition: "none",
                        }}
                      >
                        {card}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <div className="wrap">
            <p className="seg-note reveal">
              Não achou o seu? <b>O modo varejo atende qualquer loja de balcão.</b>
            </p>
          </div>
        </section>

        {/* RECURSOS */}
        <section id="recursos" style={{ paddingTop: 24, paddingBottom: 24 }}>
          <div className="wrap">
            <article className="feature reveal">
              <div className="f-text">
                <p className="kicker">Resumo do dia (dashboard)</p>
                <h2>O dia inteiro numa olhada</h2>
                <p>Total vendido, número de vendas e horário de pico — atualizando a cada venda.</p>
              </div>
              <div className="f-visual" aria-hidden="true">
                <div className="mock-title"><b>Vendas de hoje</b><span>atualizado agora</span></div>
                <div className="kpi-row">
                  <div className="kpi"><small>Total</small><b className="orange" data-count="1284" data-prefix="R$ ">R$ 1.284</b></div>
                  <div className="kpi"><small>Vendas</small><b data-count="47">47</b></div>
                  <div className="kpi"><small>Valor médio por venda</small><b data-count="27.32" data-prefix="R$ " data-dec="2">R$ 27,32</b></div>
                </div>
                <div className="bars">
                  {[32, 45, 58, 42, 66, 82, 100, 54].map((h, i) => (
                    <i
                      key={i}
                      className={h === 100 ? "hot" : undefined}
                      style={{ height: h + "%", animationDelay: i * 0.07 + "s" }}
                    ></i>
                  ))}
                </div>
                <div className="bars-labels">
                  <span>8h</span><span>10h</span><span>12h</span><span>14h</span>
                  <span>16h</span><span>18h</span><span>20h</span><span>22h</span>
                </div>
                <div className="mock-foot">
                  <Ico size={16} width={2.2}>
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 7v5l3 2" />
                  </Ico>
                  <span><b>Pico às 20h.</b> Hora de reforçar o caixa.</span>
                </div>
              </div>
            </article>

            <article className="feature flip reveal">
              <div className="f-text">
                <p className="kicker">Frente de Caixa</p>
                <h2>Fila andando, sem travar</h2>
                <p>Busca, bipe ou toque — adicional, combo e pizza meio a meio calculados na hora.</p>
              </div>
              <div className="f-visual seq" aria-hidden="true">
                <div className="search-mock">
                  <Ico size={17} width={2.2}>
                    <circle cx="11" cy="11" r="7" />
                    <path d="m21 21-4.3-4.3" />
                  </Ico>
                  <TypedSearch />
                  <span className="caret"></span>
                  <span className="scan">Ler código</span>
                </div>
                <div className="barcode">
                  {BARCODE_WIDTHS.map((w, i) => (
                    <i key={i} style={{ width: w + "px" }}></i>
                  ))}
                  <span className="scanline"></span>
                </div>
                <div className="mock-row">
                  <span className="m-ico">
                    <Ico size={18}><path d="M4 6v12M8 6v12M11 6v12M15 6v12M17.5 6v12M20 6v12" /></Ico>
                  </span>
                  <div className="m-main"><b>Refrigerante 2L</b><span>código lido pela câmera</span></div>
                  <span className="m-val">R$ 9,99</span>
                </div>
                <div className="mock-row">
                  <span className="m-ico">
                    <Ico size={18}><path d="M12 5v14M5 12h14" /></Ico>
                  </span>
                  <div className="m-main"><b>X-Bacon + cheddar</b><span>adicional somado na hora</span></div>
                  <span className="m-val">R$ 23,00</span>
                </div>
              </div>
            </article>

            <article className="feature reveal">
              <div className="f-text">
                <p className="kicker">Pagamento</p>
                <h2>O dinheiro é todo seu</h2>
                <p>Dinheiro, Pix e cartão entram direto pra loja. A gente só registra.</p>
              </div>
              <div className="f-visual seq" aria-hidden="true">
                <div className="mock-title"><b>Como entrou hoje</b><span>47 vendas</span></div>
                <div className="split-bar"><i className="s1"></i><i className="s2"></i><i className="s3"></i></div>
                <div className="mock-row">
                  <span className="m-ico">
                    <Ico size={18}>
                      <rect x="2" y="6" width="20" height="12" rx="2" />
                      <circle cx="12" cy="12" r="2.6" />
                      <path d="M6 12h.01M18 12h.01" />
                    </Ico>
                  </span>
                  <div className="m-main"><b>Dinheiro</b><span>troco calculado</span></div>
                  <span className="m-val" data-count="512.40" data-prefix="R$ " data-dec="2">R$ 512,40</span>
                </div>
                <div className="mock-row">
                  <span className="m-ico">
                    <Ico size={18}>
                      <rect x="3" y="3" width="7" height="7" rx="1.5" />
                      <rect x="14" y="3" width="7" height="7" rx="1.5" />
                      <rect x="3" y="14" width="7" height="7" rx="1.5" />
                      <path d="M14 14h3v3h-3zM21 14v.01M14 21v.01M18 18h3v3h-3z" />
                    </Ico>
                  </span>
                  <div className="m-main"><b>Pix</b><span>direto na sua conta</span></div>
                  <span className="m-val" data-count="438.10" data-prefix="R$ " data-dec="2">R$ 438,10</span>
                </div>
                <div className="mock-row">
                  <span className="m-ico">
                    <Ico size={18}>
                      <rect x="2" y="5" width="20" height="14" rx="2" />
                      <path d="M2 10h20" />
                    </Ico>
                  </span>
                  <div className="m-main"><b>Cartão</b><span>na sua maquininha</span></div>
                  <span className="m-val" data-count="333.50" data-prefix="R$ " data-dec="2">R$ 333,50</span>
                </div>
              </div>
            </article>

            <article className="feature flip reveal">
              <div className="f-text">
                <p className="kicker">Financeiro</p>
                <h2>Fecha e bate. Sem discussão</h2>
                <p>
                  Tirar dinheiro da gaveta (sangria) só com a senha do gerente (PIN), contagem
                  cega — você conta sem ver o esperado — e cada movimento registrado (auditoria).
                </p>
              </div>
              <div className="f-visual seq" aria-hidden="true">
                <div className="mock-title"><b>Fechamento do caixa</b><span>hoje · 22h14</span></div>
                <div className="mock-row"><div className="m-main"><b>Abertura</b><span>fundo de troco</span></div><span className="m-val">R$ 150,00</span></div>
                <div className="mock-row"><div className="m-main"><b>Vendas em dinheiro</b><span>19 vendas</span></div><span className="m-val">+ R$ 512,40</span></div>
                <div className="mock-row"><div className="m-main"><b>Sangria (saída da gaveta)</b><span>autorizada com a senha do gerente</span></div><span className="m-val">− R$ 400,00</span></div>
                <div className="mock-row"><div className="m-main"><b>Esperado na gaveta</b><span>contagem conferida ✓</span></div><span className="m-val orange" data-count="262.40" data-prefix="R$ " data-dec="2">R$ 262,40</span></div>
              </div>
            </article>

            <article className="feature reveal">
              <div className="f-text">
                <p className="kicker">Estoque</p>
                <h2>Vendeu, baixou</h2>
                <p>O estoque se atualiza sozinho — combo baixa item por item.</p>
              </div>
              <div className="f-visual seq" aria-hidden="true">
                <div className="mock-title"><b>Estoque agora</b><span>a cada venda</span></div>
                <div className="mock-row">
                  <div className="m-main">
                    <b>Refrigerante 2L</b><span>38 unidades</span>
                    <div className="stock-bar"><i style={{ "--w": "76%" } as CSSProperties}></i></div>
                  </div>
                  <span className="m-val" data-count="38">38</span>
                </div>
                <div className="mock-row">
                  <div className="m-main">
                    <b>Café torrado 500g</b><span>6 unidades — hora de pedir</span>
                    <div className="stock-bar"><i className="low" style={{ "--w": "16%" } as CSSProperties}></i></div>
                  </div>
                  <span className="m-val" data-count="6">6</span>
                </div>
                <div className="mock-row">
                  <div className="m-main">
                    <b>Camiseta básica</b><span>por tamanho</span>
                    <div className="size-chips">
                      <span>P · 4</span><span className="on">M · 9</span><span>G · 7</span>
                      <span className="out">GG · 0</span>
                    </div>
                  </div>
                  <span className="m-val" data-count="20">20</span>
                </div>
              </div>
            </article>
          </div>
        </section>

        {/* NÚMEROS */}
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
              <div className="stat reveal" style={{ "--d": ".3s" } as CSSProperties}><div className="n" data-count="10">10</div><div className="d">tipos de loja</div><div className="s">a tela muda com você</div></div>
            </div>
          </div>
        </section>

        {/* PREÇO */}
        <section id="preco">
          <div className="wrap">
            <div className="sec-head center reveal">
              <p className="kicker">Preço</p>
              <h2>Um preço. Tudo dentro.</h2>
              <p>Sem versão capada pra te empurrar pra outra mais cara.</p>
            </div>

            <div className="price-card reveal">
              <span className="price-tag">PDV ItaSuper</span>
              <p style={{ fontWeight: 800, margin: "10px 0 0" }}>
                PDV ItaSuper — frente de caixa completa
              </p>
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
                {PRICE_INCLUDES.map((item) => (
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
                  Você já tem conta. O preço segue fixo: R$ 120/mês, sem taxa por venda.
                </p>
              ) : (
                <p className="price-fine">
                  Não quer continuar? É só não assinar. Nada é cobrado sozinho.
                </p>
              )}
            </div>

            <p className="honest-line reveal">
              <Ico size={17}>
                <path d="M6 2h12v20l-3-2-3 2-3-2-3 2V2Z" />
                <path d="M9 7h6M9 11h6" />
              </Ico>
              <span>
                <b>Sem nota fiscal:</b> só cupom não fiscal — o ItaSuper não emite nota fiscal nem NFC-e.
                Você recebe na sua maquininha ou no seu Pix, direto. Sem conciliação automática.{" "}
                <b>Precisa de internet pra vender</b> (Wi-Fi ou dados do celular); venda 100% offline ainda não tem.
              </span>
            </p>

            {/* Essencial rebaixado: nota discreta abaixo do preço, sem
                lista de benefícios nem botão — o foco da home é o PDV. */}
            <div
              className="essencial-strip reveal"
              style={{ opacity: 0.85, padding: "16px 20px" }}
            >
              <span className="soon-tag">Em breve</span>
              <h3 style={{ fontSize: 16, margin: "8px 0 4px" }}>Essencial — delivery</h3>
              <p style={{ fontSize: 14.5, margin: 0 }}>
                Delivery com a sua entrega, ainda em preparação. Pix Direto: 100% na conta da loja. Quando abrir, será
                R$ 89,90/mês + R$ 0,99 por entrega, paga pelo cliente.{" "}
                <a href={WAITLIST_WHATSAPP_URL} target="_blank" rel="noreferrer">
                  Entrar na lista de espera
                </a>
              </p>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="perguntas" className="alt">
          <div className="wrap">
            <div className="sec-head center reveal">
              <p className="kicker">Perguntas</p>
              <h2>Pergunta de quem tá no balcão</h2>
              <p>Resposta curta e direta — inclusive o que ele ainda não faz.</p>
            </div>
            <div className="faq">
              {FAQ_GROUPS.map((group, gi) => (
                <div
                  className="faq-group reveal"
                  key={group.title}
                  style={gi % 2 === 1 ? ({ "--d": ".08s" } as CSSProperties) : undefined}
                >
                  <div className="faq-group-head">
                    <span className="g-num">{gi + 1}</span>
                    <h3>{group.title}</h3>
                    <span>{group.items.length} perguntas</span>
                  </div>
                  {group.items.map((item, ii) => (
                    <details
                      key={item.q}
                      open={printOpen || openFaq[gi] === ii}
                      onToggle={(e) => handleFaqToggle(gi, ii, e.currentTarget.open)}
                    >
                      <summary>
                        {item.q}
                        <span className="plus">
                          <Ico size={14} width={2.6}><path d="M12 5v14M5 12h14" /></Ico>
                        </span>
                      </summary>
                      <p className="a">{item.a}</p>
                    </details>
                  ))}
                </div>
              ))}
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
                  <Link className="btn btn-primary" to="/cadastro-lojista">
                    Começar os 7 dias grátis
                  </Link>
                  <p className="hero-note">Sem cartão · sem fidelidade · depois R$ 120/mês</p>
                </>
              )}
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
              <Link to="/sistema-pdv-para-loja-de-roupa">PDV para loja de roupa</Link>
              <Link to="/sistema-pdv-para-marmitaria">PDV para marmitaria</Link>
              <Link to="/sistema-pdv-para-varejo">PDV para varejo</Link>
              <Link to="/fechamento-de-caixa-cego">Fechamento de caixa cego</Link>
              <Link to="/controle-de-grade-tamanho-cor">Controle de grade tamanho e cor</Link>
              <Link to="/pdv-sem-nota-fiscal">PDV sem nota fiscal</Link>
              <Link to="/termos-de-uso">Termos</Link>
              <Link to="/politica-de-privacidade">Privacidade</Link>
              <Link to="/cookies">Cookies</Link>
              <a href={WHATSAPP_URL} target="_blank" rel="noreferrer">Contato</a>
            </nav>
            <p>ItaSuper PDV · feito no Brasil</p>
          </div>
          <div className="foot-legal">
            <span>ItaSuper © 2026</span>
            <span>RENNER VINICIUS DIAS (MEI) — CNPJ 66.155.289/0001-26 — Itatinga/SP</span>
            <span>R$ 120/mês fixos, sem taxa por venda</span>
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
              <span>sem cartão · depois R$ 120/mês</span>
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
