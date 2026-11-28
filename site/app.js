import * as api from "./api.js";
import { compute, money, signed, STAKES, fees as feeList, feeLines, feesFromScan, DEFAULT_FEES } from "./split.js";
import { icon } from "./icons.js";
import { esc, sheet, toast, buzz, $, $$, confirmSheet, qrSvg, qrPng, readQr, saveBlob, copy } from "./ui.js";
import { CONFIG } from "./config.js";

// ---------- Local memory: bills this phone has opened, the host token, who "me" is ----------
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("pax." + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("pax." + k, JSON.stringify(v)); } catch {} },
};
const local = (id) => store.get("bills", {})[id] || {};
const setLocal = (id, patch) => {
  const all = store.get("bills", {});
  all[id] = { ...all[id], ...patch, at: Date.now() };
  store.set("bills", all);
};

const S = { id: null, bill: null, calc: null, sel: new Set(), tab: "receipt", editing: false, live: true, watcher: null, pending: false };
const app = $("#app");
const isHost = () => !!local(S.id).token;
const meId = () => local(S.id).me;
const linkFor = (id) => (location.origin + location.pathname).replace(/index\.html$/, "") + "#/b/" + id;
const rm = (x) => "RM " + money(x);
const today = () => new Date().toLocaleDateString("en-MY", { day: "numeric", month: "short" });

// ---------- Routing ----------
function route() {
  const m = location.hash.match(/^#\/b\/([a-z0-9]{10,16})/);
  S.watcher?.stop(); S.watcher = null;
  if (!m) { S.id = null; S.bill = null; return home(); }
  S.id = m[1]; S.bill = null; S.sig = null; S.editing = false; S.tab = "receipt";
  S.sel = new Set(meId() ? [meId()] : []);
  app.innerHTML = `<div class="loading">${navBar("")}<p class="muted center pad">Opening bill</p></div>`;
  S.watcher = api.watch(S.id, (b) => {
    if (!b) { app.innerHTML = `${navBar("")}<div class="empty"><p class="lead">This bill no longer exists</p><a class="btn" href="#/">Back to bills</a></div>`; return; }
    const first = !S.bill;
    const sig = JSON.stringify(b);
    if (sig === S.sig) return;
    S.sig = sig;
    S.bill = b;
    if (!b.people.some((p) => p.id === meId())) { if (meId()) setLocal(S.id, { me: null }); }
    setLocal(S.id, { title: b.doc.title, total: compute(b).total });
    render();
    if (first && !meId()) whoAreYou();
  }, (on) => { S.live = on; const d = $(".live"); d && d.classList.toggle("off", !on); });
}
addEventListener("hashchange", route);

const TYPING = '#app input:not([type=checkbox]):not([type=radio]), #app textarea';
// Defer repaint while someone is typing, so a friend's tap never steals the cursor.
function render(force) {
  if (!force && document.activeElement?.matches?.(TYPING)) { S.pending = true; return; }
  S.pending = false;
  if (!S.bill) return;
  S.calc = compute(S.bill);
  const y = scrollY;
  app.innerHTML = billView();
  scrollTo(0, y);
}
document.addEventListener("focusout", () => setTimeout(() => S.pending && !document.activeElement?.matches?.(TYPING) && render(), 0));

// ---------- Home ----------
function home() {
  const bills = Object.entries(store.get("bills", {})).sort((a, b) => b[1].at - a[1].at).slice(0, 12);
  app.innerHTML = `
    <header class="nav"><span></span><span></span><span></span></header>
    <section class="hero">
      <h1 class="large">Pax</h1>
      <p class="lead">Split the bill at the table. Scan the receipt, everyone claims their dishes on their own phone and pays you by TNG or Maybank</p>
      ${sampleReceipt()}
      <button class="btn primary wide" data-new>${icon("plus")} New bill</button>
    </section>
    ${bills.length ? `<h3 class="group-label">Recent</h3>
    <div class="group">${bills.map(([id, b]) => `
      <a class="row" href="#/b/${id}">
        <span class="row-main"><span class="row-title">${esc(b.title || "Bill")}</span><span class="row-sub">${new Date(b.at).toLocaleDateString("en-MY", { day: "numeric", month: "short" })}${b.token ? " · You made this" : ""}</span></span>
        <span class="num">${b.total ? rm(b.total) : ""}</span>${icon("next", 18)}
      </a>`).join("")}</div>` : ""}
    <p class="foot">Friends open your link. Nothing to install</p>`;
  $("[data-new]").onclick = newBill;
}

function sampleReceipt() {
  return `<div class="paper-wrap sample" aria-hidden="true"><div class="paper">
    <p class="r-head">Restoran Pelita</p><p class="r-sub">Table 7 · 3 pax</p>
    <div class="r-line"><span>Nasi lemak ayam</span><span class="num">12.90</span></div>
    <div class="r-line"><span>Teh ais ×3</span><span class="num">7.50</span></div>
    <div class="r-line"><span>Roti telur</span><span class="num">3.20</span></div>
    <div class="r-rule"></div>
    <div class="r-line fee"><span>Service charge 10%</span><span class="num">2.36</span></div>
    <div class="r-line fee"><span>SST 6%</span><span class="num">1.56</span></div>
    <div class="r-line total"><span>Total</span><span class="num">27.52</span></div>
    <div class="sample-share"><span class="avatar">M</span><span class="row-main"><span class="row-title">Mei</span><span class="row-sub">Roti telur, teh ais</span></span><span class="num">RM 6.65</span>${PAID_BADGE}</div>
  </div></div>`;
}

function newBill() {
  const s = sheet(`
    <div class="sheet-body">
      <h2 class="sheet-title">New bill</h2>
      <label class="field"><span>Your name</span><input name="me" autocomplete="given-name" maxlength="24" value="${esc(store.get("name", ""))}" placeholder="Leon"></label>
      <label class="field"><span>Where</span><input name="title" maxlength="40" placeholder="Restoran Pelita"></label>
      <p class="sheet-note">You paid the restaurant, so friends pay you. You can change who collects later</p>
      <button class="btn primary wide" data-go>Create bill</button>
    </div>`);
  const name = $("[name=me]", s), title = $("[name=title]", s);
  setTimeout(() => (name.value ? title : name).focus(), 350);
  $("[data-go]", s).onclick = async (e) => {
    const n = name.value.trim();
    if (!n) return name.focus();
    e.target.disabled = true;
    try {
      const id = api.rid(10), token = api.rid(28);
      const doc = {
        title: title.value.trim() || `Dinner · ${today()}`,
        created: Date.now(),
        items: [],
        charges: { round: true },
        fees: DEFAULT_FEES(),
        stakes: { kind: "change", amount: 3 },
        game: null,
        payee: { ...store.get("payee", {}), personId: null },
      };
      await api.createBill(id, token, doc);
      const me = await api.join(id, n);
      doc.payee.personId = me.id;
      await api.saveDoc(id, token, doc);
      store.set("name", n);
      setLocal(id, { token, me: me.id, title: doc.title });
      s.close();
      location.hash = "#/b/" + id;
      setTimeout(() => { S.editing = true; render(); }, 600);
    } catch (err) { toast(err.message); e.target.disabled = false; }
  };
}

// ---------- Bill ----------
function navBar(title, right = "") {
  return `<header class="nav"><a class="nav-btn" href="#/" aria-label="All bills">${icon("back", 22)}<span>Bills</span></a><span class="nav-title">${esc(title)}</span><span class="nav-right">${right}</span></header>`;
}

function billView() {
  const { doc, people } = S.bill, c = S.calc;
  const me = c.people.find((p) => p.id === meId());
  const payee = c.people.find((p) => p.id === doc.payee?.personId);
  return `
    ${navBar(doc.title, `<button class="nav-btn icon" data-share aria-label="Invite">${icon("share", 22)}</button>`)}
    <div class="status ${c.unassigned > 0 ? "warn" : ""}">
      <span>${c.unassigned > 0 ? `Unassigned <b class="num">${rm(c.unassigned)}</b>` : doc.items.length ? "Every dish is claimed" : "No dishes yet"}</span>
      <span class="muted">Total <b class="num">${rm(c.total)}</b><i class="live${S.live ? "" : " off"}" title="Live"></i></span>
    </div>
    <div class="seg" role="tablist">
      <button role="tab" class="${S.tab === "receipt" ? "on" : ""}" data-tab="receipt">Receipt</button>
      <button role="tab" class="${S.tab === "split" ? "on" : ""}" data-tab="split">Split${doc.game?.loserId ? " · played" : ""}</button>
    </div>
    ${S.tab === "receipt" ? receiptTab(c, people) : splitTab(c, payee)}
    <div class="dock-space"></div>
    ${dock(me, payee)}`;
}

function chips(people) {
  return `<div class="chips-wrap"><p class="hint">${S.sel.size > 1 ? `Tap a dish to share it between ${S.sel.size}` : "Claiming for"}</p>
    <div class="chips" role="group">${people.map((p) => `<button class="chip${S.sel.has(p.id) ? " on" : ""}" data-person="${p.id}">${esc(p.name)}${p.id === meId() ? '<span class="you">you</span>' : ""}</button>`).join("")}
      <button class="chip add" data-add-person>${icon("plus", 16)} Add</button></div></div>`;
}

function receiptTab(c, people) {
  const { doc } = S.bill;
  const host = isHost();
  const head = `<div class="r-top"><p class="r-head">${esc(doc.title)}</p><p class="r-sub">${new Date(doc.created || Date.now()).toLocaleString("en-MY", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · ${people.length} pax</p>
    ${host ? `<button class="text-btn" data-edit>${S.editing ? "Done" : "Edit"}</button>` : ""}</div>`;

  if (S.editing && host) return `<div class="paper-wrap"><div class="paper">${head}${editRows(doc)}</div></div>${chargesEditor(doc)}`;

  const rows = doc.items.map((it) => {
    const who = c.claimedBy.get(it.id) || [];
    const names = who.map((id) => S.bill.people.find((p) => p.id === id)?.name).filter(Boolean);
    const mine = S.sel.size && [...S.sel].every((id) => who.includes(id));
    return `<button class="r-item${mine ? " mine" : ""}${who.length ? "" : " open"}" data-item="${it.id}">
      <span class="tick">${mine ? icon("check", 16) : ""}</span>
      <span class="r-name">${esc(it.name)}</span><span class="num">${money(it.price)}</span>
      <span class="r-who">${names.length ? esc(names.join(", ")) : "Nobody yet"}</span>
      <span class="r-each num">${who.length > 1 ? `${money(it.price / who.length)} each` : ""}</span>
    </button>`;
  }).join("");

  const empty = !doc.items.length ? `<div class="r-empty">${host
    ? `<p>Add the dishes from the receipt</p><div class="row-btns"><button class="btn primary" data-scan>${icon("camera")} Scan receipt</button><button class="btn" data-manual>Type them in</button></div>`
    : `<p>Waiting for ${esc(S.bill.people.find((p) => p.id === doc.payee?.personId)?.name || "the host")} to add the dishes</p>`}</div>` : "";

  const diff = doc.receiptTotal ? c.total - doc.receiptTotal : 0;
  return `${people.length ? chips(people) : ""}
    <div class="paper-wrap"><div class="paper">
      ${head}${rows}${empty}
      ${doc.items.length ? `<div class="r-rule"></div>
      <div class="r-line"><span>Subtotal</span><span class="num">${money(c.subtotal)}</span></div>
      ${c.lines.map((l) => `<div class="r-line fee"><span>${esc(feeLabel(l))}</span><span class="num">${signed(l.amt)}</span></div>`).join("")}
      <div class="r-line total"><span>Total</span><span class="num">${money(c.total)}</span></div>
      ${doc.receiptTotal ? `<div class="r-line ${Math.abs(diff) > 0.1 ? "off" : "muted"}"><span>Receipt says</span><span class="num">${money(doc.receiptTotal)}</span></div>` : ""}
      ${doc.charges?.round ? `<p class="r-note">Each share is rounded to 5 sen</p>` : ""}` : ""}
    </div></div>`;
}

function editRows(doc) {
  return `<div class="edit-list">${doc.items.map((it) => `
    <div class="e-row" data-id="${it.id}">
      <input class="e-name" value="${esc(it.name)}" maxlength="48" placeholder="Dish" aria-label="Dish name">
      <input class="e-price num" value="${money(it.price)}" inputmode="decimal" aria-label="Price">
      <button class="icon-btn" data-del="${it.id}" aria-label="Remove dish">${icon("trash", 18)}</button>
    </div>`).join("")}
    <div class="e-row new">
      <input class="e-name" data-new-name placeholder="Add a dish" maxlength="48" enterkeyhint="next">
      <input class="e-price num" data-new-price placeholder="0.00" inputmode="decimal" enterkeyhint="done">
      <button class="icon-btn" data-add-item aria-label="Add dish">${icon("plus", 18)}</button>
    </div></div>
    <div class="row-btns pad-t"><button class="btn" data-scan>${icon("camera")} Scan receipt</button></div>`;
}

const feeLabel = (f) => f.type === "pct" ? `${f.name} ${Math.abs(f.rate)}%` : f.name;
const feeHow = (f) => f.type === "pct"
  ? `${Math.abs(f.rate)}% ${f.rate < 0 ? "off" : "of"} ${f.compound ? "food and the charges above" : "the food"}`
  : `Fixed ${f.amount < 0 ? "−" : ""}RM ${money(Math.abs(f.amount))}, shared by what each person ate`;

function chargesEditor(doc) {
  const ch = doc.charges || {};
  const list = feeList(doc);
  const lines = new Map(S.calc.lines.map((l) => [l.id, l]));
  return `<h3 class="group-label">Charges on the receipt</h3><div class="group">
    ${list.map((f) => `<button class="row" data-fee="${esc(f.id)}"><span class="row-main"><span class="row-title">${esc(feeLabel(f))}</span><span class="row-sub">${f.on === false ? "Off" : esc(feeHow(f))}</span></span>
      <span class="num${f.on === false ? " muted" : ""}">${lines.has(f.id) ? signed(lines.get(f.id).amt) : ""}</span>${icon("next", 18)}</button>`).join("")}
    <button class="row add-row" data-add-fee>${icon("plus", 18)}<span class="row-title">Add a charge or discount</span></button>
  </div>
  <p class="group-foot">Scanning a receipt fills these in. Every charge is shared by what each person ate</p>
  <div class="group">
    ${toggleRow("round", "Round to 5 sen", "Each share, like the till does", ch.round)}
    <label class="row"><span class="row-main"><span class="row-title">Receipt total</span><span class="row-sub">To check nothing is missing</span></span>
      <input class="row-input num" data-receipt-total inputmode="decimal" placeholder="0.00" value="${doc.receiptTotal ? money(doc.receiptTotal) : ""}"></label>
  </div>
  <h3 class="group-label">Getting paid</h3><div class="group">
    <button class="row" data-payee><span class="row-main"><span class="row-title">Payment details</span><span class="row-sub">${payeeSummary(doc)}</span></span>${icon("next", 18)}</button>
  </div>`;
}
const toggleRow = (k, title, sub, on) => `<label class="row"><span class="row-main"><span class="row-title">${title}</span><span class="row-sub">${sub}</span></span><input type="checkbox" class="switch" data-charge="${k}" ${on ? "checked" : ""}></label>`;
function payeeSummary(doc) {
  const p = doc.payee || {};
  const who = S.bill.people.find((x) => x.id === p.personId)?.name || "Nobody";
  const ways = [p.tng && "TNG", p.mae && "Maybank", p.duitnow && "DuitNow"].filter(Boolean);
  return `${esc(who)} collects · ${ways.length ? ways.join(", ") : "no QR yet"}`;
}

function splitTab(c, payee) {
  const { doc } = S.bill;
  const others = c.people.filter((p) => p !== payee);
  const got = others.filter((p) => p.status === "paid").reduce((a, p) => a + p.pay, 0);
  const owed = others.reduce((a, p) => a + p.pay, 0);
  const loser = c.people.find((p) => p.id === doc.game?.loserId);
  const st = STAKES[doc.stakes?.kind];
  return `
    ${loser ? `<div class="result-card">
      <span class="badge lost">Lost</span>
      <p class="result-name">${esc(loser.name)}</p>
      <p class="result-what">${doc.stakes.kind === "bounty" ? `Pays RM ${money(doc.stakes.amount)} extra` : esc(st.note)}</p>
      <p class="result-meta">${esc(doc.game.detail || "")}</p>
      <div class="row-btns"><button class="btn small" data-play>${icon("replay", 18)} Play again</button>${isHost() ? `<button class="btn small plain" data-clear-game>Clear</button>` : ""}</div>
    </div>` : ""}
    <div class="group people">${c.people.map((p) => `
      <button class="row" data-who="${p.id}">
        <span class="row-main"><span class="row-title">${esc(p.name)}${p.id === meId() ? ' <span class="you">you</span>' : ""}</span>
        <span class="row-sub">${p === payee ? "Paid the restaurant" : `${p.items.length} ${p.items.length === 1 ? "dish" : "dishes"}${p.id === doc.game?.loserId ? " · lost the game" : ""}`}</span></span>
        <span class="amt"><span class="num">${rm(p.pay)}</span>${p === payee ? '<span class="state">Collects</span>' : statusTag(p.status)}</span>
      </button>`).join("")}
    </div>
    <p class="foot left">${payee ? `${esc(payee.name)} has ${rm(got)} of ${rm(owed)}` : ""}</p>
    <div class="stack pad-x">
      ${loser || meId() === doc.payee?.personId ? "" : `<button class="btn wide" data-play>${icon("dice")} Play for it</button>`}
      <button class="btn wide" data-summary>${icon("message")} Copy summary for WhatsApp</button>
    </div>`;
}
const PAID_BADGE = `<span class="badge paid">${icon("check", 12)}Paid</span>`;
const statusTag = (s) => s === "paid" ? PAID_BADGE : s === "sent" ? '<span class="state sent">Sent</span>' : '<span class="state">Pending</span>';

function dock(me, payee) {
  if (!me) return `<div class="dock"><span class="dock-main"><span class="muted">You are looking on</span></span><button class="btn primary" data-whoami>Join this bill</button></div>`;
  if (me === payee) {
    const others = S.calc.people.filter((p) => p !== payee);
    const n = others.filter((p) => p.status === "paid").length;
    return `<div class="dock"><span class="dock-main"><span class="dock-label">Collected</span><span class="num big">${n} of ${others.length}</span></span>
      <button class="btn primary" data-play>${icon("dice")} Play for it</button></div>`;
  }
  const label = me.status === "paid" ? PAID_BADGE : me.status === "sent" ? '<span class="state sent">Sent, waiting for ' + esc(payee?.name || "") + "</span>" : "Your share";
  return `<div class="dock"><span class="dock-main"><span class="dock-label">${label}</span><span class="num big">${rm(me.pay)}</span></span>
    ${me.status === "paid" ? "" : `<button class="btn primary" data-pay ${me.pay <= 0 ? "disabled" : ""}>${icon("wallet")} Pay${payee ? " " + esc(payee.name) : ""}</button>`}</div>`;
}

// ---------- Actions ----------
app.addEventListener("click", async (e) => {
  const t = e.target.closest("button, a, label");
  if (!t || !S.bill) return;
  const d = t.dataset;
  if (d.tab) { S.tab = d.tab; S.editing = false; buzz(4); return render(); }
  if (d.person) { S.sel.has(d.person) ? S.sel.delete(d.person) : S.sel.add(d.person); buzz(4); return render(); }
  if (d.item) return claimItem(d.item);
  if ("addPerson" in d) return addPerson();
  if ("edit" in d) { S.editing = !S.editing; return render(); }
  if ("share" in d) return shareSheet();
  if ("scan" in d) return scan();
  if ("manual" in d) { S.editing = true; render(); return $("[data-new-name]")?.focus(); }
  if (d.del) return saveItems(S.bill.doc.items.filter((i) => i.id !== d.del));
  if ("addItem" in d) return addItemFromInputs();
  if ("payee" in d) return payeeSheet();
  if (d.fee) return feeSheet(d.fee);
  if ("addFee" in d) return feeSheet(null);
  if ("pay" in d) return paySheet();
  if ("play" in d) return playSheet();
  if ("clearGame" in d) { await api.setResult(S.id, S.bill.doc.stakes, null); S.bill.doc.game = null; return render(); }
  if (d.who) return personSheet(d.who);
  if ("summary" in d) return copy(summary(), "Summary copied. Paste it in WhatsApp");
  if ("whoami" in d) return whoAreYou();
});

app.addEventListener("change", (e) => {
  const t = e.target;
  if (t.dataset.charge) { const doc = S.bill.doc; doc.charges = { ...doc.charges, [t.dataset.charge]: t.checked }; return save(doc); }
  if ("receiptTotal" in t.dataset) { S.bill.doc.receiptTotal = parseMoney(t.value) || null; return save(S.bill.doc); }
  const row = t.closest(".e-row:not(.new)");
  if (row) {
    const items = S.bill.doc.items.map((i) => i.id !== row.dataset.id ? i : { ...i, name: $(".e-name", row).value.trim() || i.name, price: parseMoney($(".e-price", row).value) ?? i.price });
    saveItems(items, true);
  }
});
app.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  if (e.target.matches("[data-new-name]")) { e.preventDefault(); $("[data-new-price]").focus(); }
  else if (e.target.matches("[data-new-price]")) { e.preventDefault(); addItemFromInputs(); }
  else if (e.target.matches(".e-row input")) e.target.blur();
});

const parseMoney = (v) => { const n = Number(String(v).replace(/[^\d.,-]/g, "").replace(",", ".")); return Number.isFinite(n) && String(v).trim() !== "" ? Math.round(n * 100) / 100 : null; };

function addItemFromInputs() {
  const n = $("[data-new-name]"), p = $("[data-new-price]");
  const price = parseMoney(p.value);
  if (!n.value.trim()) return n.focus();
  if (price == null) return p.focus();
  const p2 = saveItems([...S.bill.doc.items, { id: api.rid(6), name: n.value.trim(), price }]);
  $("[data-new-name]")?.focus();
  return p2;
}

async function save(doc, quiet) {
  try { await api.saveDoc(S.id, local(S.id).token, doc); if (!quiet) render(); }
  catch (err) { toast(err.message); }
}
async function saveItems(items, quiet) {
  S.bill.doc.items = items;
  S.bill.claims = S.bill.claims.filter(([i]) => items.some((x) => x.id === i));
  S.pending = false;
  if (!quiet) render(true);
  await save(S.bill.doc, true);
}

async function claimItem(itemId) {
  if (!S.sel.size) { toast(meId() ? "Pick who is claiming first" : "Join the bill first"); $(".chips")?.classList.add("nudge"); setTimeout(() => $(".chips")?.classList.remove("nudge"), 500); return; }
  const who = S.calc.claimedBy.get(itemId) || [];
  const sel = [...S.sel];
  const on = !sel.every((id) => who.includes(id));
  // Optimistic: update now, the server confirms a moment later.
  S.bill.claims = S.bill.claims.filter(([i, p]) => !(i === itemId && sel.includes(p)));
  if (on) for (const p of sel) S.bill.claims.push([itemId, p]);
  buzz(on ? 8 : 4);
  render();
  try { await api.claim(S.id, [itemId], sel, on); } catch (err) { toast(err.message); S.watcher?.refresh(); }
}

function addPerson() {
  const s = sheet(`<div class="sheet-body">
    <h2 class="sheet-title">Add someone</h2>
    <label class="field"><span>Name</span><input name="n" maxlength="24" placeholder="Mei" enterkeyhint="done"></label>
    <p class="sheet-note">For a friend without a phone. Anyone with the link can also join on their own</p>
    <button class="btn primary wide" data-go>Add</button></div>`);
  const inp = $("[name=n]", s);
  setTimeout(() => inp.focus(), 350);
  const go = async () => {
    if (!inp.value.trim()) return inp.focus();
    try { const p = await api.join(S.id, inp.value); S.bill.people.some((x) => x.id === p.id) || S.bill.people.push(p); S.sel = new Set([p.id]); s.close(); render(); }
    catch (err) { toast(err.message); }
  };
  $("[data-go]", s).onclick = go;
  inp.onkeydown = (e) => e.key === "Enter" && go();
}

function whoAreYou() {
  const people = S.bill.people;
  const s = sheet(`<div class="sheet-body">
    <h2 class="sheet-title">Who are you</h2>
    ${people.length ? `<div class="group in-sheet">${people.map((p) => `<button class="row" data-pick="${p.id}"><span class="row-title">${esc(p.name)}</span>${icon("next", 18)}</button>`).join("")}</div>` : ""}
    <label class="field"><span>${people.length ? "Not on the list" : "Your name"}</span><input name="n" maxlength="24" value="${esc(store.get("name", ""))}" placeholder="Your name" enterkeyhint="go"></label>
    <button class="btn primary wide" data-go>Join</button></div>`);
  const inp = $("[name=n]", s);
  const pickMe = (id) => { setLocal(S.id, { me: id }); S.sel = new Set([id]); s.close(); render(); };
  $$("[data-pick]", s).forEach((b) => (b.onclick = () => pickMe(b.dataset.pick)));
  const go = async () => {
    if (!inp.value.trim()) return inp.focus();
    try {
      const p = await api.join(S.id, inp.value);
      store.set("name", p.name);
      S.bill.people.some((x) => x.id === p.id) || S.bill.people.push(p);
      pickMe(p.id);
    } catch (err) { toast(err.message); }
  };
  $("[data-go]", s).onclick = go;
  inp.onkeydown = (e) => e.key === "Enter" && go();
}

function shareSheet() {
  const url = linkFor(S.id);
  const s = sheet(`<div class="sheet-body center">
    <h2 class="sheet-title">Invite the table</h2>
    <p class="sheet-note">Friends scan this with their camera, pick their name and claim their dishes</p>
    <div class="qr-card">${qrSvg(url, 232)}</div>
    <p class="link">${esc(url.replace(/^https?:\/\//, ""))}</p>
    <div class="row-btns"><button class="btn" data-copy>${icon("copy")} Copy link</button>${navigator.share ? `<button class="btn primary" data-native>${icon("share")} Share</button>` : ""}</div>
  </div>`);
  $("[data-copy]", s).onclick = () => copy(url, "Link copied");
  const n = $("[data-native]", s);
  if (n) n.onclick = () => navigator.share({ title: S.bill.doc.title, text: `Claim your dishes for ${S.bill.doc.title}`, url }).catch(() => {});
}

// ---------- Receipt photo ----------
function pickFile(capture) {
  return new Promise((ok) => {
    const i = document.createElement("input");
    i.type = "file"; i.accept = "image/*";
    if (capture) i.capture = "environment";
    i.onchange = () => ok(i.files[0] || null);
    i.click();
  });
}

async function scan() {
  const s = sheet(`<div class="sheet-body">
    <h2 class="sheet-title">Scan receipt</h2>
    <p class="sheet-note">Flat, well lit, the whole list in frame. Reading happens on this phone</p>
    <div class="stack"><button class="btn primary wide" data-cam>${icon("camera")} Take photo</button><button class="btn wide" data-lib>Choose from photos</button></div>
  </div>`);
  const go = async (capture) => {
    const file = await pickFile(capture);
    if (!file) return;
    s.close();
    reading(file);
  };
  $("[data-cam]", s).onclick = () => go(true);
  $("[data-lib]", s).onclick = () => go(false);
}

async function reading(file) {
  const s = sheet(`<div class="sheet-body center"><h2 class="sheet-title">Reading the receipt</h2>
    <div class="bar"><i style="width:4%"></i></div><p class="sheet-note" data-st>Loading the reader, about 10 MB the first time</p></div>`);
  try {
    const { readReceipt } = await import("./ocr.js");
    const res = await readReceipt(file, (p) => { $(".bar i", s).style.width = Math.max(8, p * 100) + "%"; $("[data-st]", s).textContent = "Reading lines"; });
    s.close();
    reviewScan(res);
  } catch (err) {
    s.close();
    toast(err.message || "Could not read that photo");
  }
}

function reviewScan(res) {
  if (!res.items.length) { toast("No prices found. Try a flatter, brighter photo or type them in"); S.editing = true; return render(); }
  const sum = res.items.reduce((a, i) => a + i.price, 0);
  const base = res.subtotal || sum;
  const fees = feesFromScan(res.fees, base);
  const feeAmt = feeLines({ fees }, base);
  const total = base + feeAmt.reduce((a, l) => a + l.amt, 0);
  const s = sheet(`<div class="sheet-body">
    <h2 class="sheet-title">Found ${res.items.length} ${res.items.length === 1 ? "dish" : "dishes"}${fees.length ? ` and ${fees.length} ${fees.length === 1 ? "charge" : "charges"}` : ""}</h2>
    <p class="sheet-note">Untick anything that is wrong. You can fix names and prices after</p>
    <div class="group in-sheet">${res.items.map((it, k) => `
      <label class="row"><input type="checkbox" class="check" data-k="${k}" checked><span class="row-main"><span class="row-title">${esc(it.name)}</span></span><span class="num">${money(it.price)}</span></label>`).join("")}</div>
    ${res.subtotal && Math.abs(res.subtotal - sum) > 0.005
      ? `<p class="sheet-note warn left">Dishes add up to RM ${money(sum)} but the receipt subtotal is RM ${money(res.subtotal)}. Check the prices after adding</p>`
      : `<p class="sheet-note left">Dishes add up to RM ${money(sum)}${res.subtotal ? ", same as the receipt" : ""}</p>`}
    ${fees.length ? `<h3 class="group-label">Charges</h3><div class="group in-sheet">${fees.map((f, k) => `
      <label class="row"><input type="checkbox" class="check" data-f="${k}" checked><span class="row-main"><span class="row-title">${esc(feeLabel(f))}</span><span class="row-sub">${esc(feeHow(f))}</span></span><span class="num">${signed(feeAmt[k].amt)}</span></label>`).join("")}</div>
      ${res.total ? `<p class="sheet-note left ${Math.abs(total - res.total) > 0.02 ? "warn" : ""}">${Math.abs(total - res.total) > 0.02 ? `Works out to RM ${money(total)}, receipt says RM ${money(res.total)}. Check the charges after adding` : `Works out to RM ${money(total)}, same as the receipt`}</p>` : ""}`
      : `<p class="sheet-note left">No service charge or tax found on the receipt. Your current charges stay as they are</p>`}
    <button class="btn primary wide" data-go>Add to bill</button></div>`, { tall: true });
  $("[data-go]", s).onclick = async () => {
    const keep = $$("[data-k]", s).filter((c) => c.checked).map((c) => res.items[c.dataset.k]);
    const doc = S.bill.doc;
    doc.items = [...doc.items, ...keep.map((i) => ({ id: api.rid(6), name: i.name, price: i.price }))];
    if (res.total) doc.receiptTotal = res.total;
    // The receipt is the truth for charges: replace the defaults with what it printed.
    if (fees.length) doc.fees = fees.filter((f, k) => $(`[data-f="${k}"]`, s).checked);
    s.close();
    S.editing = true;
    render();
    await save(doc, true);
  };
}

// ---------- Charges ----------
const PRESETS = [
  { name: "Service charge", type: "pct", rate: 10, compound: false },
  { name: "SST", type: "pct", rate: 6, compound: true },
  { name: "SST", type: "pct", rate: 8, compound: true },
  { name: "Discount", type: "pct", rate: -10, compound: false },
  { name: "Takeaway fee", type: "amt", amount: 1 },
];

function feeSheet(id) {
  const doc = S.bill.doc;
  const list = feeList(doc).map((f) => ({ ...f }));
  const old = list.find((f) => f.id === id);
  const f = old || { id: api.rid(6), name: "", type: "pct", rate: 10, compound: false, on: true };
  const body = () => `<div class="sheet-body">
    <h2 class="sheet-title">${old ? esc(f.name || "Charge") : "Add a charge"}</h2>
    ${old ? "" : `<div class="chips wrap">${PRESETS.map((p, k) => `<button class="chip" data-preset="${k}">${esc(feeLabel(p))}</button>`).join("")}</div>`}
    <label class="field"><span>Name</span><input name="name" maxlength="32" value="${esc(f.name)}" placeholder="Service charge"></label>
    <div class="seg small">${[["pct", "Percent"], ["amt", "Fixed amount"]].map(([k, l]) => `<button class="${f.type === k ? "on" : ""}" data-type="${k}">${l}</button>`).join("")}</div>
    <label class="field"><span>${f.type === "pct" ? "Rate, use minus for a discount" : "Amount in RM, use minus for a discount"}</span>
      <span class="affix"><input name="val" inputmode="decimal" value="${f.type === "pct" ? (f.rate ?? "") : money(f.amount ?? 0)}"><i>${f.type === "pct" ? "%" : "RM"}</i></span></label>
    <div class="group in-sheet">
      ${f.type === "pct" ? `<label class="row"><span class="row-main"><span class="row-title">Charge on the lines above too</span><span class="row-sub">On for SST, which is charged on food and service charge</span></span><input type="checkbox" class="switch" name="compound" ${f.compound ? "checked" : ""}></label>` : ""}
      <label class="row"><span class="row-main"><span class="row-title">Include</span></span><input type="checkbox" class="switch" name="on" ${f.on !== false ? "checked" : ""}></label>
    </div>
    <div class="stack">
      <button class="btn primary wide" data-go>${old ? "Save" : "Add"}</button>
      ${old ? `<button class="btn plain wide danger-text" data-del-fee>Remove</button>` : ""}
    </div></div>`;
  const s = sheet(body());
  const read = () => {
    f.name = $("[name=name]", s).value.trim();
    const v = parseMoney($("[name=val]", s).value);
    if (f.type === "pct") f.rate = v ?? 0; else f.amount = v ?? 0;
    const c = $("[name=compound]", s); if (c) f.compound = c.checked;
    f.on = $("[name=on]", s).checked;
  };
  const repaint = () => { s.innerHTML = '<div class="grab"></div>' + body(); wire(); };
  const commit = async (next) => { doc.fees = next; s.close(); render(true); await save(doc, true); };
  const wire = () => {
    $$("[data-preset]", s).forEach((b) => (b.onclick = () => { Object.assign(f, PRESETS[b.dataset.preset]); repaint(); }));
    $$("[data-type]", s).forEach((b) => (b.onclick = () => {
      read();
      if (b.dataset.type !== f.type) { f.type = b.dataset.type; if (f.type === "pct") f.rate ??= 10; else f.amount ??= 0; }
      repaint();
    }));
    $("[data-go]", s).onclick = () => {
      read();
      if (!f.name) return $("[name=name]", s).focus();
      const clean = { id: f.id, name: f.name, type: f.type, on: f.on, ...(f.type === "pct" ? { rate: f.rate, compound: !!f.compound } : { amount: f.amount }) };
      commit(old ? list.map((x) => (x.id === f.id ? clean : x)) : [...list, clean]);
    };
    const d = $("[data-del-fee]", s);
    if (d) d.onclick = () => commit(list.filter((x) => x.id !== f.id));
  };
  wire();
}

// ---------- Payment ----------
function payeeSheet() {
  const doc = S.bill.doc;
  const p = { ...doc.payee };
  const qrBox = (k, label) => `<div class="qr-slot" data-slot="${k}">
      <div class="qr-thumb">${p[k]?.qr ? qrSvg(p[k].qr, 64) : p[k]?.img ? `<img src="${p[k].img}" alt="">` : icon("qr", 28)}</div>
      <span class="row-main"><span class="row-title">${label}</span><span class="row-sub">${p[k] ? "QR added" : "Screenshot of your receive QR"}</span></span>
      ${p[k] ? `<button class="icon-btn" data-clear="${k}" aria-label="Remove">${icon("x", 18)}</button>` : `<button class="btn small" data-up="${k}">Add</button>`}
    </div>`;
  const body = () => `<div class="sheet-body">
    <h2 class="sheet-title">Getting paid</h2>
    <label class="field"><span>Who collects</span><select name="who">${S.bill.people.map((x) => `<option value="${x.id}" ${x.id === p.personId ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
    <div class="group in-sheet">${qrBox("tng", "TNG eWallet QR")}${qrBox("mae", "Maybank QR")}</div>
    <p class="sheet-note left">TNG eWallet only scans QRs made in TNG, so add both if your friends use both</p>
    <label class="field"><span>DuitNow phone or ID</span><input name="duitnow" inputmode="tel" maxlength="24" value="${esc(p.duitnow || "")}" placeholder="012 345 6789"></label>
    <label class="field"><span>Maybank account</span><input name="acct" inputmode="numeric" maxlength="20" value="${esc(p.acct || "")}" placeholder="Optional"></label>
    <label class="row bare"><span class="row-main"><span class="row-title">Remember on this phone</span></span><input type="checkbox" class="switch" name="keep" checked></label>
    <button class="btn primary wide" data-go>Save</button></div>`;
  const s = sheet(body(), { tall: true });
  const paint = () => {
    const keep = { who: $("[name=who]", s).value, duitnow: $("[name=duitnow]", s).value, acct: $("[name=acct]", s).value };
    Object.assign(p, { personId: keep.who, duitnow: keep.duitnow, acct: keep.acct });
    s.innerHTML = '<div class="grab"></div>' + body();
    wire();
  };
  const wire = () => {
    $$("[data-up]", s).forEach((b) => (b.onclick = async () => {
      const file = await pickFile(false);
      if (!file) return;
      b.disabled = true; b.textContent = "Reading";
      try { const r = await readQr(file); p[b.dataset.up] = r; if (r.img) toast("No QR found in that image, it will be shown as a photo"); }
      catch { toast("Could not open that image"); }
      paint();
    }));
    $$("[data-clear]", s).forEach((b) => (b.onclick = () => { delete p[b.dataset.clear]; paint(); }));
    $("[data-go]", s).onclick = async () => {
      p.personId = $("[name=who]", s).value;
      p.duitnow = $("[name=duitnow]", s).value.trim();
      p.acct = $("[name=acct]", s).value.trim();
      if ($("[name=keep]", s).checked) { const { personId, ...rest } = p; store.set("payee", rest); }
      doc.payee = p;
      s.close();
      await save(doc);
    };
  };
  wire();
}

function paySheet() {
  const doc = S.bill.doc, pay = doc.payee || {};
  const me = S.calc.people.find((x) => x.id === meId());
  const payee = S.calc.people.find((x) => x.id === pay.personId);
  const ways = [["tng", "TNG eWallet"], ["mae", "Maybank"]].filter(([k]) => pay[k]);
  let way = store.get("way", "tng");
  if (!ways.some(([k]) => k === way)) way = ways[0]?.[0];
  const pname = esc(payee?.name || "the payer");
  const body = () => `<div class="sheet-body center">
    <p class="pay-to">Pay ${pname}</p>
    <p class="pay-amt num">${rm(me.pay)}</p>
    ${ways.length > 1 ? `<div class="seg small">${ways.map(([k, l]) => `<button class="${k === way ? "on" : ""}" data-way="${k}">${l}</button>`).join("")}</div>` : ""}
    ${way ? `<div class="qr-card">${pay[way].qr ? qrSvg(pay[way].qr, 232) : `<img class="qr" src="${pay[way].img}" alt="${pname}'s QR">`}</div>
      <p class="sheet-note">Save the QR, then in ${way === "tng" ? "TNG eWallet" : "MAE or Maybank2u"} tap Scan and pick it from your photos. Enter ${rm(me.pay)}</p>
      <div class="row-btns"><button class="btn" data-save-qr>${icon("download")} Save QR</button><button class="btn" data-copy-amt>${icon("copy")} Copy amount</button></div>`
      : `<p class="sheet-note">${pname} has not added a QR. Pay them the way you usually do</p>`}
    ${pay.duitnow || pay.acct ? `<div class="group in-sheet left">
      ${pay.duitnow ? `<button class="row" data-copy-v="${esc(pay.duitnow)}"><span class="row-main"><span class="row-title num">${esc(pay.duitnow)}</span><span class="row-sub">DuitNow transfer, works from any bank or e-wallet</span></span>${icon("copy", 18)}</button>` : ""}
      ${pay.acct ? `<button class="row" data-copy-v="${esc(pay.acct)}"><span class="row-main"><span class="row-title num">${esc(pay.acct)}</span><span class="row-sub">Maybank account</span></span>${icon("copy", 18)}</button>` : ""}
    </div>` : ""}
    <button class="btn primary wide" data-paid ${me.status !== "pending" ? "disabled" : ""}>${me.status === "pending" ? "I have paid" : me.status === "sent" ? `Sent. ${pname} will confirm` : "Paid"}</button>
    ${me.status === "sent" ? `<button class="btn plain wide" data-undo>Not yet, undo</button>` : ""}
  </div>`;
  const s = sheet(body(), { tall: true });
  const wire = () => {
    $$("[data-way]", s).forEach((b) => (b.onclick = () => { way = b.dataset.way; store.set("way", way); s.innerHTML = '<div class="grab"></div>' + body(); wire(); }));
    const sq = $("[data-save-qr]", s);
    if (sq) sq.onclick = async () => {
      const name = `pay-${(payee?.name || "qr").toLowerCase()}-${way}.png`;
      const blob = pay[way].qr ? await qrPng(pay[way].qr, `${payee?.name || ""} · ${way === "tng" ? "TNG eWallet" : "Maybank"}`) : await (await fetch(pay[way].img)).blob();
      const file = new File([blob], name, { type: blob.type });
      if (navigator.canShare?.({ files: [file] })) navigator.share({ files: [file] }).catch(() => {});
      else saveBlob(blob, name);
    };
    const ca = $("[data-copy-amt]", s);
    if (ca) ca.onclick = () => copy(money(me.pay), `${money(me.pay)} copied`);
    $$("[data-copy-v]", s).forEach((b) => (b.onclick = () => copy(b.dataset.copyV)));
    const pd = $("[data-paid]", s);
    if (pd) pd.onclick = async () => { await setStatus(me.id, "sent"); buzz(20); s.close(); };
    const un = $("[data-undo]", s);
    if (un) un.onclick = async () => { await setStatus(me.id, "pending"); s.close(); };
  };
  wire();
}

async function setStatus(personId, status) {
  const p = S.bill.people.find((x) => x.id === personId);
  const was = p.status;
  p.status = status; render();
  try { await api.setStatus(S.id, personId, status, local(S.id).token); }
  catch (err) { p.status = was; render(); toast(err.message); }
}

function personSheet(id) {
  const p = S.calc.people.find((x) => x.id === id);
  const doc = S.bill.doc, host = isHost(), payee = p.id === doc.payee?.personId;
  const adj = p.due - p.gross;
  const s = sheet(`<div class="sheet-body">
    <h2 class="sheet-title">${esc(p.name)}</h2>
    <div class="paper-wrap flat"><div class="paper">
      ${p.items.map((it) => `<div class="r-line"><span>${esc(it.name)}${it.of > 1 ? ` <span class="muted">÷${it.of}</span>` : ""}</span><span class="num">${money(it.share)}</span></div>`).join("") || '<p class="muted">No dishes claimed</p>'}
      <div class="r-rule"></div>
      <div class="r-line"><span>Dishes</span><span class="num">${money(p.sub)}</span></div>
      ${S.calc.subtotal > 0 && p.sub > 0 ? S.calc.lines.map((l) => `<div class="r-line fee"><span>${esc(feeLabel(l))}</span><span class="num">${signed((l.amt * p.sub) / S.calc.subtotal)}</span></div>`).join("") : ""}
      ${Math.abs(adj) >= 0.005 ? `<div class="r-line off"><span>${adj > 0 ? "Lost the game" : "Game discount"}</span><span class="num">${adj > 0 ? "+" : "−"}${money(Math.abs(adj))}</span></div>` : ""}
      <div class="r-line total"><span>${payee ? "Their share" : "To pay"}</span><span class="num">${rm(p.pay)}</span></div>
    </div></div>
    <div class="stack">
      ${!payee && host ? `<button class="btn primary wide" data-mark>${p.status === "paid" ? "Mark as not paid" : "Mark as paid"}</button>` : ""}
      ${!payee && !host && p.id === meId() && p.status !== "paid" ? `<button class="btn primary wide" data-sent>${p.status === "sent" ? "Undo I have paid" : "I have paid"}</button>` : ""}
      ${p.id !== meId() ? `<button class="btn wide plain" data-me>This is me</button>` : ""}
      ${host && !payee ? `<button class="btn wide plain danger-text" data-rm>Remove from bill</button>` : ""}
    </div></div>`);
  const on = (sel, fn) => { const b = $(sel, s); if (b) b.onclick = fn; };
  on("[data-mark]", async () => { s.close(); await setStatus(p.id, p.status === "paid" ? "pending" : "paid"); });
  on("[data-sent]", async () => { s.close(); await setStatus(p.id, p.status === "sent" ? "pending" : "sent"); });
  on("[data-me]", () => { setLocal(S.id, { me: p.id }); S.sel = new Set([p.id]); s.close(); render(); });
  on("[data-rm]", async () => {
    s.close();
    if (!(await confirmSheet(`Remove ${p.name}`, "Their claimed dishes go back to unassigned", "Remove"))) return;
    try { await api.removePerson(S.id, local(S.id).token, p.id); S.watcher.refresh(); } catch (err) { toast(err.message); }
  });
}

function summary() {
  const c = S.calc, doc = S.bill.doc, pay = doc.payee || {};
  const payee = c.people.find((p) => p.id === pay.personId);
  const lines = [`${doc.title}`, `Total ${rm(c.total)}${payee ? `, pay ${payee.name}` : ""}`, ""];
  for (const p of c.people) lines.push(`${p.name}: ${rm(p.pay)} ${p === payee ? "(paid the bill)" : p.status === "paid" ? "✅" : "⏳"}`);
  const loser = c.people.find((p) => p.id === doc.game?.loserId);
  if (loser) lines.push("", `${loser.name} lost the game: ${doc.stakes.kind === "bounty" ? `RM ${money(doc.stakes.amount)} extra` : STAKES[doc.stakes.kind].label.toLowerCase()}`);
  if (pay.duitnow) lines.push("", `DuitNow: ${pay.duitnow}`);
  lines.push("", linkFor(S.id));
  return lines.join("\n");
}

// ---------- Game setup ----------
function playSheet() {
  const doc = S.bill.doc;
  const stakes = { kind: "change", amount: 3, ...doc.stakes };
  let game = store.get("game", "blind"), weighted = false;
  const players = new Set(S.calc.people.filter((p) => p.gross > 0 || !S.calc.people.some((x) => x.gross > 0)).map((p) => p.id));
  const games = [["blind", "timer", "Blind stop", "Stop a hidden timer at 5.00 s. Furthest off pays"],
    ["finger", "finger", "Last finger", "Everyone holds the screen. Lift early or last and you pay"],
    ["wheel", "wheel", "Roulette", "Spin the wheel. Can be weighted by meal"]];
  const body = () => `<div class="sheet-body">
    <h2 class="sheet-title">Play for it</h2>
    ${S.calc.unassigned > 0 ? `<p class="sheet-note warn left">${rm(S.calc.unassigned)} is still unassigned. Claim it first so the stakes are right</p>` : ""}
    ${S.calc.people.some((p) => p.status !== "pending" && p.id !== doc.payee?.personId) ? `<p class="sheet-note left">Some people already paid. Their amount can change after the game</p>` : ""}
    <h3 class="group-label">What is on the line</h3>
    <div class="group in-sheet">${Object.entries(STAKES).map(([k, v]) => `
      <label class="row"><input type="radio" class="radio" name="stake" value="${k}" ${stakes.kind === k ? "checked" : ""}>
        <span class="row-main"><span class="row-title">${v.label}${k === "bounty" ? ` <span class="num">RM ${stakes.amount}</span>` : ""}</span><span class="row-sub">${v.note}</span></span>
        ${k === "bounty" ? `<span class="stepper"><button type="button" data-amt="-1" aria-label="Less">−</button><button type="button" data-amt="1" aria-label="More">+</button></span>` : ""}
      </label>`).join("")}</div>
    <h3 class="group-label">Game</h3>
    <div class="games">${games.map(([k, ic, t, n]) => `<button class="game-card${game === k ? " on" : ""}" data-game="${k}">${icon(ic, 22)}<span class="row-title">${t}</span><span class="row-sub">${n}</span></button>`).join("")}</div>
    ${game === "wheel" ? `<label class="row bare"><span class="row-main"><span class="row-title">Weighted by meal</span><span class="row-sub">Cheaper meals get bigger slices</span></span><input type="checkbox" class="switch" name="weighted" ${weighted ? "checked" : ""}></label>` : ""}
    <h3 class="group-label">Players</h3>
    <div class="chips wrap">${S.calc.people.map((p) => `<button class="chip${players.has(p.id) ? " on" : ""}" data-pl="${p.id}">${esc(p.name)}</button>`).join("")}</div>
    <button class="btn primary wide" data-start ${players.size < 2 ? "disabled" : ""}>Start with ${players.size}</button>
  </div>`;
  const s = sheet(body(), { tall: true });
  const repaint = () => { const y = s.scrollTop; s.innerHTML = '<div class="grab"></div>' + body(); s.scrollTop = y; wire(); };
  const wire = () => {
    $$("[name=stake]", s).forEach((r) => (r.onchange = () => { stakes.kind = r.value; }));
    $$("[data-amt]", s).forEach((b) => (b.onclick = (e) => { e.preventDefault(); stakes.kind = "bounty"; stakes.amount = Math.min(5, Math.max(2, stakes.amount + Number(b.dataset.amt))); repaint(); }));
    $$("[data-game]", s).forEach((b) => (b.onclick = () => { game = b.dataset.game; store.set("game", game); repaint(); }));
    const w = $("[name=weighted]", s); if (w) w.onchange = () => (weighted = w.checked);
    $$("[data-pl]", s).forEach((b) => (b.onclick = () => { players.has(b.dataset.pl) ? players.delete(b.dataset.pl) : players.add(b.dataset.pl); repaint(); }));
    $("[data-start]", s).onclick = async () => {
      s.close();
      const list = S.calc.people.filter((p) => players.has(p.id)).map((p) => ({ id: p.id, name: p.name, total: p.gross }));
      const g = await import("./games.js");
      const res = game === "blind" ? await g.blindStop(list) : game === "finger" ? await g.lastFinger(list) : await g.roulette(list, weighted);
      if (!res) return;
      const result = { kind: game, loserId: res.loserId, detail: res.detail, at: Date.now() };
      S.bill.doc.stakes = stakes; S.bill.doc.game = result;
      S.tab = "split";
      render();
      if (res.rows) blindResults(res.rows, res.loserId);
      try { await api.setResult(S.id, stakes, result); } catch (err) { toast(err.message); }
    };
  };
  wire();
}

function blindResults(rows, loserId) {
  sheet(`<div class="sheet-body">
    <h2 class="sheet-title">Closest to 5.00 s</h2>
    <div class="group in-sheet">${rows.map((r, k) => `<div class="row${r.id === loserId ? " lost" : ""}"><span class="rank num">${k + 1}</span><span class="row-main"><span class="row-title">${esc(r.name)}</span><span class="row-sub num">${r.note}</span></span><span class="num">${r.value}</span>${r.id === loserId ? '<span class="badge lost">Pays</span>' : ""}</div>`).join("")}</div>
    <button class="btn primary wide" data-close>Done</button></div>`);
}

// ---------- Start ----------
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
route();
