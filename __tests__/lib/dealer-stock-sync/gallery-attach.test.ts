/* @vitest-environment node */
import { describe, expect, it, vi } from "vitest";
import { attachGalleries } from "@/lib/dealer-stock-sync/gallery-attach";
vi.mock("@/lib/db", () => ({ db: {} }));

describe("gallery attachment under the unique listing and order constraint", () => {
  it("isolates a failed gallery and keeps the other gallery inside the fenced transaction",async()=>{
    const cars=["bad","good"];
    const sql=vi.fn();
    const tx={
      $executeRaw:sql,
      dealerStockSyncAudit:{findMany:async()=>[{id:"stage",after:cars.map(id=>({id,key:id,revision:0,original:[id,"old"+id],photos:[{publicId:id}],uploads:[]}))}],createMany:vi.fn()},
      listingImage:{findMany:async()=>cars.flatMap(id=>[id,"old"+id].map((publicId,order)=>({listingId:id,publicId,id:publicId,order}))),
        deleteMany:async({where}:{where:{id:{in:string[]}}})=>{if(where.id.in.includes("oldbad"))throw Error("constraint");}},
      listing:{updateMany:vi.fn().mockResolvedValue({count:1})}
    };
    const snapshot={dealer:{tier:"PRO",id:"dealer"},listings:cars.map(id=>({id,status:"LIVE",photoRevision:0,reviewSourceIdentity:id}))};
    const result=await attachGalleries(tx as unknown as Parameters<typeof attachGalleries>[0],"job","hash",
      snapshot as unknown as Parameters<typeof attachGalleries>[3],cars.map(id=>({kind:"unchanged",listingId:id,sourceIdentityKey:id})));
    expect(result.summaries[0]).toMatchObject({protected:"Gallery save failed",after:2});
    expect(result.summaries[1]).toMatchObject({after:1,revision:1});
    expect(sql.mock.calls.filter(args=>args[0][0].startsWith("ROLLBACK"))).toHaveLength(2);
    expect(tx.listing.updateMany).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["Mercedes swap", "AB", "BA"],
    ["Toyota rotation", "ABCD", "CABD"],
    ["occupied removal", "ABC", "CB"],
    ["no change", "ABC", "ABC"],
  ])("%s", async (_, before, after) => {
    const originals = [...before].map((id, order) => ({ id, publicId: id, listingId: "car", order }));
    const positions = new Map(originals.map(i => [i.id, i.order]));
    const move = (id: string, target: number) => {
      for (const [other, order] of positions) if (other !== id && order === target) throw Error("P2002");
      positions.set(id, target);
    };
    const tx = { $executeRaw:vi.fn(),
      dealerStockSyncAudit: {
        findMany: async () => [{ after: [{ id: "car", key: "key", revision: 0, original: [...before],
          photos: [...after].map(publicId => ({ publicId })), uploads: [] }] }],
        createMany: vi.fn(),
      },
      listing: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      listingImage: {
        findMany: async () => originals,
        deleteMany: async ({where}: {where:{id:{in:string[]}}}) => {
          for (const id of where.id.in) positions.delete(id);
        },
        updateMany: async ({where, data}: {where:{id:{in:string[]}}, data:{order:{increment:number}}}) => {
          for (const id of where.id.in) move(id, positions.get(id)! + data.order.increment);
          return { count: where.id.in.length };
        },
        update: async ({where, data}: {where:{id:string}, data:{order:number}}) => move(where.id, data.order),
      },
    };
    const snapshot = { dealer: { id: "dealer", tier: "PRO" },
      listings: [{ id: "car", status: "LIVE", reviewSourceIdentity: "key", photoRevision: 0 }] };
    const result = await attachGalleries(tx as unknown as Parameters<typeof attachGalleries>[0], "job", "hash",
      snapshot as unknown as Parameters<typeof attachGalleries>[3],
      [{kind:"unchanged",listingId:"car",sourceIdentityKey:"key"}] as Parameters<typeof attachGalleries>[4]);
    expect(positions).toEqual(new Map([...after].map((id, i) => [id, i])));
    expect(result.changed).toBe(before !== after);
    expect(tx.listing.updateMany).toHaveBeenCalledTimes(before === after ? 0 : 1);
  });
});
