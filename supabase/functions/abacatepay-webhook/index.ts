// Webhook AbacatePay — confirma pagamentos de mensalidade/comissão da plataforma.
// URL: <functions>/abacatepay-webhook?webhookSecret=<ABACATEPAY_WEBHOOK_SECRET>
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const PAID_EVENTS = new Set([
  "billing.paid", "pix.paid", "payment.paid", "pixQrCode.paid",
  "checkout.completed", "transparent.completed", "subscription.completed", "subscription.renewed",
]);
const FAILED_EVENTS = new Set([
  "billing.expired", "pix.expired", "billing.cancelled", "pix.cancelled",
  "checkout.lost", "checkout.refunded", "checkout.disputed",
  "transparent.lost", "transparent.refunded", "transparent.disputed",
  "subscription.cancelled", "subscription.payment_failed",
]);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const secret = Deno.env.get("ABACATEPAY_WEBHOOK_SECRET") || "";
  const url = new URL(req.url);
  if (secret && url.searchParams.get("webhookSecret") !== secret) {
    return json({ error: "unauthorized" }, 401);
  }

  const EXTERNAL_URL = Deno.env.get("EXTERNAL_SUPABASE_URL") || Deno.env.get("SUPABASE_URL")!;
  const EXTERNAL_KEY = Deno.env.get("EXTERNAL_SUPABASE_SERVICE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(EXTERNAL_URL, EXTERNAL_KEY);

  let payload: any = {};
  try { payload = await req.json(); } catch { /* ignore */ }

  const event = String(payload?.event || payload?.type || "");
  const data = payload?.data?.pixQrCode || payload?.data?.billing || payload?.data || {};
  const paymentId = String(data?.id || "");
  const externalRef = String(data?.metadata?.externalId || payload?.data?.metadata?.externalId || "");

  console.log(`[abacatepay-webhook] event=${event} id=${paymentId} ref=${externalRef}`);

  if (!paymentId && !externalRef) return json({ ok: true, ignored: "no_identifier" });

  let tx: any = null;
  if (paymentId) {
    const { data: t } = await supabase
      .from("financial_transactions")
      .select("id, store_id, status, amount, reference_code, transaction_kind, metadata")
      .eq("mercado_pago_payment_id", paymentId)
      .maybeSingle();
    tx = t;
  }
  if (!tx && externalRef) {
    const { data: t2 } = await supabase
      .from("financial_transactions")
      .select("id, store_id, status, amount, reference_code, transaction_kind, metadata")
      .eq("reference_code", externalRef)
      .maybeSingle();
    tx = t2;
  }
  if (!tx) return json({ ok: true, ignored: "transaction_not_found", payment_id: paymentId });

  if (PAID_EVENTS.has(event)) {
    if (tx.status === "paid") return json({ ok: true, idempotent: true, transaction_id: tx.id });

    const nowIso = new Date().toISOString();
    const { data: updRows, error: updErr } = await supabase
      .from("financial_transactions")
      .update({ status: "paid", settled_at: nowIso })
      .eq("id", tx.id)
      .neq("status", "paid")
      .select("id");
    if (updErr) return json({ ok: false, error: "tx_update_failed" }, 500);
    if (!updRows?.length) return json({ ok: true, idempotent: true, transaction_id: tx.id });

    const ref = String(tx.reference_code || "");
    const isMonthly = ref.startsWith("#MENS-") || ref.startsWith("#ASSIN-");
    const meta: any = tx.metadata || {};

    if (isMonthly) {
// mesmo dia do mês que vem (trava p/ fevereiro: dia 31 vira 28)
      const next = new Date();
      const targetMonth = next.getUTCMonth() + 1;
      const targetYear = next.getUTCFullYear() + Math.floor(targetMonth / 12);
      const lastDay = new Date(Date.UTC(targetYear, (targetMonth % 12) + 1, 0)).getUTCDate();
      next.setUTCFullYear(targetYear, targetMonth % 12, Math.min(next.getUTCDate(), lastDay));
      await supabase.from("store_plans").update({
        last_billed_at: nowIso,
        next_billing_date: next.toISOString(),
        last_billing_attempt_at: null,
      }).eq("store_id", tx.store_id).eq("is_active", true);

      const pdvBilled = Number(meta.pdv_pending_billed || 0);
      if (pdvBilled > 0) {
        await supabase.rpc("decrement_pdv_commission_pending", { _store_id: tx.store_id, _amount: pdvBilled });
      }
    } else {
      const paidAmount = Number(tx.amount || 0);
      const balanceBilled = Number(meta.balance_billed ?? paidAmount);
      const pdvBilled = Number(meta.pdv_pending_billed ?? 0);
      if (balanceBilled > 0) {
        await supabase.rpc("reconcile_debit_store_balance", {
          _store_id: tx.store_id,
          _amount: balanceBilled,
          _plan_type: meta.plan_type || "",
        });
      }
      if (pdvBilled > 0) {
        await supabase.rpc("decrement_pdv_commission_pending", { _store_id: tx.store_id, _amount: pdvBilled });
      }
    }
    return json({ ok: true, type: "payment_confirmed", transaction_id: tx.id });
  }

  if (FAILED_EVENTS.has(event)) {
    await supabase.from("financial_transactions").update({ status: "failed" }).eq("id", tx.id);
    return json({ ok: true, type: "payment_failed" });
  }

  return json({ ok: true, ignored: event });
});
