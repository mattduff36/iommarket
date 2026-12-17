# Dealer onboarding emails

The Notices tab is a read-only forecast. Staging displays projected dates from the preview database, including copies of production offers. Production campaigns are read-only on staging. No notice is dispatched by opening a preview.

## Invitations

Admin issue or resend creates a delivery event in the offer history. The request processes that job immediately under the dealer lock. Only the latest queued job for the open offer can run. A queue entry contains no raw invitation token. An interrupted job stays visible and requires an explicit admin retry after the one-minute guard. There is no scheduled replay. Check the provider or owner's inbox before retrying an unknown outcome. A retry is a new intentional send with its own provider idempotency key.

Provider acceptance does not prove delivery. Check delivery uses the stored receipt on live offers. Older offers without a receipt remain untracked. An owner change or withdrawal revokes the old claim. An ordinary retry for the same recipient preserves the original path if delivery fails. Account-only activation and subscription invitations are separate workflows.

## Scheduling

The following optional server values are UTC timestamps in ISO format ending in Z. Missing or invalid values disable that notice stream. Do not configure them until a recipient and date preview has been approved. Set a future start time to exclude old milestones. No migration, bulk send or automatic catch-up is required.

| Setting | Purpose |
| --- | --- |
| DEALER_NOTICE_EXTENSION_FROM | Notify an invited dealer when a dated grant extension changes their payment date |
| DEALER_NOTICE_GRANT_FROM | Grant end reminders at 14, 7 and 1 days |
| DEALER_NOTICE_GRACE_FROM | Grace start, 7 and 2 days remaining where applicable, and end |
| DEALER_NOTICE_SIGNUP_FROM | Switch the existing signup reminder to a follow-up based on the first payment date, or elapsed time for rolling offers |

The initial signup reminder remains on its existing schedule until the new signup stream starts. The existing signup setting still governs signup reminders. The first-payment reminder remains independent, under the existing payment setting. Membership confirmation and verified subscription changes retain their separate opt-in. No switch is changed by deployment.

The reminder cron rechecks eligibility under lock. Only milestones in the current 24-hour window and on or after the configured start qualify. Grant changes take precedence over grace, grant and signup reminders in that order. A stored receipt and stable provider key protect against repeated runs. Test with captured mail before enabling any new stream.
