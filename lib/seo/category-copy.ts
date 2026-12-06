export interface CategoryLandingCopy {
  title: string;
  heading: string;
  description: string;
  intro: string;
}

const KNOWN_CATEGORY_COPY: Record<string, CategoryLandingCopy> = {
  car: {
    title: "Cars for sale on the Isle of Man",
    heading: "Cars for sale",
    description:
      "Browse cars for sale on the Isle of Man. Compare prices and check each listing for the vehicle's location, including UK stock when advertised.",
    intro:
      "These are cars currently advertised on iTrader.im. The location shown on each listing is the place named by the seller and may be in the Isle of Man or the United Kingdom.",
  },
  van: {
    title: "Vans for sale on the Isle of Man",
    heading: "Vans for sale",
    description:
      "Browse new and used vans for sale on the Isle of Man. Compare prices and check each listing for the vehicle’s location, including UK stock when advertised.",
    intro:
      "These are vans currently advertised on iTrader.im. The location shown on each listing is the place named by the seller and may be in the Isle of Man or the United Kingdom.",
  },
  motorbike: {
    title: "Motorbikes for sale on the Isle of Man",
    heading: "Motorbikes for sale",
    description:
      "Browse motorbikes for sale on the Isle of Man. Compare prices and check each listing for the vehicle's location, including UK stock when advertised.",
    intro:
      "These are motorbikes currently advertised on iTrader.im. The location shown on each listing is the place named by the seller and may be in the Isle of Man or the United Kingdom.",
  },
  motorhome: {
    title: "Motorhomes for sale on the Isle of Man",
    heading: "Motorhomes for sale",
    description:
      "Browse motorhomes for sale on the Isle of Man. Compare prices and check each listing for the vehicle's location, including UK stock when advertised.",
    intro:
      "These are motorhomes currently advertised on iTrader.im. The location shown on each listing is the place named by the seller and may be in the Isle of Man or the United Kingdom.",
  },
};

export function categoryLandingCopy(
  slug: string,
  name?: string | null,
): CategoryLandingCopy | null {
  const known = KNOWN_CATEGORY_COPY[slug];
  if (known) return known;
  const label = name?.trim();
  if (!label) return null;
  return {
    title: `${label} for sale`,
    heading: `${label} for sale`,
    description: `Browse ${label} advertised on iTrader.im. A vehicle may be located in the Isle of Man or the United Kingdom.`,
    intro: `These are ${label} listings currently advertised on iTrader.im.`,
  };
}
