// Reads a receipt photo with Claude and returns dishes and charges as JSON.
// POST { bill, token, image (base64 JPEG) } → { items, fees, subtotal, total }
// Needs the secret ANTHROPIC_API_KEY; without it the app falls back to on-phone reading.
import Anthropic from "npm:@anthropic-ai/sdk@1.14.0";
import { zodOutputFormat } from "npm:@anthropic-ai/sdk@1.14.0/helpers/zod";
import { z } from "npm:zod@4.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.119.2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const Receipt = z.object({
  items: z.array(z.object({
    name: z.string(),
    qty: z.number(),
    price: z.number(),
  })),
  charges: z.array(z.object({
    name: z.string(),
    rate: z.number().nullable(),
    amount: z.number().nullable(),
  })),
  subtotal: z.number().nullable(),
  total: z.number().nullable(),
  readable: z.boolean(),
});

const PROMPT = `This is a photo of a restaurant bill (a printed receipt, or a till or tablet screen), usually from Malaysia. Read it exactly as printed.

items: every ordered line, top to bottom.
- name: the dish as printed, without the menu code in front (drop "S06", "P11.", "D28"). Keep words that wrap onto the next line, like "(Chicken)". Add-ons or set drinks printed underneath on "- " lines join the dish with " + ", e.g. "Butter Chicken Rice + Pandan Lemongrass".
- qty: the quantity column, 1 if none is printed.
- price: the line's amount in ringgit as printed for that line (for qty above 1 this is usually the line total, not the unit price).
charges: every line between the dishes and the final total that changes the amount, in printed order: service charge or service fee, SST, GST or other tax, discounts (negative amount), rounding, takeaway or packaging fees. name is the label without the percentage ("Service charge", "SST"). rate is the percentage if one is printed (10 for "10%"), otherwise null. amount is the printed amount, otherwise null. Leave out lines that are zero.
subtotal: the amount before charges ("Subtotal", "Gross total", "Sub total"). total: the final amount to pay. Use null if not printed.
Ignore the shop header, table, order numbers, dates, payment method, cash, change, "Unpaid" and member details.
Never guess a digit you cannot see: if the bill is too blurry or cut off to read the prices, set readable to false.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "POST only" });
  if (!Deno.env.get("ANTHROPIC_API_KEY")) return reply(503, { error: "not_configured" });

  let body: { bill?: string; token?: string; image?: string };
  try { body = await req.json(); } catch { return reply(400, { error: "bad_json" }); }
  const { bill, token, image } = body;
  if (!bill || !token || !image || image.length > 6_000_000) return reply(400, { error: "bad_request" });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: allow, error } = await db.rpc("pax_scan_allow", { p_id: bill, p_token: token });
  if (error) return reply(500, { error: "db" });
  if (allow !== "ok") return reply(403, { error: allow });

  const client = new Anthropic();
  try {
    const response = await client.messages.parse({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { format: zodOutputFormat(Receipt), effort: "medium" },
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } },
          { type: "text", text: PROMPT },
        ],
      }],
    });
    if (response.stop_reason === "refusal") return reply(422, { error: "refused" });
    const r = response.parsed_output;
    if (!r) return reply(502, { error: "unparsed" });
    if (!r.readable) return reply(422, { error: "unreadable" });
    return reply(200, {
      items: r.items.filter((i) => i.price > 0).map((i) => ({ name: i.qty > 1 ? `${i.name} ×${i.qty}` : i.name, price: i.price })),
      fees: r.charges.filter((c) => c.rate != null || (c.amount != null && c.amount !== 0)),
      subtotal: r.subtotal,
      total: r.total,
      usage: { input: response.usage.input_tokens, output: response.usage.output_tokens },
    });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return reply(429, { error: "busy" });
    if (e instanceof Anthropic.AuthenticationError) return reply(503, { error: "bad_key" });
    if (e instanceof Anthropic.APIError) return reply(502, { error: `api_${e.status}` });
    return reply(500, { error: "failed" });
  }
});
