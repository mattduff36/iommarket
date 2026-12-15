import {it,expect,vi,beforeEach,afterEach} from "vitest";
import {changeMembership} from "@/actions/dealer-membership";

const mocks=vi.hoisted(()=>({
 create:vi.fn(),save:vi.fn(),read:vi.fn(),audit:vi.fn(),lock:vi.fn(),role:vi.fn()
}));
vi.mock("@/lib/auth",()=>({requireRole:mocks.role}));
vi.mock("@/lib/admin/audit",()=>({logAdminAction:mocks.audit}));
vi.mock("@/lib/dealers/billing/commands",()=>({lockDealer:mocks.lock,OfferError:class extends Error{}}));
vi.mock("@/lib/dealers/billing/ripple-links",()=>({dealerBillingAvailable:()=>true}));
vi.mock("@/lib/db",()=>({db:{$transaction:(fn:CallableFunction)=>fn({
 siteSetting:{findUnique:mocks.read,upsert:mocks.save},
 dealerBillingOffer:{findFirst:async()=>null},
 subscription:{findMany:async()=>[{source:"PAYMENT",paymentProvider:"RIPPLE",providerSubscriptionId:"abc",status:"ACTIVE",currentPeriodEnd:new Date("2027-01-03")}],create:mocks.create}
})}}));

function request(){
 const form=new FormData();
 for(const [k,v] of Object.entries({dealerId:"dealer",op:"request",target:"abc",before:"2027-01-03",after:"2027-02-03",reason:"Free month",action:"complimentary"}))form.set(k,v);
 return form;
}
beforeEach(()=>{
 vi.resetAllMocks();
 vi.useFakeTimers();
 vi.setSystemTime(new Date("2026-12-16"));
 mocks.role.mockResolvedValue({id:"admin"});
});
afterEach(()=>{vi.useRealTimers();});
it("records a pending request, rejects mismatch and only grants verified coverage once",async()=>{
 const form=request();
 await changeMembership(form);
 expect(mocks.role).toHaveBeenCalledWith("ADMIN");
 expect(mocks.create).not.toHaveBeenCalled();
 const value=mocks.save.mock.calls[0][0].create.value;
 mocks.read.mockResolvedValue({value});
 form.set("op","verify");
 form.set("version",value.pending.requested);
 form.set("actual","2027-02-04");
 form.set("confirmed","on");
 await expect(changeMembership(form)).rejects.toThrow();
 expect(mocks.create).not.toHaveBeenCalled();
 form.set("actual","2027-02-03");
 await changeMembership(form);
 expect(mocks.create).toHaveBeenCalledWith({data:expect.objectContaining({source:"ADMIN_GRANT",grantStartsAt:new Date("2027-01-03"),grantEndsAt:new Date("2027-02-03")})});
 mocks.read.mockResolvedValue({value:mocks.save.mock.calls[1][0].create.value});
 await expect(changeMembership(form)).rejects.toThrow();
 expect(mocks.create).toHaveBeenCalledTimes(1);
});
it.each(["pause","resume"])("does not create free coverage on %s",async action=>{
 const form=request();
 form.set("action",action);
 await changeMembership(form);
 const value=mocks.save.mock.calls[0][0].create.value;
 mocks.read.mockResolvedValue({value});
 form.set("op","verify");
 form.set("version",value.pending.requested);
 form.set("actual","2027-02-03");
 form.set("confirmed","on");
 await changeMembership(form);
 expect(mocks.create).not.toHaveBeenCalled();
 expect(mocks.audit).toHaveBeenCalledTimes(2);
});
it("rejects a shifted day before the portal handoff",async()=>{
 const form=request();
 form.set("after","2027-02-04");
 await expect(changeMembership(form)).rejects.toThrow();
 expect(mocks.save).not.toHaveBeenCalled();
});
