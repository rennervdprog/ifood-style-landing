import { Check } from "lucide-react";
import { formatBRL } from "@/lib/utils";

interface PdvSaleSuccessScreenProps {
  total: number;
  paymentMethodLabel: string;
  cashReceived: number | null; // valor entregue (só quando dinheiro)
  troco: number | null; // troco devolvido (só quando dinheiro)
  onNewSale: () => void;
  // Item 4 (boutique 20/12): número da venda no sucesso. Sequencial
  // por loja quando a migration entrou; antes dela, código curto do
  // pedido. Venda na fila offline ainda não tem número do servidor.
  orderId?: string | null;
  saleNumber?: number | null;
  offlineQueued?: boolean;
}

export const PdvSaleSuccessScreen = ({
  total,
  paymentMethodLabel,
  cashReceived,
  troco,
  onNewSale,
  orderId,
  saleNumber,
  offlineQueued,
}: PdvSaleSuccessScreenProps) => {
  const saleLabel = offlineQueued
    ? "Venda na fila — número ao sincronizar"
    : saleNumber
      ? `Venda #${saleNumber}`
      : orderId
        ? `Venda …${orderId.slice(-6).toUpperCase()}`
        : null;
  const valorRecebido = cashReceived ?? total;
  const isDinheiro = troco !== null;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-white">
      {/* Conteúdo central — min-h-0 + overflow-y-auto (item 12): em janelas
          baixas quem cede é o miolo (encolhe/rola), nunca o rodapé. Sem
          isso a altura mínima intrínseca do miolo empurrava o botão
          "Nova venda" para além da coluna do caixa (overflow-hidden) e
          ele ficava cortado/inalcançável no layout desktop. */}
      <div className="flex flex-1 min-h-0 flex-col items-center justify-center overflow-y-auto px-7 py-8 text-center">
        <div
          className="mb-5 flex items-center justify-center rounded-full"
          style={{
            width: 110,
            height: 110,
            backgroundColor: "#16A34A",
            boxShadow: "0 12px 30px rgba(22, 163, 74, 0.35)",
          }}
        >
          <Check size={52} strokeWidth={3} className="text-white" />
        </div>

        <h2 className="mb-1.5 text-2xl font-extrabold text-neutral-900">
          Venda concluída!
        </h2>
        <p className="text-sm leading-relaxed text-neutral-500">
          Pode chamar o próximo cliente.
        </p>
        {saleLabel && (
          <p className="mt-2 inline-block rounded-full bg-neutral-100 px-3 py-1 text-sm font-extrabold text-neutral-800">
            {saleLabel}
          </p>
        )}

        {/* Recibo */}
        <div
          className="mt-5 w-full border border-dashed border-neutral-300 bg-neutral-50 p-4 text-left"
          style={{ borderRadius: 14 }}
        >
          <div className="flex justify-between py-1 text-sm text-neutral-500">
            <span>Valor recebido</span>
            <b className="font-bold text-neutral-900">
              {formatBRL(valorRecebido)}
            </b>
          </div>
          <div className="flex justify-between py-1 text-sm text-neutral-500">
            <span>Forma</span>
            <b className="font-bold text-neutral-900">{paymentMethodLabel}</b>
          </div>
          {isDinheiro && (
            <div className="flex justify-between py-1 text-sm text-neutral-500">
              <span>Troco devolvido</span>
              <b className="font-bold text-neutral-900">{formatBRL(troco)}</b>
            </div>
          )}
          <div className="mt-1.5 flex justify-between border-t border-neutral-200 pt-2.5 text-base text-neutral-500">
            <span>Total da venda</span>
            <b className="font-extrabold text-neutral-900">
              {formatBRL(total)}
            </b>
          </div>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-neutral-500">
          Cupom não fiscal — o ItaSuper não emite nota fiscal nem NFC-e.
        </p>
      </div>

      {/* CTA fixo no rodapé — shrink-0: o botão nunca encolhe nem é cortado.
          A11 (Fase 2): ação primária em laranja da marca #FF6A00, não verde.
          O círculo de check acima fica verde — semântica de sucesso, fora
          deste escopo (decisão registrada no PR). */}
      <div className="shrink-0 px-4 pb-5">
        <button
          type="button"
          onClick={onNewSale}
          className="w-full font-extrabold text-white cursor-pointer select-none"
          style={{
            height: 56,
            borderRadius: 16,
            backgroundColor: "#FF6A00",
            fontSize: 17,
            boxShadow: "0 8px 20px rgba(255, 106, 0, 0.3)",
          }}
        >
          Nova venda
        </button>
      </div>
    </div>
  );
};
