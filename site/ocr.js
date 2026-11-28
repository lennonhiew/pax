// Receipt photo → dish lines. Tesseract runs on the phone, loaded from a CDN the first time it is needed.

const TESS = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
let workerP = null;

function loadScript(src) {
  return new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = src; s.onload = ok; s.onerror = () => fail(new Error("Could not load the reader. Check your connection."));
    document.head.append(s);
  });
}

async function worker(onProgress) {
  if (!workerP) {
    workerP = (async () => {
      if (!window.Tesseract) await loadScript(TESS);
      const w = await window.Tesseract.createWorker("eng", 1, {
        logger: (m) => m.status === "recognizing text" && onProgress?.(m.progress),
      });
      await w.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" });
      return w;
    })().catch((e) => { workerP = null; throw e; });
  }
  return workerP;
}

// Greyscale, stretch contrast and cap the size so thermal print reads cleanly and fast.
export async function prepare(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, c.width, c.height);
  // Black and white with a local threshold (Bradley): each pixel is compared with the average of the
  // area around it, so shadows and uneven light across a photo don't swallow the digits.
  const W = c.width, H = c.height;
  const img = g.getImageData(0, 0, W, H), d = img.data;
  const sum = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      row += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + row;
    }
  }
  const r = Math.max(8, Math.round(Math.max(W, H) / 32)), t = 0.15;
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
      const area = (x1 - x0) * (y1 - y0);
      const s = sum[y1 * (W + 1) + x1] - sum[y0 * (W + 1) + x1] - sum[y1 * (W + 1) + x0] + sum[y0 * (W + 1) + x0];
      const i = (y * W + x) * 4;
      const v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      d[i] = d[i + 1] = d[i + 2] = v * area < s * (1 - t) ? 0 : 255;
      d[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

export async function readReceipt(file, onProgress) {
  const [w, canvas] = await Promise.all([worker(onProgress), prepare(file)]);
  const { data } = await w.recognize(canvas);
  return parseReceipt(data.text);
}

const SKIP = /\b(sub\s*-?\s*total|total|subtotal|sst|gst|tax|service|svc|s\.?\s*charge|round|rounding|cash|change|tender|card|visa|master|debit|credit|balance|amount|amt|paid|tng|ewallet|duitnow|qr|invoice|receipt|table|tbl|pax|cashier|date|time|tel|phone|order|bill|no\.|thank|discount|disc)\b/i;
const PRICE = /(-?\d{1,4}[.,]\d{2})\s*[A-Z*]{0,2}\s*$/;
// Thermal print often loses the dot: "TEH TARIK      750" or "i890". A right-hand column of 3–5
// digit-like characters after a wide gap is read as sen.
const NODOT = /\s{2,}([0-9iIl|oO]{3,5})\s*$/;
function price(line) {
  const m = line.match(PRICE);
  if (m) return { at: m.index, value: Number(m[1].replace(",", ".")) };
  const n = line.match(NODOT);
  if (!n) return null;
  const digits = n[1].replace(/[iIl|]/g, "1").replace(/[oO]/g, "0");
  return { at: n.index, value: Number(digits) / 100 };
}

// Extra charges, checked in this order ("Service tax" is a tax, not a service charge).
const FEES = [
  [/\b(sst|gst|vat|service\s*tax|sales\s*tax|gov(t|ernment)?\.?\s*tax|tax)\b/i, "SST"],
  [/serv(ice)?\.?\s*(charge|chg|chrg|chge)|\bsvc\b|\bs\/c\b|\bsc\b|service/i, "Service charge"],
  [/\bdisc(ount)?\b|promo|voucher/i, "Discount"],
  [/round(ing)?|\brnd\b|\badj(ust(ment)?)?\b/i, "Rounding"],
  [/packag|take\s*-?\s*away|container|corkage|delivery|surcharge|cover\s*charge|plastic|pack(ing)?\s*fee|\bfee\b/i, null],
];
const PCT = /(\d{1,2}(?:[.,]\d{1,2})?)\s*%/;

function feeOf(line, m) {
  if (/total|cash|change|tender|balance|paid/i.test(line)) return null;
  const hit = FEES.find(([re]) => re.test(line));
  if (!hit) return null;
  const p = line.match(PCT);
  const rate = p ? Number(p[1].replace(",", ".")) : null;
  let amount = m ? m.value : null;
  // "SST 6%" with no amount column: the 6 is the rate, not a price.
  if (amount != null && rate != null && p && line.lastIndexOf(p[0]) > line.length - p[0].length - 2) amount = null;
  if (rate == null && amount == null) return null;
  let name = hit[1];
  if (!name) {
    name = line.replace(PCT, "").replace(/-?\d{1,4}[.,]\d{2}.*$/, "").replace(/[^A-Za-z ]+/g, " ").replace(/\s+/g, " ").trim();
    name = name ? name[0].toUpperCase() + name.slice(1).toLowerCase() : "Charge";
  }
  if (name === "SST") {
    const label = line.match(/\b(sst|gst|vat)\b/i);
    if (label) name = label[1].toUpperCase();
    else if (/service\s*tax/i.test(line)) name = "Service tax";
    else name = "Tax";
  }
  return { name, rate, amount };
}

export function parseReceipt(text) {
  const items = [];
  const found = { total: null, subtotal: null, fees: [] };
  let afterTotal = false;
  for (let raw of text.split(/\r?\n/)) {
    const wide = raw.replace(/[_~`]+/g, " ").trim();
    const line = wide.replace(/\s+/g, " ");
    if (!line) continue;
    const m = price(wide);
    if (m && /\btotal\b/i.test(line) && !/sub/i.test(line)) { if (found.total == null) found.total = m.value; afterTotal = true; continue; }
    if (m && /sub\s*-?\s*total/i.test(line)) { found.subtotal = m.value; continue; }
    const fee = feeOf(line, m);
    if (fee) {
      // Tax summaries printed under the total repeat the SST line; keep the first of each.
      if (!afterTotal && !found.fees.some((f) => f.name === fee.name)) found.fees.push(fee);
      continue;
    }
    if (!m || afterTotal || SKIP.test(line)) continue;
    const value = m.value;
    if (!(value > 0) || value > 2000) continue;
    let name = wide.slice(0, m.at).replace(/[|]+/g, " ").replace(/\s+/g, " ").trim();
    let qty = 1;
    const q = name.match(/^(\d{1,2})\s*[xX@*]?\s+(.+)$/) || name.match(/^(.+?)\s+[xX@]\s*(\d{1,2})$/);
    if (q) {
      const a = /^\d+$/.test(q[1]) ? q[1] : q[2];
      name = /^\d+$/.test(q[1]) ? q[2] : q[1];
      qty = Number(a);
    }
    // Drop a trailing unit price ("Teh ais 2 2.50 5.00" → name "Teh ais", qty 2).
    name = name.replace(/\s+\d{1,4}[.,]\d{2}$/, "").replace(/\s+\d{1,2}$/, (s) => { if (qty === 1) qty = Number(s); return ""; });
    name = name.replace(/^[^A-Za-z0-9\u00C0-\uFFFF]+/, "").replace(/[^A-Za-z0-9)\u00C0-\uFFFF]+$/, "").trim();
    if (name.length < 2 || !/[A-Za-z\u00C0-\uFFFF]/.test(name)) continue;
    if (name === name.toUpperCase()) name = name[0] + name.slice(1).toLowerCase();
    items.push({ name: qty > 1 ? `${name} ×${qty}` : name, price: value });
  }
  return { items, ...found };
}