"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";

interface DealerLogoProps {
  logoUrl: string | null;
  dealerName: string;
  className?: string;
  imageClassName?: string;
  fallbackText?: string;
}

export function DealerLogo(props: DealerLogoProps) {
  return <DealerLogoImage key={props.logoUrl} {...props} />;
}

function DealerLogoImage({
  logoUrl,
  dealerName,
  className,
  imageClassName,
  fallbackText,
}: DealerLogoProps) {
  const [status, setStatus] = useState<"initial" | "waiting" | "retrying" | "recovered" | "failed">("initial");
  const displayUrl = logoUrl && logoUrl.includes("://res.cloudinary.com/")
    ? `/api/media/cloudinary-ref?url=${encodeURIComponent(logoUrl)}`
    : logoUrl;
  const managed = displayUrl?.startsWith("/api/media/cloudinary-ref?") === true;
  const showImage = status !== "failed" && status !== "waiting";
  const retry = status === "retrying" || status === "recovered";

  useEffect(() => {
    if (status !== "waiting") return;
    function retryWhenOnline() {
      if (navigator.onLine) setStatus("retrying");
    }
    const timer = window.setTimeout(() => {
      window.addEventListener("online", retryWhenOnline);
      retryWhenOnline();
    }, 3000);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", retryWhenOnline);
    };
  }, [status]);

  return (
    <span
      className={cn(
        "relative flex aspect-square shrink-0 items-center justify-center overflow-hidden bg-neon-blue-500/10 text-xl font-bold text-neon-blue-400",
        className,
      )}
    >
      {showImage && displayUrl && (
        isOptimizedDealerLogoUrl(displayUrl) ? (
          <Image
            src={displayUrl}
            alt={`${dealerName} logo`}
            fill
            sizes="(max-width: 640px) 96px, 128px"
            className={cn("object-contain p-1.5", imageClassName)}
            onError={() => setStatus("failed")}
          />
        ) : (
          /* Picture avoids a separate React preload for legacy and signed logos. */
          <picture className="contents">
            {/* Legacy external logos cannot use the optimizer without allowing arbitrary hosts. */}
            <img
              src={retry ? displayUrl + "&retry=1" : displayUrl}
              aria-hidden={status === "retrying" || undefined}
              alt={`${dealerName} logo`}
              className={cn("h-full w-full object-contain p-1.5", imageClassName, status === "retrying" && "absolute inset-0 opacity-0")}
              onLoad={() => { if (status === "retrying") setStatus("recovered"); }}
              onError={() => setStatus(managed && status === "initial" ? "waiting" : "failed")}
            />
          </picture>
        )
      )}
      {(!displayUrl || !showImage || status === "retrying") && (
        <span aria-label={`No logo for ${dealerName}`}>{fallbackText || dealerName.charAt(0).toUpperCase() || "?"}</span>
      )}
    </span>
  );
}

function isOptimizedDealerLogoUrl(url: string) {
  try {
    const parsedUrl = new URL(url);
    return (
      parsedUrl.protocol === "https:" &&
      parsedUrl.hostname.endsWith(".supabase.co") &&
      parsedUrl.pathname.includes("/storage/v1/object/public/user-avatars/")
    );
  } catch {
    return false;
  }
}
