import assert from "node:assert/strict";
import { compute } from "../site/split.js";
import { parseReceipt } from "../site/ocr.js";

const people = [{ id: "a", name: "Leon" }, { id: "b", name: "Mei" }, { id: "c", name: "Raj" }];
const items = [
  { id: "1", name: "Nasi lemak", price: 12 },
  { id: "2", name: "Teh ais", price: 3.5 },
  { id: "3", name: "Fish head curry", price: 45 },
  { id: "4", name: "Roti", price: 2 },
];
const claims = [["1", "a"], ["2", "b"], ["3", "a"], ["3", "b"], ["3", "c"]];
const base = { people, claims, doc: { items, charges: { svc: true, sst: true, round: true } } };

let r = compute(base);
assert.equal(r.subtotal, 62.5);
assert.equal(r.total, 72.88); // 62.5 × 1.1 × 1.06
assert.equal(r.unassigned, 2.33); // roti 2 × 1.166
const leon = r.people[0];
assert.equal(leon.pay, 31.5); // (12 + 15) × 1.166 = 31.48 → 31.50
assert.equal(r.people[2].pay, 17.5); // 15 × 1.166 = 17.49 → 17.50

// Loose change: others round down, loser covers the sen.
r = compute({ ...base, doc: { ...base.doc, stakes: { kind: "change" }, game: { loserId: "c" } } });
assert.equal(r.people[0].pay, 31); // 31.48 → 31
assert.equal(r.people[1].pay, 21); // (3.5+15) × 1.166 = 21.57 → 21
assert.equal(r.people[2].pay, 18.55); // 17.49 + .48 + .57 = 18.54 → 18.55

// Tax: loser pays everyone's fees.
r = compute({ ...base, doc: { ...base.doc, stakes: { kind: "tax" }, game: { loserId: "a" } } });
assert.equal(r.people[1].pay, 18.5);
assert.equal(r.people[2].pay, 15);

// Bounty RM 4: loser +4, two others −2 each.
r = compute({ ...base, doc: { ...base.doc, stakes: { kind: "bounty", amount: 4 }, game: { loserId: "b" } } });
assert.equal(r.people[1].pay, 25.55);
assert.equal(r.people[0].pay, 29.5);

const p = parseReceipt(`RESTORAN NASI KANDAR
Table 12  Pax 4
2 Teh Ais          5.00
Nasi Lemak Ayam   12.90
Roti Telur x2      4.40
Mee Goreng Mamak   9.50
Sub Total         31.80
Service Charge 10% 3.18
SST 6%             2.10
Rounding          -0.03
TOTAL             37.05
Cash              50.00`);
assert.deepEqual(p.items.map((i) => [i.name, i.price]), [
  ["Teh Ais ×2", 5], ["Nasi Lemak Ayam", 12.9], ["Roti Telur ×2", 4.4], ["Mee Goreng Mamak", 9.5],
]);
assert.equal(p.svc, true); assert.equal(p.sst, true); assert.equal(p.total, 37.05);
// Real Tesseract output with lost decimal points.
const q = parseReceipt("MAMAK BISTRO SS2\n\nTable: 7     Pax: 3\n\n3 TEH TARIK        750\n1 NASI GORENG KAMPUNG   i890\n1 MAGGI GORENG      8.50\n2 ROTI CANAI       3.00\n1 TOSAI MASALA       5.50\nSUBTOTAL             36.40\nSERVICE CHG 10%        3.64\nSST 6%                2.40\nTOTAL                42.45\n");
assert.deepEqual(q.items.map((i) => [i.name, i.price]), [
  ["Teh tarik ×3", 7.5], ["Nasi goreng kampung", 18.9], ["Maggi goreng", 8.5], ["Roti canai ×2", 3], ["Tosai masala", 5.5],
]);
assert.equal(q.subtotal, 36.4);
console.log("all split + parser tests pass");
