import type { Metadata } from "next";
import Link from "@/components/navigation/link";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { VehicleCheckClient } from "@/components/vehicle-check/vehicle-check-client";
import { getPolicyDefinition } from "@/lib/policies/registry";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

interface VehicleCheckPageProps {
  searchParams: Promise<Record<string, string | undefined>>;
}

export const metadata: Metadata = publicPageMetadata({
  title: "Vehicle Check",
  description:
    "Check UK and Isle of Man vehicle tax, MOT history, mileage, and auction references on itrader.im.",
  path: "/vehicle-check",
});

export default async function VehicleCheckPage({
  searchParams,
}: VehicleCheckPageProps) {
  const params = await searchParams;
  const initialRegistration = params.reg?.trim() || undefined;

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
      <Breadcrumbs
        items={[{ label: "Vehicle Check", href: "/vehicle-check" }]}
      />
      <VehicleCheckClient
        initialRegistration={initialRegistration}
        policyVersion={getPolicyDefinition("vehicle-check-terms").version}
      />
      <section className="mt-12 rounded-2xl border border-border bg-surface p-6">
        <h2 className="text-xl font-bold text-text-primary font-heading">Before buying a vehicle on the Isle of Man</h2>
        <ol className="mt-4 list-decimal space-y-3 pl-5 text-sm leading-7 text-text-secondary">
          <li>Match the registration and chassis number on the vehicle to its documents. Compare the mileage with service records. A plate lookup alone cannot establish ownership or roadworthiness.</li>
          <li>For a private sale, ask how the seller is entitled to sell and agree a written receipt. At a dealership, ask which business will appear on the invoice and get any warranty terms in writing.</li>
          <li>Compare <Link href="/market-reports/used-car-prices-2026-12-05" className="text-text-primary underline underline-offset-4">Isle of Man used-car asking prices</Link> when assessing the asking price. Inspect the vehicle and arrange an independent check if you are unsure. Confirm insurance before a test drive.</li>
          <li>For a Manx-registered vehicle, check the Government’s <a className="text-text-primary underline underline-offset-4" href="https://services.gov.im/vehicles-driving/">Vehicles &amp; Driving services</a>. The buyer can register the purchase through <a className="text-text-primary underline underline-offset-4" href="https://services.gov.im/onlineservices/launchonlineservices.iom?redirect=%2Fservice%2FDriversAndVehicles%2FVehicle%2FIntro%2FBuyer">Change of Vehicle Ownership (Buyer)</a>. The seller has a separate notification service.</li>
        </ol>
        <Link href="/safety" className="mt-4 inline-block text-sm text-text-primary underline underline-offset-4">More buyer safety guidance</Link>
      </section>
    </div>
  );
}
