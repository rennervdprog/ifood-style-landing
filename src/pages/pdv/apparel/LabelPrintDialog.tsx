import { useEffect, useRef, useState } from "react";
import JsBarcode from "jsbarcode";
import { X, Printer, Download, Loader2 } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { toast } from "sonner";

export interface LabelData {
  productName: string;
  size?: string | null;
  color?: string | null;
  price: number;
  sku?: string | null;
  barcode?: string | null;
}

interface Props {
  items: LabelData[];
  onClose: () => void;
}

/** Tamanhos de etiqueta suportados (mm) — item 5. */
export const LABEL_SIZES = [
  { id: "50x30", label: "50 × 30 mm", widthMm: 50, heightMm: 30 },
  { id: "40x25", label: "40 × 25 mm", widthMm: 40, heightMm: 25 },
  { id: "60x40", label: "60 × 40 mm", widthMm: 60, heightMm: 40 },
] as const;

/**
 * Diálogo de impressão de etiquetas (Boutique). Gera Code128 via
 * JsBarcode em SVG, prévia no tamanho escolhido e:
 * - Imprimir: window.print() com @page no tamanho da etiqueta;
 * - Baixar PDF: se o navegador bloquear a impressão (celular sem
 *   diálogo), o PDF com uma etiqueta por página salva/compartilha.
 * Na tela, 1 coluna no celular estreito (320–430px sem overflow);
 * o tamanho físico só vale na impressão/PDF.
 */
export default function LabelPrintDialog({ items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [sizeId, setSizeId] = useState<(typeof LABEL_SIZES)[number]["id"]>("50x30");
  const [downloading, setDownloading] = useState(false);
  const size = LABEL_SIZES.find((s) => s.id === sizeId) ?? LABEL_SIZES[0];

  useEffect(() => {
    if (!ref.current) return;
    ref.current.querySelectorAll<SVGSVGElement>("svg[data-barcode]").forEach((svg) => {
      const code = svg.dataset.barcode || "";
      if (!code) return;
      try {
        JsBarcode(svg, code, {
          format: "CODE128",
          displayValue: true,
          fontSize: 10,
          height: 30,
          margin: 2,
        });
      } catch (e) {
        console.warn("barcode error", e);
      }
    });
  }, [items, sizeId]);

  const handlePrint = () => window.print();

  const handleDownloadPdf = async () => {
    setDownloading(true);
    try {
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF({
        unit: "mm",
        format: [size.widthMm, size.heightMm],
        orientation: size.widthMm >= size.heightMm ? "landscape" : "portrait",
      });
      items.forEach((it, i) => {
        if (i > 0) doc.addPage([size.widthMm, size.heightMm]);
        const cx = size.widthMm / 2;
        doc.setFontSize(8);
        doc.setFont("helvetica", "bold");
        const nameLines = doc.splitTextToSize(it.productName, size.widthMm - 4);
        doc.text(nameLines.slice(0, 2), cx, 4, { align: "center" });
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7);
        const variant = [it.size, it.color].filter(Boolean).join(" · ");
        const skuLine = [variant, it.sku ? `SKU ${it.sku}` : ""]
          .filter(Boolean)
          .join(" · ");
        if (skuLine) doc.text(skuLine, cx, 4 + nameLines.slice(0, 2).length * 3 + 2, { align: "center" });
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9);
        doc.text(formatBRL(it.price), cx, size.heightMm - 9, { align: "center" });
        const code = it.barcode || it.sku || "";
        if (code) {
          doc.setFont("helvetica", "normal");
          doc.setFontSize(7);
          doc.text(code, cx, size.heightMm - 3, { align: "center" });
        }
      });
      doc.save(`etiquetas-${size.id}.pdf`);
      toast.success("PDF de etiquetas baixado.");
    } catch {
      toast.error("Não foi possível gerar o PDF. Tente Imprimir.");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-3 overflow-x-hidden print:static print:bg-transparent print:p-0">
      <div className="bg-background rounded-2xl w-full max-w-lg max-h-[90dvh] overflow-hidden flex flex-col min-w-0 print:max-w-none print:max-h-none print:rounded-none">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 border-b border-border print:hidden">
          <p className="font-bold text-sm">Etiquetas ({items.length})</p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs font-bold text-muted-foreground">
              Tamanho
              <select
                value={sizeId}
                onChange={(e) => setSizeId(e.target.value as typeof sizeId)}
                aria-label="Tamanho da etiqueta"
                className="min-h-10 rounded-lg border border-border bg-card px-2 text-xs font-bold text-foreground"
              >
                {LABEL_SIZES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              onClick={handleDownloadPdf}
              disabled={downloading}
              className="flex min-h-10 items-center gap-1.5 border border-border bg-card rounded-lg px-3 text-xs font-bold disabled:opacity-50"
            >
              {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              Baixar PDF
            </button>
            <button
              onClick={handlePrint}
              className="flex min-h-10 items-center gap-1.5 bg-primary text-primary-foreground rounded-lg px-3 text-xs font-bold"
            >
              <Printer className="h-3.5 w-3.5" /> Imprimir
            </button>
            <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-muted" aria-label="Fechar etiquetas">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <p className="px-3 pt-2 text-xs text-muted-foreground print:hidden">
          Prévia em {size.label}. Se a impressão não abrir neste aparelho,
          baixe o PDF e imprima/compartilhe por ele.
        </p>

        <div ref={ref} className="flex-1 overflow-auto p-3 min-w-0 print:overflow-visible print:p-0">
          <div className="grid grid-cols-1 min-[440px]:grid-cols-2 gap-2 justify-items-center print:block print:gap-0" id="label-sheet">
            {items.map((it, i) => (
              <div
                key={i}
                style={{
                  maxWidth: `${size.widthMm}mm`,
                  minHeight: `${size.heightMm}mm`,
                }}
                className={`border border-dashed border-border rounded-md p-1.5 text-center text-xs break-inside-avoid w-full print:border-none ${i < items.length - 1 ? "print:page-break-after-always" : ""}`}
              >
                <p className="font-bold break-words leading-tight text-xs">{it.productName}</p>
                <p className="text-xs text-muted-foreground break-words">
                  {[it.size, it.color].filter(Boolean).join(" · ")}
                  {it.sku ? ` · SKU ${it.sku}` : ""}
                </p>
                <p className="font-black text-[12px]">{formatBRL(it.price)}</p>
                <svg
                  data-barcode={it.barcode || it.sku || ""}
                  className="mx-auto max-w-full"
                />
              </div>
            ))}
          </div>
        </div>
      </div>

      <style>{`
        @media print {
          @page { size: ${size.widthMm}mm ${size.heightMm}mm; margin: 0; }
          body * { visibility: hidden !important; }
          #label-sheet, #label-sheet * { visibility: visible !important; }
          #label-sheet { position: absolute; left: 0; top: 0; }
        }
      `}</style>
    </div>
  );
}
