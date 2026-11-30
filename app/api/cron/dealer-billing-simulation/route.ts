import { isStagingDeployment } from "@/lib/deployment/environment";
import { processBillingSchedule } from "@/lib/dealers/billing/run-due";
import { isCronAuthorized } from "@/lib/ops/safety";

export async function POST(request: Request) {
  if (!isStagingDeployment()) return new Response(null, { status: 404 });
  if (
    !isCronAuthorized(
      request.headers.get("authorization"),
      process.env.CRON_SECRET,
    )
  ) {
    return new Response(null, { status: 401 });
  }
  return Response.json(await processBillingSchedule());
}
