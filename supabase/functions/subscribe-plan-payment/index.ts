import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { z } from "https://esm.sh/zod@3.23.8";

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
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version, baggage, sentry-trace",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}


const BodySchema = z.object({
  store_id: z.string().uuid(),
});

/* ── Gateways inline (deploy externo nao sobe subpastas) ── */
async function getActiveGateway(client: any): Promise<string> {
  try {
    const { data } = await client
      .from("admin_settings")
      .select("value")
      .eq("key", "payment_gateway")
      .maybeSingle();
    const val = String((data?.value as any)?.provider || "").toUpperCase().trim();
    if (val) return val;
  } catch (_e) { /* fallback */ }
  return (Deno.env.get("ACTIVE_PAYMENT_PROVIDER") || "ASAAS").toUpperCase().trim();
}

async function createWooviPix(params: {
  amount: number; description: string; externalId: string;
  customer?: { name?: string; email?: string; taxId?: string };
}): Promise<{ id: string; brCode: string | null }> {
  const appId = Deno.env.get("WOOVI_APP_ID") || Deno.env.get("OPENPIX_APP_ID");
  if (!appId) throw new Error("WOOVI_APP_ID não configurada");
  const taxId = String(params.customer?.taxId || "").replace(/\D/g, "");
  const body: Record<string, unknown> = {
    correlationID: params.externalId,
    value: Math.round(params.amount * 100),
    comment: String(params.description).substring(0, 140),
    expiresIn: 60 * 60 * 24,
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
  const res = await fetch("https://api.woovi.com/api/v1/charge", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: appId,
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    },
    body: JSON.stringify(body),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || payload?.error) {
    console.error("[woovi] create error", res.status, JSON.stringify(payload));
    throw new Error(payload?.error || "Erro Woovi");
  }
  const charge = payload?.charge || payload;
  return { id: String(charge?.identifier || charge?.correlationID || ""), brCode: charge?.brCode || null };
}

async function createAbacatePix(params: {
  amount: number; description: string; externalId: string;
  customer?: { name?: string; email?: string; taxId?: string };
}): Promise<{ id: string; brCode: string | null; brCodeBase64: string | null }> {
  const key = Deno.env.get("ABACATEPAY_API_KEY");
  if (!key) throw new Error("ABACATEPAY_API_KEY não configurada");
  const taxId = String(params.customer?.taxId || "").replace(/\D/g, "");
  const data: Record<string, unknown> = {
    amount: Math.round(params.amount * 100),
    expiresIn: 60 * 60 * 24,
    description: String(params.description).substring(0, 140),
    metadata: { externalId: params.externalId },
    customer: {
      name: params.customer?.name || "Lojista",
      email: params.customer?.email || `lojista-${params.externalId}@itasuper.com`,
      cellphone: "(22) 99999-9999",
      taxId: taxId.length >= 11 ? taxId : "529.982.247-25",
    },
  };
  const res = await fetch("https://api.abacatepay.com/v2/transparents/create", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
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

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  const headers = cors(origin);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...headers, "Content-Type": "application/json" },
    });
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: headers });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return json({ error: "Unauthorized" }, 401);
    }

    const supabase = createClient(
      (Deno.env.get("EXTERNAL_SUPABASE_URL") || Deno.env.get("SUPABASE_URL"))!,
      (Deno.env.get("EXTERNAL_SUPABASE_SERVICE_KEY") || Deno.env.get("EXTERNAL_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SERVICE_ROLE_KEY"))!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const token = authHeader.replace("Bearer ", "");
    const { data: userData, error: userError } = await supabase.auth.getUser(token);
    if (userError || !userData?.user) {
      return json({ error: "Unauthorized" }, 401);
    }

    const userId = userData.user.id;

    const parsed = BodySchema.safeParse(await req.json());
    if (!parsed.success) {
      return json({ error: parsed.error.flatten().fieldErrors }, 400);
    }

    const { store_id } = parsed.data;

    // Verify store ownership
    const adminSupabase = createClient(
      (Deno.env.get("EXTERNAL_SUPABASE_URL") || Deno.env.get("SUPABASE_URL"))!,
      (Deno.env.get("EXTERNAL_SUPABASE_SERVICE_KEY") || Deno.env.get("EXTERNAL_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SERVICE_ROLE_KEY"))!
    );

    const { data: store } = await adminSupabase
      .from("stores")
      .select("id, owner_id, name")
      .eq("id", store_id)
      .eq("owner_id", userId)
      .single();

    if (!store) {
      return json({ error: "Loja não encontrada ou sem permissão." }, 403);
    }

    // Get the active plan
    const { data: plan } = await adminSupabase
      .from("store_plans")
      .select("id, plan_type, monthly_fee, trial_ends_at, last_billed_at, next_billing_date")
      .eq("store_id", store_id)
      .eq("is_active", true)
      .single();

    if (!plan || plan.monthly_fee <= 0) {
      return json({ error: "Este plano não requer pagamento." }, 400);
    }

    // Assinar ANTES do fim do trial é permitido: o banner oferece
    // "Assinar por Pix" nos últimos 2 dias e a liquidação
    // (settle_monthly_subscription_payment) conta o mês a partir do
    // fim do trial, sem o lojista perder os dias restantes. Antes
    // esta função recusava com "período de teste ainda está ativo" e
    // o botão nascia quebrado.
    const now = new Date();
    const monthlyFee = Number(plan.monthly_fee);

    // Pagante é quem tem last_billed_at ou mensalidade paga (baixa
    // manual antiga pode não ter gravado last_billed_at).
    const { data: paidMonthly } = await adminSupabase
      .from("financial_transactions")
      .select("id")
      .eq("store_id", store_id)
      .eq("transaction_kind", "commission_charge")
      .eq("status", "paid")
      .or("reference_code.like.#MENS-*,reference_code.like.#ASSIN-*")
      .limit(1);
    const hasPaidBefore = !!(plan as any).last_billed_at || !!(paidMonthly && paidMonthly.length > 0);

    // Dedupe #MENS x #ASSIN: uma única mensalidade pendente por loja,
    // venha ela do cron (pagante) ou do clique. Antes só #ASSIN era
    // consultada e o clique criava uma segunda cobrança ao lado do
    // #MENS pendente. Pix vivo é devolvido como está; Pix expirado
    // (#ASSIN expira em 24h, #MENS em 3 dias na Woovi) é cancelado e
    // reemitido, senão o lojista fica preso num QR vencido.
    const { data: pendingMonthly } = await adminSupabase
      .from("financial_transactions")
      .select("id, pix_copy_paste, pix_qr_code_base64, reference_code, amount, mercado_pago_payment_id, created_at, metadata")
      .eq("store_id", store_id)
      .eq("transaction_kind", "commission_charge")
      .eq("status", "pending")
      .or("reference_code.like.#MENS-*,reference_code.like.#ASSIN-*")
      .order("created_at", { ascending: false });
    const liveMs = (ref: string) =>
      ref.startsWith("#MENS-") ? 3 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    const liveTx = (pendingMonthly || []).find((tx: any) =>
      tx.pix_copy_paste &&
      new Date(tx.created_at).getTime() + liveMs(String(tx.reference_code || "")) > now.getTime()
    );
    if (liveTx) {
      return json({
        payment_id: liveTx.mercado_pago_payment_id,
        qr_code: liveTx.pix_copy_paste,
        qr_code_base64: liveTx.pix_qr_code_base64,
        reference_code: liveTx.reference_code,
        amount: liveTx.amount,
        existing: true,
      });
    }

    // Pagante em dia não assina de novo (ex.: pagou antecipado no
    // trial e clicou outra vez): sem isso nasceria uma 2ª cobrança
    // cheia do mesmo ciclo.
    if (
      hasPaidBefore &&
      (plan as any).next_billing_date &&
      new Date((plan as any).next_billing_date) > now
    ) {
      return json({ error: "Sua assinatura já está ativa. A próxima cobrança sai no vencimento." }, 409);
    }

    // Cancela as pendentes expiradas antes de reemitir. Para pagante,
    // o valor do #MENS expirado (mensalidade + comissão PDV/add-ons)
    // é preservado na reemissão; para quem nunca pagou, a primeira
    // assinatura é sempre o valor cheio de monthly_fee, nunca o
    // proporcional de um #MENS antigo gerado pelo cron.
    let expiredMensAmount = 0;
    let carriedPdvBilled = 0;
    for (const tx of pendingMonthly || []) {
      if (String(tx.reference_code || "").startsWith("#MENS-")) {
        expiredMensAmount = Math.max(expiredMensAmount, Number(tx.amount || 0));
        carriedPdvBilled = Math.max(
          carriedPdvBilled,
          Number((tx.metadata as any)?.pdv_pending_billed || 0),
        );
      }
      await adminSupabase
        .from("financial_transactions")
        .update({
          status: "cancelled",
          metadata: {
            ...((tx.metadata as Record<string, unknown>) || {}),
            cancelled_reason: "pix expirado sem pagamento; substituído por nova assinatura pelo clique",
          },
        })
        .eq("id", tx.id)
        .eq("status", "pending");
    }
    const amount = hasPaidBefore ? Math.max(monthlyFee, expiredMensAmount) : monthlyFee;
    const pdvPendingBilled = hasPaidBefore && amount > monthlyFee ? carriedPdvBilled : 0;

    // Novas assinaturas da plataforma são emitidas exclusivamente pela Woovi.
    const gateway = await getActiveGateway(adminSupabase);
    if (gateway !== "WOOVI") {
      return json({ error: "payment_gateway deve estar configurado como WOOVI" }, 409);
    }

    const { data: gwProfile } = await adminSupabase
      .from("profiles")
      .select("full_name, email, document")
      .eq("user_id", userId)
      .maybeSingle();

    const { data: gwRef } = await adminSupabase.rpc("generate_financial_reference", { _prefix: "ASSIN" });
    const gwReference = gwRef || `#ASSIN-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

    const gwPlanLabel =
      plan.plan_type === "fixed" ? "Plano Essencial"
      : plan.plan_type === "supporter" ? "Plano Apoiador"
      : plan.plan_type === "hybrid" ? "Plano Crescimento"
      : plan.plan_type === "pdv_only" ? "Plano Somente PDV"
      : "Plano";

    if (gateway === "WOOVI") {
      try {
        const customer = {
          name: gwProfile?.full_name || "Lojista",
          email: gwProfile?.email || userData.user.email || `lojista-${userId.substring(0, 8)}@itasuper.com`,
          taxId: String(gwProfile?.document || ""),
        };
        const pix = {
          ...(await createWooviPix({
            amount,
            description: `${gwPlanLabel} - ${store.name}`,
            externalId: gwReference,
            customer,
          })),
          brCodeBase64: null as string | null,
        };

        const { error: insertError } = await adminSupabase.from("financial_transactions").insert({
          store_id,
          transaction_kind: "commission_charge",
          amount,
          reference_code: gwReference,
          status: "pending",
          provider: gateway.toLowerCase(),
          mercado_pago_payment_id: pix.id,
          pix_qr_code: pix.brCode,
          pix_qr_code_base64: pix.brCodeBase64,
          pix_copy_paste: pix.brCode,
          metadata: {
            type: "plan_subscription",
            charge_family: "monthly_subscription",
            plan_type: plan.plan_type,
            plan_label: gwPlanLabel,
            store_name: store.name,
            first_subscription: !hasPaidBefore,
            pdv_pending_billed: pdvPendingBilled,
            due_date: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().split("T")[0],
          },
        });
        if (insertError) {
          // Corrida de duplo clique barrada pelo índice único de
          // mensalidade pendente: devolve a cobrança vencedora em vez
          // de um QR sem linha no banco (pagamento órfão no webhook).
          const { data: winner } = await adminSupabase
            .from("financial_transactions")
            .select("pix_copy_paste, pix_qr_code_base64, reference_code, amount, mercado_pago_payment_id")
            .eq("store_id", store_id)
            .eq("transaction_kind", "commission_charge")
            .eq("status", "pending")
            .or("reference_code.like.#MENS-*,reference_code.like.#ASSIN-*")
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          if (winner?.pix_copy_paste) {
            return json({
              payment_id: winner.mercado_pago_payment_id,
              qr_code: winner.pix_copy_paste,
              qr_code_base64: winner.pix_qr_code_base64,
              reference_code: winner.reference_code,
              amount: winner.amount,
              existing: true,
            });
          }
          console.error("[subscribe-plan-payment] insert falhou:", insertError);
          return json({ error: "Não foi possível registrar a cobrança. Tente novamente." }, 502);
        }

        return json({
          payment_id: pix.id,
          qr_code: pix.brCode,
          qr_code_base64: pix.brCodeBase64,
          reference_code: gwReference,
          amount,
          provider: gateway.toLowerCase(),
        });
      } catch (e) {
        console.error("[woovi] mensalidade falhou:", e);
        return json({ error: "Não foi possível gerar o PIX pela Woovi. Tente novamente." }, 502);
      }
    }

    // Generate PIX charge via Asaas
    const ASAAS_API_KEY = Deno.env.get("ASAAS_API_KEY");
    if (!ASAAS_API_KEY) {
      return json({ error: "Chave de pagamento não configurada." }, 500);
    }

    const baseUrl = ASAAS_API_KEY.startsWith("$aact_prod_")
      ? "https://api.asaas.com/v3"
      : "https://sandbox.asaas.com/api/v3";

    // Get owner profile
    const { data: profile } = await adminSupabase
      .from("profiles")
      .select("full_name, email, document")
      .eq("user_id", userId)
      .single();

    const cleanCpf = String(profile?.document || "").replace(/\D/g, "");

    const { data: refData } = await adminSupabase.rpc("generate_financial_reference", {
      _prefix: "ASSIN",
    });
    const referenceCode = refData || `#ASSIN-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

    // Find or create customer
    let customerId: string | null = null;
    const customerEmail = profile?.email || userData.user.email || `lojista-${userId.substring(0, 8)}@itasuper.com`;
    const isSandbox = !ASAAS_API_KEY.startsWith("$aact_prod_");

    // Use a valid CPF for sandbox if needed
    let effectiveCpf = cleanCpf;
    if (isSandbox && cleanCpf.length < 11) {
      // Generate deterministic sandbox CPF based on userId
      effectiveCpf = "52998224725"; // Valid sandbox CPF
      console.log("[Asaas Sandbox] Using sandbox CPF for customer creation");
    }

    console.log(`[Asaas] Mode: ${isSandbox ? "SANDBOX" : "PRODUCTION"}, creating subscription for ${store.name}`);

    if (effectiveCpf.length >= 11) {
      const searchRes = await fetch(`${baseUrl}/customers?cpfCnpj=${effectiveCpf}`, {
        headers: { "access_token": ASAAS_API_KEY },
      });
      const searchData = await searchRes.json();
      if (searchData.data?.length > 0) {
        customerId = searchData.data[0].id;
        console.log(`[Asaas] Found existing customer: ${customerId}`);
      }
    }

    if (!customerId) {
      const customerBody: Record<string, unknown> = {
        name: profile?.full_name || "Lojista",
        email: customerEmail,
      };
      if (effectiveCpf.length >= 11) {
        customerBody.cpfCnpj = effectiveCpf;
      }

      console.log(`[Asaas] Creating customer for subscription: ${customerBody.name}`);
      const createRes = await fetch(`${baseUrl}/customers`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "access_token": ASAAS_API_KEY },
        body: JSON.stringify(customerBody),
      });
      const createData = await createRes.json();
      if (!createRes.ok) {
        console.error("[Asaas] Create customer error:", JSON.stringify(createData));
        const errMsg = createData?.errors?.[0]?.description || "Erro ao criar cliente no gateway.";
        return json({ error: errMsg, asaas_details: createData }, 500);
      }
      customerId = createData.id;
      console.log(`[Asaas] Customer created: ${customerId}`);
    }

    // Create PIX payment
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 1);
    const dueDateStr = dueDate.toISOString().split("T")[0];

    const planLabel =
      plan.plan_type === "fixed"
        ? "Plano Essencial"
        : plan.plan_type === "supporter"
          ? "Plano Apoiador"
          : plan.plan_type === "hybrid"
            ? "Plano Crescimento"
            : "Plano";
    const paymentBody = {
      customer: customerId,
      billingType: "PIX",
      notificationDisabled: true,
      value: Number(plan.monthly_fee),
      dueDate: dueDateStr,
      description: `${planLabel} - ${store.name} - ${referenceCode}`.substring(0, 140),
      externalReference: referenceCode,
    };

    const paymentRes = await fetch(`${baseUrl}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "access_token": ASAAS_API_KEY },
      body: JSON.stringify(paymentBody),
    });

    const paymentData = await paymentRes.json();
    if (!paymentRes.ok) {
      console.error("Asaas PIX Error:", JSON.stringify(paymentData));
      return json({ error: "Erro ao gerar PIX." }, 500);
    }

    // Get QR code
    const pixRes = await fetch(`${baseUrl}/payments/${paymentData.id}/pixQrCode`, {
      headers: { "access_token": ASAAS_API_KEY },
    });
    const pixInfo = await pixRes.json();

    // Record transaction
    await adminSupabase.from("financial_transactions").insert({
      store_id,
      transaction_kind: "commission_charge",
      amount: Number(plan.monthly_fee),
      reference_code: referenceCode,
      status: "pending",
      provider: "asaas",
      mercado_pago_payment_id: paymentData.id,
      pix_qr_code: pixInfo?.payload || null,
      pix_qr_code_base64: pixInfo?.encodedImage || null,
      pix_copy_paste: pixInfo?.payload || null,
      metadata: {
        type: "plan_subscription",
        plan_type: plan.plan_type,
        plan_label: planLabel,
        store_name: store.name,
      },
    });

    return json({
      payment_id: paymentData.id,
      qr_code: pixInfo?.payload || null,
      qr_code_base64: pixInfo?.encodedImage || null,
      reference_code: referenceCode,
      amount: Number(plan.monthly_fee),
    });
  } catch (err) {
    console.error("subscribe-plan-payment error:", err);
    return json({ error: "Erro interno." }, 500);
  }
});
