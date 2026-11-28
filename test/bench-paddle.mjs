// Deep-learning OCR (PaddleOCR via ppu-paddle-ocr) on the real receipt photos, scored the same way
// as the Tesseract benchmark. Run: node test/bench-paddle.mjs [--show]
import fs from "node:fs";
import { PaddleOcrService, V6_TINY_MODEL, V6_SMALL_MODEL } from "ppu-paddle-ocr";
import { parseReceipt } from "../site/ocr.js";
import { linesToText } from "../site/paddle-lines.js";

const DIR = new URL("../site/.fixtures/", import.meta.url);
const TRUTH = {
  ronthai: { prices: ["13.90", "10.90", "16.90", "13.90", "11.90", "67.50", "6.75", "74.25"], items: [["Butter Chicken", 13.9], ["Pad Krapaw", 10.9], ["Butter Chicken", 16.9], ["Pad Krapaw", 13.9], ["Pineapple", 11.9]], total: 74.25 },
  screen: { prices: ["17.70", "19.70", "12.90", "50.30", "3.02", "5.03", "58.35"], items: [["Phad Prik", 17.7], ["Tom Yum", 19.7], ["Coconut", 12.9]], total: 58.35 },
};
const show = process.argv.includes("--show");

const ENGINE = process.argv.includes("--canvas") ? "canvas-native" : "opencv";
for (const [label, model] of (show ? [["v6 tiny", V6_TINY_MODEL]] : [["v6 tiny", V6_TINY_MODEL], ["v6 small", V6_SMALL_MODEL]])) {
  const service = new PaddleOcrService({ model, processing: { engine: ENGINE } });
  await service.initialize();
  for (const name of Object.keys(TRUTH)) {
    const buf = fs.readFileSync(new URL(`${name}.webp`, DIR));
    const t0 = Date.now();
    const res = await service.recognize(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
    const ms = Date.now() - t0;
    const text = linesToText(res.lines);
    const t = TRUTH[name];
    const parsed = parseReceipt(text);
    const prices = t.prices.filter((p) => text.includes(p) || text.includes(p.replace(/^0/, ""))).length;
    const items = t.items.filter(([n, p]) => parsed.items.some((it) => Math.abs(it.price - p) < 0.001 && it.name.toLowerCase().includes(n.toLowerCase()))).length;
    console.log(`${label.padEnd(9)} ${name.padEnd(8)} prices ${prices}/${t.prices.length}  items ${items}/${t.items.length}  total ${parsed.total === t.total}  fees ${parsed.fees.length}  ${ms} ms`);
    if (show) console.log(text, "\n", JSON.stringify({ items: parsed.items, fees: parsed.fees, subtotal: parsed.subtotal, total: parsed.total }), "\n");
  }
  await service.destroy();
}
