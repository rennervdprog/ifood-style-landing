import { Check, ChevronRight, X } from "lucide-react";
import type {
  ImplantacaoItem,
  PdvOnboardingStepId,
} from "@/pages/pdv/onboarding";

// Checklist de implantação (PR 4 do pacote P0): marcável, nada
// obrigatório. Item derivado do sinal real aparece marcado
// sozinho; a marcação manual é override persistido na loja.
// Branco + laranja sólido só em selo/botão/ícone/borda.
//
// Correção mobile (preview aprovado pelo Renner em 30/12/2026):
// cartão no fluxo da página, sem altura máxima nem rolagem
// interna (era rolagem dentro de rolagem). Título, selo com o
// contador e fechar numa linha só; itens empilhados com alvo de
// toque de 44px.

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
      className="mx-3 mt-3 shrink-0 rounded-2xl border border-border bg-card p-4"
    >
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 text-sm font-black leading-tight">
          Primeiros passos da sua loja
        </h2>
        <span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs font-black text-primary-foreground">
          {doneCount}/{items.length}
        </span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Esconder checklist"
          className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors hover:bg-muted"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
        {doneCount} de {items.length} feitos. Nada é obrigatório —
        faça no seu ritmo, sem travar o caixa.
      </p>

      <ul className="mt-3 space-y-2">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-center gap-1 rounded-xl border border-border px-2 py-2"
          >
            <button
              type="button"
              role="checkbox"
              aria-checked={item.done}
              aria-label={`Marcar: ${item.title}`}
              disabled={item.derivedDone}
              onClick={() => onToggle(item.id, !item.manualDone)}
              className="flex h-11 w-11 shrink-0 items-center justify-center"
            >
              <span
                className={
                  item.done
                    ? "flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground"
                    : "h-6 w-6 rounded-full border-2 border-border"
                }
              >
                {item.done && <Check className="h-4 w-4" />}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onAction(item.id)}
              className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 text-left"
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
              <ChevronRight className="h-4 w-4 shrink-0 text-primary" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
