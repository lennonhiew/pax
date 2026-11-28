// The only file that talks to Supabase. Reads and writes go through pax_* functions; live updates are a
// broadcast "changed" ping on the bill's channel, after which every phone refetches the bill.
import { CONFIG } from "./config.js";

const sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.anonKey, { auth: { persistSession: false } });

const ok = ({ data, error }) => {
  if (error) throw new Error(error.message.replace(/^.*?: /, ""));
  return data;
};

export const rid = (n) => {
  const a = "abcdefghijkmnpqrstuvwxyz23456789", b = crypto.getRandomValues(new Uint8Array(n));
  return [...b].map((x) => a[x % a.length]).join("");
};

let live = null;
const ping = () => live?.send({ type: "broadcast", event: "changed", payload: {} });

export async function getBill(id) { return ok(await sb.rpc("pax_get", { p_id: id })); }
export async function createBill(id, token, doc) { ok(await sb.rpc("pax_create", { p_id: id, p_token: token, p_doc: doc })); }
export async function saveDoc(id, token, doc) { ok(await sb.rpc("pax_save", { p_id: id, p_token: token, p_doc: doc })); ping(); }
export async function join(id, name) { const p = ok(await sb.rpc("pax_join", { p_id: id, p_name: name })); ping(); return p; }
export async function removePerson(id, token, person) { ok(await sb.rpc("pax_remove", { p_id: id, p_token: token, p_person: person })); ping(); }
export async function claim(id, items, people, on) {
  ok(await sb.rpc("pax_claim", { p_id: id, p_items: items, p_people: people, p_on: on })); ping();
}
export async function setStatus(id, person, status, token, amount) {
  ok(await sb.rpc("pax_status", { p_id: id, p_person: person, p_status: status, p_token: token || null, p_amount: amount ?? null })); ping();
}

export async function setResult(id, stakes, game) {
  ok(await sb.rpc("pax_result", { p_id: id, p_stakes: stakes, p_game: game })); ping();
}

// Calls onBill with fresh data whenever anyone at the table changes something.
export function watch(id, onBill, onLive) {
  let timer = null, busy = false, again = false, stopped = false;
  const refresh = async () => {
    if (busy) { again = true; return; }
    busy = true;
    let b, fetched = false;
    try { b = await getBill(id); fetched = true; } catch { onLive?.(false); }
    // A drawing error must surface, not be mistaken for a network drop.
    if (fetched && !stopped) { try { onBill(b); } catch (e) { console.error(e); } }
    busy = false;
    if (again) { again = false; refresh(); }
  };
  const soon = () => { clearTimeout(timer); timer = setTimeout(refresh, 80); };
  const ch = sb.channel("pax-" + id, { config: { broadcast: { self: false } } });
  ch.on("broadcast", { event: "changed" }, soon);
  ch.subscribe((s) => {
    if (s === "SUBSCRIBED") { onLive?.(true); refresh(); }
    else if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") onLive?.(false);
  });
  live = ch;
  refresh();
  const poll = setInterval(() => document.visibilityState === "visible" && refresh(), 12000);
  const onVis = () => document.visibilityState === "visible" && refresh();
  document.addEventListener("visibilitychange", onVis);
  return { refresh, stop() { stopped = true; clearInterval(poll); document.removeEventListener("visibilitychange", onVis); sb.removeChannel(ch); if (live === ch) live = null; } };
}
