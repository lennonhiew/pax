// Small shared pieces: escaping, sheets, toast, haptics, QR drawing and reading.

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const buzz = (ms = 8) => navigator.vibrate?.(ms);
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// iOS Safari gives a programmatically focused field the cursor but no keyboard, and then ignores
// taps on it because it is "already focused". So on touch phones the person taps the field themselves.
export const touch = matchMedia("(pointer: coarse)").matches;
export function autofocus(el) { if (!touch && el) setTimeout(() => el.focus(), 350); }

// A file input must live in the page on iOS, or the chosen photo can be lost before it is read.
export function pickFile(capture) {
  return new Promise((ok) => {
    const i = document.createElement("input");
    i.type = "file"; i.accept = "image/*"; i.hidden = true;
    if (capture) i.capture = "environment";
    i.onchange = () => { ok(i.files[0] || null); i.remove(); };
    document.body.append(i);
    i.click();
  });
}

let toastTimer;
export function toast(text) {
  const t = $("#toast");
  t.textContent = text;
  t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), 2200);
}

// iOS-style bottom sheet. Returns the sheet element; close() resolves any pending promise.
export function sheet(html, { onClose, tall } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "sheet-wrap";
  wrap.innerHTML = `<div class="scrim"></div><section class="sheet${tall ? " tall" : ""}" role="dialog" aria-modal="true"><div class="grab"></div>${html}</section>`;
  $("#sheets").append(wrap);
  const el = $(".sheet", wrap);
  requestAnimationFrame(() => wrap.classList.add("open"));
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    wrap.classList.remove("open");
    setTimeout(() => wrap.remove(), 320);
    onClose?.();
  };
  el.close = close;
  $(".scrim", wrap).onclick = close;
  el.addEventListener("click", (e) => e.target.closest("[data-close]") && close());
  // Drag the grabber area down to dismiss.
  const grab = $(".grab", wrap);
  let y0 = null;
  const move = (e) => { if (y0 == null) return; const dy = Math.max(0, e.clientY - y0); el.style.transform = `translateY(${dy}px)`; };
  const up = (e) => {
    if (y0 == null) return;
    const dy = e.clientY - y0; y0 = null; el.style.transform = "";
    if (dy > 80) close();
  };
  grab.addEventListener("pointerdown", (e) => { y0 = e.clientY; grab.setPointerCapture(e.pointerId); });
  grab.addEventListener("pointermove", move);
  grab.addEventListener("pointerup", up);
  grab.addEventListener("pointercancel", up);
  return el;
}

export function confirmSheet(title, body, action, destructive = true) {
  return new Promise((ok) => {
    let done = false;
    const s = sheet(`
      <div class="sheet-body center">
        <h2 class="sheet-title">${esc(title)}</h2>
        <p class="sheet-note">${esc(body)}</p>
        <div class="stack">
          <button class="btn ${destructive ? "danger" : "primary"}" data-yes>${esc(action)}</button>
          <button class="btn plain" data-close>Cancel</button>
        </div>
      </div>`, { onClose: () => !done && ok(false) });
    $("[data-yes]", s).onclick = () => { done = true; ok(true); s.close(); };
  });
}

// Draws a QR for any text as crisp SVG. Uses the vendored qrcode-generator.
export function qrSvg(text, size = 220) {
  const q = window.qrcode(0, "M");
  q.addData(text, "Byte");
  q.make();
  const n = q.getModuleCount(), pad = 2, cell = 1;
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + pad} ${r + pad}h${cell}v${cell}h-${cell}z`;
  const v = n + pad * 2;
  return `<svg class="qr" width="${size}" height="${size}" viewBox="0 0 ${v} ${v}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${v}" height="${v}" fill="#fff"/><path d="${d}" fill="#111"/></svg>`;
}

// PNG of a QR with a caption, for "Save QR" (e-wallets scan from the photo gallery).
export async function qrPng(text, caption) {
  const q = window.qrcode(0, "M");
  q.addData(text, "Byte"); q.make();
  const n = q.getModuleCount(), cell = 16, pad = 64, w = n * cell + pad * 2, h = w + 72;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  g.fillStyle = "#111";
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) g.fillRect(pad + k * cell, pad + r * cell, cell, cell);
  g.font = "500 30px -apple-system, Segoe UI, Roboto, sans-serif";
  g.textAlign = "center";
  g.fillText(caption, w / 2, w + 24);
  return new Promise((ok) => c.toBlob(ok, "image/png"));
}

let jsqrP = null;
const loadJsQR = () => jsqrP ||= new Promise((ok, fail) => {
  const s = document.createElement("script");
  s.src = "vendor/jsQR.js"; s.onload = ok; s.onerror = fail;
  document.head.append(s);
});

// Reads the QR payload out of a screenshot or photo. Falls back to a small JPEG if no QR is found.
export async function readQr(file) {
  await loadJsQR();
  const bmp = await createImageBitmap(file);
  for (const max of [1400, 900, 2200]) {
    const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const res = window.jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: "attemptBoth" });
    if (res?.data) return { qr: res.data };
  }
  const s = Math.min(1, 640 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return { img: c.toDataURL("image/jpeg", 0.82) };
}

export function saveBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

export async function copy(text, msg = "Copied") {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { toast("Could not copy"); }
}
