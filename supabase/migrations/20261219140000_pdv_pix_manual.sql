-- Item 6 do teste como operador comum (19/12/2026): Pix nomeado certo.
-- O PDV nao gera QR Code nem chave Pix: o cliente paga no Pix da loja e
-- o operador confere (manual). Ate aqui esse recebimento era gravado
-- como maquininha_pix e o relatorio chamava de "PIX maquininha".
-- Esta migration (NAO aplicada neste PR) aceita pix_manual como metodo
-- proprio no contexto PDV, sem tocar no historico. Depois de aplicada,
-- o front troca o id do botao "Pix manual" de maquininha_pix para
-- pix_manual (1 linha em src/pages/pdv/constants.ts e no split), e
-- maquininha_pix continua valido para quem recebe Pix na maquininha.
CREATE OR REPLACE FUNCTION public.pdv_normalize_payment_method(
  _method text, _context text DEFAULT 'pdv')
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  m text := regexp_replace(lower(btrim(COALESCE(_method, ''))), '[\s\-]+', '_', 'g');
BEGIN
  RETURN CASE
    WHEN m IN ('dinheiro', 'cash', 'especie', 'espécie') THEN 'dinheiro'
    WHEN m IN ('pix_manual', 'pix_loja')
      THEN CASE WHEN _context = 'manual' THEN 'pix_machine' ELSE 'pix_manual' END
    WHEN m IN ('maquininha_pix', 'pix_machine', 'pix_maquininha')
      THEN CASE WHEN _context = 'manual' THEN 'pix_machine' ELSE 'maquininha_pix' END
    WHEN m = 'pix'
      THEN CASE WHEN _context = 'manual' THEN 'pix_machine' ELSE 'pix_manual' END
    WHEN m IN ('maquininha_credito', 'cartao_credito', 'credito', 'cartao', 'card')
      THEN CASE WHEN _context = 'manual' THEN 'cartao_credito' ELSE 'maquininha_credito' END
    WHEN m IN ('maquininha_debito', 'cartao_debito', 'debito')
      THEN CASE WHEN _context = 'manual' THEN 'cartao_debito' ELSE 'maquininha_debito' END
    WHEN m IN ('fiado', 'a_prazo', 'prazo', 'crediario') THEN 'fiado'
    ELSE NULL
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_normalize_payment_method(text, text)
  FROM PUBLIC, anon, authenticated;
