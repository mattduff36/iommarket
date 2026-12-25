import sharp, { type Metadata, type Sharp } from "sharp";
import { IMAGE_CONSTRAINTS, isAllowedListingImageFormat, normalizeImageFormat, validateListingImageBounds } from "@/lib/images/constraints";
import { isSafeImageVerificationMessage } from "@/lib/media/verification-error";
import { LISTING_PHOTO_DELIVERY_MAX_WIDTH } from "@/lib/images/delivery-widths";
const RASTER_FORMATS = new Set(["jpg", "png", "webp"]);

export function listingUploadFormat(fileName: string, mimeType: string) {
  const extension = normalizeImageFormat(fileName.split(".").pop());
  const mimeFormat = normalizeImageFormat(mimeType.replace("image/", ""));
  return isAllowedListingImageFormat(extension) ? extension : mimeFormat;
}

export async function stripListingImageMetadata(input: {
  bytes: Buffer;
  format: string | null;
  purpose?: "listing-upload" | "dealer-import"; optimizeForStorage?: boolean;
}) {
  const format = normalizeImageFormat(input.format);
  if (format === "heic" || format === "heif") {
    throw new Error("HEIC/HEIF uploads are explicitly unsupported until this environment can decode and strip them.");
  }
  if (format === "mp4") throw new Error("MP4 is not a listing image format.");
  if (!format || !RASTER_FORMATS.has(format)) {
    throw new Error("ImageKit uploads must be JPG, PNG, or WebP.");
  }
  if (input.bytes.length === 0) throw new Error("The uploaded file is empty.");
  if (input.bytes.length > IMAGE_CONSTRAINTS.maxFileSizeBytes) {
    throw new Error("Images must be 10MB or smaller.");
  }

  let image: Sharp, metadata: Metadata;
  try {
    image = sharp(input.bytes, {
      failOn: "warning",
      limitInputPixels: IMAGE_CONSTRAINTS.maxMegapixels * 1_000_000,
    }).rotate();
    metadata = await image.metadata();
    if (normalizeImageFormat(metadata.format) !== format) {
      throw new Error("The file contents do not match the stated format.");
    }
    const boundsError = validateListingImageBounds({
      width: metadata.width ?? 0,
      height: metadata.height ?? 0,
      bytes: input.bytes.length,
      purpose: input.purpose,
    });
    if (boundsError) throw new Error(boundsError);
  } catch (error) {
    if (error instanceof Error && isSafeImageVerificationMessage(error.message)) throw error;
    throw new Error("The uploaded image is invalid, unsupported, or outside the allowed dimensions.");
  }
  if (input.optimizeForStorage) image = resizeManagedImage(image, metadata, input.purpose);
  const encoded = format === "png"
    ? await image.png().toBuffer()
    : format === "webp"
      ? await image.webp().toBuffer()
      : await image.jpeg({ quality: listingJpegQuality(metadata, input.optimizeForStorage) }).toBuffer();
  const stripped = await sharp(encoded).metadata();
  if (stripped.exif || stripped.icc || stripped.xmp || stripped.iptc) {
    throw new Error("Uploaded image metadata could not be stripped.");
  }
  // Input metadata ignores rotate(). The output bytes are the authoritative dimensions.
  const width = stripped.width ?? 0;
  const height = stripped.height ?? 0;
  const boundsError = validateListingImageBounds({ width, height, bytes: encoded.length, purpose: input.purpose });
  if (boundsError) throw new Error(boundsError);
  return { bytes: encoded, width, height, format, bytesLength: encoded.length, sourceWidth: metadata.width ?? 0, sourceHeight: metadata.height ?? 0 };
}

function listingJpegQuality(metadata: Metadata, managed = false) {
  // At 90, resampling already-compressed photos just over the cap can increase storage.
  return managed && Math.max(metadata.width ?? 0, metadata.height ?? 0) > LISTING_PHOTO_DELIVERY_MAX_WIDTH ? 85 : 90;
}

function resizeManagedImage(image: Sharp, metadata: Metadata, purpose: "listing-upload" | "dealer-import" | undefined) {
  const rotated = (metadata.orientation ?? 1) >= 5 && (metadata.orientation ?? 1) <= 8;
  const width = (rotated ? metadata.height : metadata.width) ?? 0;
  const height = (rotated ? metadata.width : metadata.height) ?? 0;
  const longEdge = Math.max(width, height);
  const minimumScale = purpose === "dealer-import"
    ? Math.max(300 / width, 200 / height)
    : IMAGE_CONSTRAINTS.minShortEdge / Math.min(width, height);
  // Panoramas can exceed the delivery cap when necessary to retain the existing minimum.
  const limit = Math.max(LISTING_PHOTO_DELIVERY_MAX_WIDTH, Math.ceil(longEdge * minimumScale));
  return image.resize({ width: limit, height: limit, fit: "inside", withoutEnlargement: true });
}
