// Pure bill maths. Amounts are kept in sen (integers) only at the very end; shares stay fractional
// so a dish split three ways never loses a sen until the final per-person rounding.

export const SVC = 0.10;
export const SST = 0.06;

export const r2 = (x) => Math.round(x * 100) / 100;
export const r5 = (x) => Math.round(r2(x) * 20) / 20; // Malaysian 5-sen rounding

// SST is charged on food plus service charge, as on most Malaysian receipts.
export function rate(charges = {}) {
  const s = charges.svc ? SVC : 0;
  const t = charges.sst ? SST : 0;
  return { s, t, mult: (1 + s) * (1 + t) };
}

/**
 * bill = { doc: { items, charges, stakes, game, payee }, people: [{id,name,status}], claims: [[itemId, personId]] }
 * returns { people: [{id, name, status, sub, fees, gross, pay, items:[{name, share, of}]}], subtotal, total, unassigned, unclaimed }
 */
export function compute(bill) {
  const doc = bill.doc || {};
  const items = doc.items || [];
  const { s, t, mult } = rate(doc.charges);
  const byItem = new Map(items.map((i) => [i.id, []]));
  for (const [itemId, personId] of bill.claims || []) byItem.get(itemId)?.push(personId);

  const people = (bill.people || []).map((p) => ({ ...p, sub: 0, items: [] }));
  const byId = new Map(people.map((p) => [p.id, p]));
  let subtotal = 0, unclaimed = 0;
  const unclaimedItems = [];
  for (const it of items) {
    const price = Number(it.price) || 0;
    subtotal += price;
    const who = (byItem.get(it.id) || []).filter((id) => byId.has(id));
    if (!who.length) { unclaimed += price; unclaimedItems.push(it); continue; }
    for (const id of who) {
      const p = byId.get(id);
      p.sub += price / who.length;
      p.items.push({ id: it.id, name: it.name, share: price / who.length, of: who.length });
    }
  }
  for (const p of people) {
    const svc = p.sub * s;
    const sst = (p.sub + svc) * t;
    p.fees = svc + sst;
    p.gross = p.sub + p.fees;
  }
  applyStakes(people, doc);
  const round = doc.charges?.round;
  for (const p of people) p.pay = round ? r5(p.due) : r2(p.due);
  return {
    people,
    subtotal: r2(subtotal),
    total: r2(subtotal * mult),
    unassigned: r2(unclaimed * mult),
    unclaimedItems,
    claimedBy: byItem,
    mult,
  };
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

export const STAKES = {
  change: { label: "Loose change", note: "Everyone rounds down to the ringgit. The loser covers all the sen" },
  tax: { label: "Tax and service", note: "The loser pays the whole table's service charge and SST" },
  bounty: { label: "Bounty", note: "The loser pays extra and everyone else pays that much less" },
  round: { label: "Next round", note: "Bill stays as it is. The loser buys the next round of drinks" },
};

export const money = (x) => (Number(x) || 0).toFixed(2);
