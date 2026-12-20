-- =====================================================================
-- PDV — itens 1 a 3 do reteste de 19/12/2026 às 22h.
--
-- NÃO APLICADA pelo merge. Aplicar DEPOIS do front em produção, com
-- palavra separada do Renner. O front deste PR funciona sem ela:
--   - item 1: Dinheiro desabilitado no recebimento, dividido com
--     parte em dinheiro não confirma, liberação pede motivo + PIN;
--     o bloqueio é da tela até esta migration — chamada direta à API
--     ainda vende em dinheiro acima de 2× o teto;
--   - item 2: a mensagem do PIN repetido já é a específica e a
--     tentativa já entra na Auditoria pelo cliente (pin_recusado,
--     sem gravar PIN nem dono);
--   - item 3: troco zero formatado, confirmação extra + PIN do
--     gerente no valor alto/divergente, com auditoria pelo cliente
--     no caminho antigo.
-- Depende de 20261219140000 (pdv_audit_events, pdv_drawer_events,
-- pdv_record_drawer_event), 20261219190000 (whitelist de auditoria),
-- 20261219210000 (pdv_upsert_operator_secure) e 20261219220000
-- (pdv_log_audit_event sem duplicar), aplicadas em 19/12/2026.
--
-- Conteúdo:
--   1) Teto bloqueia no servidor: trigger BEFORE INSERT em
--      pdv_movements recusa movimento de venda em dinheiro quando a
--      gaveta do turno (pdv_drawer_balance, a mesma conta do
--      fechamento) está acima de 2× o teto da loja
--      (stores.settings.pdv_drawer_limit) sem liberação vigente do
--      gerente (liberacao_gerente depois da última sangria — a
--      mesma regra da tela). Cobre pdv_finalize_sale, pdv_close_tab
--      (comanda), dividido com parte em dinheiro e qualquer escrita
--      direta futura, sem copiar as RPCs de venda. Pix/cartão/fiado
--      não geram movimento 'dinheiro' e passam. A venda que CRUZA o
--      dobro passa (a gaveta estava abaixo ao vender); a próxima em
--      dinheiro bloqueia — igual à tela. Sangria que baixa de 2×
--      destrava sozinha; sangria que não baixa encerra a liberação
--      anterior e bloqueia de novo. A tentativa recusada é auditada
--      pelo cliente em transação separada (evento de bloqueio do
--      episódio): dentro da transação recusada nenhum INSERT de
--      auditoria sobreviveria ao rollback.
--   2) Liberação com motivo: pdv_drawer_events.reason +
--      pdv_record_drawer_event exige motivo (>= 3 caracteres) em
--      liberacao_gerente, além do PIN reverificado, e grava o
--      motivo para a Auditoria. Liberações antigas sem motivo
--      continuam valendo até a próxima sangria (não quebra turno
--      aberto na hora de aplicar).
--   3) PIN repetido claro e auditado no servidor:
--      pdv_upsert_operator_secure verifica o PIN do gerente ANTES
--      de conferir o PIN novo (sem gerente válido não dá para
--      sondar quais PINs existem), devolve
--      {ok:false,error:'pin_already_in_use',audited:true} em vez de
--      exceção crua e grava a tentativa em pdv_audit_events
--      (pin_recusado) SEM o PIN e SEM o dono do PIN. Nenhum
--      operador é criado/alterado.
--   4) Abertura segura: pdv_open_session ganha _manager_pin.
--      Troco inicial acima do limite configurável
--      (stores.settings.pdv_opening_amount_limit, ausente/inválido
--      = R$ 1.000) ou muito acima do último fechamento
--      (> max(último + R$ 500, 3× o último), só para cima: abrir
--      com menos é a rotina do troco) exige PIN de gerente válido,
--      reverificado aqui; sem ele devolve
--      {ok:false,error:'opening_manager_pin_required'} e nada
--      abre. Loja sem nenhum gerente ativo abre com a confirmação
--      extra da tela (bootstrap, sem autorizador). Toda abertura
--      entra na Auditoria (abrir_caixa) com valor, operador e
--      autorizador, na mesma transação; a tela deduplica contra a
--      fonte legada de sessões pela referência.
--
--   5) Furo pós-trial no servidor (auditoria itens 5-6, 19/12):
--      pdv_assert_store_can_sell tratava next_billing_date futuro
--      como "pagante vigente" sem exigir pagamento. Como o cadastro
--      nascia com next_billing_date ~+30d (default da coluna/trigger
--      de fallback) e o trial é de 7 dias, sobravam ~23 dias de PDV
--      liberado via API após o trial, com a tela bloqueando (ensaio
--      com rollback: trial vencido há 1h, next_billing +23d, sem
--      caixa aberto, liberou). Correção mínima: o ramo pagante
--      vigente exige last_billed_at IS NOT NULL (a liquidação da
--      mensalidade grava last_billed_at e next_billing_date juntos)
--      e register_as_lojista grava next_billing_date = NULL até o
--      primeiro pagamento (re-cadastro de quem já pagou preserva a
--      data). Leitores conferidos: exibição (planBillingDisplay,
--      StoreSubscription, Mensalidades, A Receber) já é null-safe e
--      a assinatura pendente já se decide por last_billed_at; o
--      monthly-billing trata NULL como devido MAS só fatura com
--      trial vencido/ausente, então nada cobra durante o teste.
--      NÃO mexe nos conflitos aguardando decisão do Renner: caixa
--      aberto antes do vencimento continua vendendo até fechar
--      (ramo intacto), um documento/uma loja intacto e nenhuma
--      mudança no cron de cobrança.
--
-- Rollback: DROP TRIGGER trg_pdv_guard_drawer_cash_sale ON
-- public.pdv_movements; DROP FUNCTION
-- public.pdv_guard_drawer_cash_sale(); recriar
-- pdv_record_drawer_event (20261219140000),
-- pdv_upsert_operator_secure (20261219210000), pdv_open_session
-- (20261218190000, assinatura de 3 parâmetros — dropar antes a de
-- 4), pdv_assert_store_can_sell (20261218190000) e
-- register_as_lojista (20261218131000); a coluna reason pode ficar
-- (inofensiva).
-- =====================================================================

-- ── 1) Motivo da liberação do gerente ────────────────────────────────
ALTER TABLE public.pdv_drawer_events
  ADD COLUMN IF NOT EXISTS reason text;

CREATE OR REPLACE FUNCTION public.pdv_record_drawer_event(_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id    uuid := (_payload->>'store_id')::uuid;
  v_session_id  uuid := (_payload->>'session_id')::uuid;
  v_kind        text := _payload->>'kind';
  v_operator_id uuid := NULLIF(_payload->>'operator_id', '')::uuid;
  v_manager_pin text := NULLIF(_payload->>'manager_pin', '');
  v_reason      text := NULLIF(btrim(COALESCE(_payload->>'reason', '')), '');
  v_session_store uuid;
  v_balance     numeric;
  v_limit       numeric;
  v_manager     jsonb;
  v_manager_id  uuid;
  v_existing_id uuid;
  v_event_id    uuid;
  v_last_sangria timestamptz;
BEGIN
  IF v_store_id IS NULL OR v_session_id IS NULL THEN
    RAISE EXCEPTION 'store_id e session_id sao obrigatorios';
  END IF;
  IF v_kind NOT IN ('alerta_teto', 'bloqueio_dinheiro', 'liberacao_gerente') THEN
    RAISE EXCEPTION 'kind invalido: %', v_kind;
  END IF;

  PERFORM public.pdv_assert_store_owner(v_store_id);

  SELECT store_id INTO v_session_store
    FROM public.pdv_sessions WHERE id = v_session_id;
  IF v_session_store IS DISTINCT FROM v_store_id THEN
    RAISE EXCEPTION 'Sessao nao pertence a loja';
  END IF;

  -- Operador declarado que não é desta loja não vira autoria inventada.
  IF v_operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
     WHERE id = v_operator_id AND store_id = v_store_id
  ) THEN
    v_operator_id := NULL;
  END IF;

  -- Saldo e teto do servidor (payload e so referencia do front).
  v_balance := public.pdv_drawer_balance(v_session_id, v_store_id);
  BEGIN
    SELECT (settings->>'pdv_drawer_limit')::numeric
      INTO v_limit FROM public.stores WHERE id = v_store_id;
  EXCEPTION WHEN OTHERS THEN
    v_limit := NULL;
  END;
  IF v_limit IS NULL OR v_limit <= 0 THEN
    v_limit := NULLIF((_payload->>'drawer_limit')::numeric, 0);
  END IF;
  IF v_limit IS NULL THEN
    RAISE EXCEPTION 'drawer_limit nao configurado';
  END IF;

  -- Liberacao exige PIN de gerente verificado no servidor E motivo
  -- (item 1 do reteste 22h): sem motivo nao libera e nada grava.
  IF v_kind = 'liberacao_gerente' THEN
    IF v_manager_pin IS NULL THEN
      RAISE EXCEPTION 'manager_pin_required: liberacao exige PIN de gerente';
    END IF;
    IF v_reason IS NULL OR length(v_reason) < 3 THEN
      RAISE EXCEPTION 'reason_required: liberacao exige o motivo';
    END IF;
    SELECT to_jsonb(public.pdv_verify_manager_pin(v_store_id, v_manager_pin))
      INTO v_manager;
    IF NOT COALESCE((v_manager->>'ok')::boolean, false) THEN
      RAISE EXCEPTION 'manager_pin_invalid';
    END IF;
    v_manager_id := (v_manager->>'operator_id')::uuid;
  END IF;

  -- Dedupe de alerta/bloqueio por episodio (desde a ultima sangria):
  -- o bloqueio do episodio entra 1x na Auditoria, sem duplicar a
  -- cada tentativa; a tela e o toast avisam a cada tentativa.
  IF v_kind IN ('alerta_teto', 'bloqueio_dinheiro') THEN
    SELECT MAX(created_at) INTO v_last_sangria
      FROM public.pdv_movements
     WHERE session_id = v_session_id AND type = 'sangria';
    SELECT id INTO v_existing_id
      FROM public.pdv_drawer_events
     WHERE session_id = v_session_id
       AND kind = v_kind
       AND (v_last_sangria IS NULL OR created_at > v_last_sangria)
     ORDER BY created_at DESC
     LIMIT 1;
    IF v_existing_id IS NOT NULL THEN
      RETURN jsonb_build_object('event_id', v_existing_id, 'idempotent', true);
    END IF;
  END IF;

  INSERT INTO public.pdv_drawer_events (
    store_id, session_id, kind, drawer_balance, drawer_limit,
    operator_id, authorized_by_operator_id, reason, created_by
  ) VALUES (
    v_store_id, v_session_id, v_kind, v_balance, v_limit,
    v_operator_id, v_manager_id, left(v_reason, 200), auth.uid()
  )
  RETURNING id INTO v_event_id;

  RETURN jsonb_build_object('event_id', v_event_id, 'idempotent', false);
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_record_drawer_event(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_record_drawer_event(jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.pdv_record_drawer_event(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_record_drawer_event(jsonb) TO service_role;

-- ── 2) Teto bloqueia venda em dinheiro no servidor ───────────────────
CREATE OR REPLACE FUNCTION public.pdv_guard_drawer_cash_sale()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_limit numeric;
  v_balance numeric;
  v_last_sangria timestamptz;
  v_released boolean;
BEGIN
  -- Teto da loja (mesma leitura da tela e de pdv_record_drawer_event).
  -- Desligado/invalido = sem bloqueio, comportamento de sempre.
  BEGIN
    SELECT (settings->>'pdv_drawer_limit')::numeric
      INTO v_limit FROM public.stores WHERE id = NEW.store_id;
  EXCEPTION WHEN OTHERS THEN
    v_limit := NULL;
  END;
  IF v_limit IS NULL OR v_limit <= 0 THEN
    RETURN NEW;
  END IF;

  -- Serializa vendas em dinheiro do mesmo turno: dois terminais
  -- vendendo ao mesmo tempo nao passam os dois por baixo do dobro
  -- (o segundo espera, recalcula a gaveta ja com a venda do primeiro
  -- e bloqueia se tiver passado).
  PERFORM 1 FROM public.pdv_sessions
   WHERE id = NEW.session_id
   FOR UPDATE;

  v_balance := public.pdv_drawer_balance(NEW.session_id, NEW.store_id);
  -- Comparacao em centavos, estrita: exatamente em 2x ainda vende.
  IF round(v_balance * 100) <= round(2 * v_limit * 100) THEN
    RETURN NEW;
  END IF;

  -- Liberacao vigente: liberacao_gerente depois da ultima sangria
  -- do turno (sangria encerra o episodio, igual a tela). Sangria
  -- que baixa de 2x ja destravou na comparacao acima.
  SELECT MAX(created_at) INTO v_last_sangria
    FROM public.pdv_movements
   WHERE session_id = NEW.session_id AND type = 'sangria';
  SELECT EXISTS (
    SELECT 1 FROM public.pdv_drawer_events
     WHERE session_id = NEW.session_id
       AND store_id = NEW.store_id
       AND kind = 'liberacao_gerente'
       AND (v_last_sangria IS NULL OR created_at > v_last_sangria)
  ) INTO v_released;
  IF v_released THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'drawer_cash_blocked: Dinheiro bloqueado: gaveta acima do dobro do teto. Faça sangria ou peça a liberação do gerente. Pix e cartão continuam.';
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_guard_drawer_cash_sale()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_pdv_guard_drawer_cash_sale
  ON public.pdv_movements;
CREATE TRIGGER trg_pdv_guard_drawer_cash_sale
  BEFORE INSERT ON public.pdv_movements
  FOR EACH ROW
  WHEN (NEW.type = 'sale' AND NEW.payment_method = 'dinheiro'
        AND NEW.amount > 0)
  EXECUTE FUNCTION public.pdv_guard_drawer_cash_sale();

-- ── 3) PIN repetido: mensagem clara + auditoria sem PIN/dono ─────────
-- Corpo de 20261219210000 com duas mudancas: o PIN do gerente e
-- verificado ANTES do PIN novo (sem gerente valido nao da para
-- sondar PINs) e PIN repetido devolve codigo + auditoria em vez de
-- excecao crua.
CREATE OR REPLACE FUNCTION public.pdv_upsert_operator_secure(
  _store_id uuid,
  _id uuid,
  _name text,
  _pin text,
  _role text DEFAULT NULL::text,
  _manager_pin text DEFAULT NULL::text,
  _operator_id uuid DEFAULT NULL::uuid,
  _detail text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _new_id uuid;
  _hash text;
  _final_role text;
  _old_role text;
  _has_manager boolean;
  _verify jsonb;
  _authorizer_id uuid;
  _authorizer_name text;
  _operator_name text;
  _pin_in_use boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = _store_id AND s.owner_id = auth.uid()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _name IS NULL OR length(trim(_name)) < 2 OR length(trim(_name)) > 80 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_name');
  END IF;
  IF _role IS NOT NULL AND _role NOT IN ('gerente', 'operador') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_role');
  END IF;
  IF _pin IS NOT NULL AND (length(_pin) < 4 OR length(_pin) > 8 OR _pin !~ '^[0-9]+$') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_pin');
  END IF;

  IF _id IS NOT NULL THEN
    SELECT role INTO _old_role FROM public.pdv_operators
     WHERE id = _id AND store_id = _store_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'operator_not_found');
    END IF;
  END IF;

  _final_role := COALESCE(_role, _old_role, 'operador');
  IF _id IS NULL AND _role IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.pdv_operators
                    WHERE store_id = _store_id AND role = 'gerente' AND active = true) THEN
      _final_role := 'gerente';
    END IF;
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.pdv_operators
                  WHERE store_id = _store_id AND role = 'gerente' AND active = true)
    INTO _has_manager;

  -- PIN de gerente ao salvar, ANTES de conferir o PIN novo.
  -- Unica excecao: bootstrap/recuperacao sem nenhum gerente ativo,
  -- resultando em gerente.
  IF _has_manager OR _final_role <> 'gerente' THEN
    IF _manager_pin IS NULL OR _manager_pin = '' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'manager_pin_required');
    END IF;
    _verify := public.pdv_verify_manager_pin(_store_id, _manager_pin);
    IF _verify IS NULL OR NOT COALESCE((_verify->>'ok')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false,
        'error', COALESCE(_verify->>'error', 'pin_mismatch'),
        'retry_after_seconds', NULLIF(_verify->>'retry_after_seconds', '')::integer);
    END IF;
    _authorizer_id := NULLIF(_verify->>'operator_id', '')::uuid;
    _authorizer_name := _verify->>'operator_name';
  END IF;

  -- PIN unico na loja (inclusive inativos, mesma regra de
  -- pdv_assert_operator_pin_unique). Repetido: codigo claro para a
  -- tela ("Este PIN ja esta em uso por outro operador. Escolha
  -- outro PIN."), tentativa na Auditoria SEM o PIN e SEM o dono, e
  -- nenhum operador criado ou alterado.
  IF _pin IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.pdv_operators
       WHERE store_id = _store_id
         AND (_id IS NULL OR id <> _id)
         AND pin_hash = extensions.crypt(_pin, pin_hash)
    ) INTO _pin_in_use;
    IF _pin_in_use THEN
      SELECT name INTO _operator_name FROM public.pdv_operators
       WHERE id = _operator_id AND store_id = _store_id;
      INSERT INTO public.pdv_audit_events (
        store_id, event_type, operator_id, operator_name,
        authorized_by_operator_id, authorized_by_name, detail,
        reference_id, created_by
      ) VALUES (
        _store_id,
        'pin_recusado',
        CASE WHEN _operator_name IS NULL THEN NULL ELSE _operator_id END,
        _operator_name,
        _authorizer_id, _authorizer_name,
        left(
          'PIN já usado por outro operador na tentativa de ' ||
          CASE WHEN _id IS NULL THEN 'cadastrar ' ELSE 'editar ' END ||
          trim(_name) || ' (' || _final_role || ')' ||
          ' — nenhum operador criado ou alterado, PIN não registrado',
          500),
        _id, auth.uid()
      );
      RETURN jsonb_build_object(
        'ok', false, 'error', 'pin_already_in_use', 'audited', true);
    END IF;
  END IF;

  -- Autopromocao: ninguem sobe para gerente pela propria mao.
  IF _id IS NOT NULL AND COALESCE(_old_role, 'operador') <> 'gerente'
     AND _final_role = 'gerente' AND _authorizer_id = _id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'self_promotion');
  END IF;

  -- Nao permite remover o ultimo gerente ativo.
  IF _id IS NOT NULL AND _final_role = 'operador' AND _old_role = 'gerente'
     AND EXISTS (SELECT 1 FROM public.pdv_operators
                  WHERE id = _id AND store_id = _store_id AND active = true)
     AND NOT EXISTS (SELECT 1 FROM public.pdv_operators
                      WHERE store_id = _store_id AND role = 'gerente'
                        AND active = true AND id <> _id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'last_manager');
  END IF;

  IF _id IS NULL THEN
    IF _pin IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'pin_required');
    END IF;
    _hash := extensions.crypt(_pin, extensions.gen_salt('bf'));
    INSERT INTO public.pdv_operators (store_id, name, pin_hash, role, created_by)
      VALUES (_store_id, trim(_name), _hash, _final_role, auth.uid())
      RETURNING id INTO _new_id;
  ELSE
    _new_id := _id;
    IF _pin IS NOT NULL THEN
      _hash := extensions.crypt(_pin, extensions.gen_salt('bf'));
      UPDATE public.pdv_operators
         SET name = trim(_name), pin_hash = _hash,
             role = _final_role, updated_at = now()
       WHERE id = _id AND store_id = _store_id;
    ELSE
      UPDATE public.pdv_operators
         SET name = trim(_name), role = _final_role, updated_at = now()
       WHERE id = _id AND store_id = _store_id;
    END IF;
  END IF;

  SELECT name INTO _operator_name FROM public.pdv_operators
   WHERE id = _operator_id AND store_id = _store_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, detail,
    reference_id, created_by
  ) VALUES (
    _store_id,
    CASE WHEN _id IS NULL THEN 'operador_criado' ELSE 'operador_editado' END,
    CASE WHEN _operator_name IS NULL THEN NULL ELSE _operator_id END,
    _operator_name,
    _authorizer_id, _authorizer_name,
    left(COALESCE(NULLIF(_detail, ''), trim(_name) || ' (' || _final_role || ')'), 500),
    _new_id, auth.uid()
  );

  RETURN jsonb_build_object('ok', true, 'id', _new_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_upsert_operator_secure(uuid, uuid, text, text, text, text, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_upsert_operator_secure(uuid, uuid, text, text, text, text, uuid, text)
  TO authenticated, service_role;

-- ── 4) Abertura segura ───────────────────────────────────────────────
-- A assinatura antiga sai para o PostgREST nao ficar ambiguo entre
-- duas funcoes com parametros default (mesmo padrao do fechamento).
DROP FUNCTION IF EXISTS public.pdv_open_session(uuid, numeric, uuid);

CREATE OR REPLACE FUNCTION public.pdv_open_session(
  _store_id uuid,
  _opening_amount numeric,
  _operator_id uuid DEFAULT NULL::uuid,
  _manager_pin text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existing public.pdv_sessions%ROWTYPE;
  v_session public.pdv_sessions%ROWTYPE;
  v_limit numeric;
  v_last_closing numeric;
  v_needs_manager boolean;
  v_has_manager boolean;
  v_verify jsonb;
  v_authorizer_id uuid;
  v_authorizer_name text;
  v_operator_name text;
BEGIN
  PERFORM public.pdv_assert_store_owner(_store_id);
  IF _opening_amount IS NULL OR _opening_amount < 0 OR _opening_amount > 1000000 THEN
    RAISE EXCEPTION 'invalid_opening_amount: troco inicial inválido';
  END IF;
  IF _operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators
    WHERE id = _operator_id AND store_id = _store_id AND active IS NOT FALSE
  ) THEN
    RAISE EXCEPTION 'invalid_operator: operador não pertence a esta loja ou está inativo';
  END IF;

  SELECT * INTO v_existing FROM public.pdv_sessions
   WHERE store_id = _store_id AND status = 'open' LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_open',
                              'session', to_jsonb(v_existing));
  END IF;

  -- Sem caixa aberto, a trava de trial/assinatura vale aqui.
  BEGIN
    PERFORM public.pdv_assert_store_can_sell(_store_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'trial_expired%' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'trial_expired');
    END IF;
    RAISE;
  END;

  -- Item 3: troco muito alto ou muito acima do ultimo fechamento
  -- exige PIN de gerente (mesma regra da tela, em centavos).
  BEGIN
    SELECT (settings->>'pdv_opening_amount_limit')::numeric
      INTO v_limit FROM public.stores WHERE id = _store_id;
  EXCEPTION WHEN OTHERS THEN
    v_limit := NULL;
  END;
  IF v_limit IS NULL OR v_limit <= 0 THEN
    v_limit := 1000;
  END IF;
  SELECT closing_amount INTO v_last_closing
    FROM public.pdv_sessions
   WHERE store_id = _store_id AND status = 'closed'
     AND closing_amount IS NOT NULL
   ORDER BY closed_at DESC NULLS LAST
   LIMIT 1;
  v_needs_manager :=
    round(_opening_amount * 100) > round(v_limit * 100)
    OR (v_last_closing IS NOT NULL
        AND round(_opening_amount * 100) >
            round(GREATEST(v_last_closing + 500, 3 * v_last_closing) * 100));

  IF v_needs_manager THEN
    SELECT EXISTS (SELECT 1 FROM public.pdv_operators
                    WHERE store_id = _store_id AND role = 'gerente'
                      AND active = true)
      INTO v_has_manager;
    -- Bootstrap sem gerente: nao ha PIN para pedir; a confirmacao
    -- extra da tela vale e a auditoria registra sem autorizador.
    IF v_has_manager THEN
      IF _manager_pin IS NULL OR _manager_pin = '' THEN
        RETURN jsonb_build_object(
          'ok', false, 'error', 'opening_manager_pin_required');
      END IF;
      v_verify := public.pdv_verify_manager_pin(_store_id, _manager_pin);
      IF v_verify IS NULL
         OR NOT COALESCE((v_verify->>'ok')::boolean, false) THEN
        RETURN jsonb_build_object('ok', false,
          'error', COALESCE(v_verify->>'error', 'pin_mismatch'),
          'retry_after_seconds',
            NULLIF(v_verify->>'retry_after_seconds', '')::integer);
      END IF;
      v_authorizer_id := NULLIF(v_verify->>'operator_id', '')::uuid;
      v_authorizer_name := v_verify->>'operator_name';
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.pdv_sessions
      (store_id, opened_by, opened_by_operator_id, opening_amount, status)
    VALUES (_store_id, auth.uid(), _operator_id, _opening_amount, 'open')
    RETURNING * INTO v_session;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_existing FROM public.pdv_sessions
     WHERE store_id = _store_id AND status = 'open' LIMIT 1;
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_open',
                              'session', to_jsonb(v_existing));
  END;

  -- Auditoria da abertura na mesma transacao: valor, operador e
  -- autorizador (quando o valor pediu gerente). A tela deduplica
  -- contra a fonte legada de sessoes pela referencia (sessao).
  SELECT name INTO v_operator_name FROM public.pdv_operators
   WHERE id = _operator_id AND store_id = _store_id;
  INSERT INTO public.pdv_audit_events (
    store_id, event_type, operator_id, operator_name,
    authorized_by_operator_id, authorized_by_name, amount, detail,
    reference_id, session_id, metadata, created_by
  ) VALUES (
    _store_id,
    'abrir_caixa',
    CASE WHEN v_operator_name IS NULL THEN NULL ELSE _operator_id END,
    v_operator_name,
    v_authorizer_id, v_authorizer_name,
    _opening_amount,
    CASE WHEN v_needs_manager
      THEN format(
        'Abertura de caixa autorizada pelo gerente · troco inicial R$ %s',
        replace(to_char(_opening_amount, 'FM999999990.00'), '.', ','))
      ELSE format(
        'Abertura de caixa · troco inicial R$ %s',
        replace(to_char(_opening_amount, 'FM999999990.00'), '.', ','))
    END,
    v_session.id, v_session.id,
    jsonb_build_object('unit', 'brl'),
    auth.uid()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'session', to_jsonb(v_session),
    'opening_authorized_by', v_authorizer_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_open_session(uuid, numeric, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_open_session(uuid, numeric, uuid, text)
  TO authenticated, service_role;

-- ── 5) Furo pós-trial: pagante vigente exige pagamento confirmado ─────
-- Definições vivas copiadas: pdv_assert_store_can_sell da
-- 20261218190000 (só o ramo "pagante vigente" muda; demo/legado/VIP/
-- grátis, assinatura pendente, trial vigente e caixa aberto antes do
-- vencimento ficam idênticos) e register_as_lojista da 20261218131000
-- (só next_billing_date nasce NULL até o primeiro pagamento; plano,
-- trial anti-abuso, documento duplicado e permissões idênticos).

CREATE OR REPLACE FUNCTION public.pdv_assert_store_can_sell(_store_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_is_test boolean;
  v_legacy  boolean;
  v_trial_ends_at timestamptz;
  v_next_billing timestamptz;
  v_plan_type text;
  v_last_billed timestamptz;
BEGIN
  SELECT is_test, legacy_pdv INTO v_is_test, v_legacy
  FROM public.stores WHERE id = _store_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store_not_found: loja % não encontrada', _store_id;
  END IF;

  IF COALESCE(v_is_test, false) OR COALESCE(v_legacy, false) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.store_addons
    WHERE store_id = _store_id AND addon_code = 'pdv'
      AND enabled AND price_override = 0
  ) THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.store_plans
    WHERE store_id = _store_id AND is_active
  ) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.store_plans
    WHERE store_id = _store_id AND is_active
      AND (COALESCE(monthly_fee, 0) <= 0
           OR COALESCE(essencial_lifetime_free, false)
           OR COALESCE(autonomy_lifetime_free, false))
  ) THEN
    RETURN;
  END IF;

  SELECT trial_ends_at, next_billing_date, plan_type::text, last_billed_at
    INTO v_trial_ends_at, v_next_billing, v_plan_type, v_last_billed
  FROM public.store_plans
  WHERE store_id = _store_id AND is_active
  LIMIT 1;

  -- Somente PDV sem trial e sem pagamento (documento que já usou o
  -- teste): aguardando Pix, não libera venda nem abertura de caixa.
  IF v_plan_type = 'pdv_only' AND v_trial_ends_at IS NULL AND v_last_billed IS NULL THEN
    RAISE EXCEPTION 'trial_expired: assinatura pendente; assine por Pix para liberar o PDV';
  END IF;

  -- Trial vigente (ou plano sem trial): liberado.
  IF v_trial_ends_at IS NULL OR v_trial_ends_at >= now() THEN
    RETURN;
  END IF;

  -- Pagante vigente: next_billing_date futuro E pagamento já
  -- confirmado. Sem last_billed_at, a data futura é só o default
  -- de cadastro (~+30d) e NÃO libera venda/abertura pós-trial.
  IF v_last_billed IS NOT NULL
     AND v_next_billing IS NOT NULL AND v_next_billing > now() THEN
    RETURN;
  END IF;

  -- P0: caixa aberto antes do fim do trial (ou da mensalidade) não
  -- bloqueia no meio da venda. Termina a venda, sangria e fecha; o
  -- bloqueio vale para abrir um novo caixa (pdv_open_session).
  IF EXISTS (
    SELECT 1 FROM public.pdv_sessions
    WHERE store_id = _store_id AND status = 'open'
      AND opened_at <= GREATEST(v_trial_ends_at, COALESCE(v_next_billing, v_trial_ends_at))
  ) THEN
    RETURN;
  END IF;

  RAISE EXCEPTION 'trial_expired: período de teste encerrado; assine um plano para continuar vendendo no PDV';
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.pdv_assert_store_can_sell(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pdv_assert_store_can_sell(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.pdv_assert_store_can_sell(uuid) FROM authenticated;

CREATE OR REPLACE FUNCTION public.register_as_lojista(_full_name text, _document text, _store_name text, _store_category store_category, _avatar_url text DEFAULT NULL::text, _whatsapp text DEFAULT NULL::text, _selected_plan text DEFAULT NULL::text, _ip text DEFAULT NULL::text, _device_id text DEFAULT NULL::text, _skip_otp_check boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _user_id uuid := auth.uid();
  _store_id uuid;
  _plan_type public.store_plan_type;
  _store_plan_type text;
  _monthly_fee numeric;
  _commission_rate numeric;
  _split_override numeric := NULL;
  _pdv_rate numeric := 0;
  _pix_fee numeric := 0; -- Item 22: taxa PIX morta — default zerado (era 1.99).
  _ip_count int;
  _dev_count int;
  _otp_ok timestamptz;
  _selected_plan_normalized text := lower(trim(coalesce(_selected_plan, '')));
  _document_digits text := regexp_replace(coalesce(_document, ''), '\D', '', 'g');
  _existing_plan_type public.store_plan_type;
  _existing_trial_ends_at timestamptz;
  _document_used_trial_before boolean := false;
  _trial_ends_at timestamptz;
  _constraint_name text;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Sessao nao encontrada.' USING ERRCODE = '28000';
  END IF;

  IF _selected_plan_normalized NOT IN ('fixed', 'pdv_only', 'pdv', 'somente_pdv') THEN
    RAISE EXCEPTION 'Plano indisponível para novos cadastros. Escolha Essencial ou Somente PDV.'
      USING ERRCODE = '22023';
  END IF;

  IF _ip IS NOT NULL THEN
    SELECT COUNT(*) INTO _ip_count
    FROM public.signup_attempts
    WHERE ip = _ip AND created_at > now() - interval '24 hours';
    IF _ip_count >= 5 THEN
      RAISE EXCEPTION 'Muitas tentativas deste IP nas últimas 24h.';
    END IF;
  END IF;

  IF _device_id IS NOT NULL THEN
    SELECT COUNT(*) INTO _dev_count
    FROM public.signup_attempts
    WHERE device_id = _device_id AND created_at > now() - interval '24 hours';
    IF _dev_count >= 3 THEN
      RAISE EXCEPTION 'Muitas tentativas deste dispositivo nas últimas 24h.';
    END IF;
  END IF;

  INSERT INTO public.signup_attempts (user_id, ip, device_id, created_at)
  VALUES (_user_id, _ip, _device_id, now())
  ON CONFLICT DO NOTHING;

  -- REMOVIDO: check "Usuario ja possui cadastro de parceiro" que falhava
  -- para novos cadastros quando o trigger do signup já havia criado a loja.
  -- O código abaixo já trata loja existente (SELECT + UPDATE + upsert do plano).

  IF NOT _skip_otp_check AND _whatsapp IS NOT NULL THEN
    SELECT whatsapp_verified_at INTO _otp_ok
    FROM public.profiles
    WHERE user_id = _user_id;
    IF _otp_ok IS NULL OR _otp_ok < now() - interval '1 hour' THEN
      RAISE EXCEPTION 'WhatsApp não verificado. Confirme o código enviado antes de continuar.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Resolução do plano ANTES de escrever a loja: `stores` usa outro
  -- vocabulário de plan_type ('essencial' = o plano de chave 'fixed').
  IF _selected_plan_normalized = 'fixed' THEN
    _plan_type := 'fixed'::public.store_plan_type;
    _store_plan_type := 'essencial';
    _monthly_fee := 0.00;
    _commission_rate := 0.00;
    _pdv_rate := 0.00;
  ELSE
    _plan_type := 'pdv_only'::public.store_plan_type;
    _store_plan_type := 'pdv_only';
    _monthly_fee := 120.00;
    _commission_rate := 0.00;
    _pdv_rate := 0.00;
  END IF;

  -- F1 do E2E (18/12/2026): documento que ja tem loja em OUTRA conta
  -- (stores.cnpj_cpf, indice unico parcial stores_cnpj_cpf_unique_idx)
  -- era recusado pelo indice com erro cru do Postgres (23505) na tela.
  -- A regra nao muda (um documento, uma loja); muda a mensagem: recusa
  -- clara em portugues, sem nome de indice/constraint e sem dado da
  -- outra conta. A comparacao e so digitos dos dois lados (loja antiga
  -- pode ter cnpj_cpf formatado) e a loja do proprio usuario fica fora
  -- (re-cadastro/atualizacao da propria loja segue permitido). Quem so
  -- usou trial e nao tem loja com o documento continua cadastrando sem
  -- trial, pela trava anti-abuso abaixo.
  IF _document_digits <> '' AND EXISTS (
    SELECT 1
    FROM public.stores s
    WHERE s.owner_id IS DISTINCT FROM _user_id
      AND regexp_replace(coalesce(s.cnpj_cpf, ''), '\D', '', 'g') = _document_digits
  ) THEN
    RAISE EXCEPTION 'Este CPF/CNPJ já está cadastrado em outra conta. Entre com a conta que já usa esse documento ou cadastre a loja com outro CPF/CNPJ.'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.profiles (user_id, full_name, role, document, avatar_url, whatsapp_number)
  VALUES (_user_id, _full_name, 'lojista', _document, _avatar_url, _whatsapp)
  ON CONFLICT (user_id) DO UPDATE SET
    full_name = EXCLUDED.full_name,
    role = 'lojista',
    document = EXCLUDED.document,
    avatar_url = COALESCE(EXCLUDED.avatar_url, public.profiles.avatar_url),
    whatsapp_number = COALESCE(EXCLUDED.whatsapp_number, public.profiles.whatsapp_number);

  -- O trigger ensure_lojista_has_store pode ter criado esta loja como fallback.
  SELECT id INTO _store_id
  FROM public.stores
  WHERE owner_id = _user_id
  ORDER BY created_at ASC
  LIMIT 1;

  IF _store_id IS NULL THEN
    INSERT INTO public.stores (name, category, owner_id, delivery_mode, is_visible, plan_type, commission_rate, cnpj_cpf)
    VALUES (
      _store_name,
      _store_category,
      _user_id,
      'own',
      CASE WHEN _selected_plan_normalized IN ('pdv_only', 'pdv', 'somente_pdv') THEN false ELSE true END,
      _store_plan_type,
      _commission_rate,
      NULLIF(_document_digits, '')
    )
    RETURNING id INTO _store_id;
  ELSE
    UPDATE public.stores
    SET name = COALESCE(NULLIF(trim(_store_name), ''), name),
        category = COALESCE(category, _store_category),
        delivery_mode = COALESCE(delivery_mode, 'own'),
        is_visible = CASE
          WHEN _selected_plan_normalized IN ('pdv_only', 'pdv', 'somente_pdv') THEN false
          ELSE COALESCE(is_visible, true)
        END,
        -- Reconcilia a loja criada pelo fallback (que nasceu com os DEFAULTs
        -- da coluna) com o plano/documento que o lojista de fato escolheu.
        plan_type = _store_plan_type,
        commission_rate = _commission_rate,
        cnpj_cpf = COALESCE(NULLIF(_document_digits, ''), cnpj_cpf)
    WHERE id = _store_id;
  END IF;

  -- Trial de 7 dias do Somente PDV (regra aprovada em 15/12/2026): so loja
  -- nova e so se o documento (CPF/CNPJ, so digitos) nunca teve trial em
  -- OUTRA loja. A loja deste cadastro fica fora da checagem porque o
  -- trigger de signup pode ja ter gravado o trial nela antes desta RPC;
  -- nesse caso o trial existente e mantido (sem estender). Se o documento
  -- ja usou trial antes, o trial que o trigger possa ter gravado nesta
  -- loja e anulado aqui (assina direto, R$ 120/mes). Loja existente com
  -- plano ja atribuido e sem trial nao ganha trial retroativo: so nasce
  -- trial novo quando ainda nao ha plano ou quando o plano e o fallback
  -- 'commission_only' criado pelo trigger ensure_lojista_has_store.
  -- Essencial ('fixed') nunca tem trial (ja e gratis ate o gatilho de GMV).
  SELECT sp.plan_type, sp.trial_ends_at
    INTO _existing_plan_type, _existing_trial_ends_at
  FROM public.store_plans sp
  WHERE sp.store_id = _store_id;

  IF _plan_type = 'pdv_only' AND _document_digits <> '' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.store_plans sp
      JOIN public.stores s ON s.id = sp.store_id
      LEFT JOIN public.profiles p ON p.user_id = s.owner_id
      WHERE sp.trial_ends_at IS NOT NULL
        AND s.id <> _store_id
        AND (
          regexp_replace(coalesce(s.cnpj_cpf, ''), '\D', '', 'g') = _document_digits
          OR regexp_replace(coalesce(p.document, ''), '\D', '', 'g') = _document_digits
        )
    ) INTO _document_used_trial_before;
  END IF;

  _trial_ends_at := CASE
    WHEN _plan_type <> 'pdv_only' THEN NULL
    WHEN _document_used_trial_before THEN NULL
    WHEN _existing_trial_ends_at IS NOT NULL THEN _existing_trial_ends_at
    WHEN _existing_plan_type IS NULL
      OR _existing_plan_type = 'commission_only'::public.store_plan_type
      THEN now() + interval '7 days'
    ELSE NULL
  END;

  INSERT INTO public.store_plans (
    store_id, plan_type, monthly_fee, commission_rate, is_active,
    trial_ends_at, next_billing_date, platform_delivery_split_override,
    pdv_enabled, pdv_commission_rate, pix_operational_fee_override,
    revenue_threshold, upgrade_monthly_fee, upgrade_trigger_months,
    months_above_threshold, upgraded_at, upgrade_notified_at,
    essencial_upgrade_scheduled_at, essencial_upgrade_notified_at
  )
  VALUES (
    _store_id,
    _plan_type,
    _monthly_fee,
    _commission_rate,
    true,
    _trial_ends_at,
    NULL, -- next_billing_date: só nasce no primeiro pagamento (liquidação)
    _split_override,
    true,
    _pdv_rate,
    CASE WHEN _plan_type = 'fixed' THEN _pix_fee ELSE NULL END,
    CASE WHEN _plan_type = 'fixed' THEN 5000.00 ELSE NULL END,
    CASE WHEN _plan_type = 'fixed' THEN 89.90 ELSE NULL END,
    CASE WHEN _plan_type = 'fixed' THEN 1 ELSE NULL END,
    0,
    NULL,
    NULL,
    NULL,
    NULL
  )
  ON CONFLICT (store_id) DO UPDATE SET
    plan_type = EXCLUDED.plan_type,
    monthly_fee = EXCLUDED.monthly_fee,
    commission_rate = EXCLUDED.commission_rate,
    is_active = true,
    trial_ends_at = EXCLUDED.trial_ends_at,
    next_billing_date = CASE
      WHEN public.store_plans.last_billed_at IS NULL THEN NULL
      ELSE public.store_plans.next_billing_date
    END,
    platform_delivery_split_override = EXCLUDED.platform_delivery_split_override,
    pdv_enabled = EXCLUDED.pdv_enabled,
    pdv_commission_rate = EXCLUDED.pdv_commission_rate,
    pix_operational_fee_override = EXCLUDED.pix_operational_fee_override,
    revenue_threshold = EXCLUDED.revenue_threshold,
    upgrade_monthly_fee = EXCLUDED.upgrade_monthly_fee,
    upgrade_trigger_months = EXCLUDED.upgrade_trigger_months,
    months_above_threshold = EXCLUDED.months_above_threshold,
    upgraded_at = EXCLUDED.upgraded_at,
    upgrade_notified_at = EXCLUDED.upgrade_notified_at,
    essencial_upgrade_scheduled_at = EXCLUDED.essencial_upgrade_scheduled_at,
    essencial_upgrade_notified_at = EXCLUDED.essencial_upgrade_notified_at,
    updated_at = now();

  RETURN _store_id;
EXCEPTION
  WHEN unique_violation THEN
    -- Corrida: outro cadastro gravou o mesmo documento entre a
    -- pre-checagem e o INSERT/UPDATE da loja. So o indice do documento
    -- vira a mensagem clara; qualquer outro 23505 sobe como esta.
    GET STACKED DIAGNOSTICS _constraint_name = CONSTRAINT_NAME;
    IF _constraint_name = 'stores_cnpj_cpf_unique_idx' THEN
      RAISE EXCEPTION 'Este CPF/CNPJ já está cadastrado em outra conta. Entre com a conta que já usa esse documento ou cadastre a loja com outro CPF/CNPJ.'
        USING ERRCODE = 'P0001';
    END IF;
    RAISE;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.register_as_lojista(text, text, text, public.store_category, text, text, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_as_lojista(text, text, text, public.store_category, text, text, text, text, text, boolean) TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.register_as_lojista(text, text, text, public.store_category, text, text, text, text, text, boolean) IS
  'Cadastro de lojista (plano, loja, trial de 7 dias do Somente PDV com anti-abuso por documento). Documento que ja tem loja em outra conta e recusado com mensagem clara (F1 do E2E 18/12/2026), sem erro cru do indice stores_cnpj_cpf_unique_idx. next_billing_date nasce NULL e so e gravado na liquidacao do primeiro pagamento (furo pos-trial 19/12/2026).';
