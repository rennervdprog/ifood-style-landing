-- Nome do cliente editável na comanda aberta (caixa).
-- pdv_tabs é somente leitura direta para o dono (RLS owner_read);
-- a edição passa por RPC com dono conferido no servidor.
CREATE OR REPLACE FUNCTION public.pdv_set_tab_customer_name(
  _tab_id uuid,
  _customer_name text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _store_id uuid;
  _status text;
BEGIN
  SELECT store_id, status INTO _store_id, _status
    FROM public.pdv_tabs
   WHERE id = _tab_id
   FOR UPDATE;
  IF _store_id IS NULL THEN
    RAISE EXCEPTION 'tab_not_found';
  END IF;
  PERFORM public.pdv_assert_store_owner(_store_id);
  IF _status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open';
  END IF;
  UPDATE public.pdv_tabs
     SET customer_name = NULLIF(left(trim(COALESCE(_customer_name, '')), 120), ''),
         updated_at = now()
   WHERE id = _tab_id;
END
$function$;

REVOKE ALL ON FUNCTION public.pdv_set_tab_customer_name(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.pdv_set_tab_customer_name(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_set_tab_customer_name(uuid, text) TO authenticated;
