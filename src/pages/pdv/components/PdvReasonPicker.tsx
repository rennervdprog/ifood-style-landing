import {
  PDV_DISCOUNT_REASONS,
  type PdvDiscountReason,
  type PdvDiscountReasonCategory,
} from "@/pages/pdv/state/pdvDiscountReason";

/**
 * Seletor do motivo (lista curta + Outro livre), reusado no desconto
 * do carrinho/comanda, no gate do gerente e no cancelar item.
 * Branco + laranja sólido da marca; sem fundo tingido.
 */
export function PdvReasonPicker({
  value,
  onChange,
  label = "Motivo do desconto",
}: {
  value: PdvDiscountReason;
  onChange: (reason: PdvDiscountReason) => void;
  label?: string;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-bold text-foreground">{label}</p>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={label}>
        {PDV_DISCOUNT_REASONS.map((r) => {
          const selected = value.category === r.category;
          return (
            <button
              key={r.category}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() =>
                onChange({
                  category: r.category as PdvDiscountReasonCategory,
                  text: r.category === "outro" ? value.text : "",
                })
              }
              className={`min-h-9 rounded-full border px-3 text-xs font-black transition-colors ${
                selected
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-foreground hover:border-primary"
              }`}
            >
              {r.label}
            </button>
          );
        })}
      </div>
      {value.category === "outro" && (
        <input
          type="text"
          value={value.text}
          onChange={(e) => onChange({ category: "outro", text: e.target.value })}
          placeholder="Descreva o motivo"
          aria-label="Descreva o motivo"
          maxLength={200}
          className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-1 focus:ring-primary/40"
        />
      )}
    </div>
  );
}
