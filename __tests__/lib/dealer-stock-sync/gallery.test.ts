/* @vitest-environment node */
import { bccPhotos, manxPhotos } from "@/scripts/dealer-stock-sync/connectors/website-source";
import { syncListingImagesSchema } from "@/lib/validations/listing";
import { RemoteImageUnavailableError } from "@/lib/images/remote-image-error";
import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { matchesRepairRecord, indexLegacyPhotos, collectGallery, managedGallery, matchedListing, summarizeGallery, type Gallery } from "@/lib/dealer-stock-sync/gallery";
import { getSellerListingPhotoLimit, getListingPhotoLimit } from "@/lib/listings/photo-limits";
import { resultHistoryState } from "@/lib/dealer-stock-sync/result-history";
import type { SyncListing } from "@/lib/dealer-stock-sync/types";
vi.mock("@/lib/db",()=>({db:{}}));

const registry = "franklins";
const key = "sourceVehicleId:123";
const make = (original:string[]=[]): Gallery => ({id:"car",key,original,photos:[],uploads:[],revision:0,excluded:0,title:"Car"});
const first = "https://images.example/a.jpg";
const second = "https://images.example/b.jpg";
function remote() {
  const download = vi.fn(async ({url}:{url:string})=>({bytes:Buffer.from(url),contentType:"image/jpeg"}));
  const upload = vi.fn(async ({publicId,order}:{publicId:string;order:number})=>({
    publicId, order, provider:"IMAGEKIT" as const, assetId:"file", version:"1", width:400,height:400,
    format:"jpg" as const, bytes:100, url:"url", imageKitFileId:"file", imageKitFilePath:"path", cleanupReceiptId:"receipt", ownership:null,
  }));
  const scan = async (urls:string[], old:Gallery=make())=>collectGallery(make(old.photos.map(p=>p.publicId)),urls,old.photos,registry,"job",()=>{},download,upload);
  return {scan,download,upload};
}
describe("automatic gallery reconciliation",()=>{
  it("identifies failed source positions and strips signed URL parameters",async()=>{
    const {scan,download}=remote();
    download.mockImplementation(async ({url})=>{
      if(url.includes("private"))throw new RemoteImageUnavailableError(404);
      return {bytes:Buffer.from(url),contentType:"image/jpeg"};
    });
    const result=await scan([first,first,second+"?private=secret"]);
    const summary=summarizeGallery(result);
    expect(summary.issues?.[0]).toMatch(/Photo 3 .*b.jpg.*404/);
    expect(JSON.stringify(summary)).not.toMatch(/secret|https:/);
  });
  it("reports the original position for a rejected upload after deduplication",async()=>{
    const {scan,upload}=remote();
    upload.mockImplementationOnce(async()=>{throw new Error("private stack")});
    upload.mockRejectedValueOnce(new Error("ImageKit upload did not produce the expected file (429)."));
    const result=await scan([first,first,second]);
    expect(result.issues?.[1]).toMatch(/Photo 3 .*ImageKit.*429/);
    expect(result.issues?.join(" ")).not.toContain("private stack");
  });
  it("retries a transient source failure without duplicating uploads",async()=>{
    const {scan,download,upload}=remote();
    download.mockRejectedValueOnce(Error("timeout"));
    expect((await scan([first])).protected).toBeUndefined();
    expect(download).toHaveBeenCalledTimes(2);
    expect(upload).toHaveBeenCalledTimes(1);
  });
  it("appends successful photos around a failed file without losing the existing cover",async()=>{
    const {scan,download}=remote();
    const old=await scan([first]);
    download.mockImplementation(async ({url})=>{
      if(url===second)throw Error("missing");
      return {bytes:Buffer.from(url),contentType:"image/jpeg"};
    });
    const updated=await scan([second,first+"extra",first+"extra"],old);
    expect(updated.partial).toBe(true);
    expect(updated.photos[0]).toEqual(old.photos[0]);
    expect(updated.uploads.map(u=>u.order)).toEqual([1]);
    expect(summarizeGallery(updated)).toMatchObject({after:2,added:1,removed:0,mainChanged:false});
  });
  it("adds, reorders and removes photos without uploading unchanged bytes",async()=>{
    const {scan,upload}=remote();
    const a = await scan([first]);
    const b = await scan([first,second],a);
    expect(summarizeGallery(b)).toMatchObject({added:1,after:2});
    const c = await scan([second,first],b);
    expect(summarizeGallery(c)).toMatchObject({reordered:true,mainChanged:true});
    const d = await scan([second],c);
    expect(summarizeGallery(d)).toMatchObject({removed:1,after:1});
    expect((await scan([second],d)).photos).toEqual(d.photos);
    expect(upload).toHaveBeenCalledTimes(2);
  });
  it("checks changed bytes at a stable URL and deduplicates identical bytes",async()=>{
    const {scan,download}=remote();
    const a=await scan([first]);
    download.mockResolvedValue({bytes:Buffer.from("replacement"),contentType:"image/jpeg"});
    const b=await scan([first,second],a);
    expect(summarizeGallery(b)).toMatchObject({after:1,replaced:1,mainChanged:true});
    expect((await scan([second],b)).uploads).toHaveLength(0);
  });
  it.each(["download","upload","empty"])("keeps the complete original on %s failure",async kind=>{
    const {scan,download,upload}=remote();
    const a=await scan([first]);
    if(kind==="download") download.mockRejectedValue(new Error());
    if(kind==="upload") upload.mockRejectedValueOnce(new Error());
    const b=await scan(kind==="empty"?[]:[second],a);
    expect(b.protected).toBeTruthy();
    const summary=summarizeGallery(b);
    expect(summary).toMatchObject({before:1,after:1,removed:0});
    expect(resultHistoryState("PENDING_REVIEW",null,{actions:[],galleries:[summary]})).toBe("active");
  });
  it("protects manually edited and unrecognised photos and open revisions",()=>{
    const img={publicId:"iommarket/listings/preview-packs/franklins/sourceVehicleId-123/batch/0",focalX:null,focalY:null,uploadIntentId:null};
    expect(managedGallery([img],registry,key,0)).toBe(true);
    expect(managedGallery([img],registry,key,1)).toBe(false);
    expect(managedGallery([img],registry,"other",0)).toBe(false);
    expect(managedGallery([{...img,uploadIntentId:"manual"}],registry,key,0)).toBe(false);
    expect(managedGallery([img],registry,key,3,{revision:2,photos:[]})).toBe(false);
    const data={status:"LIVE",reviewSourceIdentity:key,openRevision:true} as SyncListing;
    expect(matchedListing({kind:"unchanged",listingId:"car",sourceIdentityKey:key},data)).toBe(false);
  });
  it("requires an exact dealer repair record, retained photo order and vehicle-specific additions",()=>{
    const repair={run:"five-dealers-source-repair-20261001",sourceVehicleId:"123",retainedPhotoIds:["first"],placeholder:false};
    const images=[
      {id:"first",order:0,publicId:"iommarket/listings/import/owner/123/0",uploadIntentId:null,focalX:null,focalY:null},
      {id:"second",order:1,publicId:"iommarket/listings/repair/five-dealers-20261001/production/ocean-motor-village/123/0-123456789abc",uploadIntentId:null,focalX:null,focalY:null},
    ];
    const check=(rows=images,data:unknown=repair,registry="ocean-motor-village",source="sourceVehicleId:123")=>
      matchesRepairRecord(rows,registry,source,data);
    expect(check()).toBe(true);
    expect(check(images,null)).toBe(false);
    expect(check([...images].reverse())).toBe(false);
    expect(check(images,{...repair,retainedPhotoIds:["different"]})).toBe(false);
    expect(check(images,repair,"other")).toBe(false);
    expect(check(images,repair,"ocean-motor-village","sourceVehicleId:456")).toBe(false);
    expect(check([images[0],{...images[1],publicId:"manual/photo"}])).toBe(false);
  });
  it("identifies unmeasured older photos by content, independent of their order",async()=>{
    const photos=["a","b","c"].map(publicId=>({publicId,imageKitFilePath:"/"+publicId,bytes:null}));
    const read=vi.fn(async({filePath}:{filePath:string})=>{
      if(filePath==="/b") throw new Error("unavailable");
      return Buffer.from(filePath);
    });
    const index=await indexLegacyPhotos(photos,()=>{},read);
    const digest=(path:string)=>createHash("sha256").update(path).digest("hex");
    expect(index.get(digest("/c"))).toBe("c");
    expect(index.get(digest("/a"))).toBe("a");
    expect(index.has(digest("/b"))).toBe(false);
    expect(index.size).toBe(2);
    expect(read).toHaveBeenCalledTimes(3);
  });
  it("handles the full Pro allowance and preserves other plans",async()=>{
    const {scan}=remote();
    expect((await scan(Array.from({length:70},(_,i)=>first+i))).photos).toHaveLength(70);
    const limit=(tier:string)=>getSellerListingPhotoLimit({role:"DEALER",dealerProfile:{id:"dealer",tier}},{dealerId:"dealer",featured:false});
    expect(limit("PRO")).toBe(70);
    expect(limit("STARTER")).toBe(20);
    expect(getListingPhotoLimit({isDealer:false,isFeatured:false,dealerTier:"PRO"})).toBe(10);
    expect(getListingPhotoLimit({isDealer:false,isFeatured:true})).toBe(20);
  });
});

describe("source-specific gallery completeness",()=>{
  it("only accepts the BCC gallery belonging to the vehicle and matching the published photo count", async()=>{
    const detail="https://www.bcccars.im/used/car/123";
    const html='vehicle_images_counter"><span></span> x 2 /media/mediagallery vid: 123';
    const gallery=[1,2].map(n=>({type:"image",url:"/media/images/"+n+"/p0.car.jpg"}));
    const get=vi.fn(async()=>Response.json({gallery}));
    expect(await bccPhotos(html,detail,get)).toHaveLength(2);
    expect(await bccPhotos(html,detail+"4",get)).toEqual([]);
    expect(await bccPhotos(html.replace("x 2","x 3"),detail,get)).toEqual([]);
    expect(get).toHaveBeenCalledTimes(2);
  });
  it("keeps related cars and other dealer galleries out of Manx updates",()=>{
    const image="https://smgmedia.blob.core.windows.net/images/130519/1920/car.jpg";
    const html='<a data-fancybox="gallery1" data-src="'+image+'"><a data-fancybox="gallery2" data-src="'+image+'2">';
    expect(manxPhotos(html,"manx-car-warehouse")).toEqual([image]);
    expect(manxPhotos(html,"manx-car-store")).toEqual([]);
  });
  it("accepts the 70th photo and rejects the 71st before mutation",()=>{
    const input=(n:number)=>({mutationId:"test",basePhotoRevision:0,photos:Array.from({length:n},(_,i)=>({imageId:"image-"+i}))});
    expect(syncListingImagesSchema.safeParse(input(70)).success).toBe(true);
    expect(syncListingImagesSchema.safeParse(input(71)).success).toBe(false);
  });
});

it("retries transient transfers for an opted-in scan and never retries a permanent missing link beyond normal fetching", async () => {
  const { download, upload } = remote();
  download.mockRejectedValueOnce(Error("timed out")).mockRejectedValueOnce(Error("timed out"));
  upload.mockRejectedValueOnce(Error("ImageKit (network)"));
  const run = () => collectGallery(make(), [first], [], registry, "job", () => {}, download, upload, [], 10, true);
  expect((await run()).photos).toHaveLength(1);
  expect(download).toHaveBeenCalledTimes(3);
  expect(upload).toHaveBeenCalledTimes(2);
  download.mockClear().mockRejectedValue(new RemoteImageUnavailableError(404));
  expect((await run()).protected).toBe("Photo transfer failed");
  expect(download).toHaveBeenCalledTimes(2);
});
