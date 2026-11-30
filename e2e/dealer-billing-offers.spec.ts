import { expect, test, type Page } from "@playwright/test";
import { db } from "../lib/db";
import { recordAcceptance } from "../lib/policy/acceptance";
import { isStagingOnlyFeatureEnabled } from "../lib/deployment/environment";
import { isDisposableE2EEmail } from "../lib/ops/safety";
import { updateAuthUserEmail } from "../lib/dealers/onboarding/auth-admin";
import {
  cleanupDisposableAccountFixtures,
  createDisposableAccount,
  seedDisposableListing,
  type DisposableAccount,
} from "./fixtures/disposable-accounts";

const adminRoute = "/admin/dealer-onboarding";
const dealerRoute = "/dealer/billing-offer";

async function login(
  page: Page,
  email: string,
  password: string,
  destination: string,
) {
  await page.goto(`/sign-in?next=${encodeURIComponent(destination)}`);
  await page.waitForFunction(() => {
    const form = document.querySelector("form");
    return !!form && Object.keys(form).some((key) => key.startsWith("__react"));
  });
  const cookieConsent = page.getByRole("button", {
    name: /accept all|^accept$/i,
  });
  if (await cookieConsent.isVisible()) await cookieConsent.click();
  await page.getByLabel(/^email/i).fill(email);
  await page.getByLabel(/^password/i).fill(password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await expect(page).toHaveURL((url) => url.pathname === destination, {
    timeout: 60_000,
  });
}

for (const kind of ["continuation", "half", "month"] as const) {
  test(`dealer billing via the admin and dealer portals: ${kind}`, async ({
    browser,
    page,
    baseURL,
  }, info) => {
    test.skip(
      info.project.name !== "desktop",
      "Exercise the disposable fixture on desktop once.",
    );
    test.setTimeout(300_000);
    // A hosted preview only allows approved test identities. These fixtures use distinct generated identities.
    if (
      !baseURL ||
      !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname) ||
      !isStagingOnlyFeatureEnabled({ ...process.env, NODE_ENV: "development" })
    ) {
      throw new Error(
        "These tests require the local staging runtime and verified preview database and auth.",
      );
    }
    const adminEmail = process.env.E2E_ADMIN_EMAIL;
    const adminPassword = process.env.E2E_ADMIN_PASSWORD;
    if (!adminEmail || !adminPassword)
      throw new Error("Staging administrator test credentials are required.");
    await login(page, adminEmail, adminPassword, adminRoute);
    const admin = page.getByRole("region", { name: "Dealer billing" });
    await expect(admin).toBeVisible({ timeout: 30_000 });
    const buyer = await browser.newContext({
      baseURL,
      storageState: "e2e/.auth/storage-state.json",
    });
    let fixtureId: string | null = null;
    let preparedAccount: DisposableAccount | null = null;
    let stockId: string | null = null;
    try {
      const actor = await createDisposableAccount("dealer");
      if (!actor.dealerId || !isDisposableE2EEmail(actor.email))
        throw new Error("Expected a disposable dealer.");
      const dealerId = actor.dealerId;
      fixtureId = dealerId;
      const name = `Billing E2E ${dealerId}`;
      await db.dealerProfile.update({
        where: { id: dealerId },
        data: { name },
      });
      if (kind === "month") {
        preparedAccount = actor;
        const preparedEmail = actor.email.replace(
          "@example.com",
          "@itrader.im.preview",
        );
        await updateAuthUserEmail({
          authUserId: actor.authUserId,
          email: preparedEmail,
        });
        await db.user.update({
          where: { id: actor.userId },
          data: { email: preparedEmail },
        });
        const stock = await seedDisposableListing({
          userId: actor.userId,
          dealerId,
          status: "LIVE",
          title: name,
        });
        stockId = stock.id;
      } else {
        for (const acceptanceType of [
          "PRIVACY_NOTICE",
          "DEALER_BUNDLE",
        ] as const) {
          await recordAcceptance(db, {
            userId: actor.userId,
            acceptanceType,
            source: "ONBOARDING",
          });
        }
      }
      const grant = await db.subscription.findFirstOrThrow({
        where: { dealerId, source: "ADMIN_GRANT", paymentProvider: "ADMIN" },
      });
      if (kind !== "continuation") {
        await db.subscription.delete({ where: { id: grant.id, dealerId } });
      }
      if (kind === "continuation") {
        const review = await buyer.newPage();
        await login(review, actor.email, actor.password, dealerRoute);
        await review
          .getByRole("button", { name: "Review my continuation offer" })
          .click();
        await expect(
          review.getByRole("heading", { name: "Review your offer" }),
        ).toBeVisible({ timeout: 30_000 });
        await review.close();
        // Start the invitation review below from the dealer's signed-out state.
        await buyer.clearCookies({ name: /^sb-/ });
      }
      const selectDealer = async () => {
        await page.reload();
        await admin.getByLabel("Search dealers").fill(name);
        await admin.getByRole("button", { name, exact: true }).click();
        return admin.getByRole("region", { name: "Selected dealer" });
      };
      const selected = await selectDealer();
      await selected.getByLabel("Billing email").fill(actor.email);
      await selected.getByLabel("Offer template").selectOption(kind);
      await expect(selected.getByLabel("Offer timing")).toHaveValue(
        kind === "continuation" ? "grant" : "signup",
      );
      await selected
        .getByRole("button", { name: "Review simulated invitation" })
        .click();
      const preview = selected.getByRole("region", {
        name: "Invitation preview",
      });
      await expect(preview).toContainText(
        {
          half: "6 monthly payments of £24.99",
          month: "1 calendar month free",
          continuation: "Free access ends",
        }[kind],
      );
      await preview
        .getByRole("button", { name: "Issue simulated invitation" })
        .click();
      const invitation = admin.getByRole("link", {
        name: "Open simulated invitation",
      });
      const dealer = await buyer.newPage();
      if (kind === "month") {
        await expect(invitation).toHaveAttribute(
          "href",
          /^\/dealer\/onboarding\/claim\?token=/,
        );
        const href = await invitation.getAttribute("href");
        if (!href) throw new Error("Prepared account invitation unavailable.");
        await dealer.goto(href);
        const consent = dealer.getByRole("button", {
          name: /accept all|^accept$/i,
        });
        if (await consent.isVisible()) await consent.click();
        await dealer.getByRole("button", { name: "Continue securely" }).click();
        await expect(
          dealer.getByRole("heading", { name: `Activate ${name}` }),
        ).toBeVisible({ timeout: 60_000 });
        const chosen = actor.password + "-claimed";
        await dealer.getByLabel(/^New password/).fill(chosen);
        await dealer.getByLabel(/^Confirm new password/).fill(chosen);
        await dealer.getByRole("checkbox", { name: /18 or over/ }).check();
        await dealer
          .getByRole("checkbox", { name: /acknowledge and accept/ })
          .check();
        await dealer
          .getByRole("button", { name: "Accept and activate account" })
          .click();
        await expect(dealer).toHaveURL(
          (url) =>
            url.pathname === "/sign-in" &&
            url.searchParams.get("next") === dealerRoute,
          { timeout: 30_000 },
        );
        await dealer.getByLabel(/^email/i).fill(actor.email);
        await dealer.getByLabel(/^password/i).fill(chosen);
        await dealer.getByRole("button", { name: /^sign in$/i }).click();
        await expect(dealer).toHaveURL((url) => url.pathname === dealerRoute, {
          timeout: 30_000,
        });
      } else {
        await expect(invitation).toHaveAttribute("href", dealerRoute);
        await login(dealer, actor.email, actor.password, dealerRoute);
      }
      await expect(
        dealer.getByRole("heading", { name: "Review your offer" }),
      ).toBeVisible({ timeout: 30_000 });
      await dealer
        .getByRole("button", { name: "Arrange simulated billing" })
        .click();
      await expect(
        dealer.getByRole("button", { name: "Cancel future billing" }),
      ).toBeVisible({ timeout: 30_000 });
      await dealer.reload();
      await expect(
        dealer.getByRole("button", { name: "Arrange simulated billing" }),
      ).toHaveCount(0);

      if (kind === "continuation") {
        await expect(
          dealer.getByRole("heading", { name: "Billing arranged" }),
        ).toBeVisible({ timeout: 30_000 });
        await dealer
          .getByRole("button", { name: "Cancel future billing" })
          .click();
        await expect(
          dealer.getByRole("heading", { name: "Future billing cancelled" }),
        ).toBeVisible({ timeout: 30_000 });
        await selectDealer();
        await expect(
          selected.getByText("Cancelled", { exact: true }),
        ).toBeVisible({ timeout: 30_000 });
        const preserved = await db.subscription.findUniqueOrThrow({
          where: { id: grant.id },
        });
        expect(preserved.grantEndsAt).toEqual(grant.grantEndsAt);
        expect(preserved.revokedAt).toBeNull();
      } else if (kind === "month") {
        await expect(
          dealer.getByRole("heading", { name: "Billing arranged" }),
        ).toBeVisible({ timeout: 30_000 });
        const offer = await db.dealerBillingOffer.findFirstOrThrow({
          where: { dealerId },
        });
        const claim = await db.dealerOnboardingInvite.findUniqueOrThrow({
          where: { id: offer.claimId! },
        });
        expect(claim.status).toBe("COMPLETED");
        expect(claim.targetAuthUserId).toBe(actor.authUserId);
        expect(offer.paidCount).toBe(0);
        const period = offer.firstDue!.getTime() - offer.acceptedAt!.getTime();
        expect(period).toBeGreaterThan(27 * 86_400_000);
        expect(period).toBeLessThan(32 * 86_400_000);
        const stock = await db.listing.findUniqueOrThrow({
          where: { id: stockId! },
        });
        expect([stock.dealerId, stock.userId]).toEqual([
          dealerId,
          actor.userId,
        ]);
      } else {
        await expect(
          dealer.getByRole("heading", { name: "Payments active" }),
        ).toBeVisible({ timeout: 30_000 });
        await selectDealer();
        await expect(selected).toContainText("Successful collections 1", {
          timeout: 30_000,
        });
        await selected
          .getByRole("button", { name: "Simulate failed collection" })
          .click();
        await expect(
          selected.getByText("Payment needs attention", { exact: true }),
        ).toBeVisible({ timeout: 30_000 });
        await expect(selected).toContainText("Successful collections 1", {
          timeout: 30_000,
        });
        for (let count = 2; count <= 7; count++) {
          await selected
            .getByRole("button", { name: "Simulate successful collection" })
            .click();
          await expect(selected).toContainText(
            `Successful collections ${count}`,
            { timeout: 30_000 },
          );
        }
        const offer = await db.dealerBillingOffer.findFirstOrThrow({
          where: { dealerId },
        });
        const charges = await db.subscriptionCharge.findMany({
          where: { subscriptionId: `billing-payment-${offer.id}` },
          orderBy: { eventTimestamp: "asc" },
          select: { amount: true },
        });
        expect(charges.map((charge) => charge.amount)).toEqual([
          2499, 2499, 2499, 2499, 2499, 2499, 4999,
        ]);
      }
    } catch (error) {
      for (const tab of buyer.pages())
        console.log(
          "Dealer screen:",
          new URL(tab.url()).pathname,
          await tab
            .locator("h1, [role=alert]")
            .allTextContents()
            .catch(() => []),
        );
      throw error;
    } finally {
      await buyer.close().catch(() => undefined);
      if (preparedAccount) {
        const { dealerId, userId, authUserId, email } = preparedAccount;
        if (!dealerId || !isDisposableE2EEmail(email))
          throw new Error("Unrecognised prepared fixture.");
        const invites = {
          dealerId,
          userId,
          targetAuthUserId: authUserId,
          recipientEmailNorm: email,
        };
        await db.$transaction([
          db.dealerOnboardingInviteEvent.deleteMany({
            where: { invite: invites },
          }),
          db.dealerOnboardingInvite.deleteMany({ where: invites }),
          db.user.update({
            where: { id: userId, authUserId },
            data: { email },
          }),
        ]);
      }
      if (fixtureId) {
        // The shared cleanup refuses paid memberships. Only this fixture's simulator subscriptions qualify.
        await db.subscription.deleteMany({
          where: {
            dealerId: fixtureId,
            paymentProvider: "DEV",
            source: "PAYMENT",
            id: { startsWith: "billing-payment-" },
            dealer: { user: { email: { endsWith: "@example.com" } } },
          },
        });
      }
      await cleanupDisposableAccountFixtures();
    }
  });
}
