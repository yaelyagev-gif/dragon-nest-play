// Lives: hard cap 5 (Yael, 8 Dec), one life back every 10 minutes. The cap comes from config/economy.json.
// State { count, nextAt } is saved, so the countdown carries on while the app is closed.
//  - Below the cap: nextAt is when the next life arrives.
//  - At the cap: no timer (nextAt null).
//  - Spending a life from full starts a fresh 10-minute countdown.
// Every failed attempt (the 4th mistake) spends one life, always, on every level (Yael, 8 Dec);
// starting a puzzle needs at least one life. Quitting and winning cost nothing.

export function fresh(cfg) { return { count: cfg.max, nextAt: null }; }

/** Credit every life earned since nextAt. Returns a new state. */
export function settle(state, nowMs, cfg) {
  let { count, nextAt } = state || fresh(cfg);
  count = Math.max(0, Math.min(cfg.max, count));
  if (count >= cfg.max) return { count: cfg.max, nextAt: null };
  const step = cfg.refillMinutes * 60e3;
  if (nextAt == null) nextAt = nowMs + step;
  if (nowMs >= nextAt) {
    const gained = 1 + Math.floor((nowMs - nextAt) / step);
    count = Math.min(cfg.max, count + gained);
    nextAt = count >= cfg.max ? null : nextAt + gained * step;
  }
  return { count, nextAt };
}

export function spend(state, nowMs, cfg) {
  const s = settle(state, nowMs, cfg);
  if (s.count <= 0) return { state: s, ok: false };
  const fromFull = s.count >= cfg.max;
  return { state: { count: s.count - 1, nextAt: fromFull ? nowMs + cfg.refillMinutes * 60e3 : s.nextAt }, ok: true };
}

export function add(state, n, nowMs, cfg) {
  const s = settle(state, nowMs, cfg);
  const count = Math.min(cfg.max, s.count + n);
  return { count, nextAt: count >= cfg.max ? null : s.nextAt };
}

export const msToNext = (state, nowMs) => (state.nextAt == null ? null : Math.max(0, state.nextAt - nowMs));
export const mmss = (ms) => { const t = Math.ceil(ms / 1000), m = Math.floor(t / 60), s = t % 60; return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`; };
