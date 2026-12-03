import { isStagingDeployment } from "@/lib/deployment/environment";
import { getFromEmail, getResendClient } from "@/lib/email/client";

import { isApprovedStagingTestEmail } from "@/lib/deployment/staging-access-policy";

// Recipients come from server policy, never a form or a site setting.
export async function sendStagingEmail(
  message: { to?: string | string[]; subject: string; text: string; html?: string; customerTemplate?: "dealer-billing" },
  accountOwner?: string,
  idempotencyKey?: string,
  capturedId?: string,
) {
  if (!isStagingDeployment()) throw new Error("Verified staging is required.");
  const intended = Array.isArray(message.to) ? message.to : message.to ? [message.to] : [];
  const approved = [...new Set(intended.map(address => address.trim().toLowerCase()))];
  let recipient: string | string[] | undefined = accountOwner;
  if (recipient === undefined && approved.length && approved.every(isApprovedStagingTestEmail)) {
    recipient = approved.length === 1 ? approved[0] : approved;
  }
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
    !(Array.isArray(recipient) ? recipient : [recipient]).every(address => /^[^\s@,;<>]+@[^\s@,;<>]+$/.test(address))
  )
    throw new Error("A single account email is required.");
  const result = await client.emails.send(
    {
      from: getFromEmail(),
      to: recipient,
      subject: message.customerTemplate === "dealer-billing" ? message.subject : "[iTrader staging] " + message.subject,
      text: message.text,
      html: message.html,
    },
    idempotencyKey ? { idempotencyKey } : undefined,
  );
  if (result.error || !result.data?.id)
    throw new Error("Staging email delivery could not be confirmed.");
  return { id: result.data.id };
}
