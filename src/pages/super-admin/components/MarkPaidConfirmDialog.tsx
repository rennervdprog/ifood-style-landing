import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  buildMarkPaidConfirm,
  type ReceivableKind,
  type StoreReceivable,
} from "@/lib/superAdminAReceber";

/* ─────────────────────────────────────────────────────────────
 * MarkPaidConfirmDialog — modal de confirmação do botão "Pago"
 * do A Receber (preview aprovado pelo Renner em 30/12/2026).
 *
 * "Pago" só abre este modal, sem baixar nada. Voltar, o X, clique
 * fora e Escape fecham sem baixar. Só "Confirmar baixa" chama a
 * baixa atual (onConfirm), uma vez: enquanto envia, os botões
 * travam e o modal não fecha; ele fecha só no sucesso. No erro,
 * continua aberto com a mensagem, sem baixar.
 *
 * Usado pelas duas cópias do A Receber (produção e Teste) para o
 * texto e o comportamento nunca divergirem entre elas.
 * ─────────────────────────────────────────────────────────── */

export interface PendingMarkPaid {
  row: StoreReceivable;
  kind: ReceivableKind;
  amount: number;
}

interface Props {
  pending: PendingMarkPaid | null;
  /** Baixa em andamento: trava botões e fechamento (anti duplo toque). */
  submitting: boolean;
  /** Erro da última tentativa de baixa (modal segue aberto). */
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}

const MarkPaidConfirmDialog = ({ pending, submitting, error, onClose, onConfirm }: Props) => {
  const confirm = pending
    ? buildMarkPaidConfirm(pending.row, pending.kind, pending.amount)
    : null;

  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        // Fechar (Voltar/X/fora/Escape) nunca baixa. Durante o envio
        // o fechamento é ignorado: a baixa já está a caminho e o
        // modal fecha sozinho no sucesso.
        if (!open && !submitting) onClose();
      }}
    >
      <DialogContent className="w-[calc(100%-2rem)] max-w-md rounded-2xl">
        <DialogHeader className="text-left">
          <DialogTitle>{confirm?.title ?? "Baixar mensalidade?"}</DialogTitle>
          <DialogDescription>Confira antes de baixar:</DialogDescription>
        </DialogHeader>

        {confirm && (
          <div className="space-y-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-xl border border-border bg-card p-3 text-sm">
              <dt className="text-muted-foreground">Loja</dt>
              <dd className="font-semibold text-foreground">{confirm.storeName}</dd>
              <dt className="text-muted-foreground">Tipo</dt>
              <dd className="font-semibold text-foreground">{confirm.kindLabel}</dd>
              <dt className="text-muted-foreground">Valor</dt>
              <dd className="font-black text-primary tabular-nums">{confirm.amountLabel}</dd>
              {confirm.reference && (
                <>
                  <dt className="text-muted-foreground">Referência</dt>
                  <dd className="font-semibold text-foreground">{confirm.reference}</dd>
                </>
              )}
            </dl>

            <ul className="space-y-1.5 text-sm text-muted-foreground">
              {confirm.consequences.map((line) => (
                <li key={line} className="flex gap-2">
                  <span aria-hidden="true" className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>

            {error && (
              <p
                role="alert"
                className="rounded-xl border border-destructive/40 bg-card p-3 text-sm font-medium text-destructive"
              >
                {error}
              </p>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={onClose}
            className="h-11 w-full sm:w-auto"
          >
            Voltar
          </Button>
          <Button
            type="button"
            disabled={submitting || pending === null}
            onClick={onConfirm}
            className="h-11 w-full sm:w-auto"
          >
            {submitting ? "Baixando…" : "Confirmar baixa"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default MarkPaidConfirmDialog;
