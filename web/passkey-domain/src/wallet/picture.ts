/**
 * Profile picture, made in the browser (D-121): any picture the person chooses is cropped to a square from the middle, shrunk to at
 * most 256 by 256 (never enlarged) and saved as a JPEG of at most 64 KB, the same as the Mac makes. The relay checks the same limits.
 */
export const PICTURE_SIDE = 256;
export const PICTURE_MAX_BYTES = 64 * 1024;
/** What the person may choose from: a picture file at most this large (the browser has to read it whole). */
export const PICTURE_MAX_SOURCE_BYTES = 20 * 1024 * 1024;
export const PICTURE_QUALITIES: readonly number[] = [0.85, 0.7, 0.55, 0.4];

export type PictureFailure = "notPicture" | "tooLarge" | "unreadable" | "wontFit";

export class PictureError extends Error {
  constructor(readonly failure: PictureFailure) {
    super(failure);
    this.name = "PictureError";
  }
}

export interface SquareCrop { sx: number; sy: number; edge: number; target: number }

/** The middle square of a width by height picture, and the side it is drawn at (never larger than the source). */
export function squareCrop(width: number, height: number, side: number = PICTURE_SIDE): SquareCrop {
  if (!(width > 0) || !(height > 0)) throw new PictureError("unreadable");
  const edge = Math.min(width, height);
  return { sx: Math.floor((width - edge) / 2), sy: Math.floor((height - edge) / 2), edge, target: Math.min(edge, side) };
}

/** The first JPEG from `encode` (called with each quality, best first) that fits the limit; throws `wontFit` when none does. */
export async function firstThatFits(encode: (quality: number) => Promise<Uint8Array | null>, maxBytes: number = PICTURE_MAX_BYTES): Promise<Uint8Array> {
  for (const quality of PICTURE_QUALITIES) {
    const bytes = await encode(quality);
    if (bytes !== null && bytes.length > 0 && bytes.length <= maxBytes) return bytes;
  }
  throw new PictureError("wontFit");
}

/** Checks the chosen file before reading it. */
export function checkChosen(file: { type: string; size: number }): void {
  if (!file.type.startsWith("image/")) throw new PictureError("notPicture");
  if (file.size > PICTURE_MAX_SOURCE_BYTES) throw new PictureError("tooLarge");
}

/** The browser's encoder: a chosen picture file in, JPEG bytes out. */
export async function encodePicture(file: Blob): Promise<Uint8Array> {
  checkChosen(file);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new PictureError("unreadable");
  }
  try {
    const { sx, sy, edge, target } = squareCrop(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = target;
    canvas.height = target;
    const context = canvas.getContext("2d");
    if (context === null) throw new PictureError("unreadable");
    context.fillStyle = "#fff"; // a see-through picture is shown on white, as on the Mac
    context.fillRect(0, 0, target, target);
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, sx, sy, edge, edge, 0, 0, target, target);
    return await firstThatFits(async (quality) => {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      return blob === null ? null : new Uint8Array(await blob.arrayBuffer());
    });
  } finally {
    bitmap.close();
  }
}
