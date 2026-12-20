import { useState } from "react";
import { KeyRound, X } from "lucide-react";

interface Props {
  onCancel: () => void;
  /** Motivo confirmado — o próximo passo é o PIN do gerente. */
  onConfirm: (reason: string) => void;
}

/**
 * Item 1 (reteste 22h): liberação do dinheiro acima do dobro do teto
 * só com sangria ou PIN do gerente COM MOTIVO e Auditoria. Este
 * diálogo coleta o motivo antes do PIN; o motivo vai para
 * pdv_drawer_events.reason e aparece na Auditoria junto de quem
 * liberou. Sem motivo (mínimo 3 caracteres) não avança para o PIN.
 */
export function PdvDrawerReleaseDialog({ onCancel, onConfirm }: Props) {
  const [reason, setReason] = useState("");
  const valid = reason.trim().length >= 3;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="w-full max-w-sm overflow-hidden rounded-3xl border border-border bg-card shadow-2xl">
        <div className="flex h-12 items-center justify-between border-b border-border px-4">
          <p className="text-sm font-black">Liberar venda em dinheiro</p>
          <button
            type="button"
            onClick={onCancel}
            className="rounded p-1 hover:bg-muted"
            aria-label="Fechar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-4 p-5">
          <p className="text-sm leading-relaxed text-muted-foreground">
            A gaveta está acima do dobro do teto e a venda em dinheiro
            está bloqueada. A liberação do gerente vale até a próxima
            sangria e fica registrada na Auditoria com o motivo.
          </p>
          <div className="space-y-2">
            <label
              htmlFor="pdv-drawer-release-reason"
              className="text-xs font-bold uppercase text-muted-foreground"
            >
              Motivo da liberação
            </label>
            <input
              id="pdv-drawer-release-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex.: sangria só no fim do turno"
              maxLength={200}
              className="w-full rounded-xl bg-muted/40 px-3 py-3 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <button
            type="button"
            disabled={!valid}
            onClick={() => valid && onConfirm(reason.trim())}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary font-black text-primary-foreground disabled:opacity-60"
          >
            <KeyRound className="h-4 w-4" />
            Continuar para o PIN do gerente
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="h-11 w-full rounded-xl border border-border bg-card text-sm font-black text-foreground hover:bg-muted/50"
          >
            Cancelar e fazer sangria
          </button>
        </div>
      </div>
    </div>
  );
}
