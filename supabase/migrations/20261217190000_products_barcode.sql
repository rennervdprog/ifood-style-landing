-- Código de barras (EAN) no produto do PDV — 17/12/2026
--
-- O leitor USB/Bluetooth ("beep") e a câmera do celular leem o código da
-- embalagem; para o bipe encontrar o produto, o EAN precisa estar guardado
-- no cadastro. Unicidade é POR LOJA: duas lojas podem vender o mesmo EAN,
-- mas a mesma loja não pode ter dois produtos com o mesmo código (o bipe
-- ficaria ambíguo).
--
-- O front tolera esta migration ainda não aplicada (select/payload sem a
-- coluna em caso de erro), então código e banco podem subir em qualquer
-- ordem. Aplicar quando o Supabase voltar.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS barcode text;

-- Só dígitos, 8 a 14 (EAN-8, UPC-A, EAN-13, GTIN-14). Vazio vira NULL no
-- front; a constraint também aceita NULL.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'products_barcode_format_chk'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_barcode_format_chk
      CHECK (barcode IS NULL OR barcode ~ '^[0-9]{8,14}$');
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS products_store_barcode_uidx
  ON public.products (store_id, barcode)
  WHERE barcode IS NOT NULL AND barcode <> '';
