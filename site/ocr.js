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
  const img = g.getImageData(0, 0, c.width, c.height), d = img.data;
  let lo = 255, hi = 0;
  const lum = new Uint8ClampedArray(d.length / 4);
  for (let i = 0; i < lum.length; i++) {
    const v = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    lum[i] = v; if (v < lo) lo = v; if (v > hi) hi = v;
  }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < lum.length; i++) {
    const v = ((lum[i] - lo) / span) * 255;
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255;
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

export function parseReceipt(text) {
  const items = [];
  const found = { svc: false, sst: false, total: null, subtotal: null };
  for (let raw of text.split(/\r?\n/)) {
    const wide = raw.replace(/[_~`]+/g, " ").trim();
    const line = wide.replace(/\s+/g, " ");
    if (!line) continue;
    const m = price(wide);
    if (/service|svc|s\.?\s*charge/i.test(line)) found.svc = true;
    if (/\b(sst|service tax|tax)\b/i.test(line) && !/service charge/i.test(line)) found.sst = true;
    if (m && /\btotal\b/i.test(line) && !/sub/i.test(line)) found.total = m.value;
    if (m && /sub\s*-?\s*total/i.test(line)) found.subtotal = m.value;
    if (!m || SKIP.test(line)) continue;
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
    name = name.replace(/^[^A-Za-z0-9À-￿]+/, "").replace(/[^A-Za-z0-9)À-￿]+$/, "").trim();
    if (name.length < 2 || !/[A-Za-zÀ-￿]/.test(name)) continue;
    if (name === name.toUpperCase()) name = name[0] + name.slice(1).toLowerCase();
    items.push({ name: qty > 1 ? `${name} ×${qty}` : name, price: value });
  }
  return { items, ...found };
}
