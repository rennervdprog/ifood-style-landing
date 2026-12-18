-- F1 do E2E (18/12/2026): 2o cadastro de lojista com o mesmo CPF/CNPJ
-- mostrava erro cru de banco em vez de mensagem clara.
--
-- Causa exata: indice unico parcial stores_cnpj_cpf_unique_idx em
-- stores.cnpj_cpf (WHERE cnpj_cpf IS NOT NULL). No 2o cadastro, o
-- INSERT da loja nova (ou o UPDATE da loja fallback do trigger) grava
-- cnpj_cpf so com digitos e o indice recusa com 23505
-- (duplicate key value violates unique constraint
-- "stores_cnpj_cpf_unique_idx"), que subia cru ate a tela
-- (PartnerOnboarding exibia err.message; CadastroLojista repetia a RPC
-- 3x e caia numa mensagem generica de plano).
--
-- Correcao no servidor: register_as_lojista (mesma definicao viva da
-- 20261215130000, anti-abuso do trial intacto) ganha (a) pre-checagem
-- do documento em loja de outra conta antes de escrever profile/loja e
-- (b) handler de unique_violation que traduz SO esse indice. Os dois
-- levantam a mesma mensagem clara em portugues (P0001), sem nome de
-- indice/constraint e sem revelar dado da outra conta (sem nome de
-- loja, e-mail ou dono). A regra de negocio NAO muda: um documento
-- continua tendo uma loja so; documento que apenas usou trial (sem
-- loja com o documento) continua cadastrando sem trial. Permitir 2a
-- loja com o mesmo documento seria outra decisao (remover o indice),
-- fora desta correcao.
--
-- Front (mesmo PR): src/lib/lojistaSignupError.ts mapeia esta mensagem
-- e tambem o 23505 legado do indice (deploy do front antes desta
-- migration, ou corrida), para a mesma mensagem; o resto cai em
-- mensagem generica, sem vazar erro de banco/transporte.
--
-- Permissoes (F8): a funcao e de fluxo publico de cadastro e o F8
-- (20261218120000) manteve anon de proposito nela — anon continua.
-- CREATE OR REPLACE preserva a ACL; abaixo so se remove o EXECUTE
-- herdado de PUBLIC e se reafirma anon/authenticated/service_role.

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
  'Cadastro de lojista (plano, loja, trial de 7 dias do Somente PDV com anti-abuso por documento). Documento que ja tem loja em outra conta e recusado com mensagem clara (F1 do E2E 18/12/2026), sem erro cru do indice stores_cnpj_cpf_unique_idx.';
