import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { X, Camera } from "lucide-react";

interface Props {
  onScan: (code: string) => void;
  onClose: () => void;
}

/**
 * Scanner de código de barras pela câmera, decodificando no navegador
 * com @zxing/browser (MIT) — EAN-13, EAN-8, UPC, Code 128 e QR.
 * A biblioteca entra por import dinâmico para não pesar no bundle de
 * quem nunca abre a câmera. Sem câmera ou permissão negada, cai para a
 * digitação manual com mensagem clara.
 */
export default function BarcodeScanner({ onScan, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [manual, setManual] = useState("");
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  // onScan muda a cada render do pai; a ref evita reiniciar a câmera.
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    let controls: { stop: () => void } | null = null;
    let cancelled = false;

    (async () => {
      try {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] =
          await Promise.all([import("@zxing/browser"), import("@zxing/library")]);
        if (cancelled || !videoRef.current) return;
        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.CODE_128,
          BarcodeFormat.QR_CODE,
        ]);
        const reader = new BrowserMultiFormatReader(hints, {
          delayBetweenScanAttempts: 150,
        });
        controls = await reader.decodeFromVideoDevice(
          undefined,
          videoRef.current,
          (result) => {
            if (result && !cancelled) {
              cancelled = true;
              controls?.stop();
              onScanRef.current(result.getText());
            }
          },
        );
        if (cancelled) controls.stop();
        else setStarting(false);
      } catch (err: any) {
        if (cancelled) return;
        setStarting(false);
        const name = err?.name || "";
        setCameraError(
          name === "NotAllowedError"
            ? "Permissão da câmera negada. Libere a câmera no navegador ou digite o código abaixo."
            : name === "NotFoundError" || name === "OverconstrainedError"
              ? "Nenhuma câmera encontrada neste aparelho. Digite o código abaixo."
              : "Não deu para abrir a câmera. Digite o código abaixo.",
        );
      }
    })();

    return () => {
      cancelled = true;
      controls?.stop();
    };
  }, []);

  const submitManual = () => {
    const code = manual.trim();
    if (!code) return;
    onScan(code);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2 text-white">
            <Camera className="h-5 w-5" />
            <span className="font-bold">Código de barras</span>
          </div>
          <Button size="sm" variant="ghost" className="text-white" onClick={onClose} aria-label="Fechar scanner">
            <X className="h-5 w-5" />
          </Button>
        </div>

        <div className="space-y-3">
          {!cameraError && (
            <div className="relative overflow-hidden rounded-xl bg-black aspect-[4/3]">
              <video
                ref={videoRef}
                className="h-full w-full object-cover"
                muted
                playsInline
              />
              <div className="pointer-events-none absolute inset-x-8 top-1/2 h-0.5 -translate-y-1/2 bg-primary/80" />
              {starting && (
                <p className="absolute inset-0 flex items-center justify-center text-sm text-white/80">
                  Abrindo a câmera…
                </p>
              )}
            </div>
          )}
          {cameraError && (
            <p role="alert" className="rounded-xl bg-white/10 px-4 py-3 text-sm text-white">
              {cameraError}
            </p>
          )}
          {!cameraError && (
            <p className="text-center text-sm text-white/70">
              Aponte a câmera para o código de barras da embalagem
            </p>
          )}

          <div className="flex gap-2">
            <input
              type="text"
              inputMode="numeric"
              placeholder="Ou digite o código..."
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitManual();
              }}
              className="flex-1 px-4 py-3 rounded-lg bg-white/10 text-white placeholder:text-white/40 border border-white/20"
            />
            <Button disabled={!manual.trim()} onClick={submitManual}>
              Buscar
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
