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

## Existing-photo run, 25 December 2026

The offline assessment in scripts/imagekit/assess-existing-photo.ts has no write access to ImageKit or the database. Deployment alone cannot change an existing photo. Run the operator-controlled maintenance separately after verification.

1. Check account usage and set a transfer ceiling below the existing allowance. Inventory private managed production JPEGs over 2,400 px only. Exclude migration media, other formats, quarantine, unexpected orientation or colour space and prior versions. Keep credentials, file lists and receipts outside Git.
2. Download originals with signed original delivery. Check identity, dimensions and byte count. Back up original bytes, database metadata and checksums on restricted NAS storage. Independently hash every member and test extraction. Stop on discrepancies.
3. Use the existing upload encoder. Require at least 10% byte reduction and mean luminance SSIM of 0.98 at a 1,600 px long edge and 0.97 at 2,400 px. This conservative automated comparison cannot guarantee perceptual equivalence, especially at higher zoom. Keep every rejected original unchanged.
4. Verify staging and the production release. Pilot a small set with stable identities, no pending cleanup or import work and matching references. Only the production operator may replace bytes. Never mutate shared production media from staging. Preserve privacy, file ID, path, logical version, ordering and focal points. Refresh only dimensions and byte counts on matching images, revisions and consumed intents in each database. Leave absent optional fields absent.
5. Compare stored bytes and provider metadata with the approved result, verify signed small and large renders and check the listing gallery. Retain the old version until these checks and database reconciliation pass. Retire only the isolated previous version created by this run. Stop on drift. Reconcile the full inventory, references and receipts.
6. If interrupted, reconcile provider state against the journal before retrying. Restore the prior version or the checksum-verified NAS original privately to the same identity, reconcile both databases from the snapshot and verify delivery. Review recovery material after 90 days. Do not retire it with pending restore requests or holds.
