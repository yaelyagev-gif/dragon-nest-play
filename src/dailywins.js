// Daily Wins — one canonical cycle, shared by the game client and the server.
// Rules (Yael, 4 and 6 Dec):
//  - 24-hour cycle from a fixed anchor (00:00 UTC, configurable).
//  - Each of the first `slotCount` (5) WINS in a cycle grants one gift, automatically.
//    Wins don't need to be consecutive. Losses and quits neither advance nor reset progress.
//  - Gifts are hidden: the player sees a generic gift until it is earned.
//  - At the reset the counter clears and a NEW prize lineup is drawn for the next cycle.
//  - Grants are idempotent by gameId: the same game reported twice (retries, two devices) grants once.
//  - After 5 wins the player keeps playing; nothing more is granted until the reset.

export function cycleStart(nowMs, cfg) {
  const h = cfg.cycleHours * 3600e3;
  const anchor = Date.UTC(2026, 0, 1, cfg.anchorUtcHour || 0);
  return anchor + Math.floor((nowMs - anchor) / h) * h;
}
export function cycleId(nowMs, cfg) { return new Date(cycleStart(nowMs, cfg)).toISOString(); }
export function msToReset(nowMs, cfg) { return cycleStart(nowMs, cfg) + cfg.cycleHours * 3600e3 - nowMs; }
export const slotCount = (cfg) => cfg.slotCount || 5;

function seeded(str) { // FNV-1a hash -> mulberry32
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  let a = h >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** The prize lineup for one player in one cycle, drawn from the weighted pool in config.
 *  Deterministic for (player, cycle), so the server and an offline client agree.
 *  At most `maxBoostersPerLineup` booster gifts per lineup. */
export function lineup(playerId, cycle, cfg) {
  const R = seeded(`${playerId}|${cycle}|${cfg.lineupSalt || ""}`);
  const out = [];
  let boosters = 0;
  for (let k = 0; k < slotCount(cfg); k++) {
    const pool = cfg.prizePool.filter((p) => p.type !== "booster" || boosters < (cfg.maxBoostersPerLineup ?? 1));
    const total = pool.reduce((a, p) => a + p.weight, 0);
    let x = R() * total, pick = pool[pool.length - 1];
    for (const p of pool) { if ((x -= p.weight) < 0) { pick = p; break; } }
    if (pick.type === "booster") boosters++;
    const { weight, ...reward } = pick;
    out.push(reward);
  }
  return out;
}

export function emptyState(nowMs, cfg) { return { cycle: cycleId(nowMs, cfg), count: 0, grants: [] }; }

/** Bring a stored state into the current cycle: at the boundary the counter and all gifts refresh together. */
export function current(state, nowMs, cfg) {
  const id = cycleId(nowMs, cfg);
  return !state || state.cycle !== id ? emptyState(nowMs, cfg) : state;
}

/** Report a finished game. Returns { state, grant } — grant is null when nothing new is earned. */
export function completeGame(state, { playerId, gameId, outcome }, nowMs, cfg) {
  const s = current(state, nowMs, cfg);
  if (!(cfg.countOutcomes || ["win"]).includes(outcome)) return { state: s, grant: null, reason: "outcome-not-counted" };
  const dup = s.grants.find((g) => g.gameId === gameId);
  if (dup) return { state: s, grant: null, reason: "already-granted", previous: dup };
  if (s.count >= slotCount(cfg)) return { state: s, grant: null, reason: "cycle-complete" };
  const slot = s.count;
  const grant = { slot: slot + 1, gameId, outcome, reward: lineup(playerId, s.cycle, cfg)[slot], at: new Date(nowMs).toISOString() };
  return { state: { ...s, count: s.count + 1, grants: [...s.grants, grant] }, grant };
}

/** Slot states for the UI. Only earned slots carry their reward; the rest stay hidden. */
export function slotStates(state, cfg) {
  return Array.from({ length: slotCount(cfg) }, (_, i) => ({
    slot: i + 1,
    state: i < state.count ? "earned" : i === state.count ? "next" : "upcoming",
    reward: i < state.count ? state.grants[i]?.reward ?? null : null,
  }));
}
