import { useState } from "react";
import { KeyRound, ShieldCheck, SlidersHorizontal } from "lucide-react";

const SLIDES = [
  {
    icon: ShieldCheck,
    title: "Agora quem manda no PIN é você",
    text: "Na aba Gerente, dentro de Configurações, você escolhe quais ações pedem o PIN do gerente na sua loja.",
  },
  {
    icon: KeyRound,
    title: "Loja nova já vem no Recomendado",
    text: "Sangria, desconto acima do limite, cancelar venda, reembolso, criar/editar produto e ajustar estoque pedem PIN. O resto da rotina entra direto, sem travar o caixa.",
  },
  {
    icon: SlidersHorizontal,
    title: "Dono no caixa ou loja com funcionário",
    text: "Use um perfil pronto ou ligue e desligue ação por ação. Salvar operador e alterar limites do caixa sempre pedem PIN, sem exceção.",
  },
];

/** Tutorial de primeiro acesso da aba do gerente (3 telas). */
export function PdvManagerTutorial({
  onClose,
  onOpenSettings,
}: {
  onClose: () => void;
  onOpenSettings: () => void;
}) {
  const [step, setStep] = useState(0);
  const slide = SLIDES[step];
  const Icon = slide.icon;
  const last = step === SLIDES.length - 1;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
      <div className="w-full max-w-sm rounded-3xl bg-card p-5 shadow-xl">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10">
          <Icon className="h-6 w-6 text-primary" />
        </div>
        <h2 className="mt-3 text-base font-black">{slide.title}</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
          {slide.text}
        </p>
        <div className="mt-4 flex justify-center gap-1.5">
          {SLIDES.map((_, i) => (
            <span
              key={i}
              className={`h-1.5 rounded-full ${i === step ? "w-6 bg-primary" : "w-1.5 bg-border"}`}
            />
          ))}
        </div>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-11 rounded-xl border border-border px-4 text-sm font-black"
          >
            Pular
          </button>
          {step > 0 && (
            <button
              type="button"
              onClick={() => setStep(step - 1)}
              className="h-11 rounded-xl border border-border px-4 text-sm font-black"
            >
              Voltar
            </button>
          )}
          <button
            type="button"
            onClick={() => (last ? onOpenSettings() : setStep(step + 1))}
            className="h-11 flex-1 rounded-xl bg-primary text-sm font-black text-primary-foreground"
          >
            {last ? "Ver a aba do gerente" : "Continuar"}
          </button>
        </div>
      </div>
    </div>
  );
}
