import { LayoutGrid, List } from "lucide-react";
import type { ProductViewMode } from "@/lib/productViewMode";

/** Seletor visível Lista | Cards: toque e teclado (botões nativos,
 *  foco visível), estado claro com aria-pressed. */
export const ProductViewToggle = ({
  mode,
  onChange,
  label = "Como ver os produtos",
}: {
  mode: ProductViewMode;
  onChange: (mode: ProductViewMode) => void;
  label?: string;
}) => (
  <div
    role="group"
    aria-label={label}
    className="inline-flex shrink-0 overflow-hidden rounded-xl border border-border bg-card"
  >
    {(
      [
        { id: "lista" as const, text: "Lista", Icon: List },
        { id: "cards" as const, text: "Cards", Icon: LayoutGrid },
      ]
    ).map(({ id, text, Icon }) => (
      <button
        key={id}
        type="button"
        aria-pressed={mode === id}
        onClick={() => onChange(id)}
        className={`inline-flex min-h-11 items-center gap-1.5 px-3 text-xs font-bold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
          mode === id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"
        }`}
      >
        <Icon className="h-4 w-4" aria-hidden />
        {text}
      </button>
    ))}
  </div>
);

export default ProductViewToggle;
