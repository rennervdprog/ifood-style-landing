-- Trial de 7 dias gratis do Somente PDV + anti-abuso por CPF/CNPJ.
-- DRAFT — NAO APLICAR sem a palavra do Renner e sem o banco voltar
-- (Supabase pausado desde 03/12/2026). Aplicar junto do lote da volta
-- do banco. Regras aprovadas em 15/12/2026: Somente PDV R$ 120/mes
-- fixos, sem taxa por venda; trial de 7 dias sem cartao, automatico no
-- cadastro de loja nova; o mesmo CPF/CNPJ nao ganha trial duas vezes;
-- loja existente nao ganha trial retroativo; Essencial nao tem trial
-- (ja e gratis ate o gatilho de GMV). A cobranca (monthly-billing) ja
-- respeita trial_ends_at (so cobra com trial nulo/vencido) e nao muda.
--
-- DIVERGENCIA com o desenho: o trial de 7 dias JA era gravado, sem
-- nenhuma trava anti-abuso, em todo cadastro Somente PDV desde pelo
-- menos a migration 20261006080000 (e seguiu igual em 20261017132000,
-- 20261031140000 e na redefinicao mais nova, 20261206164100_item22,
-- que e a base copiada aqui — inclusive o _pix_fee := 0). Ou seja: esta
-- migration nao cria o trial; ela coloca a trava de documento unico e
-- a RPC de pre-checagem do front. Lojas que ja nasceram com trial
-- ficam como estao (nenhum UPDATE retroativo nesta migration).
--
-- Documento: a loja grava stores.cnpj_cpf so com digitos desde a
-- 20261031140000, mas lojas anteriores a ela (e as criadas so pelo
-- trigger de signup) podem estar com cnpj_cpf NULL — o documento delas
-- vive em profiles.document, gravado como o front mandou (pode vir
-- formatado). Por isso a checagem compara os DOIS campos, normalizando
-- para so digitos dos dois lados. (Obs.: stores.cnpj_cpf e
-- stores.plan_type nao aparecem em src/integrations/supabase/types.ts;
-- o types esta atrasado em relacao ao banco — conferir na volta.)
--
-- SEGUNDO CAMINHO que grava trial: o trigger handle_new_user (fonte
-- fora das migrations, em scripts/fix-signup-plan-external.sql, ja
-- desatualizada: mensalidade 69 e pix 1.99) tambem grava
-- trial_ends_at = now() + 7 dias no signup Somente PDV, sem trava. No
-- fluxo normal de cadastro a RPC register_as_lojista roda logo depois
-- e, com esta migration, anula esse trial quando o documento ja usou
-- trial antes. Se o cadastro for abandonado depois do signup e a RPC
-- nunca rodar, o trial do trigger permanece — pendencia para a volta
-- do banco: conferir o corpo VIVO do handle_new_user e aplicar a
-- mesma trava la (nao redefinimos o trigger a partir do script velho
-- para nao regredir mensalidade/taxa, mesmo criterio do item 22).

-- ---------------------------------------------------------------------------
-- 1. document_used_trial — pre-checagem anti-abuso para o front
-- ---------------------------------------------------------------------------
-- Retorna true se o documento (formatado ou so digitos) ja teve trial
-- em alguma loja. So expoe o booleano; nenhum dado da loja/dono sai.
-- O front pode ir ao ar antes desta migration: sem a RPC, a checagem
-- falha aberta e quem decide de verdade e a trava na RPC de cadastro.
CREATE OR REPLACE FUNCTION public.document_used_trial(p_document text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN regexp_replace(coalesce(p_document, ''), '\D', '', 'g') = '' THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.store_plans sp
      JOIN public.stores s ON s.id = sp.store_id
      LEFT JOIN public.profiles p ON p.user_id = s.owner_id
      WHERE sp.trial_ends_at IS NOT NULL
        AND (
          regexp_replace(coalesce(s.cnpj_cpf, ''), '\D', '', 'g')
            = regexp_replace(coalesce(p_document, ''), '\D', '', 'g')
          OR regexp_replace(coalesce(p.document, ''), '\D', '', 'g')
            = regexp_replace(coalesce(p_document, ''), '\D', '', 'g')
        )
    )
  END;
$function$;

REVOKE ALL ON FUNCTION public.document_used_trial(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.document_used_trial(text) TO anon, authenticated;

COMMENT ON FUNCTION public.document_used_trial(text) IS
  'Anti-abuso do trial de 7 dias do Somente PDV: true se o CPF/CNPJ (formatado ou so digitos) ja teve trial_ends_at em alguma loja (stores.cnpj_cpf ou profiles.document do dono). So retorna o booleano.';

-- ---------------------------------------------------------------------------
-- 2. register_as_lojista — mesma funcao da 20261206164100 (item 22),
--    com a trava anti-abuso na atribuicao do trial. Todo o resto
--    (plano, mensalidade R$ 120, reconciliacao de stores, antifraude
--    de IP/dispositivo, OTP) e copia fiel da definicao mais nova.
-- ---------------------------------------------------------------------------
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
    trial_ends_at, platform_delivery_split_override,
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
END;
$function$;
