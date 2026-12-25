# iTrader ImageKit storage plan – 25 December 2026

## Scope and baseline

The initial inventory found 19,277 current files totalling 7,910,040,536 bytes. The review set has 4,042 images and four videos totalling 1,785,831,330 bytes. This is an upper bound until each object passes the checks below. Track current files separately from provider billing totals. Use existing NAS capacity. Keep private media, identifiers, credentials and detailed receipts out of Git.

## One-time recovery and cleanup

1. Match the October cutover map to original NAS bytes by SHA-256. Require original destination verification, unchanged private file ID, version, path, size and timestamps, and an exact migration path. Hold ambiguous cases and any object with unaccounted versions or metadata.
2. Exclude production and preview references by ID, path, legacy asset and public ID. Check listings including inactive stock, revisions, upload intents, cleanup queues, account and trade media, settings, queued dealer work and retained preview references. Keep the permanent migration exclusions in routine cleanup.
3. Write an access-restricted NAS recovery bundle with the manifest, checksums and original bytes. Verify every archived member and trial a restore outside the live library. Leave the October backup intact. Review the extra copy on 25 March 2027 after 90 days. Remove it only after confirming the original backup remains recoverable and there are no outstanding restores or retention holds.
4. After green tests and release checks, repeat reference and inventory checks. Remove one confirmed unused file by exact ID. Verify absence and continued delivery of retained media. Proceed in bounded batches, recording each response. Stop on drift, partial success, failed checks or unexpected references. Reconcile every retained migration ID and the byte delta.
5. If recovery is required, stop cleanup, verify the original hash and ensure the destination is vacant. Upload privately at the exact original path without overwrite or a random suffix. Verify original bytes, dimensions and signed delivery. Record the new provider ID and reconcile any affected references before reopening writes to that record.

## Preventing growth

Apply the existing 2,400 pixel delivery limit to the long edge during metadata stripping for new managed uploads and imports. Preserve aspect ratio, transparency, orientation and existing minimum dimensions. Never enlarge. Validate source dimensions separately and store actual encoded dimensions. Leave existing photos and inactive listing retention unchanged.

Use JPEG quality 85 for oversized managed JPEGs and keep 90 for smaller JPEGs. Compare encoded sizes against the previous uploader on real images, since resampling alone can increase bytes. Test both managed flows, run the project gates, verify staging and merge through the production PR. Verify the live gallery. Revert the code through staging if new uploads regress. Resizing cannot restore discarded pixels, so retain the source outside the app when required.

Review the existing storage warning weekly and compare file counts and bytes with the reconciled baseline. At 80% investigate growth by folder and retention state before considering further action. Never use age or an inactive listing alone as evidence of an orphan.
