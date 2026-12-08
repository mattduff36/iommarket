import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { db } from "../lib/db";
import { recordAcceptance } from "../lib/policy/acceptance";
import { isStagingOnlyFeatureEnabled } from "../lib/deployment/environment";
import { datedRipplePackages } from "../lib/dealers/billing/ripple-offer-catalog";
import { grantLastDay } from "../lib/dealers/billing/grant-dates";
import { localBillingDay } from "../lib/dealers/billing/schedule";
import { rippleDayStart } from "../lib/payments/dated-onboarding-calendar";
import { defaults, settingsSchema } from "../lib/dealers/billing/types";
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

function assertLocalStaging(baseURL: string | undefined) {
  if (
    !baseURL ||
    !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname) ||
    !isStagingOnlyFeatureEnabled({ ...process.env, NODE_ENV: "development" })
  ) {
    throw new Error(
      "These tests require the local staging runtime and verified preview database and auth.",
    );
  }
}

async function loginAdmin(page: Page) {
  const email = process.env.E2E_ADMIN_EMAIL;
  const password = process.env.E2E_ADMIN_PASSWORD;
  if (!email || !password)
    throw new Error("Staging administrator test credentials are required.");
  await login(page, email, password, adminRoute);
  const region = page.getByRole("region", { name: "Dealer billing" });
  await expect(region).toBeVisible({ timeout: 30_000 });
  return region;
}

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

for (const kind of ["continuation", "prepared", "half", "month"] as const) {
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
    assertLocalStaging(baseURL);
    const dated = datedRipplePackages.find(product =>
      product.tier === "PRO" && !product.dealerSlug &&
      rippleDayStart(product.firstDay).getTime() > Date.now() + 7 * 86_400_000,
    );
    const legacy = kind === "half" || kind === "month";
    test.skip(!legacy && !dated, "A future general Ripple package is required for the invitation journey.");
    const admin = await loginAdmin(page);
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
      if (kind === "prepared") {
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
      const directory = admin.getByRole("region", { name: "Dealer directory" });
      const row = directory.getByRole("row").filter({ has: page.getByRole("link", { name: new RegExp(name) }) });
      const selectDealer = async () => {
        await page.reload();
        await admin.getByLabel("Search dealers").fill(name);
        await row.getByRole("button", { name: "Manage", exact: true }).click();
        return admin.getByRole("region", { name: "Selected dealer" });
      };
      const selected = await selectDealer();
      const setContact = async (email: string) => {
        await selected.getByRole("button", { name: "Edit billing email" }).click();
        await selected.getByRole("textbox", { name: "Billing email", exact: true }).fill(email);
        await selected.getByRole("button", { name: "Save", exact: true }).click();
        await expect(row).toContainText(email);
        await expect(selected.getByRole("button", { name: "Edit billing email" })).toBeVisible();
      };
      if (kind === "continuation") {
        const nextGrantEnd = rippleDayStart(dated!.firstDay);
        await selected.getByRole("button", { name: "Edit current free grant" }).click();
        await selected.getByLabel("Last day of free access").fill(grantLastDay(nextGrantEnd));
        await selected.getByRole("button", { name: "Save", exact: true }).click();
        await expect.poll(async () => (await db.subscription.findUniqueOrThrow({
          where: { id: grant.id },
        })).grantEndsAt?.toISOString()).toBe(nextGrantEnd.toISOString());
        await setContact(`billing-${dealerId}@example.com`);
        const [record] = await Promise.all([
          page.waitForEvent("popup"),
          row.getByRole("link", { name: new RegExp(name) }).click(),
        ]);
        try {
          await expect(record).toHaveURL(
            (url) =>
              url.pathname === "/admin/dealers" &&
              url.searchParams.get("id") === dealerId,
            { timeout: 90_000 },
          );
          await expect(
            record.getByText(name, { exact: true }).first(),
          ).toBeVisible({ timeout: 90_000 });
        } finally {
          await record.close();
        }
        await selectDealer();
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
      if (legacy) {
        // These contracts predate the Ripple picker. Resend a persisted offer through the admin UI.
        const terms = defaults.templates.find(item => item.id === kind)!;
        const createdAt = new Date();
        await db.dealerBillingOffer.create({ data: {
          dealerId, createdBy: actor.userId, mode: "signup", terms, contact: actor.email, status: "INVITED",
          expiresAt: new Date(createdAt.getTime() + 7 * 86_400_000),
          history: [{ at: createdAt.toISOString(), message: "Invitation prepared for " + actor.email + " (simulated)." }],
        } });
        await selectDealer();
        await selected.getByRole("button", { name: "Resend invitation" }).click();
      } else {
        await selectDealer();
        if (kind === "prepared") await setContact(actor.email);
        await selected.getByRole("radio", { name: /^Dealer Pro/ }).check();
        await selected.getByRole("radio", { name: "Set date", exact: true }).check();
        const collectionDay = localBillingDay(rippleDayStart(dated!.firstDay));
        await selected.getByRole("radio", { name: collectionDay, exact: true }).check();
        await selected.getByRole("button", { name: "Review invitation" }).click();
        const preview = selected.getByRole("region", { name: "Invitation preview" });
        await expect(preview).toContainText(`First monthly payment on ${collectionDay}`);
        await expect(preview).toContainText("£49.99");
        await preview.getByRole("button", { name: "Send invitation" }).click();
      }
      const invitation = admin.getByRole("link", {
        name: "Open invitation",
      });
      await expect(invitation).toBeVisible({ timeout: 30_000 });
      await row.getByRole("button", { name: /^Invitation progress for / }).click();
      await expect(directory.getByRole("region", { name: `Invitation history for ${name}` })).toContainText("Invitation prepared for");
      const offerTab = await buyer.newPage();
      if (kind === "prepared") {
        await expect(invitation).toHaveAttribute(
          "href",
          /^\/dealer\/onboarding\/claim\?token=/,
        );
        const href = await invitation.getAttribute("href");
        if (!href) throw new Error("Prepared account invitation unavailable.");
        await offerTab.goto(href);
        const consent = offerTab.getByRole("button", {
          name: /accept all|^accept$/i,
        });
        if (await consent.isVisible()) await consent.click();
        await offerTab.getByRole("button", { name: "Continue securely" }).click();
        await expect(
          offerTab.getByRole("heading", { name: `Activate ${name}` }),
        ).toBeVisible({ timeout: 60_000 });
        await offerTab.waitForFunction(() => {
          const checkbox = document.querySelector('[role="checkbox"]');
          return !!checkbox && Object.keys(checkbox).some(key => key.startsWith("__react"));
        });
        const chosen = actor.password + "-claimed";
        await offerTab.getByLabel(/^New password/).fill(chosen);
        await offerTab.getByLabel(/^Confirm new password/).fill(chosen);
        await offerTab.getByRole("checkbox", { name: /18 or over/ }).check();
        await offerTab
          .getByRole("checkbox", { name: /acknowledge and accept/ })
          .check();
        await offerTab
          .getByRole("button", { name: "Accept and activate account" })
          .click();
        await expect(offerTab).toHaveURL(
          (url) =>
            url.pathname === "/sign-in" &&
            url.searchParams.get("next") === dealerRoute,
          { timeout: 30_000 },
        );
        await offerTab.getByLabel(/^email/i).fill(actor.email);
        await offerTab.getByLabel(/^password/i).fill(chosen);
        await offerTab.getByRole("button", { name: /^sign in$/i }).click();
        await expect(offerTab).toHaveURL((url) => url.pathname === dealerRoute, {
          timeout: 30_000,
        });
      } else {
        await expect(invitation).toHaveAttribute("href", dealerRoute, {
          timeout: 30_000,
        });
        await login(offerTab, actor.email, actor.password, dealerRoute);
      }
      await expect(
        offerTab.getByRole("heading", { name: "Review your offer" }),
      ).toBeVisible({ timeout: 30_000 });
      const openPayment = async () => {
        const [payment] = await Promise.all([
          offerTab.waitForEvent("popup"),
          offerTab.getByRole("link", { name: "Continue to payment" }).click(),
        ]);
        await expect(payment).toHaveURL(url =>
          url.pathname === dealerRoute && url.searchParams.get("checkout") === "1",
          { timeout: 30_000 },
        );
        return payment;
      };
      if (kind === "continuation") {
        const home = offerTab.getByRole("navigation", { name: "Main" })
          .getByRole("link", { name: "Home", exact: true });
        await expect(home).toHaveAttribute("aria-disabled", "true");
        await home.focus();
        await offerTab.keyboard.press("Enter");
        await expect(offerTab.getByText("Finish setting up your membership", { exact: true }).first()).toBeVisible();
        await expect(offerTab).toHaveURL(url => url.pathname === dealerRoute);

        const abandoned = await openPayment();
        await abandoned.close();
        await offerTab.bringToFront();
        const fallback = offerTab.getByRole("link", { name: "Open payment in this tab" });
        await expect(fallback).toBeVisible();
        await fallback.click();
        await expect(offerTab.getByRole("region", { name: "Dealer card checkout" })).toBeVisible();
        await offerTab.getByRole("link", { name: "Return to offer" }).click();
        await expect(offerTab.getByRole("link", { name: "Continue to payment" })).toBeVisible();
        await offerTab.reload();
      }
      const dealer = await openPayment();
      await expect(offerTab).toHaveURL(url => url.pathname === dealerRoute && !url.searchParams.has("checkout"));
      const checkout = dealer.getByRole("region", { name: "Dealer card checkout" });
      await expect(checkout).toContainText(kind === "half" ? "£24.99" : "£0.01");
      await expect(checkout).toContainText("£49.99");
      await dealer.waitForFunction(() => {
        const radio = document.querySelector("input[name=card]");
        return radio && Object.keys(radio).some(key => key.startsWith("__reactProps"));
      });
      const confirm = dealer.getByRole("button", {
        name: kind === "half" ? "Pay £24.99 and subscribe" : "Confirm £0.01 card check",
      });
      if (kind === "continuation") {
        await dealer.getByRole("radio", { name: "Declined test card" }).check();
        await confirm.click();
        await expect(checkout.getByRole("alert")).toContainText(/declined/i);
        // Reload loses the original tab's in-memory reference to the payment window.
        await offerTab.reload();
        await offerTab.bringToFront();
        await expect(offerTab.getByRole("heading", { name: "Review your offer" })).toBeVisible();
        await dealer.bringToFront();
      }
      await dealer.getByRole("radio", { name: "Approved test card" }).check();
      await confirm.click();
      await expect(dealer).toHaveURL(url => url.pathname === "/dealer/dashboard", { timeout: 30_000 });
      await expect(dealer.getByRole("heading", { name: "Your billing is set up" })).toBeVisible();
      if (kind === "continuation") {
        await offerTab.bringToFront();
        await expect(offerTab).toHaveURL(url => url.pathname === "/dealer/dashboard", { timeout: 30_000 });
        await expect(offerTab.getByRole("heading", { name: "Your billing is set up" })).toBeVisible();
        await dealer.bringToFront();
      }
      await dealer.getByRole("link", { name: "Manage billing", exact: true }).click();
      await expect(dealer).toHaveURL(url => url.pathname === dealerRoute);
      await expect(dealer.getByRole("button", { name: "Cancel future billing" })).toBeVisible();
      await dealer.reload();
      await expect(dealer.getByRole("link", { name: "Continue to payment" })).toHaveCount(0);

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
        expect(preserved.grantEndsAt).toEqual(rippleDayStart(dated!.firstDay));
        expect(preserved.revokedAt).toBeNull();
      } else if (kind === "prepared") {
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
        expect(offer.firstDue).toEqual(rippleDayStart(dated!.firstDay));
        const stock = await db.listing.findUniqueOrThrow({
          where: { id: stockId! },
        });
        expect([stock.dealerId, stock.userId]).toEqual([
          dealerId,
          actor.userId,
        ]);
      } else if (kind === "month") {
        await expect(dealer.getByRole("heading", { name: "Billing arranged" })).toBeVisible();
        const offer = await db.dealerBillingOffer.findFirstOrThrow({ where: { dealerId } });
        const days = (offer.firstDue!.getTime() - offer.acceptedAt!.getTime()) / 86_400_000;
        expect(days).toBeGreaterThan(27);
        expect(days).toBeLessThan(32);
      } else {
        await expect(dealer.getByRole("heading", { name: "Payments active" })).toBeVisible();
        await page.reload();
        await admin.getByLabel("Search dealers").fill(name);
        await expect(directory.getByText("No matching dealers.")).toBeVisible();
        await expect(row).toHaveCount(0);
        const offer = await db.dealerBillingOffer.findFirstOrThrow({ where: { dealerId } });
        const charges = await db.subscriptionCharge.findMany({
          where: { subscriptionId: `billing-payment-${offer.id}` },
          orderBy: { eventTimestamp: "asc" },
          select: { amount: true },
        });
        expect(charges.map((charge) => charge.amount)).toEqual([2499]);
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

test("admin edits an offer template and reminder settings", async ({
  page,
  baseURL,
}, info) => {
  test.skip(
    info.project.name !== "desktop",
    "Exercise the staging settings once.",
  );
  test.setTimeout(150_000);
  assertLocalStaging(baseURL);
  const admin = await loginAdmin(page);
  const name = `E2E offer ${randomUUID()}`;
  const key = "dealer_billing_simulation_settings";
  const before = await db.siteSetting.findUnique({ where: { key } });
  const original = before ? settingsSchema.parse(before.value) : defaults;
  const testDays = original.paymentReminderDays === 9 ? 10 : 9;
  try {
    await admin.getByRole("tab", { name: "Offers" }).click();
    await admin
      .getByRole("button", { name: "Create template", exact: true })
      .click();
    const create = admin.getByRole("form", { name: "Create template" });
    await create.getByLabel("Offer name").fill(name);
    await create.getByRole("button", { name: "Save template" }).click();
    await admin
      .getByRole("button", { name: `Edit ${name}`, exact: true })
      .click();
    const edit = admin.getByRole("form", { name: "Edit template" });
    await edit.getByLabel("Free calendar months").fill("2");
    await edit.getByRole("button", { name: "Save template" }).click();
    await expect(admin.getByRole("row", { name: new RegExp(name) })).toContainText("2 calendar months free");
    await expect
      .poll(async () => {
        const saved = await db.siteSetting.findUniqueOrThrow({
          where: { key },
        });
        return settingsSchema
          .parse(saved.value)
          .templates.find((t) => t.name === name)?.freeMonths;
      })
      .toBe(2);
    await admin.getByRole("tab", { name: "Settings" }).click();
    const settings = admin.getByRole("form", { name: "Billing settings" });
    const timing = settings.getByLabel("First collection days before");
    await timing.fill(String(testDays));
    await expect(timing).toHaveValue(String(testDays));
    await settings.getByRole("button", { name: "Save settings" }).click();
    await expect
      .poll(async () => {
        const saved = await db.siteSetting.findUniqueOrThrow({
          where: { key },
        });
        return settingsSchema.parse(saved.value).paymentReminderDays;
      })
      .toBe(testDays);
    await page.reload();
    await admin.getByRole("tab", { name: "Settings" }).click();
    await expect(timing).toHaveValue(String(testDays));
    await admin.getByRole("tab", { name: "Offers" }).click();
    await admin
      .getByRole("button", { name: `Edit ${name}`, exact: true })
      .click();
    await expect(edit.getByLabel("Free calendar months")).toHaveValue("2");
  } finally {
    // Compare-and-swap the fixture's values. A concurrent admin edit must survive teardown.
    await db.$transaction(async (tx) => {
      const row = await tx.siteSetting.findUnique({ where: { key } });
      if (!row) return;
      const saved = settingsSchema.parse(row.value);
      const restored = {
        ...saved,
        templates: saved.templates.filter((t) => t.name !== name),
        paymentReminderDays:
          saved.paymentReminderDays === testDays
            ? original.paymentReminderDays
            : saved.paymentReminderDays,
      };
      const where = { key, updatedAt: row.updatedAt };
      const result =
        !before &&
        JSON.stringify(restored) ===
          JSON.stringify(settingsSchema.parse(defaults))
          ? await tx.siteSetting.deleteMany({ where })
          : await tx.siteSetting.updateMany({
              where,
              data: { value: restored },
            });
      if (result.count !== 1)
        throw new Error(
          "Settings changed during fixture cleanup. Inspect the E2E template before retrying.",
        );
    });
  }
});
