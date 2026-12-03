import { NextResponse } from "next/server";
import { AuthenticationRequiredError } from "@/lib/auth";
import { requireAcceptedAuth } from "@/lib/policy/gate";
import { isLiveDealerOnboardingEnabled } from "@/lib/dealers/billing/ripple-links";
import { DatedCheckoutPending, startDatedCheckout } from "@/lib/dealers/billing/start-dated-checkout";
import { setHostedReturnContext } from "@/lib/payments/set-hosted-return-context";

export async function POST(request: Request) {
  if (!isLiveDealerOnboardingEnabled() && !process.env.RIPPLE_DEALER_ONBOARDING_PILOT_ID) return new Response(null, {status:404});
  const origin = "https://itrader.im";
  if (request.headers.get("origin") !== origin) return new Response(null, {status:403});
  const redirect = (path: string) => NextResponse.redirect(new URL(path, origin), {status:303, headers:{"Cache-Control":"no-store"}});
  try {
    const user = await requireAcceptedAuth();
    if (user.role !== "DEALER" || !user.dealerProfile || !isLiveDealerOnboardingEnabled(process.env, user.dealerProfile.id)) return new Response(null, {status:404});
    const form = await request.formData();
    const offerId = form.get("offerId"), confirmation = form.get("confirmation");
    if (typeof offerId !== "string" || !offerId || offerId.length > 100 ||
        typeof confirmation !== "string" || confirmation.length > 2048) return new Response(null, {status:400});
    const dealerId = user.dealerProfile.id;
    const checkout = await startDatedCheckout(dealerId, user.id, offerId, confirmation);
    if (!checkout) return redirect("/dealer/dashboard");
    await setHostedReturnContext({kind:"dealer_subscription", dealerId, offerId, userId:user.id, email:user.email.toLowerCase(), productCode:checkout.code, merchantReference:checkout.reference, issuedAt:Date.now()});
    return redirect(checkout.url);
  } catch (error) {
    if (error instanceof DatedCheckoutPending) return redirect("/dealer/billing-offer?issue=pending");
    if (error instanceof AuthenticationRequiredError) return redirect("/sign-in?next=%2Fdealer%2Fbilling-offer");
    return redirect("/dealer/billing-offer?issue=checkout");
  }
}
