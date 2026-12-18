import { useState } from "react";
import { ScanLine } from "lucide-react";
import BarcodeScanner from "@/components/BarcodeScanner";
import { barcodeValidationError, normalizeBarcode } from "@/lib/barcode";

/**
 * Campo "Código de barras (EAN)" do cadastro de produto, com botão de
 * ler pela câmera para preencher. Compartilhado pelos formulários
 * Reorg/Teste para os dois painéis ficarem iguais.
 */
export const BarcodeField = ({
  value,
  onChange,
}: {
  value: string;
  onChange: (barcode: string) => void;
}) => {
  const [scannerOpen, setScannerOpen] = useState(false);
  const error = value ? barcodeValidationError(value) : null;

  return (
    <div className="space-y-1.5">
      <label htmlFor="product-barcode" className="text-sm font-bold text-foreground">
        Código de barras (EAN)
      </label>
      <div className="flex gap-2">
        <input
          id="product-barcode"
          type="text"
          inputMode="numeric"
          placeholder="Ex.: 7894900011517 (opcional)"
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/[^0-9]/g, ""))}
          aria-invalid={!!error}
          className={`flex-1 min-w-0 bg-background text-foreground px-3 py-2.5 rounded-lg text-sm border focus:border-primary focus:outline-none font-medium ${error ? "border-destructive" : "border-border"}`}
        />
        <button
          type="button"
          onClick={() => setScannerOpen(true)}
          aria-label="Ler código de barras pela câmera"
          title="Ler código de barras pela câmera"
          className="shrink-0 px-3 rounded-lg border border-border flex items-center gap-1.5 text-sm font-bold hover:border-primary hover:text-primary transition-colors"
        >
          <ScanLine className="h-4 w-4" />
          Ler
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-sm font-medium text-destructive">{error}</p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Com o código cadastrado, bipar a embalagem no PDV joga o produto direto na venda.
        </p>
      )}
      {scannerOpen && (
        <BarcodeScanner
          onScan={(code) => {
            onChange(normalizeBarcode(code));
            setScannerOpen(false);
          }}
          onClose={() => setScannerOpen(false)}
        />
      )}
    </div>
  );
};
