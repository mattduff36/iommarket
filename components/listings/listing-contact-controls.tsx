"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { Phone, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { recordContactInteraction, revealListingPhone } from "@/actions/listing-contact";

export function ListingContactControls({ listingId, visitId, phoneOffered, children }: {
  listingId: string; visitId: string | null; phoneOffered: boolean; children?: ReactNode;
}) {
  const region = useId();
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState<{ label: string; href: string } | null>(null);
  const [state, setState] = useState<"idle" | "pending" | "failed">("idle");
  const busy = useRef(false);
  const restoreFocus = useRef(false);
  async function reveal() {
    if (busy.current || phone) return;
    busy.current = true;
    setState("pending");
    try {
      const result = await revealListingPhone(listingId, visitId);
      setPhone(result);
      setState(result ? "idle" : "failed");
    } catch {
      setState("failed");
    } finally {
      busy.current = false;
    }
  }
  function record(event: "formOpened" | "diallerTapped") {
    if (visitId) void recordContactInteraction(listingId, visitId, event).catch(() => {});
  }
  return <div className="space-y-3">
    {phoneOffered && <div aria-live="polite">
      {phone ? <Button asChild variant="trust" className="min-h-11 w-full select-text">
        <a href={phone.href} ref={node => { if (node && restoreFocus.current && document.activeElement === document.body) node.focus(); }}
          onClick={() => record("diallerTapped")}><Phone aria-hidden size={18} />{phone.label}</a>
      </Button> : <Button type="button" variant="trust" className="min-h-11 w-full" disabled={state === "pending"}
        onClick={e => { restoreFocus.current = e.currentTarget === document.activeElement; void reveal(); }}>
        <Phone aria-hidden size={18} />{state === "pending" ? "Getting the number…" : state === "failed" ? "Try Call again" : "Call"}
      </Button>}
      {state === "failed" && <p className="mt-2 text-sm text-text-secondary">The number is unavailable. Please try again.</p>}
    </div>}
    {children && <>
      <Button type="button" variant="ghost" className="min-h-11 w-full border border-border" aria-controls={region}
        aria-expanded={open} onClick={() => { if (!open) record("formOpened"); setOpen(!open); }}>
        <Mail aria-hidden size={18} />Contact seller
      </Button>
      <div id={region} hidden={!open}>{children}</div>
    </>}
  </div>;
}
