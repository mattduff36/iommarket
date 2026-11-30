import { isStagingDeployment } from "@/lib/deployment/environment";
import { getFromEmail, getResendClient } from "@/lib/email/client";

// Recipients come from server policy, never a form or a site setting.
export async function sendStagingEmail(
  message: { subject: string; text: string; html?: string },
  accountOwner?: string,
  idempotencyKey?: string,
) {
  if (!isStagingDeployment()) throw new Error("Verified staging is required.");
  const client = getResendClient();
  if (!client) throw new Error("Staging email is not configured.");
  if (
    accountOwner !== undefined &&
    !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(accountOwner)
  )
    throw new Error("A single account email is required.");
  const result = await client.emails.send(
    {
      from: getFromEmail(),
      to: accountOwner ?? ["admin@mpdee.co.uk", "d.p.marshall@hotmail.co.uk"],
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
