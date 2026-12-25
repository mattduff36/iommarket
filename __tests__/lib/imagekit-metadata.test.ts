import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { IMAGE_CONSTRAINTS } from "@/lib/images/constraints";
import { stripListingImageMetadata } from "@/lib/media/strip-metadata";

const image = () => sharp({ create: {
  width: 1200, height: 800, channels: 4, background: { r: 40, g: 80, b: 120, alpha: 0.5 },
} });

describe("ImageKit metadata and orientation", () => {
  it("caps managed storage only and reports the encoded size and original dimensions", async () => {
    const pixels = Buffer.alloc(3200 * 2400 * 3);
    for (let i = 0; i < pixels.length; i += 3) {
      const pixel = i / 3;
      pixels[i] = (pixel * 13 + Math.floor(pixel / 3200) * 17) % 256;
      pixels[i + 1] = (pixel * 7 + Math.floor(pixel / 3200) * 11) % 256;
      pixels[i + 2] = (pixel * 3 + Math.floor(pixel / 3200) * 23) % 256;
    }
    const bytes = await sharp(pixels, { raw: { width: 3200, height: 2400, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
    const result = await stripListingImageMetadata({ bytes, format: "jpg", optimizeForStorage: true });
    const metadata = await sharp(result.bytes).metadata();
    expect([result.sourceWidth, result.sourceHeight]).toEqual([3200, 2400]);
    expect([result.width, result.height, result.format]).toEqual([2400, 1800, "jpg"]);
    expect([metadata.width, metadata.height, metadata.format]).toEqual([2400, 1800, "jpeg"]);
    expect(result.bytesLength).toBe(result.bytes.length);
    expect(result.bytes.length).toBeLessThan(bytes.length);
    const legacy = await stripListingImageMetadata({ bytes, format: "jpg" });
    expect(result.bytesLength).toBeLessThan(legacy.bytesLength);
    expect([legacy.width, legacy.height]).toEqual([3200, 2400]);
  });

  it.each(["png", "webp"] as const)("resizes and preserves transparent %s pixels and metadata stripping", async (format) => {
    const bytes = await sharp({ create: {
      width: 3000, height: 2000, channels: 4, background: { r: 40, g: 80, b: 120, alpha: 0.5 },
    } }).toFormat(format).withMetadata().toBuffer();
    const result = await stripListingImageMetadata({ bytes, format, optimizeForStorage: true });
    const metadata = await sharp(result.bytes).metadata();
    const { data, info } = await sharp(result.bytes).raw().toBuffer({ resolveWithObject: true });
    expect([result.width, result.height, metadata.format]).toEqual([2400, 1600, format]);
    expect(metadata.hasAlpha).toBe(true);
    expect(data[info.channels - 1]).toBeGreaterThan(0);
    expect(data[info.channels - 1]).toBeLessThan(255);
    expect([metadata.exif, metadata.icc, metadata.xmp, metadata.iptc]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("rotates before measuring resized output and never upscales small images", async () => {
    const right = await sharp({ create: { width: 1600, height: 2000, channels: 3, background: "blue" } }).png().toBuffer();
    const bytes = await sharp({ create: { width: 3200, height: 2000, channels: 3, background: "red" } })
      .composite([{ input: right, left: 1600, top: 0 }])
      .jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const result = await stripListingImageMetadata({ bytes, format: "jpg", optimizeForStorage: true });
    expect([result.sourceWidth, result.sourceHeight]).toEqual([3200, 2000]);
    expect([result.width, result.height]).toEqual([1500, 2400]);
    expect((await sharp(result.bytes).metadata()).orientation).toBeUndefined();
    const top = await sharp(result.bytes).extract({ left: 750, top: 200, width: 1, height: 1 }).raw().toBuffer();
    const bottom = await sharp(result.bytes).extract({ left: 750, top: 2200, width: 1, height: 1 }).raw().toBuffer();
    expect(top[0]).toBeGreaterThan(top[2]);
    expect(bottom[2]).toBeGreaterThan(bottom[0]);
    const small = await image().jpeg().toBuffer();
    const unscaled = await stripListingImageMetadata({ bytes: small, format: "jpg", optimizeForStorage: true });
    expect([unscaled.width, unscaled.height]).toEqual([1200, 800]);
    const legacy = await stripListingImageMetadata({ bytes: small, format: "jpg" });
    expect(unscaled.bytes.equals(legacy.bytes)).toBe(true);
  });

  it.each([
    { width: 12000, height: 600, purpose: "listing-upload" as const, expected: [9600, 480] },
    { width: 8000, height: 250, purpose: "dealer-import" as const, expected: [6400, 200] },
    { width: 400, height: 8000, purpose: "dealer-import" as const, expected: [300, 6000] },
  ])("preserves the minimum edge for an extreme $purpose image", async ({ width, height, purpose, expected }) => {
    const bytes = await sharp({ create: { width, height, channels: 3, background: "white" } }).jpeg().toBuffer();
    const result = await stripListingImageMetadata({ bytes, format: "jpg", purpose, optimizeForStorage: true });
    expect([result.width, result.height]).toEqual(expected);
  });

  it("preserves an imported dealer thumbnail at its original size without relaxing customer uploads", async () => {
    const bytes = await sharp({ create: { width: 322, height: 230, channels: 3, background: "white" } }).jpeg().withMetadata().toBuffer();
    await expect(stripListingImageMetadata({ bytes, format: "jpg" })).rejects.toThrow("Images must be at least 800×480px.");
    const result = await stripListingImageMetadata({ bytes, format: "jpg", purpose: "dealer-import" });
    expect([result.width, result.height]).toEqual([322, 230]);
    const metadata = await sharp(result.bytes).metadata();
    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();
  });

  it.each([[299, 230], [322, 199]])("rejects dealer imports below their existing minimum: %i×%i", async (width, height) => {
    const bytes = await sharp({ create: { width, height, channels: 3, background: "white" } }).jpeg().toBuffer();
    await expect(stripListingImageMetadata({ bytes, format: "jpg", purpose: "dealer-import" })).rejects.toThrow();
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])("records output dimensions for EXIF orientation %i", async (orientation) => {
    const bytes = await image().jpeg().withMetadata({ orientation }).toBuffer();
    const result = await stripListingImageMetadata({ bytes, format: "jpg" });
    const metadata = await sharp(result.bytes).metadata();
    const expected = orientation >= 5 ? [800, 1200] : [1200, 800];
    expect([result.width, result.height]).toEqual(expected);
    expect([metadata.width, metadata.height]).toEqual(expected);
    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();
    expect(metadata.xmp).toBeUndefined();
    expect(result.bytesLength).toBe(result.bytes.length);
  });

  it.each(["png", "webp"] as const)("preserves transparency in %s while stripping metadata", async (format) => {
    const bytes = await image().toFormat(format).withMetadata().toBuffer();
    const result = await stripListingImageMetadata({ bytes, format });
    const metadata = await sharp(result.bytes).metadata();
    expect(metadata.format).toBe(format);
    expect(metadata.hasAlpha).toBe(true);
    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();
    expect([result.width, result.height]).toEqual([1200, 800]);
  });

  it("rejects mismatched actual and declared file formats", async () => {
    const bytes = await image().png().toBuffer();
    await expect(stripListingImageMetadata({ bytes, format: "jpg" })).rejects.toThrow(/do not match the stated format/);
  });

  it("does not decode vector input disguised as a raster", async () => {
    const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"/>');
    await expect(stripListingImageMetadata({ bytes, format: "png" })).rejects.toThrow(/do not match the stated format/);
  });

  it("rejects over-limit inputs before processing", async () => {
    await expect(stripListingImageMetadata({
      bytes: Buffer.alloc(IMAGE_CONSTRAINTS.maxFileSizeBytes + 1), format: "jpg",
    })).rejects.toThrow(/10MB/);
  });

  it("accepts a normal PNG and records its decoded dimensions", async () => {
    const bytes = await sharp({ create: { width: 1200, height: 800, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).png().toBuffer();
    const result = await stripListingImageMetadata({ bytes, format: "png" });
    expect([result.width, result.height, result.format]).toEqual([1200, 800, "png"]);
  });

  it("rejects a 385×294 PNG with the pixel minimum instead of a generic decoder failure", async () => {
    const bytes = await sharp({ create: { width: 385, height: 294, channels: 3, background: "white" } }).png().toBuffer();
    await expect(stripListingImageMetadata({ bytes, format: "png" })).rejects.toThrow("Images must be at least 800×480px.");
  });
});
