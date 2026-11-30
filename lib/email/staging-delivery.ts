import { isStagingDeployment } from "@/lib/deployment/environment";
import { getFromEmail, getResendClient } from "@/lib/email/client";

// Recipients come from server policy, never a form or a site setting.
export async function sendStagingEmail(
  message: { subject: string; text: string; html?: string },
  accountOwner?: string,
  idempotencyKey?: string,
  capturedId?: string,
) {
  if (!isStagingDeployment()) throw new Error("Verified staging is required.");
  let recipient = accountOwner;
  if (recipient === undefined) {
    const { requireRole } = await import("@/lib/auth");
    const admin = await requireRole("ADMIN").catch(() => null);
    if (!admin || admin.deletedAt || !admin.email) {
      if (capturedId) return { id: capturedId };
      throw new Error("A signed-in admin is required for staging email delivery.");
    }
    recipient = admin.email.trim();
  }
  const client = getResendClient();
  if (!client) throw new Error("Staging email is not configured.");
  if (
    !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(recipient)
  )
    throw new Error("A single account email is required.");
  const result = await client.emails.send(
    {
      from: getFromEmail(),
      to: recipient,
      subject: "[iTrader staging] " + message.subject,
      text: message.text,
      html: message.html,
    },
    idempotencyKey ? { idempotencyKey } : undefined,
  );
  if (result.error || !result.data?.id)
    throw new Error("Staging email delivery could not be confirmed.");
  return { id: result.data.id };
}
