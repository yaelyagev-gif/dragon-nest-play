// Dragon Nest · playable first pass.
// Art: only the supplied pack, loaded by manifest asset ID. Strings, numbers, prices and timers are live UI.
// Economy and events come from config/*.json (remote-configurable). No advertising of any kind.
import { Board, nextStep } from "./engine/solver.mjs";
import { S } from "./strings.js";
import { createAnalytics } from "./analytics.js";
import { createBilling } from "./billing.js";
import * as DPR from "./dailywins.js";
import * as LIVES from "./lives.js";
import { createHaptics } from "./haptics.js";
import { createSfx } from "./sfx.js";
import * as FTU from "./ftue.js";

const BUILD = "0.4.1-test";
const app = document.getElementById("app");
const HAPTIC = createHaptics({ enabled: () => save?.settings?.haptics !== false });
const SFX = createSfx({ enabled: () => save?.settings?.sound !== false });
/** board and UI feedback: vibration + sound for the same event */
const buzz = (k) => { HAPTIC.play(k); SFX.play(k); };
const $ = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const fmt = (n) => Math.round(n).toLocaleString("en-US");
const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

let M, ECON, LIVE, LEVELS, save, track, billing;
const A = (id) => { const a = M.byId[id]; if (!a) { console.warn("missing asset", id); return ""; } return "assets/" + a.path; };

// ---------------------------------------------------------------- save
const SAVE_KEY = "dragon-nest.save.v1";
function loadSave() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(SAVE_KEY)); } catch {}
  return s || { v: 1, level: 1, coins: ECON.startingCoins, attempts: {}, gift: { index: 0, last: null }, inventory: {}, hatchlings: ["dragon_mint"], playerId: (crypto.randomUUID?.() || String(Math.random()).slice(2)), dpr: null, dprApplied: [], dprOutbox: [], lives: null, settings: { reducedMotion: false, haptics: true, sound: true, testTools: false, unlockAll: false }, seenTips: {}, firstAttemptWins: 0 };
}
function migrate(s) { if (!s.lives) s.lives = LIVES.fresh(ECON.lives); if (s.dpr && !s.dpr.grants) s.dpr = null; if (s.settings && s.settings.haptics === undefined) s.settings.haptics = true; if (s.settings && s.settings.sound === undefined) s.settings.sound = true; return s; }
function persist() { try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch {} }
function addCoins(n, source) { save.coins += n; persist(); refreshCoins(); track("coin_earn", { amount: n, source, balance: save.coins }); }
function spendCoins(n, sink) { if (save.coins < n) return false; save.coins -= n; persist(); refreshCoins(); track("coin_spend", { amount: n, sink, balance: save.coins }); return true; }

const unlocked = (feature) => save.settings.unlockAll || save.level >= (ECON.featureUnlocks[feature] ?? 1);
const boosterUnlocked = (k) => save.settings.unlockAll || save.level >= ECON.boosters[k].unlockLevel;
const eventOn = (ev) => LIVE[ev].live || LIVE[ev].previewInTestBuild;

// ---------------------------------------------------------------- level data
function levelData(num) {
  const row = LEVELS.levels[Math.min(num, LEVELS.levels.length) - 1];
  const o = Object.fromEntries(LEVELS.fields.map((f, i) => [f, row[i]]));
  o.regions = [...o.regions].map((c) => c.charCodeAt(0) - 97);
  o.solution = [...o.solution].map((c) => parseInt(c, 36)); // base-36 so 11×11 and 12×12 columns (10, 11) fit in one character
  return o;
}
// Graphics V2 (7 Dec): 16 candy tile colours; every region on an N×N board gets its own colour (boards go up to 12×12).
const COLORS = ["violet", "gold", "sky", "coral", "leaf", "rose", "navy", "orange", "teal", "lavender", "lime", "blue", "brown", "mint", "blush", "peach"];
const TILE = Object.fromEntries(COLORS.map((c) => [c, c]));
const hexRGB = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
const PAL = { violet: "#8547D2", lavender: "#C39AF0", rose: "#F172B2", blush: "#F8B8D1", coral: "#F47C74", orange: "#F49A48", gold: "#F6CE46", lime: "#A9DE54", leaf: "#55BD68", mint: "#91E5BA", teal: "#27BBAE", sky: "#55BCEB", blue: "#4176CC", navy: "#454C9F", brown: "#B97442", peach: "#F6B27E" };
const colDist = (a, b) => { const [r1, g1, b1] = hexRGB(PAL[a]), [r2, g2, b2] = hexRGB(PAL[b]), rm = (r1 + r2) / 2; return Math.sqrt((2 + rm / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - rm) / 256) * (b1 - b2) ** 2); };
const MAXM = () => ECON.mistakesAllowed ?? 3;
/** region -> tile colour. Every region gets a different colour (N ≤ 12 < 16). Regions that touch get the most
 *  different colours available (largest-degree first, maximise the smallest distance to already-coloured neighbours). */
function colourRegions(n, regions) {
  const adj = Array.from({ length: n }, () => new Set());
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const g = regions[r * n + c];
    for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
      const rr = r + dr, cc = c + dc;
      if (rr < n && cc >= 0 && cc < n && regions[rr * n + cc] !== g) { adj[g].add(regions[rr * n + cc]); adj[regions[rr * n + cc]].add(g); }
    }
  }
  const pool = COLORS.slice(0, Math.min(COLORS.length, Math.max(n + 3, 8)));
  const out = [], used = new Set();
  const order = [...Array(n).keys()].sort((a, b) => adj[b].size - adj[a].size || a - b);
  for (const g of order) {
    let best = null, bestD = -1;
    for (const c of pool) {
      if (used.has(c)) continue;
      const nb = [...adj[g]].map((h) => out[h]).filter(Boolean);
      const d = nb.length ? Math.min(...nb.map((x) => colDist(c, x))) : 999;
      if (d > bestD) { bestD = d; best = c; }
    }
    out[g] = best || COLORS.find((c) => !used.has(c));
    used.add(out[g]);
  }
  return out;
}

// ---------------------------------------------------------------- shared UI
// In-puzzle header (level + coins). The lobby, Shop and Events use topBar() below.
function hud(title) {
  return $(`<div class="hud"><div class="plate title">${title}</div><div class="plate coins"><img src="${A("HUD/coin_icon")}" alt=""><span data-coins>${fmt(save.coins)}</span></div></div>`);
}
const refreshCoins = () => app.querySelectorAll("[data-coins]").forEach((e) => (e.textContent = fmt(save.coins)));

// ---------------------------------------------------------------- lives
const LC = () => ECON.lives;
function settleLives() {
  const before = save.lives?.count;
  save.lives = LIVES.settle(save.lives, Date.now(), LC());
  if (before != null && save.lives.count > before) track?.("life_refill", { lives: save.lives.count, gained: save.lives.count - before, source: "timer" });
  persist();
  return save.lives;
}
function livesText() {
  const L = settleLives(), ms = LIVES.msToNext(L, Date.now());
  return { count: `${L.count}/${LC().max}`, timer: ms == null ? S.livesFull : LIVES.mmss(ms) };
}
function refreshLives() {
  const t = livesText();
  app.querySelectorAll("[data-lives]").forEach((e) => (e.textContent = t.count));
  app.querySelectorAll("[data-lives-timer]").forEach((e) => (e.textContent = t.timer));
}
setInterval(() => { if (save && ECON) refreshLives(); }, 1000);

/** Top bar (Mockups/01_lobby): avatar + settings at upper left, lives and Coins in the middle, Daily Gift at upper right. */
function topBar() {
  const t = livesText();
  const bar = $(`<header class="topbar">
    <button class="tb-avatar" aria-label="${S.profileAndSettings}"><img class="fr" src="${A("HUD/avatar_frame")}" alt=""><img class="av" src="${A("HUD/avatar_mint")}" alt=""><img class="gear" src="${A("HUD/settings_icon")}" alt=""></button>
    <button class="tb-plate tb-lives" aria-label="${S.lives}"><img src="${A("HUD/heart_full")}" alt=""><b data-lives>${t.count}</b><span data-lives-timer>${t.timer}</span></button>
    <button class="tb-plate tb-coins" aria-label="${S.coins}"><img src="${A("HUD/coin_icon")}" alt=""><b data-coins>${fmt(save.coins)}</b><img class="plus" src="${A("HUD/coin_plus")}" alt="${S.getCoins}"></button>
    <button class="tb-gift" aria-label="${S.dailyGift}"><img class="fr" src="${A("HUD/daily_gift_tile")}" alt=""><img class="gi" src="${A("HUD/daily_gift_icon")}" alt="">${giftAvailable() && unlocked("dailyGift") ? `<span class="dot"></span>` : ""}</button>
  </header>`);
  bar.querySelector(".tb-avatar").onclick = openSettings;
  bar.querySelector(".tb-lives").onclick = openLivesInfo;
  bar.querySelector(".tb-coins").onclick = renderStore;
  bar.querySelector(".tb-gift").onclick = renderDailyGift;
  return bar;
}
/** Bottom navigation (Mockups): Shop left, Lobby centre, Events right. */
function nav(current) {
  const n = $(`<nav class="nav2"></nav>`);
  for (const [id, label, icon, fn, sub] of [["shop", S.tabShop, "Tabs/shop_icon", renderStore], ["lobby", S.tabLobby, "Tabs/lobby_icon", renderLobby], ["events", S.tabEvents, "Tabs/events_icon", renderEvents, S.comingSoon]]) {
    const b = $(`<button class="${id === current ? "on" : ""}" ${id === current ? 'aria-current="page"' : ""} data-tab="${id}"><img class="ico ico-${id}" src="${A(icon)}" alt=""><span class="lbl">${label}</span>${sub ? `<span class="tab-badge">${sub}</span>` : ""}</button>`);
    if (sub) b.setAttribute("aria-label", `${label}, ${sub}`);
    b.onclick = fn;
    n.append(b);
  }
  return n;
}
function openLivesInfo() {
  const L = settleLives(), ms = LIVES.msToNext(L, Date.now());
  const items = [$(`<h1>${S.lives}</h1>`), $(`<div class="reward"><img src="${A("HUD/heart_full")}" alt=""><span data-lives>${L.count}/${LC().max}</span></div>`),
    $(`<p class="sub">${ms == null ? S.livesFullBody : S.livesNext(LC().refillMinutes)} ${ms == null ? "" : `<b data-lives-timer>${LIVES.mmss(ms)}</b>`}</p>`), $(`<p class="note">${S.livesRule(LC().max, LC().refillMinutes)}</p>`)];
  if (LC().bundle && L.count + LC().bundle.lives <= LC().max) items.push(buyFiveLivesButton(() => app.querySelector(".scrim")?.remove()));
  if (L.count < LC().max) items.push(restoreLifeButton(() => app.querySelector(".scrim")?.remove()));
  modal(items);
}
/** Buy 5 lives with Coins (Yael, 6 Dec). Only offered while all 5 fit under the cap. */
function buyFiveLivesButton(after) {
  const B = LC().bundle;
  const b = button(`<img src="${A("HUD/heart_full")}" alt="">${S.buyLives(B.lives, fmt(B.cost))}`, "purchase wide", () => {
    if (settleLives().count + B.lives > LC().max) return toast(S.livesNoRoom, true);
    if (!spendCoins(B.cost, "lives_bundle")) return shopPopup("lives_bundle", B.cost);
    save.lives = LIVES.add(save.lives, B.lives, Date.now(), LC()); persist();
    track("life_refill", { lives: save.lives.count, gained: B.lives, source: "lives_bundle", cost: B.cost });
    refreshLives(); after?.();
  });
  b.classList.toggle("short", save.coins < B.cost); // still tappable: short on Coins opens the Shop pop-up
  return b;
}
/** Restore one life with the fixed-price Restore Life booster (inventory first, else Coins). */
function restoreLifeButton(after) {
  const heal = ECON.boosters.heal;
  const b = button(`<img src="${A("HUD/heart_full")}" alt="">${S.restoreLife(fmt(heal.cost))}`, "alt wide", () => {
    if (settleLives().count >= LC().max) return after?.();
    const paid = payFor("heal");
    if (!paid) return shopPopup("heal", ECON.boosters.heal.cost);
    save.lives = LIVES.add(save.lives, 1, Date.now(), LC()); persist();
    track("booster_use", { booster: "heal", cost: paid === "coins" ? heal.cost : 0, paid_with: paid, from: "lives" });
    track("life_refill", { lives: save.lives.count, gained: 1, source: "restore_life" });
    refreshLives(); after?.();
  });
  b.classList.toggle("short", !(save.inventory.heal || save.coins >= heal.cost));
  return b;
}
function screen(cls) { app.innerHTML = ""; const s = $(`<div class="screen ${cls}"></div>`); app.append(s); app.append($(`<div class="devtag">Dragon Nest ${BUILD} · friends preview · no ads</div>`)); return s; }
let toastTimer;
function toast(msg, global) {
  let t = app.querySelector(".toast");
  if (!t) { t = $(`<div class="toast" role="status"></div>`); app.append(t); }
  if (global) t.style.top = "45%";
  t.textContent = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.textContent = ""), 3200);
}
function modal(inner, { closable = true, onClose } = {}) {
  const sc = $(`<div class="scrim${G ? " in-game" : ""}" role="dialog" aria-modal="true"><div class="modal panel"></div></div>`);
  const m = sc.firstElementChild;
  if (closable) { const x = $(`<button class="x" aria-label="${S.close}"><img src="${A("UI/icon_close_dark")}" alt=""></button>`); x.onclick = () => { sc.remove(); onClose?.(); }; m.append(x); }
  m.append(...(Array.isArray(inner) ? inner : [inner]));
  app.append(sc);
  return sc;
}
function button(label, cls, fn) { const b = $(`<button class="btn ${cls || ""}">${label}</button>`); b.onclick = fn; return b; }
function confetti() {
  if (save.settings.reducedMotion || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const c = $(`<div class="confetti"></div>`);
  for (let i = 0; i < 18; i++) {
    const img = document.createElement("img");
    img.src = A(i % 3 ? "VFX/sparkle" : "VFX/star");
    Object.assign(img.style, { left: `${10 + Math.random() * 80}%`, top: `${45 + Math.random() * 30}%`, width: `${30 + Math.random() * 40}px`, animationDelay: `${Math.random() * 0.4}s` });
    c.append(img);
  }
  const burst = document.createElement("img"); burst.src = A("VFX/confetti_burst"); Object.assign(burst.style, { left: "15%", top: "18%", width: "70%" }); c.append(burst);
  app.append(c); setTimeout(() => c.remove(), 2200);
}

// ---------------------------------------------------------------- loading
async function boot() {
  // light tick on every button; specific events (place, win, gift...) run after this and replace it
  app.addEventListener("click", (e) => { if (e.target.closest("button, .tb-plate, .tb-avatar, .tb-gift, .dw2")) buzz("tap"); }, true);
  [M, ECON, LIVE, LEVELS] = await Promise.all(["assets/manifest.json", "config/economy.json", "config/liveops.json", "data/levels.json"].map((u) => fetch(u).then((r) => r.json())));
  M.byId = Object.fromEntries(M.assets.map((a) => [a.id, a]));
  save = migrate(loadSave());
  // test builds only: a link ending in #level-20 opens on level 20 (applied once per link, so later progress is kept)
  const jumpTo = save.settings.testTools && /^#level-(\d+)$/.exec(location.hash);
  if (jumpTo && save.lastJump !== location.hash) { const v = +jumpTo[1]; if (v >= 1 && v <= LEVELS.levels.length) { save.level = v; save.lastJump = location.hash; save.seenTips.ftue = "done"; save.seenTips.ftueL2 = true; persist(); } }
  settleLives();
  track = createAnalytics({ build: BUILD, getSave: () => save });
  billing = createBilling({ econ: ECON });
  if (save.settings.reducedMotion) app.classList.add("reduced");
  const s = screen("loading bg-glade");
  s.append($(`<img class="logo" src="${A("Branding/wordmark")}" alt="Dragon Nest">`));
  const bar = $(`<div class="bar" role="progressbar"><img src="${A("UI/progress_track")}" alt=""><div class="fill"><img src="${A("UI/progress_fill")}" alt=""></div></div>`);
  s.append(bar);
  const ids = M.assets.filter((a) => a.status === "production").map((a) => a.id);
  let done = 0;
  await Promise.all(ids.map((id) => new Promise((res) => { const i = new Image(); i.onload = i.onerror = () => { done++; bar.querySelector(".fill").style.width = `${(100 * done) / ids.length}%`; res(); }; i.src = A(id); })));
  track("session_start", { level: save.level, coins: save.coins });
  flushOutbox();
  renderLobby();
}

// ---------------------------------------------------------------- lobby (Mockups/01_lobby)
function renderLobby() {
  const s = screen("lobby2 bg-glade");
  s.append(topBar());
  s.append($(`<img class="wordmark" src="${A(M.byId["Branding/wordmark_lilac_gold"] ? "Branding/wordmark_lilac_gold" : "Branding/wordmark")}" alt="Dragon Nest">`));
  s.append($(`<div class="nest"><img class="egg" src="${A("Lobby/nest_egg")}" alt=""><img class="hero" src="${A("Characters/dragon_mint")}" alt=""></div>`));
  if (dprOn()) {
    const st = dprState(), pend = (save.dwPending || []).filter((g) => g.cycle === st.cycle).length;
    s.append(dailyWinsStrip({ ...st, count: st.count - pend, grants: st.grants.slice(0, st.count - pend) }, DPRC()));
  }
  const done = save.level > LEVELS.levels.length;
  const playBtn = button(done ? S.allDone : S.playLevel(save.level), "play", () => { pulsePlay = false; done ? toast(S.allDone, true) : startLevel(save.level); });
  if (pulsePlay && !done) playBtn.classList.add("pulse"); // after a win the Play button flashes until it's tapped
  s.append(playBtn);
  lobbyIdle(s);
  s.append(nav("lobby"));
  startResetTicker();
  if (save.dwPending?.length) setTimeout(showGiftPopup, save.settings.reducedMotion ? 0 : 350);
}

// ---------------------------------------------------------------- Events tab: Coming Soon (Mockups/03_events)
/** Lobby dragon: after ~2 s with no touch it plays a short idle sequence (looks around, blinks, thinks, looks a bit sad, yawns)
 *  and returns to Characters/dragon_mint between sequences. The AR-07 frames share dragon_mint's 512×512 canvas and silhouette,
 *  so only the image source changes: same element, same rect, same pivot, nothing moves. A touch resets to neutral. */
const IDLE_SEQS = [["look_left", "look_right"], ["blink"], ["think", "scratch"], ["look_right", "blink"], ["sad"], ["look_left", "think"], ["yawn"], ["blink", "sad"]];
const IDLE_HOLD = { blink: 120, yawn: 1100, look_left: 650, look_right: 650, think: 800, sad: 800 };
function lobbyIdle(scr) {
  const hero = scr.querySelector(".nest .hero"); if (!hero) return;
  const have = (f) => !!M.byId["Lobby/dragon_" + f];
  const real = IDLE_SEQS.flat().some(have);
  const still = save.settings.reducedMotion || matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (real) for (const f of new Set(IDLE_SEQS.flat())) if (have(f)) { const im = new Image(); im.src = A("Lobby/dragon_" + f); } // preload: no flicker on swap
  let timer = null, seq = 0, scratch = null;
  const canScratch = real && have("think") && !!M.byId["Lobby/dragon_think_scratch_body"] && !!M.byId["Lobby/dragon_think_scratch_paw"];
  if (canScratch && !still) for (const id of ["Lobby/dragon_think_scratch_body", "Lobby/dragon_think_scratch_paw"]) { const im = new Image(); im.src = A(id); }
  const show = (f) => {
    if (real) hero.src = A(f ? "Lobby/dragon_" + f : "Characters/dragon_mint");
    else hero.dataset.mood = f && !still ? f : ""; // stand-in tilt only when there are no expression frames
    hero.dataset.face = f || "neutral";
  };
  const run = () => {
    if (!hero.isConnected) return;
    const s = IDLE_SEQS[seq++ % IDLE_SEQS.length].filter((f) => (f === "scratch" ? canScratch && !still : !real || have(f)));
    let i = 0;
    const next = () => {
      if (!hero.isConnected) return;
      if (i < s.length && s[i] === "scratch") { i++; scratch = headScratch(hero, () => { scratch = null; timer = setTimeout(next, 450); }); return; } // hold think briefly after the gesture
      if (i < s.length) { const f = s[i++]; show(f); timer = setTimeout(next, (IDLE_HOLD[f] || 700) + (f === "blink" ? 0 : Math.random() * 150)); }
      else { show(null); timer = setTimeout(run, 1800 + Math.random() * 1500); } // back to the original between sequences
    };
    next();
  };
  const arm = () => { clearTimeout(timer); scratch?.cancel(); scratch = null; show(null); timer = setTimeout(run, 2000); };
  // Tap the dragon: it chuckles once (Lobby/Chuckle, 780 ms). Extra taps while it laughs are ignored; then neutral + idle timer again.
  let chuckling = false;
  const chuckle = (e) => {
    if (!e.target.closest(".nest .hero")) return false;
    if (chuckling) return true;
    clearTimeout(timer); scratch?.cancel(); scratch = null; show(null);
    chuckling = true; track("lobby_dragon_tap", {});
    playChuckle(hero, still, () => { chuckling = false; arm(); });
    return true;
  };
  scr.addEventListener("pointerdown", (e) => { if (!chuckle(e)) arm(); }, true);
  if (M.byId["Lobby/Chuckle/frame_00"]) loadChuckle(); // preload the frames
  arm();
}
/** Head scratch (Lobby/scratch_motion.json): starting on the thinking face, fade in the body plate + a separate paw layer drawn in
 *  the dragon's exact 512×512 rect, animate only the paw (pivot 96,146 of its 192×192 canvas, anchored at each keyframe's point
 *  in body space, CCW rotation), fade back to the thinking face, then call done(). */
let CHUCKLE = null;
function loadChuckle() {
  if (CHUCKLE) return Promise.resolve(CHUCKLE);
  return fetch(A("Lobby/Chuckle/frame_00").replace("frame_00.png", "chuckle_motion.json")).then((r) => r.json()).then((mo) => {
    CHUCKLE = mo; CHUCKLE.imgs = mo.frames.map((f) => { const im = new Image(); im.src = "assets/" + f.path; return im; }); return mo;
  });
}
/** Swap the hero image through the chuckle frames (same 512×512 canvas and rect as dragon_mint, so the feet stay planted). */
function playChuckle(hero, still, done) {
  const back = () => { if (hero.isConnected) hero.src = A("Characters/dragon_mint"); done(); };
  if (!M.byId["Lobby/Chuckle/frame_00"]) return setTimeout(back, 0);
  if (still) { hero.src = A("Lobby/Chuckle/frame_13"); return setTimeout(back, 700); } // reduced motion: one static happy frame, briefly
  loadChuckle().then((mo) => {
    let k = 0;
    const step = () => {
      if (!hero.isConnected) return done();
      if (k >= mo.frames.length) return back();
      const f = mo.frames[k++]; hero.src = "assets/" + f.path; setTimeout(step, f.duration_ms);
    };
    step();
  }).catch(back);
}
let SCRATCH = null;
function headScratch(hero, done) {
  const box = $(`<div class="scratch" aria-hidden="true"><img class="sbody" src="${A("Lobby/dragon_think_scratch_body")}" alt=""><img class="spaw" src="${A("Lobby/dragon_think_scratch_paw")}" alt=""></div>`);
  Object.assign(box.style, { left: hero.offsetLeft + "px", top: hero.offsetTop + "px", width: hero.offsetWidth + "px", height: hero.offsetHeight + "px" });
  hero.after(box);
  const paw = box.querySelector(".spaw");
  let anims = [], cancelled = false, t = null;
  const go = (mo) => {
    if (cancelled) return;
    const [W] = mo.canvas_px, [pw, ph] = mo.paw_size_px, [px, py] = mo.paw_pivot_px, total = mo.keyframes[mo.keyframes.length - 1].time_ms, fade = mo.blend_in_out_ms || 120;
    Object.assign(paw.style, { width: (pw / W) * 100 + "%", height: (ph / W) * 100 + "%", transformOrigin: `${(px / pw) * 100}% ${(py / ph) * 100}%` });
    const frames = mo.keyframes.map((k) => ({ offset: k.time_ms / total, left: ((k.anchor_x - px) / W) * 100 + "%", top: ((k.anchor_y - py) / W) * 100 + "%", transform: `rotate(${-k.rotation_deg_counterclockwise}deg) scale(${k.uniform_scale})`, easing: "ease-in-out" }));
    anims.push(paw.animate(frames, { duration: total, fill: "both" }));
    anims.push(box.animate([{ opacity: 0 }, { opacity: 1, offset: fade / (total + fade) }, { opacity: 1, offset: total / (total + fade) }, { opacity: 0 }], { duration: total + fade, fill: "both" }));
    t = setTimeout(() => { box.remove(); if (!cancelled) done(); }, total + fade);
  };
  if (SCRATCH) go(SCRATCH);
  else fetch(A("Lobby/dragon_think_scratch_body").replace("dragon_think_scratch_body.png", "scratch_motion.json")).then((r) => r.json()).then((mo) => { SCRATCH = mo; go(mo); }).catch(() => { box.remove(); if (!cancelled) done(); });
  return { cancel() { cancelled = true; clearTimeout(t); anims.forEach((a) => a.cancel()); box.remove(); } };
}
function renderEvents() {
  const s = screen("events2 bg-glade");
  s.append(topBar());
  const card = $(`<section class="soon"><h1>${S.tabEvents}</h1><img class="art" src="${A("Events/coming_soon_art")}" alt="${S.comingSoon}"></section>`);
  s.append(card); s.append(nav("events"));
  track("events_view", { state: "coming_soon" });
}

// ---------------------------------------------------------------- daily gift (proposal)
function giftAvailable() { return save.gift.last !== today(); }
function renderDailyGift() {
  if (!unlocked("dailyGift") || !eventOn("dailyGift")) return toast(S.unlocksAt(ECON.featureUnlocks.dailyGift), true);
  const s = screen("gift bg-glade");
  s.append(topBar());
  const cfg = LIVE.dailyGift;
  const card = $(`<div class="card panel below-top"><h1>${S.dailyGift}</h1><p class="sub">${S.dailyGiftSub}</p><img class="hero-art" src="${A("Daily_Gift/gift_box")}" alt=""><div class="days"></div></div>`);
  const days = card.querySelector(".days");
  const avail = giftAvailable();
  cfg.days.forEach((d, i) => {
    const state = i < save.gift.index ? "claimed" : i === save.gift.index && avail ? "available" : "upcoming";
    days.append($(`<div class="day" aria-label="${S.day} ${d.day}: ${d.coins} ${S.coins} ${state}"><img src="${A("Daily_Gift/day_" + state)}" alt=""><span>${d.day}</span><small>${fmt(d.coins)}</small></div>`));
  });
  const d = cfg.days[save.gift.index % cfg.days.length];
  const claim = button(avail ? S.claimGift : S.comeBackTomorrow, "wide", () => {
    if (!giftAvailable()) return;
    addCoins(d.coins, "daily_gift");
    for (const [k, v] of Object.entries(d.boosters || {})) save.inventory[k] = (save.inventory[k] || 0) + v;
    save.gift = { index: (save.gift.index + 1) % cfg.days.length, last: today() };
    persist();
    track("event_claim", { event: "daily_gift", day: d.day, coins: d.coins, boosters: d.boosters || null });
    confetti();
    renderDailyGift();
    toast(S.claimed(d.coins, d.boosters), true);
  });
  claim.disabled = !avail;
  card.append(claim);
  s.append(card); s.append(nav("lobby"));
}

// ---------------------------------------------------------------- Daily Wins (proposal)
const DPRC = () => LIVE.dailyWins;
function dprState() { save.dpr = DPR.current(save.dpr, Date.now(), DPRC()); return save.dpr; }
const dprOn = () => eventOn("dailyWins") && unlocked("dailyWins");
const rewardIcon = (rw) => (rw.type === "coins" ? A("HUD/coin_icon") : A(ECON.boosters[rw.booster].asset));
const rewardLabel = (rw) => (rw.type === "coins" ? `${fmt(rw.amount)} ${S.coins}` : rw.amount > 1 ? `${rw.amount} × ${ECON.boosters[rw.booster].label}` : `1 ${ECON.boosters[rw.booster].label}`);
/** A won gift waits, unopened, until the player is back in the lobby (Yael, 6 Dec). */
function applyGrant(g, source) {
  save.dwPending ||= [];
  if (save.dprApplied.includes(g.gameId) || save.dwPending.some((x) => x.gameId === g.gameId)) return false; // idempotent on this device too
  save.dwPending.push({ ...g, cycle: save.dpr.cycle, authority: source });
  track("event_grant", { event: "daily_wins", slot: g.slot, cycle: save.dpr.cycle, game_id: g.gameId, authority: source });
  persist();
  return true;
}
/** Credit a gift when the player opens and collects it in the lobby pop-up. */
function collectGift(g) {
  save.dwPending = (save.dwPending || []).filter((x) => x.gameId !== g.gameId);
  if (save.dprApplied.includes(g.gameId)) return persist();
  save.dprApplied = [...save.dprApplied.slice(-50), g.gameId];
  const rw = g.reward;
  if (rw.type === "coins") addCoins(rw.amount, "daily_wins");
  else { save.inventory[rw.booster] = (save.inventory[rw.booster] || 0) + rw.amount; track("booster_grant", { booster: rw.booster, amount: rw.amount, source: "daily_wins" }); }
  track("event_claim", { event: "daily_wins", slot: g.slot, reward: rw, cycle: g.cycle, game_id: g.gameId, authority: g.authority, auto: false });
  persist();
}
/** Lobby pop-up: the closed gift first, then what was inside, then Collect. One pop-up per gift won. */
function showGiftPopup() {
  const g = (save.dwPending || [])[0];
  if (!g || app.querySelector(".scrim")) return;
  const n = DPR.slotCount(DPRC());
  const sc = modal([$(`<h1>${S.giftWon(g.slot, n)}</h1>`), $(`<p class="sub">${S.giftTapToOpen}</p>`), $(`<img class="art gift-closed" src="${A("Daily_Wins/mystery_gift")}" alt="${S.giftN(g.slot)}">`)], { closable: false });
  const box = sc.querySelector(".modal");
  const open = button(S.openGift, "purchase wide", () => {
    buzz("gift");
    track("gift_open", { event: "daily_wins", slot: g.slot });
    box.classList.add("gift-revealed");
    box.querySelector(".sub").textContent = S.giftInside;
    const art = box.querySelector(".gift-closed");
    art.src = g.reward.type === "coins" ? A(coinArt(g.reward.amount)) : A(ECON.boosters[g.reward.booster].asset);
    art.className = "art gift-reward"; art.alt = rewardLabel(g.reward);
    open.replaceWith($(`<div class="reward">${g.reward.type === "coins" ? `<img src="${A("HUD/coin_icon")}" alt="">+${fmt(g.reward.amount)} ${S.coins}` : `+${rewardLabel(g.reward)}`}</div>`), collect);
    confetti();
  });
  const collect = button(S.collect, "wide", () => { collectGift(g); sc.remove(); refreshCoins(); renderLobby(); });
  box.append(open);
  box.querySelector(".gift-closed").onclick = () => open.click();
}
/** Coin reward art from the supplied pack, sized to the amount. */
const coinArt = (amt) => (amt >= 15 ? "Shop/pack_8500" : amt >= 10 ? "Shop/pack_3000" : "HUD/coin_icon");
/** Report a win (only wins count for Daily Wins). The server is the authority when reachable;
 *  offline, the same shared rules run locally and the report waits in an outbox for the server. */
async function reportGame(outcome) {
  if (!dprOn()) return null;
  const gameId = `${save.playerId}:${G.num}:${G.attempt}:${Math.round(G.start)}`;
  const body = { playerId: save.playerId, gameId, outcome, level: G.num };
  if (outcome !== "win") return null; // losses never touch Daily Wins progress
  try {
    const r = await fetch("api/daily-wins/complete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(r.status);
    const res = await r.json();
    save.dpr = res.state; persist();
    if (res.grant) { applyGrant(res.grant, "server"); return res.grant; }
    return null;
  } catch {
    const res = DPR.completeGame(dprState(), { playerId: save.playerId, gameId, outcome }, Date.now(), DPRC());
    save.dpr = res.state;
    save.dprOutbox = [...save.dprOutbox, body].slice(-20);
    persist();
    if (res.grant) { applyGrant(res.grant, "local-offline"); return res.grant; }
    return null;
  }
}
async function flushOutbox() {
  if (!save.dprOutbox?.length) return;
  const keep = [];
  for (const b of save.dprOutbox) {
    try { const r = await fetch("api/daily-wins/complete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); if (!r.ok) throw 0; const res = await r.json(); save.dpr = res.state; }
    catch { keep.push(b); }
  }
  save.dprOutbox = keep; persist();
}
const hm = (ms) => { const m = Math.max(0, Math.floor(ms / 60000)); return S.resetsIn(Math.floor(m / 60), m % 60); };
let dprTimer;
/** Daily Wins strip (Mockups/01_lobby): five generic gifts; the next one highlighted, earned ones checked.
 *  What a gift holds stays hidden until it is earned (it is shown in the win screen then). */
function dailyWinsStrip(st, cfg) {
  const n = DPR.slotCount(cfg), won = Math.min(st.count, n);
  const strip = $(`<section class="dw2" aria-label="${S.dailyWinsTitle}"><div class="dw2-head"><h2>${S.dailyWinsTitle}</h2><div class="dw2-meta"><span data-dw-count>${won}/${n}</span> <span class="sep">|</span> <span data-reset>${hm(DPR.msToReset(Date.now(), cfg))}</span></div></div><div class="dw2-slots"></div></section>`);
  const row = strip.querySelector(".dw2-slots");
  for (const sl of DPR.slotStates(st, cfg)) {
    const label = sl.state === "earned" ? `${S.giftN(sl.slot)}: ${sl.reward ? rewardLabel(sl.reward) : ""}, ${S.slotState.earned}` : `${S.giftN(sl.slot)}, ${S.slotState[sl.state]}`;
    row.append($(`<div class="dw2-slot ${sl.state}" data-state="${sl.state}" role="img" aria-label="${label}"><img class="bg" src="${A("Daily_Wins/slot_" + sl.state)}" alt=""><img class="gift" src="${A("Daily_Wins/mystery_gift")}" alt="">${sl.state === "earned" ? `<img class="check" src="${A("Daily_Wins/earned_check")}" alt="">` : ""}<span class="n">${sl.slot}</span></div>`));
  }
  strip.onclick = () => modal([$(`<h1>${S.dailyWinsTitle}</h1>`), $(`<p class="sub">${S.dprRule}</p>`), $(`<p class="note">${S.dwHidden}</p>`)]);
  return strip;
}
function startResetTicker() {
  clearInterval(dprTimer);
  const cfg = DPRC(), cycle = dprOn() ? dprState().cycle : null;
  dprTimer = setInterval(() => {
    const el = app.querySelector("[data-reset]");
    if (!el) return clearInterval(dprTimer);
    if (DPR.cycleId(Date.now(), cfg) !== cycle) { clearInterval(dprTimer); return renderLobby(); } // counter and all five gifts refresh together, with a new lineup
    el.textContent = hm(DPR.msToReset(Date.now(), cfg));
  }, 15000);
}

// ---------------------------------------------------------------- collection (proposal)
function checkHatchlings() {
  const got = [];
  for (const [id, lvl] of Object.entries(LIVE.collection.unlockAtLevel)) if (save.level >= lvl && !save.hatchlings.includes(id)) { save.hatchlings.push(id); got.push(id); }
  if (got.length) { persist(); got.forEach((id) => track("collection_unlock", { hatchling: id })); }
  return got;
}
function renderCollection() {
  const s = screen("collection bg-glade");
  s.append(topBar());
  const card = $(`<div class="card panel below-top"><h1>${S.collectionTitle}</h1><p class="sub">${S.collectionSub}</p><div class="grid2"></div></div>`);
  const g = card.querySelector(".grid2");
  for (const [id, lvl] of Object.entries(LIVE.collection.unlockAtLevel)) {
    const have = save.hatchlings.includes(id);
    const name = S.dragonNames[id];
    g.append($(`<div class="tile ${have ? "" : "locked"}"><img class="dragon" src="${A("Characters/" + id)}" alt="${have ? name : S.locked}">${have ? "" : `<img class="lockbadge" src="${A("UI/icon_lock_dark")}" alt="">`}<div>${have ? name : S.unlocksAt(lvl)}</div></div>`));
  }
  s.append(card); s.append(nav("lobby"));
}

// ---------------------------------------------------------------- Shop (Mockups/02_shop)
function renderStore() {
  const s = screen("shop2 bg-glade");
  s.append(topBar());
  const card = $(`<section class="shop-panel"><h1>${S.tabShop}</h1><div class="shop-grid"></div><p class="note">${S.priceNote}</p></section>`);
  const g = card.querySelector(".shop-grid");
  track("store_view", {});
  fillPacks(g);
  s.append(card); s.append(nav("shop"));
}
function fillPacks(g) {
  for (const p of ECON.store.packs.filter((p) => p.enabled && p.usdCents >= ECON.store.minimumUsdCents)) {
    const price = billing.displayPrice(p.sku); // localized by the billing provider
    const t = $(`<div class="pack"><img class="art" src="${A(p.asset)}" alt=""><div class="amt">${fmt(p.coins)} ${S.coins}</div></div>`);
    const b = $(`<button class="buy">${price}</button>`); b.onclick = () => confirmPurchase(p, price);
    t.append(b); g.append(t);
  }
}
/** Not enough Coins for something: open the Shop as a pop-up over the current screen (no coin balance on the board). */
function shopPopup(reason, need) {
  track("store_view", { from: "insufficient_coins", reason, need, coins: save.coins, ...(G ? { level_id: G.num } : {}) });
  const g = $(`<div class="shop-grid"></div>`); fillPacks(g);
  const sc = modal([$(`<h1>${S.needCoinsTitle}</h1>`), $(`<p class="sub">${S.needCoins(fmt(need), fmt(save.coins))}</p>`), g, $(`<p class="note">${S.priceNote}</p>`)]);
  sc.classList.add("shop-pop");
  return sc;
}
function confirmPurchase(p, price) {
  track("purchase_start", { sku: p.sku, coins: p.coins, usd_cents: p.usdCents });
  const sc = modal([
    $(`<h1>${S.confirmTitle}</h1>`), $(`<p class="sub">${S.confirmBody(fmt(p.coins), price)}</p>`), $(`<img class="art" src="${A(p.asset)}" alt="">`),
    button(S.buyFor(price), "purchase wide", async () => {
      sc.remove();
      const res = await billing.purchase(p.sku);
      if (res.ok) {
        addCoins(p.coins, "purchase");
        track("purchase_success", { sku: p.sku, coins: p.coins, usd_cents: p.usdCents, receipt: res.receipt, validated: res.validated });
        refreshCoins(); confetti();
        buzz("coins");
        app.querySelector(".scrim.shop-pop")?.remove(); // got the Coins: close the shop pop-up and go back to what they were doing
        const ty = modal([$(`<h1>${S.thanks}</h1>`), $(`<div class="reward"><img src="${A("HUD/coin_icon")}" alt="">+${fmt(p.coins)} ${S.coins}</div>`), button(S.ok, "wide", () => ty.remove())]);
        if (G) paint();
      } else {
        track("purchase_fail", { sku: p.sku, reason: res.reason });
        const fm = modal([$(`<h1>${S.purchaseFailed}</h1>`), $(`<p class="sub">${S.failReason[res.reason] || S.failReason.unknown}</p>`), button(S.ok, "wide", () => fm.remove())]);
      }
    }),
    button(S.cancel, "alt wide", () => { sc.remove(); track("purchase_cancel", { sku: p.sku }); }),
  ]);
}

// ---------------------------------------------------------------- settings (+ test tools)
function openSettings() {
  const st = save.settings;
  const box = $(`<div><h1>${S.settings}</h1></div>`);
  const opt = (key, label) => { const l = $(`<label class="opt">${label}<input type="checkbox" ${st[key] ? "checked" : ""}></label>`); l.querySelector("input").onchange = (e) => { st[key] = e.target.checked; persist(); if (key === "reducedMotion") app.classList.toggle("reduced", st[key]); if ((key === "haptics" || key === "sound") && st[key]) buzz("tap"); }; box.append(l); };
  box.append(button(`${S.hatchlings}`, "alt wide", () => { app.querySelector(".scrim")?.remove(); renderCollection(); }));
  opt("sound", S.sound);
  opt("haptics", S.haptics);
  box.append(button(S.ftueReplay, "alt wide", () => { delete save.seenTips.ftue; persist(); track("tutorial_replay", {}); app.querySelector(".scrim")?.remove(); startLevel(1); }));
  opt("reducedMotion", S.reducedMotion);
  box.append($(`<p class="note">${S.languageNote}</p>`));
  if (st.testTools) {
    box.append($(`<p class="sub" style="margin-top:4%">${S.testTools}</p>`));
    opt("unlockAll", S.unlockAll);
    box.append(button(S.addTestCoins, "alt wide", () => { addCoins(5000, "test_grant"); refreshCoins(); }));
    box.append(button(S.refillLives, "alt wide", () => { save.lives = LIVES.fresh(LC()); persist(); refreshLives(); }));
    // jump to a level with an inline field (prompt() is blocked inside claude.ai artifacts)
    const jump = $(`<label class="opt">${S.jumpLevel}<input type="number" min="1" max="${LEVELS.levels.length}" value="${save.level}" style="width:30%;font:inherit;text-align:center"></label>`);
    const go = button("Go", "alt wide", () => { const v = parseInt(jump.querySelector("input").value, 10); if (v >= 1 && v <= LEVELS.levels.length) { save.level = v; persist(); checkHatchlings(); renderLobby(); app.querySelector(".scrim")?.remove(); } });
    box.append(jump, go);
    box.append(button(S.resetProgress, "alt wide", () => { if (confirm(S.resetConfirm)) { localStorage.removeItem(SAVE_KEY); location.reload(); } }));
  }
  modal(box);
}

// ================================================================= gameplay
let G = null;
const EMPTY = 0, PIECE = 1, CROSS = 2, DRAFT = 3;

function startLevel(num) {
  if (settleLives().count <= 0) return outOfLives(num);
  const qaBoard = num === 1 && save.settings.testTools && +new URLSearchParams(location.search).get("ftueBoard");
  const L = qaBoard ? { ...levelData(qaBoard), level: 1 } : levelData(num);
  const n = L.size;
  FT = null;
  save.attempts[num] = (save.attempts[num] || 0) + 1; persist();
  G = {
    num, L, n, regions: L.regions, sol: L.solution, solSet: new Set(L.solution.map((c, r) => r * n + c)),
    cells: new Int8Array(n * n), meta: new Array(n * n).fill(null), mistakes: 0,
    history: [], draft: false, errors: 0, boosters: {}, start: performance.now(), firstPlaceAt: null, lastPlaceAt: null, over: false,
    attempt: save.attempts[num], colours: colourRegions(n, L.regions),
  };
  for (const gi of L.givens) { G.cells[gi] = PIECE; G.meta[gi] = "given"; }
  track("level_start", levelProps());
  renderGame();
  if (num === 1 && !save.seenTips.ftue) ftStart(); // the old tips (seenTips.rules) no longer count: everyone gets FTUE v2 once
  else { unlockTips(); if (num === 1 || num === 2) ftIdleArm(); if (num === 2 && !save.seenTips.ftueL2) ftL2(); }
}
function levelProps() {
  return { level_id: G.num, puzzle_id: G.L.puzzleId, difficulty: G.L.difficulty, board_size: G.n, level_version: G.L.version, attempt_number: G.attempt, recovery_level: !!G.L.recovery, experiment: "none", ...(G.num === 1 ? { tutorial: true } : {}) };
}
function renderGame() {
  const s = screen("game bg-cavern");
  const head = $(`<div class="gamehead panel"><button class="home" aria-label="${S.home}"><img src="${A("UI/icon_home_dark")}" alt=""></button><div class="lvlname">${S.level(G.num)}</div><div class="mist"><div class="mlabel"></div><div class="mmarks" aria-hidden="true"></div></div></div>`);
  head.querySelector(".home").onclick = () => { if (!G.over) track("level_quit", { ...levelProps(), placed: placedCount(), seconds: secs() }); G = null; renderLobby(); };
  s.append(head);
  // Draft (pencil marks) removed at Yael's request, 6 Dec: single tap = ✕, double-tap = dragon, nothing else
  // Guidance (V2): Dragons left + progress bar + a silhouette per colour (faded until found), then the three rule cards
  s.append($(`<div class="dleft panel"><div class="dl-top"><img class="dl-face" src="${A("V2/Faces/neutral")}" alt=""><span class="dl-label" aria-live="polite"></span><div class="dl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${G.n}"><i></i></div></div><div class="sils" role="list" aria-label="${S.coloursFound}"></div></div>`));
  s.append($(`<div class="chips rules" aria-label="Rules">${[["B", S.ruleColour, "one_per_color"], ["A", S.ruleRowCol, "one_per_row_column"], ["C", S.ruleTouch, "no_touch"]].map(([k, t, img]) => `<span class="chip" data-chip="${k}"><img class="mini" src="${A("V2/Rules/mini_" + img)}" alt=""><span>${t}</span></span>`).join("")}</div>`));
  const wrap = $(`<div class="boardwrap"><div class="board" role="grid" aria-label="${S.boardLabel(G.n)}"></div></div>`);
  const board = wrap.firstElementChild;
  board.style.gridTemplateColumns = `repeat(${G.n}, 1fr)`;
  board.style.gridTemplateRows = `repeat(${G.n}, 1fr)`;
  for (let i = 0; i < G.n * G.n; i++) board.append($(`<div class="cell" role="gridcell" data-i="${i}"></div>`));
  s.append(wrap);
  bindBoard(board);
  const tray = $(`<div class="tray"></div>`);
  for (const k of ["undo", "mouse", "hint", "heal", "reveal"]) {
    const b = $(`<button data-b="${k}"><img class="icon" src="${A(ECON.boosters[k].trayAsset || ECON.boosters[k].asset)}" alt=""><span class="name">${ECON.boosters[k].label}</span><span class="cost"></span></button>`);
    b.onclick = () => useBooster(k);
    tray.append(b);
  }
  s.append(tray);
  paint();
}
function paint() {
  if (!G) return;
  const { n } = G;
  paintProgress();
  const mx = MAXM(), mk = Math.min(G.mistakes, mx), mist = app.querySelector(".gamehead .mist");
  mist.querySelector(".mlabel").textContent = S.mistakes(mk, mx);
  mist.querySelector(".mmarks").innerHTML = Array.from({ length: mx }, (_, k) => k < mk ? `<img src="${A("V2/Overlays/x_error")}" alt="">` : `<span class="slot"></span>`).join("");
  mist.setAttribute("aria-label", S.mistakesAria(mk, mx));
  const repeats = n >= 9; // dense boards: a thin live border around every region helps reading (all colours are unique)
  app.querySelectorAll(".cell").forEach((el) => {
    const i = +el.dataset.i, r = Math.floor(i / n), c = i % n, g = G.regions[i], col = G.colours[g];
    const parts = [`<img src="${A("V2/Tiles/" + TILE[col])}" alt="">`];
    // region borders: live UI so every region reads clearly, including repeated colours on 7x7+ boards
    const bt = r === 0 || G.regions[i - n] !== g, bb = r === n - 1 || G.regions[i + n] !== g, bl = c === 0 || G.regions[i - 1] !== g, br = c === n - 1 || G.regions[i + 1] !== g;
    const w = Math.max(2, Math.round(app.clientWidth / 240));
    if (repeats) parts.push(`<span class="edge" style="border-width:${bt ? w : 0}px ${br ? w : 0}px ${bb ? w : 0}px ${bl ? w : 0}px"></span>`);
    const st = G.meta[i];
    if (st === "hint" || st === "selected") parts.push(`<img class="ov" src="${A("V2/Overlays/selected")}" alt="">`);
    if (st === "error" && G.cells[i] === EMPTY) {
      // a wrong guess: the cyan face shows its mistake look for a moment, then a red ✕ stays (never a dragon)
      const fresh = G.react?.mistakeCell === i && performance.now() < (G.react.mistakeUntil || 0);
      parts.push(`<img class="ov" src="${A("V2/Overlays/error")}" alt="">`);
      parts.push(fresh ? `<img class="dragon face" src="${A("V2/Faces/mistake")}" alt="${S.wrongMark}">` : `<img class="mark err" src="${A("V2/Overlays/x_error")}" alt="${S.wrongMark}">`);
    }
    if (G.cells[i] === PIECE) {
      parts.push(`<img class="ov found" src="${A("V2/Overlays/found")}" alt="">`);
      parts.push(`<img class="dragon face" src="${A(dragonFace(i, col))}" alt="${S.hatchling}">`);
    }
    if (G.cells[i] === CROSS) parts.push(`<img class="mark" src="${A("V2/Overlays/x_white")}" alt="${S.crossed}">`);
    if (G.cells[i] === DRAFT) parts.push(`<img class="mark" src="${A("Board/mark_draft")}" alt="${S.draftMark}">`);
    el.innerHTML = parts.join("");
    el.setAttribute("aria-label", `${S.rowCol(r + 1, c + 1)} ${S.colourName[col]}${G.cells[i] === PIECE ? ", " + S.hatchling : G.cells[i] === CROSS ? ", " + S.crossed : ""}`);
  });
  app.querySelectorAll(".tray button").forEach((b) => {
    const k = b.dataset.b, cfg = ECON.boosters[k];
    const open = boosterUnlocked(k), free = save.inventory[k] || 0;
    b.querySelector(".cost").textContent = !open ? S.lvl(cfg.unlockLevel) : free ? S.free(free) : fmt(cfg.cost);
    b.querySelector(".lock")?.remove();
    if (!open) b.append($(`<img class="lock" src="${A("UI/icon_lock")}" alt="${S.locked}">`));
    const affordable = free > 0 || save.coins >= cfg.cost;
    const usable = k === "undo" ? G.history.length > 0 : k === "heal" ? G.mistakes > 0 : true;
    b.disabled = G.over || !open || !usable || !!FT?.locked; // short on Coins stays tappable and opens the Shop pop-up
    b.classList.toggle("short", open && !affordable);
    b.setAttribute("aria-label", `${cfg.label}, ${b.querySelector(".cost").textContent}`);
  });
  refreshCoins();
  ftDecorate();
  regionDoneFlash();
}
/** A colour is finished when its dragon is found and every other cell of it is marked ✕: glow the whole colour once. */
function regionDoneFlash() {
  if (!G) return;
  G.doneRegions ||= new Set();
  const n = G.n, cells = G.cells;
  for (let g = 0; g < n; g++) {
    if (G.doneRegions.has(g)) continue;
    let dragon = false, open = false;
    for (let i = 0; i < n * n; i++) if (G.regions[i] === g) { if (cells[i] === PIECE) dragon = true; else if (cells[i] !== CROSS) { open = true; break; } }
    if (!dragon || open) continue;
    G.doneRegions.add(g);
    if (G.over) continue;
    for (let i = 0; i < n * n; i++) if (G.regions[i] === g) {
      const el = app.querySelector(`.cell[data-i="${i}"]`);
      if (el) { el.classList.remove("rdone"); void el.offsetWidth; el.classList.add("rdone"); setTimeout(() => el.classList.remove("rdone"), 1300); }
    }
    track("region_complete", { ...levelProps(), region: g, colour: G.colours[g] });
  }
}
/** Dragons left + one silhouette per colour: faded silhouette while that colour's dragon is missing,
 *  the cyan face with a dot of that colour once it is found. */
function paintProgress() {
  const box = app.querySelector(".dleft"); if (!box) return;
  const n = G.n, found = new Set();
  for (let i = 0; i < n * n; i++) if (G.cells[i] === PIECE) found.add(G.regions[i]);
  const left = n - found.size;
  box.querySelector(".dl-label").innerHTML = left ? `${S.dragonsLeft} <b>${left}</b>` : S.allFound;
  const bar = box.querySelector(".dl-bar"); bar.querySelector("i").style.width = (found.size / n) * 100 + "%"; bar.setAttribute("aria-valuenow", found.size);
  const sils = box.querySelector(".sils");
  const key = [...found].sort().join(",") + "|" + n;
  if (sils.dataset.key === key) return;
  const fresh = sils.dataset.key != null ? [...found].filter((g) => !sils.dataset.key.split("|")[0].split(",").includes(String(g))) : [];
  sils.dataset.key = key;
  sils.innerHTML = G.colours.map((col, g) => found.has(g)
    ? `<span class="sil got${fresh.includes(g) ? " fresh" : ""}" role="listitem" aria-label="${S.colourName[col] || col} ${S.found}"><img src="${A("V2/Faces/neutral")}" alt=""><i style="background:${PAL[col]}"></i></span>`
    : `<span class="sil" role="listitem" aria-label="${S.colourName[col] || col} ${S.missing}"><img src="${A("V2/Silhouettes/" + col)}" alt=""></span>`).join("");
}
/** Board reactions with the one cyan dragon face (V2/Faces): a found dragon is delighted for 550 ms, then neutral;
 *  on a mistake every dragon on the board looks sad for 1 s and the attempted tile shows the mistake face, then a red ✕. */
function dragonFace(i) {
  const now = performance.now(), r = G.react || {};
  if (r.happy === i && now < r.happyUntil) return "V2/Faces/delighted";
  if (now < (r.sadUntil || 0)) return "V2/Faces/sad";
  return "V2/Faces/neutral";
}
function refreshFaces() { // swap only the src: no rebuild, so the placement bounce isn't replayed
  if (!G) return;
  app.querySelectorAll(".cell").forEach((el) => {
    const i = +el.dataset.i, img = el.querySelector("img.dragon"); if (!img || G.cells[i] !== PIECE) return;
    const want = A(dragonFace(i));
    if (!img.src.endsWith(want)) img.src = want;
  });
}
function react(kind, i) {
  const g = G; g.react ||= {};
  const ms = kind === "happy" ? 550 : 1000;
  if (kind === "happy") { g.react.happy = i; g.react.happyUntil = performance.now() + ms; }
  else { g.react.sadUntil = performance.now() + ms; if (i != null) { g.react.mistakeCell = i; g.react.mistakeUntil = performance.now() + 650; setTimeout(() => { if (G === g && !g.over) paint(); }, 680); } }
  clearTimeout(g.react["t_" + kind]);
  refreshFaces();
  g.react["t_" + kind] = setTimeout(() => { if (G === g) refreshFaces(); }, ms + 20);
}
const placedCount = () => G.cells.reduce((a, v) => a + (v === PIECE ? 1 : 0), 0);
const secs = () => Math.round((performance.now() - G.start) / 1000);
function snapshot() { G.history.push({ cells: Int8Array.from(G.cells), meta: G.meta.slice() }); if (G.history.length > 60) G.history.shift(); }

// input: tap = cross (draft mark in Draft mode), double-tap = place hatchling, drag = cross many
function bindBoard(board) {
  let down = null, painted = new Set(), lastTap = { i: -1, t: 0 };
  const cellAt = (e) => { const el = document.elementFromPoint(e.clientX, e.clientY)?.closest(".cell"); return el && board.contains(el) ? +el.dataset.i : null; };
  board.addEventListener("pointerdown", (e) => {
    if (!G || G.over) return;
    const i = cellAt(e); if (i === null) return;
    ftActivity();
    down = { i, moved: false }; painted = new Set();
    board.setPointerCapture?.(e.pointerId);
  });
  board.addEventListener("pointermove", (e) => {
    if (!down || !G) return;
    const i = cellAt(e); if (i === null || i === down.i && !down.moved) return;
    if (FT?.locked) { if (!down.moved) { down.moved = true; down.hit = 0; } if (FT.kind === "mark") down.hit += ftMarkDrag(down.i) + ftMarkDrag(i); return; }
    if (!down.moved) { down.moved = true; snapshot(); paintCross(down.i, painted); buzz("mark"); }
    if (paintCross(i, painted)) buzz("drag");
  });
  board.addEventListener("pointerup", (e) => {
    if (!down || !G) return;
    const d = down; down = null;
    if (FT?.locked) return ftPointerUp(d);
    if (d.moved) { paint(); return; }
    const i = d.i, now = performance.now();
    const dbl = lastTap.i === i && now - lastTap.t < 380;
    lastTap = { i, t: now };
    if (dbl) { // second tap of a double-tap: undo the first tap's mark, then place
      if (G.history.length) { const h = G.history.pop(); G.cells = h.cells; G.meta = h.meta; }
      lastTap = { i: -1, t: 0 };
      return tryPlace(i);
    }
    if (G.cells[i] === PIECE) return;
    snapshot();
    if (G.draft) G.cells[i] = G.cells[i] === DRAFT ? EMPTY : DRAFT;
    else G.cells[i] = G.cells[i] === CROSS ? EMPTY : CROSS;
    if (G.meta[i] === "hint" || G.meta[i] === "error") G.meta[i] = null;
    buzz("mark");
    paint();
  });
}
function paintCross(i, painted) {
  if (painted.has(i) || G.cells[i] !== EMPTY) return false;
  painted.add(i); G.cells[i] = G.draft ? DRAFT : CROSS;
  const el = app.querySelector(`.cell[data-i="${i}"]`);
  if (el) el.insertAdjacentHTML("beforeend", `<img class="mark" src="${A(G.draft ? "Board/mark_draft" : "Board/manual_x")}" alt="">`);
  return true;
}
function tryPlace(i, how = "player") {
  if (G.cells[i] === PIECE) return;
  const now = performance.now();
  const timing = { ms_since_start: Math.round(now - G.start), ms_since_last_place: G.lastPlaceAt ? Math.round(now - G.lastPlaceAt) : null };
  if (G.solSet.has(i)) {
    snapshot();
    G.cells[i] = PIECE; if (how === "reveal") G.meta[i] = "revealed"; else if (G.meta[i] === "hint") G.meta[i] = null;
    // Placing a hatchling never marks other cells: all X marks are the player's own (Yael, 4 Dec).
    if (G.firstPlaceAt === null) { G.firstPlaceAt = now; track("first_correct_placement", { ...levelProps(), ...timing }); }
    G.lastPlaceAt = now;
    track("piece_place", { ...levelProps(), correct: true, how, ...timing });
    paint();
    const pc = app.querySelector(`.cell[data-i="${i}"]`); pc?.classList.add("pop");
    setTimeout(() => pc?.classList.remove("pop"), 260); // bounce once; later redraws must not replay it
    react("happy", i);
    if (placedCount() === G.n) win(); else { buzz("place"); maybePraise(i); }
  } else if (G.num === 1) { // level 1 can't be failed (FTUE v2): error state and a note, no heart lost
    G.errors++; G.meta[i] = "error";
    track("piece_place", { ...levelProps(), correct: false, how, mistakes: G.mistakes, ...timing });
    G.react ||= {}; G.react.mistakeCell = i; G.react.mistakeUntil = performance.now() + 650;
    paint(); app.querySelector(`.cell[data-i="${i}"]`)?.classList.add("shake");
    react("sad", i);
    buzz("wrong"); floatWord("oops", i); announce(S.ftueL1Wrong);
  } else {
    // Board Refresh (6 Dec): 3 mistakes allowed per attempt, the 4th fails. Manual X marks never count.
    G.mistakes++; G.errors++;
    G.meta[i] = "error"; // red X error feedback on the attempted cell; it is not a saved manual mark
    track("piece_place", { ...levelProps(), correct: false, how, mistakes: G.mistakes, ...timing });
    G.react ||= {}; G.react.mistakeCell = i; G.react.mistakeUntil = performance.now() + 650;
    paint();
    const el = app.querySelector(`.cell[data-i="${i}"]`); el?.classList.add("shake");
    react("sad", i);
    if (G.mistakes > MAXM()) fail(); else { buzz("wrong"); floatWord(G.mistakes === MAXM() ? "try_again" : "oops", i); if (G.mistakes === MAXM()) toast(S.lastMistake); else announce(S.notHere); }
  }
}

/** Floating feedback words (V2/Feedback): non-blocking, rise and fade in ~800 ms over the tile. */
const PRAISE = ["amazing", "brilliant", "excellent", "great", "perfect", "outstanding"];
function floatWord(word, i) {
  const board = app.querySelector(".board"), cell = board?.querySelector(`.cell[data-i="${i}"]`); if (!board || !cell) return;
  board.querySelectorAll(".fword").forEach((e) => e.remove());
  const img = document.createElement("img"); img.className = "fword"; img.alt = ""; img.setAttribute("aria-hidden", "true");
  img.src = A("V2/Feedback/" + word);
  const W = board.clientWidth, w = Math.min(W * 0.62, 340);
  const cx = cell.offsetLeft + cell.offsetWidth / 2;
  Object.assign(img.style, { width: w + "px", left: Math.max(0, Math.min(W - w, cx - w / 2)) + "px", top: Math.max(0, cell.offsetTop - w * 0.32) + "px" });
  board.append(img); setTimeout(() => img.remove(), 950);
}
/** Praise now and then, not on every tap: the first dragon, then roughly every other one, never the same word twice running. */
function maybePraise(i) {
  G.praiseN = (G.praiseN || 0) + 1;
  if (G.praiseN !== 1 && G.praiseN % 2 === 0) return;
  let w; do { w = PRAISE[Math.floor(Math.random() * PRAISE.length)]; } while (w === G.lastPraise && PRAISE.length > 1);
  G.lastPraise = w; floatWord(w, i);
}
function announce(text) { let el = document.getElementById("sr-live"); if (!el) { el = $(`<div id="sr-live" class="sr" aria-live="polite"></div>`); document.body.append(el); } el.textContent = ""; setTimeout(() => (el.textContent = text), 30); }

// ---------------------------------------------------------------- boosters
function payFor(k) {
  if (save.inventory[k]) { save.inventory[k]--; persist(); return "inventory"; }
  return spendCoins(ECON.boosters[k].cost, "booster_" + k) ? "coins" : null;
}
function useBooster(k) {
  if (!G || G.over || !boosterUnlocked(k)) return;
  const cfg = ECON.boosters[k];
  if (k === "heal" && G.mistakes <= 0) return;
  if (k === "undo" && !G.history.length) return;
  let effect = null;
  if (k === "hint") { effect = planHint(); if (!effect) return toast(S.noHint); }
  if (k === "mouse") { effect = planMouse(cfg.cellsToClear); if (!effect.length) return toast(S.nothingToClear); }
  if (k === "reveal") { effect = planReveal(); if (effect === null) return; }
  const paid = payFor(k);
  if (!paid) return shopPopup("booster_" + k, cfg.cost);
  G.boosters[k] = (G.boosters[k] || 0) + 1;
  track("booster_use", { ...levelProps(), booster: k, cost: paid === "coins" ? cfg.cost : 0, paid_with: paid, mistakes: G.mistakes, placed: placedCount() });
  if (k === "undo") { const h = G.history.pop(); G.cells = h.cells; G.meta = h.meta; }
  if (k === "heal") G.mistakes--;
  if (k === "mouse") { snapshot(); effect.forEach((i) => (G.cells[i] = CROSS)); toast(S.mouseDone(effect.length)); }
  if (k === "hint") applyHint(effect);
  if (k === "reveal") tryPlace(effect, "reveal");
  paint();
}
function logicBoard() {
  const b = new Board(G.n, G.regions);
  for (let i = 0; i < G.n * G.n; i++) if (G.cells[i] === PIECE) b.place(i);
  for (let i = 0; i < G.n * G.n; i++) if (G.cells[i] === CROSS && !G.solSet.has(i)) b.cross(i);
  return b;
}
function planHint() {
  const wrong = [...G.solSet].find((i) => G.cells[i] === CROSS);
  if (wrong !== undefined) return { wrong };
  const st = nextStep(logicBoard());
  return st || null;
}
function applyHint(h) {
  app.querySelectorAll(".cell").forEach((_, i) => { if (G.meta[i] === "hint") G.meta[i] = null; });
  if (h.wrong !== undefined) { snapshot(); G.cells[h.wrong] = EMPTY; G.meta[h.wrong] = "hint"; return toast(S.hintWrongCross); }
  snapshot();
  for (const i of h.place || []) G.meta[i] = "hint";
  for (const i of h.cross || []) G.meta[i] = "hint"; // highlight only: the player marks the X
  toast(S.hintText[h.tech] + " " + (h.place ? S.hintPlace : S.hintMark));
}
function planMouse(k) {
  const free = [];
  for (let i = 0; i < G.n * G.n; i++) if ((G.cells[i] === EMPTY || G.cells[i] === DRAFT) && !G.solSet.has(i)) free.push(i);
  // prefer cells next to the player's attention: same rows as existing marks, else random
  for (let a = free.length - 1; a > 0; a--) { const b = Math.floor(Math.random() * (a + 1)); [free[a], free[b]] = [free[b], free[a]]; }
  return free.slice(0, k);
}
function planReveal() {
  const left = [...G.solSet].filter((i) => G.cells[i] !== PIECE);
  if (!left.length) return null;
  // the region with the most free cells is the one the player is likeliest stuck on
  left.sort((a, b) => freeIn(G.regions[b]) - freeIn(G.regions[a]));
  return left[0];
}
const freeIn = (g) => G.regions.reduce((a, rg, i) => a + (rg === g && G.cells[i] !== CROSS ? 1 : 0), 0);

// ---------------------------------------------------------------- results
function win() {
  G.over = true;
  const reward = ECON.levelRewards[G.L.difficulty];
  const first = G.attempt === 1;
  if (first && !Object.keys(G.boosters).length) save.firstAttemptWins++;
  save.level = Math.max(save.level, G.num + 1);
  const unassisted = Object.keys(G.boosters).filter((k) => k !== "draft").length === 0;
  track("level_complete", { ...levelProps(), seconds: secs(), errors: G.errors, mistakes: G.mistakes, first_attempt: first, unassisted, boosters: G.boosters, reward });
  addCoins(reward, "level_reward");
  const grantP = reportGame("win");
  const newbies = checkHatchlings();
  persist();
  buzz("win");
  setTimeout(async () => {
    await grantP;
    // Win pop-up (Yael, 6 Dec): a happy dragon, a cheer as the title, dragon-gem confetti; Continue goes back to the lobby
    const title = S.winTitles[Math.floor(Math.random() * S.winTitles.length)];
    const happy = M.byId["Celebration/dragon_happy"] ? "Celebration/dragon_happy" : "Characters/dragon_mint";
    const items = [$(`<h1 class="cheer">${title}</h1>`), $(`<div class="happy"><img class="hdragon" src="${A(happy)}" alt="${S.happyDragon}"></div>`),
      $(`<div class="reward"><img src="${A("HUD/coin_icon")}" alt="">+${fmt(reward)} ${S.coins}</div>`)];
    if (newbies.length) items.push($(`<p class="sub">${S.newHatchling(S.dragonNames[newbies[0]])}</p>`));
    items.push(button(S.continueBtn, "alt wide", () => { const lv = G.num; G = null; pulsePlay = true; track("win_continue", { level_id: lv }); renderLobby(); }));
    const sc = modal(items, { closable: false }); sc.classList.add("celebrate");
    gemConfetti(sc);
    track("next_level_prompt", { level_id: G.num, title });
  }, save.settings.reducedMotion ? 0 : 450);
}
let pulsePlay = false;
/** Dragon-gem confetti raining over the win pop-up. Uses the gem art when it arrives (Celebration/gem_*), the supplied sparkles until then. */
function gemConfetti(host) {
  const still = save.settings.reducedMotion || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const gems = M.assets.filter((a) => a.id.startsWith("Celebration/gem_")).map((a) => a.id);
  if (still) { // low-motion: a few gems fade in around the pop-up and stay put
    if (!gems.length) return;
    const c = $(`<div class="gemrain still" aria-hidden="true"></div>`);
    [[8, 12], [86, 10], [4, 52], [90, 48], [14, 82], [80, 84]].forEach(([x, y], k) => { const img = document.createElement("img"); img.src = A(gems[k % gems.length]); Object.assign(img.style, { left: x + "%", top: y + "%", width: "36px" }); c.append(img); });
    host.append(c); setTimeout(() => c.remove(), 4000); return;
  }
  const pool = gems.length ? gems : ["VFX/star", "VFX/sparkle", "VFX/sparkle"];
  const c = $(`<div class="gemrain" aria-hidden="true"></div>`);
  for (let i = 0; i < 34; i++) {
    const img = document.createElement("img"); img.src = A(pool[i % pool.length]);
    const size = gems.length ? 26 + Math.random() * 26 : 22 + Math.random() * 30;
    Object.assign(img.style, { left: `${Math.random() * 96}%`, width: `${size}px`, animationDelay: `${Math.random() * 1.2}s`, animationDuration: `${2.2 + Math.random() * 1.6}s`, "--spin": `${(Math.random() < 0.5 ? -1 : 1) * (180 + Math.random() * 360)}deg`, "--drift": `${-30 + Math.random() * 60}px` });
    c.append(img);
  }
  host.append(c); setTimeout(() => c.remove(), 4800);
}
function fail() {
  G.over = true;
  track("level_fail", { ...levelProps(), seconds: secs(), errors: G.errors, placed: placedCount(), boosters: G.boosters });
  // a failed puzzle spends one life (from full, this starts a fresh 10-minute countdown)
  const spent = LIVES.spend(save.lives, Date.now(), LC()); save.lives = spent.state; persist();
  track("life_spend", { ...levelProps(), lives_left: save.lives.count });
  buzz("fail");
  const heal = ECON.boosters.heal;
  const items = [$(`<h1>${S.tooManyMistakes}</h1>`), $(`<p class="sub">${S.lifeSpent(save.lives.count, LC().max)}</p>`), $(`<img class="art" src="${A("Characters/dragon_violet")}" alt="">`),
    button(S.retry, "wide", () => { track("level_retry", { level_id: G.num }); startLevel(G.num); })];
  if (boosterUnlocked("heal")) {
    const b = button(`<img src="${A("Buttons/booster_heal")}" alt="">${S.healContinue(fmt(heal.cost))}`, "alt wide", () => {
      const paid = payFor("heal");
      if (!paid) return shopPopup("heal", ECON.boosters.heal.cost);
      track("booster_use", { ...levelProps(), booster: "heal", cost: paid === "coins" ? heal.cost : 0, paid_with: paid, from: "fail_screen" });
      G.mistakes = MAXM(); G.over = false; app.querySelector(".scrim")?.remove(); paint();
    });
    b.classList.toggle("short", !(save.inventory.heal || save.coins >= heal.cost));
    items.push(b);
  }
  items.push($(`<p class="note">${S.noAdsNote}</p>`));
  setTimeout(() => { modal(items, { closable: false }); paint(); }, 400);
}

/** No lives left: wait for the timer or use Restore Life (fixed price). */
function outOfLives(num) {
  track("lives_empty", { level_id: num });
  const L = settleLives(), ms = LIVES.msToNext(L, Date.now());
  modal([$(`<h1>${S.noLivesTitle}</h1>`), $(`<img class="art" src="${A("HUD/heart_empty")}" alt="">`),
    $(`<p class="sub">${S.livesNext(LC().refillMinutes)} <b data-lives-timer>${ms == null ? "" : LIVES.mmss(ms)}</b></p>`),
    buyFiveLivesButton(() => { app.querySelector(".scrim")?.remove(); startLevel(num); }),
    restoreLifeButton(() => { app.querySelector(".scrim")?.remove(); startLevel(num); }),
    button(S.backToNest, "wide", () => { app.querySelector(".scrim")?.remove(); renderLobby(); })]);
}

// ---------------------------------------------------------------- onboarding
// ---------------------------------------------------------------- FTUE v2 (docs/FTUE.md)
// Level 1 is guided step by step: a lit rule chip, a coach line, glowing target cells and the supplied hand pointer.
// Only target cells react while a step runs; a wrong input costs nothing. Every ✕ is still made by the player.
let FT = null;
const ftStill = () => save.settings.reducedMotion || matchMedia("(prefers-reduced-motion: reduce)").matches;
const ftChipName = { A: () => S.chipA, B: () => S.chipB, C: () => S.chipC };
function ftStart() {
  const d0 = G.L.givens[0] ?? null;
  FT = { seq: d0 !== null ? FTU.SEQ_GIVEN : FTU.SEQ_EMPTY, k: -1, d0, last: d0, locked: true, wrongTotal: 0, t0: performance.now(), sub: null };
  app.querySelector(".screen")?.classList.add("ftue-on");
  // no intro screen and no Skip (Yael, 6 Dec): the hand points at the first move straight away
  // the visible text is a short speech bubble beside the hand (ftDecorate); this live region carries it for screen readers
  const coach = $(`<div class="coach sr"><p class="line" role="status" aria-live="polite"></p></div>`);
  app.querySelector(".screen").append(coach);
  ftEnter(0);
}
function ftLine(text, extra) {
  const el = app.querySelector(".coach .line"); if (!el || !FT) return;
  const chips = FT.chip || "";
  const coords = FT.targets?.length && FT.kind !== "intro" ? (() => { const t = FT.targets.filter((i) => G.cells[i] === EMPTY || FT.kind === "place"); if (!t.length) return ""; const [r, c] = [Math.floor(t[0] / G.n), t[0] % G.n]; return ` ${S.rowCol(r + 1, c + 1)} ${FT.kind === "place" ? S.ftueDoubleHere : S.ftueTapHere}${t.length > 1 ? " " + S.ftueMore(t.length - 1) : ""}`; })() : "";
  FT.bubble = extra ? `${text} ${extra}` : text; FT.bubbleHidden = false;
  el.innerHTML = "";
  if (chips.length === 1) el.append($(`<span class="sr">${S.ftRule(ftChipName[chips]())} </span>`));
  el.append(document.createTextNode(text));
  if (extra) el.append($(`<span class="help"> ${extra}</span>`));
  if (coords) el.append($(`<span class="sr">${coords}</span>`));
}
function ftChips(lit) {
  app.querySelectorAll(".chips .chip").forEach((c) => { const on = !!lit && lit.includes(c.dataset.chip); c.classList.toggle("lit", on); c.classList.toggle("dim", !!lit && !on); });
}
function ftEnter(k) {
  if (!FT || !G) return;
  if (G.over) return ftFinish();
  FT.k = k; FT.id = FT.seq[k]; FT.wrong = 0; FT.start = performance.now(); FT.firstTap = 0; FT.sub = null;
  const id = FT.id;
  const markStep = (targets, chip, gesture, text) => {
    if (!targets.length) return ftEnter(k + 1);
    Object.assign(FT, { kind: "mark", targets, chip, gesture, path: gesture === "drag" ? (FTU.linePath(targets, G.n) || FTU.longestRun(targets, G.n)) : null });
    ftChips(chip); ftLine(text, ftStill() && gesture === "drag" ? S.ftueSlide : ""); paint();
  };
  if (id === "intro") {
    Object.assign(FT, { kind: "intro", targets: FT.d0 !== null ? [FT.d0] : [], chip: "AB", gesture: null, path: null });
    ftChips("AB"); ftLine(FT.d0 !== null ? S.ftueIntro : S.ftueIntroEmpty);
    const b = $(`<button class="btn showme">${S.showMe}</button>`); b.onclick = () => ftDone(); acts.prepend(b);
    return paint();
  }
  if (["tap_x", "drag_x", "touch_x", "colour_x"].includes(id)) {
    const g = FTU.splitOut(FT.d0, G.cells, G.regions, G.n);
    if (id === "tap_x") return markStep(g.row, "A", "tap", k === 0 ? S.ftueFirst : S.ftueTapX);
    if (id === "drag_x") return markStep(g.col, "A", g.col.length > 1 ? "drag" : "tap", S.ftueDragX);
    if (id === "touch_x") return markStep(g.touch, "C", "tap", S.ftueTouchX);
    return markStep(g.colour, "B", FTU.linePath(g.colour, G.n) ? "drag" : "tap", S.ftueColourX);
  }
  if (id === "mark_all") return markStep(FTU.outCells(FT.last, G.cells, G.regions, G.n), "ABC", "drag", S.ftueMarkAll);
  if (id === "place_1" || id === "place_2") {
    let next = null;
    try { next = nextStep(logicBoard()); } catch {}
    if (!next) return ftEnter(FT.seq.indexOf("free_play"));
    if (next.cross) { // the solver needs more cells ruled out first: a short guided mark step
      const t = next.cross.filter((i) => G.cells[i] === EMPTY);
      if (t.length) { FT.sub = "logic_x"; Object.assign(FT, { kind: "mark", targets: t, chip: next.tech === 2 ? "C" : "B", gesture: "tap", path: null }); ftChips(FT.chip); ftLine(S.ftueLogicX); return paint(); }
      return ftEnter(FT.seq.indexOf("free_play"));
    }
    const t = next.place[0], unit = FTU.freeUnit(t, G.cells, G.regions, G.n);
    Object.assign(FT, { kind: "place", targets: [t], chip: unit === "colour" ? "B" : unit ? "A" : "AB", gesture: "double", path: null });
    ftChips(FT.chip);
    ftLine(k === 0 ? S.ftueFirstPlace(unit ? S.unitWord[unit] : S.unitWord.colour) : id === "place_2" ? S.ftuePlace2 : unit ? S.ftuePlace(S.unitWord[unit]) : S.ftueDoubleTap);
    return paint();
  }
  // free_play: hand control back
  FT.locked = false; FT.kind = null; FT.targets = [];
  save.seenTips.ftue = "done"; persist();
  track("tutorial_complete", { level_id: 1, seconds: Math.round((performance.now() - FT.t0) / 1000), wrong_inputs_total: FT.wrongTotal });
  ftChips(null); ftLine(S.ftueRelease); paint();
  setTimeout(() => { if (FT && !FT.locked) { FT.bubble = null; ftDecorate(); } }, 2600);
  app.querySelector(".screen")?.classList.remove("ftue-on");
  const coach = app.querySelector(".coach");
  setTimeout(() => coach?.classList.add("fade"), 3000); setTimeout(() => coach?.remove(), 3600);
  ftIdleArm();
}
function ftDone() {
  if (!FT?.locked) return;
  const sub = FT.sub;
  track("tutorial_step", { level_id: 1, step: FTU.STEP_NO[FT.id], step_id: sub || FT.id, chip: FT.chip, gesture: FT.gesture, ms_in_step: Math.round(performance.now() - FT.start), wrong_inputs: FT.wrong });
  FT.locked = "wait"; paint();
  setTimeout(() => { if (!FT) return; FT.locked = true; ftEnter(sub ? FT.k : FT.k + 1); }, 400);
}
function ftFinish() { if (FT) { FT.locked = false; FT.targets = []; } app.querySelector(".coach")?.remove(); ftChips(null); }
function ftSkip() {
  if (!FT) return;
  track("tutorial_skip", { level_id: 1, step: FTU.STEP_NO[FT.id] || 1, step_id: FT.sub || FT.id, seconds: Math.round((performance.now() - FT.t0) / 1000) });
  save.seenTips.ftue = "skipped"; persist();
  ftFinish(); app.querySelector(".screen")?.classList.remove("ftue-on"); FT = null; paint(); ftIdleArm();
}
function ftCheck() { if (FT?.locked === true && FT.kind === "mark" && FT.targets.every((i) => G.cells[i] === CROSS)) ftDone(); }
function ftWrong(i) {
  FT.wrong++; FT.wrongTotal++; buzz("tap");
  const el = app.querySelector(`.cell[data-i="${i}"]`);
  if (el && !ftStill()) { el.classList.remove("ft-wiggle"); void el.offsetWidth; el.classList.add("ft-wiggle"); }
  if (FT.wrong === 3) { app.querySelector(".coach .line")?.append($(`<span class="help"> ${S.ftueWrongHelp}</span>`)); FT.bubble = S.ftueWrongHelp; FT.bubbleHidden = false; }
  ftDecorate();
}
function ftMarkDrag(i) { // a drag paints ✕ only on target cells; others are skipped
  if (!FT.targets.includes(i) || G.cells[i] !== EMPTY) return 0;
  G.cells[i] = CROSS; buzz("drag");
  app.querySelector(`.cell[data-i="${i}"]`)?.insertAdjacentHTML("beforeend", `<img class="mark" src="${A("Board/manual_x")}" alt="">`);
  return 1;
}
function ftPointerUp(d) {
  if (FT.locked !== true) return;
  const i = d.i;
  if (d.moved) { if (FT.kind === "mark") { if (!d.hit) ftWrong(i); paint(); ftCheck(); } return; }
  if (FT.kind === "intro") return;
  if (FT.kind === "mark") {
    if (!FT.targets.includes(i)) return ftWrong(i);
    if (G.cells[i] !== EMPTY) return;
    G.cells[i] = CROSS; buzz("mark"); paint();
    return ftCheck();
  }
  if (FT.kind === "place") {
    if (i !== FT.targets[0]) return ftWrong(i);
    const now = performance.now();
    if (FT.firstTap && now - FT.firstTap < 380) {
      clearTimeout(FT.tapTimer); FT.firstTap = 0;
      tryPlace(i);
      FT.last = i; if (FT.d0 === null) FT.d0 = i;
      return G.over ? ftFinish() : ftDone();
    }
    FT.firstTap = now; buzz("tap");
    FT.tapTimer = setTimeout(() => { if (FT?.firstTap) { FT.firstTap = 0; ftLine(S.ftueTapTwice); ftDecorate(); } }, 380);
  }
}
/** Short speech bubble right beside the hand: above the target cell (below it near the top edge). */
function ftBubble(board) {
  if (!FT?.bubble || FT.bubbleHidden) return;
  const b = document.createElement("div"); b.className = "ft-bubble"; b.setAttribute("aria-hidden", "true"); b.textContent = FT.bubble;
  board.append(b);
  const W = board.clientWidth, bw = b.offsetWidth, bh = b.offsetHeight;
  let target = null;
  if (FT.locked && FT.targets?.length) { const t = FT.kind === "mark" ? FT.targets.find((i) => G.cells[i] === EMPTY) : FT.targets[0]; if (t != null) target = board.querySelector(`.cell[data-i="${t}"]`); }
  let cx = W / 2, top = board.clientHeight * 0.38 - bh / 2, below = false;
  if (target) {
    cx = target.offsetLeft + target.offsetWidth / 2;
    top = target.offsetTop - bh - target.offsetWidth * 0.18;
    if (top < 0) { top = target.offsetTop + target.offsetHeight * 1.75; below = true; } // first rows: under the hand instead
  }
  const left = Math.max(0, Math.min(W - bw, cx - bw / 2));
  Object.assign(b.style, { left: left + "px", top: top + "px" });
  b.style.setProperty("--tail", Math.max(18, Math.min(bw - 18, cx - left)) + "px");
  b.classList.toggle("below", below); b.classList.toggle("notail", !target);
}
/** Glows, the hand pointer and its tap / double-tap / drag animation. Runs after every paint(). */
function ftDecorate() {
  const board = app.querySelector(".board"); if (!board || !G) return;
  board.querySelectorAll(".ft-pointer, .ft-ring, .ft-bubble").forEach((e) => e.remove());
  ftBubble(board);
  let glow = [];
  if (FT?.locked) glow = FT.kind === "mark" ? FT.targets.filter((i) => G.cells[i] === EMPTY) : FT.kind === "place" ? FT.targets.filter((i) => G.cells[i] !== PIECE) : FT.targets;
  else if (G.nudge) glow = G.nudge.filter((i) => G.cells[i] === EMPTY);
  for (const i of glow) app.querySelector(`.cell[data-i="${i}"]`)?.insertAdjacentHTML("beforeend", `<img class="ft-glow" src="${A("V2/Overlays/selected")}" alt="">`);
  if (!glow.length || (FT?.locked && FT.kind === "intro")) return;
  const at = (i) => { const c = board.querySelector(`.cell[data-i="${i}"]`); return { x: c.offsetLeft + c.offsetWidth / 2, y: c.offsetTop + c.offsetHeight / 2, w: c.offsetWidth }; };
  const first = at(glow[0]);
  const ring = $(`<span class="ft-ring${FT?.gesture === "double" ? " double" : ""}"></span>`);
  Object.assign(ring.style, { left: first.x - first.w / 2 + "px", top: first.y - first.w / 2 + "px", width: first.w + "px", height: first.w + "px" });
  board.append(ring);
  if (!FT?.locked) return; // idle nudges glow without a hand
  const hand = M.byId["Tutorial/pointer_hand"];
  if (!hand) return;
  const size = first.w * 1.05, [hx, hy] = (hand.hotspot_xy || [83, 15]).map((v) => (v / hand.width) * size);
  const p = $(`<img class="ft-pointer ${FT.gesture || ""}" src="${A("Tutorial/pointer_hand")}" alt="" aria-hidden="true">`);
  p.style.width = size + "px";
  const place = (pt) => ({ left: pt.x - hx + "px", top: pt.y - hy + "px" });
  Object.assign(p.style, place(first));
  board.append(p);
  if (ftStill()) return;
  if (FT.gesture === "drag" && FT.path?.length > 1) {
    const pts = FT.path.map(at), frames = [];
    pts.forEach((pt, k) => frames.push({ ...place(pt), transform: k === 0 ? "scale(.9)" : "scale(.9)", offset: (k / (pts.length - 1)) * 0.75 }));
    frames.push({ ...place(pts[pts.length - 1]), transform: "scale(1)", opacity: 0, offset: 1 });
    p.animate(frames, { duration: 300 + pts.length * 180 + 800, iterations: Infinity, easing: "ease-in-out" });
  }
}
// idle nudge after release on level 1, and on level 2 (10 s, at most 3 per level)
function ftIdleArm() {
  if (!G || !(G.num === 1 || G.num === 2) || FT?.locked) return;
  clearTimeout(G.nudgeTimer);
  const g = G;
  G.nudgeTimer = setTimeout(() => {
    if (G !== g || G.over || (G.nudges || 0) >= 3 || FT?.locked) return;
    let t = [];
    for (let i = 0; i < G.n * G.n && !t.length; i++) if (G.cells[i] === PIECE) t = FTU.outCells(i, G.cells, G.regions, G.n);
    let kind = "mark";
    if (!t.length) { try { const nx = nextStep(logicBoard()); if (nx?.place) { t = [nx.place[0]]; kind = "place"; } else if (nx?.cross) t = nx.cross.filter((i) => G.cells[i] === EMPTY); } catch {} }
    if (!t.length) return;
    G.nudge = t; G.nudges = (G.nudges || 0) + 1;
    track("tutorial_nudge", { level_id: G.num, target_kind: kind, idle_ms: 10000 });
    paint(); toast(S.ftueNudge);
  }, 10000);
}
function ftActivity() {
  if (!G) return;
  if (FT?.bubble && !FT.bubbleHidden) { FT.bubbleHidden = true; app.querySelector(".ft-bubble")?.remove(); } // the bubble goes away as soon as the player touches the board
  if (G.nudge) { G.nudge = null; ftDecorate(); }
  if (!FT?.locked) ftIdleArm();
}
function ftL2() {
  const coach = $(`<div class="coach l2 panel"><p class="line" role="status" aria-live="polite">${S.ftueL2}</p><div class="acts"></div></div>`);
  const b = $(`<button class="btn">${S.gotIt}</button>`);
  b.onclick = () => { save.seenTips.ftueL2 = true; persist(); coach.remove(); };
  coach.querySelector(".acts").append(b);
  app.querySelector(".screen").append(coach);
}

function unlockTips() {
  for (const [k, b] of Object.entries(ECON.boosters)) if (b.unlockLevel === G.num && !save.seenTips[k] && k !== "draft") {
    save.seenTips[k] = true; persist(); toast(S.unlockedBooster(b.label, fmt(b.cost))); track("feature_unlock", { feature: k, level_id: G.num });
  }
}

boot().catch((e) => { app.innerHTML = `<p style="color:#fff;padding:20px">Could not start: ${e.message}</p>`; console.error(e); });
