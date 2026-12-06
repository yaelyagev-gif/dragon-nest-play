// Core puzzle model for the studio's logic puzzle.
// Rules (Star-Battle / "Queens" family, the mechanic Meowdoku uses):
//   exactly one piece per row, per column and per coloured region,
//   and no two pieces may touch, not even diagonally.
// A puzzle is { n, regions } where regions is a flat array (n*n) of region ids 0..n-1.
// A solution is an array `sol` where sol[row] = column of the piece in that row.

export function idx(n, r, c) { return r * n + c; }

export function units(n, regions) {
  const rows = [], cols = [], regs = [];
  for (let i = 0; i < n; i++) { rows.push([]); cols.push([]); regs.push([]); }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const i = r * n + c;
    rows[r].push(i); cols[c].push(i); regs[regions[i]].push(i);
  }
  return { rows, cols, regs, all: [...rows, ...cols, ...regs] };
}

export function neighbours(n) {
  const out = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const list = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const rr = r + dr, cc = c + dc;
      if (rr >= 0 && rr < n && cc >= 0 && cc < n) list.push(rr * n + cc);
    }
    out.push(list);
  }
  return out;
}

/** Checks a full solution against the rules. Returns null when valid, else a reason. */
export function checkSolution(n, regions, sol) {
  if (sol.length !== n) return "wrong length";
  const usedC = new Set(), usedR = new Set();
  for (let r = 0; r < n; r++) {
    const c = sol[r];
    if (c < 0 || c >= n) return `row ${r} empty`;
    if (usedC.has(c)) return `column ${c} twice`;
    usedC.add(c);
    const g = regions[r * n + c];
    if (usedR.has(g)) return `region ${g} twice`;
    usedR.add(g);
    if (r > 0 && Math.abs(sol[r - 1] - c) <= 1) return `rows ${r - 1}/${r} touch`;
  }
  return null;
}

/** Exact solution counter (stops at `limit`). Used for the uniqueness guarantee. */
export function countSolutions(n, regions, limit = 2) {
  let count = 0;
  const first = [], all = [];
  const colUsed = new Array(n).fill(false), regUsed = new Array(n).fill(false);
  const sol = new Array(n).fill(-1);
  // region cell counts per row help prune: a region with no remaining row is dead.
  const regRows = Array.from({ length: n }, () => new Set());
  for (let i = 0; i < n * n; i++) regRows[regions[i]].add(Math.floor(i / n));
  const regMaxRow = regRows.map((s) => Math.max(...s));
  function rec(r) {
    if (count >= limit) return;
    // prune: any unused region whose last row is above r cannot be filled
    for (let g = 0; g < n; g++) if (!regUsed[g] && regMaxRow[g] < r) return;
    if (r === n) { count++; if (count === 1) first.push(...sol); all.push(sol.slice()); return; }
    for (let c = 0; c < n; c++) {
      if (colUsed[c]) continue;
      if (r > 0 && Math.abs(sol[r - 1] - c) <= 1) continue;
      const g = regions[r * n + c];
      if (regUsed[g]) continue;
      colUsed[c] = regUsed[g] = true; sol[r] = c;
      rec(r + 1);
      colUsed[c] = regUsed[g] = false; sol[r] = -1;
      if (count >= limit) return;
    }
  }
  rec(0);
  return { count, solution: count ? first : null, all };
}

/** Canonical key: the smallest encoding over the 8 board symmetries with regions relabelled
 *  in reading order. Two puzzles with the same key are the same puzzle (rotated, mirrored or recoloured). */
export function canonicalKey(n, regions) {
  let best = null;
  for (let t = 0; t < 8; t++) {
    const map = new Map();
    let s = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      let rr = r, cc = c;
      if (t & 1) cc = n - 1 - cc;
      if (t & 2) rr = n - 1 - rr;
      if (t & 4) { const tmp = rr; rr = cc; cc = tmp; }
      const g = regions[rr * n + cc];
      if (!map.has(g)) map.set(g, map.size);
      s += String.fromCharCode(97 + map.get(g));
    }
    if (best === null || s < best) best = s;
  }
  return `${n}:${best}`;
}

/** Compact string form used in the content files: region letters in reading order. */
export function encodeRegions(regions) { return regions.map((g) => String.fromCharCode(97 + g)).join(""); }
export function decodeRegions(s) { return [...s].map((ch) => ch.charCodeAt(0) - 97); }
