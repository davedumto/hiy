/**
 * A hiyve's people as touching hexagons (the Mac's HoneycombLayout): 1 to 3 in one row, up to 6 in two, up to 9 in three,
 * up to 12 in four. Pure geometry; the colour (honey when paid) is the caller's.
 */
export const MAX_CELLS = 12;

/** How many cells in each row, top to bottom. The fuller row is on top. */
export function rowsFor(count: number): number[] {
  if (!Number.isInteger(count) || count < 1) return [];
  const n = Math.min(count, MAX_CELLS);
  const rows = n <= 3 ? 1 : n <= 6 ? 2 : n <= 9 ? 3 : 4;
  const out: number[] = [];
  let left = n;
  for (let r = rows; r > 0; r--) {
    const here = Math.ceil(left / r);
    out.push(here);
    left -= here;
  }
  return out;
}

export interface Cell {
  /** Centre, in units of the hexagon's radius. */
  x: number;
  y: number;
}

const SQRT3 = Math.sqrt(3);

/** Cell centres in row order. Every other row is shifted half a cell, so rows of any length touch like a honeycomb and never overlap. */
export function layout(count: number): { cells: Cell[]; width: number; height: number } {
  const rows = rowsFor(count);
  if (rows.length === 0) return { cells: [], width: 0, height: 0 };
  const cells: Cell[] = [];
  let width = 0;
  rows.forEach((n, r) => {
    const shift = (r % 2) * (SQRT3 / 2);
    for (let i = 0; i < n; i++) cells.push({ x: SQRT3 / 2 + shift + i * SQRT3, y: 1 + r * 1.5 });
    width = Math.max(width, shift + n * SQRT3);
  });
  return { cells, width, height: 2 + (rows.length - 1) * 1.5 };
}

/** The six corners of a pointy hexagon of radius 1 around (cx, cy), as an SVG `points` string. */
export function hexPoints(cx: number, cy: number, scale: number): string {
  return Array.from({ length: 6 }, (_, k) => {
    const a = (Math.PI / 180) * (60 * k - 30);
    return `${((cx + Math.cos(a)) * scale).toFixed(2)},${((cy + Math.sin(a)) * scale).toFixed(2)}`;
  }).join(" ");
}
