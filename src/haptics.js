// Haptics: short vibrations for taps, marks, placements and results.
// Android browsers: navigator.vibrate. iPhone Safari (iOS 17.4+): the system "switch" checkbox
// gives one light tick per toggle, which is the only haptic web pages can trigger on iOS.
// Native shell (Capacitor, D11): uses the Haptics plugin when present, so the same calls work in the store builds.

export const PATTERNS = {
  tap: [8],             // any button
  mark: [10],           // single tap on the board: manual X (or draft mark)
  drag: [5],            // each extra cell marked while dragging
  place: [22],          // correct dragon placed
  wrong: [60, 50, 60],  // wrong dragon, a heart lost
  win: [20, 60, 20, 60, 45],
  fail: [90, 60, 140],
  gift: [15, 40, 25],   // Daily Wins gift opened / collected
  coins: [12, 30, 12],  // purchase or reward credited
};
const NATIVE = { tap: "Light", mark: "Light", drag: "Light", place: "Medium", wrong: "Heavy", win: "Success", fail: "Error", gift: "Medium", coins: "Success" };

export function createHaptics({ enabled }) {
  let last = 0, iosSwitch = null;
  const canVibrate = typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
  const isIOS = typeof navigator !== "undefined" && /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const native = () => globalThis.Capacitor?.Plugins?.Haptics;

  function iosTick() {
    if (!iosSwitch) {
      const l = document.createElement("label");
      l.setAttribute("aria-hidden", "true");
      l.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none";
      const i = document.createElement("input");
      i.type = "checkbox"; i.setAttribute("switch", ""); i.tabIndex = -1;
      l.append(i); document.body.append(l); iosSwitch = l;
    }
    iosSwitch.click();
  }

  function play(kind) {
    if (!enabled()) return false;
    const p = PATTERNS[kind]; if (!p) return false;
    const now = performance.now();
    if (kind === "drag" && now - last < 35) return false; // keep long drags from buzzing continuously
    last = now;
    const n = native();
    if (n) {
      const t = NATIVE[kind];
      try {
        if (t === "Success" || t === "Error") n.notification({ type: t.toUpperCase() });
        else n.impact({ style: t.toUpperCase() });
      } catch {}
      return true;
    }
    if (canVibrate) { try { return navigator.vibrate(p); } catch { return false; } }
    if (isIOS) {
      try {
        iosTick();
        // multi-pulse patterns: extra ticks only work while still inside the tap, so keep them short
        for (let k = 2, t = p[0] + (p[1] || 0); k < p.length && t < 400; k += 2) { setTimeout(iosTick, t); t += p[k] + (p[k + 1] || 0); }
      } catch {}
      return true;
    }
    return false;
  }
  return { play, supported: () => !!(native() || canVibrate || isIOS) };
}
