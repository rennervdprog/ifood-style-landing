-- Item 22 (PDV) — zera o default da taxa PIX em plano `fixed` novo.
-- DRAFT — NAO APLICAR sem a palavra do Renner e sem o banco voltar
-- (Supabase pausado desde 03/12/2026). Esta migration SO existe no PR.
--
-- A taxa PIX de R$ 1,99 por pedido morreu (decisao Renner 06/12/2026):
-- o repasse semanal nao a deduz mais (trabalhador 22C) e nenhum plano
-- novo pode nascer com ela. O default vivia em `register_as_lojista`:
-- a variavel `_pix_fee` (1.99) era gravada em
-- `store_plans.pix_operational_fee_override` para todo plano `fixed`
-- novo — primeiro na migration 20261017132000_pdv_only_120_reais.sql
-- (:37, :156) e depois na redefinicao 20261031140000 (a versao vigente,
-- que tambem reconcilia `stores` com plano/CNPJ — mantida intacta aqui).
--
-- Por que migration NOVA e nao editar a 20261017132000 (nem a 20261031140000):
-- as duas ja foram aplicadas ao banco; migration aplicada nunca se
-- reescreve. Esta migration redefine a funcao com a UNICA mudanca
-- semantica `_pix_fee := 0` (o resto e copia fiel da 20261031140000).
--
-- O que esta migration NAO faz:
--   * Nao altera os `pix_operational_fee_override = 1.99` ja existentes
--     (9 lojas): eles ficam inertes apos o fix do calculo (22C) e nao
--     sao tocados aqui.
--   * Nao toca no trigger `handle_new_user()` (scripts/
--     fix-signup-plan-external.sql:101), que tambem insere 1.99 no
--     cadastro — a fonte dele nao esta versionada em migrations e o
--     corpo vivo no banco nao pode ser conferido com ele pausado.
--     Pendencia: quando o banco voltar, conferir o corpo vivo do
--     trigger e zerar o 1.99 la tambem (a RPC abaixo ja sobrescreve
--     o valor do trigger com 0 no fluxo normal de cadastro).
--   * Nao atualiza o teste Deno supabase/functions/_tests/
--     register-lojista-plans.test.ts (SPECS ainda esperam 1.99) nem
--     `DEFAULT_PIX_FEE` em src/lib/vipDetection.ts (dominio do 22C).
--     Ambos precisam acompanhar quando esta migration for aplicada.

-- Cadastro de lojista: o plano selecionado tem que nascer na LOJA, não só no store_plans.
--
-- Bug (Cantinho Do Tempero, 31/10/2026): a loja é criada primeiro pelo trigger
-- de fallback ensure_lojista_has_store, com INSERT mínimo (owner_id, name,
-- slug, status). Todas as demais colunas de `stores` nascem do DEFAULT da
-- coluna — plan_type='essencial' (coincidência), commission_rate=6 (legado do
-- plano commission_only extinto) — e a RPC register_as_lojista, que é quem
-- conhece o plano escolhido, NUNCA reconciliava `stores`: ela só acertava o
-- store_plans. Resultado: stores.commission_rate=6 contra o 0 do plano
-- escolhido, stores.cnpj_cpf NULL apesar de o formulário coletar o documento
-- (ele só chegava em profiles.document), e stores.plan_type certo apenas por
-- acidente do default (no caminho pdv_only o front precisava de um patch
-- posterior para corrigir).
--
-- Correção: register_as_lojista passa a gravar em `stores`, nos dois ramos
-- (INSERT próprio e UPDATE da loja criada pelo fallback):
--   plan_type       := 'essencial' (fixed) | 'pdv_only' — vocabulário de stores
--   commission_rate := a comissão do plano escolhido (0 nos planos atuais)
--   cnpj_cpf        := o documento do cadastro (só dígitos)
-- Nada muda em store_plans, nas validações antifraude/OTP nem nas assinaturas.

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
    CASE WHEN _plan_type = 'pdv_only' THEN now() + interval '7 days' ELSE NULL END,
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
