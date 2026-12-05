// DESCARTÁVEL — prova vermelho→verde da Fase 0, item 0.1 (A8).
// Usa `useEffect` SEM importar de "react": o portão `tsc --noEmit`
// tem que quebrar o CI neste commit. Removido no commit seguinte.
// NÃO mergear com este arquivo.
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

function ProvaTscSemImport() {
  useEffect(() => {
    document.title = "prova-tsc-fase0";
  }, []);
  return <div>prova tsc fase 0</div>;
}

describe("Fase 0 — prova do portão tsc (descartável)", () => {
  it("renderiza o componente da prova", () => {
    render(<ProvaTscSemImport />);
    expect(screen.getByText("prova tsc fase 0")).toBeInTheDocument();
  });
});
