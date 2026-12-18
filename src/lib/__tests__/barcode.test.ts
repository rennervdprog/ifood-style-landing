import { describe, expect, it } from "vitest";
import {
  barcodeValidationError,
  findProductByScan,
  isDuplicateBarcodeError,
  isMissingBarcodeColumnError,
  isValidBarcode,
  normalizeBarcode,
} from "@/lib/barcode";

const products = [
  { id: "aaa-111", name: "Coca-Cola 350ml", barcode: "7894900011517", pdv_short_code: "01" },
  { id: "bbb-222", name: "7894900011517 promoção", barcode: null, pdv_short_code: "02" },
  { id: "ccc-333", name: "Marmita P", barcode: null, pdv_short_code: "03" },
];

describe("normalizeBarcode / isValidBarcode", () => {
  it("remove espaços e hífens da digitação manual", () => {
    expect(normalizeBarcode(" 7894 9000-11517 ")).toBe("7894900011517");
  });

  it("aceita vazio (campo opcional) e EAN-8/UPC/EAN-13/GTIN-14", () => {
    expect(isValidBarcode("")).toBe(true);
    expect(isValidBarcode("12345670")).toBe(true);
    expect(isValidBarcode("123456789012")).toBe(true);
    expect(isValidBarcode("7894900011517")).toBe(true);
    expect(isValidBarcode("12345678901231")).toBe(true);
  });

  it("recusa letra, curto demais e longo demais", () => {
    expect(isValidBarcode("78949000115A")).toBe(false);
    expect(isValidBarcode("1234567")).toBe(false);
    expect(isValidBarcode("123456789012345")).toBe(false);
    expect(barcodeValidationError("abc")).toMatch(/só números/);
    expect(barcodeValidationError("7894900011517")).toBeNull();
  });
});

describe("findProductByScan", () => {
  it("barcode exato vence produto com o código no nome", () => {
    expect(findProductByScan(products, "7894900011517")?.id).toBe("aaa-111");
  });

  it("código curto e id exatos continuam funcionando", () => {
    expect(findProductByScan(products, "03")?.id).toBe("ccc-333");
    expect(findProductByScan(products, "BBB-222")?.id).toBe("bbb-222");
  });

  it("fallback por nome continua como antes", () => {
    expect(findProductByScan(products, "marmita")?.id).toBe("ccc-333");
  });

  it("código desconhecido ou vazio não encontra nada", () => {
    expect(findProductByScan(products, "7890000000000")).toBeUndefined();
    expect(findProductByScan(products, "  ")).toBeUndefined();
  });
});

describe("erros do banco sem a coluna / duplicado", () => {
  it("reconhece coluna barcode ausente (migration não aplicada)", () => {
    expect(
      isMissingBarcodeColumnError({
        code: "42703",
        message: "column products.barcode does not exist",
      }),
    ).toBe(true);
    expect(
      isMissingBarcodeColumnError({
        code: "PGRST204",
        message: "Could not find the 'barcode' column of 'products' in the schema cache",
      }),
    ).toBe(true);
  });

  it("não confunde outro erro com coluna ausente", () => {
    expect(isMissingBarcodeColumnError({ code: "23505", message: "duplicate key" })).toBe(false);
    expect(isMissingBarcodeColumnError(null)).toBe(false);
    expect(isMissingBarcodeColumnError(new Error("barcode"))).toBe(false);
  });

  it("reconhece barcode duplicado na mesma loja", () => {
    expect(
      isDuplicateBarcodeError({
        code: "23505",
        message: 'duplicate key value violates unique constraint "products_store_barcode_uidx"',
      }),
    ).toBe(true);
    expect(isDuplicateBarcodeError({ code: "23505", message: "outra constraint" })).toBe(false);
  });
});

describe("dígito verificador GTIN (P1)", () => {
  it("aceita EAN-13 válido e recusa dígito errado com motivo", async () => {
    const { isValidBarcode, barcodeValidationError } = await import("@/lib/barcode");
    expect(isValidBarcode("7894900011517")).toBe(true);
    expect(isValidBarcode("7894900011518")).toBe(false);
    expect(barcodeValidationError("7894900011518")).toMatch(/Dígito verificador errado/);
    expect(barcodeValidationError("12345")).toMatch(/não existe/);
    expect(barcodeValidationError("789490001151A")).toMatch(/só números/);
    expect(isValidBarcode("")).toBe(true);
  });
});
