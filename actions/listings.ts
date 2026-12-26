"use server";
import { createHash } from "node:crypto";
import { hasPublicListingSellerAccess } from "@/lib/listings/dealer-visibility";
import { markContactEvent } from "@/lib/analytics/contact-visit";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { STOCK_REVIEW_HELD_ERROR } from "@/lib/dealer-stock-sync/draft-handoff";
import { acceptedAuthHttpStatus, requireAcceptedAuth } from "@/lib/policy/gate";
import { getDealerListingCap } from "@/lib/config/dealer-tiers";
import {
  hasDealerAccountAccess,
  hasMismatchedDealerListing,
  getCurrentDealerEntitlement,
  hasOperationalDealerAccess,
  listingDealerMatchesActor,
} from "@/lib/dealers/entitlement";
import {
  detachListingDealerIdIfNeeded,
  effectiveListingDealerId,
  runWithDealerDetach,
} from "@/lib/listings/submit-dealer-access";
import { resolveDealerMailRecipients } from "@/lib/dealers/correspondence-routing";
import { checkRateLimit, makeRateLimitKey } from "@/lib/rate-limit";
import {
  rateLimitActionError,
  rateLimitRecoveryMessage,
  type RateLimitResult,
} from "@/lib/rate-limit-result";
import {
  createListingSchema,
  updateListingSchema,
  reportListingSchema,
  contactSellerSchema,
  submitListingForReviewSchema,
  withdrawListingSubmissionSchema,
  type CreateListingInput,
  type ContactSellerInput,
  type ReportListingInput,
} from "@/lib/validations/listing";
import {
  sendContactConfirmationEmail,
  sendReportNotificationEmail,
  sendSellerContactEmail,
} from "@/lib/email/resend";
import {
  captureBusinessEvent,
  captureException,
  reportHandledException,
} from "@/lib/monitoring";
import { transitionListingStatus } from "@/lib/listings/status-events";
import {
  isListingConflictError,
  ListingLifecycleConflictError,
  ListingLifecycleError,
} from "@/lib/listings/errors";
import { captureWithoutMasking } from "@/lib/forms/public-error";
import { journeyUnknownResult } from "@/lib/forms/journey-public-error";
import { lifecyclePublicMessage } from "@/lib/listings/lifecycle-public-error";
import { dispatchListingNotifications } from "@/lib/email/listing-notifications";
import { canSkipListingPayment } from "@/lib/listings/payment-skip";
import {
  ADMIN_OWNED_LISTING_ERROR,
  isAdminSellerBlocked,
} from "@/lib/listings/seller-access";
import {
  getOpenRevision,
  getOrCreateDraftRevision,
  submitRevision,
  updateDraftRevision,
} from "@/lib/listings/revisions";
import {
  isInPlaceEditable,
  isListingPubliclyVisible,
  usesPendingRevision,
} from "@/lib/listings/visibility";
import { isPreviewPackListing } from "@/lib/preview-packs/frontend-visibility";
import {
  type ListingPhotoMutationItem,
  type SyncListingImagesInput,
} from "@/lib/listings/photo-mutation";
import {
  runSaveListingImagesAction,
  runSyncListingImagesAction,
} from "@/lib/listings/sync-images-action";
import { claimFreeListingSlot } from "@/lib/config/marketplace";
import { validateVehicleCatalogueSubmission } from "@/lib/vehicle-catalogue/listing-validation";
import {
  LISTING_SAVE_UNKNOWN,
  LISTING_SUBMIT_UNKNOWN,
  LISTING_UNAVAILABLE,
  listingDomainResult,
  listingUnknownResult,
  requireListingActor,
} from "@/lib/listings/save-public-error";

const LISTING_LIFECYCLE_RATE_LIMIT = {
  windowMs: 10 * 60_000,
  maxRequests: 6,
} as const;
const USER_LIFECYCLE_RATE_LIMIT = {
  windowMs: 10 * 60_000,
  maxRequests: 12,
} as const;
const LISTING_LIFECYCLE_RATE_LIMIT_ERROR =
  "Too many listing status changes. Please wait a few minutes and try again.";

async function canChangeListingLifecycle(userId: string, listingId: string): Promise<RateLimitResult> {
  const userCheck = await checkRateLimit(
    makeRateLimitKey("listing-lifecycle-user", userId),
    { ...USER_LIFECYCLE_RATE_LIMIT, policy: "listing-lifecycle-user" },
  );
  if (!userCheck.allowed) return userCheck;

  return checkRateLimit(
    makeRateLimitKey("listing-lifecycle", `${userId}:${listingId}`),
    { ...LISTING_LIFECYCLE_RATE_LIMIT, policy: "listing-lifecycle" },
  );
}

function listingLifecycleRateError(result: RateLimitResult): string | null {
  return rateLimitRecoveryMessage(result, LISTING_LIFECYCLE_RATE_LIMIT_ERROR);
}

function expectedListingActionError(
  error: unknown,
  conflictMessage: string,
): { error: string; conflict?: true; data?: undefined } | null {
  return listingDomainResult(error, conflictMessage);
}

/** Withdraw stays outside the listing-save contract. Known lifecycle copy is allowlisted. */
function withdrawListingDomainError(
  error: unknown,
  conflictMessage: string,
): { error: string; conflict?: true } | null {
  if (isListingConflictError(error)) {
    return { error: conflictMessage, conflict: true };
  }
  const known = lifecyclePublicMessage(error);
  if (known) return { error: known };
  return null;
}

async function guardListingWrite<T>(
  context: { action: string; route: string },
  conflictMessage: string,
  message: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const expected = listingDomainResult(error, conflictMessage);
    if (expected) return expected as T;
    return listingUnknownResult(error, context, message) as Promise<T>;
  }
}

// ---------------------------------------------------------------------------
// Create Listing
// ---------------------------------------------------------------------------

type DraftCreateInput = CreateListingInput & { attemptId?: string };

// Use the existing primary key to arbitrate concurrent requests in the same transaction.
function draftAttemptKey(owner: string, attempt: string) {
  if (typeof attempt !== "string" || !/^(?:c[a-z0-9]{20,40}|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.test(attempt)) return null;
  return "c" + createHash("sha256").update(JSON.stringify(["listing-create", owner, attempt])).digest("hex").slice(0, 24);
}

export async function findListingAttempt(attempt: string) {
  const actor = await requireListingActor({ action: "createListing", route: "/sell/private", fallbackMessage: LISTING_SAVE_UNKNOWN });
  if ("body" in actor || isAdminSellerBlocked(actor.user.role)) return null;
  const id = draftAttemptKey(actor.user.id, attempt);
  if (!id) return null;
  const row = await db.listing.findUnique({ where: { id }, select: { id: true, userId: true, status: true, photoRevision: true } });
  return row?.userId === actor.user.id && row.status === "DRAFT" ? { id: row.id, photoRevision: row.photoRevision } : null;
}

export async function createListing(input: DraftCreateInput) {
  return guardListingWrite(
    { action: "createListing", route: "/sell/private" },
    "This listing changed in another session. Review the latest version before saving again.",
    LISTING_SAVE_UNKNOWN,
    () => createListingBody(input),
  );
}

async function createListingBody(input: DraftCreateInput) {
  const actor = await requireListingActor({
    action: "createListing",
    route: "/sell/private",
    fallbackMessage: LISTING_SAVE_UNKNOWN,
  });
  if ("body" in actor) return actor.body;
  const user = actor.user;
  if (isAdminSellerBlocked(user.role)) {
    return { error: ADMIN_OWNED_LISTING_ERROR };
  }

  const parsed = createListingSchema.safeParse(input);
  const attemptKey = input?.attemptId === undefined ? undefined : draftAttemptKey(user.id, input.attemptId);
  if (attemptKey === null) return { error: "Invalid draft reference. Reload the form." };
  if (!parsed.success) {
    return { error: parsed.error.flatten().fieldErrors };
  }

  const { flow } = parsed.data;
  if (flow === "dealer" && user.role === "USER") {
    return { error: "A dealer account is required to post dealer listings." };
  }
  if (flow === "private" && user.role === "DEALER") {
    return { error: "Dealer accounts must use the dealer listing flow." };
  }

  if (flow === "dealer") {
    if (!hasDealerAccountAccess(user)) {
      return { error: "A dealer profile is required to post listings." };
    }
    if (!(await hasOperationalDealerAccess(user))) {
      return { error: "Active dealer access is required to post listings." };
    }

    const entitlement = await getCurrentDealerEntitlement(user);
    const listingTier = entitlement?.tier;
    if (!listingTier) {
      return { error: "Active dealer access is required to post listings." };
    }
    const listingCap = getDealerListingCap(listingTier);
    const activeListingCount = await db.listing.count({
      where: {
        dealerId: user.dealerProfile.id,
        status: {
          in: ["DRAFT", "PENDING", "APPROVED", "LIVE"],
        },
      },
    });
    if (activeListingCount >= listingCap) {
      return {
        error: `Your ${listingTier === "PRO" ? "Pro" : "Starter"} plan allows up to ${listingCap} active listings. Upgrade to list more vehicles.`,
      };
    }
  }

  const createRateError = rateLimitActionError(
    await checkRateLimit(`create-listing:${user.id}`, {
      windowMs: 60_000,
      maxRequests: 5,
      policy: "create-listing",
    }),
    "Too many requests. Please try again shortly.",
  );
  if (createRateError) return { error: createRateError };

  const {
    attributes,
    trustDeclarationAccepted,
    vehicleCatalogueSelection,
    flow: listingFlow,
    ...data
  } = parsed.data;
  const [category, region] = await Promise.all([
    db.category.findUnique({
      where: { id: data.categoryId, active: true },
      select: {
        slug: true,
        attributeDefinitions: {
          select: {
            id: true,
            slug: true,
            name: true,
            dataType: true,
            required: true,
            options: true,
          },
        },
      },
    }),
    db.region.findUnique({
      where: { id: data.regionId, active: true },
      select: { id: true },
    }),
  ]);
  if (!category) {
    return { error: { categoryId: ["Invalid or inactive category."] } };
  }

  if (!region) {
    return { error: { regionId: ["Invalid or inactive region."] } };
  }

  const { validateListingAttributesWithServerPolicy } = await import(
    "@/lib/listings/listing-ns-policy"
  );
  const attributeValidation = validateListingAttributesWithServerPolicy({
    categorySlug: category.slug,
    definitions: category.attributeDefinitions,
    attributes,
  });
  if (attributeValidation.configurationError) {
    return { error: attributeValidation.configurationError };
  }
  if (Object.keys(attributeValidation.fieldErrors).length > 0) {
    return { error: attributeValidation.fieldErrors };
  }
  const catalogueErrors = await validateVehicleCatalogueSubmission({
    definitions: category.attributeDefinitions,
    attributes: attributeValidation.sanitizedAttributes,
    selection: vehicleCatalogueSelection,
  });
  if (Object.keys(catalogueErrors).length > 0) {
    return { error: catalogueErrors };
  }

  try {
    const listing = await db.$transaction(async (tx) => {
      const created = await tx.listing.create({
        data: {
          ...data,
          ...(attemptKey ? { id: attemptKey } : {}),
          userId: user.id,
          dealerId:
            listingFlow === "dealer" && hasDealerAccountAccess(user)
              ? user.dealerProfile.id
              : null,
          status: "DRAFT",
          trustDeclarationAccepted,
          trustDeclarationAcceptedAt: trustDeclarationAccepted ? new Date() : null,
          attributeValues: {
            create: attributeValidation.sanitizedAttributes.map((attr) => ({
              attributeDefinitionId: attr.attributeDefinitionId,
              value: attr.value,
            })),
          },
        },
      });

      await tx.listingStatusEvent.create({
        data: {
          listingId: created.id,
          toStatus: "DRAFT",
          changedByUserId: user.id,
          source: "USER",
          notes: "Listing created",
        },
      });

      return created;
    });

    revalidatePath("/");
    return { data: listing };
  } catch (err) {
    if (attemptKey && err && typeof err === "object" && "code" in err && err.code === "P2002") {
      const saved = await db.listing.findUnique({ where: { id: attemptKey }, select: { userId: true } });
      if (saved?.userId === user.id) {
        return { error: "Check your existing listing before continuing.", code: "unknown" as const, retryable: false };
      }
    }
    const expected = expectedListingActionError(
      err,
      "This listing changed in another session. Review the latest version before saving again.",
    );
    if (expected) return expected;
    return listingUnknownResult(err, {
      action: "createListing",
      route: "/sell/private",
      userId: user.id,
      userEmail: user.email,
    }, LISTING_SAVE_UNKNOWN);
  }
}

// ---------------------------------------------------------------------------
// Update Listing
// ---------------------------------------------------------------------------

export async function updateListing(input: unknown) {
  return guardListingWrite(
    { action: "updateListing", route: "/sell" },
    "This listing changed in another session. Review the latest version before saving again.",
    LISTING_SAVE_UNKNOWN,
    () => updateListingBody(input),
  );
}

async function updateListingBody(input: unknown) {
  const actor = await requireListingActor({
    action: "updateListing",
    route: "/sell",
    fallbackMessage: LISTING_SAVE_UNKNOWN,
  });
  if ("body" in actor) return actor.body;
  const user = actor.user;

  const parsed = updateListingSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.flatten().fieldErrors };
  }

  const { id, attributes, vehicleCatalogueSelection, ...data } = parsed.data;

  const existing = await db.listing.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      categoryId: true,
      status: true,
      trustDeclarationAcceptedAt: true,
      stockReviewHeld: true,
      ownerArchivedAt: true,
      lifecycleRevision: true,
    },
  });
  if (!existing || existing.ownerArchivedAt || existing.userId !== user.id) {
    return { error: LISTING_UNAVAILABLE };
  }
  if (existing.stockReviewHeld) return { error: STOCK_REVIEW_HELD_ERROR };
  if (isAdminSellerBlocked(user.role)) {
    return { error: ADMIN_OWNED_LISTING_ERROR };
  }
  if (!isInPlaceEditable(existing.status) && !usesPendingRevision(existing.status)) {
    return { error: "This listing cannot be edited in its current status." };
  }

  let sanitizedAttributes:
    | Array<{ attributeDefinitionId: string; value: string }>
    | undefined;

  if (data.categoryId || attributes !== undefined) {
    const category = await db.category.findUnique({
      where: { id: data.categoryId ?? existing.categoryId },
      select: {
        id: true,
        active: true,
        slug: true,
        attributeDefinitions: {
          select: {
            id: true,
            slug: true,
            name: true,
            dataType: true,
            required: true,
            options: true,
          },
        },
      },
    });

    if (!category || (!category.active && category.id !== existing.categoryId)) {
      return { error: { categoryId: ["Invalid category."] } };
    }

    if (attributes !== undefined) {
      const { validateListingAttributesWithServerPolicy } = await import(
        "@/lib/listings/listing-ns-policy"
      );
      const { loadRetainedAttributeValues } = await import(
        "@/lib/listings/retained-attributes"
      );
      const retainedAttributes = await loadRetainedAttributeValues({
        listingId: id,
        storedCategoryId: existing.categoryId,
        nextCategoryId: category.id,
        pendingRevision: usesPendingRevision(existing.status),
      });
      const attributeValidation = validateListingAttributesWithServerPolicy({
        categorySlug: category.slug,
        definitions: category.attributeDefinitions,
        attributes,
        retainedAttributes,
      });
      if (attributeValidation.configurationError) {
        return { error: attributeValidation.configurationError };
      }

      if (Object.keys(attributeValidation.fieldErrors).length > 0) {
        return { error: attributeValidation.fieldErrors };
      }

      sanitizedAttributes = attributeValidation.sanitizedAttributes;
      const catalogueErrors = await validateVehicleCatalogueSubmission({
        definitions: category.attributeDefinitions,
        attributes: sanitizedAttributes,
        selection: vehicleCatalogueSelection,
      });
      if (Object.keys(catalogueErrors).length > 0) {
        return { error: catalogueErrors };
      }
    }
  }

  try {
    if (usesPendingRevision(existing.status)) {
      const open = await getOpenRevision(id);
      const revision = open ?? (await getOrCreateDraftRevision({ listingId: id, userId: user.id }));
      const currentListing = await db.listing.findUniqueOrThrow({
        where: { id },
        select: { lifecycleRevision: true },
      });
      const updatedRevision = await updateDraftRevision({
        listingId: id,
        userId: user.id,
        expectedVersion: revision.version,
        expectedListingRevision: currentListing.lifecycleRevision,
        data,
        attributes: sanitizedAttributes,
      });
      revalidatePath(`/listings/${id}`);
      revalidatePath("/account/listings");
      revalidatePath("/dealer/dashboard");
      return { data: { ...updatedRevision, id } };
    }

    const listing = await db.$transaction(async (tx) => {
      const updated = await tx.listing.updateMany({
        where: { id, userId: user.id, stockReviewHeld: false, status: existing.status, lifecycleRevision: existing.lifecycleRevision },
        data: {
          ...data,
          ...(data.condition ? { conditionReviewRequired: false } : {}),
          lifecycleRevision: { increment: 1 },
          ...(data.trustDeclarationAccepted !== undefined
            ? {
                trustDeclarationAcceptedAt: data.trustDeclarationAccepted
                  ? existing.trustDeclarationAcceptedAt ?? new Date()
                  : null,
              }
            : {}),
        },
      });
      if (updated.count !== 1) throw new ListingLifecycleConflictError("This listing changed while it was being saved. Refresh and try again.");

      if (attributes !== undefined) {
        await tx.listingAttributeValue.deleteMany({ where: { listingId: id } });
        if (sanitizedAttributes && sanitizedAttributes.length > 0) {
          await tx.listingAttributeValue.createMany({
            data: sanitizedAttributes.map((attr) => ({
              listingId: id,
              attributeDefinitionId: attr.attributeDefinitionId,
              value: attr.value,
            })),
          });
        }
      }

      return tx.listing.findUniqueOrThrow({ where: { id } });
    });

    revalidatePath(`/listings/${id}`);
    revalidatePath("/account/listings");
    revalidatePath("/dealer/dashboard");
    revalidatePath("/");
    return { data: listing };
  } catch (err) {
    const expected = expectedListingActionError(
      err,
      "This listing changed in another session. Review the latest version before saving again.",
    );
    if (expected) return expected;
    return listingUnknownResult(err, {
      action: "updateListing",
      route: `/listings/${id}`,
      userId: user.id,
      userEmail: user.email,
      tags: { listingId: id },
    }, LISTING_SAVE_UNKNOWN);
  }
}

// ---------------------------------------------------------------------------
// Submit for Review (Draft → Pending)
// ---------------------------------------------------------------------------

export async function submitListingForReview(
  input:
    | string
    | {
        listingId: string;
        privateSellerTermsAccepted?: true;
        stockDraftReceiptId?: string;
        stockDraftReviewConfirmed?: true;
      },
) {
  return guardListingWrite(
    { action: "submitListingForReview", route: "/sell" },
    "This listing changed before it could be submitted. Refresh and try again.",
    LISTING_SUBMIT_UNKNOWN,
    () => submitListingForReviewBody(input),
  );
}

async function submitListingForReviewBody(
  input:
    | string
    | {
        listingId: string;
        privateSellerTermsAccepted?: true;
        stockDraftReceiptId?: string;
        stockDraftReviewConfirmed?: true;
      },
) {
  const actor = await requireListingActor({
    action: "submitListingForReview",
    route: "/sell",
    fallbackMessage: LISTING_SUBMIT_UNKNOWN,
  });
  if ("body" in actor) return actor.body;
  const user = actor.user;
  const parsedInput = submitListingForReviewSchema.safeParse(
    typeof input === "string" ? { listingId: input } : input,
  );
  if (!parsedInput.success) {
    return { error: parsedInput.error.flatten().fieldErrors };
  }
  const { listingId, privateSellerTermsAccepted } = parsedInput.data;
  const stockDraftReceiptId = parsedInput.data.stockDraftReviewConfirmed ? parsedInput.data.stockDraftReceiptId : undefined;
  const submitRateError = listingLifecycleRateError(
    await canChangeListingLifecycle(user.id, listingId),
  );
  if (submitRateError) return { error: submitRateError };

  const listing = await db.listing.findUnique({
    where: { id: listingId },
    include: {
      images: { select: { id: true } },
      dealer: { select: { tier: true } },
    },
  });
  if (!listing || listing.ownerArchivedAt || listing.userId !== user.id || hasMismatchedDealerListing(user, listing)) {
    return { error: LISTING_UNAVAILABLE };
  }
  if (listing.stockReviewHeld) return { error: STOCK_REVIEW_HELD_ERROR };
  if (isAdminSellerBlocked(user.role)) {
    return { error: ADMIN_OWNED_LISTING_ERROR };
  }
  if (
    listingDealerMatchesActor(user, listing) &&
    !(await hasOperationalDealerAccess(user))
  ) {
    return {
      error: "Active dealer access is required before submitting dealer listings.",
    };
  }
  const { getPolicyFlags } = await import("@/lib/policy/flags");
  const policyFlags = getPolicyFlags();
  const { getListingWriteOffReadiness } = await import(
    "@/lib/listings/listing-ns-policy"
  );
  const writeOffReadiness = await getListingWriteOffReadiness({
    listingId,
    listingStatus: listing.status,
  });
  if (!writeOffReadiness.ok) {
    return { error: writeOffReadiness.error };
  }
  const {
    hasCurrentBundleAcceptance,
    recordAcceptance,
    requireBundleAcceptance,
  } = await import("@/lib/policy/acceptance");
  const effectiveDealerId = effectiveListingDealerId(user, listing);
  if (effectiveDealerId) {
    const dealerGate = await requireBundleAcceptance(user.id, "DEALER_BUNDLE");
    if (!dealerGate.ok) return { error: dealerGate.error };
  } else if (privateSellerTermsAccepted === true) {
    try {
      await recordAcceptance(db, {
        userId: user.id,
        acceptanceType: "LISTING_BUNDLE",
        source: "LISTING",
      });
    } catch (err) {
      await captureWithoutMasking(() => captureException({
        source: "SERVER",
        error: err,
        action: "submitListingForReview",
        route: "/sell",
        requestPath: "/sell",
        userId: user.id,
        tags: { listingId, acceptanceType: "LISTING_BUNDLE" },
      }));
      return {
        error:
          "Unable to record Private Seller Terms acceptance. Please try again.",
      };
    }
  } else if (policyFlags.enforceAcceptance) {
    try {
      const previouslyAccepted = await hasCurrentBundleAcceptance(
        user.id,
        "LISTING_BUNDLE",
      );
      if (!previouslyAccepted) {
        return {
          error:
            "You must accept the Private Seller Terms before submitting this listing.",
        };
      }
    } catch (err) {
      await captureWithoutMasking(() => captureException({
        source: "SERVER",
        error: err,
        action: "submitListingForReview",
        route: "/sell",
        requestPath: "/sell",
        userId: user.id,
        tags: { listingId, acceptanceType: "LISTING_BUNDLE" },
      }));
      return {
        error:
          "Unable to verify Private Seller Terms acceptance. Please try again.",
      };
    }
  }
  if (listing.status === "LIVE") {
    try {
      const openRevision = await getOpenRevision(listingId);
      if (!openRevision || openRevision.status !== "DRAFT") {
        return { error: "No draft changes to submit." };
      }
      const result = await submitRevision({
        listingId,
        userId: user.id,
        expectedListingRevision: listing.lifecycleRevision,
        expectedVersion: openRevision.version,
        seller: user,
        stockDraftReceiptId,
      });
      revalidatePath(`/listings/${listingId}`);
      revalidatePath("/admin/listings");
      return { data: result.listing };
    } catch (err) {
      const expected = expectedListingActionError(
        err,
        "These listing changes changed before they could be submitted. Refresh and try again.",
      );
      if (expected) return expected;
      return listingUnknownResult(err, {
        action: "submitListingRevisionForReview",
        route: `/listings/${listingId}`,
        userId: user.id,
        userEmail: user.email,
        tags: { listingId },
      }, LISTING_SUBMIT_UNKNOWN);
    }
  }
  if (
    listing.status !== "DRAFT" &&
    listing.status !== "TAKEN_DOWN" &&
    listing.status !== "REJECTED"
  ) {
    return { error: "This listing cannot be submitted in its current status." };
  }
  if (listing.images.length < 2) return { error: "At least 2 photos are required" };
  if (!listing.trustDeclarationAccepted) {
    const { LISTING_DECLARATION_ERROR } = await import(
      "@/lib/listings/write-off-category"
    );
    return { error: LISTING_DECLARATION_ERROR };
  }

  if (effectiveDealerId && listing.dealer) {
    if (!(await hasOperationalDealerAccess(user))) {
      return {
        error: "Active dealer access is required before submitting dealer listings.",
      };
    }
  }

  if (listing.status === "TAKEN_DOWN" || listing.status === "REJECTED") {
    if (
      !(
        await canSkipListingPayment(db, {
          listingId,
          userId: user.id,
          dealerId: effectiveDealerId,
        })
      ).skip
    ) {
      return { error: "Payment is required before this listing can be resubmitted." };
    }
  }

  if (!effectiveDealerId && listing.status === "DRAFT") {
    const isRenewal = Boolean(
      listing.expiresAt && listing.expiresAt.getTime() <= Date.now()
    );
    if (isRenewal) {
      const renewalPayment = await db.payment.findFirst({
        where: {
          listingId,
          type: "LISTING",
          status: "SUCCEEDED",
          ...(listing.expiresAt
            ? { createdAt: { gt: listing.expiresAt } }
            : {}),
        },
        select: { id: true },
      });
      if (!renewalPayment) {
        return {
          error: "Payment is required to renew an expired listing.",
        };
      }
    } else {
      const priorEntitlement = await canSkipListingPayment(db, {
        listingId,
        userId: user.id,
        dealerId: null,
      });

      if (!priorEntitlement.skip) {
        try {
          const freeClaim = await claimFreeListingSlot({
            userId: user.id,
            listingId,
            onClaim: async (transaction) => {
              const [currentListing, imageCount, paidListing] = await Promise.all([
                transaction.listing.findUnique({
                  where: { id: listingId },
                  select: {
                    dealerId: true,
                    expiresAt: true,
                    status: true,
                    trustDeclarationAccepted: true,
                    userId: true,
                    lifecycleRevision: true,
                  },
                }),
                transaction.listingImage.count({ where: { listingId } }),
                transaction.payment.findFirst({
                  where: {
                    listingId,
                    type: "LISTING",
                    status: "SUCCEEDED",
                  },
                  select: { id: true },
                }),
              ]);

              if (
                !currentListing ||
                currentListing.userId !== user.id ||
                (currentListing.dealerId && hasDealerAccountAccess(user)) ||
                currentListing.status !== "DRAFT" ||
                !currentListing.trustDeclarationAccepted ||
                imageCount < 2
              ) {
                throw new ListingLifecycleConflictError(
                  "This listing changed before it could be submitted. Please refresh and try again.",
                );
              }
              await detachListingDealerIdIfNeeded(
                transaction,
                listingId,
                user,
                currentListing,
              );
              if (
                currentListing.expiresAt &&
                currentListing.expiresAt.getTime() <= Date.now()
              ) {
                throw new ListingLifecycleError(
                  "Payment is required to renew an expired listing.",
                );
              }
              if (paidListing) {
                throw new ListingLifecycleConflictError(
                  "A payment was received for this listing. Please refresh and try again.",
                );
              }

              const updated = await transitionListingStatus(
                {
                  listingId,
                  action: "SUBMIT",
                  expectedRevision: currentListing.lifecycleRevision,
                  actor: {
                    id: user.id,
                    role: user.role === "ADMIN" ? "ADMIN" : "USER",
                  },
                  source: "USER",
                  notes: "Submitted for moderation with free listing claim",
                  stockDraftReceiptId,
                },
                transaction,
              );

              return updated;
            },
          });

          if (freeClaim.status === "already-claimed") {
            return {
              error:
                "Your one free listing has already been used. Complete payment for this listing to submit it.",
            };
          }
          if (freeClaim.status === "slots-exhausted") {
            return {
              error:
                "All free launch listings have now been claimed. Complete payment for this listing to submit it.",
            };
          }

          if (freeClaim.status === "claimed" && freeClaim.data) {
            try {
              await dispatchListingNotifications([freeClaim.data.notification]);
            } catch {
              // Email is best-effort after the free-claim commit.
            }
            revalidatePath(`/listings/${listingId}`);
            return { data: freeClaim.data.listing };
          }
          revalidatePath(`/listings/${listingId}`);
          return { data: freeClaim.data };
        } catch (err) {
          const expected = expectedListingActionError(
            err,
            "This listing changed before it could be submitted. Refresh and try again.",
          );
          if (expected) return expected;
          return listingUnknownResult(err, {
            action: "submitListingForReview",
            route: `/listings/${listingId}`,
            userId: user.id,
            userEmail: user.email,
            tags: { listingId, flow: "free-listing-claim" },
          }, LISTING_SUBMIT_UNKNOWN);
        }
      }
    }
  }

  try {
    const submitPayload = {
      listingId,
      action: "SUBMIT" as const,
      expectedRevision: listing.lifecycleRevision,
      actor: {
        id: user.id,
        role: "USER" as const,
      },
      source: "USER" as const,
      notes: "Submitted for moderation",
      stockDraftReceiptId,
    };
    const updated = await runWithDealerDetach(db, {
      listingId,
      user,
      listing,
      submit: (client) =>
        client
          ? transitionListingStatus(submitPayload, client)
          : transitionListingStatus(submitPayload),
    });

    revalidatePath(`/listings/${listingId}`);
    revalidatePath("/admin/listings");
    return { data: updated.listing };
  } catch (err) {
    const expected = expectedListingActionError(
      err,
      "This listing changed before it could be submitted. Refresh and try again.",
    );
    if (expected) return expected;
    return listingUnknownResult(err, {
      action: "submitListingForReview",
      route: `/listings/${listingId}`,
      userId: user.id,
      userEmail: user.email,
      tags: { listingId },
    }, LISTING_SUBMIT_UNKNOWN);
  }
}

// ---------------------------------------------------------------------------
// Withdraw Submission (Pending → Draft)
// ---------------------------------------------------------------------------

export async function withdrawListingSubmission(input: unknown) {
  const user = await requireAcceptedAuth();
  const parsed = withdrawListingSubmissionSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Invalid withdrawal request." };
  }

  const { listingId, expectedRevision } = parsed.data;
  const withdrawRateError = listingLifecycleRateError(
    await canChangeListingLifecycle(user.id, listingId),
  );
  if (withdrawRateError) return { error: withdrawRateError };

  try {
    const listing = await db.listing.findUnique({
      where: { id: listingId },
      select: {
        id: true,
        userId: true,
        status: true,
        lifecycleRevision: true,
      },
    });
    if (!listing || listing.userId !== user.id) {
      return { error: "Submission not found." };
    }
    if (isAdminSellerBlocked(user.role)) {
      return { error: ADMIN_OWNED_LISTING_ERROR };
    }
    if (listing.status !== "PENDING") {
      return {
        error: "Only submissions awaiting review can be withdrawn.",
        conflict: true,
      };
    }
    if (listing.lifecycleRevision !== expectedRevision) {
      return {
        error:
          "This submission changed before it could be withdrawn. Refresh and try again.",
        conflict: true,
      };
    }

    const result = await transitionListingStatus({
      listingId,
      action: "WITHDRAW",
      expectedRevision,
      actor: { id: user.id, role: user.role === "DEALER" ? "DEALER" : "USER" },
      source: "USER",
      notes: "Submission withdrawn by seller",
    });

    revalidatePath(`/listings/${listingId}`);
    revalidatePath("/account/listings");
    revalidatePath("/dealer/dashboard");
    revalidatePath("/admin/listings");
    return { data: result.listing };
  } catch (err) {
    const expected = withdrawListingDomainError(
      err,
      "This submission changed before it could be withdrawn. Refresh and try again.",
    );
    if (expected) return expected;

    return journeyUnknownResult({
      error: err,
      journey: "listing-lifecycle",
      action: "withdrawListingSubmission",
      route: "/account/listings",
      kind: "write",
      message: "We couldn't confirm that this submission was withdrawn. Check the listing before trying again.",
      userId: user.id,
      userEmail: user.email,
      tags: { listingId },
    });
  }
}

// ---------------------------------------------------------------------------
// Renew Listing
// ---------------------------------------------------------------------------

export async function renewListing(listingId: string) {
  const user = await requireAcceptedAuth();

  const listing = await db.listing.findUnique({ where: { id: listingId } });
  if (!listing) return { error: "Listing not found" };
  if (listing.userId !== user.id) return { error: "Not authorised" };
  if (isAdminSellerBlocked(user.role)) {
    return { error: ADMIN_OWNED_LISTING_ERROR };
  }
  const canRenewTakenDown =
    listing.status === "TAKEN_DOWN" &&
    listing.expiresAt !== null &&
    listing.expiresAt.getTime() <= Date.now();
  if (listing.status !== "EXPIRED" && !canRenewTakenDown) {
    return { error: "Only expired listings can be renewed" };
  }

  try {
    const updated = await transitionListingStatus({
      listingId,
      action: "RENEW",
      expectedRevision: listing.lifecycleRevision,
      actor: { id: user.id, role: "USER" },
      source: "USER",
      notes: "Listing renewed",
    });

    revalidatePath(`/listings/${listingId}`);
    return { data: updated.listing };
  } catch (err) {
    const known = lifecyclePublicMessage(err);
    if (known) return { error: known };
    return journeyUnknownResult({
      error: err,
      journey: "listing-lifecycle",
      action: "renewListing",
      route: "/account/listings",
      kind: "write",
      message: "We couldn't confirm that this listing was renewed. Check the listing before trying again.",
      userId: user.id,
      userEmail: user.email,
      tags: { listingId },
    });
  }
}

// ---------------------------------------------------------------------------
// Report Listing
// ---------------------------------------------------------------------------

export async function reportListing(input: ReportListingInput) {
  const parsed = reportListingSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.flatten().fieldErrors };
  }

  const reportRateError = rateLimitRecoveryMessage(
    await checkRateLimit(
      makeRateLimitKey("report", parsed.data.reporterEmail),
      { windowMs: 300_000, maxRequests: 3, policy: "report-listing" },
    ),
    "Too many reports. Please try again later.",
  );
  if (reportRateError) return { error: reportRateError };

  const targetListing = await db.listing.findUnique({
    where: { id: parsed.data.listingId },
    select: {
      id: true,
      title: true,
      status: true,
      expiresAt: true,
      dealerId: true,
      previewPackId: true,
      dealer: { select: { isAdminPreview: true } },
      user: { select: { authUserId: true, email: true, disabledAt: true, deletedAt: true } },
    },
  });
  if (
    !targetListing ||
    isPreviewPackListing({
      status: targetListing.status,
      previewPackId: targetListing.previewPackId,
      dealerIsAdminPreview: targetListing.dealer?.isAdminPreview === true,
      ownerAuthUserId: targetListing.user?.authUserId,
      ownerEmail: targetListing.user?.email,
    }) ||
    !(await hasPublicListingSellerAccess(
      targetListing.dealerId,
      Boolean(targetListing.user?.disabledAt),
      Boolean(targetListing.user?.deletedAt),
    )) ||
    !isListingPubliclyVisible({
      status: targetListing.status,
      expiresAt: targetListing.expiresAt,
    })
  ) {
    return { error: "Listing unavailable" };
  }

  try {
    const report = await db.report.create({
      data: {
        listingId: parsed.data.listingId,
        reporterEmail: parsed.data.reporterEmail,
        reason: parsed.data.reason,
        reasonCode: parsed.data.reasonCode,
      },
    });

    const listing = targetListing;
    if (listing) {
      try {
        await sendReportNotificationEmail({
          reporterEmail: parsed.data.reporterEmail,
          listingTitle: listing.title,
          reason: parsed.data.reason,
        });
      } catch (err) {
        await captureBusinessEvent({
          source: "BUSINESS",
          severity: "MEDIUM",
          title: "Report confirmation email failed",
          message: "Report created successfully but notification email sending failed.",
          action: "reportListing",
          route: `/listings/${parsed.data.listingId}`,
          requestPath: `/listings/${parsed.data.listingId}`,
          tags: {
            listingId: parsed.data.listingId,
            reporterEmail: parsed.data.reporterEmail,
          },
          extra: {
            error:
              err instanceof Error
                ? { name: err.name, message: err.message }
                : { message: "Unknown error" },
          },
        });
      }
    }

    return { data: report };
  } catch (err) {
    return journeyUnknownResult({
      error: err,
      journey: "enquiries",
      action: "reportListing",
      route: `/listings/${parsed.data.listingId}`,
      kind: "write",
      message: "We couldn't confirm that this report was submitted. Check before trying again.",
      tags: { listingId: parsed.data.listingId },
    });
  }
}

// ---------------------------------------------------------------------------
// Contact Seller (signed-in account required)
// ---------------------------------------------------------------------------
export async function contactSeller(input: ContactSellerInput, visitId: string | null = null) {
  try {
    await requireAcceptedAuth();
  } catch (error) {
    const status = acceptedAuthHttpStatus(error);
    if (status === 401 || status === 403) {
      return { error: "Sign in to message the seller." };
    }
    throw error;
  }

  const parsed = contactSellerSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.flatten().fieldErrors };
  }

  const contactRateError = rateLimitRecoveryMessage(
    await checkRateLimit(
      makeRateLimitKey("contact-seller", parsed.data.email),
      { windowMs: 300_000, maxRequests: 5, policy: "contact-seller" },
    ),
    "Too many messages sent. Please try again later.",
  );
  if (contactRateError) return { error: contactRateError };
  if (parsed.data.website) {
    return { error: "Spam detected." };
  }

  const listing = await db.listing.findUnique({
    where: { id: parsed.data.listingId },
    include: {
      user: {
        select: { email: true, authUserId: true, disabledAt: true, deletedAt: true },
      },
      dealer: { select: { isAdminPreview: true } },
    },
  });
  if (
    !listing ||
    isPreviewPackListing({
      status: listing.status,
      previewPackId: listing.previewPackId,
      dealerIsAdminPreview: listing.dealer?.isAdminPreview === true,
      ownerAuthUserId: listing.user?.authUserId,
      ownerEmail: listing.user?.email,
    }) ||
    !(await hasPublicListingSellerAccess(
      listing.dealerId,
      Boolean(listing.user?.disabledAt),
      Boolean(listing.user?.deletedAt),
    )) ||
    !isListingPubliclyVisible({
      status: listing.status,
      expiresAt: listing.expiresAt,
    })
  ) {
    return { error: "Listing unavailable" };
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  const listingUrl = `${appUrl}/listings/${listing.id}`;
  const recipients = await resolveDealerMailRecipients({
    dealerId: listing.dealerId,
    primaryEmail: listing.user.email,
    category: "BUYER_ENQUIRIES",
  });
  if (recipients.length === 0) {
    return { error: "Failed to send message. Please try again later." };
  }
  try {
    await sendSellerContactEmail({
      sellerEmail: recipients,
      listingTitle: listing.title,
      listingUrl,
      fromName: parsed.data.name,
      fromEmail: parsed.data.email,
      message: parsed.data.message,
    });
    await sendContactConfirmationEmail({
      buyerEmail: parsed.data.email,
      listingTitle: listing.title,
      listingUrl,
    });
    if (visitId) await markContactEvent(listing.id, visitId, "messageSubmitted");
    return { data: { sent: true } };
  } catch (err) {
    return journeyUnknownResult({
      error: err,
      journey: "enquiries",
      action: "contactSeller",
      route: `/listings/${parsed.data.listingId}`,
      kind: "write",
      message: "We couldn't confirm that this message was sent. Check before sending it again.",
      tags: { listingId: parsed.data.listingId },
    });
  }
}

// ---------------------------------------------------------------------------
// Mark Listing As Sold
// ---------------------------------------------------------------------------

export async function markListingAsSold(listingId: string) {
  const user = await requireAcceptedAuth();

  const listing = await db.listing.findUnique({ where: { id: listingId } });
  if (!listing) return { error: "Listing not found" };
  if (listing.userId !== user.id) {
    return { error: "Not authorised" };
  }
  if (isAdminSellerBlocked(user.role)) {
    return { error: ADMIN_OWNED_LISTING_ERROR };
  }
  if (listing.status !== "LIVE") {
    return { error: "Only live listings can be marked as sold" };
  }

  try {
    const updated = await transitionListingStatus({
      listingId,
      action: "MARK_SOLD",
      expectedRevision: listing.lifecycleRevision,
      actor: { id: user.id, role: "USER" },
      source: "USER",
      notes: "Marked as sold",
    });

    revalidatePath(`/listings/${listingId}`);
    revalidatePath("/");
    return { data: updated.listing };
  } catch (err) {
    const known = lifecyclePublicMessage(err);
    if (known) return { error: known };
    return journeyUnknownResult({
      error: err,
      journey: "listing-lifecycle",
      action: "markListingAsSold",
      route: `/listings/${listingId}`,
      kind: "destructive",
      message: "We couldn't confirm that this listing was marked sold. Check the listing before trying again.",
      userId: user.id,
      userEmail: user.email,
      tags: { listingId },
    });
  }
}

export async function syncListingImages(
  listingId: string,
  input: SyncListingImagesInput,
) {
  const actor = await requireListingActor({ action: "syncListingImages", route: "/sell" });
  if ("body" in actor) return actor.body;
  const user = actor.user;
  if (isAdminSellerBlocked(user.role)) {
    return { error: ADMIN_OWNED_LISTING_ERROR };
  }
  return runSyncListingImagesAction(user, listingId, input);
}

export async function saveListingImages(
  listingId: string,
  photos: ListingPhotoMutationItem[],
  input: Omit<SyncListingImagesInput, "photos">,
) {
  const actor = await requireListingActor({ action: "saveListingImages", route: "/sell" });
  if ("body" in actor) return actor.body;
  const user = actor.user;
  if (isAdminSellerBlocked(user.role)) {
    return { error: ADMIN_OWNED_LISTING_ERROR };
  }
  return runSaveListingImagesAction(user, listingId, photos, input);
}

export async function replaceListingImages(
  listingId: string,
  photos: ListingPhotoMutationItem[],
  input: Omit<SyncListingImagesInput, "photos">,
) {
  return syncListingImages(listingId, { ...input, photos });
}
