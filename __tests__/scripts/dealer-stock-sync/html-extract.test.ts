import { describe, expect, it } from "vitest";
import {
  discoverStockPageUrls,
  extractAutowebListings,
  nextAutowebPageUrl,
  sequentialStockPageUrls,
  stockPageQueue,
} from "../../../scripts/dealer-stock-sync/connectors/html-extract";
import {
  extractBudgetInventoryCards,
  extractCdinvCards,
  extractDwCarViews,
  extractSelectPropertyListings,
  extractSnccCarItems,
  extractDragon2000Stocklist,
  extractTdInventoryCards,
  parseYearMakeModel,
} from "../../../scripts/dealer-stock-sync/connectors/named-html";
import {
  extractBettridgeMotorCards,
  extractDealerWebsitesCards,
  extractDetailSpecs,
  extractFranklinsListBoxes,
  extractKingswoodPreowned,
  extractManxVehicleCards,
  extractRexSalesBoxes,
  extractClickDealerListings,
  extractPhilShawProducts,
  extractSwiftBskCards,
} from "../../../scripts/dealer-stock-sync/connectors/named-html-more";
import { mapReconciledVehicle } from "../../../scripts/dealer-stock-sync/map-listing";
import { autowebConnector } from "../../../scripts/dealer-stock-sync/connectors/autoweb";
import { emptyVehicle } from "../../../scripts/dealer-stock-sync/connectors/contract";
import { normalizeWebsiteVehicle } from "../../../scripts/dealer-stock-sync/connectors/website-source";
import {
  extractGalleryFromHtml,
  extractNetDirectorGalleryFromHtml,
  extractNextInventoryGalleryFromHtml,
  extractSwiftGalleryFromHtml,
  extractWebsiteDetailImages,
} from "../../../scripts/dealer-stock-sync/html-media";
import { encodeNetDirectorImageUrl } from "../../../scripts/dealer-stock-sync/image-urls";
import { extractGalleryFromHtml as extractOceanHtml } from "../../../scripts/import-ocean-inventory/classic";
import { parseNetDirectorVehicle } from "../../../scripts/dealer-stock-sync/connectors/netdirector/normalize";
import { getDealer } from "../../../scripts/dealer-stock-sync/registry";
import { dealerFixture } from "./fixtures";

function nextInventoryPage(pageProps: unknown, extraHtml = "") {
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps },
  })}</script>${extraHtml}`;
}

const AUTOWEB_CARD = `
<div class="us-result-grid flexi-height_child radius" data-vehicle-id="21911132">
  <a href="/used/fiat/500/120th-special-edition/kirk-michael/isle-of-man/21911132" data-title="2019 (19) Fiat 500">2019 (19) Fiat 500</a>
  <div class="us-result-price"><div class="Price"><strong> £7,695 </strong></div></div>
  <div class="us-result-spec"><span class="us-result-spec-name">Gearbox:</span><strong>Manual</strong></div>
  <div class="us-result-spec"><span class="us-result-spec-name">Bodystyle:</span><strong>Hatchback</strong></div>
  <div class="us-result-spec"><span class="us-result-spec-name">Fuel Type:</span><strong>Petrol</strong></div>
  <div class="us-result-spec"><span class="us-result-spec-name">Engine Size:</span><strong>1200 cc </strong></div>
  <div class="us-result-spec"><span class="us-result-spec-name">Mileage:</span><strong>44,600 miles</strong></div>
</div>
<a href="/used-cars/page/2">Next</a>
`;

describe("Autoweb HTML extract", () => {
  it.each([
    ["2022 (22) CITROËN C3 Aircross", "C3 Aircross"],
    ["2019 (19) CITROËN Grand C4 SpaceTourer", "Grand C4 SpaceTourer"],
  ])("retains the accented make in a BCC card titled %s", (title, model) => {
    const html = AUTOWEB_CARD.replaceAll("2019 (19) Fiat 500", title);
    expect(extractAutowebListings(html, "https://www.bcccars.im")).toEqual([
      expect.objectContaining({ make: "CITROËN", model, price: 7695 }),
    ]);
  });

  it("parses Autoweb result cards into importable vehicles", () => {
    const cards = extractAutowebListings(AUTOWEB_CARD, "https://www.bcccars.im");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      sourceVehicleId: "21911132",
      year: 2019,
      make: "Fiat",
      model: "500",
      price: 7695,
      mileage: "44,600 miles",
      fuel: "Petrol",
      transmission: "Manual",
    });
    expect(nextAutowebPageUrl(AUTOWEB_CARD, "https://www.bcccars.im", 1)).toBe(
      "https://www.bcccars.im/used-cars/page/2",
    );

    const dealer = dealerFixture({ key: "bcc-cars", connectorKey: "autoweb" });
    const vehicle = normalizeWebsiteVehicle(cards[0], {
      dealer,
      source: dealer.sources[0]!,
    });
    expect(vehicle?.sourceVehicleId).toBe("21911132");
    expect(vehicle?.mileage).toBe(44600);
    expect(vehicle?.pricePence).toBe(769500);
    const mapped = mapReconciledVehicle({
      identityKey: "sourceVehicleId:21911132",
      identityKind: "sourceVehicleId",
      sources: ["used-cars"],
      preferredSource: "used-cars",
      vehicle: vehicle!,
      priceMismatch: false,
      identityConflict: false,
      conflictReason: null,
      contentHash: "x",
    });
    expect(mapped.listing).not.toBeNull();
  });
});

describe("named HTML extractors", () => {
  it("preserves the dealer's commercial classification for BCC stock", () => {
    const commercial = AUTOWEB_CARD.replace("Hatchback", "Commercial");
    const origin = "https://www.bcccars.im";
    expect(extractAutowebListings(commercial, origin)[0]).toMatchObject({
      bodyType: "Commercial",
      vehicleType: "commercial",
    });
    expect(extractAutowebListings(AUTOWEB_CARD, origin)[0]).not.toHaveProperty("vehicleType");
  });

  it("reads Manx stock card pricing and ignores unrelated sold navigation", () => {
    const card = '<div class="vehicle" data-finance="{&quot;Price&quot;:23595,&quot;Type&quot;:&quot;Van&quot;,&quot;VRM&quot;:&quot;TBC&quot;}">' +
      '<a href="/vehicle/volkswagen-caddy"><div id="makemodel"><h3>Volkswagen Caddy</h3></div></a>' +
      "<div class='price '><text>&pound;</text>23,595</div></div><footer>Sold vehicles | POA</footer>";
    const parse = (html: string) => extractManxVehicleCards(html, "https://www.manxcarstore.com")[0];
    for (const [flag, expected] of [[true, "NEW"], [false, "USED"]] as const) {
      expect(parse(card.replace("&quot;Price&quot;", `&quot;IsNew&quot;:${flag},&quot;Price&quot;`))?.condition).toBe(expected);
    }
    expect(parse(card)).toMatchObject({ price: 23595, isPoa: false, availability: "available", vehicleType: "Van", registration: null });
    expect(parse(card.replace("<text>&pound;</text>23,595", "Reserved"))).toMatchObject({ availability: "reserved" });
  });

  it("splits year/make/model including two-word makes", () => {
    expect(parseYearMakeModel("2022 Land Rover Defender 110")).toMatchObject({
      year: 2022,
      make: "Land Rover",
      model: "Defender 110",
    });
  });

  it("parses MotorX cdinv cards", () => {
    const html = `
      <a class="cdinv-card" href="https://motorx.im/car/2014-hyundai-ix35-crdi/">
        <span class="cdinv-badge">2014</span>
        <div class="cdinv-card__price-badge">£5,495</div>
        <div class="cdinv-card__title">2014 Hyundai IX35 CRDI</div>
        <span class="cdinv-chip">61,000 miles</span>
      </a>`;
    const cards = extractCdinvCards(html, "https://motorx.im");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      year: 2014,
      make: "Hyundai",
      model: "IX35 CRDI",
      price: 5495,
      mileage: 61000,
    });
  });

  it("parses Select property listings", () => {
    const html = `
      <div class="property-listing">
        <a href="/isle-of-man-used-cars/5803/2020-mercedes-e-sprinter">x</a>
        <h4 class="media-heading">
          <a href="/isle-of-man-used-cars/5803/2020-mercedes-e-sprinter">2020 MERCEDES E-SPRINTER L2<small>£ 9,995.00 </small></a>
        </h4>
        <p>ONLY 31,635 Miles with Full Service History</p>
      </div>`;
    const cards = extractSelectPropertyListings(html, "http://www.selectcarsales.co.im");
    expect(cards[0]).toMatchObject({
      year: 2020,
      make: "MERCEDES",
      model: "E-SPRINTER L2",
      price: 9995,
      mileage: 31635,
      sourceVehicleId: "5803",
    });
  });

  it("retains camper identity when a long ClickDealer title cannot fit its derivative", () => {
    const title = "2018 VOLKSWAGEN TRANSPORTER 2.0 TDI T28 4 Berth Camper Van " + "Long source details ".repeat(15);
    const [row] = extractClickDealerListings(`<script>var modelItems=[[1,2,'TRANSPORTER']]; function next(){}</script><div class="listing veh-8219839"><a href="/used-vw-8219839"></a><div class="results-summary__title">${title}</div><span class="results-spec__label">Year</span><span class="results-spec__stat">2018</span></div>`, "https://www.mikesmotors.im");
    expect(row).toMatchObject({ model: "TRANSPORTER", derivative: null, description: title.trim(), vehicleType: "motorhome" });
  });

  it("parses DW car-view cards and SNCC new-price rows", () => {
    const dw = extractDwCarViews(
      `<div class="car-view1-wrapper">
        <div class="txt1">Dacia DUSTER 1.3 TCe Extreme</div>
        <div class="txt6">In Stock - &pound;15350.00</div>
        <div class="txt5">11000 Miles</div>
        <div class="txt6">2024 / Manual / Petrol</div>
        <a href="details_00625.html">VIEW</a>
      </div>`,
      "https://www.dwcars.info",
    );
    expect(dw[0]).toMatchObject({ make: "Dacia", model: "DUSTER", derivative: "1.3 TCe Extreme", year: 2024, price: 15350, mileage: 11000 });

    const sncc = extractSnccCarItems(
      `<li><i class="fas fa-calendar-alt"></i> 2022</li>
       <li><i class="glyph-icon flaticon-gas-station"></i> 23323</li>
       <a href="https://sncc.im/cars/2022-land-rover-defender-110-2-0/">2022 Land Rover Defender 110 2.0</a>
       <div class="price car-price">
         <bdi class="old-price"><span class="currency">&pound;</span>69,995.00</bdi>
         <bdi class="new-price"><span class="currency">&pound;</span>59,995.00</bdi>
       </div>`,
      "https://sncc.im",
    );
    expect(sncc[0]).toMatchObject({
      year: 2022,
      make: "Land Rover",
      model: "Defender 110 2.0",
      price: 59995,
      mileage: 23323,
    });
  });

  it("parses TD slug cards and Budget uuid cards", () => {
    const td = extractTdInventoryCards(
      `<a href="/inventory/2019-bmw-3-series-330i-m-sport"><h3>BMW 3 Series</h3><p class="line-clamp-2">330i M Sport</p><div>£24,990</div><span>2019</span><span>50,139 miles</span></a>`,
      "https://www.tdcar.im",
    );
    expect(td[0]).toMatchObject({ make: "BMW", model: "3 Series", year: 2019, price: 24990, mileage: 50139 });

    const tdUuid = extractTdInventoryCards(
      `<a href="/inventory/73b87fae-ba7e-48ba-a587-d09aa6fe954f"><h3>2018 Audi A3</h3><span>44,000 miles</span><div>£12,995</div></a>`,
      "https://www.tdcar.im",
    );
    expect(tdUuid[0]).toMatchObject({ make: "Audi", model: "A3", year: 2018, mileage: 44000, price: 12995 });

    const tdNamed = extractTdInventoryCards(
      `<a href="/inventory/suzuki-vitara"><h3>Suzuki Vitara</h3><span>2016</span><span>70,800 miles</span><div>£7,895</div></a>`,
      "https://www.tdcar.im",
    );
    expect(tdNamed[0]).toMatchObject({ make: "Suzuki", model: "Vitara", year: 2016, mileage: 70800, price: 7895 });

    const budget = extractBudgetInventoryCards(
      `<a href="/inventory/73b87fae-ba7e-48ba-a587-d09aa6fe954f"><div>£<!-- -->5,495</div><h2>HYUNDAI <!-- -->IX35 PREMIUM 4x4</h2><span>2012</span><span>68,000<!-- --> miles</span></a>`,
      "https://www.budgetcars.im",
    );
    expect(budget[0]).toMatchObject({
      make: "HYUNDAI",
      model: "IX35 PREMIUM 4x4",
      year: 2012,
      price: 5495,
      mileage: 68000,
    });
  });

  it("parses Dragon2000 stocklist cards", () => {
    const cards = extractDragon2000Stocklist(
      `<div class="stocklist-vehicle vehicle_card_style_global_5">
        <a href="https://bvsvehicles.com/vehicle-details/used-mercedes-benz-glb-u2266/" title="View Mercedes-Benz GLB"></a>
        <img src="https://img.cdn.dragon2000.net/C3656/U2266/IMG_1200-medium.jpg" alt="2021 Mercedes-Benz GLB Image 1">
        <button data-stock-nr="U2266"></button>
        <h4 class="variant">GLB200 AMG Line</h4>
        <li class="modelYear">2021</li>
        <li class="mileageText">58,000 Mls</li>
        <div class="price priceTextBasic">£24,995</div>
      </div>`,
      "https://bvsvehicles.com",
    );
    expect(cards[0]).toMatchObject({
      year: 2021,
      make: "Mercedes-Benz",
      model: "GLB",
      price: 24995,
      mileage: 58000,
      sourceVehicleId: "U2266",
    });
  });

  it("parses current Manx Car Warehouse cards", () => {
    const cards = extractManxVehicleCards(
      `<div class="vehicle" data-finance="{&quot;Id&quot;:&quot;c8ca8591-1830-4e18-b028-b48500c71462&quot;,&quot;Price&quot;:24995.0,&quot;ImageUrl&quot;:&quot;https://smgmedia.blob.core.windows.net/images/130519/1024/renault-5.jpg&quot;,&quot;RegDate&quot;:&quot;2026-03-19T00:00:00&quot;,&quot;VRM&quot;:null,&quot;Mileage&quot;:2111}">
        <div class="card text-bg-card h-100">
          <a href="/renault-5-iconic-e-tech-ev-in-ballasalla-isle-of-man-c8ca8591-1830-4e18-b028-b48500c71462">
            <div id="makemodel">
              <h3 class="mb-1 text-truncate">Renault 5</h3>
              <h4 class="fs-6 mb-0 opacity-75 text-truncate">Iconic + E-Tech EV</h4>
            </div>
          </a>
          <div class='price '><span>£24,995</span></div>
        </div>
      </div>
      <div class="vehicle" data-finance="">
        <div class="card text-bg-card h-100">
          <a href="/hyundai-i10-se-connect-mpi-auto-in-ballasalla-isle-of-man-b34af281-2cef-4bc6-8a04-b4cd01285672">
            <div id="makemodel">
              <h3>Hyundai i10</h3>
              <h4>SE Connect MPI Auto</h4>
            </div>
          </a>
          <div class='price reserved'><span>Reserved</span></div>
        </div>
      </div>`,
      "https://www.manxcarwarehouse.im",
    );

    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({
      sourceVehicleId: "c8ca8591-1830-4e18-b028-b48500c71462",
      url: "https://www.manxcarwarehouse.im/renault-5-iconic-e-tech-ev-in-ballasalla-isle-of-man-c8ca8591-1830-4e18-b028-b48500c71462",
      make: "Renault",
      model: "5",
      derivative: "Iconic + E-Tech EV",
      year: 2026,
      price: 24995,
      mileage: 2111,
      image: "https://smgmedia.blob.core.windows.net/images/130519/1024/renault-5.jpg",
    });
    expect(cards[1]).toMatchObject({
      sourceVehicleId: "b34af281-2cef-4bc6-8a04-b4cd01285672",
      make: "Hyundai",
      model: "i10",
      derivative: "SE Connect MPI Auto",
      price: null,
      isPoa: true,
    });
  });

  it("parses Franklins, Manx, Kingswood, Rex, Ingear and Bettridge cards", () => {
    const franklins = extractFranklinsListBoxes(
      `<div class="list-box-wrapper grid-view">
        <div class="view-car-details"><h2><strong>MERCEDES-BENZ</strong> A CLASS</h2><h3>Saloon 2.0 A35 AMG (2019)</h3></div>
        <ul><li title='Miles'>30,850 Miles</li><li title='Fuel'>Petrol</li></ul>
        <a href="https://www.franklins.co.im/cars/mercedes-benz/aclass/2.0-a35-amg/1591090/">VIEW</a>
        <div class="car-actual-price">&pound;22,999</div>
      </div>`,
      "https://www.franklins.co.im",
    );
    expect(franklins[0]).toMatchObject({ make: "MERCEDES-BENZ", model: "A CLASS", year: 2019, price: 22999, mileage: 30850 });

    const manx = extractManxVehicleCards(
      `<div class="card text-bg-primary h-100 vehicle">
        <div class="card-body" data-finance="{&quot;Id&quot;:&quot;abc-1&quot;,&quot;Price&quot;:16995.0,&quot;RegDate&quot;:&quot;2025-06-30T00:00:00&quot;,&quot;VRM&quot;:&quot;TMN632E&quot;,&quot;Mileage&quot;:5125}">
          <a href="/vehicle/toyota-aygo-x-in-isle-of-man-abc-1">
            <div class="makemodel">Toyota Aygo</div>
            <div class="version">X 1.0</div>
            <div class="price">£16,995</div>
          </a>
        </div>
      </div>`,
      "https://www.manxcarstore.com",
    );
    expect(manx[0]).toMatchObject({ make: "Toyota", model: "Aygo", year: 2025, price: 16995, mileage: 5125, registration: "TMN632E" });

    const kingswood = extractKingswoodPreowned(
      `<div class="showroom-preowned-cars-container">
        <a href="https://www.kingswood-honda.com/preowned-cars/2025-honda-crv-hybrid/">x</a>
        <h3>2025 Honda CRV 2.0 i-MMD Hybrid</h3>
        <h3 class="price">£39,950</h3>
      </div>`,
      "https://www.kingswood-honda.com",
    );
    expect(kingswood[0]).toMatchObject({ year: 2025, make: "Honda", model: "CRV 2.0 i-MMD Hybrid", price: 39950 });

    const rex = extractRexSalesBoxes(
      `<div class="vehicles-list" id="latest-vehicles">
        <a class="box" href="/sales/volkswagen-golf-2-0-tsi-gti-dsg">
          FOR SALE - <strong>&pound;32,999</strong>
          <h2>Volkswagen Golf 2.0 TSI GTI 5dr DSG</h2>
        </a>
      </div>`,
      "https://www.rexmotorcompany.im",
    );
    expect(rex[0]).toMatchObject({ make: "Volkswagen", model: "Golf 2.0 TSI GTI 5dr DSG", price: 32999 });

    const ingear = extractDealerWebsitesCards(
      `<a href="https://www.ingearcarsales.co.uk/vehicle/37c56fd27694722ea557bb83c8f9244d">
        <h2 class="make-model font-s">Toyota Yaris</h2>
        <span class="derivative font-xxs">2023 - 1.5 GR Sport</span>
        <div class="vehicle-make-model p15"></div>
        <span class="vehicle-price"><span class="totalPrice">&pound;18,795</span></span>
        <li class="r25">15,000 Miles</li>
      </a>`,
      "https://www.ingearcarsales.co.uk",
    );
    expect(ingear[0]).toMatchObject({ make: "Toyota", model: "Yaris", year: 2023, price: 18795, mileage: 15000 });

    const bettridge = extractBettridgeMotorCards(
      `<h2><span>Peugeot </span>2008 Pure Tech 130 GT</h2>
       <span class="price blue_grad">£17,995</span>
       <div class="details">
         <span class='detail year'><i><span>Year</span></i>2023</span>
         <span class='detail mileage'><i><span>Mileage</span></i>12000</span>
       </div>
       <link rel="canonical" href="https://www.bettridges.com/motor/2008-pure-tech-130-gt/" />`,
      "https://www.bettridges.com",
    );
    expect(bettridge[0]).toMatchObject({ make: "Peugeot", model: "2008 Pure Tech 130 GT", year: 2023, mileage: 12000, price: 17995 });

    const clickDealer = extractClickDealerListings(
      `<div class="results-vehicleresults grid-view">
        <div class="listing veh-loc-1 veh-7756678">
          <a href="/used-mercedes-benz-coachman-castletown-isle-of-man-7756678" title="2023 MERCEDES-BENZ COACHMAN Kabe">x</a>
          <div class="price">£93,995</div>
          <div class="results-summary__title">2023 MERCEDES-BENZ COACHMAN Kabe 545</div>
          <span class="results-spec__label">Year</span><span class="results-spec__stat">2023</span>
          <span class="results-spec__label">Mileage</span><span class="results-spec__stat">264 miles</span>
          <span class="results-spec__label">Fuel Type</span><span class="results-spec__stat">Diesel</span>
        </div>
      </div>`,
      "https://www.mikesmotors.im",
    );
    expect(clickDealer[0]).toMatchObject({
      year: 2023,
      make: "MERCEDES-BENZ",
      model: "COACHMAN Kabe 545",
      price: 93995,
      mileage: 264,
      sourceVehicleId: "7756678",
    });

    const swift = extractSwiftBskCards(
      `<bsk-vehicle-card theme="bp" id="car_79184928">
        <bsk-vehicle-card-img url="/used-vehicle-details/used-mercedes-benz-glb/id-79184928/" manufacturer="Mercedes-Benz" model="GLB" price="24,450" stockid="79184928"></bsk-vehicle-card-img>
        <bsk-shortlist-local-heart data="{'mileage' : '29,000','fuelType' : 'Petrol','transmission' : 'Automatic'}"></bsk-shortlist-local-heart>
        <bsk-vehicle-card-titles manufacturer="Mercedes-Benz" model="GLB" regyear="2021"></bsk-vehicle-card-titles>
      </bsk-vehicle-card>`,
      "https://swiftmotors.net",
    );
    expect(swift[0]).toMatchObject({
      make: "Mercedes-Benz",
      model: "GLB",
      year: 2021,
      price: 24450,
      mileage: 29000,
      sourceVehicleId: "79184928",
    });

    const philShaw = extractPhilShawProducts(
      `<div class="u-products-item" data-product-id="5" data-product="{&quot;id&quot;:&quot;5&quot;,&quot;title&quot;:&quot;BMW F800-GT Sport Touring Motorcycle&quot;,&quot;description&quot;:&quot;First Registered: 2013(Nov) Mileage: 20,000 Miles only&quot;}">
        <div class="u-price"> £3,995 </div>
      </div>`,
      "https://www.philshawvehicles.im",
    );
    expect(philShaw[0]).toMatchObject({
      make: "BMW",
      model: "F800-GT Sport Touring Motorcycle",
      year: 2013,
      mileage: 20000,
      price: 3995,
      sourceVehicleId: "5",
    });

    expect(
      extractDetailSpecs(
        `<li class="car_year"><span>Year</span> <strong class="text-right">2022</strong></li>
         <li class="car_mileage"><span>Mileage</span> <strong class="text-right">23323</strong></li>`,
        "https://sncc.im/cars/2022-land-rover-defender/",
      ),
    ).toMatchObject({ year: 2022, mileage: 23323 });
    expect(
      extractDetailSpecs(
        `<p>A 2018 example finished with Sport Chrono. With just 30,500 miles covered, it presents well.</p>`,
        "https://www.rexmotorcompany.im/sales/porsche-macan-gts-5dr-pdk",
      ),
    ).toMatchObject({ year: 2018, mileage: 30500 });
    expect(
      extractDetailSpecs(
        `<p>This GTI previously described 40,000 miles.</p>
         <ul><li>44,000 miles<br/></li><li>DSG gearbox</li></ul>`,
        "https://www.rexmotorcompany.im/sales/volkswagen-golf",
      ),
    ).toMatchObject({ mileage: 44000 });
    expect(
      extractDetailSpecs(
        `<li><span>Reg</span> 2023 (23)</li><li><span>Odometer</span> 11,987 mi</li>`,
        "https://www.manxcarwarehouse.im/hyundai-i10-b34af281-2cef-4bc6-8a04-b4cd01285672",
      ),
    ).toMatchObject({ year: 2023, mileage: 11987 });
    expect(
      extractDetailSpecs(
        `<span>Registration</span><span>Fuel Type</span>`,
        "https://swiftmotors.net/used-vehicle-details/id-1/",
      ).registration,
    ).toBeNull();
  });

  it("discovers Click Dealer and Swift pagination URLs", () => {
    expect(
      discoverStockPageUrls(
        `<a href="/used-cars/2">2</a><a href='/used-vans/3'>3</a>`,
        "https://www.mikesmotors.im/used-cars",
      ),
    ).toEqual(["https://www.mikesmotors.im/used-cars/2", "https://www.mikesmotors.im/used-vans/3"]);
    expect(
      discoverStockPageUrls(
        `<a href="/used-vehicles/page-2/default/-1/-1.aspx">Next</a>`,
        "https://swiftmotors.net/used-vehicles/",
      ),
    ).toEqual(["https://swiftmotors.net/used-vehicles/page-2/default/-1/-1.aspx"]);
    expect(sequentialStockPageUrls("https://www.mikesmotors.im/used-cars", 3)).toEqual([
      "https://www.mikesmotors.im/used-cars/2",
      "https://www.mikesmotors.im/used-cars/3",
    ]);
    expect(stockPageQueue("", "https://www.mikesmotors.im/used-cars", "https://www.mikesmotors.im/used-cars", 3)).toEqual(
      ["https://www.mikesmotors.im/used-cars/2", "https://www.mikesmotors.im/used-cars/3"],
    );
    expect(
      discoverStockPageUrls(
        `<a href="/inventory?page=1">1</a><a href="/inventory?page=2">2</a>`,
        "https://www.tdcar.im/inventory",
      ),
    ).toEqual(["https://www.tdcar.im/inventory?page=2"]);
  });

  it("extracts only the owning vehicle images from a Swift detail gallery", () => {
    const html = `
      <meta property="og:image" content="https://bluesky.cdn.imgeng.in/cogstock-images/own-1.jpg?imgeng=/w_500/">
      <bsk-gallery images="own-1.jpg,own-2.jpg,own-3.jpg"></bsk-gallery>
      <style>.hours { background-image: url("https://swiftmotors.net/images/location.jpg"); }</style>
      <bsk-vehicle-card img-src="https://bluesky.cdn.imgeng.in/cogstock-images/related-1.jpg"></bsk-vehicle-card>
      <img src="https://swiftmotors.net/images/noimage.jpg">
    `;

    expect(extractSwiftGalleryFromHtml(html, "https://swiftmotors.net")).toEqual([
      "https://bluesky.cdn.imgeng.in/cogstock-images/own-1.jpg",
      "https://bluesky.cdn.imgeng.in/cogstock-images/own-2.jpg",
      "https://bluesky.cdn.imgeng.in/cogstock-images/own-3.jpg",
    ]);
    expect(
      extractWebsiteDetailImages(html, "https://swiftmotors.net", {
        dealerKey: "swift-motors",
        detailUrl: "https://swiftmotors.net/used-vehicle-details/used-mercedes-benz-glb/id-79184928/",
      }),
    ).toEqual([
      "https://bluesky.cdn.imgeng.in/cogstock-images/own-1.jpg",
      "https://bluesky.cdn.imgeng.in/cogstock-images/own-2.jpg",
      "https://bluesky.cdn.imgeng.in/cogstock-images/own-3.jpg",
    ]);
  });

  it("extracts BCC lazy owner images and Select extensionless gallery endpoints", () => {
    const bccHtml = `
      <header><img src="/media/images/164217270/p2255.bcc-isle-of-man.png"></header>
      <div class="media-gallery">
        <img src="/media/images/211573686/p0.maxus-deliver-3-electric-commercial.jpg">
        <img data-src="/media/images/211573691/p0.maxus-deliver-3-electric-commercial.jpg">
      </div>
      <section><h2>Similar vehicles</h2>
        <img src="/media/images/999999999/p0.related-car.jpg">
      </section>
    `;
    expect(
      extractWebsiteDetailImages(bccHtml, "https://www.bcccars.im", {
        dealerKey: "bcc-cars",
        detailUrl: "https://www.bcccars.im/used/maxus/deliver-3/21906716",
      }),
    ).toEqual([
      "https://www.bcccars.im/media/images/211573686/p0.maxus-deliver-3-electric-commercial.jpg",
      "https://www.bcccars.im/media/images/211573691/p0.maxus-deliver-3-electric-commercial.jpg",
    ]);

    const selectHtml = `
      <div class="vehicle-gallery">
        <img src="/Home/Image/12292?size=thumb">
        <img src="/Home/Image/12292">
        <img src="/Home/Image/12288">
      </div>
      <section><h2>Related vehicles</h2><img src="/Home/Image/99999"></section>
    `;
    expect(
      extractWebsiteDetailImages(selectHtml, "http://www.selectcarsales.co.im", {
        dealerKey: "select-car-sales",
        detailUrl: "http://www.selectcarsales.co.im/isle-of-man-used-cars/5811/ford-fiesta",
      }),
    ).toEqual([
      "http://www.selectcarsales.co.im/Home/Image/12292",
      "http://www.selectcarsales.co.im/Home/Image/12288",
    ]);
  });

  it("enriches BCC Autoweb list records from their detail galleries", async () => {
    const dealer = getDealer("bcc-cars");
    const source = dealer.sources[0]!;
    const detailUrl =
      "https://www.bcccars.im/used/maxus/deliver-3/90kw-h1-van-35kwh-auto/kirk-michael/isle-of-man/21906716";
    const context = {
      dealer,
      source,
      fetchImpl: async () =>
        new Response(`
          <div class="media-gallery">
            <img src="/media/images/211573686/p0.maxus-deliver-3-electric-commercial.jpg">
            <img data-src="/media/images/211573691/p0.maxus-deliver-3-electric-commercial.jpg">
          </div>
        `),
    };
    const result = await autowebConnector.fetchDetails(context, [
      emptyVehicle(context, {
        sourceVehicleId: "21906716",
        detailUrl,
      }),
    ]);

    expect(result.detailMissing).toBe(0);
    expect(result.vehicles[0]?.imageUrls).toEqual([
      "https://www.bcccars.im/media/images/211573686/p0.maxus-deliver-3-electric-commercial.jpg",
      "https://www.bcccars.im/media/images/211573691/p0.maxus-deliver-3-electric-commercial.jpg",
    ]);
  });

  it("keeps TD and Budget Next inventory owner galleries and drops related stock", () => {
    const tdHtml = nextInventoryPage(
      {
        vehicle: {
          slug: "2019-bmw-3-series-330i-m-sport",
          url: "/inventory/2019-bmw-3-series-330i-m-sport",
          make: "BMW",
          model: "3 Series",
          images: [
            "https://cdn.tdcar.im/bmw-1.jpg",
            "https://cdn.tdcar.im/bmw-2.jpg",
            "https://cdn.tdcar.im/bmw-3.jpg",
          ],
        },
        relatedVehicles: [
          {
            slug: "2018-audi-a3",
            url: "/inventory/2018-audi-a3",
            images: ["https://cdn.tdcar.im/audi-related.jpg"],
          },
        ],
      },
      `<img src="https://cdn.tdcar.im/audi-related.jpg"><img src="https://cdn.tdcar.im/site-banner.jpg">`,
    );
    const tdUrl = "https://www.tdcar.im/inventory/2019-bmw-3-series-330i-m-sport";
    expect(extractNextInventoryGalleryFromHtml(tdHtml, "https://www.tdcar.im", tdUrl)).toEqual([
      "https://cdn.tdcar.im/bmw-1.jpg",
      "https://cdn.tdcar.im/bmw-2.jpg",
      "https://cdn.tdcar.im/bmw-3.jpg",
    ]);
    expect(
      extractWebsiteDetailImages(tdHtml, "https://www.tdcar.im", {
        dealerKey: "td-car-centre",
        detailUrl: tdUrl,
      }),
    ).toEqual([
      "https://cdn.tdcar.im/bmw-1.jpg",
      "https://cdn.tdcar.im/bmw-2.jpg",
      "https://cdn.tdcar.im/bmw-3.jpg",
    ]);
    expect(extractGalleryFromHtml(tdHtml, "https://www.tdcar.im")).toEqual(
      expect.arrayContaining([
        "https://cdn.tdcar.im/bmw-1.jpg",
        "https://cdn.tdcar.im/audi-related.jpg",
      ]),
    );

    const budgetHtml = nextInventoryPage({
      vehicle: {
        id: "73b87fae-ba7e-48ba-a587-d09aa6fe954f",
        url: "/inventory/73b87fae-ba7e-48ba-a587-d09aa6fe954f",
        images: [
          { url: "https://cdn.budgetcars.im/owner-1.jpg" },
          { src: "https://cdn.budgetcars.im/owner-2.jpg" },
        ],
      },
      relatedVehicles: [
        {
          id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          images: ["https://cdn.budgetcars.im/related.jpg"],
        },
      ],
    });
    expect(
      extractWebsiteDetailImages(budgetHtml, "https://www.budgetcars.im", {
        dealerKey: "budget-cars-isle-of-man",
        detailUrl: "https://www.budgetcars.im/inventory/73b87fae-ba7e-48ba-a587-d09aa6fe954f",
      }),
    ).toEqual(["https://cdn.budgetcars.im/owner-1.jpg", "https://cdn.budgetcars.im/owner-2.jpg"]);
  });

  it("returns no Next inventory gallery when multiple records match the detail", () => {
    const html = nextInventoryPage({
      listings: [
        {
          slug: "ford-focus-extra",
          images: ["https://cdn.tdcar.im/first.jpg"],
        },
        {
          slug: "vw-ford-focus-extra",
          images: ["https://cdn.tdcar.im/second.jpg"],
        },
      ],
    });
    const detailUrl = "https://www.tdcar.im/inventory/ford-focus";
    expect(extractNextInventoryGalleryFromHtml(html, "https://www.tdcar.im", detailUrl)).toEqual([]);
    expect(
      extractWebsiteDetailImages(html, "https://www.tdcar.im", {
        dealerKey: "td-car-centre",
        detailUrl,
      }),
    ).toEqual([]);
  });

  it("filters Athol coming-soon and Ocean no-image-stock placeholders", () => {
    expect(
      extractGalleryFromHtml(`
        <img src="https://www.athol.im/media/coming-soon.jpg" />
        <img src="https://s3-eu-west-1.amazonaws.com/nd-stock-ireland-production/ndstock/kia-real.jpg" />
      `),
    ).toEqual(["https://s3-eu-west-1.amazonaws.com/nd-stock-ireland-production/ndstock/kia-real.jpg"]);
    expect(
      parseNetDirectorVehicle({
        manufacturer: "Kia",
        model: "Sportage",
        images: [
          "https://www.athol.im/media/coming_soon.png",
          "https://s3-eu-west-1.amazonaws.com/nd-stock-ireland-production/ndstock/kia-real.jpg",
        ],
      })?.imageUrls,
    ).toEqual(["https://s3-eu-west-1.amazonaws.com/nd-stock-ireland-production/ndstock/kia-real.jpg"]);
    expect(
      extractOceanHtml(`
        <img src="https://s3-eu-west-1.amazonaws.com/nd-stock-ireland-production/ndstock/no-image-stock.jpg" />
        <img src="https://s3-eu-west-1.amazonaws.com/nd-stock-ireland-production/ndstock/focus.jpg" />
      `),
    ).toEqual(["https://s3-eu-west-1.amazonaws.com/nd-stock-ireland-production/ndstock/focus.jpg"]);
  });

  it("keeps NetDirector owner gallery order and drops related stock chrome", () => {
    const ownerOne = encodeNetDirectorImageUrl({ key: "ndstock/owner-1.jpg" });
    const ownerTwo = encodeNetDirectorImageUrl({ key: "ndstock/owner-2.jpg" });
    const related = encodeNetDirectorImageUrl({ key: "ndstock/related.jpg" });
    const html = `
      <img src="${ownerOne}" />
      <img src="${ownerTwo}" />
      <h2>Similar vehicles</h2>
      <img src="${related}" />
    `;
    expect(extractNetDirectorGalleryFromHtml(html)).toEqual([ownerOne, ownerTwo]);
  });
});
