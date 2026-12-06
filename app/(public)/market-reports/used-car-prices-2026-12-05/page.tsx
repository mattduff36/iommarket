import Link from "@/components/navigation/link";
import { buttonVariants } from "@/components/ui/button-variants";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

const path = "/market-reports/used-car-prices-2026-12-05";
const title = "Isle of Man used-car asking prices, 5 December 2026";
const bands = [
  ["Less than £5,000", 16],
  ["£5,000 to under £10,000", 39],
  ["£10,000 to under £20,000", 158],
  ["£20,000 to under £30,000", 68],
  ["£30,000 or more", 87],
] as const;

export const metadata = publicPageMetadata({
  title, path,
  description: "A snapshot of 368 used cars advertised on iTrader.im with an Isle of Man listing location, including the median asking price and five price bands.",
});

export default function UsedCarPriceReport() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: "Used-car asking prices", href: path }]} />
      <h1 className="section-heading-accent text-2xl sm:text-3xl font-bold text-text-primary font-heading">{title}</h1>
      <p className="mt-6 text-base leading-7 text-text-secondary">
        On 5 December, the median asking price among 368 used cars advertised on iTrader.im
        with an explicit Isle of Man location was <strong className="text-text-primary">£17,995</strong>.
        The largest group was £10,000 to under £20,000, with 158 cars.
      </p>
      <table className="mt-6 w-full text-left text-sm text-text-secondary">
        <caption className="mb-3 text-left font-semibold text-text-primary">Advertised used cars by asking price</caption>
        <thead><tr className="border-b border-border"><th scope="col" className="py-2">Asking price</th><th scope="col" className="py-2 text-right">Cars</th></tr></thead>
        <tbody>{bands.map(([band, count]) => (
          <tr key={band} className="border-b border-border">
            <th scope="row" className="py-2 font-normal">{band}</th><td className="py-2 text-right">{count}</td>
          </tr>
        ))}</tbody>
      </table>
      <h2 className="mt-8 text-xl font-bold font-heading text-text-primary">How we counted</h2>
      <p className="mt-3 text-sm leading-7 text-text-secondary">
        We read every results page of iTrader’s public used-car search on 5 December 2026.
        We counted each listing ID once and included only unsold cars with a positive asking price
        and a stated location in the Island’s North, South, East, West or Central region.
        All 368 results met those criteria. We sorted the prices and averaged the middle two to find the median.
      </p>
      <p className="mt-3 text-sm leading-7 text-text-secondary">
        These are sellers’ advertised prices on one marketplace on one date. The amount a buyer paid
        and any change in prices over time are outside the scope of this snapshot.
      </p>
      <Link className={buttonVariants({ variant: "ghost", size: "sm", className: "mt-6 border border-border" })} href="/search?condition=USED&category=car">Browse current used cars</Link>
    </div>
  );
}
