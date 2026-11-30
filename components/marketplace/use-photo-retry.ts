import { useEffect, useState, type SyntheticEvent } from "react";

const RETRY_DELAYS_MS = [3000, 6000];

type PhotoAttempt = {
  status: "loading" | "ready" | "waiting" | "unavailable";
  retries: number;
  failedSource?: string;
};

const initialAttempt: PhotoAttempt = { status: "loading", retries: 0 };

export function usePhotoRetry({
  decorative,
  onPhotoLoad,
  onPhotoUnavailable,
}: {
  decorative: boolean;
  onPhotoLoad?: (src: string) => void;
  onPhotoUnavailable?: () => void;
}) {
  const [attempt, setAttempt] = useState(initialAttempt);
  useEffect(() => {
    if (attempt.status !== "waiting") return;
    const delay = RETRY_DELAYS_MS[attempt.retries];
    function resume() {
      if (!navigator.onLine) return;
      setAttempt(current => current === attempt
        ? { ...current, status: "loading", retries: current.retries + 1 }
        : current);
    }
    const timer = setTimeout(() => {
      if (navigator.onLine) resume();
      else window.addEventListener("online", resume);
    }, delay);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", resume);
    };
  }, [attempt]);

  function onLoad({ currentTarget }: SyntheticEvent<HTMLImageElement>) {
    if (!currentTarget.naturalWidth || attempt.status === "waiting") return;
    setAttempt(current => current.status === "ready" ? current : { ...current, status: "ready" });
    if (!decorative) onPhotoLoad?.(currentTarget.currentSrc || currentTarget.src);
  }

  function onError({ currentTarget }: SyntheticEvent<HTMLImageElement>) {
    if (attempt.status === "waiting" || attempt.status === "unavailable") return;
    const delay = RETRY_DELAYS_MS[attempt.retries];
    if (decorative || delay === undefined) {
      setAttempt({ ...attempt, status: "unavailable" });
      if (!decorative) onPhotoUnavailable?.();
      return;
    }
    const failedSource = currentTarget.currentSrc || currentTarget.src;
    setAttempt({ ...attempt, status: "waiting", failedSource });
  }

  return {
    ...attempt,
    onLoad,
    onError,
    retry: () => setAttempt(initialAttempt),
    showImage: attempt.status === "loading" || attempt.status === "ready",
    showLoading: !decorative && (attempt.status === "loading" || attempt.status === "waiting"),
    showFallback: attempt.status === "waiting" || attempt.status === "unavailable"
      || (attempt.status === "loading" && attempt.retries > 0),
  };
}
