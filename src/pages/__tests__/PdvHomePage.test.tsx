import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, act } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import PdvHomePage from "../PdvHomePage";

// Home logada (aprovada pelo Renner em 20/12/2026) na home nova
// do PDV (aprovada em 21/12/2026, preview-home-pdv-itasuper):
// abrir a home logado NÃO redireciona mais ninguém — lojista,
// cliente, motoboy aprovado e admin veem a home com "Acessar
// painel" laranja (topo, menu mobile, hero, preço, fechamento e
// barra fixa = 6) + "Sair" (topo, menu mobile e hero = 3), sem
// botão de cadastro nem "Entrar". Destinos: lojista/admin→/admin,
// cliente→/cliente, motoboy→/entregador. Visitante: "Testar 7
// dias grátis" (topo, menu mobile e hero = 3) + "Entrar" (topo,
// menu mobile e hero = 3), além de "Começar os 7 dias grátis"
// (preço e fechamento) e "Testar agora" (barra fixa), todos para
// /cadastro-lojista.

const signOutMock = vi.fn(async () => {});

let authState: { user: { id: string } | null; loading: boolean; signOut: typeof signOutMock };
let tableData: Record<string, unknown>;

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => authState,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const query: any = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: tableData[table] ?? null }),
      };
      return query;
    },
  },
}));

vi.mock("@/lib/pageView", () => ({ trackPageView: vi.fn() }));

const renderHome = () =>
  render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<PdvHomePage />} />
        <Route path="/admin" element={<div>PAINEL ADMIN</div>} />
        <Route path="/cliente" element={<div>PAINEL CLIENTE</div>} />
        <Route path="/entregador" element={<div>PAINEL ENTREGADOR</div>} />
      </Routes>
    </MemoryRouter>,
  );

const loginAs = (profile: unknown, adminRole: unknown = null) => {
  authState = { user: { id: "user-1" }, loading: false, signOut: signOutMock };
  tableData = { profiles: profile, user_roles: adminRole };
};

beforeEach(() => {
  signOutMock.mockClear();
  authState = { user: null, loading: false, signOut: signOutMock };
  tableData = {};
});

describe("PdvHomePage — visitante", () => {
  it("mostra Testar 7 dias grátis + Entrar, sem Acessar painel nem Sair", () => {
    const { container } = renderHome();

    const testar = screen.getAllByRole("link", { name: "Testar 7 dias grátis" });
    // topo + menu mobile + hero
    expect(testar).toHaveLength(3);
    testar.forEach((link) => expect(link).toHaveAttribute("href", "/cadastro-lojista"));
    // preço + fechamento + barra fixa também levam ao cadastro
    expect(screen.getAllByRole("link", { name: "Começar os 7 dias grátis" })).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Testar agora" })).toHaveAttribute(
      "href",
      "/cadastro-lojista",
    );
    expect(container.querySelectorAll('a[href="/cadastro-lojista"]')).toHaveLength(6);
    const entrar = screen.getAllByRole("link", { name: "Entrar" });
    // topo + menu mobile + hero
    expect(entrar).toHaveLength(3);
    entrar.forEach((link) => expect(link).toHaveAttribute("href", "/auth"));
    // FAQ do preview: 19 perguntas em 5 grupos
    expect(container.querySelectorAll(".faq details")).toHaveLength(19);
    expect(container.querySelectorAll(".faq-group")).toHaveLength(5);
    expect(screen.queryByText("Acessar painel")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sair" })).not.toBeInTheDocument();
    expect(container.querySelector(".pdv-home")).toBeInTheDocument();
  });
});

describe("PdvHomePage — home logada sem redirecionamento", () => {
  it("lojista fica na home, Acessar painel→/admin, sem cadastro nem Entrar", async () => {
    loginAs({ role: "lojista" });
    const { container } = renderHome();

    const painel = await screen.findAllByRole("link", { name: /Acessar painel/ });
    // topo + menu mobile + hero + preço + fechamento + barra fixa
    expect(painel).toHaveLength(6);
    painel.forEach((link) => expect(link).toHaveAttribute("href", "/admin"));

    // não redirecionou: continua na home
    expect(container.querySelector(".pdv-home")).toBeInTheDocument();
    expect(screen.queryByText("PAINEL ADMIN")).not.toBeInTheDocument();

    expect(screen.queryByRole("link", { name: "Testar 7 dias grátis" })).not.toBeInTheDocument();
    expect(container.querySelectorAll('a[href="/cadastro-lojista"]')).toHaveLength(0);
    expect(screen.queryByRole("link", { name: "Entrar" })).not.toBeInTheDocument();

    // Sair no topo, no menu mobile e no hero
    expect(screen.getAllByRole("button", { name: "Sair" })).toHaveLength(3);
    const mobileMenu = container.querySelector("#mobileMenu") as HTMLElement;
    expect(within(mobileMenu).getByRole("link", { name: /Acessar painel/ })).toHaveAttribute("href", "/admin");
    expect(within(mobileMenu).getByRole("button", { name: "Sair" })).toBeInTheDocument();
  });

  it("cliente fica na home, Acessar painel→/cliente", async () => {
    loginAs({ role: "cliente" });
    const { container } = renderHome();

    const painel = await screen.findAllByRole("link", { name: /Acessar painel/ });
    painel.forEach((link) => expect(link).toHaveAttribute("href", "/cliente"));
    expect(container.querySelector(".pdv-home")).toBeInTheDocument();
    expect(screen.queryByText("PAINEL CLIENTE")).not.toBeInTheDocument();
  });

  it("admin fica na home (antes via menu de visitante), Acessar painel→/admin", async () => {
    loginAs({ role: "cliente" }, { role: "admin" });
    const { container } = renderHome();

    const painel = await screen.findAllByRole("link", { name: /Acessar painel/ });
    painel.forEach((link) => expect(link).toHaveAttribute("href", "/admin"));
    expect(container.querySelector(".pdv-home")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Entrar" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Sair" })).toHaveLength(3);
  });

  it("motoboy aprovado fica na home (sem visão de parceiro), Acessar painel→/entregador", async () => {
    loginAs({ role: "motoboy", is_approved: true });
    const { container } = renderHome();

    const painel = await screen.findAllByRole("link", { name: /Acessar painel/ });
    painel.forEach((link) => expect(link).toHaveAttribute("href", "/entregador"));
    expect(container.querySelector(".pdv-home")).toBeInTheDocument();
    expect(screen.queryByText("PAINEL ENTREGADOR")).not.toBeInTheDocument();
  });

  it("Sair desloga e volta a visitante na própria home", async () => {
    loginAs({ role: "lojista" });
    const { rerender } = renderHome();
    await screen.findAllByRole("link", { name: /Acessar painel/ });

    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Sair" })[0]);
    });
    expect(signOutMock).toHaveBeenCalledTimes(1);

    // AuthContext zera o user após o signOut: menu de visitante volta
    authState = { user: null, loading: false, signOut: signOutMock };
    rerender(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<PdvHomePage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getAllByRole("link", { name: "Testar 7 dias grátis" })).toHaveLength(3);
    expect(screen.getAllByRole("link", { name: "Entrar" })).toHaveLength(3);
    expect(screen.queryByText("Acessar painel")).not.toBeInTheDocument();
  });
});

describe("PdvHomePage — links internos para os segmentos", () => {
  it("cards equivalentes e rodapé linkam para as páginas de segmento", () => {
    const { container } = renderHome();

    // Cards da seção #segmentos: só os equivalentes têm página própria
    // (marmitaria não tem card). As duas cópias do marquee linkam igual
    // (cópia coerente), mas a 2ª é aria-hidden e fora da tabulação.
    const segmentos = container.querySelector("#segmentos") as HTMLElement;
    const varejo = segmentos.querySelectorAll('a[href="/sistema-pdv-para-varejo"]');
    const roupa = segmentos.querySelectorAll('a[href="/sistema-pdv-para-loja-de-roupa"]');
    expect(varejo).toHaveLength(2);
    expect(roupa).toHaveLength(2);
    expect(varejo[0].textContent).toContain("Mercado e varejo");
    expect(roupa[0].textContent).toContain("Boutique e roupas");
    // Cópia decorativa do marquee não é focável.
    expect(varejo[1]).toHaveAttribute("tabindex", "-1");
    expect(roupa[1]).toHaveAttribute("tabindex", "-1");
    expect(
      segmentos.querySelectorAll('a[href="/sistema-pdv-para-marmitaria"]'),
    ).toHaveLength(0);

    // Rodapé: os 3 segmentos nomeados, um link cada.
    const rodape = container.querySelector("footer") as HTMLElement;
    expect(
      within(rodape).getByRole("link", { name: "PDV para loja de roupa" }),
    ).toHaveAttribute("href", "/sistema-pdv-para-loja-de-roupa");
    expect(
      within(rodape).getByRole("link", { name: "PDV para marmitaria" }),
    ).toHaveAttribute("href", "/sistema-pdv-para-marmitaria");
    expect(
      within(rodape).getByRole("link", { name: "PDV para varejo" }),
    ).toHaveAttribute("href", "/sistema-pdv-para-varejo");
  });
});
