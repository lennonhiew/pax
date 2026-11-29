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
// Real receipt 1 (RON Thai, thermal): menu codes, Qty column, set drinks on "- " lines, a wrapped name.
const ron = parseReceipt(`***This is not a receipts***
RON Thai
Tel.:+601131416100
75, Jalan PJS 11/7, Bandar Sunway
GST:
Table :R1
Order:35
Order type:Dine In
Create time:2026/10/13 21:18:29
Pax:1
Item                      Qty  Subt.
P11. Butter Chicken Rice    1   13.90
 - Pandan Lemongrass
P1. Pad Krapaw Chicken   Rice   1   10.90
 - Pandan Lemongrass
P11. Butter Chicken Rice    1   16.90
 - Green Thai Tea
P1. Pad Krapaw Chicken   Rice   1   13.90
 - Thai Tea
P2. Pineapple   Fried Rice -   1   11.90
Chicken
 - Pandan Lemongrass
Subtotal 67.50
Service fee 10% 6.75
Total 74.25
Unpaid:74.25
Member:LG`);
assert.deepEqual(ron.items.map((i) => [i.name, i.price]), [
  ["Butter Chicken Rice + Pandan Lemongrass", 13.9],
  ["Pad Krapaw Chicken Rice + Pandan Lemongrass", 10.9],
  ["Butter Chicken Rice + Green Thai Tea", 16.9],
  ["Pad Krapaw Chicken Rice + Thai Tea", 13.9],
  ["Pineapple Fried Rice Chicken + Pandan Lemongrass", 11.9],
]);
assert.equal(ron.subtotal, 67.5); assert.equal(ron.total, 74.25);
assert.deepEqual(ron.fees, [{ name: "Service charge", rate: 10, amount: 6.75 }]);
const ronFees = feesFromScan(ron.fees, ron.subtotal);
assert.equal(compute({ people: [{ id: "a" }], claims: [["1", "a"]], doc: { items: [{ id: "1", price: 67.5 }], fees: ronFees } }).total, 74.25);

// Photo noise seen when reading the RON Thai photo on a phone.
const noisy = parseReceipt("“3 P11. Butter Chicken Rice        1     16.90\n2. Pineapple Fried Rice   1   11.90");
assert.deepEqual(noisy.items.map((i) => i.name), ["Butter Chicken Rice", "Pineapple Fried Rice"]);

// What the on-phone deep-learning reader (PaddleOCR + paddle-lines.js) produced for the two photos.
const deepRon = parseReceipt(`Item     Qty Subt.
P11. Butter Chicken Rice     1 13.90
- Pandan LemongrasS
P1. Pad Krapaw chicken Rice 1     10.90
-Pandan Lemongrass
P1.Pad Krapaw Chicken Rice 1     13.90
P2. Pineapple Fried Rice -     1     11.90
Chicken
- Pandan Lemongrass
Subtotal 67.50
Service fee 10X 6.75
Total 74.25
Unaid:74.25`);
assert.deepEqual(deepRon.items.map((i) => i.name), ["Butter Chicken Rice + Pandan LemongrasS", "Pad Krapaw chicken Rice + Pandan Lemongrass",
  "Pad Krapaw Chicken Rice", "Pineapple Fried Rice Chicken + Pandan Lemongrass"]);
assert.deepEqual(deepRon.fees, [{ name: "Service charge", rate: 10, amount: 6.75 }]);
const deepPos = parseReceipt(`S06 Phad Prk Kaeng Katu Rad Khao RM17.70
(Chicken)
s03 Stir fled Tom Yum pastewthfy egg RM 19.70
(Beel)
028 Coconut Smoothie     RM 12.90
Remark
GroSs total     RM50.30
5ST 6%     RM43.02
SERVICE CHARGE 10%     8
Bil rounding
Total     RM58.35`);
assert.deepEqual(deepPos.items.map((i) => i.price), [17.7, 19.7, 12.9]);
assert.equal(deepPos.items[2].name, "Coconut Smoothie");
const deepPosFees = feesFromScan(deepPos.fees, deepPos.subtotal);
assert.deepEqual(deepPosFees.map((f) => [f.name, f.rate, !!f.compound]), [["SST", 6, false], ["Service charge", 10, false]]);
assert.equal(compute({ people: [{ id: "a" }], claims: [["1", "a"]], doc: { items: [{ id: "1", price: 50.3 }], fees: deepPosFees } }).total, 58.35);

// The browser run read "Remark" as a small-print "Remsrk": it must not become an add-on.
assert.deepEqual(parseReceipt("028 Coconu Smoothie     RM 12.90\n- Remsrk\nGroSs total     RM50.30").items.map((i) => i.name), ["Coconu Smoothie"]);

// Totals the reader garbled or wrote in Malay are not dishes.
for (const label of ["T0TAL", "Tota1", "Tota|", "TOTAL (RM)", "Grand Total", "Nett Amt", "JUMLAH", "Jumlah Besar", "Amount Due", "Total Payable"]) {
  const r = parseReceipt(`Nasi lemak 12.90\nTeh ais 3.50\nRoti canai 2.00\n${label}     18.40\nCash 20.00`);
  assert.deepEqual(r.items.map((i) => i.name), ["Nasi lemak", "Teh ais", "Roti canai"], label);
  assert.equal(r.total, 18.4, label);
}
const jk = parseReceipt("Nasi lemak 12.90\nTeh ais 3.50\nJumlah Kecil 16.40\nCukai SST 6% 0.98\nJumlah 17.38");
assert.equal(jk.subtotal, 16.4); assert.equal(jk.total, 17.38); assert.equal(jk.items.length, 2);
// A total line the reader could not read at all: flagged, not silently added.
const lost = parseReceipt("Nasi lemak 12.90\nTeh ais 3.50\nRoti canai 2.00\nXq7#     21.45");
assert.deepEqual(lost.items.map((i) => !!i.suspect), [false, false, false, true]); // 18.40 × 1.166 = 21.45
const lost2 = parseReceipt("Nasi lemak 12.90\nTeh ais 3.50\nRoti canai 2.00\nZzz     18.40");
assert.equal(lost2.items[3].suspect, "total");
// Real dishes are not flagged just for being the dearest.
assert.ok(parseReceipt("Teh ais 3.50\nRoti canai 2.00\nFish head curry 45.00").items.every((i) => !i.suspect));
// Dish names that only look like the word stay dishes.
assert.equal(parseReceipt("Potato wedges 8.90\nRoti telur 3.20").items.length, 2);

// Real receipt 2 (POS screen): leading qty, codes, "RM" before prices, "(Chicken)" wrapped,
// "Gross total" is the subtotal, SST listed before service and both on food only.
const pos = parseReceipt(`Table: T05 (68896)
1 S06 Phad Prik Kaeng Kati Raad Khao   RM17.70
(Chicken)
1 S03 Stir fried Tom Yum paste with fry egg   RM19.70
(Beef)
1 D28 Coconut Smoothie   RM12.90
Remark
Gross total   RM50.30
SST 6%   RM3.02
SERVICE CHARGE 10%   RM5.03
Bill rounding   RM0.00
Total   RM58.35`);
assert.deepEqual(pos.items.map((i) => [i.name, i.price]), [
  ["Phad Prik Kaeng Kati Raad Khao (Chicken)", 17.7],
  ["Stir fried Tom Yum paste with fry egg (Beef)", 19.7],
  ["Coconut Smoothie", 12.9],
]);
assert.equal(pos.subtotal, 50.3); assert.equal(pos.total, 58.35);
const posFees = feesFromScan(pos.fees, pos.subtotal);
assert.deepEqual(posFees.map((x) => [x.name, x.rate, x.compound]), [["SST", 6, false], ["Service charge", 10, false]]);
const posBill = { people: [{ id: "a", name: "You" }, { id: "b", name: "Friend" }], claims: [["s03", "a"], ["d28", "a"], ["s06", "b"]],
  doc: { items: [{ id: "s06", price: 17.7 }, { id: "s03", price: 19.7 }, { id: "d28", price: 12.9 }], fees: posFees, charges: { round: false } } };
const pr = compute(posBill);
assert.equal(pr.total, 58.35);
assert.equal(pr.people[0].pay, 37.82); // 32.60 × 1.16, as worked out by hand from the screen
// DuitNow QR with the amount filled in.
const { crc16, isEmv, withAmount } = await import("../site/duitnow.js");
assert.equal(crc16("123456789"), "29B1"); // CRC-16/CCITT-FALSE check value
const fld = (id, v) => id + String(v.length).padStart(2, "0") + v;
const body = fld("00", "01") + fld("01", "11") + fld("26", fld("00", "MY.COM.PAYNET") + fld("01", "TEST1234")) + fld("52", "0000") + fld("53", "458") + fld("58", "MY") + fld("59", "LEON TEST") + fld("60", "KUALA LUMPUR") + "6304";
const staticQr = body + crc16(body);
assert.equal(isEmv(staticQr), true);
assert.equal(isEmv(staticQr.slice(0, -1) + "0"), false); // broken checksum is left alone
const dyn = withAmount(staticQr, 37.8);
assert.equal(dyn.amount, true);
assert.ok(dyn.payload.includes("010212") && dyn.payload.includes("540537.80"));
assert.equal(isEmv(dyn.payload), true);
assert.equal(withAmount(dyn.payload, 12.5).payload.match(/54(\d\d)/)[0], "5405"); // re-amounting replaces 54
assert.deepEqual(withAmount("not a duitnow qr", 5), { payload: "not a duitnow qr", amount: false });
console.log("all split + parser tests pass");
