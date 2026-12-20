import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, act } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import PdvHomePage from "../PdvHomePage";

// Home logada (aprovada pelo Renner em 20/12/2026, preview
// preview-menu-home-logado): abrir a home logado NÃO redireciona
// mais ninguém — lojista, cliente, motoboy aprovado e admin veem
// a home com "Acessar painel" laranja + "Sair" (topo PC, menu
// mobile e hero), sem botão de cadastro nem "Entrar". Destinos:
// lojista/admin→/admin, cliente→/cliente, motoboy→/entregador.
// Visitante inalterado: "Testar 7 dias grátis" + "Entrar".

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

describe("PdvHomePage — visitante (inalterado)", () => {
  it("mostra Testar 7 dias grátis + Entrar, sem Acessar painel nem Sair", () => {
    const { container } = renderHome();

    const testar = screen.getAllByRole("link", { name: "Testar 7 dias grátis" });
    expect(testar.length).toBeGreaterThanOrEqual(4);
    testar.forEach((link) => expect(link).toHaveAttribute("href", "/cadastro-lojista"));
    expect(screen.getByRole("link", { name: "Entrar" })).toHaveAttribute("href", "/auth");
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
    // topo PC + menu mobile + hero + planos + CTA final
    expect(painel).toHaveLength(5);
    painel.forEach((link) => expect(link).toHaveAttribute("href", "/admin"));

    // não redirecionou: continua na home
    expect(container.querySelector(".pdv-home")).toBeInTheDocument();
    expect(screen.queryByText("PAINEL ADMIN")).not.toBeInTheDocument();

    expect(screen.queryByRole("link", { name: "Testar 7 dias grátis" })).not.toBeInTheDocument();
    expect(container.querySelectorAll('a[href="/cadastro-lojista"]')).toHaveLength(0);
    expect(screen.queryByRole("link", { name: "Entrar" })).not.toBeInTheDocument();

    // Sair no topo PC e no menu mobile
    expect(screen.getAllByRole("button", { name: "Sair" })).toHaveLength(2);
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
    expect(screen.getAllByRole("button", { name: "Sair" })).toHaveLength(2);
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

    expect(screen.getAllByRole("link", { name: "Testar 7 dias grátis" }).length).toBeGreaterThanOrEqual(4);
    expect(screen.getByRole("link", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByText("Acessar painel")).not.toBeInTheDocument();
  });
});
