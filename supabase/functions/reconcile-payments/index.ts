/**
 * reconcile-payments
 *
 * Cron 15min: encontra financial_transactions ainda "pending" cujo paymentId
 * já foi pago no Asaas (webhook perdido / atraso). Marca como paga e dispara
 * o mesmo efeito do webhook (avança plano da loja ou zera saldos físicos).
 *
 * Auth: CRON_SECRET via Authorization Bearer ou x-cron-secret.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  const headers = cors(origin);
  const json = (b: unknown, s = 200) =>
    new Response(JSON.stringify(b), { status: s, headers: { ...headers, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { headers: headers });

  const cronSecret = Deno.env.get("CRON_SECRET");
  if (!cronSecret) return json({ error: "CRON_SECRET not configured" }, 500);
  const auth = req.headers.get("authorization") || "";
  const xs = req.headers.get("x-cron-secret") || "";
  const okAuth = auth === `Bearer ${cronSecret}` || xs === cronSecret;
  if (!okAuth) return json({ error: "Unauthorized" }, 401);

  const URL_ = Deno.env.get("EXTERNAL_SUPABASE_URL") || Deno.env.get("SUPABASE_URL")!;
  const KEY_ = Deno.env.get("EXTERNAL_SUPABASE_SERVICE_KEY")
    || Deno.env.get("EXTERNAL_SERVICE_ROLE_KEY")
    || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(URL_, KEY_);

  const ASAAS_KEY = Deno.env.get("ASAAS_API_KEY") || "";
  const ASAAS_BASE = ASAAS_KEY.startsWith("$aact_prod_")
    ? "https://api.asaas.com/v3"
    : "https://sandbox.asaas.com/api/v3";
  if (!ASAAS_KEY) return json({ error: "ASAAS_API_KEY missing" }, 500);

  // Retry com backoff exponencial (2 retries: 250ms, 750ms)
  async function fetchAsaas(pid: string) {
    let lastErr: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(`${ASAAS_BASE}/payments/${pid}`, {
          headers: { access_token: ASAAS_KEY },
          signal: AbortSignal.timeout(8000),
        });
        if (r.status === 429 || r.status >= 500) {
          await new Promise((res) => setTimeout(res, 250 * Math.pow(3, attempt)));
          continue;
        }
        return r;
      } catch (e) {
        lastErr = e;
        await new Promise((res) => setTimeout(res, 250 * Math.pow(3, attempt)));
      }
    }
    if (lastErr) throw lastErr;
    return null;
  }

  // Pega últimas 500 transações pendentes dos últimos 7 dias (cobertura estendida)
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const { data: pendings, error } = await supabase
    .from("financial_transactions")
    .select("id, store_id, status, amount, reference_code, transaction_kind, metadata, mercado_pago_payment_id")
    .eq("status", "pending")
    .gte("created_at", since)
    .limit(500);
  if (error) {
    console.error("[reconcile-payments] db error:", error);
    return json({ error: "Internal error" }, 500);
  }

  let checked = 0, reconciled = 0, errors = 0;
  for (const tx of pendings || []) {
    const pid = tx.mercado_pago_payment_id;
    if (!pid) continue;
    checked++;
    try {
      const r = await fetchAsaas(pid);
      if (!r || !r.ok) continue;
      const p = await r.json();
      const isPaid = ["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"].includes(p?.status);
      if (!isPaid) continue;

      const nowIso = new Date().toISOString();
      // Guard atômico: só processa se transação ainda está pending.
      // Evita race com asaas-webhook (dedução dupla de saldo).
      const { data: updRows } = await supabase
        .from("financial_transactions")
        .update({ status: "paid", settled_at: nowIso })
        .eq("id", tx.id)
        .eq("status", "pending")
        .select("id");
      if (!updRows || updRows.length === 0) {
        console.log(`[reconcile-payments] tx ${tx.id} já processado por outro worker — skip`);
        continue;
      }

      const ref = String(tx.reference_code || "");
      const isMonthly = ref.startsWith("#MENS-") || ref.startsWith("#ASSIN-");
      if (isMonthly) {
        // mesmo dia do mês que vem (trava p/ fevereiro: dia 31 vira 28)
        const next = new Date();
        const targetMonth = next.getUTCMonth() + 1;
        const targetYear = next.getUTCFullYear() + Math.floor(targetMonth / 12);
        const lastDay = new Date(Date.UTC(targetYear, (targetMonth % 12) + 1, 0)).getUTCDate();
        next.setUTCFullYear(targetYear, targetMonth % 12, Math.min(next.getUTCDate(), lastDay));
        await supabase.from("store_plans").update({
          last_billed_at: nowIso, next_billing_date: next.toISOString(), last_billing_attempt_at: null,
        }).eq("store_id", tx.store_id).eq("is_active", true);
      } else {
        const meta: any = tx.metadata || {};
        const planType: string = meta.plan_type || "";
        const amt = Number(tx.amount || 0);
        // A-2: débito atômico + proporcional no híbrido (antes deduzia duplicado)
        const { error: debErr } = await supabase.rpc("reconcile_debit_store_balance", {
          _store_id: tx.store_id,
          _amount: amt,
          _plan_type: planType || "",
        });
        if (debErr) console.error("[reconcile-payments] debit rpc error:", debErr);
      }

      await supabase.from("financial_audit_log").insert({
        actor_type: "system",
        action: "payment_reconciled",
        entity_type: "financial_transaction",
        entity_id: tx.id,
        amount: tx.amount,
        metadata: { payment_id: pid, source: "reconcile-payments" },
      });
      reconciled++;
    } catch (e) {
      errors++;
      console.error("[reconcile-payments] err", pid, e);
    }
  }

  // Alerta de auditoria quando regulariza muitas de uma vez (sinal de webhook caído)
  if (reconciled >= 5) {
    await supabase.from("financial_audit_log").insert({
      actor_type: "system",
      action: "alert_high_reconciliation",
      entity_type: "reconciliation_batch",
      entity_id: new Date().toISOString(),
      amount: null,
      metadata: { reconciled, checked, scanned: pendings?.length || 0, severity: "warning" },
    });
  }

  return json({ ok: true, checked, reconciled, errors, scanned: pendings?.length || 0 });
});