import { badgeVariants, type BadgeProps } from "@/components/ui/badge";

export const offerStatusVariant: Record<string, BadgeProps["variant"]> = {
  ON_HOLD: "warning",
  DRAFT: "info",
  INVITED: "trust",
  ARRANGED: "success",
  ACTIVE: "success",
  CANCELLED: "neutral",
  FAILED: "error",
  WITHDRAWN: "neutral",
};

const invitationStatusVariant: Record<string, BadgeProps["variant"]> = {
  "Account ready · billing invitation needed": "success",
  "Account ready · awaiting billing setup": "warning",
  "Account setup complete": "success",
  "Awaiting account claim": "info",
  "Account claim started": "info",
  "Finalising account": "info",
  "Awaiting dealer email verification": "warning",
  "Invitation revoked": "neutral",
  "Email send failed": "error",
  "Billing arranged": "success",
  "Payments active": "success",
  "Payment needs attention": "error",
  "Outreach on hold": "warning",
  "Draft offer": "info",
  Completed: "success",
  Sent: "info",
  Claiming: "info",
  Finalising: "info",
  Expired: "warning",
  "Send failed": "error",
};

export function invitationStatusClass(status: string) {
  if (status === "Awaiting Ripple confirmation") {
    return badgeVariants({ variant: null, className: "whitespace-nowrap border-violet-500/40 bg-violet-500/10 text-violet-400" });
  }
  return badgeVariants({ variant: invitationStatusVariant[status] ?? "neutral", className: "whitespace-nowrap" });
}
