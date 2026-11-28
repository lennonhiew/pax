// Tunes receipt reading on real photos in site/.fixtures (kept out of git: they hold real shop and
// member details). Scores how many of the true prices each setting recovers.
// Run: node test/bench.mjs            (grid search)
//      node test/bench.mjs --show     (current settings: raw text + parsed result per photo)
import fs from "node:fs";
import sharp from "sharp";
import { createWorker } from "tesseract.js";
import { toBW, parseReceipt, TUNE } from "../site/ocr.js";

const DIR = new URL("../site/.fixtures/", import.meta.url);
export const TRUTH = {
  ronthai: {
    prices: ["13.90", "10.90", "16.90", "13.90", "11.90", "67.50", "6.75", "74.25"],
    items: [["Butter Chicken Rice", 13.9], ["Pad Krapaw Chicken Rice", 10.9], ["Butter Chicken Rice", 16.9], ["Pad Krapaw Chicken Rice", 13.9], ["Pineapple Fried Rice", 11.9]],
    total: 74.25,
    crop: { left: 225, top: 0, width: 590, height: 1280 },
  },
  screen: {
    prices: ["17.70", "19.70", "12.90", "50.30", "3.02", "5.03", "58.35"],
    items: [["Phad Prik Kaeng", 17.7], ["Tom Yum", 19.7], ["Coconut Smoothie", 12.9]],
    total: 58.35,
    crop: { left: 262, top: 240, width: 245, height: 390 },
  },
};

async function load(name, long, method, crop) {
  let src = fs.readFileSync(new URL(`${name}.webp`, DIR));
  if (crop) src = await sharp(src).extract(TRUTH[name].crop).toBuffer();
  const img = sharp(src).ensureAlpha();
  const meta = await img.metadata();
  const s = long / Math.max(meta.width, meta.height);
  const { data, info } = await img.resize(Math.round(meta.width * s), Math.round(meta.height * s), { kernel: "lanczos3" }).raw().toBuffer({ resolveWithObject: true });
  const d = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
  if (method === "gray") for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  else toBW(d, info.width, info.height, method);
  return sharp(Buffer.from(d.buffer, d.byteOffset, d.length), { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

export function score(name, text) {
  const t = TRUTH[name];
  const raw = t.prices.filter((p) => text.includes(p)).length;
  const parsed = parseReceipt(text);
  const items = t.items.filter(([n, p]) => parsed.items.some((it) => Math.abs(it.price - p) < 0.001 && it.name.toLowerCase().includes(n.toLowerCase().split(" ")[0]))).length;
  return { raw, items, total: parsed.total === t.total, parsed };
}

const w = await createWorker("eng");
if (process.argv.includes("--show")) {
  for (const name of Object.keys(TRUTH)) {
    await w.setParameters({ tessedit_pageseg_mode: TUNE.psm, preserve_interword_spaces: "1" });
    const { data } = await w.recognize(await load(name, TUNE.long, { div: TUNE.div, t: TUNE.t }));
    const s = score(name, data.text);
    console.log(`\n=== ${name}: prices ${s.raw}/${TRUTH[name].prices.length}, items ${s.items}/${TRUTH[name].items.length}, total ${s.total}\n${data.text}`);
    console.log(JSON.stringify({ items: s.parsed.items, fees: s.parsed.fees, subtotal: s.parsed.subtotal, total: s.parsed.total }, null, 1));
  }
} else {
  const rows = [];
  for (const crop of [false, true])
    for (const long of [1800, 2400, 3200])
      for (const method of ["gray", { div: 24, t: 0.1 }, { div: 32, t: 0.15 }, { div: 48, t: 0.15 }])
        for (const psm of ["4", "6"]) {
          await w.setParameters({ tessedit_pageseg_mode: psm, preserve_interword_spaces: "1" });
          let raw = 0, items = 0;
          const per = [];
          for (const name of Object.keys(TRUTH)) {
            const { data } = await w.recognize(await load(name, long, method, crop));
            const s = score(name, data.text);
            raw += s.raw; items += s.items; per.push(`${name} ${s.raw}/${TRUTH[name].prices.length} items ${s.items}`);
          }
          const label = `${crop ? "crop " : "full "}${long} ${method === "gray" ? "gray" : `bw${method.div}/${method.t}`} psm${psm}`;
          rows.push({ label, raw, items });
          console.log(label.padEnd(28), "prices", raw, "items", items, "|", per.join(", "));
        }
  rows.sort((a, b) => b.raw + b.items - (a.raw + a.items));
  console.log("\nBest:", rows.slice(0, 6).map((r) => `${r.label} (prices ${r.raw}, items ${r.items})`).join("; "));
}await w.terminate();
