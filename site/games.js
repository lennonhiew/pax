// Pass-the-phone games. Each resolves to { loserId, detail } or null when closed early.
import { esc, buzz, $ } from "./ui.js";
import { icon } from "./icons.js";

function stage(cls = "") {
  const el = document.createElement("div");
  el.className = "game " + cls;
  document.body.append(el);
  document.body.classList.add("gaming");
  requestAnimationFrame(() => el.classList.add("open"));
  return el;
}
function end(el) {
  el.classList.remove("open");
  document.body.classList.remove("gaming");
  setTimeout(() => el.remove(), 300);
}
const closeBtn = `<button class="game-x" data-quit aria-label="Close">${icon("x", 22)}</button>`;

// ---------- Blind 5-second stop ----------
export function blindStop(players) {
  return new Promise((done) => {
    const el = stage("blind");
    const results = [];
    let i = 0, raf = 0;
    const quit = () => { cancelAnimationFrame(raf); end(el); done(null); };

    const turn = () => {
      const p = players[i];
      el.innerHTML = `${closeBtn}
        <div class="game-top"><span class="muted">${i + 1} of ${players.length}</span></div>
        <div class="game-mid">
          <p class="game-who">${esc(p.name)}</p>
          <div class="dial"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="track" cx="60" cy="60" r="56"/><circle class="arc" cx="60" cy="60" r="56" pathLength="100"/><circle class="goal" cx="60" cy="4" r="3"/></svg>
          <p class="game-clock" aria-live="off">0.00</p></div>
          <p class="game-hint">Stop at exactly 5.00 s. The clock hides after 2 s</p>
        </div>
        <button class="game-pad" data-pad>Tap to start</button>`;
      $("[data-quit]", el).onclick = quit;
      const clock = $(".game-clock", el), pad = $("[data-pad]", el), arc = $(".arc", el);
      let t0 = 0;
      pad.addEventListener("pointerdown", function start(e) {
        e.preventDefault();
        pad.removeEventListener("pointerdown", start);
        buzz(10);
        t0 = e.timeStamp || performance.now();
        pad.textContent = "Tap to stop";
        pad.classList.add("running");
        const tick = () => {
          const s = (performance.now() - t0) / 1000;
          clock.textContent = s.toFixed(2);
          const fade = s < 1.5 ? 1 : Math.max(0, 1 - (s - 1.5) / 0.5);
          clock.style.opacity = fade;
          // The arc sweeps toward the 5 s mark at the top, then hides with the digits.
          arc.style.strokeDashoffset = 100 - Math.min(100, (s / 5) * 100);
          arc.style.opacity = fade;
          raf = requestAnimationFrame(tick);
        };
        tick();
        pad.addEventListener("pointerdown", function stop(ev) {
          ev.preventDefault();
          pad.removeEventListener("pointerdown", stop);
          cancelAnimationFrame(raf);
          buzz(20);
          const s = (ev.timeStamp && ev.timeStamp > t0 ? ev.timeStamp - t0 : performance.now() - t0) / 1000;
          results.push({ p, s, off: Math.abs(s - 5) });
          clock.textContent = s.toFixed(2);
          clock.style.opacity = 1;
          arc.style.opacity = 1;
          arc.style.strokeDashoffset = 100 - Math.min(100, (s / 5) * 100);
          el.classList.toggle("over", s > 5);
          pad.classList.remove("running");
          const last = i === players.length - 1;
          $(".game-hint", el).textContent = `${(s - 5 >= 0 ? "+" : "−") + Math.abs(s - 5).toFixed(2)} s off`;
          pad.textContent = last ? "See who pays" : `Pass to ${players[i + 1].name}`;
          pad.classList.add("wait");
          setTimeout(() => {
            pad.classList.remove("wait");
            pad.onclick = () => { i++; last ? finish() : turn(); };
          }, 500);
        });
      }, { once: false });
    };

    const finish = () => {
      results.sort((a, b) => a.off - b.off);
      const loser = results[results.length - 1];
      end(el);
      done({
        loserId: loser.p.id,
        detail: results.map((r) => `${r.p.name} ${r.s.toFixed(2)}`).join(" · "),
        rows: results.map((r) => ({ id: r.p.id, name: r.p.name, value: r.s.toFixed(2) + " s", note: r.off.toFixed(2) + " off" })),
      });
    };
    turn();
  });
}

// ---------- Last finger: everyone holds the screen, lift on the flash ----------
export function lastFinger(players) {
  return new Promise((done) => {
    const el = stage("fingers");
    el.innerHTML = `${closeBtn}
      <div class="finger-field" data-field></div>
      <div class="game-mid pass">
        <p class="game-who" data-msg>Everyone hold a finger on the screen</p>
        <p class="game-hint" data-sub>Lift when it flashes. Too early or last off pays</p>
      </div>`;
    const field = $("[data-field]", el), msg = $("[data-msg]", el), sub = $("[data-sub]", el);
    const dots = new Map(); // touch id → { el, x, y }
    let phase = "gather", settle = 0, fire = 0, loserTouch = null, reason = "";

    const quit = () => { clearTimeout(settle); clearTimeout(fire); detach(); end(el); done(null); };
    $("[data-quit]", el).onclick = quit;

    const place = (t) => {
      let d = dots.get(t.identifier);
      if (!d) { d = { el: document.createElement("div") }; d.el.className = "dot"; field.append(d.el); dots.set(t.identifier, d); }
      d.x = t.clientX; d.y = t.clientY;
      d.el.style.transform = `translate(${t.clientX - 48}px, ${t.clientY - 48}px)`;
    };
    const lose = (id, why) => {
      if (phase === "over") return;
      phase = "over"; loserTouch = id; reason = why;
      clearTimeout(settle); clearTimeout(fire);
      el.classList.remove("flash", "armed");
      buzz([40, 60, 40]);
      for (const [k, d] of dots) d.el.classList.toggle("lost", k === id);
      msg.textContent = why === "early" ? "Lifted too early" : "Last finger off";
      sub.textContent = "Whose finger was the red one?";
      pick();
    };
    const arm = () => {
      clearTimeout(settle);
      if (phase !== "gather") return;
      const n = dots.size;
      msg.textContent = n < 2 ? "Everyone hold a finger on the screen" : `${n} fingers. Hold still`;
      if (n >= 2) settle = setTimeout(() => {
        phase = "armed";
        el.classList.add("armed");
        msg.textContent = "Wait for it";
        sub.textContent = "";
        fire = setTimeout(() => {
          phase = "go";
          el.classList.add("flash");
          buzz(30);
          msg.textContent = "Lift";
        }, 1500 + Math.random() * 3500);
      }, 1200);
    };
    const onStart = (e) => {
      e.preventDefault();
      if (phase !== "gather") return;
      for (const t of e.changedTouches) place(t);
      arm();
    };
    const onMove = (e) => { e.preventDefault(); for (const t of e.changedTouches) if (dots.has(t.identifier) && phase !== "over") place(t); };
    const onEnd = (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        const d = dots.get(t.identifier);
        if (!d || phase === "over") continue;
        if (phase === "gather") { d.el.remove(); dots.delete(t.identifier); arm(); }
        else if (phase === "armed") return lose(t.identifier, "early");
        else if (phase === "go") {
          d.el.classList.add("up");
          d.up = true;
          const left = [...dots].filter(([, x]) => !x.up);
          if (left.length === 1) return lose(left[0][0], "last");
        }
      }
    };
    const opts = { passive: false };
    el.addEventListener("touchstart", onStart, opts);
    el.addEventListener("touchmove", onMove, opts);
    el.addEventListener("touchend", onEnd, opts);
    el.addEventListener("touchcancel", onEnd, opts);
    const detach = () => {
      el.removeEventListener("touchstart", onStart, opts);
      el.removeEventListener("touchmove", onMove, opts);
      el.removeEventListener("touchend", onEnd, opts);
      el.removeEventListener("touchcancel", onEnd, opts);
    };

    const pick = () => {
      detach();
      const box = document.createElement("div");
      box.className = "pick";
      box.innerHTML = players.map((p) => `<button class="chip" data-id="${esc(p.id)}">${esc(p.name)}</button>`).join("");
      el.append(box);
      box.onclick = (e) => {
        const b = e.target.closest("[data-id]");
        if (!b) return;
        end(el);
        done({ loserId: b.dataset.id, detail: reason === "early" ? "Lifted before the flash" : "Last finger off the screen" });
      };
    };
  });
}

// ---------- Roulette ----------
export function roulette(players, weighted) {
  return new Promise((done) => {
    const el = stage("wheel");
    const totals = players.map((p) => Math.max(1, p.total || 0));
    const avg = totals.reduce((a, b) => a + b, 0) / totals.length;
    // Weighted: cheaper meal → bigger slice, capped between half and double an equal slice.
    const w = players.map((p, i) => (weighted ? Math.min(2, Math.max(0.5, avg / totals[i])) : 1));
    const sum = w.reduce((a, b) => a + b, 0);
    const slices = [];
    let a0 = 0;
    players.forEach((p, i) => { const span = (w[i] / sum) * Math.PI * 2; slices.push({ p, a0, a1: a0 + span, pct: w[i] / sum }); a0 += span; });

    el.innerHTML = `${closeBtn}
      <div class="game-top"><span class="muted">${weighted ? "Weighted by meal" : "Equal slices"}</span></div>
      <div class="wheel-box"><span class="wheel-pin"></span><canvas width="640" height="640"></canvas></div>
      <div class="game-mid tight"><p class="game-who" data-msg>Spin it</p><p class="game-hint" data-sub>${weighted ? "Cheaper meals get bigger slices, up to double" : "Everyone gets the same slice"}</p></div>
      <button class="game-pad" data-pad>Spin</button>`;
    const cv = $("canvas", el), g = cv.getContext("2d"), pad = $("[data-pad]", el);
    const css = getComputedStyle(document.documentElement);
    const ink = css.getPropertyValue("--ink").trim(), paper = css.getPropertyValue("--card").trim(),
      raised = css.getPropertyValue("--bg").trim(), red = css.getPropertyValue("--red").trim(), font = css.getPropertyValue("--font").trim();
    let rot = 0, win = null;
    const draw = () => {
      const R = 300, c = 320;
      g.clearRect(0, 0, 640, 640);
      slices.forEach((s, i) => {
        g.beginPath(); g.moveTo(c, c);
        g.arc(c, c, R, s.a0 + rot - Math.PI / 2, s.a1 + rot - Math.PI / 2);
        g.closePath();
        g.fillStyle = win === s ? red : i % 2 ? raised : paper;
        g.fill();
        g.strokeStyle = ink; g.globalAlpha = 0.25; g.lineWidth = 2; g.stroke(); g.globalAlpha = 1;
        const mid = (s.a0 + s.a1) / 2 + rot - Math.PI / 2;
        g.save(); g.translate(c, c); g.rotate(mid);
        g.fillStyle = win === s ? "#fff" : ink;
        g.font = `600 28px ${font}`;
        g.textAlign = "right"; g.textBaseline = "middle";
        const name = s.p.name.length > 10 ? s.p.name.slice(0, 9) + "…" : s.p.name;
        g.fillText(name, R - 24, 0);
        g.restore();
      });
      g.beginPath(); g.arc(c, c, R, 0, Math.PI * 2); g.strokeStyle = ink; g.lineWidth = 3; g.stroke();
      g.beginPath(); g.arc(c, c, 10, 0, Math.PI * 2); g.fillStyle = ink; g.fill();
    };
    draw();
    $("[data-quit]", el).onclick = () => { end(el); done(null); };
    pad.onclick = () => {
      pad.disabled = true; pad.textContent = "Spinning";
      buzz(10);
      // Pick the loser by weight, then land the pin somewhere inside their slice.
      let r = Math.random(), pickS = slices[slices.length - 1];
      for (const s of slices) { if (r < s.pct) { pickS = s; break; } r -= s.pct; }
      const inside = pickS.a0 + (0.15 + Math.random() * 0.7) * (pickS.a1 - pickS.a0);
      const from = rot % (Math.PI * 2);
      const to = Math.PI * 2 * 6 + (Math.PI * 2 - inside);
      const t0 = performance.now(), dur = 4600;
      let lastSlice = null;
      const step = (now) => {
        const t = Math.min(1, (now - t0) / dur);
        const e = 1 - Math.pow(1 - t, 4);
        rot = from + (to - from) * e;
        const at = ((Math.PI * 2 - (rot % (Math.PI * 2))) + Math.PI * 2) % (Math.PI * 2);
        const under = slices.find((s) => at >= s.a0 && at < s.a1);
        if (under !== lastSlice) { lastSlice = under; buzz(4); }
        draw();
        if (t < 1) return requestAnimationFrame(step);
        win = pickS; draw(); buzz([30, 40, 30]);
        $("[data-msg]", el).textContent = `${pickS.p.name} pays`;
        $("[data-sub]", el).textContent = `${Math.round(pickS.pct * 100)}% chance`;
        pad.disabled = false; pad.textContent = "Done";
        pad.onclick = () => { end(el); done({ loserId: pickS.p.id, detail: `Roulette, ${Math.round(pickS.pct * 100)}% slice` }); };
      };
      requestAnimationFrame(step);
    };
  });
}
