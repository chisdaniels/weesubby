// Supabase Edge Function: reply-support-ticket
//
// An admin answers a support ticket from Admin → Users → Support (website or
// iPhone app). Verifies the caller is an admin, saves the reply in
// support_ticket_replies, emails it to the person via Resend (replies to that
// email go to WeeSubby's support inbox), and marks the ticket answered
// (support_tickets.replied_at), which moves it out of the Support inbox and
// under the person's email.
// Deploy with JWT verification ON: only signed-in admins call it.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function weesubbyFrom(raw?: string | null): string {
  const s = (raw || "").trim();
  if (!s) return "";
  const addr = s.match(/<([^>]+)>/)?.[1]?.trim() || s;
  return `WeeSubby <${addr}>`;
}

const SUPPORT_EMAIL = (Deno.env.get("SUPPORT_EMAIL") || "weesubby@gmail.com").trim().toLowerCase();

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader) return json({ error: "Please sign in again." }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const anonKey     = Deno.env.get("SUPABASE_ANON_KEY")!;

    const userClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error: userErr } = await userClient.auth.getUser();
    if (userErr || !user) return json({ error: "Please sign in again." }, 401);

    const admin = createClient(supabaseUrl, serviceKey);
    const { data: adminRow } = await admin.from("admins").select("user_id").eq("user_id", user.id).maybeSingle();
    if (!adminRow) return json({ error: "Only admins can reply to support tickets." }, 403);

    const payload = await req.json().catch(() => ({}));
    const ticketId = Number(payload.ticketId);
    const message = String(payload.body || "").trim().slice(0, 5000);
    if (!ticketId) return json({ error: "Missing ticket." }, 400);
    if (!message) return json({ error: "Write a reply first." }, 400);

    const { data: ticket, error: tErr } = await admin.from("support_tickets").select("*").eq("id", ticketId).maybeSingle();
    if (tErr) return json({ error: tErr.message }, 500);
    if (!ticket) return json({ error: "That ticket no longer exists." }, 404);

    // Email first, so a failed send doesn't mark the ticket answered.
    const apiKey = Deno.env.get("RESEND_API_KEY");
    const from   = weesubbyFrom(Deno.env.get("MAIL_FROM"));
    if (!apiKey || !from) return json({ error: "Email isn't set up (RESEND_API_KEY / MAIL_FROM)." }, 500);

    // Answers to this email come back into WeeSubby (support-inbound-email) when
    // INBOUND_EMAIL_DOMAIN is set: the reply-to address carries the ticket id.
    // Without it, answers go to the support inbox as before.
    const inboundDomain = (Deno.env.get("INBOUND_EMAIL_DOMAIN") || "").trim().replace(/^@/, "");
    const replyTo = inboundDomain ? `WeeSubby Support <ticket-${ticket.id}@${inboundDomain}>` : SUPPORT_EMAIL;
    const subject = `Re: ${ticket.subject} [Ticket #${ticket.id}]`;
    const html = `
<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f6fa;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f6fa;padding:24px 12px;">
  <tr><td align="center">
    <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border-radius:12px;">
      <tr><td style="padding:24px 24px 8px;">
        <h1 style="color:#0f172a;font-size:20px;margin:0 0 12px;">WeeSubby Support</h1>
        <div style="color:#0f172a;font-size:15px;line-height:1.6;white-space:pre-wrap;">${escape(message)}</div>
      </td></tr>
      <tr><td style="padding:16px 24px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f1f5f9;border-radius:10px;">
          <tr><td style="padding:14px;">
            <div style="color:#64748b;font-size:12px;font-weight:700;letter-spacing:1px;margin-bottom:6px;">YOUR REQUEST</div>
            <div style="color:#0f172a;font-weight:600;font-size:14px;">${escape(ticket.subject)}</div>
            <div style="color:#475569;font-size:14px;margin-top:6px;white-space:pre-wrap;">${escape(ticket.body)}</div>
          </td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:0 24px 24px;color:#94a3b8;font-size:12px;">Reply to this email to answer us.</td></tr>
    </table>
  </td></tr>
</table>
</body></html>`.trim();
    const text = `${message}\n\n---\nYour request: ${ticket.subject}\n${ticket.body}\n\nReply to this email to answer us.`;

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [ticket.email], subject, html, text, reply_to: replyTo }),
    });
    if (!res.ok) {
      console.error("reply email failed:", res.status, await res.text());
      return json({ error: "The email couldn't be sent. Please try again." }, 502);
    }

    const now = new Date().toISOString();
    const { data: reply, error: rErr } = await admin.from("support_ticket_replies")
      .insert({ ticket_id: ticket.id, admin_id: user.id, admin_email: user.email, body: message, emailed: true })
      .select().single();
    if (rErr) return json({ error: rErr.message }, 500);
    await admin.from("support_tickets").update({ replied_at: now }).eq("id", ticket.id);

    return json({ reply, replied_at: now }, 200);
  } catch (err) {
    console.error("reply-support-ticket error:", err);
    return json({ error: String(err) }, 500);
  }
});

function escape(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
}
