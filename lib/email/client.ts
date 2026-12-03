import { Resend } from "resend";
import { randomUUID } from "node:crypto";

export function getResendClient(): Resend | null {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    return null;
  }
  return new Resend(apiKey);
}

export function getFromEmail(): string {
  return process.env.RESEND_FROM_EMAIL?.trim() || "iTrader <no-reply@itrader.im>";
}

/** Reserved synthetic identities must never be passed to an email provider. */
export function isSyntheticEmailRecipient(email: string): boolean {
  const address = email.trim().toLowerCase();
  const domain = address.slice(address.lastIndexOf("@") + 1);
  return domain === "example.com" || domain === "invalid" || domain.endsWith(".invalid");
}

export function parseEmailRecipients(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((email) => email.trim())
    .filter((email) => email.length > 0);
}

export function getModerationInbox(): string[] {
  return parseEmailRecipients(
    process.env.RESEND_MODERATION_TO_EMAIL ?? process.env.RESEND_REPORTS_TO_EMAIL,
  );
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function sendResendEmail(input: {
  to: string | string[];
  accountSecurity?: boolean;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  idempotencyKey?: string;
}): Promise<void> {
  const { captureStagingTestEffect } = await import("@/lib/deployment/staging-test-effects");
  const captured = await captureStagingTestEffect({
    kind: "EMAIL",
    payload: {
      to: input.to,
      subject: input.subject,
      text: input.accountSecurity ? undefined : input.text,
      html: input.accountSecurity ? undefined : input.html,
      replyTo: input.replyTo,
      idempotencyKey: input.idempotencyKey,
    },
  });
  if (captured) {
    const {isStagingDeployment} = await import("@/lib/deployment/environment");
    if (!isStagingDeployment()) return;
    const {sendStagingEmail} = await import("@/lib/email/staging-delivery");
    const owner = input.accountSecurity ? (typeof input.to === "string" ? input.to : "").trim() : undefined;
    if (owner !== undefined && (!owner || isSyntheticEmailRecipient(owner))) throw new Error("A deliverable account email is required.");
    await sendStagingEmail(input, owner, input.idempotencyKey, captured.id);
    return;
  }

  const resend = getResendClient();
  if (!resend) return;
  const recipients = (Array.isArray(input.to) ? input.to : [input.to])
    .map((email) => email.trim())
    .filter((email) => email.length > 0 && !isSyntheticEmailRecipient(email));
  if (recipients.length === 0) return;
  const { assertExternalEffectAllowed } = await import("@/lib/database-sync/effects");
  await assertExternalEffectAllowed({ emails: recipients });

  const message = {
    from: getFromEmail(),
    to: recipients,
    subject: input.subject,
    text: input.text,
    html: input.html,
    replyTo: input.replyTo,
  };
  // A lost response does not prove delivery failed. Reuse one key and payload
  // so the provider cannot send a duplicate during this bounded retry.
  const options = { idempotencyKey: input.idempotencyKey?.trim() || randomUUID() };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await resend.emails.send(message, options);
    if (!result.error) return;
    const transportFailure = result.error.name === "application_error" &&
      result.error.statusCode === null;
    if (attempt === 1) throw new Error(result.error.message);
    let delayMs = 250;
    if (result.error.name === "rate_limit_exceeded") {
      // Resend reports its per-second burst limit separately from daily and monthly quotas.
      const retryAfter = result.headers?.["retry-after"]?.trim();
      const wait = !retryAfter ? 1_000 : /^\d+(?:\.\d+)?$/.test(retryAfter)
        ? Number(retryAfter) * 1_000 : Date.parse(retryAfter) - Date.now();
      if (!Number.isFinite(wait) || wait > 2_000) throw new Error(result.error.message);
      delayMs = Math.max(1_000, wait);
    } else if (!transportFailure) {
      throw new Error(result.error.message);
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}
