// Layout ÚNICO da etiqueta boutique (resíduo 20/12/2026, item 2).
// Prévia na tela, impressão e PDF consomem as MESMAS linhas e os
// mesmos tamanhos de fonte calculados aqui — prévia igual ao PDF
// por construção, não por coincidência de CSS.
// SKU quebra SÓ no hífen (controlado): "E2E1236-P-BRANCO" vira
// "E2E1236-P-" + "BRANCO", nunca "BR/ANCO". Segmento longo demais
// encolhe a fonte (monospace) em vez de partir a palavra.

export interface LabelSizeMm {
  id: string;
  label: string;
  widthMm: number;
  heightMm: number;
}

export interface LabelLayoutInput {
  productName: string;
  size?: string | null;
  color?: string | null;
  priceText: string;
  sku?: string | null;
  barcode?: string | null;
}

export interface LabelLayout {
  nameLines: string[];
  nameFontPt: number;
  variantLine: string;
  skuLines: string[];
  skuFontPt: number;
  priceText: string;
  priceFontPt: number;
  code: string;
  codeFontPt: number;
  barcodeHeightMm: number;
  paddingMm: number;
}

const PT_TO_MM = 25.4 / 72;
// Largura média de caractere monospace ≈ 0,6 em; proporcional ≈ 0,52 em.
const MONO_CHAR_EM = 0.6;
const PROP_CHAR_EM = 0.52;

/** Fonte (pt) para a linha mais longa caber em widthMm, com teto/piso. */
export function fitFontPt(
  lines: string[],
  widthMm: number,
  maxPt: number,
  minPt: number,
  mono = false,
): number {
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  if (!longest) return maxPt;
  const charEm = mono ? MONO_CHAR_EM : PROP_CHAR_EM;
  const fit = widthMm / (longest * charEm * PT_TO_MM);
  return Math.max(minPt, Math.min(maxPt, Math.floor(fit * 10) / 10));
}

/**
 * Quebra um SKU/código só nos hífens, mantendo o hífen no fim da
 * linha. Nenhum segmento é partido no meio: se um segmento sozinho
 * passa de maxChars, ele fica inteiro numa linha (a fonte encolhe
 * via fitFontPt) — palavra nunca é cortada.
 */
export function breakSkuLines(sku: string, maxChars: number): string[] {
  const clean = (sku || "").trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const segments = clean.split("-").filter(Boolean);
  const lines: string[] = [];
  let current = "";
  segments.forEach((seg, i) => {
    const piece = i < segments.length - 1 ? `${seg}-` : seg;
    if (current && current.length + piece.length > maxChars) {
      lines.push(current);
      current = piece;
    } else {
      current += piece;
    }
  });
  if (current) lines.push(current);
  return lines;
}

/** Nome em até 2 linhas quebrando em espaços (nunca no meio da palavra). */
export function wrapNameLines(name: string, maxChars: number): string[] {
  const words = (name || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (current && current.length + 1 + word.length > maxChars) {
      lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(current);
  if (lines.length <= 2) return lines;
  // Nome muito longo: 2ª linha junta o resto e a fonte encolhe.
  return [lines[0], lines.slice(1).join(" ")];
}

export function buildLabelLayout(
  item: LabelLayoutInput,
  size: LabelSizeMm,
): LabelLayout {
  const paddingMm = 1.5;
  const innerMm = size.widthMm - paddingMm * 2;
  const small = size.heightMm <= 25; // 40x25

  const nameMaxChars = Math.max(8, Math.floor(innerMm / (8 * PROP_CHAR_EM * PT_TO_MM)));
  const nameLines = wrapNameLines(item.productName, nameMaxChars);
  const nameFontPt = fitFontPt(nameLines, innerMm, small ? 7.5 : 8.5, 5);

  const variantLine = [item.size, item.color]
    .map((s) => (s || "").trim())
    .filter(Boolean)
    .join(" · ");

  // SKU monospace: mira ~7pt; quebra no hífen antes de encolher.
  const sku = (item.sku || "").trim();
  const skuMaxChars = Math.max(
    8,
    Math.floor(innerMm / (7 * MONO_CHAR_EM * PT_TO_MM)),
  );
  const skuLines = sku ? breakSkuLines(`SKU ${sku}`, skuMaxChars) : [];
  const skuFontPt = fitFontPt(skuLines, innerMm, 7, 4.5, true);

  const code = (item.barcode || item.sku || "").trim();
  const codeFontPt = fitFontPt([code], innerMm, 6.5, 4.5, true);

  return {
    nameLines,
    nameFontPt,
    variantLine,
    skuLines,
    skuFontPt,
    priceText: item.priceText,
    priceFontPt: small ? 9 : 10.5,
    code,
    codeFontPt,
    barcodeHeightMm: small ? 5.5 : 7,
    paddingMm,
  };
}
