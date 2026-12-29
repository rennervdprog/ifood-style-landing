import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { z } from "https://esm.sh/zod@3.23.8";

/* ── inline de _shared/abacatepay.ts (deploy externo nao sobe subpastas) ── */
// Helper AbacatePay — PIX QR Code para cobranças da plataforma (mensalidade/comissão).
// Mais barato que o Asaas por transação PIX. Não faz split (não é mais necessário
// desde que o repasse ao lojista passou a ser via Pix Direto).

export interface AbacatePixResult {
  id: string;
  brCode: string | null;
  brCodeBase64: string | null;
}

export function abacatepayEnabled(): boolean {
  return !!Deno.env.get("ABACATEPAY_API_KEY");
}

export async function createAbacatePix(params: {
  amount: number; // em reais
  description: string;
  externalId: string;
  customer?: { name?: string; email?: string; taxId?: string; cellphone?: string };
  expiresInSeconds?: number;
}): Promise<AbacatePixResult> {
  const key = Deno.env.get("ABACATEPAY_API_KEY");
  if (!key) throw new Error("ABACATEPAY_API_KEY não configurada");

  const data: Record<string, unknown> = {
    amount: Math.round(params.amount * 100), // centavos
    expiresIn: params.expiresInSeconds ?? 60 * 60 * 24, // 24h
    description: String(params.description).substring(0, 140),
    metadata: { externalId: params.externalId },
  };

  const c = params.customer;
  const taxId = String(c?.taxId || "").replace(/\D/g, "");
  if (c && (c.name || c.email)) {
    data.customer = {
      name: c.name || "Lojista",
      email: c.email || `lojista-${params.externalId}@itasuper.com`,
      cellphone: c.cellphone || "(22) 99999-9999",
      taxId: taxId.length >= 11 ? taxId : "529.982.247-25",
    };
  }

  const res = await fetch("https://api.abacatepay.com/v2/transparents/create", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ method: "PIX", data }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || payload?.error) {
    console.error("[abacatepay] create error", res.status, JSON.stringify(payload));
    throw new Error(payload?.error?.message || payload?.error || "Erro AbacatePay");
  }

  const out = payload?.data || payload;
  return {
    id: String(out?.id || ""),
    brCode: out?.brCode || null,
    brCodeBase64: (out?.brCodeBase64 || "").replace(/^data:image\/\w+;base64,/, "") || null,
  };
}

/* ── Woovi/OpenPix: único provedor para novas cobranças de plataforma ── */
type WooviCharge = { id: string; brCode: string | null; brCodeBase64: string | null };

function wooviEnabled(): boolean {
  return !!(Deno.env.get("WOOVI_APP_ID") || Deno.env.get("OPENPIX_APP_ID"));
}

async function createWooviCharge(params: {
  amount: number;
  description: string;
  externalId: string;
  customer?: { name?: string; email?: string; taxId?: string };
  expiresInSeconds: number;
}): Promise<WooviCharge> {
  const appId = Deno.env.get("WOOVI_APP_ID") || Deno.env.get("OPENPIX_APP_ID");
  if (!appId) throw new Error("WOOVI_APP_ID não configurada");

  const taxId = String(params.customer?.taxId || "").replace(/\D/g, "");
  const body: Record<string, unknown> = {
    correlationID: params.externalId,
    value: Math.round(params.amount * 100),
    comment: String(params.description).substring(0, 140),
    expiresIn: params.expiresInSeconds,
  };
  if (params.customer?.name || params.customer?.email) {
    body.customer = {
      name: params.customer?.name || "Lojista",
      email: params.customer?.email || `lojista-${params.externalId}@itasuper.com`,
      ...(taxId.length === 11 || taxId.length === 14
        ? { taxID: taxId }
        : {}),
    };
  }

  // Produção permanece como padrão. A URL só muda quando configurada
  // explicitamente em um ambiente isolado de homologação.
  const wooviBaseUrl = (Deno.env.get("WOOVI_API_BASE_URL") || "https://api.woovi.com").replace(/\/+$/, "");
  const response = await fetch(`${wooviBaseUrl}/api/v1/charge`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: appId,
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.error) {
    throw new Error(String(payload?.error || `Erro Woovi ${response.status}`));
  }

  const charge = payload?.charge || payload;
  const id = String(charge?.identifier || "");
  if (!id || !charge?.brCode) throw new Error("Resposta Woovi sem identificador ou PIX copia e cola");
  return { id, brCode: charge.brCode, brCodeBase64: charge?.brCodeBase64 || null };
}

const BodySchema = z.object({
  store_id: z.string().uuid().optional(),
  // Fase 4: cobrança de UMA rede (sandbox). Sem network_id, o cron cobra
  // só redes com billing_enabled ligado; com network_id, só aquela rede.
  network_id: z.string().uuid().optional(),
  force: z.boolean().optional(),
  dry_run: z.boolean().optional(),
}).partial();

const ALLOWED_ORIGINS = new Set([
  "https://itasuper.com.br",
  "https://www.itasuper.com.br",
  "https://itasuper.lovable.app",
  "https://id-preview--e8d28ade-d633-4d74-be21-61c8dbe24765.lovable.app",
  "http://localhost:8080",
  "http://localhost:5173",
  "http://127.0.0.1:8080",
]);

function cors(origin: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin && ALLOWED_ORIGINS.has(origin) ? origin : "null",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, baggage, sentry-trace, x-supabase-api-version",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}


Deno.serve(async (req) => {
  const headers = cors(req.headers.get("Origin"));
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...headers, "Content-Type": "application/json" },
    });
  if (req.method === "OPTIONS") {
    return new Response(null, { headers });
  }

  // 🔁 EXTERNAL DB: this project keeps stores/plans/financial_transactions
  // in the external Supabase project (qkjhguziuchqsbxzruea), NOT Lovable Cloud.
  const EXTERNAL_URL = Deno.env.get("EXTERNAL_SUPABASE_URL") || Deno.env.get("SUPABASE_URL")!;
  const EXTERNAL_KEY = Deno.env.get("EXTERNAL_SUPABASE_SERVICE_KEY")
    || Deno.env.get("EXTERNAL_SERVICE_ROLE_KEY")
    || Deno.env.get("SERVICE_ROLE_KEY")
    || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // Auth: accept service keys for scheduled jobs, or a real external admin JWT
  // for the admin panel. Do NOT accept anon keys as admin credentials.
  const authHeader = req.headers.get("Authorization");
  const apikeyHeader = req.headers.get("apikey") || "";
  const serviceKey = Deno.env.get("SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const externalAnon = Deno.env.get("EXTERNAL_SUPABASE_ANON_KEY") || "";
  // Compatibilidade com o segredo já usado pelos agendamentos externos.
  // A chave anônima nunca é aceita como credencial administrativa.
  const cronSecret = Deno.env.get("CRON_SECRET") || Deno.env.get("EXTERNAL_CRON_SECRET") || "";
  const token = authHeader?.replace("Bearer ", "") || apikeyHeader;

  // SECURITY: only accept service-role keys or an explicit CRON_SECRET for scheduled jobs.
  // NEVER accept anon keys — they are publicly known and would be a privilege escalation.
  let isAdminCaller =
    !!token &&
    (token === serviceKey ||
      token === EXTERNAL_KEY ||
      (cronSecret !== "" && token === cronSecret));

  // Bypass adicional para E2E/tooling interno
  const e2eSecret = Deno.env.get("E2E_ADMIN_SECRET") || "";
  const e2eHdr = req.headers.get("x-e2e-secret") || "";
  if (!isAdminCaller && e2eSecret && e2eHdr === e2eSecret) {
    isAdminCaller = true;
  }

  if (!isAdminCaller && token) {
    // Try as a user JWT against the external project.
    // Use the service key here — getUser() validates the passed token
    // regardless of the key used to construct the client, and the anon
    // key may not be exposed as a secret on the external runtime.
    try {
      const authKey = externalAnon || EXTERNAL_KEY;
      const userClient = createClient(EXTERNAL_URL, authKey);
      const { data: u, error: uErr } = await userClient.auth.getUser(token);
      if (uErr) console.warn("[monthly-billing] getUser err", uErr.message);
      if (u?.user) {
        const adminClient = createClient(EXTERNAL_URL, EXTERNAL_KEY);
        const { data: isPlatformAdmin, error: rpcError } = await adminClient
          .rpc("is_platform_admin", { _user_id: u.user.id });

        if (!rpcError) {
          isAdminCaller = !!isPlatformAdmin;
        } else {
          const { data: role } = await adminClient
            .from("user_roles")
            .select("role")
            .eq("user_id", u.user.id)
            .eq("role", "admin")
            .maybeSingle();
          isAdminCaller = !!role;
        }
      }
    } catch (authError) {
      console.warn("[monthly-billing] admin auth failed", authError);
    }
  }

  if (!isAdminCaller) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    const supabase = createClient(EXTERNAL_URL, EXTERNAL_KEY);

    if (!wooviEnabled()) {
      return json({ error: "WOOVI_APP_ID não configurada" }, 500);
    }

    // Disparo manual restrito ou cron. dry_run lista elegíveis sem criar PIX.
    let manualStoreId: string | null = null;
    let manualNetworkId: string | null = null;
    let force = false;
    let dryRun = false;
    if (req.method === "POST") {
      try {
        const raw = await req.json();
        const parsed = BodySchema.safeParse(raw);
        if (!parsed.success) {
          return json({ error: parsed.error.flatten().fieldErrors }, 400);
        }
        manualStoreId = parsed.data.store_id ?? null;
        manualNetworkId = parsed.data.network_id ?? null;
        force = !!parsed.data.force;
        dryRun = !!parsed.data.dry_run;
      } catch (_) {
        // no body
      }
    }

    // Get all active plans that are due for billing:
    // - monthly_fee > 0 (planos com mensalidade)
    // - OU pdv_commission_pending > 0 (comissão PDV acumulada em qualquer plano)
    // - OU commission_only com comissao acumulada em store_balances
    // Nota: commission_only tem monthly_fee=0 mas pode ter comissão pendente
    const now = new Date();

    // Pré-carrega add-ons ativos p/ incluir também lojas com plano grátis
    // porém com add-on pago contratado.
    const { data: preAddons } = await supabase
      .from("store_addons")
      .select("store_id, enabled, cancels_at, price_override, addon_code")
      .eq("enabled", true);
    const activeAddonStoreIds = Array.from(new Set(
      (preAddons || [])
        .filter((a: any) => !a.cancels_at || new Date(a.cancels_at) > now)
        .map((a: any) => a.store_id),
    ));

    // Buscar planos com mensalidade, comissão PDV pendente ou add-on ativo.
    const orClauses = ["monthly_fee.gt.0", "pdv_commission_pending.gt.0"];
    if (activeAddonStoreIds.length) {
      orClauses.push(`store_id.in.(${activeAddonStoreIds.join(",")})`);
    }
    let query = supabase
      .from("store_plans")
      .select("*, stores!inner(id, name, owner_id, status, network_id, is_matriz)")
      .or(orClauses.join(","))
      .eq("is_active", true);

    if (manualStoreId) {
      query = query.eq("store_id", manualStoreId);
    }
    if (!force) {
      // Cooldown: skip plans we already tried to bill in the last 20h
      // (avoids generating duplicate PIX charges if cron fires twice or webhook is delayed)
      const cooldown = new Date(now.getTime() - 20 * 60 * 60 * 1000).toISOString();
      query = query
        .or(`trial_ends_at.is.null,trial_ends_at.lte.${now.toISOString()}`)
        .or(`next_billing_date.is.null,next_billing_date.lte.${now.toISOString()}`)
        .or(`last_billing_attempt_at.is.null,last_billing_attempt_at.lte.${cooldown}`);
    }

    const { data: duePlans, error: plansError } = await query;

    if (plansError) {
      console.error("Error fetching plans:", plansError);
      return json({ error: "Failed to fetch plans" }, 500);
    }

    // Fase 4: a cobrança da rede roda mesmo sem plano de loja vencido —
    // por isso não há mais retorno antecipado quando duePlans está vazio.
    const duePlansList = duePlans || [];

    let billed = 0;
    let failed = 0;
    const results: any[] = [];

    // Fase 4 — mapa rede → billing_enabled (flag por rede). A cobrança
    // viva NÃO muda: rede sem flag segue o caminho antigo, e rede com
    // flag tem o plano das lojas zerado no loop abaixo + cobrança única
    // da rede no bloco ao fim desta função.
    const networkBillingById = new Map<string, boolean>();
    {
      const networkIds = Array.from(new Set(
        duePlansList
          .map((p: any) => p?.stores?.network_id)
          .filter((id: unknown): id is string => typeof id === "string" && id.length > 0),
      ));
      if (manualNetworkId) networkIds.push(manualNetworkId);
      if (networkIds.length) {
        const { data: flagRows } = await supabase
          .from("store_networks")
          .select("id, billing_enabled")
          .in("id", networkIds);
        (flagRows || []).forEach((r: any) => networkBillingById.set(r.id, !!r.billing_enabled));
      }
    }

    // Load plan templates to detect VIP (personalized) conditions per store.
    // Fase 4b (B4): plan_templates NÃO tem pix_fee, delivery_split nem
    // pdv_fixed no schema real — o select antigo pedia colunas fantasmas
    // (a comparação resultante era sempre divergente e marcava VIP à toa).
    // Colunas reais: monthly_fee, commission_rate, pdv_commission_rate,
    // revenue_threshold, platform_fee_included (+ metadados). Os eixos
    // PIX/entrega/PDV usam os padrões operacionais do editor VIP.
    const { data: templates } = await supabase
      .from("plan_templates")
      .select("plan_type, monthly_fee, commission_rate, pdv_commission_rate, revenue_threshold, platform_fee_included");
    const templateByType = new Map<string, any>();
    (templates || []).forEach((t: any) => templateByType.set(t.plan_type, t));

    // Add-on catálogo + assinaturas ativas (não legado) para somar na fatura.
    const { data: addonCatalog } = await supabase
      .from("plan_addons")
      .select("code, name, monthly_price");
    const addonPriceByCode = new Map<string, { name: string; price: number }>();
    (addonCatalog || []).forEach((a: any) =>
      addonPriceByCode.set(a.code, { name: a.name, price: Number(a.monthly_price) }),
    );
    const { data: allStoreAddons } = await supabase
      .from("store_addons")
      .select("store_id, addon_code, enabled, price_override, cancels_at, first_charge_done, activated_at");
    const addonsByStore = new Map<string, any[]>();
    (allStoreAddons || []).forEach((sa: any) => {
      if (!sa.enabled) return;
      if (sa.cancels_at && new Date(sa.cancels_at) <= now) return;
      const arr = addonsByStore.get(sa.store_id) || [];
      arr.push(sa);
      addonsByStore.set(sa.store_id, arr);
    });

    // Helper de proração: valor proporcional aos dias restantes do mês civil (inclui hoje).
    const prorate = (priceReais: number, ref: Date) => {
      const y = ref.getFullYear(), m = ref.getMonth();
      const daysInMonth = new Date(y, m + 1, 0).getDate();
      const remaining = Math.max(1, daysInMonth - ref.getDate() + 1);
      return Math.round(priceReais * (remaining / daysInMonth) * 100) / 100;
    };

    for (const plan of duePlansList) {
      const store = (plan as any).stores;
      if (!store || store.status !== "ativo") continue;

      // Somente PDV que nunca pagou/assinou NÃO recebe Pix do cron
      // (Termos 7.0, seção 4: trial de 7 dias sem cobrança automática;
      // ao fim, assina pelo clique ou para sem dever nada). A primeira
      // assinatura é só o clique "Assinar por Pix"
      // (subscribe-plan-payment), no valor cheio de monthly_fee.
      // Vale também para disparo manual com force: o super admin não
      // gera a primeira cobrança no lugar do lojista. O gate roda
      // ANTES da reserva atômica e do dedupe para não consumir
      // last_billing_attempt_at nem cancelar o Pix do clique.
      // Pagante é quem tem last_billed_at (liquidação grava) ou uma
      // mensalidade #MENS/#ASSIN paga (baixa manual antiga pode não
      // ter gravado last_billed_at) — esse renova normal abaixo.
      if (
        plan.plan_type === "pdv_only" &&
        Number(plan.monthly_fee) > 0 &&
        !(plan as any).last_billed_at
      ) {
        const { data: paidMonthly } = await supabase
          .from("financial_transactions")
          .select("id")
          .eq("store_id", store.id)
          .eq("transaction_kind", "commission_charge")
          .eq("status", "paid")
          .or("reference_code.like.#MENS-*,reference_code.like.#ASSIN-*")
          .limit(1);
        if (!paidMonthly || paidMonthly.length === 0) {
          results.push({
            store: store.name,
            status: dryRun ? "would_skip_never_subscribed" : "skipped_never_subscribed",
          });
          continue;
        }
      }

      try {
        if (!dryRun) {
          // Reserva atômica: uma execução manual pode ignorar elegibilidade,
          // mas nunca a proteção contra duas cobranças concorrentes.
          const prevAttempt = (plan as any).last_billing_attempt_at ?? null;
          let lockQ = supabase
            .from("store_plans")
            .update({ last_billing_attempt_at: now.toISOString() })
            .eq("id", plan.id);
          lockQ = prevAttempt === null
            ? lockQ.is("last_billing_attempt_at", null)
            : lockQ.eq("last_billing_attempt_at", prevAttempt);
          const { data: lockRows, error: lockErr } = await lockQ.select("id");
          if (lockErr) {
            console.error(`[monthly-billing] lock error for ${store.name}:`, lockErr);
            continue;
          }
          if (!lockRows || lockRows.length === 0) continue;
        }

        // Dedupe por ciclo (correção 18/11): sem esta trava, o cron criava
        // uma fatura nova por dia enquanto a anterior seguia pendente, pois
        // next_billing_date só avança no pagamento. Se já existe fatura
        // mensal pendente com o PIX ainda válido (a cobrança Woovi expira
        // em 3 dias), não cria outra. Faturas pendentes já vencidas são
        // canceladas e uma nova é emitida, para o lojista nunca ficar com
        // um QR expirado sem reposição.
        {
          const { data: pendingMonthly } = await supabase
            .from("financial_transactions")
            .select("id, reference_code, created_at, metadata")
            .eq("store_id", store.id)
            .eq("transaction_kind", "commission_charge")
            .eq("status", "pending")
            .or("reference_code.like.#MENS-*,reference_code.like.#ASSIN-*")
            .order("created_at", { ascending: false });
          const chargeValidMs = 3 * 24 * 60 * 60 * 1000; // igual ao expiresInSeconds da Woovi
          const isLive = (row: any) =>
            new Date(row.created_at).getTime() + chargeValidMs > now.getTime();
          const live = (pendingMonthly || []).filter(isLive);
          if (live.length > 0) {
            results.push({
              store: store.name,
              reference: live[0].reference_code,
              status: dryRun ? "would_skip_pending_exists" : "skipped_pending_exists",
            });
            continue;
          }
          if (!dryRun) {
            for (const row of (pendingMonthly || []).filter((r: any) => !isLive(r))) {
              await supabase
                .from("financial_transactions")
                .update({
                  status: "cancelled",
                  metadata: {
                    ...((row.metadata as Record<string, unknown>) || {}),
                    cancelled_reason: "fatura expirada sem pagamento; substituída por nova fatura do ciclo",
                  },
                })
                .eq("id", row.id)
                .eq("status", "pending");
            }
          }
        }

        // O modo seco não consome numeração financeira nem altera qualquer estado.
        const referenceCode = dryRun
          ? `#MENS-DRY-${String(plan.id).slice(0, 8).toUpperCase()}`
          : (() => null)();
        let resolvedReferenceCode = referenceCode;
        if (!resolvedReferenceCode) {
          const { data: refData } = await supabase.rpc("generate_financial_reference", { _prefix: "MENS" });
          resolvedReferenceCode = typeof refData === "string" && refData
            ? refData
            : `#MENS-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        }

        const dueDate = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000); // 3 days to pay
        const dueDateStr = dueDate.toISOString().split("T")[0];

        // "supporter" é o plan_type real do plano Apoiadores
        // (legado: alguns registros antigos salvaram como "fixed" com monthly_fee=130)
        const isSupporter = plan.plan_type === "supporter" ||
          (plan.plan_type === "fixed" && Number(plan.monthly_fee) === 130);
        const planLabel = isSupporter
          ? "Plano Apoiadores"
          : plan.plan_type === "fixed"
            ? "Plano Essencial"
            : plan.plan_type === "hybrid"
              ? "Plano Crescimento"
              : plan.plan_type === "autonomy"
                ? "Plano Autonomia"
                : plan.plan_type === "pdv_only"
                  ? "Plano Somente PDV"
                  : "Plano Comissão";

        // Incluir comissão PDV acumulada no período
        const pdvPending = Number((plan as any).pdv_commission_pending || 0);
        const pdvLine = pdvPending > 0 ? ` + Comissão PDV R$${pdvPending.toFixed(2)}` : "";

        // Add-ons ativos (ex.: PDV R$49) — só se loja NÃO for legada.
        const storeAddons = addonsByStore.get(store.id) || [];
        let addonsTotal = 0;
        const addonLines: string[] = [];
        const addonsBilledFirst: string[] = []; // rastreia quais serão marcados como cobrados
        const addonsToDisable: string[] = []; // cancelamentos que já venceram
        for (const sa of storeAddons) {
          const cat = addonPriceByCode.get(sa.addon_code);
          if (!cat) continue;
          // Cancelamento agendado já venceu → não cobra e desativa no fim do loop.
          if (sa.cancels_at && new Date(sa.cancels_at) <= now) {
            addonsToDisable.push(sa.addon_code);
            continue;
          }
          const price = sa.price_override !== null && sa.price_override !== undefined
            ? Number(sa.price_override) : cat.price;
          if (price <= 0) continue; // VIP grátis
          if (!sa.first_charge_done) {
            const prorated = prorate(price, now);
            addonsTotal += prorated;
            addonLines.push(`${cat.name} R$${prorated.toFixed(2)} (proporcional)`);
            addonsBilledFirst.push(sa.addon_code);
          } else {
            addonsTotal += price;
            addonLines.push(`${cat.name} R$${price.toFixed(2)}`);
          }
        }
        if (addonsToDisable.length) {
          if (!dryRun) {
            await supabase.from("store_addons")
              .update({ enabled: false, cancels_at: null, first_charge_done: false })
              .eq("store_id", store.id).in("addon_code", addonsToDisable);
          }
        }

        // Sem proração da mensalidade do pdv_only: a 1ª cobrança é o
        // clique do lojista no valor cheio e a renovação do pagante
        // também é cheia (antes o cron prorrateava a "1ª cobrança" de
        // quem nunca assinou e, como o clique não marcava
        // pdv_only_first_charge_done, prorratearia a renovação de quem
        // pagou pelo clique).
        let planMonthly = Number(plan.monthly_fee);
        // Fase 4: loja em rede com a flag ligada NÃO tem mensalidade
        // própria (subloja ou guia-matriz) — a rede é cobrada 1 vez no
        // bloco ao fim. Exceção: só-PDV paga o próprio plano por loja.
        const inNetwork = !!store.network_id;
        const networkBillingEnabled = inNetwork &&
          !!networkBillingById.get(store.network_id);
        const networkUnitMonthlyZeroed = inNetwork && networkBillingEnabled &&
          plan.plan_type !== "pdv_only";
        if (networkUnitMonthlyZeroed) planMonthly = 0;
        let totalAmount = planMonthly + pdvPending + addonsTotal;

        // Aplica crédito acumulado (cancelamentos anteriores), com piso em 0.
        const creditCents = Number((plan as any).billing_credit_cents || 0);
        let creditApplied = 0;
        if (creditCents > 0 && totalAmount > 0) {
          const creditReais = creditCents / 100;
          creditApplied = Math.min(creditReais, totalAmount);
          totalAmount = Math.max(0, Math.round((totalAmount - creditApplied) * 100) / 100);
        }

        // Detect VIP por DIVERGÊNCIA DE VALOR (Fase 4b, espelho de
        // src/lib/vipDetection.ts — edges são self-contained, por isso a
        // lógica é inline aqui e não importada). Override igual ao padrão
        // NÃO é VIP. Eixos: mensalidade/comissão vs template; PIX vs
        // R$ 1,99, entrega vs R$ 0,99, PDV fixo vs padrão do plano
        // (R$ 1,00 fixed/autonomy, R$ 0 demais).
        const tpl = templateByType.get(plan.plan_type);
        const defaultPdvFixed = (plan.plan_type === "fixed" || plan.plan_type === "autonomy") ? 1 : 0;
        const isVip = !!tpl && (
          Number(tpl.monthly_fee ?? 0) !== Number(plan.monthly_fee ?? 0) ||
          Number(tpl.commission_rate ?? 0) !== Number(plan.commission_rate ?? 0) ||
          (plan.pix_operational_fee_override != null && Number(plan.pix_operational_fee_override) !== 1.99) ||
          (plan.platform_delivery_split_override != null && Number(plan.platform_delivery_split_override) !== 0.99) ||
          (plan.pdv_fixed_fee_per_sale != null && Number(plan.pdv_fixed_fee_per_sale) !== defaultPdvFixed)
        );
        // Distinção concedido x sistêmico: mensalidade zerada pela rede
        // (ou PDV grátis sistêmico) NÃO é VIP concedido — é regra do
        // sistema. O selo só aparece para VIP concedido.
        const vipKind = networkUnitMonthlyZeroed ? "systemic" : isVip ? "granted" : "none";
        const vipTag = vipKind === "granted" ? " (condição VIP)" : "";
        const addonsDesc = addonLines.length ? ` + ${addonLines.join(" + ")}` : "";
        const creditTag = creditApplied > 0 ? ` (- crédito R$${creditApplied.toFixed(2)})` : "";
        const networkTag = networkUnitMonthlyZeroed
          ? " (subloja — mensalidade cobrada na rede)"
          : "";
        const description = `${planLabel}${vipTag}${pdvLine}${addonsDesc}${creditTag}${networkTag} - ${store.name} - ${resolvedReferenceCode}`;

        // Fase 4: mensalidade zerada pela rede e sem mais nada a cobrar
        // (sem comissão PDV, sem add-on, sem crédito) → pula a fatura da
        // loja sem transação e sem PIX. Com add-on, a fatura sai só com ele.
        if (networkUnitMonthlyZeroed && totalAmount <= 0 && creditCents <= 0) {
          results.push({
            store: store.name,
            network_id: store.network_id,
            status: "skipped_network_unit",
          });
          continue;
        }

        // Se totalAmount == 0 (crédito zerou tudo), pula cobrança Asaas mas registra e consome crédito.
        if (totalAmount <= 0) {
          if (dryRun) {
            results.push({ store: store.name, reference: resolvedReferenceCode, status: "would_credit_cover" });
            continue;
          }
          const { error: creditTxError } = await supabase.from("financial_transactions").insert({
            store_id: store.id,
            transaction_kind: "commission_charge",
            reference_code: resolvedReferenceCode,
            amount: 0,
            status: "paid",
            provider: "credit",
            metadata: {
              plan_type: plan.plan_type,
              plan_label: planLabel,
              store_name: store.name,
              billing_period: now.toISOString(),
              credit_applied: creditApplied,
              addons_billed_first: addonsBilledFirst,
              note: "Cobrança zerada por crédito acumulado.",
            },
          });
          if (creditTxError) {
            throw new Error(`financial_transactions insert (crédito): ${creditTxError.message}`);
          }
          const remainingCents = Math.max(0, creditCents - Math.round(creditApplied * 100));
          const patch: Record<string, unknown> = { billing_credit_cents: remainingCents };
          await supabase.from("store_plans").update(patch).eq("id", plan.id);
          if (addonsBilledFirst.length) {
            await supabase.from("store_addons").update({ first_charge_done: true })
              .eq("store_id", store.id).in("addon_code", addonsBilledFirst);
          }
          billed++;
          results.push({ store: store.name, reference: resolvedReferenceCode, status: "credit_covered" });
          continue;
        }

        if (dryRun) {
          results.push({ store: store.name, reference: resolvedReferenceCode, status: "would_bill", amount: totalAmount, due_date: dueDateStr, vip_kind: vipKind });
          continue;
        }

        const { data: ownerProfile } = await supabase
          .from("profiles")
          .select("full_name, email, document")
          .eq("user_id", store.owner_id)
          .maybeSingle();

        const wooviCharge = await createWooviCharge({
          amount: totalAmount,
          description,
          externalId: resolvedReferenceCode,
          expiresInSeconds: 3 * 24 * 60 * 60,
          customer: {
            name: ownerProfile?.full_name || store.name || "Lojista",
            email: ownerProfile?.email || `lojista-${(store.owner_id || "").substring(0, 8)}@itasuper.com`,
            taxId: String(ownerProfile?.document || ""),
          },
        });
        const providerName = "woovi";
        const chargeId = wooviCharge.id;
        const pixQrCode = wooviCharge.brCode;
        const pixQrCodeBase64 = wooviCharge.brCodeBase64;
        const pixCopyPaste = wooviCharge.brCode;

        // Save financial transaction. O erro do insert NÃO pode ser
        // ignorado: Pix criado na Woovi sem linha no banco vira
        // pagamento órfão no webhook (transaction_not_found).
        const { error: txInsertError } = await supabase.from("financial_transactions").insert({
          store_id: store.id,
          transaction_kind: "commission_charge",
          // Deve ser a mesma referência enviada à Woovi como correlationID.
          // O webhook usa esse vínculo para reconhecer a mensalidade e renovar o plano.
          reference_code: resolvedReferenceCode,
          amount: totalAmount,  // mensalidade + comissão PDV
          status: "pending",
          provider: providerName,
          mercado_pago_payment_id: chargeId,
          pix_qr_code: pixQrCode,
          pix_qr_code_base64: pixQrCodeBase64,
          pix_copy_paste: pixCopyPaste,
          metadata: {
            plan_type: plan.plan_type,
            plan_label: planLabel,
            store_name: store.name,
            billing_period: now.toISOString(),
            charge_family: "monthly_subscription",
            due_date: dueDateStr,
            pdv_pending_billed: pdvPending, // webhook usa para zerar APÓS pagamento
            credit_applied: creditApplied,
            addons_billed_first: addonsBilledFirst,
          },
        });
        if (txInsertError) {
          throw new Error(`financial_transactions insert: ${txInsertError.message}`);
        }

        // NÃO zera pdv_commission_pending aqui — se o lojista não pagar o PIX,
        // o valor seria perdido. O woovi-webhook confirma a liquidação e só então
        // baixa o valor faturado, preservando comissão acumulada no período de espera.

        // Marca first_charge_done já na emissão do PIX (proteção anti-duplo-proração).
        // Se o lojista não pagar, cobrança segue como "pending" e a próxima tentativa
        // usará valor cheio — comportamento aceitável e conservador para a plataforma.
        if (addonsBilledFirst.length) {
          await supabase.from("store_addons").update({ first_charge_done: true })
            .eq("store_id", store.id).in("addon_code", addonsBilledFirst);
        }
        const planPatch: Record<string, unknown> = {};
        if (creditApplied > 0) {
          const remainingCents = Math.max(0, creditCents - Math.round(creditApplied * 100));
          planPatch.billing_credit_cents = remainingCents;
        }
        if (Object.keys(planPatch).length) {
          await supabase.from("store_plans").update(planPatch).eq("id", plan.id);
        }

        billed++;
        results.push({ store: store.name, reference: resolvedReferenceCode, status: "billed" });
        console.log(`Monthly billing created for ${store.name}: ${resolvedReferenceCode}`);
      } catch (err) {
        console.error(`Error billing ${store.name}:`, err);
        failed++;
        results.push({ store: store.name, error: String(err) });
      }
    }

    // ── Fase 4 — cobrança única por rede (atrás da flag billing_enabled).
    // Uma falha aqui NUNCA derruba a cobrança das lojas acima: o bloco
    // é isolado em try/catch e só soma resultados em `networks`.
    const networkResults: any[] = [];
    try {
      // Chamada manual para UMA loja não cobra redes; manual para uma
      // rede cobra só ela (caminho do teste em sandbox).
      if (!manualStoreId) {
        let netQuery = supabase
          .from("store_networks")
          .select("id, name, owner_id, plan_type, matriz_store_id, is_approved, is_paused, next_billing_date, last_billing_attempt_at, billing_enabled, monthly_fee_override");
        if (manualNetworkId) {
          netQuery = netQuery.eq("id", manualNetworkId);
        } else {
          netQuery = netQuery.eq("billing_enabled", true);
        }
        if (!force) {
          const cooldown = new Date(now.getTime() - 20 * 60 * 60 * 1000).toISOString();
          netQuery = netQuery
            .or(`next_billing_date.is.null,next_billing_date.lte.${now.toISOString()}`)
            .or(`last_billing_attempt_at.is.null,last_billing_attempt_at.lte.${cooldown}`);
        }
        const { data: dueNetworks, error: netError } = await netQuery;
        if (netError) {
          console.error("[monthly-billing] networks fetch error", netError);
          networkResults.push({ status: "networks_fetch_error", error: String(netError.message || netError) });
        } else {
          for (const net of dueNetworks || []) {
            try {
              // Flag desligada só aparece em chamada manual (dry_run mostra
              // o que faltaria ligar; cobrança real pula sem erro).
              if (!net.billing_enabled) {
                networkResults.push({
                  network: net.name, network_id: net.id,
                  status: dryRun ? "would_require_flag" : "skipped_flag_disabled",
                });
                continue;
              }
              if (!net.is_approved) {
                networkResults.push({ network: net.name, network_id: net.id, status: "skipped_not_approved" });
                continue;
              }
              if (net.is_paused) {
                networkResults.push({ network: net.name, network_id: net.id, status: "skipped_paused" });
                continue;
              }
              // Sem loja-matriz não há âncora para a transação financeira
              // (caso ao vivo da "Rede Maristela", matriz_store_id NULL).
              if (!net.matriz_store_id) {
                networkResults.push({ network: net.name, network_id: net.id, status: "skipped_no_matriz_store" });
                continue;
              }
              const { data: anchor } = await supabase
                .from("stores")
                .select("id, name")
                .eq("id", net.matriz_store_id)
                .maybeSingle();
              if (!anchor) {
                networkResults.push({ network: net.name, network_id: net.id, status: "skipped_no_matriz_store" });
                continue;
              }

              if (!dryRun) {
                const prevAttempt = net.last_billing_attempt_at ?? null;
                let lockQ = supabase
                  .from("store_networks")
                  .update({ last_billing_attempt_at: now.toISOString() })
                  .eq("id", net.id);
                lockQ = prevAttempt === null
                  ? lockQ.is("last_billing_attempt_at", null)
                  : lockQ.eq("last_billing_attempt_at", prevAttempt);
                const { data: lockRows, error: lockErr } = await lockQ.select("id");
                if (lockErr) {
                  console.error(`[monthly-billing] network lock error for ${net.name}:`, lockErr);
                  continue;
                }
                if (!lockRows || lockRows.length === 0) continue;
              }

              // Dedupe por ciclo (rede) — mesmo padrão do loop de lojas:
              // sem esta trava, a rede ganharia uma fatura #REDE- por dia
              // enquanto a anterior seguisse pendente.
              {
                const { data: pendingNetwork } = await supabase
                  .from("financial_transactions")
                  .select("id, reference_code, created_at, metadata")
                  .eq("store_id", anchor.id)
                  .eq("transaction_kind", "commission_charge")
                  .eq("status", "pending")
                  .like("reference_code", "#REDE-%")
                  .order("created_at", { ascending: false });
                const chargeValidMs = 3 * 24 * 60 * 60 * 1000;
                const isLive = (row: any) =>
                  new Date(row.created_at).getTime() + chargeValidMs > now.getTime();
                const live = (pendingNetwork || []).filter(isLive);
                if (live.length > 0) {
                  networkResults.push({
                    network: net.name,
                    network_id: net.id,
                    reference: live[0].reference_code,
                    status: dryRun ? "would_skip_pending_exists" : "skipped_pending_exists",
                  });
                  continue;
                }
                if (!dryRun) {
                  for (const row of (pendingNetwork || []).filter((r: any) => !isLive(r))) {
                    await supabase
                      .from("financial_transactions")
                      .update({
                        status: "cancelled",
                        metadata: {
                          ...((row.metadata as Record<string, unknown>) || {}),
                          cancelled_reason: "fatura expirada sem pagamento; substituída por nova fatura do ciclo",
                        },
                      })
                      .eq("id", row.id)
                      .eq("status", "pending");
                  }
                }
              }

              // A regra vive na RPC (mesma do front e do relatório):
              // base do template + R$ 39,90 por delivery além de 3, ou 0
              // quando o GMV 60d das sublojas é <= R$ 5.000.
              const { data: calc, error: calcError } = await supabase
                .rpc("calculate_network_monthly_fee", { _network_id: net.id });
              if (calcError || !calc) {
                throw new Error(`calculate_network_monthly_fee: ${calcError?.message || "sem retorno"}`);
              }
              const breakdown = calc as Record<string, unknown>;
              const total = Number(breakdown.total_monthly_fee || 0);
              const baseFee = Number(breakdown.base_monthly_fee || 0);
              const extraFee = Number(breakdown.extra_fee || 0);
              const freeByGmv = !!breakdown.free_by_gmv;
              // Fase 4b: a base vem da RPC (override > template > guardado,
              // P1 base 0 para rede só-PDV); a edge só repassa o breakdown
              // e o selo VIP por divergência — nunca recomputa a base.
              const netVipKind = String(breakdown.vip_kind || "none");
              const netVipTag = netVipKind === "granted" ? " (condição VIP)" : "";

              const netReferenceCode = dryRun
                ? `#REDE-DRY-${String(net.id).slice(0, 8).toUpperCase()}`
                : (() => null)();
              let resolvedNetReference = netReferenceCode;
              if (!resolvedNetReference) {
                const { data: refData } = await supabase.rpc("generate_financial_reference", { _prefix: "REDE" });
                resolvedNetReference = typeof refData === "string" && refData
                  ? refData
                  : `#REDE-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
              }
              const netDueDateStr = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000)
                .toISOString().split("T")[0];

              if (total <= 0) {
                if (dryRun) {
                  networkResults.push({
                    network: net.name, network_id: net.id,
                    reference: resolvedNetReference,
                    status: freeByGmv ? "would_free_gmv" : "would_zero",
                    breakdown,
                  });
                  continue;
                }
                // Mês gratuito (ou base zero, ex.: Comissão): registra a
                // mensalidade zerada paga e avança o vencimento, sem PIX.
                // Não passa pelo webhook — a liquidação já está feita aqui.
                const { error: netZeroTxError } = await supabase.from("financial_transactions").insert({
                  store_id: anchor.id,
                  transaction_kind: "commission_charge",
                  reference_code: resolvedNetReference,
                  amount: 0,
                  status: "paid",
                  provider: "network_free",
                  metadata: {
                    charge_family: "network_monthly_subscription",
                    network_id: net.id,
                    network_name: net.name,
                    plan_type: net.plan_type,
                    billing_period: now.toISOString(),
                    breakdown,
                    note: freeByGmv
                      ? "Gratuidade por GMV 60d <= R$ 5.000."
                      : "Mensalidade da rede zerada (base zero, sem extras).",
                  },
                });
                if (netZeroTxError) {
                  throw new Error(`financial_transactions insert (rede zerada): ${netZeroTxError.message}`);
                }
                await supabase.from("store_networks").update({
                  next_billing_date: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
                  last_billing_attempt_at: null,
                }).eq("id", net.id);
                billed++;
                networkResults.push({
                  network: net.name, network_id: net.id,
                  reference: resolvedNetReference,
                  status: freeByGmv ? "free_gmv" : "zero",
                  breakdown,
                  vip_kind: netVipKind,
                  base_reason: breakdown.base_reason,
                });
                continue;
              }

              if (dryRun) {
                networkResults.push({
                  network: net.name, network_id: net.id,
                  reference: resolvedNetReference,
                  status: "would_bill", amount: total, due_date: netDueDateStr,
                  breakdown,
                  vip_kind: netVipKind,
                  base_reason: breakdown.base_reason,
                });
                continue;
              }

              const { data: ownerProfile } = await supabase
                .from("profiles")
                .select("full_name, email, document")
                .eq("user_id", net.owner_id)
                .maybeSingle();

              // Prefixo #REDE- (não #MENS-): o webhook NÃO roteia esta
              // cobrança para settle_monthly_subscription_payment (que
              // avançaria o plano da loja-guia); ela liquida pela RPC
              // própria settle_network_monthly_payment.
              const fmt = (v: number) => `R$${v.toFixed(2)}`;
              const extrasDesc = extraFee > 0 ? ` + extras ${fmt(extraFee)}` : "";
              const netDescription =
                `Mensalidade rede ${net.name}${netVipTag} (${fmt(baseFee)}${extrasDesc}) - ${resolvedNetReference}`.substring(0, 140);
              const wooviCharge = await createWooviCharge({
                amount: total,
                description: netDescription,
                externalId: resolvedNetReference,
                expiresInSeconds: 3 * 24 * 60 * 60,
                customer: {
                  name: ownerProfile?.full_name || net.name || "Lojista",
                  email: ownerProfile?.email || `lojista-${(net.owner_id || "").substring(0, 8)}@itasuper.com`,
                  taxId: String(ownerProfile?.document || ""),
                },
              });

              const { error: netTxError } = await supabase.from("financial_transactions").insert({
                store_id: anchor.id,
                transaction_kind: "commission_charge",
                reference_code: resolvedNetReference,
                amount: total,
                status: "pending",
                provider: "woovi",
                mercado_pago_payment_id: wooviCharge.id,
                pix_qr_code: wooviCharge.brCode,
                pix_qr_code_base64: wooviCharge.brCodeBase64,
                pix_copy_paste: wooviCharge.brCode,
                metadata: {
                  charge_family: "network_monthly_subscription",
                  network_id: net.id,
                  network_name: net.name,
                  plan_type: net.plan_type,
                  billing_period: now.toISOString(),
                  charge_family_note: "Mensalidade da rede (não é plano de loja).",
                  due_date: netDueDateStr,
                  breakdown,
                },
              });
              if (netTxError) {
                throw new Error(`financial_transactions insert (rede): ${netTxError.message}`);
              }

              billed++;
              networkResults.push({
                network: net.name, network_id: net.id,
                reference: resolvedNetReference, status: "billed",
                breakdown,
                vip_kind: netVipKind,
                base_reason: breakdown.base_reason,
              });
              console.log(`Monthly billing created for network ${net.name}: ${resolvedNetReference}`);
            } catch (netErr) {
              console.error(`Error billing network ${net.name}:`, netErr);
              failed++;
              networkResults.push({ network: net.name, network_id: net.id, error: String(netErr) });
            }
          }
        }
      }
    } catch (netBlockErr) {
      console.error("[monthly-billing] network billing block error", netBlockErr);
      networkResults.push({ status: "network_block_error", error: String(netBlockErr) });
    }

    return json({ billed, failed, results, networks: networkResults });
  } catch (err) {
    console.error("Monthly billing error:", err);
    return json({ error: "Internal error" }, 500);
  }
});
