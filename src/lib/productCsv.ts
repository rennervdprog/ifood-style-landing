import { barcodeValidationError, normalizeBarcode } from "@/lib/barcode";

/**
 * Importação de produtos por CSV (varejo + compatibilidade).
 * Colunas novas (cabeçalho, qualquer ordem):
 * nome, preco, custo, codigo_barras, codigo_interno, estoque,
 * estoque_minimo, unidade, categoria/secao, descricao, somente_pdv.
 * CSV antigo de 5 colunas (Seção;Nome;Descrição;Preço;Disponível)
 * continua funcionando pela posição.
 */
export interface ParsedCsvProduct {
  section: string;
  name: string;
  description: string;
  price: number;
  available: boolean;
  cost?: number;
  barcode?: string;
  internalCode?: string;
  stock?: number;
  minStock?: number;
  unit?: string;
  pdvOnly?: boolean;
  valid: boolean;
  error?: string;
}

const normHeader = (h: string) =>
  h.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/["\s]/g, "");

const HEADER_ALIASES: Record<string, string> = {
  nome: "name", produto: "name",
  preco: "price", precovenda: "price", valor: "price",
  custo: "cost", precocusto: "cost",
  codigobarras: "barcode", codigo_barras: "barcode", ean: "barcode", gtin: "barcode",
  codigointerno: "internalCode", codigo_interno: "internalCode", sku: "internalCode", codigo: "internalCode",
  estoque: "stock", quantidade: "stock", qtd: "stock",
  estoqueminimo: "minStock", estoque_minimo: "minStock", minimo: "minStock",
  unidade: "unit", un: "unit",
  categoria: "section", secao: "section",
  descricao: "description",
  somentepdv: "pdvOnly", somente_pdv: "pdvOnly",
  disponivel: "available", ativo: "available",
};

const parseNumber = (raw: string | undefined): number => {
  if (!raw) return 0;
  const cleaned = raw.replace(/[R$\s]/g, "");
  // 1.234,56 (pt-BR) ou 1234.56
  const normalized = cleaned.includes(",")
    ? cleaned.replace(/\./g, "").replace(",", ".")
    : cleaned;
  return parseFloat(normalized.replace(/[^0-9.\-]/g, "")) || 0;
};

const parseBool = (raw: string | undefined, fallback: boolean): boolean => {
  if (raw === undefined || raw === "") return fallback;
  return !["nao", "não", "false", "0", "n"].includes(raw.toLowerCase().trim());
};

export function parseProductCsv(text: string): ParsedCsvProduct[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const sep = lines[0].includes(";") ? ";" : ",";
  const splitRow = (row: string) => row.split(sep).map((c) => c.replace(/^"|"$/g, "").trim());
  const headers = splitRow(lines[0]).map((h) => HEADER_ALIASES[normHeader(h)] || normHeader(h));
  const isNewFormat = headers.includes("name") && headers.includes("price") &&
    (headers.includes("barcode") || headers.includes("cost") || headers.includes("stock") || headers[0] === "name");

  const seenBarcodes = new Set<string>();
  const seenInternals = new Set<string>();

  return lines.slice(1).map((row) => {
    const cols = splitRow(row);
    const get = (key: string, oldIdx: number) => {
      if (isNewFormat) {
        const idx = headers.indexOf(key);
        return idx >= 0 ? cols[idx] : undefined;
      }
      return cols[oldIdx];
    };
    const section = get("section", 0) || "Sem Seção";
    const name = get("name", 1) || "";
    const description = get("description", 2) || "";
    const price = parseNumber(get("price", 3));
    const available = parseBool(get("available", 4), true);
    const cost = parseNumber(get("cost", -1));
    const barcode = normalizeBarcode(get("barcode", -1) || "") || undefined;
    const internalCode = (get("internalCode", -1) || "").trim() || undefined;
    const stockRaw = get("stock", -1);
    const stock = stockRaw !== undefined && stockRaw !== "" ? parseNumber(stockRaw) : undefined;
    const minStockRaw = get("minStock", -1);
    const minStock = minStockRaw !== undefined && minStockRaw !== "" ? parseNumber(minStockRaw) : undefined;
    const unit = (get("unit", -1) || "un").trim().toLowerCase() || "un";
    const pdvOnly = parseBool(get("pdvOnly", -1), false);

    let error: string | undefined;
    if (!name) error = "Nome vazio";
    else if (price <= 0) error = "Preço inválido";
    else if (barcode && barcodeValidationError(barcode)) error = barcodeValidationError(barcode) || undefined;
    else if (barcode && seenBarcodes.has(barcode)) error = `Código de barras ${barcode} repetido na planilha`;
    else if (internalCode && seenInternals.has(internalCode.toLowerCase())) error = `Código interno "${internalCode}" repetido na planilha`;
    if (barcode) seenBarcodes.add(barcode);
    if (internalCode) seenInternals.add(internalCode.toLowerCase());

    return {
      section, name, description, price, available,
      cost: cost > 0 ? cost : undefined,
      barcode, internalCode, stock, minStock, unit, pdvOnly,
      valid: !error, error,
    };
  });
}
