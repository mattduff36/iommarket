"use client";

import { demandSearchUrl } from "@/lib/analytics/search-submission";
import * as React from "react";
import { useNavigationRouter as useRouter } from "@/components/navigation/navigation-pending";
import { ChevronDown, ChevronUp, Search, SlidersHorizontal } from "lucide-react";
import Link from "@/components/navigation/link";
import { buttonVariants } from "@/components/ui/button-variants";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { RangeSlider } from "@/components/ui/range-slider";
import { AdvancedSearchModal } from "./advanced-search-modal";
import { buildSearchUrl, type SearchParams } from "@/lib/search/search-url";
import {
  knownVehicleCategorySlug,
  scopeCategorySearchRecord,
} from "@/lib/search/category-filters";
import {
  MILEAGE_MAX,
  MILEAGE_MIN,
  MILEAGE_STEP,
  PRICE_MAX,
  PRICE_MIN,
  PRICE_STEP,
  YEAR_MIN,
  getCurrentYear,
  parseBoundedRange,
  parseYearRange,
} from "@/lib/constants/search-filters";
import { cn } from "@/lib/cn";
import { trackMarketplaceEvent } from "@/lib/analytics/track-client";

interface FilterOption {
  label: string;
  value: string;
  count?: number;
}

export interface SearchControlsProps {
  quickSearches?: { path: string; heading: string }[];
  makes: FilterOption[];
  modelsByMake: Record<string, string[]>;
  modelCountsByMake?: Record<string, Record<string, number>>;
  categories?: FilterOption[];
  regions?: FilterOption[];
  initial?: SearchParams;
  mode: "instant" | "submit";
  className?: string;
  /** When true the Advanced Search button + modal are rendered inline (e.g. /search page). When false (default) the parent is responsible for rendering them. */
  showAdvancedInline?: boolean;
  /** Exposes a trigger so the parent can open the advanced modal from outside */
  advancedModalOpen?: boolean;
  onAdvancedModalOpenChange?: (open: boolean) => void;
  /** Homepage tab category. When set, search keeps it through reset and modal apply. */
  category?: string;
  onCategoryChange?: (category: string) => void;
}

export function SearchControls({
  quickSearches = [],
  makes,
  modelsByMake,
  modelCountsByMake,
  categories = [],
  regions = [],
  initial = {},
  mode,
  className,
  showAdvancedInline = false,
  advancedModalOpen: externalModalOpen,
  onAdvancedModalOpenChange,
  category,
  onCategoryChange,
}: SearchControlsProps) {
  const router = useRouter();
  const currentYear = getCurrentYear();

  const [condition, setCondition] = React.useState(initial.condition ?? "");
  const [make, setMake] = React.useState(initial.make ?? "");
  const [model, setModel] = React.useState(initial.model ?? "");
  const [region, setRegion] = React.useState(initial.region ?? "");

  const [priceRange, setPriceRange] = React.useState<[number, number]>(
    parseBoundedRange(initial.minPrice, initial.maxPrice, PRICE_MIN, PRICE_MAX),
  );
  const [mileageRange, setMileageRange] = React.useState<[number, number]>(
    parseBoundedRange(initial.minMileage, initial.maxMileage, MILEAGE_MIN, MILEAGE_MAX),
  );
  const [yearRange, setYearRange] = React.useState<[number, number]>(
    parseYearRange(initial.minYear, initial.maxYear),
  );

  const hasMoreOptionsFilters = Boolean(
    initial.condition || initial.minPrice || initial.maxPrice ||
    initial.minMileage || initial.maxMileage ||
    initial.minYear || initial.maxYear,
  );

  const [moreOptionsOpen, setMoreOptionsOpen] = React.useState(hasMoreOptionsFilters);

  const [internalModalOpen, setInternalModalOpen] = React.useState(false);
  const modalOpen = externalModalOpen ?? internalModalOpen;
  const setModalOpen = onAdvancedModalOpenChange ?? setInternalModalOpen;

  const [advancedParams, setAdvancedParams] = React.useState<SearchParams>({});
  const [trackedCategory, setTrackedCategory] = React.useState(category);
  const makeRef = React.useRef(make);
  const modelRef = React.useRef(model);
  const modelChangeIsUser = React.useRef(false);

  if (category && category !== trackedCategory) {
    setTrackedCategory(category);
    makeRef.current = "";
    modelRef.current = "";
    setMake("");
    setCondition("");
    setModel("");
    setAdvancedParams((current) =>
      scopeCategorySearchRecord(
        {
          ...current,
          category,
          make: undefined,
          model: undefined,
        },
        knownVehicleCategorySlug(category),
      ),
    );
  }

  React.useEffect(() => {
    const nextMake = initial.make ?? "";
    makeRef.current = nextMake;
    modelRef.current = initial.model ?? "";
    setCondition(initial.condition ?? "");
    setMake(nextMake);
    setModel(initial.model ?? "");
    setRegion(initial.region ?? "");
    setPriceRange(parseBoundedRange(initial.minPrice, initial.maxPrice, PRICE_MIN, PRICE_MAX));
    setMileageRange(
      parseBoundedRange(initial.minMileage, initial.maxMileage, MILEAGE_MIN, MILEAGE_MAX),
    );
    setYearRange(parseYearRange(initial.minYear, initial.maxYear));
  }, [
    initial.condition, initial.make, initial.model, initial.region,
    initial.minPrice, initial.maxPrice, initial.minMileage, initial.maxMileage,
    initial.minYear, initial.maxYear,
  ]);

  const modelsForMake = make ? (modelsByMake[make] ?? []) : [];

  function acceptedMake(value: string | undefined): string | undefined {
    if (!category) return value || undefined;
    if (!value || !makes.some((option) => option.value === value)) return undefined;
    return value;
  }

  function acceptedModel(makeValue: string | undefined, modelValue: string | undefined): string | undefined {
    const nextMake = acceptedMake(makeValue);
    if (!category) return modelValue || undefined;
    if (!nextMake || !modelValue) return undefined;
    return (modelsByMake[nextMake] ?? []).includes(modelValue) ? modelValue : undefined;
  }

  function getAllParams(): SearchParams {
    return {
      ...(mode === "instant" ? initial : advancedParams),
      page: undefined,
      condition: condition || undefined,
      ...(category ? { category } : {}),
      make: make || undefined,
      model: model || undefined,
      region: region || undefined,
      minPrice: priceRange[0] > PRICE_MIN ? String(priceRange[0]) : undefined,
      maxPrice: priceRange[1] < PRICE_MAX ? String(priceRange[1]) : undefined,
      minMileage: mileageRange[0] > MILEAGE_MIN ? String(mileageRange[0]) : undefined,
      maxMileage: mileageRange[1] < MILEAGE_MAX ? String(mileageRange[1]) : undefined,
      minYear: yearRange[0] > YEAR_MIN ? String(yearRange[0]) : undefined,
      maxYear: yearRange[1] < currentYear ? String(yearRange[1]) : undefined,
    };
  }

  function instantNav(overrides: Partial<SearchParams>) {
    if (mode === "instant") {
      const next = buildSearchUrl(initial, overrides);
      trackMarketplaceEvent("search_performed", { source: "filters" });
      router.push(next === buildSearchUrl(initial, {}) ? next : demandSearchUrl(next));
    }
  }

  function handleRegionChange(value: string) {
    const v = value === "any" ? "" : value;
    setRegion(v);
    instantNav({ region: v || undefined });
  }

  function handleMakeChange(value: string) {
    const v = value === "any" ? "" : value;
    if (v === makeRef.current) return;
    makeRef.current = v;
    modelRef.current = "";
    setMake(v);
    setModel("");
    instantNav({ make: v || undefined, model: undefined });
  }

  function handleModelChange(value: string) {
    const v = value === "any" ? "" : value;
    const retained = modelRef.current;
    const retainedIsValid = Boolean(retained && (modelsByMake[makeRef.current] ?? []).includes(retained));
    if (!v && retainedIsValid && !modelChangeIsUser.current) return;
    modelChangeIsUser.current = false;
    modelRef.current = v;
    setModel(v);
    instantNav({ model: v || undefined });
  }

  function handlePriceCommit(range: [number, number]) {
    instantNav({
      minPrice: range[0] > PRICE_MIN ? String(range[0]) : undefined,
      maxPrice: range[1] < PRICE_MAX ? String(range[1]) : undefined,
    });
  }

  function handleMileageCommit(range: [number, number]) {
    instantNav({
      minMileage: range[0] > MILEAGE_MIN ? String(range[0]) : undefined,
      maxMileage: range[1] < MILEAGE_MAX ? String(range[1]) : undefined,
    });
  }

  function handleYearCommit(range: [number, number]) {
    instantNav({
      minYear: range[0] > YEAR_MIN ? String(range[0]) : undefined,
      maxYear: range[1] < currentYear ? String(range[1]) : undefined,
    });
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    trackMarketplaceEvent("search_performed", { source: "submit" });
    router.push(demandSearchUrl(buildSearchUrl({}, getAllParams())));
  }

  function handleAdvancedApply(values: SearchParams) {
    if (mode === "instant") {
      router.push(demandSearchUrl(buildSearchUrl({}, values)));
      return;
    }
    const nextCategory = knownVehicleCategorySlug(values.category);
    const activeCategory = category && onCategoryChange && nextCategory ? nextCategory : category || values.category;
    const categoryChanged = Boolean(category && activeCategory !== category);
    if (categoryChanged && activeCategory) {
      setTrackedCategory(activeCategory);
      onCategoryChange?.(activeCategory);
    }
    const scoped = scopeCategorySearchRecord(
      {
        ...values,
        category: activeCategory,
        make: categoryChanged ? undefined : acceptedMake(values.make),
        model: categoryChanged ? undefined : acceptedModel(values.make, values.model),
      },
      knownVehicleCategorySlug(activeCategory),
    );
    setAdvancedParams(scoped);
    makeRef.current = scoped.make ?? "";
    modelRef.current = scoped.model ?? "";
    setCondition(scoped.condition ?? "");
    setMake(scoped.make ?? "");
    setModel(scoped.model ?? "");
    setRegion(scoped.region ?? "");
    setPriceRange(
      parseBoundedRange(scoped.minPrice, scoped.maxPrice, PRICE_MIN, PRICE_MAX),
    );
    setMileageRange(
      parseBoundedRange(scoped.minMileage, scoped.maxMileage, MILEAGE_MIN, MILEAGE_MAX),
    );
    setYearRange(parseYearRange(scoped.minYear, scoped.maxYear));
  }

  function handleResetFilters() {
    makeRef.current = "";
    modelRef.current = "";
    setMake("");
    setCondition("");
    setModel("");
    setRegion("");
    setPriceRange([PRICE_MIN, PRICE_MAX]);
    setMileageRange([MILEAGE_MIN, MILEAGE_MAX]);
    setYearRange([YEAR_MIN, currentYear]);
    if (category) {
      setAdvancedParams({ category });
      return;
    }
    setAdvancedParams({});
    const appliedFilters = Object.entries(initial).some(([key,value]) => value && !["sort", "page", "numericFilterUnits"].includes(key));
    router.push(mode === "instant" && appliedFilters ? demandSearchUrl("/search") : "/search");
  }

  const selectClass = "h-11 rounded-sm border border-border bg-surface-elevated text-text-primary text-sm font-medium";

  return (
    <div className={cn("space-y-4", className)}>
      {/* ---- PRIMARY ROW ---- */}
      <form onSubmit={handleSubmit}>
        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="w-full sm:w-[200px]">
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-text-secondary">
              Make
            </label>
            <Select value={make || "any"} onValueChange={handleMakeChange}>
              <SelectTrigger className={selectClass}>
                <SelectValue placeholder="Any" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Any</SelectItem>
                {makes.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.count !== undefined ? `${m.label} (${m.count})` : m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="w-full sm:w-[200px]">
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-text-secondary">
              Model
            </label>
            <Select
              value={model || "any"}
              onValueChange={handleModelChange}
              disabled={!make}
            >
              <SelectTrigger className={cn(selectClass, !make && "opacity-60")} aria-disabled={!make}>
                <SelectValue placeholder="Any" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  value="any"
                  onPointerDown={() => {
                    modelChangeIsUser.current = true;
                  }}
                  onKeyDown={() => {
                    modelChangeIsUser.current = true;
                  }}
                >
                  Any
                </SelectItem>
                {modelsForMake.map((m) => {
                  const count = modelCountsByMake?.[make]?.[m];
                  return (
                    <SelectItem key={m} value={m}>
                      {count !== undefined ? `${m} (${count})` : m}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>

          {regions.length > 0 && (
            <div className="w-full sm:w-[180px]">
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-text-secondary">
                Location
              </label>
              <Select value={region || "any"} onValueChange={handleRegionChange}>
                <SelectTrigger className={selectClass}>
                  <SelectValue placeholder="Any area" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="any">Any area</SelectItem>
                  {regions.map((r) => (
                    <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <Button type="submit" className="h-11 w-full sm:w-auto rounded-lg px-6 text-sm font-semibold">
            <Search className="h-4 w-4" />
            Search
          </Button>
        </div>
      </form>

      {/* ---- MORE OPTIONS TOGGLE ---- */}
      <div className="flex flex-wrap items-center gap-2 sm:gap-4">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setMoreOptionsOpen((o) => !o)}
          className="text-metallic-400 hover:text-text-primary"
          aria-expanded={moreOptionsOpen}
        >
          More Options
          {moreOptionsOpen
            ? <ChevronUp className="h-3.5 w-3.5" />
            : <ChevronDown className="h-3.5 w-3.5" />}
        </Button>

        {showAdvancedInline && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setModalOpen(true)}
            className="text-metallic-400 hover:text-text-primary"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Advanced Search
          </Button>
        )}
        {quickSearches.length > 0 && (
          <details className="group">
            <summary className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "cursor-pointer list-none text-metallic-400 [&::-webkit-details-marker]:hidden")}>
              Quick searches <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 group-open:rotate-180" />
            </summary>
            <nav aria-label="Quick car searches" className="absolute inset-x-0 z-10 mt-1 flex flex-col rounded-lg border border-border bg-surface p-2 shadow-lg sm:flex-row">
              {quickSearches.map(({ path, heading }) => (
                <Link key={path} href={path} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "min-h-11 justify-start")}>
                  {heading.replace(" for sale", "")}
                </Link>
              ))}
            </nav>
          </details>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleResetFilters}
          className="text-metallic-400 hover:text-text-primary"
        >
          Reset filters
        </Button>
      </div>

      {/* ---- MORE OPTIONS PANEL ---- */}
      {moreOptionsOpen && (
        <div className="space-y-5 rounded-lg border border-border bg-surface p-4 sm:p-5">
          <div role="group" aria-label="Vehicle condition" className="grid grid-cols-3 gap-2">
            {([
              { value: "", label: "All" },
              { value: "NEW", label: "New" },
              { value: "USED", label: "Used" },
            ] as const).map((option) => (
              <Button
                key={option.value}
                type="button"
                variant={condition === option.value ? "energy" : "ghost"}
                aria-pressed={condition === option.value}
                className={cn("h-11 min-w-0 px-3 text-sm", condition !== option.value && "border border-border")}
                onClick={() => {
                  setCondition(option.value);
                  instantNav({ condition: option.value || undefined });
                }}
              >
                {option.label}
              </Button>
            ))}
          </div>
          <RangeSlider
            label="Price Range"
            min={PRICE_MIN}
            max={PRICE_MAX}
            step={PRICE_STEP}
            value={priceRange}
            onValueChange={setPriceRange}
            onValueCommit={handlePriceCommit}
            formatValue={(v) => `£${v.toLocaleString("en-GB")}`}
            scale="logarithmic"
          />
          <RangeSlider
            label="Mileage Range"
            min={MILEAGE_MIN}
            max={MILEAGE_MAX}
            step={MILEAGE_STEP}
            value={mileageRange}
            onValueChange={setMileageRange}
            onValueCommit={handleMileageCommit}
            formatValue={(v) => `${v.toLocaleString("en-GB")} mi`}
          />
          <RangeSlider
            label="Year"
            min={YEAR_MIN}
            max={currentYear}
            step={1}
            value={yearRange}
            onValueChange={setYearRange}
            onValueCommit={handleYearCommit}
            formatValue={String}
          />
        </div>
      )}

      {/* ---- ADVANCED SEARCH MODAL ---- */}
      <AdvancedSearchModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        makes={makes}
        modelsByMake={modelsByMake}
        modelCountsByMake={modelCountsByMake}
        categories={categories}
        regions={regions}
        initial={mode === "instant" ? initial : getAllParams()}
        onApply={handleAdvancedApply}
      />
    </div>
  );
}
