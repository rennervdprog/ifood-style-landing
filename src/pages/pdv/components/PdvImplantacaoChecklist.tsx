import { Check, ChevronRight, X } from "lucide-react";
import type {
  ImplantacaoItem,
  PdvOnboardingStepId,
} from "@/pages/pdv/onboarding";

// Checklist de implantação (PR 4 do pacote P0): marcável, nada
// obrigatório. Item derivado do sinal real aparece marcado
// sozinho; a marcação manual é override persistido na loja.
// Branco + laranja sólido só em selo/botão/ícone/borda.

interface Props {
  items: ImplantacaoItem[];
  onToggle: (id: PdvOnboardingStepId, done: boolean) => void;
  onAction: (id: PdvOnboardingStepId) => void;
  onDismiss: () => void;
}

export function PdvImplantacaoChecklist({
  items,
  onToggle,
  onAction,
  onDismiss,
}: Props) {
  const doneCount = items.filter((i) => i.done).length;
  return (
    <section
      aria-label="Checklist de implantação"
      className="mx-3 mt-3 max-h-[45dvh] shrink-0 overflow-y-auto rounded-2xl border border-border bg-card p-4"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-black leading-tight">
            Primeiros passos da sua loja
          </h2>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {doneCount} de {items.length} feitos. Nada é obrigatório —
            faça no seu ritmo, sem travar o caixa.
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs font-black text-primary-foreground">
          {doneCount}/{items.length}
        </span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Esconder checklist"
          className="shrink-0 rounded-xl p-1.5 transition-colors hover:bg-muted"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <ul className="mt-3 space-y-2">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-start gap-3 rounded-xl border border-border px-3 py-2.5"
          >
            <button
              type="button"
              role="checkbox"
              aria-checked={item.done}
              aria-label={`Marcar: ${item.title}`}
              disabled={item.derivedDone}
              onClick={() => onToggle(item.id, !item.manualDone)}
              className={
                item.done
                  ? "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
                  : "mt-0.5 h-6 w-6 shrink-0 rounded-full border-2 border-border"
              }
            >
              {item.done && <Check className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => onAction(item.id)}
              className="flex min-w-0 flex-1 items-start gap-2 text-left"
            >
              <span className="min-w-0 flex-1">
                <span
                  className={
                    item.done
                      ? "block text-sm font-black leading-tight text-muted-foreground line-through"
                      : "block text-sm font-black leading-tight"
                  }
                >
                  {item.title}
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                  {item.description}
                </span>
              </span>
              <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
