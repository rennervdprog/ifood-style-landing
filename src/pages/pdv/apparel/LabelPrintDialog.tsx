import { useEffect, useRef, useState } from "react";
import JsBarcode from "jsbarcode";
import { X, Printer, Download, Loader2 } from "lucide-react";
import { formatBRL } from "@/lib/utils";
import { toast } from "sonner";
import { buildLabelLayout } from "./labelLayout";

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
 * Diálogo de impressão de etiquetas (Boutique). Prévia, impressão
 * e PDF consomem o MESMO layout (labelLayout): mesmas linhas,
 * mesma quebra de SKU só no hífen, mesma fonte — prévia igual ao
 * PDF por construção. Barcode Code128 de verdade nos três (SVG na
 * prévia/impressão, PNG do mesmo JsBarcode no PDF; antes o PDF
 * trazia só o código em texto, sem barras).
 * - Imprimir: window.print() com @page no tamanho da etiqueta;
 * - Baixar PDF: uma etiqueta por página no tamanho exato (mm).
 * Na tela, 1 coluna em 320–430px sem overflow; toque >=44px.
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
          displayValue: false,
          height: 40,
          width: 1.6,
          margin: 0,
        });
        svg.setAttribute("preserveAspectRatio", "none");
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
        const layout = buildLabelLayout(
          { ...it, priceText: formatBRL(it.price) },
          size,
        );
        const cx = size.widthMm / 2;
        let y = layout.paddingMm + layout.nameFontPt * 0.35;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(layout.nameFontPt);
        doc.text(layout.nameLines, cx, y, { align: "center" });
        y += layout.nameLines.length * layout.nameFontPt * 0.42;
        if (layout.variantLine) {
          doc.setFont("helvetica", "normal");
          doc.setFontSize(7);
          doc.text(layout.variantLine, cx, y, { align: "center" });
          y += 3;
        }
        if (layout.skuLines.length) {
          doc.setFont("courier", "normal");
          doc.setFontSize(layout.skuFontPt);
          doc.text(layout.skuLines, cx, y, { align: "center" });
          y += layout.skuLines.length * layout.skuFontPt * 0.42;
        }
        doc.setFont("helvetica", "bold");
        doc.setFontSize(layout.priceFontPt);
        doc.text(layout.priceText, cx, y + 1, { align: "center" });
        if (layout.code) {
          // Barcode de verdade no PDF: mesmo JsBarcode da prévia,
          // rasterizado em canvas e embutido como imagem.
          const canvas = document.createElement("canvas");
          JsBarcode(canvas, layout.code, {
            format: "CODE128",
            displayValue: false,
            height: 60,
            width: 2,
            margin: 0,
          });
          const barcodeW = size.widthMm - layout.paddingMm * 4;
          const barcodeY = size.heightMm - layout.paddingMm - 3.2 - layout.barcodeHeightMm;
          doc.addImage(
            canvas.toDataURL("image/png"),
            "PNG",
            cx - barcodeW / 2,
            barcodeY,
            barcodeW,
            layout.barcodeHeightMm,
          );
          doc.setFont("courier", "normal");
          doc.setFontSize(layout.codeFontPt);
          doc.text(layout.code, cx, size.heightMm - layout.paddingMm, {
            align: "center",
          });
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
                className="min-h-11 rounded-lg border border-border bg-card px-2 text-xs font-bold text-foreground"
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
              className="flex min-h-11 items-center gap-1.5 border border-border bg-card rounded-lg px-3 text-xs font-bold disabled:opacity-50"
            >
              {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              Baixar PDF
            </button>
            <button
              onClick={handlePrint}
              className="flex min-h-11 items-center gap-1.5 bg-primary text-primary-foreground rounded-lg px-3 text-xs font-bold"
            >
              <Printer className="h-3.5 w-3.5" /> Imprimir
            </button>
            <button onClick={onClose} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-muted" aria-label="Fechar etiquetas">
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
            {items.map((it, i) => {
              const layout = buildLabelLayout(
                { ...it, priceText: formatBRL(it.price) },
                size,
              );
              const pt = (v: number) => `${(v * 96) / 72}px`;
              return (
                <div
                  key={i}
                  style={{
                    width: `min(100%, ${size.widthMm}mm)`,
                    aspectRatio: `${size.widthMm} / ${size.heightMm}`,
                    padding: `${layout.paddingMm}mm`,
                  }}
                  className={`flex flex-col items-center justify-between overflow-hidden border border-dashed border-border bg-white text-center text-black print:border-none ${i < items.length - 1 ? "print:page-break-after-always" : ""}`}
                >
                  <div className="w-full min-w-0">
                    {layout.nameLines.map((line, j) => (
                      <p key={j} className="font-bold leading-tight" style={{ fontSize: pt(layout.nameFontPt) }}>
                        {line}
                      </p>
                    ))}
                    {layout.variantLine && (
                      <p className="leading-tight text-neutral-600" style={{ fontSize: pt(7) }}>
                        {layout.variantLine}
                      </p>
                    )}
                    {layout.skuLines.map((line, j) => (
                      <p
                        key={j}
                        className="whitespace-nowrap font-mono leading-tight"
                        style={{ fontSize: pt(layout.skuFontPt) }}
                      >
                        {line}
                      </p>
                    ))}
                    <p className="font-black leading-tight" style={{ fontSize: pt(layout.priceFontPt) }}>
                      {layout.priceText}
                    </p>
                  </div>
                  {layout.code && (
                    <div className="w-full min-w-0">
                      <svg
                        data-barcode={layout.code}
                        className="mx-auto block w-full"
                        style={{ height: `${layout.barcodeHeightMm}mm` }}
                        role="img"
                        aria-label={`Código de barras ${layout.code}`}
                      />
                      <p
                        className="whitespace-nowrap font-mono leading-tight"
                        style={{ fontSize: pt(layout.codeFontPt) }}
                      >
                        {layout.code}
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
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
