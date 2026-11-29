// Supabase Edge Function: support-inbound-email
//
// Resend calls this (webhook event "email.received") when someone answers a
// WeeSubby support email. WeeSubby's support emails use a reply-to address of
// ticket-<id>@<INBOUND_EMAIL_DOMAIN>, so the answer lands here, gets attached to
// that ticket as a customer reply, and the ticket goes back into
// Admin → Support as new. An email that matches no ticket becomes a new ticket.
//
// Deploy with JWT verification OFF: Resend can't send a Supabase token.
// Authenticity comes from the Svix signature (secret RESEND_INBOUND_WEBHOOK_SECRET,
// the "whsec_..." signing secret shown on the webhook in Resend).
// Needs RESEND_API_KEY with permission to read received emails.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPPORT_EMAIL = (Deno.env.get("SUPPORT_EMAIL") || "weesubby@gmail.com").trim().toLowerCase();

function weesubbyFrom(raw?: string | null): string {
  const s = (raw || "").trim();
  if (!s) return "";
  const addr = s.match(/<([^>]+)>/)?.[1]?.trim() || s;
  return `WeeSubby <${addr}>`;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const raw = await req.text();
  const secret = Deno.env.get("RESEND_INBOUND_WEBHOOK_SECRET")?.trim();
  if (!secret) {
    console.error("RESEND_INBOUND_WEBHOOK_SECRET is not set");
    return new Response("Not configured", { status: 500 }); // Resend retries
  }
  if (!(await validSignature(req.headers, raw, secret))) return new Response("Invalid signature", { status: 401 });

  // deno-lint-ignore no-explicit-any
  let event: any;
  try { event = JSON.parse(raw); } catch { return new Response("Bad JSON", { status: 400 }); }
  if (event?.type !== "email.received") return Response.json({ ignored: event?.type ?? "unknown" });

  const data = event.data ?? {};
  const emailId: string = data.email_id || data.id || "";
  const apiKey = Deno.env.get("RESEND_API_KEY");
  if (!emailId || !apiKey) {
    console.error("missing email id or RESEND_API_KEY", { emailId: !!emailId, apiKey: !!apiKey });
    return new Response("Missing email id or API key", { status: 500 });
  }

  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // Already saved (Resend retried the webhook)?
    const { data: seen } = await admin.from("support_ticket_replies").select("id").eq("inbound_email_id", emailId).maybeSingle();
    if (seen) return Response.json({ duplicate: true });

    // The webhook only carries metadata; fetch the message itself.
    const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) {
      console.error("fetch received email failed:", res.status, await res.text());
      return new Response("Couldn't fetch the email", { status: 502 });
    }
    const email = await res.json();

    const fromEmail = addressOf(email.from ?? data.from).toLowerCase();
    const subject = String(email.subject ?? data.subject ?? "(no subject)").slice(0, 200);
    const toList = [email.to, data.to, email.cc, data.cc].flat().filter(Boolean).map(String);
    const body = latestMessage(String(email.text ?? ""), String(email.html ?? "")).slice(0, 5000)
      || "(empty message)";

    // Which ticket? ticket-<id>@ in the recipients, else "[Ticket #<id>]" in the subject.
    let ticketId: number | null = null;
    for (const to of toList) {
      const m = to.match(/ticket-(\d+)@/i);
      if (m) { ticketId = Number(m[1]); break; }
    }
    if (!ticketId) {
      const m = subject.match(/\[Ticket #(\d+)\]/i);
      if (m) ticketId = Number(m[1]);
    }
    // deno-lint-ignore no-explicit-any
    let ticket: any = null;
    if (ticketId) {
      const { data: t } = await admin.from("support_tickets").select("*").eq("id", ticketId).maybeSingle();
      ticket = t;
    }

    let isNew = false;
    if (!ticket) {
      // No matching ticket: treat it as a new support request from this sender.
      if (!fromEmail) return Response.json({ ignored: "no sender" });
      const { data: t, error } = await admin.from("support_tickets")
        .insert({ user_id: null, email: fromEmail, subject: subject.replace(/^(re|fwd?):\s*/i, ""), body })
        .select().single();
      if (error) throw error;
      ticket = t;
      isNew = true;
    } else {
      const { error } = await admin.from("support_ticket_replies").insert({
        ticket_id: ticket.id, body, from_customer: true, from_email: fromEmail || ticket.email, inbound_email_id: emailId,
      });
      if (error) throw error;
      // Back into Admin → Support as needing an answer.
      await admin.from("support_tickets")
        .update({ replied_at: null, status: "open", resolved_at: null, resolved_by: null })
        .eq("id", ticket.id);
    }

    await alertAdmins(admin, ticket, body, fromEmail || ticket.email, isNew);
    console.log(`inbound email ${emailId}: ${isNew ? "new ticket" : "reply on ticket"} ${ticket.id}`);
    return Response.json({ ticketId: ticket.id, newTicket: isNew });
  } catch (err) {
    console.error("support-inbound-email error:", err);
    return new Response("Handler error", { status: 500 }); // Resend retries
  }
});

// "Name <a@b.com>" or "a@b.com" or { email } → "a@b.com"
// deno-lint-ignore no-explicit-any
function addressOf(v: any): string {
  if (!v) return "";
  if (typeof v === "object") return String(v.email || v.address || "");
  const s = String(v);
  return (s.match(/<([^>]+)>/)?.[1] || s).trim();
}

// Just what the person wrote, without the quoted earlier messages below it.
function latestMessage(text: string, html: string): string {
  let t = text.trim();
  if (!t && html) {
    t = html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div)>/gi, "\n").replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  }
  const lines = t.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1] ?? "";
    if (/^On .+wrote:\s*$/.test(line) || (/^On /.test(line) && /wrote:\s*$/.test(next))) break; // Gmail / Apple Mail
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;                                 // Outlook
    if (/^_{5,}\s*$/.test(line) && /^From:/i.test(next)) break;                                  // Outlook web
    if (/^From:\s.+/i.test(line) && /^(Sent|Date):/i.test(next)) break;
    if (/^>/.test(line)) continue;                                                                // quoted lines
    if (/^--\s*$/.test(line)) break;                                                              // standard signature divider
    out.push(line);
  }
  // Phone / mail-app signatures at the end ("Sent from my iPhone", "Get Outlook for iOS", ...).
  const SIGNATURE = /^(sent from (my |the )?.{0,40}|sent via .{0,40}|get outlook for (ios|android)|download outlook for (ios|android)|sent with .{0,30})$/i;
  while (out.length && (out[out.length - 1].trim() === "" || SIGNATURE.test(out[out.length - 1].trim()))) out.pop();
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// Svix webhook signature: HMAC-SHA256 of "<id>.<timestamp>.<body>" with the
// base64 secret after "whsec_"; the header holds space-separated "v1,<base64>".
async function validSignature(headers: Headers, body: string, secret: string): Promise<boolean> {
  const id = headers.get("svix-id"), ts = headers.get("svix-timestamp"), sigs = headers.get("svix-signature");
  if (!id || !ts || !sigs) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 5 * 60) return false; // replay window
  const keyBytes = secretBytes(secret);
  if (!keyBytes) return false;
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${body}`));
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));
  return sigs.split(" ").some(part => {
    const [version, sig] = part.split(",");
    return version === "v1" && sig && sameString(sig, expected);
  });
}

// The "whsec_..." secret as raw bytes. Forgiving about how it was pasted:
// surrounding quotes, spaces or line breaks, and base64url characters.
// Logs only the shape of a bad value, never the value itself.
function secretBytes(secret: string): Uint8Array | null {
  let s = secret.trim().replace(/^["']|["']$/g, "").trim();
  s = s.replace(/^whsec_/i, "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  try {
    return Uint8Array.from(atob(s), c => c.charCodeAt(0));
  } catch {
    const bad = [...new Set(s.replace(/[A-Za-z0-9+/=]/g, ""))].map(c => JSON.stringify(c)).join(" ");
    console.error(`RESEND_INBOUND_WEBHOOK_SECRET isn't a valid signing secret (${secret.length} characters, starts with "${secret.trim().slice(0, 6)}", unexpected characters: ${bad || "none"}). Copy it again from the webhook in Resend.`);
    return null;
  }
}

function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// deno-lint-ignore no-explicit-any
async function alertAdmins(admin: any, ticket: any, body: string, fromEmail: string, isNew: boolean) {
  const { data: admins } = await admin.from("admins").select("email");
  const recipients = [...new Set([SUPPORT_EMAIL, ...(admins || []).map((a: { email: string }) => String(a.email || "").toLowerCase())].filter(Boolean))];
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = weesubbyFrom(Deno.env.get("MAIL_FROM"));
  const appUrl = (Deno.env.get("APP_URL") || "").replace(/\/$/, "");
  if (!recipients.length || !apiKey || !from) return;
  const title = isNew ? "New support ticket (by email)" : "New reply on a support ticket";
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;padding:24px;">
  <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:24px;">
    <h2 style="color:#0f172a;margin:0 0 8px;">${esc(title)}</h2>
    <div style="color:#475569;font-size:14px;margin-bottom:12px;">From ${esc(fromEmail)} · ${esc(ticket.subject)}</div>
    <div style="background:#f1f5f9;border-radius:10px;padding:14px;color:#0f172a;font-size:14px;white-space:pre-wrap;">${esc(body)}</div>
    <p style="color:#0f172a;font-size:14px;margin:16px 0 12px;"><strong>Answer this in WeeSubby:</strong> Admin → Support.</p>
    ${appUrl ? `<p><a href="${appUrl}/admin" style="display:inline-block;background:#f59e0b;color:#0f172a;padding:12px 24px;text-decoration:none;border-radius:10px;font-weight:700;">Answer in WeeSubby →</a></p>` : ""}
    <p style="color:#94a3b8;font-size:12px;margin-top:24px;">Please don't reply to this email from your own address. Replying here goes to the WeeSubby support inbox, not to the person who asked.</p>
  </div></body></html>`;
  const text = `${title}\nFrom ${fromEmail} · ${ticket.subject}\n\n${body}\n\nAnswer this in WeeSubby: Admin → Support.${appUrl ? `\nOpen: ${appUrl}/admin` : ""}`;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: recipients, subject: `[Support] ${ticket.subject}`, html, text, reply_to: SUPPORT_EMAIL }),
  });
  if (!res.ok) console.error("admin alert failed:", res.status, await res.text());
}

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
