# Reviewing listing contact

The local branch is `codex/listing-phone-reveal`, based on staging commit `692f425`. Open the desktop and mobile screenshots in this folder to see the same contact card before and after reveal. The analytics screenshot uses the actual report component and query with the fictional browser cohort. Its one-day fixture range includes the test day so the result is visible immediately. The admin page uses the existing completed London days selector.

## Listing behaviour

A live, publicly accessible dealer advert offers Call when its existing dealer contact field contains a diallable number. A server action checks the advert, expiry, seller access, sample visibility and preview exclusions on each reveal. The initial control receives only whether Call is available. The first activation requests the number. The second activates a normal phone link. The public dealer profile continues to publish its contact details. Listing product structured data continues to identify the seller and link to the profile. Anyone eligible to view a public advert can request its published number.

The existing marketplace private listing flow offers messaging only. A private account phone number is never used for Call. The message form or sign-in prompt stays mounted when the disclosure is collapsed. The shared responsive card is sticky on desktop. There was no second mobile phone control to synchronise.

## First-party admin measurement

One visit is one ListingView row, reused for 24 hours from its creation for the same listing and listing-specific viewer hash. Signed-in users use their account identifier as HMAC input. Anonymous visitors use their address as HMAC input. The contact measurements store neither input. Shared addresses may combine people and a change of address or sign-in can start another visit.

- `phoneOffered` marks a measured visit where Call was available.
- `phoneRevealed` marks a successful server response resolving a diallable number.
- `diallerTapped` marks activation of the revealed phone link.
- `formOpened` marks opening Contact seller, including the signed-out prompt.
- `messageSubmitted` marks the existing enquiry action reporting successful delivery to its configured mail service.

Each flag counts once per visit. The reveal rate divides visits with both phone flags by visits with `phoneOffered`. A zero denominator displays a dash. A positive denominator with zero reveals displays 0%. Events match both listing and visit, recheck viewer identity and analytics consent, and belong to the original visit date. A dialler tap says nothing about whether a call connected. Submissions here count visits with a successful submission. Existing Google Analytics submission events and consented advertising events retain their separate definitions.

## Coverage and review

Apply migration `20261205130000_listing_contact_visits` before deploying the application. Historical rows keep a null seller kind and have no contact measurements. There is no backfill. Coverage begins with the first retained measured visit. Contact measurement requires analytics permission when the visit starts and when the interaction is recorded. Missing identity, missing hash secret, staging, preview, sample identities and exempt QA traffic are excluded. Existing all-listing visit counts remain separate.

The isolated browser fixture produced six eligible visits, two revealed numbers and one intercepted dialler tap. Its rate was 33.3%. Reload and repeat reveal counted once. A separate fixture crossed London midnight. The tests used a fictional number and mocked email delivery. The staging comparison used the existing signed-in listing page and its original expanded enquiry form.

To inspect the changes from the feature worktree, run `git diff 692f425..HEAD`. The screenshots are local review evidence. Staging and production release approval is still required.
