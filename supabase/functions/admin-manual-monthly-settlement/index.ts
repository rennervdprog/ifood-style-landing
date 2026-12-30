// Baixa manual de mensalidade pelo Super Admin (recebido por fora).
//
// Antes o botão "Pago" do A Receber gravava só no banco: o Pix seguia
// vivo e pagável na Woovi até expirar, e se o lojista pagasse depois
// o dinheiro entrava dobrado sem crédito. Agora o caminho é servidor:
//   1. reverifica o Super Admin pelo JWT + user_roles;
//   2. cancela cada fatura #MENS-/#ASSIN- pendente na Woovi
//      (GET status → DELETE /api/v1/charge/{correlationID});
//      já expirada/inexistente segue, já paga aborta sem baixar
//      (o webhook liquida), falha de cancelamento aborta sem gravar;
//   3. baixa atômica na RPC admin_settle_monthly_manually, que grava
//      payout_history, marcador de liquidação, irmãs canceladas,
//      vencimento e comissão PDV uma vez só.
// Se o Pix for pago mesmo assim depois (corrida), o woovi-webhook /
// settle_monthly_subscription_payment transforma em crédito.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { z } from "https://esm.sh/zod@3.23.8";

const ALLOWED_ORIGINS = new Set([
  "https://itasuper.com.br",
  "https://www.itasuper.com.br",
  "https://itasuper.lovable.app",
  "http://localhost:8080",
  "http://localhost:5173",
  "http://127.0.0.1:8080",
]);

function corsHeaders(origin: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin && ALLOWED_ORIGINS.has(origin) ? origin : "null",
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

const BodySchema = z.object({
  store_id: z.string().uuid(),
  amount: z.number().positive().max(100000),
});

interface PendingInvoice {
  id: string;
  reference_code: string;
  amount: number;
  provider: string;
}

interface WooviCancellation {
  reference_code: string;
  woovi_status: string;
  action: string;
}

function wooviBaseUrl(): string {
  return (Deno.env.get("WOOVI_API_BASE_URL") || "https://api.woovi.com").replace(/\/+$/, "");
}

async function wooviRequest(
  method: "GET" | "DELETE",
  correlationID: string,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const appId = Deno.env.get("WOOVI_APP_ID") || Deno.env.get("OPENPIX_APP_ID");
  if (!appId) throw new Error("WOOVI_APP_ID não configurada");
  const res = await fetch(
    `${wooviBaseUrl()}/api/v1/charge/${encodeURIComponent(correlationID)}`,
    {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: appId,
      },
    },
  );
  const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, payload };
}

function chargeStatus(payload: Record<string, unknown>): string {
  const charge = (payload.charge ?? payload) as Record<string, unknown>;
  return String(charge.status ?? "").toUpperCase();
}

/**
 * Cancela uma cobrança na Woovi antes da baixa manual.
 * - ACTIVE → DELETE; sucesso ou 404 (já removida) segue.
 * - EXPIRED → já não é pagável, segue sem DELETE.
 * - COMPLETED → já foi paga: aborta a baixa manual inteira, quem
 *   liquida é o webhook.
 * - Qualquer outra falha → aborta sem gravar nada no banco.
 */
async function cancelWooviCharge(
  invoice: PendingInvoice,
): Promise<WooviCancellation> {
  const got = await wooviRequest("GET", invoice.reference_code);
  if (got.status === 404) {
    return { reference_code: invoice.reference_code, woovi_status: "NOT_FOUND", action: "already_gone" };
  }
  if (got.status < 200 || got.status >= 300) {
    throw new Error(
      `Woovi recusou a consulta da cobrança ${invoice.reference_code} (HTTP ${got.status}); nada foi baixado`,
    );
  }
  const status = chargeStatus(got.payload);
  if (status === "COMPLETED") {
    const err = new Error(
      `A cobrança ${invoice.reference_code} já foi paga na Woovi; aguarde a liquidação automática e atualize a tela`,
    ) as Error & { httpStatus?: number };
    err.httpStatus = 409;
    throw err;
  }
  if (status === "EXPIRED") {
    return { reference_code: invoice.reference_code, woovi_status: status, action: "already_expired" };
  }
  const deleted = await wooviRequest("DELETE", invoice.reference_code);
  if (deleted.status === 404) {
    return { reference_code: invoice.reference_code, woovi_status: status || "ACTIVE", action: "already_gone" };
  }
  if (deleted.status < 200 || deleted.status >= 300) {
    throw new Error(
      `Woovi recusou o cancelamento da cobrança ${invoice.reference_code} (HTTP ${deleted.status}); nada foi baixado`,
    );
  }
  return { reference_code: invoice.reference_code, woovi_status: status || "ACTIVE", action: "cancelled" };
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders(origin), "Content-Type": "application/json" },
    });
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders(origin) });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);

    const EXTERNAL_URL = Deno.env.get("EXTERNAL_SUPABASE_URL") || Deno.env.get("SUPABASE_URL")!;
    const EXTERNAL_KEY = Deno.env.get("EXTERNAL_SUPABASE_SERVICE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const serviceClient = createClient(EXTERNAL_URL, EXTERNAL_KEY);

    const token = authHeader.replace("Bearer ", "");
    const { data: userData, error: userError } = await serviceClient.auth.getUser(token);
    if (userError || !userData?.user) return json({ error: "Unauthorized" }, 401);

    // Super Admin reverificado no servidor, nunca só na tela.
    const { data: adminRole } = await serviceClient
      .from("user_roles")
      .select("role")
      .eq("user_id", userData.user.id)
      .eq("role", "admin")
      .maybeSingle();
    if (!adminRole) {
      return json({ error: "Apenas o super admin pode baixar mensalidade manualmente." }, 403);
    }

    const parsed = BodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return json({ error: "Dados inválidos" }, 400);
    const { store_id, amount } = parsed.data;

    const { data: pending, error: pendingError } = await serviceClient
      .from("financial_transactions")
      .select("id, reference_code, amount, provider")
      .eq("store_id", store_id)
      .eq("transaction_kind", "commission_charge")
      .eq("status", "pending")
      .or("reference_code.like.#MENS-*,reference_code.like.#ASSIN-*")
      .order("created_at", { ascending: false });
    if (pendingError) throw new Error(pendingError.message);

    const invoices = (pending ?? []) as PendingInvoice[];

    // Cancela na Woovi ANTES de gravar qualquer baixa. Se uma falhar
    // ou já estiver paga, nada é baixado e o admin tenta de novo.
    const cancellations: WooviCancellation[] = [];
    for (const invoice of invoices) {
      if (String(invoice.provider).toLowerCase() !== "woovi") {
        cancellations.push({
          reference_code: invoice.reference_code,
          woovi_status: "SKIPPED",
          action: `provider_${invoice.provider}`,
        });
        continue;
      }
      cancellations.push(await cancelWooviCharge(invoice));
    }

    const { data: settlement, error: settlementError } = await serviceClient
      .rpc("admin_settle_monthly_manually", {
        _store_id: store_id,
        _admin_user_id: userData.user.id,
        _amount: Math.round(amount * 100) / 100,
        _woovi_cancellations: cancellations,
      })
      .maybeSingle();
    if (settlementError) {
      const message = String(settlementError.message ?? settlementError);
      const conflict = /já baixada|difere do valor devido/.test(message);
      return json({ error: message, woovi_cancellations: cancellations }, conflict ? 409 : 500);
    }

    return json({
      ok: true,
      settled_reference: settlement?.settled_reference ?? null,
      amount: Number(settlement?.amount ?? amount),
      next_billing_date: settlement?.next_billing_date ?? null,
      cancelled_references: settlement?.cancelled_references ?? [],
      woovi_cancellations: cancellations,
    });
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    const httpStatus = (err as Error & { httpStatus?: number }).httpStatus ?? 500;
    console.error("[admin-manual-monthly-settlement]", err.message);
    return json({ error: err.message }, httpStatus);
  }
});
