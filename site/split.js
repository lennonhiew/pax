// Pure bill maths. Shares stay fractional until the final per-person rounding, so a dish split
// three ways never loses a sen along the way.

export const r2 = (x) => Math.round(x * 100) / 100;
export const r5 = (x) => Math.round(r2(x) * 20) / 20; // Malaysian 5-sen rounding

/**
 * Extra charges on top of the dishes, in receipt order:
 *   { id, name, type: "pct", rate: 10, compound: false, on: true }   10% of the food
 *   { id, name, type: "pct", rate: 6, compound: true }               6% of food + every charge above it (SST on service)
 *   { id, name, type: "amt", amount: -5 }                             a fixed amount, like a discount, corkage or rounding
 * Every charge is shared in proportion to what each person ate, so shares always add up to the receipt.
 */
export function fees(doc = {}) {
  if (Array.isArray(doc.fees)) return doc.fees;
  const ch = doc.charges || {}; // bills made before the charges list existed
  const out = [];
  if (ch.svc) out.push({ id: "svc", name: "Service charge", type: "pct", rate: 10, compound: false, on: true });
  if (ch.sst) out.push({ id: "sst", name: "SST", type: "pct", rate: 6, compound: true, on: true });
  return out;
}

export const DEFAULT_FEES = () => [
  { id: "svc", name: "Service charge", type: "pct", rate: 10, compound: false, on: true },
  { id: "sst", name: "SST", type: "pct", rate: 6, compound: true, on: true },
];

export function feeLines(doc, subtotal) {
  let run = 0;
  return fees(doc).filter((f) => f.on !== false).map((f) => {
    const amt = f.type === "pct" ? ((Number(f.rate) || 0) / 100) * (subtotal + (f.compound ? run : 0)) : Number(f.amount) || 0;
    run += amt;
    return { ...f, amt };
  });
}

/**
 * bill = { doc: { items, fees, charges: { round }, stakes, game, payee }, people: [{id,name,status}], claims: [[itemId, personId]] }
 */
export function compute(bill) {
  const doc = bill.doc || {};
  const items = doc.items || [];
  const byItem = new Map(items.map((i) => [i.id, []]));
  for (const [itemId, personId] of bill.claims || []) byItem.get(itemId)?.push(personId);

  const people = (bill.people || []).map((p) => ({ ...p, sub: 0, items: [] }));
  const byId = new Map(people.map((p) => [p.id, p]));
  let subtotal = 0, unclaimed = 0;
  const unclaimedItems = [];
  const even = doc.mode === "even" && people.length > 0;
  for (const it of items) {
    const price = Number(it.price) || 0;
    subtotal += price;
    // Split evenly: every dish is shared by the whole table.
    const who = even ? people.map((p) => p.id) : (byItem.get(it.id) || []).filter((id) => byId.has(id));
    if (!who.length) { unclaimed += price; unclaimedItems.push(it); continue; }
    for (const id of who) {
      const p = byId.get(id);
      p.sub += price / who.length;
      p.items.push({ id: it.id, name: it.name, share: price / who.length, of: who.length });
    }
  }
  const lines = feeLines(doc, subtotal);
  const feeTotal = lines.reduce((a, l) => a + l.amt, 0);
  const mult = subtotal > 0 ? (subtotal + feeTotal) / subtotal : 1;
  for (const p of people) {
    p.fees = p.sub * (mult - 1);
    p.gross = p.sub + p.fees;
  }
  applyStakes(people, doc);
  applyTreats(people, doc);
  const round = doc.charges?.round;
  for (const p of people) {
    p.pay = round ? r5(p.due) : r2(p.due);
    // Paid earlier at a different amount: the bill changed since, so show the difference.
    p.diff = p.status !== "pending" && p.paid != null ? r2(p.pay - Number(p.paid)) : 0;
  }
  const total = r2(subtotal + feeTotal);
  return {
    people,
    lines,
    even,
    shareSum: r2(people.reduce((a, p) => a + p.pay, 0)),
    subtotal: r2(subtotal),
    total,
    unassigned: r2(unclaimed * mult),
    unclaimedItems,
    claimedBy: byItem,
    mult,
  };
}

/**
 * Turns charge lines read off a receipt ({ name, rate?, amount? } in print order) into fees.
 * Works out whether a tax was charged on the service charge too, and recovers a round rate
 * when the receipt prints only the amount.
 */
export function feesFromScan(found, subtotal) {
  let run = 0;
  const out = [];
  found.forEach((f, i) => {
    const fee = { id: "f" + i + Math.random().toString(36).slice(2, 6), name: f.name, on: true };
    const sign = f.name === "Discount" ? -1 : 1;
    if (f.rate != null && subtotal > 0) {
      const rate = sign * Math.abs(f.rate);
      const plain = (rate / 100) * subtotal, comp = (rate / 100) * (subtotal + run);
      const compound = f.amount != null && run !== 0
        ? Math.abs(comp - f.amount) + 0.005 < Math.abs(plain - f.amount)
        : f.amount == null && /sst|gst|tax|vat/i.test(f.name) && run > 0;
      Object.assign(fee, { type: "pct", rate, compound });
    } else if (f.amount != null) {
      const amount = sign < 0 ? -Math.abs(f.amount) : f.amount;
      let pct = null;
      if (/service|sst|gst|tax|vat/i.test(f.name) && subtotal > 0) {
        // Try the rate on food alone and on food plus the charges above; prefer the usual rates.
        const usual = /service/i.test(f.name) ? [10, 5, 6, 8, 12, 15] : [6, 8, 10, 5];
        const tries = [false, true].map((compound) => {
          const r = (amount / (subtotal + (compound ? run : 0))) * 100;
          const rate = Math.round(r * 2) / 2;
          return { rate, compound, off: Math.abs(r - rate), usual: usual.includes(rate) };
        }).filter((x) => x.rate > 0 && x.off < 0.06);
        tries.sort((a, b) => b.usual - a.usual || a.off - b.off);
        if (tries[0]) pct = { rate: tries[0].rate, compound: tries[0].compound };
      }
      Object.assign(fee, pct ? { type: "pct", ...pct } : { type: "amt", amount });
    } else return;
    run += fee.type === "pct" ? (fee.rate / 100) * (subtotal + (fee.compound ? run : 0)) : fee.amount;
    out.push(fee);
  });
  return out;
}

// Who lost the game and what it costs them. The rest of the table gets the matching discount.
export function applyStakes(people, doc) {
  for (const p of people) p.due = p.gross;
  const loser = people.find((p) => p.id === doc.game?.loserId);
  const kind = doc.stakes?.kind;
  if (!loser || !kind || kind === "round") return;
  const others = people.filter((p) => p !== loser && p.gross > 0);
  if (kind === "change") {
    for (const p of others) {
      const kept = Math.floor(r2(p.gross));
      loser.due += p.gross - kept;
      p.due = kept;
    }
  } else if (kind === "tax") {
    for (const p of others) { loser.due += p.fees; p.due = p.sub; }
  } else if (kind === "bounty" && others.length) {
    const amt = Number(doc.stakes.amount) || 0;
    loser.due += amt;
    for (const p of others) p.due -= amt / others.length;
  }
}

// "I'll treat you" (belanja): doc.treats = { guestId: hostId } moves the guest's whole share to the host.
export function applyTreats(people, doc) {
  const byId = new Map(people.map((p) => [p.id, p]));
  for (const [guestId, payerId] of Object.entries(doc.treats || {})) {
    const g = byId.get(guestId), t = byId.get(payerId);
    if (!g || !t || g === t || doc.treats[payerId]) continue; // no chains: a treated person can't treat
    t.due += g.due;
    (t.treating ||= []).push(g.name);
    g.treatedAmt = g.due;
    g.due = 0;
    g.treatedBy = t.name;
  }
}

export const STAKES = {
  change: { label: "Loose change", note: "Everyone rounds down to the ringgit. The loser covers all the sen" },
  tax: { label: "Tax and service", note: "The loser pays every extra charge on the whole table's bill" },
  bounty: { label: "Bounty", note: "The loser pays extra and everyone else pays that much less" },
  round: { label: "Next round", note: "Bill stays as it is. The loser buys the next round of drinks" },
};

export const money = (x) => (Number(x) || 0).toFixed(2);
export const signed = (x) => (x < 0 ? "−" : "") + money(Math.abs(x));
