/* @vitest-environment node */
import { describe, expect, it, vi } from "vitest";
import { mediaPlan, purgeStagingFiles, stockActive } from "@/lib/preview-mirror/media";
import type { TableData } from "@/lib/preview-mirror/copy";

const fileId = "1234567890abcdef12345678";
const filePath = "/iommarket-media/staging/imports/preview-packs/franklins/car/run/1.jpg";
const table = (rows: TableData["rows"], name = "ListingImage"): TableData[] => [{ schema:"public", name, columns:[], rows }];
const source = table([{ imageKitFileId:fileId, imageKitFilePath:filePath }]);
const env = {
  NODE_ENV:"production", VERCEL_ENV:"preview", ITRADER_DEPLOYMENT_ROLE:"staging",
  NEXT_PUBLIC_APP_URL:"https://itrader.dev", NEXT_PUBLIC_SUPABASE_URL:"https://syneonzucehwlghqmfbg.supabase.co",
  POSTGRES_URL:"postgres://postgres@db.syneonzucehwlghqmfbg.supabase.co:5432/postgres",
  IMAGEKIT_PRIVATE_KEY:"mock", IMAGEKIT_URL_ENDPOINT:"https://ik.imagekit.io/itraderim",
} as NodeJS.ProcessEnv;
const queued = () => mediaPlan([],source,[],"a",["a"]).pending;
const ready = () => mediaPlan(queued(),[],[],"b",["b"]).eligible;
const asset = {fileId,filePath,isPrivateFile:true,size:123,updatedAt:"2020-01-01T00:00:00Z",versionInfo:{name:"Version 1"}};

describe("post-refresh media retirement",()=>{
  it("protects the single retained backup and renews protection on reuse",()=>{
    expect(mediaPlan(queued(),[],[],"a",["a"]).eligible).toEqual([]);
    expect(ready()).toHaveLength(1);
    const reused=mediaPlan(queued(),table([{ value:"imagekit-private:"+filePath }],"SiteSetting"),[],"b",["b"]);
    expect(reused.eligible).toEqual([]);
    expect(reused.pending[0].heldBy).toBe("b");
    expect(mediaPlan(queued(),[],source,"b",["b"]).eligible).toEqual([]);
  });
  it("defers cleanup if the retained backup does not match the committed refresh",()=>{
    for (const ids of [[],["other"],["b","a"],["b","a","older"]]) {
      expect(mediaPlan(queued(),[],[],"b",ids).eligible).toEqual([]);
    }
  });
  it("excludes shared originals and refuses work during scrapes",()=>{
    for (const path of [filePath.replace("staging","production"),"/iommarket-migration/image/1.jpg"]) {
      expect(mediaPlan([],table([{imageKitFilePath:path,imageKitFileId:fileId}]),[],"a",["a"]).pending).toEqual([]);
    }
    expect(stockActive(table([{status:"LEASED"}],"DealerStockSyncJob"))).toBe(true);
    expect(stockActive(table([{status:"QUEUED"}],"DealerStockSyncJob"))).toBe(true);
  });
  it("rechecks exact private identities, age, current references and environment", async()=>{
    const fetcher=vi.fn();
    await expect(purgeStagingFiles(ready(),{...env,VERCEL_ENV:"production"},async()=>true,fetcher)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    for(const changed of [{filePath:"/other"},{isPrivateFile:false},{updatedAt:new Date().toISOString()},{versionInfo:{name:"Version 2"}}]){
      fetcher.mockResolvedValueOnce(Response.json([{...asset,...changed}]));
      expect((await purgeStagingFiles(ready(),env,async()=>true,fetcher)).removed).toEqual([]);
    }
    fetcher.mockResolvedValueOnce(Response.json([asset]));
    expect((await purgeStagingFiles(ready(),env,async()=>false,fetcher)).removed).toEqual([]);
    expect(fetcher.mock.calls.every(([,opts])=>!opts.method)).toBe(true);
  });
  it("counts only confirmed deletes and leaves failures for retry",async()=>{
    const fetcher=vi.fn().mockResolvedValueOnce(Response.json([asset])).mockResolvedValueOnce(Response.json({successfullyDeletedFileIds:[fileId]}));
    expect(await purgeStagingFiles(ready(),env,async()=>true,fetcher)).toMatchObject({removed:[fileId],bytes:123});
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({fileIds:[fileId]});
    fetcher.mockResolvedValueOnce(Response.json([asset])).mockResolvedValueOnce(new Response(null,{status:429}));
    expect((await purgeStagingFiles(ready(),env,async()=>true,fetcher)).removed).toEqual([]);
  });
});
