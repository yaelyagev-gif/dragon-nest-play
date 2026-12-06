// FTUE v2.1 (6 Dec: no intro, no Skip; the hand starts on the first move). Planner (docs/FTUE.md). Pure functions over the visible board, so the guided script
// adapts to whatever level 1 is. cells: Int8Array (0 empty, 1 dragon, 2 X, 3 draft); regions: region id per cell.
const EMPTY = 0;

export const STEP_NO = { intro: 1, tap_x: 2, drag_x: 3, touch_x: 4, colour_x: 5, place_1: 6, mark_all: 7, place_2: 8, free_play: 9 };
export const SEQ_GIVEN = ["tap_x", "drag_x", "touch_x", "colour_x", "place_1", "mark_all", "place_2", "free_play"];
export const SEQ_EMPTY = ["place_1", "tap_x", "drag_x", "touch_x", "colour_x", "place_2", "mark_all", "free_play"];

const rc = (i, n) => [Math.floor(i / n), i % n];
export const touches = (a, b, n) => { const [r1, c1] = rc(a, n), [r2, c2] = rc(b, n); return a !== b && Math.abs(r1 - r2) <= 1 && Math.abs(c1 - c2) <= 1; };

/** Empty cells that dragon d rules out, split in teaching order: row, column, touching, colour. */
export function splitOut(d, cells, regions, n) {
  const [dr, dc] = rc(d, n), used = new Set(), g = { row: [], col: [], touch: [], colour: [] };
  const take = (key, test) => { for (let i = 0; i < n * n; i++) if (cells[i] === EMPTY && i !== d && !used.has(i) && test(i)) { g[key].push(i); used.add(i); } };
  take("row", (i) => rc(i, n)[0] === dr);
  take("col", (i) => rc(i, n)[1] === dc);
  take("touch", (i) => touches(i, d, n));
  take("colour", (i) => regions[i] === regions[d]);
  // order row/column targets outward from the dragon so the pointer and drag run naturally
  g.row.sort((a, b) => Math.abs(rc(a, n)[1] - dc) - Math.abs(rc(b, n)[1] - dc) || a - b);
  g.col.sort((a, b) => a - b);
  return g;
}
export const outCells = (d, cells, regions, n) => { const g = splitOut(d, cells, regions, n); return [...g.row, ...g.col, ...g.touch, ...g.colour]; };

/** If the targets lie on one row or column, the straight path covering them (for the drag pointer), else null. */
export function linePath(targets, n) {
  if (targets.length < 2) return null;
  const rows = new Set(targets.map((i) => rc(i, n)[0])), cols = new Set(targets.map((i) => rc(i, n)[1]));
  const s = [...targets].sort((a, b) => a - b), a = s[0], b = s[s.length - 1];
  if (rows.size === 1) { const out = []; for (let i = a; i <= b; i++) out.push(i); return out; }
  if (cols.size === 1) { const out = []; for (let i = a; i <= b; i += n) out.push(i); return out; }
  return null;
}
/** The longest straight run among the targets (for the "mark everything" step). */
export function longestRun(targets, n) {
  let best = null;
  const by = (f) => { const m = new Map(); for (const t of targets) { const k = f(t); m.set(k, [...(m.get(k) || []), t]); } return [...m.values()]; };
  for (const grp of [...by((i) => rc(i, n)[0]), ...by((i) => rc(i, n)[1])]) if (grp.length >= 2 && (!best || grp.length > best.length)) best = grp;
  return best ? linePath(best, n) : null;
}

/** Which unit has t as its only empty cell: "row" | "column" | "colour" | null. */
export function freeUnit(t, cells, regions, n) {
  const [tr, tc] = rc(t, n);
  const only = (test) => { for (let i = 0; i < n * n; i++) if (i !== t && test(i) && cells[i] === EMPTY) return false; return true; };
  if (only((i) => regions[i] === regions[t])) return "colour";
  if (only((i) => rc(i, n)[0] === tr)) return "row";
  if (only((i) => rc(i, n)[1] === tc)) return "column";
  return null;
}
