/**
 * Código de barras do PDV (EAN da embalagem / etiqueta da loja).
 *
 * O leitor USB/Bluetooth ("beep") digita o código como teclado e a câmera
 * decodifica no navegador — nos dois casos chega aqui uma string. A busca
 * é: barcode exato primeiro, depois código curto/id exatos e, por último,
 * o fallback antigo (nome contém / id começa com).
 */

export interface BarcodeProductLike {
  id: string;
  name: string;
  barcode?: string | null;
  pdv_short_code?: string | null;
}

/** Remove espaços e separadores comuns de digitação manual. */
export function normalizeBarcode(raw: string): string {
  return (raw || "").trim().replace(/[\s-]/g, "");
}

/**
 * Validação leve do cadastro: opcional; quando preenchido, só dígitos,
 * de 8 a 14 (EAN-8, UPC-A 12, EAN-13, GTIN-14).
 */
export function isValidBarcode(raw: string): boolean {
  const code = normalizeBarcode(raw);
  if (!code) return true;
  return /^[0-9]{8,14}$/.test(code);
}

export function barcodeValidationError(raw: string): string | null {
  if (isValidBarcode(raw)) return null;
  return "Código de barras deve ter só números, de 8 a 14 dígitos (EAN da embalagem).";
}

/**
 * Encontra o produto de um código bipado/lido/digitado.
 * Barcode exato vence qualquer outro match para o bipe da embalagem
 * nunca cair num produto de nome parecido.
 */
export function findProductByScan<T extends BarcodeProductLike>(
  products: T[],
  rawCode: string,
): T | undefined {
  const code = normalizeBarcode(rawCode);
  if (!code) return undefined;
  const lower = code.toLowerCase();
  return (
    products.find((p) => p.barcode && normalizeBarcode(p.barcode) === code) ??
    products.find((p) => (p.pdv_short_code || "").toLowerCase() === lower) ??
    products.find((p) => normalizeBarcode(p.id).toLowerCase() === lower) ??
    products.find(
      (p) =>
        p.name.toLowerCase().includes(lower) ||
        p.id.toLowerCase().startsWith(lower),
    )
  );
}

/**
 * Erro do PostgREST/Postgres quando a coluna `barcode` ainda não existe
 * no banco vivo (migration não aplicada). O front usa isso para cair no
 * select/payload sem a coluna em vez de derrubar a tela.
 */
export function isMissingBarcodeColumnError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string; details?: string };
  const text = `${e.message || ""} ${e.details || ""}`.toLowerCase();
  if (!text.includes("barcode")) return false;
  return (
    e.code === "42703" || // undefined_column
    e.code === "PGRST204" || // coluna fora do schema cache
    text.includes("does not exist") ||
    text.includes("could not find") ||
    text.includes("schema cache")
  );
}

/** Violação do índice único (store_id, barcode): código já em outro produto. */
export function isDuplicateBarcodeError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string };
  return e.code === "23505" && (e.message || "").toLowerCase().includes("barcode");
}
