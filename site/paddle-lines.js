// Turns PaddleOCR's recognised words (each with a box) back into receipt rows.
// - Rows are grouped by each word's vertical centre with a tight tolerance, so a small "- add-on" line
//   squeezed between two dishes stays its own row instead of merging into the next dish.
// - Words far to the left of the receipt's own column (a QR card or screen chrome beside the bill)
//   are dropped.
// - A wide gap between words becomes a run of spaces, so columns survive for the parser.
const PRICE = /\d+[.,]\d{2}\s*$/;

export function wordsToText(words) {
  const ws = (words || []).filter((w) => w.text && w.text.trim() && w.box)
    .map((w) => ({ t: w.text.trim(), x: w.box.x, y: w.box.y, w: w.box.width, h: w.box.height, cy: w.box.y + w.box.height / 2 }))
    .sort((a, b) => a.cy - b.cy);
  const rows = [];
  for (const w of ws) {
    const row = rows.at(-1);
    if (row && Math.abs(w.cy - row.cy) <= 0.4 * Math.min(w.h, row.h)) {
      row.words.push(w);
      row.cy = row.words.reduce((a, x) => a + x.cy, 0) / row.words.length;
      row.h = Math.max(row.h, w.h);
    } else rows.push({ cy: w.cy, h: w.h, words: [w] });
  }
  for (const r of rows) r.words.sort((a, b) => a.x - b.x);

  // The receipt's left edge: where rows that end in a price usually start (median, so stray words don't move it).
  const starts = rows.filter((r) => PRICE.test(r.words.at(-1).t)).map((r) => r.words[0].x).sort((a, b) => a - b);
  const left = starts.length >= 2 ? starts[Math.floor(starts.length / 2)] : -Infinity;
  const median = (a) => a.slice().sort((p, q) => p - q)[Math.floor(a.length / 2)] || 0;
  const hMed = median(ws.map((w) => w.h)) || 10;
  const margin = hMed * 3;

  // Add-ons ("- Pandan Lemongrass") are printed smaller than the dishes; when the dash is lost, the size says it.
  const rowH = (r) => median(r.words.map((w) => w.h));
  const typical = median(rows.filter((r) => PRICE.test(r.words.at(-1).t)).map(rowH)) || hMed;

  return rows.map((r) => {
    const kept = r.words.filter((w) => w.x + w.w >= left - margin);
    let out = kept.length && !PRICE.test(kept.at(-1).t) && !/^[-–(]/.test(kept[0].t) && rowH(r) < typical * 0.8 ? "- " : "";
    kept.forEach((w, i) => {
      if (i) {
        const prev = kept[i - 1];
        out += w.x - (prev.x + prev.w) > Math.max(prev.h, w.h) * 1.2 ? "     " : " ";
      }
      out += w.t;
    });
    return out;
  }).filter(Boolean).join("\n");
}

// Same, from the line-grouped result shape (lines of words).
export const linesToText = (lines) => wordsToText((lines || []).flat());
