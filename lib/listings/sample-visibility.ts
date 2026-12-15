import { DATABASE_SYNC_VISIBILITY_KEY, getDatabaseSyncVisibility, type DatabaseSyncVisibility } from "@/lib/database-sync/visibility";
import type { Prisma } from "@prisma/client";
import { getSettings, SETTING_KEYS } from "@/lib/config/site-settings";
import { isStagingOnlyFeatureEnabled } from "@/lib/deployment/environment";
import {
  excludePreviewPackDealersWhere,
  excludePreviewPackListingsWhere,
  excludePreviewPackUsersWhere,
  previewPacksVisibleOnFrontend,
} from "@/lib/preview-packs/frontend-visibility";

export const PLACEHOLDER_AUTH_PREFIX = "00000000-0000-0000-0000-";

export interface SampleVisibility extends Partial<DatabaseSyncVisibility> {
  dealerGrace?: unknown;
  excludePreviewPacks?: boolean;
  privateListings: boolean;
  dealerListings: boolean;
}

export const DEFAULT_SAMPLE_VISIBILITY: SampleVisibility = {
  privateListings: true,
  dealerListings: true,
};

export function isPlaceholderAuthUserId(authUserId: string) {
  return authUserId.startsWith(PLACEHOLDER_AUTH_PREFIX);
}

export function placeholderAuthUserWhere(): Prisma.UserWhereInput {
  return { authUserId: { startsWith: PLACEHOLDER_AUTH_PREFIX } };
}

export function samplePrivateListingWhere(): Prisma.ListingWhereInput {
  return {
    dealerId: null,
    user: placeholderAuthUserWhere(),
  };
}

export function sampleDealerListingWhere(): Prisma.ListingWhereInput {
  return {
    dealerId: { not: null },
    dealer: { isAdminPreview: false },
    user: placeholderAuthUserWhere(),
  };
}

export function sampleDealerProfileWhere(): Prisma.DealerProfileWhereInput {
  return {
    isAdminPreview: false,
    user: placeholderAuthUserWhere(),
  };
}

export function samplePrivateUserWhere(): Prisma.UserWhereInput {
  return {
    ...placeholderAuthUserWhere(),
    dealerProfile: null,
  };
}

export function sampleDealerUserWhere(): Prisma.UserWhereInput {
  return {
    ...placeholderAuthUserWhere(),
    dealerProfile: { isAdminPreview: false },
  };
}

export function sampleListingNotFilters(
  sample: SampleVisibility = DEFAULT_SAMPLE_VISIBILITY,
): Prisma.ListingWhereInput[] {
  const filters: Prisma.ListingWhereInput[] = [];
  if (sample.archivedListingIds?.length) filters.push({ id: { in: sample.archivedListingIds } });
  if (sample.archivedDealerIds?.length) filters.push({ dealerId: { in: sample.archivedDealerIds } });
  if (!sample.privateListings) filters.push(samplePrivateListingWhere());
  if (!sample.dealerListings) filters.push(sampleDealerListingWhere());
  return filters;
}

export function applySampleListingVisibility(
  where: Prisma.ListingWhereInput,
  sample: SampleVisibility = DEFAULT_SAMPLE_VISIBILITY,
  env: NodeJS.ProcessEnv = process.env,
): Prisma.ListingWhereInput {
  return andWhere([
    where,
    ...sampleListingNotFilters(sample).map((filter) => ({ NOT: filter })),
    ...previewPackFilters(excludePreviewPackListingsWhere(), env, sample),
  ]);
}

export function applySampleDealerVisibility(
  where: Prisma.DealerProfileWhereInput,
  sample: SampleVisibility = DEFAULT_SAMPLE_VISIBILITY,
  env: NodeJS.ProcessEnv = process.env,
): Prisma.DealerProfileWhereInput {
  const hidden: Prisma.DealerProfileWhereInput[] = [];
  if (!sample.dealerListings) hidden.push({ NOT: sampleDealerProfileWhere() });
  if (sample.archivedDealerIds?.length) hidden.push({ NOT: { id: { in: sample.archivedDealerIds } } });
  return andWhere([
    where,
    ...hidden,
    ...previewPackFilters(excludePreviewPackDealersWhere(), env, sample),
  ]);
}

export function applySampleUserVisibility(
  where: Prisma.UserWhereInput,
  sample: SampleVisibility = DEFAULT_SAMPLE_VISIBILITY,
  env: NodeJS.ProcessEnv = process.env,
): Prisma.UserWhereInput {
  const hidden: Prisma.UserWhereInput[] = [];
  if (!sample.privateListings) hidden.push({ NOT: samplePrivateUserWhere() });
  if (!sample.dealerListings) hidden.push({ NOT: sampleDealerUserWhere() });
  return andWhere([
    where,
    ...hidden,
    ...previewPackFilters(excludePreviewPackUsersWhere(), env, sample),
  ]);
}

function previewPackFilters<T extends object>(
  exclusion: T,
  env: NodeJS.ProcessEnv,
  sample: SampleVisibility,
): T[] {
  return !sample.excludePreviewPacks && previewPacksVisibleOnFrontend(env) ? [] : [exclusion];
}

function andWhere<T extends object>(parts: T[]): T {
  const present = parts.filter((part) => Object.keys(part).length > 0);
  if (present.length === 0) return {} as T;
  if (present.length === 1) return present[0];
  return { AND: present } as T;
}

export function isHiddenSampleListing(input: {
  listingId?: string;
  authUserId: string;
  dealerId: string | null;
  isAdminPreview: boolean;
  sampleVisibility: SampleVisibility;
}) {
  if (input.listingId && input.sampleVisibility.archivedListingIds?.includes(input.listingId)) return true;
  if (input.dealerId && input.sampleVisibility.archivedDealerIds?.includes(input.dealerId)) return true;
  if (!isPlaceholderAuthUserId(input.authUserId)) return false;
  if (!input.dealerId) return !input.sampleVisibility.privateListings;
  if (input.isAdminPreview) return false;
  return !input.sampleVisibility.dealerListings;
}

export function isHiddenSampleDealer(input: {
  dealerId?: string;
  authUserId: string;
  isAdminPreview: boolean;
  sampleVisibility: SampleVisibility;
}) {
  if (input.dealerId && input.sampleVisibility.archivedDealerIds?.includes(input.dealerId)) return true;
  if (input.isAdminPreview) return false;
  if (!isPlaceholderAuthUserId(input.authUserId)) return false;
  return !input.sampleVisibility.dealerListings;
}

export function isHiddenSampleUser(input: {
  authUserId: string;
  hasDealerProfile: boolean;
  sampleVisibility: SampleVisibility;
}) {
  if (!isPlaceholderAuthUserId(input.authUserId)) return false;
  return input.hasDealerProfile
    ? !input.sampleVisibility.dealerListings
    : !input.sampleVisibility.privateListings;
}

export async function getSampleVisibility(): Promise<SampleVisibility> {
  const settings = await getSettings([
    "dealer.membership.grace",
    SETTING_KEYS.SAMPLE_PRIVATE_LISTINGS_VISIBLE,
    SETTING_KEYS.SAMPLE_DEALER_LISTINGS_VISIBLE,
    ...(isStagingOnlyFeatureEnabled() ? [DATABASE_SYNC_VISIBILITY_KEY] : []),
  ]);
  const privateListings = settings.get(SETTING_KEYS.SAMPLE_PRIVATE_LISTINGS_VISIBLE);
  const dealerListings = settings.get(SETTING_KEYS.SAMPLE_DEALER_LISTINGS_VISIBLE);
  return {
    dealerGrace: settings.get("dealer.membership.grace") ?? {},
    privateListings: typeof privateListings === "boolean" ? privateListings : true,
    dealerListings: typeof dealerListings === "boolean" ? dealerListings : true,
    ...await getDatabaseSyncVisibility(settings),
  };
}
