-- Bloco 6 (medios e UX) do pacote E2E PDV aprovado em 18/12/2026.
-- M6 formas de pagamento fechadas + fiado com cliente; M7 cancelar pos-
-- fechamento ajusta a diferenca; M8 remover item so de comanda aberta;
-- M10 operadores (PIN unico, ultimo gerente, id inexistente); M1 sangria
-- ate o saldo da gaveta + operador valido; baixos: replay idempotente
-- apos fechamento, soma de pagamentos no centavo, quantidade fracionada
-- so por peso, limites saos, closing_method/denominacoes validados,
-- resumo do turno completo, stock_adjust zera com motivo e recusa
-- saida acima do saldo. Definicoes a partir das vivas em 18/12/2026.

-- ── Helpers internos (sem EXECUTE p/ anon/authenticated) ─────────────
-- Lista canonica do PDV (PDV_METHODS do front): dinheiro,
-- maquininha_credito, maquininha_debito, maquininha_pix + fiado.
-- Pedido manual (delivery) usa dinheiro, cartao_credito, cartao_debito,
-- pix_machine + fiado. Aliases historicos normalizam (caixa/espaco/
-- hifen); inventado (bitcoin_xyz) e recusado. Historico nao e tocado.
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
    WHEN m IN ('maquininha_pix', 'pix', 'pix_machine', 'pix_maquininha')
      THEN CASE WHEN _context = 'manual' THEN 'pix_machine' ELSE 'maquininha_pix' END
    WHEN m IN ('maquininha_credito', 'cartao_credito', 'credito', 'cartao', 'card')
      THEN CASE WHEN _context = 'manual' THEN 'cartao_credito' ELSE 'maquininha_credito' END
    WHEN m IN ('maquininha_debito', 'cartao_debito', 'debito')
      THEN CASE WHEN _context = 'manual' THEN 'cartao_debito' ELSE 'maquininha_debito' END
    WHEN m IN ('fiado', 'a_prazo', 'prazo', 'crediario') THEN 'fiado'
    ELSE NULL
  END;
END;
$function$;

-- Saldo da gaveta do turno (mesma formula do fechamento M2):
-- abertura + vendas em dinheiro (sem canceladas) + suprimentos - sangrias.
CREATE OR REPLACE FUNCTION public.pdv_drawer_balance(_session_id uuid, _store_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_opening numeric;
  v_balance numeric;
BEGIN
  SELECT opening_amount INTO v_opening FROM public.pdv_sessions
   WHERE id = _session_id AND store_id = _store_id;
  SELECT COALESCE(v_opening, 0)
       + COALESCE(SUM(amount) FILTER (
           WHERE type = 'sale' AND payment_method = 'dinheiro'
             AND NOT EXISTS (
               SELECT 1 FROM public.orders o
               WHERE o.id = m.order_id AND o.status = 'cancelado')
             AND NOT EXISTS (
               SELECT 1 FROM public.pdv_movements c
               WHERE c.session_id = _session_id
                 AND c.type = 'cancellation'
                 AND c.order_id = m.order_id)), 0)
       + COALESCE(SUM(amount) FILTER (WHERE type = 'suprimento'), 0)
       - COALESCE(SUM(amount) FILTER (WHERE type = 'sangria'), 0)
    INTO v_balance
    FROM public.pdv_movements m
   WHERE m.session_id = _session_id AND m.store_id = _store_id;
  RETURN COALESCE(v_balance, 0);
END;
$function$;

-- PIN unico na loja. Confere tambem inativos: sem o PIN em texto nao da
-- p/ detectar duplicado na reativacao, entao o duplicado nem nasce
-- enquanto o dono do PIN esta inativo.
CREATE OR REPLACE FUNCTION public.pdv_assert_operator_pin_unique(
  _store_id uuid, _pin text, _exclude_id uuid DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF _pin IS NULL THEN RETURN; END IF;
  IF EXISTS (
    SELECT 1 FROM public.pdv_operators
     WHERE store_id = _store_id
       AND (_exclude_id IS NULL OR id <> _exclude_id)
       AND pin_hash = extensions.crypt(_pin, pin_hash)
  ) THEN
    RAISE EXCEPTION 'pin_already_in_use: este PIN já é de outro operador desta loja; escolha outro';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_normalize_payment_method(text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pdv_drawer_balance(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pdv_assert_operator_pin_unique(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.pdv_finalize_sale(_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id        uuid := (_payload->>'store_id')::uuid;
  v_session_id      uuid := (_payload->>'session_id')::uuid;
  v_client_uuid     uuid := NULLIF(_payload->>'client_uuid','')::uuid;
  v_table_id        text := _payload->>'table_identifier';
  v_subtotal        numeric := (_payload->>'subtotal')::numeric;
  v_discount        numeric := COALESCE((_payload->>'pdv_discount')::numeric, 0);
  v_commission      numeric := COALESCE((_payload->>'commission_rate')::numeric, 0);
  v_total           numeric := (_payload->>'total_price')::numeric;
  v_primary_method  text := _payload->>'payment_method';
  v_payments        jsonb := COALESCE(_payload->'payments', '[]'::jsonb);
  v_items           jsonb := COALESCE(_payload->'items', '[]'::jsonb);
  v_operator_id     uuid := NULLIF(_payload->>'operator_id','')::uuid;
  v_manager_pin     text := NULLIF(_payload->>'manager_pin','');
  v_decrement_ok    boolean := false;
  -- A1: autoria derivada do auth, nunca do payload (created_by do payload
  -- é ignorado; sob service_role auth.uid() é NULL — coluna nullable).
  v_created_by      uuid := auth.uid();
  v_order_id        uuid;
  v_existing_id     uuid;
  v_item            jsonb;
  v_payment         jsonb;
  v_session_store   uuid;
  v_session_open    boolean;
  v_item_product    uuid;
  v_item_qty        numeric;
  v_item_price      numeric;
  v_expected_subtotal numeric := 0;
  v_expected_total  numeric;
  v_payments_sum    numeric := 0;
  v_payment_amount  numeric;
  v_payment_method  text;
  -- Bloco 6 M6: cliente identificado p/ fiado + pagamentos normalizados.
  v_customer_name   text := NULLIF(btrim(_payload->>'customer_name'), '');
  v_client_id       uuid := NULLIF(_payload->>'client_id', '')::uuid;
  v_payments_norm   jsonb := '[]'::jsonb;
  v_primary_amount  numeric := -1;
  v_sold_by_weight  boolean;
BEGIN
  -- A1 (1/4): loja e sessão são obrigatórios (mensagem mantida — os testes
  -- Deno afirmam /obrigat/i).
  IF v_store_id IS NULL OR v_session_id IS NULL THEN
    RAISE EXCEPTION 'store_id e session_id são obrigatórios';
  END IF;

  -- A1 (2/4): dono da loja. service_role passa direto (padrão L-06 da
  -- fase1_04): edge functions e testes Deno usam a service key, que não
  -- tem auth.uid(); o front (authenticated) sempre passa pelo dono.
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_store_owner(v_store_id);
  END IF;

  -- Idempotência: se já existe pedido com este client_uuid NESTA loja,
  -- retorna ele. Bloco 6 (baixo): roda ANTES da checagem de sessão
  -- aberta — a fila offline que reenvia depois do fechamento recebe o
  -- pedido existente, nao erro. Depois do dono: replay de outra loja
  -- nao vaza o order_id nem dispara a baixa.
  IF v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_existing_id FROM public.orders
    WHERE client_uuid = v_client_uuid AND store_id = v_store_id LIMIT 1;
    IF v_existing_id IS NOT NULL THEN
      -- Fase 2 (L-02b): replay de venda já criada (ex.: payload enfileirado
      -- por JS antigo) ainda deve a baixa. O claim torna idempotente; sem
      -- saldo, registra o alerta e NÃO aborta — a venda já existe.
      -- Bloco 3 A6: a baixa é sempre do servidor, sem flag do cliente.
      SELECT public.pdv_decrement_order_items(v_existing_id, false) INTO v_decrement_ok;
      RETURN jsonb_build_object('order_id', v_existing_id, 'idempotent', true, 'stock_decremented', COALESCE(v_decrement_ok, false));
    END IF;
    -- Bloco 3 A8 (E2E 18/12): client_uuid já usado em OUTRA loja retornava
    -- {order_id: null, idempotent: true} — sucesso falso, nenhuma venda.
    -- Agora é recusa clara (sem vazar de qual loja/pedido é o uuid).
    IF EXISTS (SELECT 1 FROM public.orders WHERE client_uuid = v_client_uuid) THEN
      RAISE EXCEPTION 'client_uuid_conflict: este identificador de venda já foi usado; conclua a venda de novo';
    END IF;
  END IF;

  -- A1 (3/4): sessão precisa estar aberta E pertencer à loja do payload
  -- (mensagem de sessão fechada mantida — os testes Deno afirmam
  -- /não está aberta/i).
  SELECT store_id, (status = 'open') INTO v_session_store, v_session_open
  FROM public.pdv_sessions WHERE id = v_session_id;
  IF v_session_open IS NOT TRUE THEN
    RAISE EXCEPTION 'Sessão de PDV não está aberta';
  END IF;
  IF v_session_store IS DISTINCT FROM v_store_id THEN
    RAISE EXCEPTION 'session_store_mismatch: a sessão não pertence à loja';
  END IF;

  -- F2 (E2E 18/12): trial expirado sem plano pago não registra venda.
  -- Depois do retorno idempotente: replay de venda já criada continua
  -- devolvendo o pedido existente mesmo se o trial venceu depois.
  PERFORM public.pdv_assert_store_can_sell(v_store_id);

  -- A1 (4/4): valores recalculados no servidor a partir dos itens.
  -- Itens: pelo menos 1; produto existe e é da loja; qtd > 0; preço >= 0.
  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'empty_items: a venda precisa de ao menos 1 item';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    v_item_product := NULLIF(v_item->>'product_id','')::uuid;
    v_item_qty := COALESCE((v_item->>'quantity')::numeric, 1);
    v_item_price := (v_item->>'unit_price')::numeric;
    IF v_item_product IS NULL OR v_item_qty <= 0 OR v_item_qty > 10000
       OR v_item_price IS NULL OR v_item_price < 0 OR v_item_price > 1000000 THEN
      RAISE EXCEPTION 'invalid_item: item sem produto, quantidade ou preço válido';
    END IF;
    SELECT sold_by_weight INTO v_sold_by_weight FROM public.products
     WHERE id = v_item_product AND store_id = v_store_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'product_not_found_or_other_store: produto % não é desta loja', v_item_product;
    END IF;
    -- Bloco 6 (baixo): quantidade fracionada so onde faz sentido
    -- (produto por peso); 0,5 pastel unitario e recusado.
    IF v_item_qty <> trunc(v_item_qty) AND NOT COALESCE(v_sold_by_weight, false) THEN
      RAISE EXCEPTION 'invalid_quantity: quantidade fracionada só em produto vendido por peso';
    END IF;
    -- F3/F4 (E2E 18/12): disponibilidade e piso de preço do cadastro.
    PERFORM public.pdv_validate_sale_item(
      v_store_id, v_item_product, v_item_price, v_item->'addons', v_item->'metadata');
    -- ROUND por linha espelha o sumMoney do front (toCents por linha).
    v_expected_subtotal := v_expected_subtotal + ROUND(v_item_qty * v_item_price, 2);
  END LOOP;

  -- Subtotal: o declarado precisa bater com o recalculado (R$ 0,01).
  IF v_subtotal IS NULL OR v_subtotal < 0 OR ABS(v_subtotal - v_expected_subtotal) > 0.01 THEN
    RAISE EXCEPTION 'subtotal_mismatch: subtotal declarado (%) difere do recalculado (%)', v_subtotal, v_expected_subtotal;
  END IF;

  -- Desconto: entre 0 e o subtotal.
  IF v_discount < 0 OR v_discount > v_expected_subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', v_discount;
  END IF;
  -- Bloco 2 (E2E 18/12): desconto acima de 10% do subtotal exige PIN de
  -- gerente NO SERVIDOR (mesmo limite que a tela já aplicava só no front).
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_discount_manager_pin(v_store_id, v_expected_subtotal, v_discount, v_manager_pin);
  END IF;

  -- Total: subtotal − desconto (nunca negativo), com a mesma tolerância.
  v_expected_total := GREATEST(v_expected_subtotal - v_discount, 0);
  IF v_total IS NULL OR v_total < 0 OR ABS(v_total - v_expected_total) > 0.01 THEN
    RAISE EXCEPTION 'total_mismatch: total declarado (%) difere do recalculado (%)', v_total, v_expected_total;
  END IF;

  -- Comissão: taxa informativa (não entra no cálculo), mas dentro de 0–100.
  IF v_commission < 0 OR v_commission > 100 THEN
    RAISE EXCEPTION 'invalid_commission_rate: comissão (%) fora do intervalo 0–100', v_commission;
  END IF;

  -- Pagamentos: valor >= 0 (0 cobre parcela zerada/cortesia); método não
  -- vazio; soma = total. Bloco 3 A4: total zero (cortesia, desconto 100%
  -- já exige PIN de gerente acima) é venda legítima e pode vir sem
  -- pagamentos; total > 0 sem pagamentos segue recusado.
  IF jsonb_typeof(v_payments) <> 'array'
     OR (jsonb_array_length(v_payments) = 0 AND v_expected_total > 0) THEN
    RAISE EXCEPTION 'no_payments';
  END IF;

  FOR v_payment IN SELECT * FROM jsonb_array_elements(v_payments) LOOP
    v_payment_amount := (v_payment->>'amount')::numeric;
    -- Bloco 6 M6: forma de pagamento e lista fechada, normalizada
    -- (DINHEIRO /espaco viram dinheiro; bitcoin_xyz e recusado).
    v_payment_method := public.pdv_normalize_payment_method(v_payment->>'method', 'pdv');
    IF v_payment_amount IS NULL OR v_payment_amount < 0 OR v_payment_amount > 1000000 THEN
      RAISE EXCEPTION 'invalid_payment: pagamento sem valor ou método';
    END IF;
    IF v_payment_method IS NULL THEN
      RAISE EXCEPTION 'invalid_payment_method: forma de pagamento não aceita no PDV (%)', v_payment->>'method';
    END IF;
    IF v_payment_method = 'fiado' AND v_payment_amount > 0
       AND COALESCE(length(v_customer_name), 0) < 2 AND v_client_id IS NULL THEN
      RAISE EXCEPTION 'fiado_requires_customer: venda fiado precisa do nome do cliente';
    END IF;
    v_payments_sum := v_payments_sum + v_payment_amount;
    v_payments_norm := v_payments_norm || jsonb_build_object(
      'method', v_payment_method, 'amount', ROUND(v_payment_amount, 2));
    -- Principal derivado: maior parcela (empate = primeira).
    IF v_payment_amount > v_primary_amount THEN
      v_primary_amount := v_payment_amount;
      v_primary_method := v_payment_method;
    END IF;
  END LOOP;

  -- Bloco 6 (baixo): soma fecha no centavo com o total gravado
  -- (antes total+0,01 passava e o movimento divergia do pedido).
  IF ROUND(v_payments_sum, 2) <> ROUND(v_total, 2) THEN
    RAISE EXCEPTION 'payments_mismatch: soma dos pagamentos (%) difere do total da venda (%)', v_payments_sum, v_total;
  END IF;

  -- Método principal coerente com os pagamentos (derivado acima); o
  -- declarado, se vier, precisa ser da lista fechada. Cortesia
  -- (total zero, sem pagamentos) grava 'cortesia'.
  IF NULLIF(_payload->>'payment_method', '') IS NOT NULL
     AND public.pdv_normalize_payment_method(_payload->>'payment_method', 'pdv') IS NULL
     AND NOT (v_expected_total = 0
              AND lower(btrim(_payload->>'payment_method')) = 'cortesia') THEN
    RAISE EXCEPTION 'invalid_payment_method: forma de pagamento não aceita no PDV (%)', _payload->>'payment_method';
  END IF;
  IF v_primary_amount < 0 THEN
    v_primary_method := 'cortesia';
  END IF;

  -- Operador: se informado, precisa existir nesta loja e estar ativo.
  -- NULL é legítimo (venda do dono sem login de operador por PIN).
  -- (Pré-apply Fase 5 P1: confirmar as colunas store_id/active em
  -- pdv_operators — a DDL não está no repo.)
  IF v_operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
    WHERE id = v_operator_id AND store_id = v_store_id AND active IS NOT FALSE
  ) THEN
    RAISE EXCEPTION 'invalid_operator: operador não pertence a esta loja ou está inativo';
  END IF;

  INSERT INTO orders (
    store_id, client_id, order_source, pdv_session_id, table_identifier,
    subtotal, delivery_fee, pdv_discount, commission_rate, total_price,
    app_fee, payment_method, payments, neighborhood, address_details, status,
    client_uuid, metadata
  ) VALUES (
    v_store_id, v_client_id, 'pdv', v_session_id, v_table_id,
    v_subtotal, 0, v_discount, v_commission, v_total,
    0, v_primary_method, v_payments_norm, 'Balcão',
    COALESCE(v_table_id || ' — Presencial', 'Pedido presencial'),
    'finalizado',
    v_client_uuid,
    CASE WHEN v_customer_name IS NOT NULL
         THEN jsonb_build_object('customer_name', left(v_customer_name, 120))
         ELSE NULL END
  )
  ON CONFLICT (client_uuid) WHERE client_uuid IS NOT NULL DO NOTHING
  RETURNING id INTO v_order_id;

  -- Se o CONFLICT evitou o insert (corrida), busca o existente (nesta loja)
  IF v_order_id IS NULL AND v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_order_id FROM public.orders
    WHERE client_uuid = v_client_uuid AND store_id = v_store_id LIMIT 1;
    -- Bloco 3 A8: corrida com outra loja usando o mesmo uuid — recusa
    -- clara, nunca sucesso com order_id null.
    IF v_order_id IS NULL THEN
      RAISE EXCEPTION 'client_uuid_conflict: este identificador de venda já foi usado; conclua a venda de novo';
    END IF;
    -- Fase 2 (L-02b): mesmo tratamento do early return acima.
    SELECT public.pdv_decrement_order_items(v_order_id, false) INTO v_decrement_ok;
    RETURN jsonb_build_object('order_id', v_order_id, 'idempotent', true, 'stock_decremented', COALESCE(v_decrement_ok, false));
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    INSERT INTO order_items (
      order_id, product_id, quantity, unit_price,
      addons, observations, metadata
    ) VALUES (
      v_order_id,
      (v_item->>'product_id')::uuid,
      COALESCE((v_item->>'quantity')::numeric, 1),
      (v_item->>'unit_price')::numeric,
      CASE WHEN v_item ? 'addons' AND v_item->'addons' <> 'null'::jsonb
           THEN v_item->'addons' ELSE NULL END,
      left(NULLIF(v_item->>'observations',''), 500),
      CASE WHEN v_item ? 'metadata' AND v_item->'metadata' <> 'null'::jsonb
           THEN v_item->'metadata' ELSE NULL END
    );
  END LOOP;

  -- Fase 2 (L-02a/L-03): baixa DENTRO da transação, com claim. Insuficiência
  -- (caminho direto) aborta a venda inteira — o 2º caixa recebe
  -- insufficient_stock ANTES de concluir.
  -- Bloco 3 A6 (E2E 18/12): SEMPRE, ignorando a flag decrement_stock do
  -- cliente (false/ausente vendia 10 de estoque 4 sem baixar nem travar).
  PERFORM public.pdv_decrement_order_items(v_order_id, true);

  FOR v_payment IN SELECT * FROM jsonb_array_elements(v_payments_norm) LOOP
    -- Bloco 3 A4: parcela zero/cortesia não gera movimento (amount > 0 é
    -- constraint do caixa; movimento zero quebrava com erro cru na tela).
    IF (v_payment->>'amount')::numeric = 0 THEN CONTINUE; END IF;
    INSERT INTO pdv_movements (
      session_id, store_id, type, amount, payment_method,
      description, order_id, created_by, operator_id
    ) VALUES (
      v_session_id, v_store_id, 'sale',
      (v_payment->>'amount')::numeric,
      v_payment->>'method',
      COALESCE(v_table_id, 'Venda balcão'),
      v_order_id, v_created_by, v_operator_id
    );
  END LOOP;

  RETURN jsonb_build_object('order_id', v_order_id, 'idempotent', false, 'stock_decremented', true);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_close_tab(_tab_id uuid, _session_id uuid, _payments jsonb, _pdv_discount numeric DEFAULT 0, _commission_rate numeric DEFAULT 0, _manager_pin text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _store uuid; _table uuid; _table_label text;
  _subtotal numeric := 0; _total numeric; _discount numeric := COALESCE(_pdv_discount,0);
  _order_id uuid; _primary_method text; _payment jsonb; _item RECORD;
  _session_open boolean;
  _payments_sum numeric := 0;
  _order_item_id uuid;
  _ok boolean;
  -- Bloco 6 M6: nome da comanda identifica o cliente do fiado.
  _customer_name text;
  _payments_norm jsonb := '[]'::jsonb;
  _primary_amount numeric := -1;
  _method text;
BEGIN
  SELECT t.store_id, t.table_id, NULLIF(btrim(t.customer_name), '')
    INTO _store, _table, _customer_name
    FROM public.pdv_tabs t WHERE t.id=_tab_id AND t.status='open';
  IF _store IS NULL THEN RAISE EXCEPTION 'tab_not_found_or_closed'; END IF;
  PERFORM public.pdv_assert_store_owner(_store);
  -- F2 (E2E 18/12): trial expirado sem plano pago não fecha venda.
  PERFORM public.pdv_assert_store_can_sell(_store);

  -- Bloco 4 M3 (E2E 18/12): a sessão precisa ser DA LOJA da comanda.
  -- Antes só conferia estar aberta: comanda fechava com a sessão de
  -- outra loja do mesmo dono e o movimento caia no caixa alheio
  -- (finalize e sangria ja conferiam a loja).
  SELECT (status='open') INTO _session_open FROM public.pdv_sessions
    WHERE id=_session_id AND store_id=_store;
  IF _session_open IS NOT TRUE THEN
    IF EXISTS (SELECT 1 FROM public.pdv_sessions WHERE id=_session_id) THEN
      RAISE EXCEPTION 'session_store_mismatch: a sessão não pertence à loja da comanda';
    END IF;
    RAISE EXCEPTION 'session_not_open';
  END IF;

  IF _table IS NOT NULL THEN
    SELECT label INTO _table_label FROM public.pdv_tables WHERE id=_table;
  END IF;

  -- Bloco 4 M4: defesa no fechamento — linha gravada antes da trava
  -- (ou por caminho futuro) com quantidade/preço inválido não fecha.
  IF EXISTS (SELECT 1 FROM public.pdv_tab_items
             WHERE tab_id=_tab_id
               AND (COALESCE(quantity,0) <= 0 OR COALESCE(unit_price,0) <= 0)) THEN
    RAISE EXCEPTION 'invalid_tab_item: a comanda tem item com quantidade ou preço inválido; remova o item e tente de novo';
  END IF;
  SELECT COALESCE(SUM(quantity * unit_price),0) INTO _subtotal FROM public.pdv_tab_items WHERE tab_id=_tab_id;
  IF _subtotal <= 0 THEN RAISE EXCEPTION 'empty_tab'; END IF;
  IF _discount < 0 OR _discount > _subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', _discount;
  END IF;
  -- Bloco 2 (E2E 18/12): desconto acima de 10% exige PIN de gerente.
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.pdv_assert_discount_manager_pin(_store, _subtotal, _discount, _manager_pin);
  END IF;
  _total := GREATEST(_subtotal - _discount, 0);

  -- Bloco 3 A4: cortesia (desconto 100%, PIN de gerente já exigido acima)
  -- fecha sem pagamentos; parcela negativa/sem método é recusada (antes
  -- só a soma era conferida e o movimento zero quebrava na constraint).
  IF (_payments IS NULL OR jsonb_array_length(_payments) = 0) AND _total > 0 THEN
    RAISE EXCEPTION 'no_payments';
  END IF;

  FOR _payment IN SELECT * FROM jsonb_array_elements(COALESCE(_payments, '[]'::jsonb)) LOOP
    IF (_payment->>'amount')::numeric IS NULL
       OR (_payment->>'amount')::numeric < 0
       OR (_payment->>'amount')::numeric > 1000000 THEN
      RAISE EXCEPTION 'invalid_payment: pagamento sem valor ou método';
    END IF;
    -- Bloco 6 M6: lista fechada normalizada; fiado exige nome na comanda.
    _method := public.pdv_normalize_payment_method(_payment->>'method', 'pdv');
    IF _method IS NULL THEN
      RAISE EXCEPTION 'invalid_payment_method: forma de pagamento não aceita no PDV (%)', _payment->>'method';
    END IF;
    IF _method = 'fiado' AND (_payment->>'amount')::numeric > 0
       AND COALESCE(length(_customer_name), 0) < 2 THEN
      RAISE EXCEPTION 'fiado_requires_customer: comanda fiado precisa do nome do cliente na comanda';
    END IF;
    _payments_sum := _payments_sum + (_payment->>'amount')::numeric;
    _payments_norm := _payments_norm || jsonb_build_object(
      'method', _method, 'amount', ROUND((_payment->>'amount')::numeric, 2));
    IF (_payment->>'amount')::numeric > _primary_amount THEN
      _primary_amount := (_payment->>'amount')::numeric;
      _primary_method := _method;
    END IF;
  END LOOP;
  IF ROUND(_payments_sum, 2) <> ROUND(_total, 2) THEN
    RAISE EXCEPTION 'payments_mismatch: soma dos pagamentos (%) difere do total da comanda (%)', _payments_sum, _total;
  END IF;
  IF _primary_amount < 0 THEN
    _primary_method := 'cortesia';
  END IF;

  INSERT INTO public.orders (
    store_id, client_id, order_source, pdv_session_id, pdv_tab_id, table_identifier,
    subtotal, delivery_fee, pdv_discount, commission_rate, total_price,
    app_fee, payment_method, payments, neighborhood, address_details, status, metadata
  ) VALUES (
    _store, NULL, 'pdv', _session_id, _tab_id, _table_label,
    _subtotal, 0, _discount, COALESCE(_commission_rate,0), _total,
    0, _primary_method, _payments_norm, 'Balcão',
    COALESCE(_table_label || ' — Comanda', 'Comanda PDV'),
    'finalizado',
    CASE WHEN _customer_name IS NOT NULL
         THEN jsonb_build_object('customer_name', left(_customer_name, 120))
         ELSE NULL END
  ) RETURNING id INTO _order_id;

  FOR _item IN SELECT * FROM public.pdv_tab_items WHERE tab_id=_tab_id LOOP
    INSERT INTO public.order_items (order_id, product_id, quantity, unit_price, addons, observations, metadata)
      VALUES (_order_id, _item.product_id, _item.quantity, _item.unit_price,
        _item.addons, _item.observations,
        -- Bloco 3 A3: item avulso preserva o nome (order_items não tem
        -- coluna de nome; sem isto o histórico perde o que foi vendido).
        CASE WHEN _item.product_id IS NULL
             THEN COALESCE(_item.metadata, '{}'::jsonb)
                  || jsonb_build_object('avulso_name', _item.name)
             ELSE _item.metadata END)
      RETURNING id INTO _order_item_id;
    BEGIN
      -- Fase 1 (L-06): chamada interna — pdv_close_tab já verificou o dono
      -- via pdv_assert_store_owner acima; o wrapper recusaria service_role/
      -- contextos sem dono.
      -- Bloco 3 A3: item avulso (sem produto) não tem estoque pra baixar.
      IF _item.product_id IS NULL THEN
        NULL;
      ELSIF _item.metadata->>'apparel_variant_id' IS NOT NULL THEN
        -- Fase 2 (L-23): variante boutique baixa em product_variants
        -- (nunca em product_stock). insufficient_stock vira alerta
        -- (sub-bloco abaixo), não trava o fechamento.
        PERFORM public.apparel_adjust_stock(
          (_item.metadata->>'apparel_variant_id')::uuid,
          -_item.quantity, 'sale', _order_id,
          'Fechamento de comanda pdv_sale:' || _order_item_id);
      ELSE
        SELECT public.stock_decrement_sale_internal(
          _item.product_id,
          public.stock_effective_sale_qty(_item.product_id, _item.quantity, (_item.metadata->>'weight_grams')::numeric),
          _order_id, _order_item_id) INTO _ok;
        -- _ok=false (sem saldo, caminho direto): a interna já registrou o
        -- alerta insufficient_stock; o fechamento prossegue (L-23).
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Fase 2 (L-23): falha de baixa NUNCA trava o fechamento — mas fica
      -- registrada (antes: EXCEPTION WHEN OTHERS THEN NULL, silêncio total).
      IF NOT EXISTS (
        SELECT 1 FROM public.order_stock_alerts a
        WHERE a.order_id = _order_id
          AND a.order_item_id = _order_item_id
          AND a.product_id = _item.product_id
          AND a.kind = 'decrement_error'
      ) THEN
        INSERT INTO public.order_stock_alerts
          (order_id, store_id, product_id, order_item_id, ingredient_product_id,
           kind, requested_qty, available_qty, shortfall_qty, unit, detail)
        VALUES
          (_order_id, _store, _item.product_id, _order_item_id, NULL,
           'decrement_error', GREATEST(_item.quantity, 0.001), 0, GREATEST(_item.quantity, 0.001), 'un',
           jsonb_build_object(
             'error', SQLERRM,
             'phase', 'close_tab',
             'apparel_variant_id', _item.metadata->>'apparel_variant_id',
             'note', 'available_qty=0 é placeholder: a quantidade disponível era desconhecida quando a baixa falhou.'));
      END IF;
    END;
  END LOOP;

  FOR _payment IN SELECT * FROM jsonb_array_elements(_payments_norm) LOOP
    -- Bloco 3 A4: parcela zero/cortesia não gera movimento no caixa.
    IF (_payment->>'amount')::numeric = 0 THEN CONTINUE; END IF;
    INSERT INTO public.pdv_movements (session_id, store_id, type, amount, payment_method, description, order_id, created_by)
    VALUES (_session_id, _store, 'sale', (_payment->>'amount')::numeric, _payment->>'method',
            COALESCE(_table_label, 'Comanda') || ' - Fechamento', _order_id, auth.uid());
  END LOOP;

  UPDATE public.pdv_tabs SET status='closed', closed_at=now(), order_id=_order_id, updated_at=now() WHERE id=_tab_id;
  IF _table IS NOT NULL THEN
    UPDATE public.pdv_tables SET status='free', opened_at=NULL, opened_by=NULL, updated_at=now() WHERE id=_table;
  END IF;

  RETURN _order_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_create_manual_order(_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id    uuid := (_payload->>'store_id')::uuid;
  v_session_id  uuid := NULLIF(_payload->>'session_id', '')::uuid;
  v_items       jsonb := COALESCE(_payload->'items', '[]'::jsonb);
  v_subtotal    numeric := (_payload->>'subtotal')::numeric;
  v_discount    numeric := COALESCE((_payload->>'pdv_discount')::numeric, 0);
  v_delivery_fee numeric := COALESCE((_payload->>'delivery_fee')::numeric, 0);
  v_absorbed    numeric := COALESCE((_payload->>'delivery_fee_absorbed_by_store')::numeric, 0);
  v_total       numeric := (_payload->>'total_price')::numeric;
  v_manager_pin text := NULLIF(_payload->>'manager_pin', '');
  v_item        jsonb;
  v_expected_subtotal numeric := 0;
  v_expected_total numeric;
  v_session_store uuid;
  v_session_open boolean;
  v_order_id    uuid;
  v_method      text;
  v_customer_name text;
  v_sold_by_weight boolean;
BEGIN
  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'store_id é obrigatório';
  END IF;
  PERFORM public.pdv_assert_store_owner(v_store_id);
  PERFORM public.pdv_assert_store_can_sell(v_store_id);

  IF v_session_id IS NOT NULL THEN
    SELECT store_id, (status = 'open') INTO v_session_store, v_session_open
      FROM public.pdv_sessions WHERE id = v_session_id;
    IF v_session_open IS NOT TRUE THEN
      RAISE EXCEPTION 'Sessão de PDV não está aberta';
    END IF;
    IF v_session_store IS DISTINCT FROM v_store_id THEN
      RAISE EXCEPTION 'session_store_mismatch: a sessão não pertence à loja';
    END IF;
  END IF;

  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'empty_items: o pedido precisa de ao menos 1 item';
  END IF;
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    IF NULLIF(v_item->>'product_id', '') IS NULL
       OR COALESCE((v_item->>'quantity')::numeric, 0) <= 0
       OR (v_item->>'quantity')::numeric > 10000
       OR (v_item->>'unit_price')::numeric IS NULL
       OR (v_item->>'unit_price')::numeric < 0
       OR (v_item->>'unit_price')::numeric > 1000000 THEN
      RAISE EXCEPTION 'invalid_item: item sem produto, quantidade ou preço válido';
    END IF;
    SELECT sold_by_weight INTO v_sold_by_weight FROM public.products
     WHERE id = (v_item->>'product_id')::uuid AND store_id = v_store_id;
    IF FOUND AND (v_item->>'quantity')::numeric <> trunc((v_item->>'quantity')::numeric)
       AND NOT COALESCE(v_sold_by_weight, false) THEN
      RAISE EXCEPTION 'invalid_quantity: quantidade fracionada só em produto vendido por peso';
    END IF;
    PERFORM public.pdv_validate_sale_item(
      v_store_id, (v_item->>'product_id')::uuid,
      (v_item->>'unit_price')::numeric, v_item->'addons', v_item->'metadata');
    v_expected_subtotal := v_expected_subtotal
      + ROUND((v_item->>'quantity')::numeric * (v_item->>'unit_price')::numeric, 2);
  END LOOP;

  IF v_subtotal IS NULL OR ABS(v_subtotal - v_expected_subtotal) > 0.01 THEN
    RAISE EXCEPTION 'subtotal_mismatch: subtotal declarado (%) difere do recalculado (%)',
      v_subtotal, v_expected_subtotal;
  END IF;
  IF v_discount < 0 OR v_discount > v_expected_subtotal THEN
    RAISE EXCEPTION 'invalid_discount: desconto (%) fora do intervalo 0–subtotal', v_discount;
  END IF;
  PERFORM public.pdv_assert_discount_manager_pin(
    v_store_id, v_expected_subtotal, v_discount, v_manager_pin);
  IF v_delivery_fee < 0 OR v_absorbed < 0 THEN
    RAISE EXCEPTION 'invalid_delivery_fee: taxa de entrega inválida';
  END IF;
  v_expected_total := GREATEST(v_expected_subtotal + v_delivery_fee - v_discount, 0);
  IF v_total IS NULL OR ABS(v_total - v_expected_total) > 0.01 THEN
    RAISE EXCEPTION 'total_mismatch: total declarado (%) difere do recalculado (%)',
      v_total, v_expected_total;
  END IF;
  -- Bloco 6 M6: lista fechada do manual, normalizada; fiado exige
  -- cliente identificado (nome do pedido manual).
  v_method := public.pdv_normalize_payment_method(_payload->>'payment_method', 'manual');
  IF v_method IS NULL THEN
    RAISE EXCEPTION 'invalid_payment_method: forma de pagamento não aceita (%)', _payload->>'payment_method';
  END IF;
  v_customer_name := NULLIF(btrim(COALESCE(
    _payload->'metadata'->'manual_customer'->>'name',
    _payload->>'customer_name', '')), '');
  IF v_method = 'fiado' AND COALESCE(length(v_customer_name), 0) < 2 THEN
    RAISE EXCEPTION 'fiado_requires_customer: pedido fiado precisa do nome do cliente';
  END IF;
  IF COALESCE(_payload->>'delivery_pin', '') !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'invalid_delivery_pin: PIN de entrega de 4 dígitos';
  END IF;

  INSERT INTO public.orders (
    store_id, client_id, order_source, pdv_session_id, subtotal,
    delivery_fee, delivery_fee_absorbed_by_store, pdv_discount,
    commission_rate, total_price, app_fee, payment_method, neighborhood,
    address_details, delivery_cep, delivery_city, delivery_state,
    client_lat, client_lng, needs_change, change_for, status,
    delivery_pin, metadata
  ) VALUES (
    v_store_id, NULL, 'manual', v_session_id, v_subtotal,
    v_delivery_fee, v_absorbed, v_discount,
    0, v_total, 0, v_method,
    _payload->>'neighborhood', _payload->>'address_details',
    NULLIF(_payload->>'delivery_cep', ''), _payload->>'delivery_city',
    _payload->>'delivery_state',
    NULLIF(_payload->>'client_lat', '')::double precision,
    NULLIF(_payload->>'client_lng', '')::double precision,
    COALESCE((_payload->>'needs_change')::boolean, false),
    COALESCE((_payload->>'change_for')::numeric, 0),
    'preparando', _payload->>'delivery_pin',
    COALESCE(_payload->'metadata', '{}'::jsonb)
  ) RETURNING id INTO v_order_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    INSERT INTO public.order_items
      (order_id, product_id, quantity, unit_price, addons, observations, metadata)
    VALUES (
      v_order_id, (v_item->>'product_id')::uuid,
      (v_item->>'quantity')::numeric, (v_item->>'unit_price')::numeric,
      CASE WHEN v_item ? 'addons' AND v_item->'addons' <> 'null'::jsonb
           THEN v_item->'addons' ELSE NULL END,
      left(NULLIF(v_item->>'observations', ''), 500),
      CASE WHEN v_item ? 'metadata' AND v_item->'metadata' <> 'null'::jsonb
           THEN v_item->'metadata' ELSE NULL END);
  END LOOP;

  -- Movimento no turno (mesmo formato do checkout do balcão). Total
  -- zero não gera movimento: pdv_movements exige amount > 0.
  IF v_session_id IS NOT NULL AND v_total > 0 THEN
    INSERT INTO public.pdv_movements
      (session_id, store_id, type, amount, payment_method, description,
       order_id, created_by)
    VALUES (v_session_id, v_store_id, 'sale', v_total,
            v_method, 'Venda delivery manual',
            v_order_id, auth.uid());
  END IF;

  RETURN jsonb_build_object('ok', true, 'order_id', v_order_id);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_cancel_sale(_order_id uuid, _pin text, _reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _order RECORD;
  _verify jsonb;
  _op_id uuid;
  _op_name text;
  _session_status text;
  _cash_amount numeric := 0;
  _new_difference numeric;
BEGIN
  SELECT o.id, o.store_id, o.pdv_session_id, o.total_price, o.status
    INTO _order FROM public.orders o WHERE o.id = _order_id;
  IF _order.id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','order_not_found'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _order.store_id AND s.owner_id = auth.uid()) THEN
    RETURN jsonb_build_object('ok',false,'error','forbidden'); END IF;
  IF _order.status = 'cancelado' THEN RETURN jsonb_build_object('ok',false,'error','already_canceled'); END IF;
  IF _reason IS NULL OR length(trim(_reason)) < 3 THEN RETURN jsonb_build_object('ok',false,'error','reason_required'); END IF;

  _verify := public.pdv_verify_manager_pin(_order.store_id, _pin);
  IF NOT COALESCE((_verify->>'ok')::boolean, false) THEN
    IF _verify->>'error' = 'pin_locked' THEN
      RETURN jsonb_build_object('ok',false,'error','pin_locked',
                                'retry_after_seconds', (_verify->>'retry_after_seconds')::integer);
    END IF;
    RETURN jsonb_build_object('ok',false,'error','pin_mismatch');
  END IF;
  _op_id := (_verify->>'operator_id')::uuid;
  _op_name := _verify->>'operator_name';

  UPDATE public.orders
    SET status = 'cancelado',
        metadata = COALESCE(metadata,'{}'::jsonb) || jsonb_build_object(
          'canceled_at', NOW(),
          'canceled_reason', _reason,
          'canceled_by_operator', _op_name,
          'canceled_by_user', auth.uid()
        )
    WHERE id = _order_id;

  IF _order.pdv_session_id IS NOT NULL THEN
    INSERT INTO public.pdv_movements(session_id, store_id, type, amount, payment_method, description, order_id, created_by)
      VALUES (_order.pdv_session_id, _order.store_id, 'cancellation',
              -1 * COALESCE(_order.total_price,0), NULL,
              'Cancelamento: ' || _reason || ' (gerente: ' || _op_name || ')',
              _order_id, auth.uid());
  END IF;

  INSERT INTO public.pdv_sale_cancellations(store_id, order_id, session_id, operator_id, operator_name, reason, amount, canceled_by)
    VALUES (_order.store_id, _order_id, _order.pdv_session_id, _op_id, _op_name, left(_reason, 500), COALESCE(_order.total_price,0), auth.uid());

  -- Bloco 6 M7: cancelar depois do fechamento ajusta a diferenca do
  -- turno pela parte em DINHEIRO da venda (o esperado da gaveta cai
  -- esse valor; contado nao muda, entao a diferenca sobe o mesmo).
  -- Venda sem dinheiro nao mexe na gaveta. Sessao aberta: a formula
  -- do fechamento ja exclui a cancelada, nada a ajustar.
  IF _order.pdv_session_id IS NOT NULL THEN
    SELECT status INTO _session_status FROM public.pdv_sessions
     WHERE id = _order.pdv_session_id;
    IF _session_status = 'closed' THEN
      SELECT COALESCE(SUM(amount), 0) INTO _cash_amount
        FROM public.pdv_movements
       WHERE order_id = _order_id AND type = 'sale'
         AND payment_method = 'dinheiro';
      IF _cash_amount = 0 AND NOT EXISTS (
           SELECT 1 FROM public.pdv_movements
            WHERE order_id = _order_id AND type = 'sale')
         AND EXISTS (SELECT 1 FROM public.orders
                      WHERE id = _order_id AND payment_method = 'dinheiro') THEN
        _cash_amount := COALESCE(_order.total_price, 0);
      END IF;
      IF _cash_amount <> 0 THEN
        UPDATE public.pdv_sessions
           SET closing_difference = COALESCE(closing_difference, 0) + _cash_amount
         WHERE id = _order.pdv_session_id AND status = 'closed'
         RETURNING closing_difference INTO _new_difference;
      ELSE
        SELECT closing_difference INTO _new_difference
          FROM public.pdv_sessions WHERE id = _order.pdv_session_id;
      END IF;
      RETURN jsonb_build_object('ok', true, 'operator_name', _op_name,
        'session_closed', true, 'cash_amount', _cash_amount,
        'closing_difference', _new_difference);
    END IF;
  END IF;

  RETURN jsonb_build_object('ok',true,'operator_name',_op_name,
    'session_closed', false);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_remove_tab_item(_item_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _store uuid; _status text;
BEGIN
  SELECT t.store_id, t.status INTO _store, _status FROM public.pdv_tab_items i
    JOIN public.pdv_tabs t ON t.id = i.tab_id WHERE i.id = _item_id;
  IF _store IS NULL THEN RAISE EXCEPTION 'item_not_found'; END IF;
  PERFORM public.pdv_assert_store_owner(_store);
  -- Bloco 6 M8: comanda fechada/cancelada e historico — nao apaga item.
  IF _status <> 'open' THEN
    RAISE EXCEPTION 'tab_not_open: a comanda já foi fechada; o item faz parte do histórico da venda';
  END IF;
  DELETE FROM public.pdv_tab_items WHERE id=_item_id;
END $function$
;

-- Bloco 6 M10: overload de 4 args era ambiguo/inalcancavel.
DROP FUNCTION IF EXISTS public.pdv_upsert_operator(uuid, uuid, text, text);

CREATE OR REPLACE FUNCTION public.pdv_upsert_operator(_store_id uuid, _id uuid, _name text, _pin text, _role text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
    DECLARE _new_id UUID; _hash TEXT; _final_role TEXT;
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _store_id AND s.owner_id = auth.uid()) THEN
        RAISE EXCEPTION 'forbidden';
      END IF;
      IF _name IS NULL OR length(trim(_name)) < 2 OR length(trim(_name)) > 80 THEN RAISE EXCEPTION 'invalid_name'; END IF;
      -- Bloco 6 M10: PIN unico na loja (autoria nao pode ser ambigua).
      PERFORM public.pdv_assert_operator_pin_unique(_store_id, _pin, _id);
      IF _pin IS NOT NULL AND (length(_pin) < 4 OR length(_pin) > 8 OR _pin !~ '^[0-9]+$') THEN
        RAISE EXCEPTION 'invalid_pin';
      END IF;
      -- Valida role
      IF _role IS NOT NULL AND _role NOT IN ('gerente', 'operador') THEN
        RAISE EXCEPTION 'invalid_role';
      END IF;
      IF _id IS NULL THEN
        IF _pin IS NULL THEN RAISE EXCEPTION 'pin_required'; END IF;
        -- Se não informou role e não existe gerente, o primeiro é gerente
        IF _role IS NULL THEN
          IF NOT EXISTS (SELECT 1 FROM public.pdv_operators WHERE store_id = _store_id AND role = 'gerente' AND active = true) THEN
            _final_role := 'gerente';
          ELSE
            _final_role := 'operador';
          END IF;
        ELSE
          _final_role := _role;
        END IF;
        _hash := extensions.crypt(_pin, extensions.gen_salt('bf'));
        INSERT INTO public.pdv_operators(store_id, name, pin_hash, role, created_by)
          VALUES (_store_id, trim(_name), _hash, _final_role, auth.uid())
          RETURNING id INTO _new_id;
        RETURN _new_id;
      ELSE
        -- Bloco 6 M10: id inexistente/de outra loja nao e sucesso silencioso.
        IF NOT EXISTS (SELECT 1 FROM public.pdv_operators WHERE id = _id AND store_id = _store_id) THEN
          RAISE EXCEPTION 'operator_not_found: operador não encontrado nesta loja';
        END IF;
        -- Não permite remover o último gerente ativo
        IF _role = 'operador' THEN
          IF EXISTS (SELECT 1 FROM public.pdv_operators WHERE id = _id AND store_id = _store_id AND role = 'gerente' AND active = true)
             AND NOT EXISTS (SELECT 1 FROM public.pdv_operators WHERE store_id = _store_id AND role = 'gerente' AND active = true AND id != _id) THEN
            RAISE EXCEPTION 'last_manager';
          END IF;
        END IF;
        IF _pin IS NOT NULL THEN
          _hash := extensions.crypt(_pin, extensions.gen_salt('bf'));
          UPDATE public.pdv_operators 
            SET name=trim(_name), pin_hash=_hash, 
                role=COALESCE(_role, role), updated_at=NOW()
            WHERE id=_id AND store_id=_store_id;
        ELSE
          UPDATE public.pdv_operators 
            SET name=trim(_name), 
                role=COALESCE(_role, role), updated_at=NOW()
            WHERE id=_id AND store_id=_store_id;
        END IF;
        RETURN _id;
      END IF;
    END; $function$
;

CREATE OR REPLACE FUNCTION public.pdv_set_operator_active(_store_id uuid, _id uuid, _active boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    DECLARE _role text; _was_active boolean;
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _store_id AND s.owner_id = auth.uid()) THEN
        RAISE EXCEPTION 'forbidden';
      END IF;
      SELECT role, active INTO _role, _was_active FROM public.pdv_operators
       WHERE id=_id AND store_id=_store_id;
      -- Bloco 6 M10: id inexistente/de outra loja nao e sucesso silencioso.
      IF NOT FOUND THEN
        RAISE EXCEPTION 'operator_not_found: operador não encontrado nesta loja';
      END IF;
      -- Bloco 6 M10: nao desativar o unico gerente ativo (a loja fica
      -- sem quem autorize fechamento/sangria/desconto).
      IF _active = false AND _was_active = true AND _role = 'gerente'
         AND NOT EXISTS (SELECT 1 FROM public.pdv_operators
                          WHERE store_id=_store_id AND role='gerente'
                            AND active=true AND id <> _id) THEN
        RAISE EXCEPTION 'last_manager: cadastre outro gerente antes de desativar o único gerente ativo';
      END IF;
      UPDATE public.pdv_operators SET active=_active, updated_at=NOW() WHERE id=_id AND store_id=_store_id;
      RETURN true;
    END; $function$
;

CREATE OR REPLACE FUNCTION public.pdv_verify_operator_pin(_store_id uuid, _pin text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _row record;
  _lock integer;
  _fail jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _store_id AND s.owner_id = auth.uid()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  _lock := COALESCE(public.pdv_pin_lock_seconds(_store_id, 'operator'), 0);
  IF _lock > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pin_locked', 'retry_after_seconds', _lock);
  END IF;
  IF _pin IS NULL OR _pin !~ '^[0-9]{4,8}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_pin');
  END IF;
  SELECT id, name, role INTO _row
    FROM public.pdv_operators
    WHERE store_id = _store_id AND active = true
      AND pin_hash = extensions.crypt(_pin, pin_hash)
    -- Bloco 6 M10: PIN novo e unico; duplicado legado resolve sempre
    -- p/ o operador mais antigo (deterministico, nao LIMIT 1 solto).
    ORDER BY created_at ASC, id ASC
    LIMIT 1;
  IF _row.id IS NULL THEN
    _fail := public.pdv_pin_register_fail(_store_id, 'operator');
    IF COALESCE((_fail->>'locked')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_locked',
                                'retry_after_seconds', (_fail->>'retry_after_seconds')::integer);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch',
                              'attempts_remaining', (_fail->>'attempts_remaining')::integer);
  END IF;
  PERFORM public.pdv_pin_register_success(_store_id, 'operator');
  RETURN jsonb_build_object('ok', true, 'operator_id', _row.id,
                            'operator_name', _row.name, 'role', _row.role);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_record_movement(_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id      uuid := (_payload->>'store_id')::uuid;
  v_session_id    uuid := (_payload->>'session_id')::uuid;
  v_client_uuid   uuid := NULLIF(_payload->>'client_uuid', '')::uuid;
  v_type          text := _payload->>'type';
  v_amount        numeric := (_payload->>'amount')::numeric;
  v_description   text := NULLIF(_payload->>'description', '');
  v_reason        text := NULLIF(_payload->>'reason_category', '');
  v_operator_id   uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_manager_pin   text := NULLIF(_payload->>'manager_pin', '');
  v_limit         numeric := 200;
  v_session_open  boolean;
  v_session_store uuid;
  v_existing_id   uuid;
  v_movement_id   uuid;
  v_manager       jsonb;
  v_manager_id    uuid;
BEGIN
  IF v_store_id IS NULL OR v_session_id IS NULL THEN
    RAISE EXCEPTION 'store_id e session_id são obrigatórios';
  END IF;

  PERFORM public.pdv_assert_store_owner(v_store_id);

  IF v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_existing_id
      FROM public.pdv_movements
      WHERE client_uuid = v_client_uuid AND store_id = v_store_id
      LIMIT 1;
    IF v_existing_id IS NOT NULL THEN
      RETURN jsonb_build_object('movement_id', v_existing_id, 'idempotent', true);
    END IF;
  END IF;

  IF v_type NOT IN ('sangria', 'suprimento') THEN
    RAISE EXCEPTION 'type inválido: %', v_type;
  END IF;
  IF v_amount IS NULL OR v_amount <= 0 OR v_amount > 1000000 THEN
    RAISE EXCEPTION 'invalid_amount: valor do movimento inválido';
  END IF;
  IF v_reason IS NOT NULL AND v_reason NOT IN
       ('troco_inicial','reforco_troco','deposito','cofre','despesa',
        'fornecedor','retirada_dono','outro') THEN
    RAISE EXCEPTION 'invalid_reason_category: motivo do movimento inválido';
  END IF;
  -- Bloco 6 M1: operador do movimento precisa existir nesta loja.
  IF v_operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
     WHERE id = v_operator_id AND store_id = v_store_id AND active IS NOT FALSE
  ) THEN
    RAISE EXCEPTION 'invalid_operator: operador não pertence a esta loja ou está inativo';
  END IF;

  SELECT (status = 'open'), store_id INTO v_session_open, v_session_store
    FROM public.pdv_sessions WHERE id = v_session_id;
  IF v_session_open IS NOT TRUE THEN
    RAISE EXCEPTION 'Sessão de PDV não está aberta';
  END IF;
  IF v_session_store IS DISTINCT FROM v_store_id THEN
    RAISE EXCEPTION 'Sessão não pertence à loja';
  END IF;

  IF v_type = 'sangria' THEN
    BEGIN
      SELECT (settings->>'pdv_sangria_manager_limit')::numeric
        INTO v_limit FROM public.stores WHERE id = v_store_id;
    EXCEPTION WHEN OTHERS THEN
      v_limit := NULL;
    END;
    IF v_limit IS NULL THEN
      BEGIN
        SELECT NULLIF(btrim((value)::text, '"'), '')::numeric INTO v_limit
          FROM public.admin_settings
         WHERE key = 'pdv_sangria_manager_limit'
         LIMIT 1;
      EXCEPTION WHEN OTHERS THEN
        v_limit := NULL;
      END;
    END IF;
    IF v_limit IS NULL OR v_limit < 0 THEN
      v_limit := 200;
    END IF;

    IF v_limit > 0 AND v_amount > v_limit THEN
      IF v_manager_pin IS NULL THEN
        RAISE EXCEPTION 'manager_pin_required: sangria acima de R$ % exige PIN de gerente', v_limit;
      END IF;
      SELECT to_jsonb(public.pdv_verify_manager_pin(v_store_id, v_manager_pin)) INTO v_manager;
      IF NOT COALESCE((v_manager->>'ok')::boolean, false) THEN
        IF v_manager->>'error' = 'pin_locked' THEN
          RAISE EXCEPTION 'manager_pin_locked: PIN bloqueado, tente em % segundos',
            COALESCE(v_manager->>'retry_after_seconds', '900');
        END IF;
        RAISE EXCEPTION 'manager_pin_invalid';
      END IF;
      v_manager_id := (v_manager->>'operator_id')::uuid;
    END IF;
  END IF;

  -- Bloco 6 M1: sangria nao passa do saldo da gaveta do turno
  -- (999.999 com PIN passava e o fechamento nascia impossivel).
  IF v_type = 'sangria'
     AND v_amount > public.pdv_drawer_balance(v_session_id, v_store_id) THEN
    RAISE EXCEPTION 'insufficient_drawer_balance: sangria maior que o saldo da gaveta (R$ %)',
      public.pdv_drawer_balance(v_session_id, v_store_id);
  END IF;

  INSERT INTO public.pdv_movements (
    session_id, store_id, type, amount, description,
    reason_category, operator_id, authorized_by_operator_id,
    created_by, client_uuid
  ) VALUES (
    v_session_id, v_store_id, v_type, v_amount, left(v_description, 500),
    v_reason, v_operator_id, v_manager_id,
    auth.uid(), v_client_uuid
  )
  ON CONFLICT (client_uuid) WHERE client_uuid IS NOT NULL DO NOTHING
  RETURNING id INTO v_movement_id;

  IF v_movement_id IS NULL AND v_client_uuid IS NOT NULL THEN
    SELECT id INTO v_movement_id
      FROM public.pdv_movements
      WHERE client_uuid = v_client_uuid AND store_id = v_store_id
      LIMIT 1;
    RETURN jsonb_build_object('movement_id', v_movement_id, 'idempotent', true);
  END IF;

  RETURN jsonb_build_object('movement_id', v_movement_id, 'idempotent', false);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.pdv_close_session(_session_id uuid, _store_id uuid, _pin text, _counted_amount numeric, _expected_amount numeric DEFAULT NULL::numeric, _closing_method text DEFAULT 'open'::text, _denomination_count jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_verify jsonb;
  v_operator_id uuid;
  v_status text;
  v_closing_amount numeric;
  v_closing_difference numeric;
  v_opening_amount numeric;
  v_expected_amount numeric;
BEGIN
  IF _session_id IS NULL OR _store_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;
  IF _pin IS NULL OR _pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pin_mismatch');
  END IF;
  IF _counted_amount IS NULL OR _counted_amount < 0 OR _counted_amount > 1000000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;
  -- Bloco 6 (baixo): closing_method e lista fechada (blind/open) e
  -- denomination_count e objeto de contagens >= 0.
  IF lower(btrim(COALESCE(_closing_method, 'open'))) NOT IN ('blind', 'open') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_closing_method');
  END IF;
  IF _denomination_count IS NOT NULL AND (
       jsonb_typeof(_denomination_count) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_each(_denomination_count) e
                   WHERE jsonb_typeof(e.value) <> 'number'
                      OR (e.value)::numeric < 0
                      OR (e.value)::numeric > 100000)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_denomination_count');
  END IF;

  PERFORM public.pdv_assert_store_owner(_store_id);

  SELECT public.pdv_verify_manager_pin(_store_id, _pin) INTO v_verify;
  IF v_verify IS NULL OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false,
      'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
      'retry_after_seconds', NULLIF(v_verify->>'retry_after_seconds', '')::integer);
  END IF;
  v_operator_id := NULLIF(v_verify->>'operator_id', '')::uuid;

  SELECT status, opening_amount INTO v_status, v_opening_amount
    FROM public.pdv_sessions
    WHERE id = _session_id AND store_id = _store_id;
  IF v_status IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;

  -- Bloco 4 M2 (E2E 18/12): o esperado é RECALCULADO no servidor; o
  -- _expected_amount declarado pelo cliente é ignorado (esperado 0 ou
  -- NULL com contado 100 gravava diferenca +100). Mesma fórmula da tela
  -- de fechamento (saldoEsperado) e de get_pdv_session_summary:
  -- abertura + vendas em dinheiro (sem as canceladas) + suprimentos
  -- - sangrias. Venda cancelada sai pelas duas fontes: status do
  -- pedido e movimento 'cancellation'.
  SELECT COALESCE(v_opening_amount, 0)
       + COALESCE(SUM(amount) FILTER (
           WHERE type = 'sale' AND payment_method = 'dinheiro'
             AND NOT EXISTS (
               SELECT 1 FROM public.orders o
               WHERE o.id = m.order_id AND o.status = 'cancelado')
             AND NOT EXISTS (
               SELECT 1 FROM public.pdv_movements c
               WHERE c.session_id = _session_id
                 AND c.type = 'cancellation'
                 AND c.order_id = m.order_id)), 0)
       + COALESCE(SUM(amount) FILTER (WHERE type = 'suprimento'), 0)
       - COALESCE(SUM(amount) FILTER (WHERE type = 'sangria'), 0)
    INTO v_expected_amount
    FROM public.pdv_movements m
    WHERE m.session_id = _session_id AND m.store_id = _store_id;

  UPDATE public.pdv_sessions SET
    status = 'closed',
    closed_at = now(),
    closing_amount = _counted_amount,
    closing_difference = _counted_amount - v_expected_amount,
    closing_method = lower(btrim(COALESCE(_closing_method, 'open'))),
    denomination_count = _denomination_count,
    closed_by_operator_id = v_operator_id
  WHERE id = _session_id AND store_id = _store_id AND status = 'open'
  RETURNING closing_amount, closing_difference
    INTO v_closing_amount, v_closing_difference;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_closed');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'session_id', _session_id,
    'closing_amount', v_closing_amount,
    'closing_difference', v_closing_difference,
    'expected_amount', v_expected_amount,
    'closed_by_operator_id', v_operator_id
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.get_pdv_session_summary(_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  result jsonb;
  total_sales numeric;
  total_orders integer;
  by_payment jsonb;
  v_session RECORD;
  v_sangria numeric;
  v_suprimento numeric;
  v_cancellation numeric;
BEGIN
  -- valida acesso: dono da loja do turno OU admin (inalterado)
  IF NOT EXISTS (
    SELECT 1
    FROM public.pdv_sessions ps
    JOIN public.stores s ON s.id = ps.store_id
    WHERE ps.id = _session_id
      AND (s.owner_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))
  ) THEN
    RAISE EXCEPTION 'Access denied to session %', _session_id;
  END IF;

  -- D1: exclui cancelados e conta pedidos, não movimentos.
  -- O filtro de cancelado é o mesmo nas duas consultas abaixo.
  SELECT
    COALESCE(SUM(amount), 0),
    (COUNT(DISTINCT order_id) + COUNT(*) FILTER (WHERE order_id IS NULL))::integer
  INTO total_sales, total_orders
  FROM public.pdv_movements m
  WHERE m.session_id = _session_id
    AND m.type = 'sale'
    AND NOT EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = m.order_id AND o.status = 'cancelado'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.pdv_movements c
      WHERE c.session_id = _session_id
        AND c.type = 'cancellation'
        AND c.order_id = m.order_id
    );

  SELECT COALESCE(jsonb_object_agg(payment_method, total), '{}'::jsonb)
  INTO by_payment
  FROM (
    SELECT payment_method, SUM(amount) AS total
    FROM public.pdv_movements m
    WHERE m.session_id = _session_id
      AND m.type = 'sale'
      AND payment_method IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.orders o
        WHERE o.id = m.order_id AND o.status = 'cancelado'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.pdv_movements c
        WHERE c.session_id = _session_id
          AND c.type = 'cancellation'
          AND c.order_id = m.order_id
      )
    GROUP BY payment_method
  ) t;

  -- Bloco 6 (melhoria 2): resumo do turno completo — abertura,
  -- sangrias, suprimentos, cancelamentos e esperado da gaveta
  -- calculado no servidor (mesma formula do fechamento).
  SELECT ps.store_id, ps.opening_amount, ps.closing_amount,
         ps.closing_difference, ps.status
    INTO v_session
    FROM public.pdv_sessions ps WHERE ps.id = _session_id;
  SELECT COALESCE(SUM(amount) FILTER (WHERE type = 'sangria'), 0),
         COALESCE(SUM(amount) FILTER (WHERE type = 'suprimento'), 0),
         COALESCE(SUM(amount) FILTER (WHERE type = 'cancellation'), 0)
    INTO v_sangria, v_suprimento, v_cancellation
    FROM public.pdv_movements WHERE session_id = _session_id;

  result := jsonb_build_object(
    'total_sales', total_sales,
    'total_orders', total_orders,
    'by_payment', by_payment,
    'opening_amount', COALESCE(v_session.opening_amount, 0),
    'sangria_total', v_sangria,
    'suprimento_total', v_suprimento,
    'cancellation_total', v_cancellation,
    'expected_cash', public.pdv_drawer_balance(_session_id, v_session.store_id),
    'closing_amount', v_session.closing_amount,
    'closing_difference', v_session.closing_difference,
    'status', v_session.status
  );

  RETURN result;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.stock_adjust(_product_id uuid, _quantity numeric, _type text, _reason text DEFAULT NULL::text)
 RETURNS product_stock
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_store_id uuid; v_row public.product_stock; v_new_qty numeric; v_reason text; v_mov_qty numeric;
BEGIN
  IF _type NOT IN ('in','out','adjust','loss') THEN RAISE EXCEPTION 'invalid_stock_type: tipo de ajuste inválido'; END IF;
  -- Bloco 6 (melhoria 8): zerar por ajuste (inventario) e legitimo;
  -- os demais tipos exigem quantidade positiva.
  IF _quantity IS NULL OR _quantity < 0 OR _quantity > 1000000
     OR (_type <> 'adjust' AND _quantity = 0) THEN
    RAISE EXCEPTION 'invalid_quantity: quantidade do ajuste inválida';
  END IF;
  v_reason := COALESCE(NULLIF(btrim(_reason), ''),
    CASE _type WHEN 'in' THEN 'Entrada manual'
               WHEN 'out' THEN 'Saída manual'
               WHEN 'loss' THEN 'Perda registrada'
               ELSE 'Ajuste de inventário' END);
  SELECT store_id INTO v_store_id FROM public.products WHERE id = _product_id;
  IF v_store_id IS NULL THEN RAISE EXCEPTION 'Produto não encontrado'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_store_id AND owner_id = auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  INSERT INTO public.product_stock (product_id, store_id, quantity, track_stock)
  VALUES (_product_id, v_store_id, 0, true) ON CONFLICT (product_id) DO UPDATE SET track_stock = true RETURNING * INTO v_row;
  -- Bloco 6 (baixo): saida/perda acima do saldo e recusada (antes
  -- clampava em 0 e gravava movimento de 999).
  IF _type IN ('out','loss') AND _quantity > v_row.quantity THEN
    RAISE EXCEPTION 'insufficient_stock: saída maior que o estoque atual (%)', v_row.quantity;
  END IF;
  v_new_qty := CASE WHEN _type = 'in' THEN v_row.quantity + _quantity WHEN _type = 'adjust' THEN _quantity ELSE v_row.quantity - _quantity END;
  UPDATE public.product_stock SET quantity = v_new_qty, updated_at = now(), track_stock = true WHERE product_id = _product_id RETURNING * INTO v_row;
  -- Movimento do ajuste registra o DELTA (zerar de 5 grava 5, nao 0 —
  -- a constraint exige quantity > 0); ajuste sem mudanca nao movimenta.
  v_mov_qty := CASE WHEN _type = 'adjust' THEN abs(v_new_qty - v_row.quantity)
                    ELSE _quantity END;
  IF v_mov_qty > 0 THEN
    INSERT INTO public.product_stock_movements (product_id, store_id, type, quantity, balance_after, reason, created_by)
    VALUES (_product_id, v_store_id, _type, v_mov_qty, v_new_qty, left(v_reason, 500), auth.uid());
  END IF;
  IF v_new_qty <= 0 THEN
    UPDATE public.products SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"out_of_stock": true}'::jsonb WHERE id = _product_id;
  ELSE
    UPDATE public.products SET metadata = COALESCE(metadata, '{}'::jsonb) - 'out_of_stock' WHERE id = _product_id AND (metadata->>'out_of_stock') IS NOT NULL;
  END IF;
  RETURN v_row;
END; $function$
;

CREATE OR REPLACE FUNCTION public.pdv_add_tab_item(_tab_id uuid, _product_id uuid, _name text, _quantity numeric, _unit_price numeric, _addons jsonb DEFAULT NULL::jsonb, _observations text DEFAULT NULL::text, _metadata jsonb DEFAULT NULL::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _store uuid; _item_id uuid; _st text;
BEGIN
  SELECT store_id, status INTO _store, _st FROM public.pdv_tabs WHERE id=_tab_id;
  IF _store IS NULL THEN RAISE EXCEPTION 'tab_not_found'; END IF;
  IF _st <> 'open' THEN RAISE EXCEPTION 'tab_not_open'; END IF;
  PERFORM public.pdv_assert_store_owner(_store);
  -- F2/F3/F4 (E2E 18/12): comanda não nasce de loja com trial expirado,
  -- nem com item indisponível ou abaixo do piso do cadastro. Item sem
  -- produto (avulso/manual) segue livre de preço/disponibilidade.
  PERFORM public.pdv_assert_store_can_sell(_store);
  -- Bloco 4 M4 (E2E 18/12): comanda aceitava quantidade zero/negativa e
  -- item avulso com preco negativo (linha -1 = estorno disfarcado, o
  -- subtotal chegou a -78,50). No balcao ja era recusado.
  IF COALESCE(_quantity, 1) <= 0 OR COALESCE(_quantity, 1) > 10000 THEN
    RAISE EXCEPTION 'invalid_quantity: a quantidade precisa ser maior que zero';
  END IF;
  IF _product_id IS NOT NULL AND COALESCE(_quantity, 1) <> trunc(COALESCE(_quantity, 1))
     AND NOT EXISTS (SELECT 1 FROM public.products
                      WHERE id = _product_id AND sold_by_weight) THEN
    RAISE EXCEPTION 'invalid_quantity: quantidade fracionada só em produto vendido por peso';
  END IF;
  -- Preço zero também não fecha: o trigger de order_items exige
  -- unit_price > 0 (cortesia é desconto de 100%, não item a zero).
  IF _unit_price IS NULL OR _unit_price <= 0 OR _unit_price > 1000000 THEN
    RAISE EXCEPTION 'invalid_price: o preço do item precisa ser maior que zero';
  END IF;
  IF _product_id IS NOT NULL THEN
    PERFORM public.pdv_validate_sale_item(_store, _product_id, _unit_price, _addons, _metadata);
  END IF;
  INSERT INTO public.pdv_tab_items(tab_id, product_id, name, quantity, unit_price, addons, observations, metadata, created_by)
    VALUES (_tab_id, _product_id, left(_name, 200), COALESCE(_quantity,1), _unit_price, _addons, left(NULLIF(_observations,''), 500), _metadata, auth.uid())
    RETURNING id INTO _item_id;
  UPDATE public.pdv_tabs SET updated_at=now() WHERE id=_tab_id;
  RETURN _item_id;
END $function$
;

NOTIFY pgrst, 'reload schema';
