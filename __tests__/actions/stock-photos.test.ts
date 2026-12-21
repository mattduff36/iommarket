// @vitest-environment node
import {beforeEach,it,expect,vi} from "vitest";
const mock=vi.hoisted(()=>({
 snapshot:vi.fn(),auth:vi.fn(),report:vi.fn(),update:vi.fn(),audit:vi.fn(),stage:vi.fn(),images:vi.fn(),
}));
vi.mock("@/lib/dealer-stock-sync/snapshot",()=>({loadStockSyncSnapshot:mock.snapshot}));
vi.mock("@/lib/auth",()=>({requireRole:mock.auth}));
vi.mock("@/lib/rate-limit",()=>({checkRateLimit:async()=>({allowed:true})}));
vi.mock("@/lib/db",()=>{
 const tx={$queryRaw:vi.fn(),dealerStockSyncJob:{findFirst:async()=>null},dealerStockSyncReport:{findFirst:async()=>null,findUnique:mock.report,update:mock.update},
  dealerStockSyncAudit:{create:mock.audit,findFirst:mock.stage},listingImage:{findMany:mock.images}};
 return {db:{...tx,$transaction:(fn:(value:typeof tx)=>unknown)=>fn(tx)}};
});
import {reviewStockPhotos} from "@/actions/admin/stock-photos";
const input={reportId:"report",index:0,operation:"keep"};
const report={bindingId:"manual",id:"report",scrapeRunId:"job",status:"PENDING_REVIEW",plan:{actions:[],galleries:[{
 listingId:"listing",revision:2,stageId:"batch",before:1,after:1,protected:"Manual photos or unknown ownership",title:"Car"}]}};
beforeEach(()=>{
 vi.clearAllMocks();mock.auth.mockResolvedValue({id:"admin"});
 mock.report.mockImplementation(async()=>structuredClone(report));
 mock.stage.mockResolvedValue({after:[{id:"listing",urls:["https://dealer/photo.jpg"],sourceUrl:"https://dealer/car",complete:false}]});
 mock.images.mockResolvedValue([{id:"image1",url:"imagekit-private:/hidden/current.jpg"}]);
});
it("authenticates before reading photo evidence",async()=>{
 mock.auth.mockRejectedValueOnce(Error("unauthorized"));
 await expect(reviewStockPhotos(input)).rejects.toThrow("unauthorized");
 expect(mock.report).not.toHaveBeenCalled();
});
it("keeps current photos by updating only the review and audit",async()=>{
 expect(await reviewStockPhotos(input)).toHaveProperty("message");
 expect(mock.update.mock.calls[0][0].data.plan.galleries[0].protected).toBeUndefined();
 expect(mock.audit).toHaveBeenCalledTimes(1);
 expect(mock.images).not.toHaveBeenCalled();
});
it("uses server-owned source evidence for comparison",async()=>{
 const result=await reviewStockPhotos({...input,operation:"compare",urls:["https://wrong/"]});
 expect(result).toMatchObject({comparison:{dealer:["https://dealer/photo.jpg"],current:["/api/media/listing-photo?imageId=image1&source=listing&mode=fit&frame=gallery&w=640"]}});
 expect(mock.stage.mock.calls[0][0].where).toMatchObject({id:"batch",jobId:"job"});
 expect(mock.update).not.toHaveBeenCalled();
});
it.each(["retry","append","replace"])("refuses %s on an incomplete manually owned gallery",async operation=>{
 expect(await reviewStockPhotos({...input,operation})).toHaveProperty("error");
 expect(mock.update).not.toHaveBeenCalled();
});
it("rejects concurrent report changes",async()=>{
 mock.report.mockResolvedValueOnce(structuredClone(report)).mockResolvedValueOnce({...report,status:"SUPERSEDED"});
 expect(await reviewStockPhotos(input)).toHaveProperty("error");
 expect(mock.update).not.toHaveBeenCalled();
});

it.each([true,false])("allows manual photo actions only with verification, even without scheduling (verified=%s)",async verified=>{
 mock.snapshot.mockResolvedValue({binding:{id:"manual",enabled:false,verifiedAt:verified?new Date():null},
  dealer:{role:"DEALER"},listings:[{id:"listing",status:"LIVE",photoRevision:2}]});
 const result=await reviewStockPhotos({...input,operation:"pause"});
 expect(result).toHaveProperty(verified?"message":"error");
 expect(mock.update).toHaveBeenCalledTimes(verified?1:0);
});
