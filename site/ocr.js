// Receipt photo → dish lines, read on the phone. A deep-learning reader (PaddleOCR) goes first; Tesseract,
// loaded from a CDN only if needed, is the backup.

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
      await w.setParameters({ tessedit_pageseg_mode: TUNE.psm, preserve_interword_spaces: "1" });
      return w;
    })().catch((e) => { workerP = null; throw e; });
  }
  return workerP;
}

// Settings tuned on real receipt photos (test/bench.mjs). LONG = target long side in pixels.
export const TUNE = { long: 2400, div: 32, t: 0.15, psm: "4" };

// Black and white with a local threshold (Bradley): each pixel is compared with the average of the
// area around it, so shadows and uneven light across a photo don't swallow the digits.
// d = RGBA bytes, changed in place. Pure, so the browser and the Node benchmark share it.
export function toBW(d, W, H, { div = TUNE.div, t = TUNE.t } = {}) {
  const sum = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      row += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + row;
    }
  }
  const r = Math.max(8, Math.round(Math.max(W, H) / div));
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
  return d;
}

export async function prepare(file) {
  const bmp = await createImageBitmap(file);
  const scale = TUNE.long / Math.max(bmp.width, bmp.height);
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const g = c.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, c.width, c.height);
  const img = g.getImageData(0, 0, c.width, c.height);
  toBW(img.data, c.width, c.height);
  g.putImageData(img, 0, 0);
  return c;
}
// Deep-learning reader: PaddleOCR (PP-OCRv6 tiny, 6.4 MB) on ONNX Runtime WebAssembly, all on the phone.
// On the two real test photos it read every price on the receipt and 6 of 7 on a till-screen photo,
// where Tesseract read 7 of 8 and 0 of 7 (test/bench-paddle.mjs vs test/bench.mjs).
let paddleP = null;
function paddle() {
  if (!paddleP) {
    paddleP = (async () => {
      const m = await import("./vendor/paddle.js");
      const here = new URL(".", import.meta.url);
      m.ort.env.wasm.wasmPaths = new URL("vendor/ort/", here).href;
      m.ort.env.wasm.numThreads = 1; // GitHub Pages can't enable cross-origin isolation for threads
      const s = new m.PaddleOcrService({
        model: {
          detection: new URL("models/PP-OCRv6_tiny_det.ort", here).href,
          recognition: new URL("models/PP-OCRv6_tiny_rec.ort", here).href,
          charactersDictionary: new URL("models/ppocrv6_tiny_dict.txt", here).href,
        },
        processing: { engine: "canvas-native" },
      });
      await s.initialize();
      return s;
    })().catch((e) => { paddleP = null; throw e; });
  }
  return paddleP;
}

// Big phone photos are shrunk first: the detector works at about this size anyway, and it is much faster.
async function photoCanvas(file, long = 1800) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, long / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  const g = c.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}

export async function readReceipt(file, onProgress) {
  try {
    onProgress?.(0.1, "Loading the reader, about 18 MB the first time");
    const [service, canvas] = await Promise.all([paddle(), photoCanvas(file)]);
    onProgress?.(0.5, "Reading every line");
    const { linesToText } = await import("./paddle-lines.js");
    const res = await service.recognize(canvas);
    const parsed = parseReceipt(linesToText(res.lines));
    if (parsed.items.length) return parsed;
  } catch (e) {
    console.warn("Deep-learning reader failed, using Tesseract", e);
  }
  // Fallback: Tesseract (older devices, or if the models could not load).
  onProgress?.(0.05, "Reading with the backup reader");
  const [w, canvas] = await Promise.all([worker((p) => onProgress?.(p, "Reading with the backup reader")), prepare(file)]);
  const { data } = await w.recognize(canvas);
  return parseReceipt(data.text);
}

const SKIP = /\b(sub\s*-?\s*total|total|subtotal|sst|gst|tax|service|svc|s\.?\s*charge|round|rounding|cash|change|tender|card|visa|master|debit|credit|balance|amount|amt|paid|tng|ewallet|duitnow|qr|invoice|receipt|table|tbl|pax|cashier|date|time|tel|phone|order|bill|no\.|thank|discount|disc|remarks?|notes?|jumlah|bayaran|tunai|baki)\b/i;
// A price at the end of the line, with or without "RM" in front ("RM17.70", "RM 17.70", "17.70").
const PRICE = /(?:\bRM\s?)?(-?\d{1,4}[.,]\d{2})\s*[A-Z*]{0,2}\s*$/;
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
  [/\b(sst|[5$]st|s[5$]t|gst|vat|service\s*tax|sales\s*tax|gov(t|ernment)?\.?\s*tax|tax)\b/i, "SST"],
  [/serv(ice)?\.?\s*(charge|chg|chrg|chge)|\bsvc\b|\bs\/c\b|\bsc\b|service/i, "Service charge"],
  [/\bdisc(ount)?\b|promo|voucher/i, "Discount"],
  [/round(ing)?|\brnd\b|\badj(ust(ment)?)?\b/i, "Rounding"],
  [/packag|take\s*-?\s*away|container|corkage|delivery|surcharge|cover\s*charge|plastic|pack(ing)?\s*fee|\bfee\b/i, null],
];
// "10%", and the OCR slip "10X" for it.
const PCT = /(\d{1,2}(?:[.,]\d{1,2})?)\s*[%Xx](?=\s|$)/;

function feeOf(line, m) {
  if (/tota|jumlah|cash|change|tender|balance|paid|bayaran/i.test(keyOf(line))) return null;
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
    else if (/\b([5$]st|s[5$]t)\b/i.test(line)) name = "SST";
    else if (/service\s*tax/i.test(line)) name = "Service tax";
    else name = "Tax";
  }
  return { name, rate, amount };
}

// Total and subtotal words are matched on a "key" of the line where look-alike characters are mapped back
// to letters, so OCR slips like "T0TAL", "Tota1" and "Tota|" still count. Malay receipts say "Jumlah".
const keyOf = (s) => s.toLowerCase().replace(/0/g, "o").replace(/[1|!]/g, "l").replace(/[5$]/g, "s");
const SUBTOTAL = /sub\s*-?\s*tota|gross\s*(tota|amount|amt)|food\s*tota|tota\w*\s*before|nett?\s*sales|jumlah\s*kecil|sub\s*amount/;
const TOTAL = /\b(grand\s*tota\w*|nett?\s*(tota\w*|amt|amount)|tota[li]\w*|tota|jumlah(\s*besar)?|amount\s*(due|payable)|balance\s*due|payable|bayaran|amaun|to\s*pay)\b/;
// Menu codes in front of names: "S06", "P11.", "D28", "A1)".
// Also with no space after the dot ("P1.Pad"), in lower case ("s03"), or with the letter read as 0 ("028").
const CODE = /^(?:[A-Za-z]{1,2}\d{1,3}[a-z]?(?:[.,)]\s*|\s+)|0\d{1,2}\s+)/;

function cleanName(s) {
  return s.replace(/[|]+/g, " ").replace(/\s+/g, " ")
    .replace(/^[^A-Za-z0-9(\u00C0-\uFFFF]+/, "").replace(/[^A-Za-z0-9)\u00C0-\uFFFF]+$/, "").trim();
}
const sentence = (s) => (s === s.toUpperCase() && /[A-Z]/.test(s) ? s[0] + s.slice(1).toLowerCase() : s);

export function parseReceipt(text) {
  const items = [];
  const found = { total: null, subtotal: null, fees: [] };
  let afterTotal = false;
  let last = null; // the dish on the line above, which a wrapped line or a "- add-on" belongs to
  for (let raw of text.split(/\r?\n/)) {
    const wide = raw.replace(/[_~`]+/g, " ").trim();
    const line = wide.replace(/\s+/g, " ");
    if (!line) continue;
    const m = price(wide);
    const key = keyOf(line);
    if (m && SUBTOTAL.test(key)) { found.subtotal = m.value; last = null; continue; }
    if (m && TOTAL.test(key)) { if (found.total == null) found.total = m.value; afterTotal = true; last = null; continue; }
    const fee = feeOf(line, m);
    if (fee) {
      // Tax summaries printed under the total repeat the SST line; keep the first of each.
      // A zero line ("Bill rounding RM0.00") changes nothing, so it is left out.
      if (!afterTotal && !(fee.amount === 0 && fee.rate == null) && !found.fees.some((f) => f.name === fee.name)) found.fees.push(fee);
      last = null;
      continue;
    }
    if (afterTotal) continue;
    if (!m) {
      // A line with no price right under a dish continues it: "(Chicken)", "- Pandan Lemongrass", "Chicken".
      if (last && line.length <= 40 && !SKIP.test(line) && /[A-Za-z]/.test(line)) {
        const bit = cleanName(line.replace(/^[-+*•]\s*/, ""));
        if (!bit || /^re?m\w{2,4}s?$/i.test(bit)) continue; // "Remark" (and OCR slips like "Remsrk") is a label, not an add-on
        if (/^[-+*•]/.test(line)) last.addons.push(sentence(bit));
        else if (/^\(/.test(line) || last.open) { last.name = `${last.name} ${sentence(bit)}`; last.open = false; }
        else last = null;
      }
      continue;
    }
    if (SKIP.test(line) || SKIP.test(keyOf(line))) { last = null; continue; }
    const value = m.value;
    if (!(value > 0) || value > 2000) { last = null; continue; }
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
    const open = /[-(]\s*$/.test(name); // the name runs on to the next line: "Pineapple Fried Rice -"
    // Photo noise before a menu code ("“3 P11. Butter…"), or a code that lost its letter ("2. Pineapple…").
    name = cleanName(name).replace(/^.{1,4}?\s(?=[A-Z]{1,2}\d{1,3}[.,)]\s)/, "").replace(CODE, "").replace(/^\d{1,2}[.,)]\s+(?=[A-Za-z])/, "");
    if (name.length < 2 || !/[A-Za-z\u00C0-\uFFFF]/.test(name)) { last = null; continue; }
    last = { name: sentence(name), qty, price: value, addons: [], open };
    items.push(last);
  }
  // Safety net for a total whose label could not be read: a "dish" that costs what the whole receipt (or its
  // subtotal) costs, or what the dishes above it add up to, with or without the usual charges, is flagged.
  // Flagged lines start unticked in the review so a real dish can still be kept with one tap.
  const near = (a, b) => b > 0 && Math.abs(a - b) <= Math.max(0.05, b * 0.002);
  let before = 0;
  items.forEach((it, i) => {
    const sumOthers = items.reduce((a, x) => a + (x === it ? 0 : x.price), 0);
    const isTotal = (found.total && near(it.price, found.total)) || (found.subtotal && near(it.price, found.subtotal));
    const isSum = i >= 2 && [1, 1.06, 1.08, 1.1, 1.16, 1.166, 1.188].some((k) => near(it.price, before * k));
    if (items.length >= 3 && it.price >= Math.max(...items.filter((x) => x !== it).map((x) => x.price)) && (isTotal || isSum) && it.price > sumOthers * 0.6) {
      it.suspect = true;
      if (found.total == null && !found.subtotal) found.total = it.price;
    }
    before += it.price;
  });
  return {
    items: items.map((it) => {
      const base = it.addons.length ? `${it.name} + ${it.addons.join(" + ")}` : it.name;
      return { name: it.qty > 1 ? `${base} ×${it.qty}` : base, price: it.price, ...(it.suspect ? { suspect: "total" } : {}) };
    }),
    ...found,
  };
}