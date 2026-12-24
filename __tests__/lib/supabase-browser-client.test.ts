import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function browserClient() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  return (await import("@/lib/supabase/client")).createSupabaseBrowserClient();
}

it("keeps HTTP auth usable when the browser has disabled WebSockets", async () => {
  vi.stubGlobal("WebSocket", undefined);
  const client = await browserClient();
  expect(await client.auth.getSession()).toEqual({ data: { session: null }, error: null });
  expect(await browserClient()).toBe(client);
  expect(() => client.realtime.connect()).toThrow(/WebSocket/);
});

it("keeps the native realtime transport when available", async () => {
  const native = class TestSocket {};
  vi.stubGlobal("WebSocket", native);
  const client = await browserClient();
  expect(client.realtime.transport).toBe(native);
});
