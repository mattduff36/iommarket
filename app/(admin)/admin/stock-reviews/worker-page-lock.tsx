"use client";

import { useLayoutEffect, type RefObject } from "react";
import { lockStockWorkerPage } from "./worker-page-lock-dom";

export function StockWorkerPageLock({ footer }: { footer: RefObject<HTMLElement | null> }) {
  useLayoutEffect(() => {
    if (footer.current) return lockStockWorkerPage(footer.current);
  }, [footer]);
  return null;
}
