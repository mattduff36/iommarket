import { getResendClient, getFromEmail, isSyntheticEmailRecipient } from "@/lib/email/client";

export class MailRejected extends Error {}

export async function sendStrictResendEmail(input: {
  to: string;
  accountSecurity?: boolean;
  idempotencyKey?: string;
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
  from?: string;
  replyTo?: string;
}): Promise<{ id: string }> {
  const { captureStagingTestEffect } = await import("@/lib/deployment/staging-test-effects");
  const captured = await captureStagingTestEffect({
    kind: "EMAIL",
    payload: {
      to: input.to,
      subject: input.subject,
      text: input.accountSecurity ? undefined : input.text,
      html: input.accountSecurity ? undefined : input.html,
      headers: input.headers,
      from: input.from,
      replyTo: input.replyTo,
    },
  });
  if (captured) {
    const {isStagingDeployment} = await import("@/lib/deployment/environment");
    if (!isStagingDeployment()) return {id:captured.id};
    const {sendStagingEmail} = await import("@/lib/email/staging-delivery");
    const owner = input.accountSecurity ? input.to.trim() : undefined;
    if (owner !== undefined && (!owner || isSyntheticEmailRecipient(owner))) throw new Error("A deliverable account email is required.");
    return await sendStagingEmail(input, owner, input.idempotencyKey, captured.id);
  }

  if (isSyntheticEmailRecipient(input.to)) throw new Error("Email delivery is disabled for synthetic development identities.");
  const { assertExternalEffectAllowed } = await import("@/lib/database-sync/effects");
  await assertExternalEffectAllowed({ emails: [input.to] });
  const resend = getResendClient();
  if (!resend) {
    throw new MailRejected("Email delivery is not configured.");
  }
  const payload = {
    from: input.from?.trim() || getFromEmail(),
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html,
    headers: input.headers,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
  };
  const result = input.idempotencyKey ? await resend.emails.send(payload,{idempotencyKey:input.idempotencyKey}) : await resend.emails.send(payload);
  if (result.error?.statusCode && result.error.statusCode >= 400 && result.error.statusCode < 500)
    throw new MailRejected(result.error.message);
  if (result.error || !result.data?.id) {
    throw new Error(result.error?.message ?? "Email delivery failed.");
  }
  return { id: result.data.id };
}
