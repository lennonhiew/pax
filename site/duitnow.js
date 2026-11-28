// Puts the amount inside a DuitNow / EMV QR, so the payer's app fills it in by itself.
// The QR is a list of fields "ID, two-digit length, value"; field 54 is the amount, field 01 says
// static (11) or one-time (12), field 63 is a CRC checksum over everything before it.
// Only a payload whose checksum we can reproduce is changed; anything else is returned as it was.

export function crc16(s) {
  let crc = 0xffff;
  for (const b of new TextEncoder().encode(s)) {
    crc ^= b << 8;
    for (let k = 0; k < 8; k++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function fields(p) {
  const out = [];
  for (let i = 0; i < p.length;) {
    const id = p.slice(i, i + 2), len = Number(p.slice(i + 2, i + 4));
    if (!/^\d\d$/.test(id) || !Number.isInteger(len) || i + 4 + len > p.length) return null;
    out.push([id, p.slice(i + 4, i + 4 + len)]);
    i += 4 + len;
  }
  return out;
}
const field = (id, v) => id + String(v.length).padStart(2, "0") + v;

export function isEmv(p) {
  const f = typeof p === "string" && p.startsWith("000201") ? fields(p) : null;
  if (!f || f.at(-1)?.[0] !== "63") return false;
  return crc16(p.slice(0, -4)) === p.slice(-4).toUpperCase();
}

export function withAmount(p, amount) {
  if (!isEmv(p) || !(amount > 0)) return { payload: p, amount: false };
  const f = fields(p).filter(([id]) => id !== "63" && id !== "54");
  if (!f.some(([id, v]) => id === "53" && v === "458")) return { payload: p, amount: false }; // ringgit only
  const set = new Map(f);
  set.set("01", "12"); // one-time QR with a fixed amount
  set.set("54", (Math.round(amount * 100) / 100).toFixed(2));
  const body = [...set].sort(([a], [b]) => a.localeCompare(b)).map(([id, v]) => field(id, v)).join("") + "6304";
  return { payload: body + crc16(body), amount: true };
}
