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
  /** Código interno/SKU da loja (coluna ou metadata.internal_code). */
  internal_code?: string | null;
  metadata?: Record<string, any> | null;
  pdv_short_code?: string | null;
}

/** Código interno do produto, venha da coluna ou do metadata. */
export function productInternalCode(p: BarcodeProductLike): string {
  return String(p.internal_code || p.metadata?.internal_code || "").trim();
}

/** Remove espaços e separadores comuns de digitação manual. */
export function normalizeBarcode(raw: string): string {
  return (raw || "").trim().replace(/[\s-]/g, "");
}

/**
 * Normaliza código interno/curto para comparar: minúsculas e sem
 * separadores (hífen, espaço, ponto, barra, underline). "BAN-001",
 * "ban001" e "ban 001" são o mesmo código — item 4 do teste do
 * operador (19/12/2026): com e sem hífen precisa achar igual na venda,
 * em Produtos e em Estoque.
 */
export function normalizeInternalCode(raw: string | null | undefined): string {
  return (raw || "").toLowerCase().replace(/[\s\-._/]/g, "");
}

/**
 * Dígito verificador GTIN (EAN-8, UPC-A, EAN-13, GTIN-14): pesos 3/1
 * alternados a partir da direita (sem contar o próprio verificador).
 */
export function gtinCheckDigit(codeWithoutCheck: string): number {
  let sum = 0;
  const digits = codeWithoutCheck.split("").reverse();
  digits.forEach((d, i) => {
    sum += Number(d) * (i % 2 === 0 ? 3 : 1);
  });
  return (10 - (sum % 10)) % 10;
}

export const GTIN_LENGTHS = [8, 12, 13, 14] as const;

/**
 * Validação do cadastro: opcional; quando preenchido, precisa ser
 * EAN-8, UPC-A (12), EAN-13 ou GTIN-14 com dígito verificador certo.
 */
export function isValidBarcode(raw: string): boolean {
  return barcodeValidationError(raw) === null;
}

export function barcodeValidationError(raw: string): string | null {
  const code = normalizeBarcode(raw);
  if (!code) return null;
  if (!/^[0-9]+$/.test(code)) {
    return "Código de barras deve ter só números (o EAN da embalagem). Confira se não entrou letra ou símbolo.";
  }
  if (!(GTIN_LENGTHS as readonly number[]).includes(code.length)) {
    return `Código de barras com ${code.length} dígitos não existe: use EAN-8, UPC-A (12), EAN-13 ou GTIN-14. Se for código da sua loja, use o campo "Código interno".`;
  }
  const expected = gtinCheckDigit(code.slice(0, -1));
  if (expected !== Number(code[code.length - 1])) {
    return `Dígito verificador errado: o código ${code} não fecha (o último dígito deveria ser ${expected}). Confira os números da embalagem.`;
  }
  return null;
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
  const norm = normalizeInternalCode(rawCode);
  return (
    products.find((p) => p.barcode && normalizeBarcode(p.barcode) === code) ??
    products.find(
      (p) => !!norm && normalizeInternalCode(productInternalCode(p)) === norm,
    ) ??
    products.find(
      (p) => !!norm && normalizeInternalCode(p.pdv_short_code) === norm,
    ) ??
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
  // `internal_code` entra no mesmo select do catálogo: se a coluna dela
  // é a que falta, o fallback sem as colunas novas também precisa rodar
  // (senão o catálogo inteiro volta vazio).
  if (!text.includes("barcode") && !text.includes("internal_code") && !text.includes("pdv_product_type")) return false;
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

/**
 * Busca da lista/PDV/Produtos/Estoque: nome, código de barras, código
 * interno ou cód. curto — exato e parcial, com ou sem hífen
 * ("BAN-001", "ban001" e "ban-00" encontram o mesmo produto).
 */
export function matchesProductSearch(p: BarcodeProductLike, rawQuery: string): boolean {
  const q = (rawQuery || "").trim().toLowerCase();
  if (!q) return true;
  const qDigits = normalizeBarcode(rawQuery);
  const qNorm = normalizeInternalCode(rawQuery);
  return (
    p.name.toLowerCase().includes(q) ||
    (!!qDigits && !!p.barcode && normalizeBarcode(p.barcode).includes(qDigits)) ||
    (!!qNorm && normalizeInternalCode(productInternalCode(p)).includes(qNorm)) ||
    (!!qNorm && normalizeInternalCode(p.pdv_short_code).includes(qNorm))
  );
}
