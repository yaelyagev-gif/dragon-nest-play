// Analytics: every event gets session, build and player context; level events carry
// level_id, puzzle_id, difficulty, board_size, level_version, attempt_number and experiment (added by the caller).
// Events queue locally and go to the studio collector (/api/events). Swappable for Firebase in the native build.
export function createAnalytics({ build, getSave }) {
  const session = (crypto.randomUUID?.() || String(Math.random()).slice(2));
  const queue = [];
  let timer = null;
  const flush = async () => {
    timer = null;
    if (!queue.length) return;
    const batch = queue.splice(0, queue.length);
    try {
      const r = await fetch("api/events", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(batch) });
      if (!r.ok) throw new Error(r.status);
    } catch { queue.unshift(...batch.slice(-500)); } // offline: keep, retry later
  };
  addEventListener("pagehide", () => { if (queue.length) navigator.sendBeacon?.("api/events", JSON.stringify(queue)); });
  return function track(name, props = {}) {
    const s = getSave();
    const { event: liveEvent, ...rest } = props; // "event" inside props names the LiveOps event, never the analytics event
    const e = { ts: new Date().toISOString(), session, build, player: s?.playerId, coins: s?.coins, ...rest, event: name, ...(liveEvent ? { live_event: liveEvent } : {}) };
    queue.push(e);
    try { const log = JSON.parse(localStorage.getItem("dragon-nest.events") || "[]"); log.push(e); localStorage.setItem("dragon-nest.events", JSON.stringify(log.slice(-800))); } catch {}
    if (!timer) timer = setTimeout(flush, 1500);
  };
}
