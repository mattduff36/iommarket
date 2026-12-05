import Link from "@/components/navigation/link";
import { MARKETPLACE_REGIONS } from "@/lib/constants/regions";

const islandRegionSlugs = new Set<string>(
  MARKETPLACE_REGIONS.filter((region) => region.slug.startsWith("iom-")).map((region) => region.slug),
);

interface VanResult {
  id: string;
  title: string;
  status: string;
  region: { slug: string; name: string } | null;
}

export function IslandVanLinks({ listings }: { listings: VanResult[] }) {
  const vans = listings.filter((listing) =>
    listing.status === "LIVE" && listing.region && islandRegionSlugs.has(listing.region.slug)
  );
  return (
    <section aria-label="Isle of Man vans in the first results">
      {vans.length > 0 ? (
        <details>
          <summary className="cursor-pointer font-semibold text-text-primary">
            Isle of Man vans in the first results ({vans.length})
          </summary>
          <ul className="mt-2 space-y-2">
            {vans.map((van) => (
              <li key={van.id}>
                <Link href={`/listings/${van.id}`} className="text-text-trust underline">
                  {van.title} · {van.region?.name}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <p>No live vans in the first results have an Isle of Man region listed.</p>
      )}
      <a href="#van-results" className="text-text-trust underline">Browse all van results</a>
    </section>
  );
}
