import assert from "node:assert/strict";
import { compute, feesFromScan } from "../site/split.js";
import { parseReceipt } from "../site/ocr.js";

const people = [{ id: "a", name: "Leon" }, { id: "b", name: "Mei" }, { id: "c", name: "Raj" }];
const items = [
  { id: "1", name: "Nasi lemak", price: 12 },
  { id: "2", name: "Teh ais", price: 3.5 },
  { id: "3", name: "Fish head curry", price: 45 },
  { id: "4", name: "Roti", price: 2 },
];
const claims = [["1", "a"], ["2", "b"], ["3", "a"], ["3", "b"], ["3", "c"]];
// Old bills (charges flags) and new bills (fees list) must give the same numbers.
const legacy = { people, claims, doc: { items, charges: { svc: true, sst: true, round: true } } };
const modern = { people, claims, doc: { items, charges: { round: true }, fees: [
  { id: "s", name: "Service charge", type: "pct", rate: 10 },
  { id: "t", name: "SST", type: "pct", rate: 6, compound: true },
] } };

for (const base of [legacy, modern]) {
  let r = compute(base);
  assert.equal(r.subtotal, 62.5);
  assert.equal(r.total, 72.88); // 62.5 × 1.1 × 1.06
  assert.equal(r.unassigned, 2.33);
  assert.equal(r.people[0].pay, 31.5); // (12 + 15) × 1.166 = 31.48 → 31.50
  assert.equal(r.people[2].pay, 17.5);
  assert.deepEqual(r.lines.map((l) => +l.amt.toFixed(2)), [6.25, 4.13]);

  r = compute({ ...base, doc: { ...base.doc, stakes: { kind: "change" }, game: { loserId: "c" } } });
  assert.deepEqual(r.people.map((p) => p.pay), [31, 21, 18.55]);
  r = compute({ ...base, doc: { ...base.doc, stakes: { kind: "tax" }, game: { loserId: "a" } } });
  assert.deepEqual(r.people.slice(1).map((p) => p.pay), [18.5, 15]);
  r = compute({ ...base, doc: { ...base.doc, stakes: { kind: "bounty", amount: 4 }, game: { loserId: "b" } } });
  assert.deepEqual([r.people[1].pay, r.people[0].pay], [25.55, 29.5]);
}

// Discount, a flat fee and the receipt's own rounding are shared by what each person ate.
const extras = { people, claims: [...claims, ["4", "c"]], doc: { items, charges: {}, fees: [
  { id: "d", name: "Discount", type: "amt", amount: -6.45 },
  { id: "s", name: "Service charge", type: "pct", rate: 10 },
  { id: "t", name: "SST", type: "pct", rate: 8, compound: true },
  { id: "k", name: "Corkage", type: "amt", amount: 10 },
  { id: "x", name: "Off", type: "pct", rate: 50, on: false },
] } };
let r = compute(extras);
// 62.5 − 6.45 discount + 6.25 service (on food) + 8% SST on 62.30 + 10 corkage = 77.284
assert.equal(r.total, 77.28);
assert.equal(r.lines.length, 4);
assert.ok(Math.abs(r.people.reduce((a, p) => a + p.gross, 0) - 77.284) < 1e-9);

// Split evenly: claims are ignored, everyone pays a third, nothing is unassigned.
r = compute({ ...modern, doc: { ...modern.doc, mode: "even" } });
assert.equal(r.unassigned, 0);
assert.deepEqual(r.people.map((p) => p.pay), [24.3, 24.3, 24.3]); // 72.88 / 3 = 24.29 → 24.30

// Treat: Leon covers Raj, Raj pays nothing.
r = compute({ ...modern, doc: { ...modern.doc, treats: { c: "a" } } });
assert.equal(r.people[2].pay, 0);
assert.equal(r.people[2].treatedBy, "Leon");
assert.equal(r.people[0].pay, 48.95); // 31.48 + 17.49 = 48.97 → 48.95
// Paid earlier, bill changed since: show the difference.
r = compute({ ...modern, people: [{ id: "a", name: "Leon" }, { id: "b", name: "Mei", status: "paid", paid: 20 }, { id: "c", name: "Raj" }] });
assert.equal(r.people[1].diff, 1.55); // owes 21.55 now
assert.equal(r.shareSum, 70.55);

// Receipt reading.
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
assert.deepEqual(p.fees, [
  { name: "Service charge", rate: 10, amount: 3.18 },
  { name: "SST", rate: 6, amount: 2.1 },
  { name: "Rounding", rate: null, amount: -0.03 },
]);
assert.equal(p.total, 37.05); assert.equal(p.subtotal, 31.8);
const f = feesFromScan(p.fees, p.subtotal);
assert.deepEqual(f.map((x) => [x.type, x.rate ?? x.amount, !!x.compound]), [["pct", 10, false], ["pct", 6, true], ["amt", -0.03, false]]);
const bill = { people: [{ id: "a", name: "A" }], claims: [["1", "a"]], doc: { items: [{ id: "1", name: "All", price: 31.8 }], fees: f, charges: {} } };
assert.equal(compute(bill).total, 37.05); // matches the receipt to the sen

// Real Tesseract output with lost decimal points, plus a tax summary under the total.
const q = parseReceipt("MAMAK BISTRO SS2\n\nTable: 7     Pax: 3\n\n3 TEH TARIK        750\n1 NASI GORENG KAMPUNG   i890\n1 MAGGI GORENG      8.50\n2 ROTI CANAI       3.00\n1 TOSAI MASALA       5.50\nSUBTOTAL             36.40\nSERVICE CHG 10%        3.64\nSST 6%                2.40\nTOTAL                42.45\nTax summary\nSST 6%   40.04   2.40\n");
assert.deepEqual(q.items.map((i) => [i.name, i.price]), [
  ["Teh tarik ×3", 7.5], ["Nasi goreng kampung", 18.9], ["Maggi goreng", 8.5], ["Roti canai ×2", 3], ["Tosai masala", 5.5],
]);
assert.equal(q.subtotal, 36.4);
assert.equal(q.fees.length, 2);

// Amounts without a % sign, a discount and a takeaway fee.
const s = parseReceipt("Chicken rice        9.90\nIced lemon tea      4.50\nSubtotal           14.40\nMember discount 10% -1.44\nService charge      1.30\nGov tax 6%          0.86\nTakeaway fee        1.00\nTotal              16.12");
assert.deepEqual(s.fees.map((x) => [x.name, x.rate, x.amount]), [
  ["Discount", 10, -1.44], ["Service charge", null, 1.3], ["Tax", 6, 0.86], ["Takeaway fee", null, 1],
]);
const sf = feesFromScan(s.fees, s.subtotal);
assert.deepEqual(sf.map((x) => [x.type, x.rate ?? x.amount]), [["pct", -10], ["pct", 10], ["pct", 6], ["amt", 1]]);
assert.equal(compute({ people: [{ id: "a" }], claims: [["1", "a"]], doc: { items: [{ id: "1", price: 14.4 }], fees: sf } }).total, 16.12);
console.log("all split + parser tests pass");
