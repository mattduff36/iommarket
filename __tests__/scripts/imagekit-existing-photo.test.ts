import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { assessExistingPhoto, passesPhotoReview } from "../../scripts/imagekit/assess-existing-photo";

describe("existing managed photo review", () => {
  it("requires savings and both similarity gates", () => {
    expect(passesPhotoReview(1000, 900, 0.98, 0.97)).toBe(true);
    expect(passesPhotoReview(1000, 901, 1, 1)).toBe(false);
    expect(passesPhotoReview(1000, 800, 0.979, 1)).toBe(false);
    expect(passesPhotoReview(1000, 800, 1, 0.969)).toBe(false);
    for (const bad of [NaN, Infinity, -1, 1.01]) {
      expect(passesPhotoReview(1000, 800, bad, 1)).toBe(false);
    }
    expect(passesPhotoReview(1000, 0, 1, 1)).toBe(false);
  });

  it("leaves other namespaces, formats and small originals alone", async () => {
    for (const path of ["iommarket-migration/image/a.jpg", "iommarket-media/staging/listings/a/b/photo.jpg",
      "iommarket-media/production/quarantine/a/b/source.jpg", "iommarket-media/production/listings/a/b/photo.png"]) {
      expect(await assessExistingPhoto(Buffer.alloc(0), "/" + path)).toBeNull();
    }
    const small = await sharp({ create: { width: 1200, height: 800, channels: 3, background: "red" } }).jpeg().toBuffer();
    expect(await assessExistingPhoto(small, "/iommarket-media/production/listings/a/b/photo.jpg")).toBeNull();
  });

  it.each(["listings/a/b/photo.jpg", "imports/import/a/b.jpg"])("checks real encoded output for %s", async path => {
    const original = await sharp({ create: { width: 3200, height: 2400, channels: 3, background: "red" } }).jpeg().toBuffer();
    const result = await assessExistingPhoto(original, "/iommarket-media/production/" + path);
    expect(result?.gallery).toBeGreaterThan(0.99);
    expect(result?.full).toBeGreaterThan(0.99);
    expect(result?.approvedBytes).toBeInstanceOf(Buffer);
    expect(await sharp(result!.approvedBytes!).metadata()).toMatchObject({ width: 2400, height: 1800, format: "jpeg" });
  });
});
