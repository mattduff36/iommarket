# Dated Dealer Pro checkout

Staging continues to use FlowPay. The dated checkout opens only on the verified iTrader production deployment and database when both Ripple checkout switches are enabled. Keep the dealer onboarding switch off during the staging review. Receiving and reconciling authentic events for existing arrangements must continue when new checkout is switched off.

## Before inviting a dealer

1. Apply the reviewed migration on the intended database before switching application versions. Verify the migration ledger and existing provider payment claims. Production needs its own approved migration and release.
2. In Ripple, verify the registered products show GBP, a 1p check, £49.99 monthly, and the correct fixed first collection date. The shared dates are 2 January and 3 March 2027. Motor Mall and Isle of Man Motorcycles each have a dedicated January link so that the three Van Mossel profiles can share a billing email. Each new account still needs a unique sign-in email. Confirm the owner and billing contact in iTrader.
3. Check the signed webhook and success, cancellation and failure return URLs point to production. Confirm with Ripple that payment links preserve the signed reference on setup, which identifier uniquely identifies each monthly collection, and what happens if the same hosted URL is reused with another email. If Ripple permits multiple subscriptions for one reference, agree a provider-side control or reconciliation procedure before launch.
4. With approval, test with one controlled payer before issuing customer invitations. Verify the exact signed 1p event links to the intended offer and signup ID, leaves paid months at zero and matches the expected first collection date. Verify the original tab updates and a portal cancellation produces the matching webhook before the first due date. Callback redirects alone cannot confirm billing. Check the first authorised monthly collection against Ripple and iTrader when it falls due.

## Operational recovery

When setup opens, iTrader records the launch once under the dealer lock. Closing checkout before receiving confirmation leaves the offer pending. Check the Ripple portal and webhook inbox for that link, reference and signup ID. Reconcile verified events first. Before allowing another launch, confirm with Ripple that no active or delayed arrangement can collect on the old attempt. Do not ask the dealer to enter their details again while the outcome is unknown.

For a cancellation request, cancel the matching signup in Ripple before the provider cutoff. Verify the cancellation event against the signup ID in iTrader. Send payment reminders from iTrader. For unmatched payments, duplicate signups, refunds, pauses and resumptions, review the webhook inbox and portal. Reconcile the exact payment and access period, including whether a refund reverses the 1p check or a monthly collection. Treat a provider acknowledgement and a browser redirect separately from fulfilment. Disabling new invitations does not cancel existing provider schedules.
