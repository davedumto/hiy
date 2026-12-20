/**
 * A QR code, made here. No library, no service: the address never leaves the page.
 * Byte mode, error correction level M, versions 1 to 6 (up to 106 bytes), which is far more than an address needs.
 * `qrMatrix` returns rows of dark (true) and light (false) modules without the quiet zone; the page draws the zone.
 */

interface Spec {
  /** Total codewords (data + error correction). */
  total: number;
  /** Error correction codewords per block. */
  ecPerBlock: number;
  /** Data codewords per block, one entry per block. */
  blocks: number[];
  /** Alignment pattern centres (row and column positions). */
  align: number[];
}

/** Level M, from the standard's tables. Index = version. */
const SPECS: Record<number, Spec> = {
  1: { total: 26, ecPerBlock: 10, blocks: [16], align: [] },
  2: { total: 44, ecPerBlock: 16, blocks: [28], align: [6, 18] },
  3: { total: 70, ecPerBlock: 26, blocks: [44], align: [6, 22] },
  4: { total: 100, ecPerBlock: 18, blocks: [32, 32], align: [6, 26] },
  5: { total: 134, ecPerBlock: 24, blocks: [43, 43], align: [6, 30] },
  6: { total: 172, ecPerBlock: 16, blocks: [27, 27, 27, 27], align: [6, 34] },
};

export const MAX_QR_BYTES = 106;

// --- Reed-Solomon over GF(256), polynomial 0x11d ---------------------------------------------------------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}

function multiply(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!;
}

function generator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ multiply(poly[j]!, 1);
      next[j + 1] = next[j + 1]! ^ multiply(poly[j]!, EXP[i]!);
    }
    poly = next;
  }
  return poly;
}

function remainder(data: number[], degree: number): number[] {
  const gen = generator(degree);
  const rest = new Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest[0]!;
    rest.shift();
    rest.push(0);
    for (let i = 0; i < degree; i++) rest[i] = rest[i]! ^ multiply(gen[i + 1]!, factor);
  }
  return rest;
}

// --- the codewords ---------------------------------------------------------------------------------------------------

function chooseVersion(length: number): number {
  for (let v = 1; v <= 6; v++) {
    const spec = SPECS[v]!;
    const dataBytes = spec.blocks.reduce((a, b) => a + b, 0);
    if (length <= dataBytes - 2) return v; // 4 bits mode + 8 bits count + 4 bits end fit in two bytes of slack
  }
  throw new RangeError(`qr: ${length} bytes is more than ${MAX_QR_BYTES}`);
}

function codewords(bytes: Uint8Array, version: number): number[] {
  const spec = SPECS[version]!;
  const capacity = spec.blocks.reduce((a, b) => a + b, 0);
  const bits: number[] = [];
  const push = (value: number, count: number): void => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, 8);
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; data.length < capacity; pad = pad === 0xec ? 0x11 : 0xec) data.push(pad);

  const dataBlocks: number[][] = [];
  let at = 0;
  for (const size of spec.blocks) {
    dataBlocks.push(data.slice(at, at + size));
    at += size;
  }
  const ecBlocks = dataBlocks.map((block) => remainder(block, spec.ecPerBlock));
  const out: number[] = [];
  const longest = Math.max(...spec.blocks);
  for (let i = 0; i < longest; i++) for (const block of dataBlocks) if (i < block.length) out.push(block[i]!);
  for (let i = 0; i < spec.ecPerBlock; i++) for (const block of ecBlocks) out.push(block[i]!);
  return out;
}

// --- the grid --------------------------------------------------------------------------------------------------------

type Grid = { size: number; dark: boolean[][]; reserved: boolean[][] };

function newGrid(version: number): Grid {
  const size = 17 + 4 * version;
  const make = (): boolean[][] => Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  return { size, dark: make(), reserved: make() };
}

function put(g: Grid, r: number, c: number, dark: boolean): void {
  if (r < 0 || c < 0 || r >= g.size || c >= g.size) return;
  g.dark[r]![c] = dark;
  g.reserved[r]![c] = true;
}

function finder(g: Grid, top: number, left: number): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const ring = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      put(g, top + dr, left + dc, inside && (ring || core));
    }
  }
}

function alignment(g: Grid, centreRow: number, centreCol: number): void {
  for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) put(g, centreRow + dr, centreCol + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
}

function drawFunctionPatterns(g: Grid, spec: Spec): void {
  finder(g, 0, 0);
  finder(g, 0, g.size - 7);
  finder(g, g.size - 7, 0);
  for (let i = 8; i < g.size - 8; i++) {
    put(g, 6, i, i % 2 === 0);
    put(g, i, 6, i % 2 === 0);
  }
  const last = spec.align[spec.align.length - 1];
  for (const r of spec.align) {
    for (const c of spec.align) {
      const onFinder = (r === 6 && c === 6) || (r === 6 && c === last) || (r === last && c === 6);
      if (!onFinder) alignment(g, r, c);
    }
  }
  // the format areas, filled in later; the always-dark module
  for (let i = 0; i < 9; i++) {
    g.reserved[8]![i] = true;
    g.reserved[i]![8] = true;
  }
  for (let i = 0; i < 8; i++) {
    g.reserved[8]![g.size - 1 - i] = true;
    g.reserved[g.size - 1 - i]![8] = true;
  }
  put(g, g.size - 8, 8, true);
}

function placeData(g: Grid, words: number[]): void {
  const bits: boolean[] = [];
  for (const w of words) for (let i = 7; i >= 0; i--) bits.push(((w >>> i) & 1) === 1);
  let k = 0;
  let upward = true;
  for (let right = g.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < g.size; step++) {
      const r = upward ? g.size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = right - dc;
        if (g.reserved[r]![c]) continue;
        g.dark[r]![c] = k < bits.length ? bits[k]! : false;
        k++;
      }
    }
    upward = !upward;
  }
}

const MASKS: Array<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** The 15 format bits for level M and this mask: 5 data bits, 10 BCH bits, then the fixed XOR mask. */
export function formatBits(mask: number): number {
  const data = (0b00 << 3) | mask; // level M is 00
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function drawFormat(g: Grid, mask: number): void {
  const bits = formatBits(mask);
  const bit = (i: number): boolean => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) g.dark[i]![8] = bit(i);
  g.dark[7]![8] = bit(6);
  g.dark[8]![8] = bit(7);
  g.dark[8]![7] = bit(8);
  for (let i = 9; i < 15; i++) g.dark[8]![14 - i] = bit(i);
  for (let i = 0; i < 8; i++) g.dark[8]![g.size - 1 - i] = bit(i);
  for (let i = 8; i < 15; i++) g.dark[g.size - 15 + i]![8] = bit(i);
  g.dark[g.size - 8]![8] = true;
}

function penalty(dark: boolean[][]): number {
  const n = dark.length;
  let score = 0;
  const runs = (line: boolean[]): void => {
    let run = 1;
    for (let i = 1; i <= line.length; i++) {
      if (i < line.length && line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
  };
  for (let i = 0; i < n; i++) {
    runs(dark[i]!);
    runs(dark.map((row) => row[i]!));
  }
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (dark[r]![c] === dark[r]![c + 1] && dark[r]![c] === dark[r + 1]![c] && dark[r]![c] === dark[r + 1]![c + 1]) score += 3;
  const pattern = [true, false, true, true, true, false, true, false, false, false, false];
  const matches = (line: boolean[], at: number, p: boolean[]): boolean => p.every((v, i) => line[at + i] === v);
  const reversed = [...pattern].reverse();
  for (let i = 0; i < n; i++) {
    const row = dark[i]!;
    const col = dark.map((r) => r[i]!);
    for (let j = 0; j + 11 <= n; j++) for (const line of [row, col]) if (matches(line, j, pattern) || matches(line, j, reversed)) score += 40;
  }
  const total = dark.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
  score += Math.floor(Math.abs((total * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

/** The modules of a QR code for `text` (UTF-8). Throws RangeError when the text is longer than 106 bytes. */
export function qrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  const spec = SPECS[version]!;
  const words = codewords(bytes, version);
  let best: boolean[][] | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const g = newGrid(version);
    drawFunctionPatterns(g, spec);
    placeData(g, words);
    for (let r = 0; r < g.size; r++) for (let c = 0; c < g.size; c++) if (!g.reserved[r]![c] && MASKS[mask]!(r, c)) g.dark[r]![c] = !g.dark[r]![c];
    drawFormat(g, mask);
    const score = penalty(g.dark);
    if (score < bestScore) {
      bestScore = score;
      best = g.dark;
    }
  }
  return best!;
}

/** One SVG path for the dark modules: a 1x1 square per module, so the page can scale it any size. */
export function qrPath(matrix: boolean[][]): string {
  let d = "";
  matrix.forEach((row, r) => row.forEach((dark, c) => { if (dark) d += `M${c} ${r}h1v1h-1z`; }));
  return d;
}
