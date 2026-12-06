// Sound effects, synthesized with WebAudio (no audio files, same approach as Tray Match).
// One short sound per board event: ✕ mark, dragon placed, mistake, win, fail, plus soft UI clicks.
// The AudioContext starts on the first touch (iOS/Android autoplay rules). Settings → Sound turns it off.

const NOTE = (semi) => 440 * Math.pow(2, semi / 12); // semitones from A4

export function createSfx({ enabled }) {
  let ctx = null, master = null, last = {};
  function ensure() {
    if (ctx) { if (ctx.state === "suspended") ctx.resume().catch(() => {}); return ctx; }
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    master = ctx.createGain(); master.gain.value = 0.9;
    master.connect(comp); comp.connect(ctx.destination);
    return ctx;
  }
  // unlock on the first gesture so the first real sound isn't lost
  if (typeof addEventListener === "function") {
    const unlock = () => { if (enabled()) ensure(); };
    addEventListener("pointerdown", unlock, { capture: true, passive: true });
  }

  /** one voice: oscillator with an attack/decay envelope and an optional pitch glide */
  function tone({ type = "sine", f, f2, t = 0, dur = 0.12, vol = 0.2, attack = 0.004, lp }) {
    const c = ctx, t0 = c.currentTime + t;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t0);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    let node = o;
    if (lp) { const fl = c.createBiquadFilter(); fl.type = "lowpass"; fl.frequency.value = lp; o.connect(fl); node = fl; }
    node.connect(g); g.connect(master);
    o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function noise({ t = 0, dur = 0.04, vol = 0.08, hp = 1800 }) {
    const c = ctx, t0 = c.currentTime + t, len = Math.ceil(c.sampleRate * dur);
    const buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = buf; f.type = "highpass"; f.frequency.value = hp; g.gain.value = vol;
    s.connect(f); f.connect(g); g.connect(master); s.start(t0);
  }
  const bell = (semi, t, vol = 0.16, dur = 0.5) => { tone({ f: NOTE(semi), t, dur, vol }); tone({ f: NOTE(semi + 12), t, dur: dur * 0.6, vol: vol * 0.25 }); };

  const SOUNDS = {
    tap: () => tone({ type: "sine", f: 1100, f2: 900, dur: 0.035, vol: 0.05 }),                       // soft UI click
    mark: () => { tone({ type: "triangle", f: 560, f2: 380, dur: 0.07, vol: 0.2 }); noise({ dur: 0.025, vol: 0.05 }); }, // wooden ✕ tick
    drag: () => tone({ type: "triangle", f: 500, f2: 360, dur: 0.05, vol: 0.11 }),
    place: () => { tone({ type: "sine", f: NOTE(3), f2: NOTE(15), dur: 0.09, vol: 0.18 }); bell(19, 0.07, 0.15, 0.45); },     // pop + chime
    wrong: () => { tone({ type: "sawtooth", f: 196, f2: 130, dur: 0.22, vol: 0.13, lp: 900 }); tone({ type: "square", f: 98, dur: 0.18, vol: 0.05, lp: 500 }); }, // low bonk
    win: () => { [3, 7, 10, 15].forEach((s, k) => bell(s, k * 0.11, 0.17, 0.55)); [15, 19, 22].forEach((s) => bell(s, 0.5, 0.1, 1.1)); noise({ t: 0.5, dur: 0.3, vol: 0.03, hp: 6000 }); },
    fail: () => [7, 3, -2].forEach((s, k) => tone({ type: "triangle", f: NOTE(s), dur: 0.32, vol: 0.14, t: k * 0.18 })),
    gift: () => [15, 19, 22, 27].forEach((s, k) => bell(s, k * 0.06, 0.1, 0.35)),
    coins: () => { bell(22, 0, 0.13, 0.3); bell(27, 0.08, 0.13, 0.45); },
  };

  function play(kind) {
    if (!enabled() || !SOUNDS[kind]) return false;
    const now = performance.now();
    if (kind === "drag" && now - (last.drag || 0) < 40) return false;
    last[kind] = now;
    if (!ensure()) return false;
    globalThis.__sfxLog?.push(kind); // QA hook (qa/sound_test.py); inert in normal play
    try { SOUNDS[kind](); return true; } catch { return false; }
  }
  return { play, kinds: Object.keys(SOUNDS) };
}
