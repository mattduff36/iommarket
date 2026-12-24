"use client";

import { createBrowserClient } from "@supabase/ssr";

let browserClient: ReturnType<typeof createBrowserClient> | null = null;

/**
 * Singleton Supabase browser client for use in Client Components.
 * Session is stored in cookies and kept in sync with server.
 */
export function createSupabaseBrowserClient() {
  if (browserClient) return browserClient;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY");
  }

  // Supabase eagerly resolves a transport even for HTTP-only auth. Defer
  // the unsupported-browser error until a realtime connection is requested.
  const options = typeof WebSocket === "undefined"
    ? { realtime: { transport: UnavailableSocket as typeof WebSocket } }
    : undefined;
  browserClient = createBrowserClient(url, anonKey, options);
  return browserClient;
}

class UnavailableSocket {
  constructor() {
    throw new Error("This browser does not support WebSocket connections");
  }
}
