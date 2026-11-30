import { Prisma } from "@prisma/client";
import { checkPaid, event, OfferError } from "./commands";
import { history } from "./repository";
import { type BillingSettings } from "./types";

export async function updateOutreachHold(
  tx: Prisma.TransactionClient,
  dealerId: string,
  actor: string,
  form: FormData,
  settings: BillingSettings,
) {
  const offer = await tx.dealerBillingOffer.findFirst({
    where: { dealerId },
    orderBy: { createdAt: "desc" },
  });
  if ((offer?.id ?? "") !== String(form.get("offerId") ?? ""))
    throw new OfferError("The dealer record changed. Refresh and review it.");
  await checkPaid(tx, dealerId, new Date());
  if (form.get("op") === "resume") {
    if (offer?.status !== "ON_HOLD")
      throw new OfferError("This dealer is not on hold.");
    await tx.dealerBillingOffer.update({
      where: { id: offer.id },
      data: {
        status: "DRAFT",
        history: [
          ...history(offer.history),
          event(
            "Outreach resumed by admin. Review the draft before issuing an invitation.",
          ),
        ],
      },
    });
    return;
  }
  if (
    offer &&
    !["DRAFT", "CANCELLED", "WITHDRAWN", "ON_HOLD"].includes(offer.status)
  )
    throw new OfferError(
      "Withdraw the invitation or resolve the accepted arrangement before putting outreach on hold.",
    );
  const note = String(form.get("note") ?? "").trim();
  if (!note || note.length > 500)
    throw new OfferError("Enter a hold reason of up to 500 characters.");
  let changedEnd = "";
  const raw = form.get("grantEnd");
  if (raw) {
    const end = new Date(String(raw));
    const now = new Date();
    if (!Number.isFinite(end.getTime()) || end <= now)
      throw new OfferError("Choose a future grant end date.");
    const updated = await tx.subscription.updateMany({
      where: {
        dealerId,
        source: "ADMIN_GRANT",
        paymentProvider: "ADMIN",
        status: "ACTIVE",
        revokedAt: null,
        grantStartsAt: { lte: now },
        grantEndsAt: { gt: now },
      },
      data: { grantEndsAt: end, currentPeriodEnd: end },
    });
    if (updated.count !== 1)
      throw new OfferError(
        "A single active manual grant is required to change its end date.",
      );
    changedEnd = " Free access ends " + end.toISOString() + ".";
  }
  const log = event("Outreach on hold. " + note + changedEnd);
  if (offer)
    await tx.dealerBillingOffer.update({
      where: { id: offer.id },
      data: { status: "ON_HOLD", history: [...history(offer.history), log] },
    });
  else
    await tx.dealerBillingOffer.create({
      data: {
        dealerId,
        createdBy: actor,
        status: "ON_HOLD",
        contact: "",
        mode: "signup",
        terms: settings.templates.find(
          (t) => t.id === settings.defaultTemplate,
        )!,
        expiresAt: new Date(),
        history: [log],
      },
    });
}
