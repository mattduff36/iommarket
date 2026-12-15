import { isCronAuthorized } from "@/lib/ops/safety";
import { checkRippleConfirmations } from "@/lib/payments/ripple-confirmation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: Request) {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return Response.json({ error: "Not authorized" }, { status: 401 });
  }
  return Response.json({ data: await checkRippleConfirmations() });
}
