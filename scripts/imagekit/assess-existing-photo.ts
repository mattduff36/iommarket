import sharp from "sharp";
import { parseManagedMediaPath } from "../../lib/media/managed-policy";
import { stripListingImageMetadata } from "../../lib/media/strip-metadata";

export function passesPhotoReview(before: number, after: number, gallery: number, full: number) {
  return Number.isSafeInteger(before) && Number.isSafeInteger(after) && after > 0 &&
    after <= before * 0.9 && gallery >= 0.98 && gallery <= 1 && full >= 0.97 && full <= 1;
}

// Mean luminance SSIM on non-overlapping 8x8 blocks, with 8-bit stabilizers.
// Compare at identical display dimensions to avoid one-pixel rounding shifts.
async function similarity(original: Buffer, replacement: Buffer, width: number, height: number) {
  const render = (bytes: Buffer) => sharp(bytes).rotate().resize(width, height, { fit: "fill" })
    .greyscale().raw().toBuffer();
  const [a, b] = await Promise.all([render(original), render(replacement)]);
  if (a.length !== width * height || b.length !== a.length) return 0;
  let sum = 0, count = 0;
  for (let y = 0; y <= height - 8; y += 8) {
    for (let x = 0; x <= width - 8; x += 8) {
      let u = 0, v = 0, aa = 0, bb = 0, ab = 0;
      for (let j = 0; j < 8; j++) {
        for (let i = 0; i < 8; i++) {
          const index = (y + j) * width + x + i;
          const p = a[index]!, q = b[index]!;
          u += p; v += q; aa += p * p; bb += q * q; ab += p * q;
        }
      }
      u /= 64; v /= 64;
      sum += ((2 * u * v + 6.5025) * (2 * (ab / 64 - u * v) + 58.5225)) /
        ((u * u + v * v + 6.5025) * (aa / 64 - u * u + bb / 64 - v * v + 58.5225));
      count++;
    }
  }
  return sum / count;
}

/** Offline assessment only. Never upload bytes or mutate a listing here. */
export async function assessExistingPhoto(bytes: Buffer, filePath: string) {
  const path = parseManagedMediaPath(filePath);
  if (path?.scope !== "production" || path.kind === "quarantine" || path.format !== "jpg") return null;
  const metadata = await sharp(bytes, { limitInputPixels: 50_000_000 }).metadata();
  const { width, height } = metadata;
  if (metadata.format !== "jpeg" || (metadata.orientation ?? 1) !== 1 || metadata.space !== "srgb" ||
      !width || !height || Math.max(width, height) <= 2400) return null;
  const output = await stripListingImageMetadata({
    bytes, format: "jpg", optimizeForStorage: true,
    purpose: path.kind === "imports" ? "dealer-import" : "listing-upload",
  });
  if (Math.max(output.width, output.height) !== 2400 ||
      Math.abs(width * output.height - height * output.width) > Math.max(width, height)) return null;
  const scale = 1600 / Math.max(width, height);
  const gallery = await similarity(bytes, output.bytes, Math.round(width * scale), Math.round(height * scale));
  const full = await similarity(bytes, output.bytes, output.width, output.height);
  return {
    gallery, full, width: output.width, height: output.height, size: output.bytes.length,
    approvedBytes: passesPhotoReview(bytes.length, output.bytes.length, gallery, full) ? output.bytes : null,
  };
}
