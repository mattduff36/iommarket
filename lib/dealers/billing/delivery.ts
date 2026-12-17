import { resolveOnboardingOrigin } from "@/lib/dealers/onboarding/deployment-origin";
import { isStagingDeployment } from "@/lib/deployment/environment";
import { sendStagingEmail } from "@/lib/email/staging-delivery";
import { sendStrictResendEmail } from "@/lib/email/send-strict";
import { isLiveDealerOnboardingEnabled } from "./ripple-links";

export function billingEmailUrl(path: string) {
  if (!path.startsWith("/") || path.startsWith("//"))
    throw new Error("Invalid dealer invitation URL.");
  const origin = resolveOnboardingOrigin().origin;
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new Error("Invalid dealer invitation URL.");
  return url.href;
}

export async function deliverBillingEmail(
  to: string,
  mail: { subject: string; text: string; html?: string },
  idempotencyKey?: string,
  dealerId?: string,
) {
  if (isLiveDealerOnboardingEnabled(process.env, dealerId)) {
    return await sendStrictResendEmail({
      ...mail,
      to,
      accountSecurity: true,
      idempotencyKey,
    });
  } else if (isStagingDeployment()) {
    return await sendStagingEmail(
      { ...mail, to, customerTemplate: "dealer-billing" },
      undefined,
      idempotencyKey,
    );
  } else {
    throw new Error("Dealer billing email delivery is unavailable.");
  }
}
