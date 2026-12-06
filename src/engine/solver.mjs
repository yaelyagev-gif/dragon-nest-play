// Human-logic solver. It only uses deductions a person can make and explain.
// If it cannot finish a puzzle with these techniques, the puzzle "needs guessing" and is rejected.
//
// Technique ladder (weight = how hard it feels; also used by the Logical Hint booster):
//  T1 single      - a row, column or region has one free cell left: the piece goes there.
//                   (Placing a piece auto-crosses its row, column, region and the 8 cells around it.)
//  T2 touch       - a cell next to EVERY free cell of a row/column/region can't hold a piece.
//  T3 lock        - a region's free cells all lie in one row/column (or a row's in one region):
//                   cross the rest of that row/column (region).
//  T4 pigeonhole  - k regions squeezed into k rows/columns (or k rows/columns into k regions):
//                   cross everything else there. k=2 weighs 4, k>=3 weighs 5.
//  T5 kill        - a piece here would cross out every free cell of some row/column/region.
//  T6 chain       - a piece here forces a short chain of singles that ends in a contradiction.
// Anything beyond T6 = guessing, rejected.

import { units as mkUnits, neighbours } from "./core.mjs";

export const TECHNIQUES = {
  1: { id: "single", name: "Only free cell", weight: 1 },
  2: { id: "touch", name: "Touches every option", weight: 2 },
  3: { id: "lock", name: "Locked in a line", weight: 3 },
  4: { id: "pigeon2", name: "Two-group squeeze", weight: 4 },
  5: { id: "pigeonK", name: "Multi-group squeeze / one-step kill", weight: 5 },
  6: { id: "chain", name: "Short contradiction chain", weight: 6 },
};

function combos(arr, k, start = 0, acc = [], out = []) {
  if (acc.length === k) { out.push(acc.slice()); return out; }
  for (let i = start; i < arr.length; i++) { acc.push(arr[i]); combos(arr, k, i + 1, acc, out); acc.pop(); }
  return out;
}

export class Board {
  constructor(n, regions, state) {
    this.n = n; this.regions = regions;
    this.U = mkUnits(n, regions); this.N = neighbours(n);
    this.s = state ? Int8Array.from(state) : new Int8Array(n * n); // 0 free, 1 piece, -1 crossed
    this.cellUnits = Array.from({ length: n * n }, (_, i) => [this.U.rows[Math.floor(i / n)], this.U.cols[i % n], this.U.regs[regions[i]]]);
  }
  clone() { return new Board(this.n, this.regions, this.s); }
  free(list) { return list.filter((i) => this.s[i] === 0); }
  hasPiece(list) { return list.some((i) => this.s[i] === 1); }
  /** place a piece + auto-cross. returns false on contradiction */
  place(i) {
    if (this.s[i] !== 0) return this.s[i] === 1;
    this.s[i] = 1;
    for (const u of this.cellUnits[i]) for (const j of u) if (j !== i) { if (this.s[j] === 1) return false; this.s[j] = -1; }
    for (const j of this.N[i]) { if (this.s[j] === 1) return false; this.s[j] = -1; }
    return true;
  }
  cross(i) { if (this.s[i] === 0) this.s[i] = -1; }
  broken() {
    for (const u of this.U.all) {
      let p = 0, f = 0;
      for (const i of u) { if (this.s[i] === 1) p++; else if (this.s[i] === 0) f++; }
      if (p > 1 || (p === 0 && f === 0)) return true;
    }
    return false;
  }
  solved() { let p = 0; for (const v of this.s) if (v === 1) p++; return p === this.n; }
}

// ---- techniques: each returns a step {tech, place?:[], cross?:[], unit?} or null -------------

function tSingle(b) {
  for (const u of b.U.all) {
    if (b.hasPiece(u)) continue;
    const f = b.free(u);
    if (f.length === 1) return { tech: 1, place: f };
  }
  return null;
}

function tTouch(b) {
  for (const u of b.U.all) {
    if (b.hasPiece(u)) continue;
    const f = b.free(u);
    if (f.length < 2 || f.length > 4) continue;
    let common = null;
    for (const i of f) {
      const nb = new Set(b.N[i]);
      common = common === null ? nb : new Set([...common].filter((x) => nb.has(x)));
    }
    const cross = [...common].filter((j) => b.s[j] === 0 && !f.includes(j));
    if (cross.length) return { tech: 2, cross };
  }
  return null;
}

function lineOf(n, i, kind) { return kind === "row" ? Math.floor(i / n) : i % n; }

function tLock(b) {
  const { n, U } = b;
  for (const kind of ["row", "col"]) {
    const lines = kind === "row" ? U.rows : U.cols;
    // region inside one line
    for (const g of U.regs) {
      if (b.hasPiece(g)) continue;
      const f = b.free(g);
      if (!f.length) continue;
      const ls = new Set(f.map((i) => lineOf(n, i, kind)));
      if (ls.size === 1) {
        const line = lines[[...ls][0]];
        const cross = line.filter((j) => b.s[j] === 0 && b.regions[j] !== b.regions[f[0]]);
        if (cross.length) return { tech: 3, cross };
      }
    }
    // line inside one region
    for (const line of lines) {
      if (b.hasPiece(line)) continue;
      const f = b.free(line);
      if (!f.length) continue;
      const rs = new Set(f.map((i) => b.regions[i]));
      if (rs.size === 1) {
        const g = [...rs][0];
        const cross = U.regs[g].filter((j) => b.s[j] === 0 && !line.includes(j));
        if (cross.length) return { tech: 3, cross };
      }
    }
  }
  return null;
}

function tPigeon(b, maxK) {
  const { n, U } = b;
  const openRegs = U.regs.map((g, k) => k).filter((k) => !b.hasPiece(U.regs[k]));
  for (const kind of ["row", "col"]) {
    const lines = kind === "row" ? U.rows : U.cols;
    const openLines = lines.map((l, k) => k).filter((k) => !b.hasPiece(lines[k]));
    for (let k = 2; k <= maxK; k++) {
      // k regions -> k lines
      if (openRegs.length > k) for (const set of combos(openRegs, k)) {
        const ls = new Set();
        for (const g of set) for (const i of b.free(U.regs[g])) ls.add(lineOf(n, i, kind));
        if (ls.size === k) {
          const inSet = new Set(set);
          const cross = [];
          for (const L of ls) for (const j of lines[L]) if (b.s[j] === 0 && !inSet.has(b.regions[j])) cross.push(j);
          if (cross.length) return { tech: k === 2 ? 4 : 5, cross };
        }
      }
      // k lines -> k regions
      if (openLines.length > k) for (const set of combos(openLines, k)) {
        const rs = new Set();
        for (const L of set) for (const i of b.free(lines[L])) rs.add(b.regions[i]);
        if (rs.size === k) {
          const inSet = new Set(set);
          const cross = [];
          for (const g of rs) for (const j of U.regs[g]) if (b.s[j] === 0 && !inSet.has(lineOf(n, j, kind))) cross.push(j);
          if (cross.length) return { tech: k === 2 ? 4 : 5, cross };
        }
      }
    }
  }
  return null;
}

function tKill(b) {
  for (let i = 0; i < b.s.length; i++) {
    if (b.s[i] !== 0) continue;
    const t = b.clone();
    if (!t.place(i) || t.broken()) return { tech: 5, cross: [i] };
  }
  return null;
}

function tChain(b) {
  for (let i = 0; i < b.s.length; i++) {
    if (b.s[i] !== 0) continue;
    const t = b.clone();
    let ok = t.place(i) && !t.broken();
    let guard = 0;
    while (ok && guard++ < 12) {
      const st = tSingle(t) || tTouch(t) || tLock(t);
      if (!st) break;
      if (st.place) for (const j of st.place) ok = ok && t.place(j);
      if (st.cross) for (const j of st.cross) t.cross(j);
      ok = ok && !t.broken();
    }
    if (!ok) return { tech: 6, cross: [i] };
  }
  return null;
}

/** Finds the easiest next step on a board. Used by the solver and by the Logical Hint booster. */
export function nextStep(b, maxTech = 6) {
  return tSingle(b)
    || (maxTech >= 2 && tTouch(b))
    || (maxTech >= 3 && tLock(b))
    || (maxTech >= 4 && tPigeon(b, 2))
    || (maxTech >= 5 && (tPigeon(b, Math.min(4, b.n - 2)) || tKill(b)))
    || (maxTech >= 6 && tChain(b))
    || null;
}

/** Solve with human logic. Returns { solved, steps, usage, maxTech, solution }. */
export function logicSolve(n, regions, opts = {}) {
  const b = new Board(n, regions);
  for (const g of opts.givens || []) if (!b.place(g)) return { solved: false, broken: true, steps: 0, usage: {}, maxTech: 0 };
  const usage = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  let steps = 0, maxTech = 0;
  while (!b.solved()) {
    const st = nextStep(b, opts.maxTech ?? 6);
    if (!st) break;
    steps++; usage[st.tech]++; maxTech = Math.max(maxTech, st.tech);
    if (st.place) for (const i of st.place) if (!b.place(i)) return { solved: false, broken: true, steps, usage, maxTech };
    if (st.cross) for (const i of st.cross) b.cross(i);
    if (b.broken()) return { solved: false, broken: true, steps, usage, maxTech };
  }
  const solved = b.solved();
  const solution = solved ? Array.from({ length: n }, (_, r) => b.U.rows[r].findIndex((i) => b.s[i] === 1)) : null;
  return { solved, steps, usage, maxTech, solution };
}

/** Difficulty score 0-100. Driven by the hardest technique and how often hard steps are needed,
 *  with a small effort term for the number of steps. Board size enters only through effort. */
export function difficultyScore(res, n) {
  const u = res.usage;
  const hard = u[3] * 1 + u[4] * 2.5 + u[5] * 4 + u[6] * 7;
  const effort = res.steps / n; // steps per piece
  const raw = res.maxTech * 9 + Math.min(30, hard * 1.6) + Math.min(12, effort * 2.5) + (n - 5) * 1.2;
  return Math.round(Math.max(0, Math.min(100, raw)) * 10) / 10;
}
