// Receives RevenueCat events for WeeSubby Pro bought in the iPhone app (Apple)
// and keeps contractors.plan in sync.
//
// Deploy with JWT verification OFF: RevenueCat can't send a Supabase token.
// Instead RevenueCat sends the Authorization header set in its dashboard
// (Integrations → Webhooks), which must equal the REVENUECAT_WEBHOOK_AUTH secret.
//
// The iPhone app logs in to RevenueCat with the Supabase user id, so
// app_user_id is the contractor's user id.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Events that mean "subscribed and set to renew".
const RENEWING = new Set(["INITIAL_PURCHASE", "RENEWAL", "PRODUCT_CHANGE", "UNCANCELLATION", "SUBSCRIPTION_EXTENDED"]);

function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// deno-lint-ignore no-explicit-any
function userIdsOf(event: any): string[] {
  const ids = [event.app_user_id, event.original_app_user_id, ...(event.aliases ?? [])];
  return [...new Set(ids.filter((id) => typeof id === "string" && UUID.test(id)))];
}

async function save(userId: string, fields: Record<string, unknown>) {
  const { error } = await admin.from("contractor_billing").upsert({
    user_id: userId,
    ...fields,
    apple_updated_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
  const { error: rpcError } = await admin.rpc("refresh_contractor_plan", { p_user: userId });
  if (rpcError) throw rpcError;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const expected = Deno.env.get("REVENUECAT_WEBHOOK_AUTH")?.trim();
  if (!expected) {
    // 500 so RevenueCat keeps retrying until the secret is set.
    console.error("REVENUECAT_WEBHOOK_AUTH is not set");
    return new Response("Not configured", { status: 500 });
  }
  const got = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!sameSecret(got, expected.replace(/^Bearer\s+/i, ""))) {
    return new Response("Unauthorized", { status: 401 });
  }

  // deno-lint-ignore no-explicit-any
  let event: any;
  try {
    event = (await req.json())?.event;
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }
  if (!event?.type) return new Response("No event", { status: 400 });
  if (event.type === "TEST") return Response.json({ received: true, test: true });
  if (event.store && event.store !== "APP_STORE") return Response.json({ received: true, ignored: "store" });

  const expiresAt = typeof event.expiration_at_ms === "number" ? new Date(event.expiration_at_ms).toISOString() : null;

  try {
    if (event.type === "TRANSFER") {
      // A purchase moved to another WeeSubby account (Restore Purchases while signed in
      // as someone else). The old account loses it; the new one gets it on its next event.
      for (const from of (event.transferred_from ?? []).filter((id: unknown) => typeof id === "string" && UUID.test(id))) {
        await save(from, { apple_expires_at: null, apple_will_renew: null });
      }
      return Response.json({ received: true });
    }

    const users = userIdsOf(event);
    if (!users.length) {
      console.warn(`RevenueCat ${event.type}: no WeeSubby user id in`, event.app_user_id);
      return Response.json({ received: true, ignored: "no user" });
    }
    const userId = users[0];

    let fields: Record<string, unknown> | null = null;
    if (RENEWING.has(event.type)) {
      fields = { apple_product_id: event.product_id ?? null, apple_expires_at: expiresAt, apple_will_renew: true };
    } else if (event.type === "CANCELLATION") {
      // Auto-renew turned off (keeps Pro until expiry), or refunded (expiry is now).
      fields = { apple_product_id: event.product_id ?? null, apple_expires_at: expiresAt, apple_will_renew: false };
    } else if (event.type === "EXPIRATION") {
      fields = { apple_expires_at: expiresAt ?? new Date().toISOString(), apple_will_renew: false };
    } else if (event.type === "BILLING_ISSUE") {
      // Apple is retrying the card; RevenueCat's expiry already includes any grace period.
      if (expiresAt) fields = { apple_expires_at: expiresAt };
    }

    if (fields) await save(userId, fields);
    console.log(`RevenueCat ${event.type} (${event.environment ?? "?"}) for ${userId}: ${fields ? "saved" : "ignored"}`);
  } catch (err) {
    // Non-2xx makes RevenueCat retry later.
    console.error(`Handling RevenueCat ${event.type} failed:`, err);
    return new Response("Handler error", { status: 500 });
  }

  return Response.json({ received: true });
});
