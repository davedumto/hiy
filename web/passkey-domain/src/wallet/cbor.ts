/**
 * A small CBOR reader, only as much as a WebAuthn attestation needs: integers, byte and text strings, arrays and maps.
 * Anything else (floats, tags, indefinite lengths) is refused, because a passkey's answer never uses them.
 */
export type CborValue = number | string | Uint8Array | CborValue[] | Map<CborValue, CborValue>;

export class CborError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CborError";
  }
}

const MAX_DEPTH = 8;

export function decodeCbor(bytes: Uint8Array): CborValue {
  const reader = { bytes, at: 0 };
  const value = read(reader, 0);
  if (reader.at !== bytes.length) throw new CborError("extra bytes after the value");
  return value;
}

/** Decodes the first value and says how many bytes it used (the COSE key sits inside authenticator data, with nothing after it needed). */
export function decodeCborPrefix(bytes: Uint8Array): { value: CborValue; length: number } {
  const reader = { bytes, at: 0 };
  const value = read(reader, 0);
  return { value, length: reader.at };
}

interface Reader {
  bytes: Uint8Array;
  at: number;
}

function take(r: Reader, n: number): Uint8Array {
  if (n < 0 || r.at + n > r.bytes.length) throw new CborError("the data ends early");
  const out = r.bytes.subarray(r.at, r.at + n);
  r.at += n;
  return out;
}

function argument(r: Reader, info: number): number {
  if (info < 24) return info;
  const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : 0;
  if (size === 0) throw new CborError("unsupported length encoding");
  let n = 0;
  for (const b of take(r, size)) n = n * 256 + b;
  return n;
}

function read(r: Reader, depth: number): CborValue {
  if (depth > MAX_DEPTH) throw new CborError("nested too deep");
  const [initial] = take(r, 1) as unknown as [number];
  const major = initial >> 5;
  const info = initial & 0x1f;
  const n = argument(r, info);
  switch (major) {
    case 0: return n;
    case 1: return -1 - n;
    case 2: return new Uint8Array(take(r, n));
    case 3: return new TextDecoder("utf-8", { fatal: true }).decode(take(r, n));
    case 4: {
      if (n > 1024) throw new CborError("array too long");
      return Array.from({ length: n }, () => read(r, depth + 1));
    }
    case 5: {
      if (n > 1024) throw new CborError("map too long");
      const map = new Map<CborValue, CborValue>();
      for (let i = 0; i < n; i++) {
        const key = read(r, depth + 1);
        map.set(key, read(r, depth + 1));
      }
      return map;
    }
    default: throw new CborError("unsupported CBOR type");
  }
}
