const RIPPLE_PORTAL_HOST = "portal.startyourripple.co.uk";
const RIPPLE_DEMO_CLIENT_ID = "demo-gym";

export type RippleCheckoutMode = "LIVE" | "DEMO";

export function getRippleCheckoutMode(
  checkoutUrl: string | null | undefined
): RippleCheckoutMode {
  if (!checkoutUrl) return "LIVE";

  try {
    const url = new URL(checkoutUrl);
    const isDemoHost = url.hostname === RIPPLE_PORTAL_HOST;
    const isDemoPath = new RegExp(
      `^/(card|portal)/${RIPPLE_DEMO_CLIENT_ID}(?:/|$)`
    ).test(url.pathname);

    return isDemoHost && isDemoPath ? "DEMO" : "LIVE";
  } catch {
    return "LIVE";
  }
}

/** Only the provider's HTTPS payment pages need the merchant origin for prefill. */
export function rippleCheckoutReferrerPolicy(checkoutUrl: string): "strict-origin" | "no-referrer" {
  try {
    const url = new URL(checkoutUrl);
    if (url.origin === `https://${RIPPLE_PORTAL_HOST}` && !url.username && !url.password &&
      /^\/card\/[A-Za-z0-9_-]+\/pay\/[a-f0-9]{16,}$/i.test(url.pathname) && !isRippleDemoCheckoutUrl(checkoutUrl)) {
      return "strict-origin";
    }
  } catch { /* Relative simulator URLs do not need a referrer. */ }
  return "no-referrer";
}

export function isRippleDemoCheckoutUrl(
  checkoutUrl: string | null | undefined
): boolean {
  return getRippleCheckoutMode(checkoutUrl) === "DEMO";
}
