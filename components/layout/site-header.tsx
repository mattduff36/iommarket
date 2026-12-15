"use client";

import { ReportableError } from "@/components/monitoring/reportable-error";
import Link from "@/components/navigation/link";
import Image from "next/image";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import { getAccountNavItems, PUBLIC_NAV_ITEMS } from "@/lib/navigation";
import { Button } from "@/components/ui/button";
import { Menu, X, Mail, ShieldCheck } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import type { User } from "@supabase/supabase-js";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { HeaderAuthButtons, type AuthState } from "@/components/auth/header-auth-buttons";
import { isExpectedClientCancellation } from "@/lib/monitoring/console-filter";

import { useSignOutLoading } from "@/components/navigation/navigation-pending";

const ListingEditDialog = dynamic(() => import("@/components/admin/listing-edit-dialog").then((module) => module.ListingEditDialog), {
  ssr: false,
  loading: () => <div role="status" className="fixed right-4 top-24 z-[1400] rounded-lg border border-border bg-surface px-4 py-3 text-sm">Loading listing editor…</div>,
});

export function SiteHeader({ previewSite = false }: { previewSite?: boolean }) {
  const pathname = usePathname();
  const isAdminArea = pathname === "/admin" || pathname.startsWith("/admin/");
  const signOutLoading = useSignOutLoading();
  const signingOut = useRef(false);
  const sessionUser = useRef<User | null>(null);
  const profileRead = useRef<symbol | null>(null);
  const profileRetryPending = useRef(false);
  const lastProfilePath = useRef(pathname);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [editingListingId, setEditingListingId] = useState<string | null>(null);
  const currentListingId = /^\/listings\/([^/]+)\/?$/.exec(pathname)?.[1] ?? null;

  const [authState, setAuthState] = useState<AuthState>({
    user: null,
    displayName: null,
    role: null,
    stagingFeaturesEnabled: false,
    loading: true,
    handleSignOut,
  });

  async function handleSignOut() {
    if (signingOut.current) return;
    signingOut.current = true;
    setSignOutError(null);
    setMobileOpen(false);
    signOutLoading.begin();
    try {
      const supabase = createSupabaseBrowserClient();
      const result = await supabase.auth.signOut();
      if (result.error) throw result.error;
      setAuthState((s) => ({ ...s, user: null, role: null, displayName: null, stagingFeaturesEnabled: false, loading: false }));
      // Discard cached authenticated server content as well as the auth session.
      window.location.replace("/sign-in");
    } catch {
      signingOut.current = false;
      signOutLoading.cancel();
      setSignOutError("Could not sign out. Please try again.");
    }
  }

  async function fetchMe(force = false, recovery = false) {
    const user = sessionUser.current;
    if (!user || (profileRead.current && !force)) return;
    profileRetryPending.current = false;
    const read = Symbol();
    profileRead.current = read;
    const current = () => profileRead.current === read && !signingOut.current;
    const userEmail = user.email;
    try {
      const res = await fetch("/api/me", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!current()) return;
      if (!res.ok) {
        setAuthState((s) => ({
          ...s,
          displayName: userEmail || null,
          stagingFeaturesEnabled: false,
          loading: false,
        }));
        return;
      }
      const data = await res.json();
      if (!current()) return;
      const displayName =
        (typeof data.name === "string" ? data.name.trim() : "") ||
        userEmail ||
        null;
      const role =
        data.role === "USER" || data.role === "DEALER" || data.role === "ADMIN"
          ? data.role
          : null;
      setAuthState((s) => ({
        ...s,
        role,
        displayName,
        stagingFeaturesEnabled: data.stagingFeaturesEnabled === true,
        loading: false,
      }));
    } catch {
      if (!current()) return;
      profileRetryPending.current = !recovery;
      setAuthState((s) => ({
        ...s,
        displayName: userEmail || null,
        stagingFeaturesEnabled: false,
        loading: false,
      }));
    } finally {
      if (profileRead.current === read) profileRead.current = null;
    }
  }

  useEffect(() => {
    const refreshAccount = () => { void fetchMe(true); };
    const recoverProfile = () => {
      if (profileRetryPending.current && navigator.onLine && document.visibilityState === "visible") {
        void fetchMe(false, true);
      }
    };
    window.addEventListener("itrader:account-updated", refreshAccount);
    window.addEventListener("online", recoverProfile);
    document.addEventListener("visibilitychange", recoverProfile);
    return () => {
      window.removeEventListener("itrader:account-updated", refreshAccount);
      window.removeEventListener("online", recoverProfile);
      document.removeEventListener("visibilitychange", recoverProfile);
    };
  }, []);

  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) {
      setAuthState((s) => ({ ...s, loading: false }));
      return;
    }

    const supabase = createSupabaseBrowserClient();

    let active = true;
    let receivedAuthEvent = false;
    let initialized = false;
    function applySession(user: User | null, initial: boolean, force: boolean) {
      if (!active || (user && signingOut.current)) return;
      const previous = sessionUser.current;
      const sameUser = previous?.id === user?.id && previous?.email === user?.email;
      if (initial && initialized && sameUser) return;
      initialized = true;
      sessionUser.current = user;
      if (!sameUser || !user) profileRead.current = null;
      setAuthState((s) => ({
        ...s, user, role: null, displayName: null, stagingFeaturesEnabled: false, loading: Boolean(user),
      }));
      if (user) void fetchMe(force);
    }

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!receivedAuthEvent) applySession(session?.user ?? null, true, false);
    }).catch((error: unknown) => {
      if (!active || receivedAuthEvent) return;
      setAuthState((s) => ({ ...s, loading: false }));
      if (!isExpectedClientCancellation(error)) console.error("Failed to initialise auth session", error);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      receivedAuthEvent = true;
      applySession(session?.user ?? null, event === "INITIAL_SESSION",
        event === "USER_UPDATED" || event === "TOKEN_REFRESHED");
    });
    return () => {
      active = false;
      sessionUser.current = null;
      profileRead.current = null;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (lastProfilePath.current !== pathname) {
      lastProfilePath.current = pathname;
      void fetchMe(true);
    }
  }, [pathname]);

  const { user, role } = authState;
  const accountNavItems = getAccountNavItems(role);
  const accountMenuItems = accountNavItems.filter((item) => item.href !== "/admin");
  const adminMenuItem = accountNavItems.find((item) => item.href === "/admin");

  return (
    <>
      {signOutError ? <ReportableError as="p" role="alert" className="bg-surface px-4 py-2 text-sm text-text-error">{signOutError}</ReportableError> : null}
      {/* Top utility bar - hidden on small mobile to save vertical space */}
      <div className="hidden sm:block bg-graphite-950 text-text-secondary" data-testid="utility-strip">
        <div className="mx-auto grid h-9 max-w-7xl grid-cols-3 items-center px-4 text-xs sm:px-6 lg:px-8">
          <div className="flex items-center gap-4 justify-self-start">
            <a
              href="mailto:hello@itrader.im"
              className="inline-flex items-center gap-1.5 hover:text-neon-blue-400 transition-colors"
            >
              <Mail className="h-3 w-3" />
              <span className="hidden sm:inline">hello@itrader.im</span>
            </a>
          </div>
          <div className="justify-self-center">
            {role === "ADMIN" && currentListingId ? (
              <button
                type="button"
                onClick={() => setEditingListingId(currentListingId)}
                className="inline-flex items-center gap-1.5 font-semibold text-red-500 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
              >
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                Edit as Admin
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-3 justify-self-end text-metallic-400">
            <span className={cn("text-xs", previewSite && "text-red-500")}>
              The Isle of Man&apos;s Trusted Vehicle Marketplace
            </span>
          </div>
        </div>
      </div>

      {/* Main navigation stays in document flow on every route. */}
      <header
        className={cn(
          "relative z-40 w-full h-16 shrink-0 sm:h-20",
          "bg-surface border-b border-neon-blue-500/40",
        )}
      >
        <div className="mx-auto flex h-full max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          {/* Logo */}
          {isAdminArea ? <div id="admin-mobile-menu-trigger" className="peer flex shrink-0 items-center empty:hidden xl:hidden" /> : null}
          <Link prefetch={false} href="/" className={cn("flex shrink-0 items-center", isAdminArea && "max-xl:peer-[:not(:empty)]:hidden")}>
            <Image
              src="/images/logo-itrader-hq.png"
              alt="iTrader.im – Buy · Sell · Upgrade"
              width={220}
              height={74}
              className="h-9 sm:h-12 w-auto"
              priority
            />
          </Link>

          {/* Desktop nav */}
          <nav className="hidden md:flex items-center gap-8" aria-label="Main">
            {PUBLIC_NAV_ITEMS.map((item) => (
              <Link
                key={item.href}
                prefetch={false}
                href={item.href}
                className={cn(
                  "text-sm font-medium transition-colors",
                  pathname === item.href
                    ? "text-neon-blue-400"
                    : "text-metallic-400 hover:text-text-primary",
                )}
              >
                {item.label}
              </Link>
            ))}
          </nav>

          {/* Right side */}
          <div className="flex items-center gap-3">
            <HeaderAuthButtons authState={{ ...authState, handleSignOut }} />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn("md:hidden", previewSite && "text-red-500 hover:text-red-500")}
              onClick={() => setMobileOpen(!mobileOpen)}
              aria-label="Toggle menu"
              aria-expanded={mobileOpen}
            >
              {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </Button>
          </div>
        </div>

        {/* Mobile menu */}
        {mobileOpen && (
          <div className="relative z-40 md:hidden border-t border-border bg-surface/95 backdrop-blur-sm px-4 py-4 shadow-2xl">

            {/* ── Nav links ── */}
            <nav
              className="mb-3 grid grid-cols-2 gap-1"
              aria-label="Mobile"
              data-testid="mobile-menu-public"
            >
              {PUBLIC_NAV_ITEMS.map((item) => (
                <Link
                  key={item.href}
                  prefetch={false}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  className={cn(
                    "min-w-0 px-2.5 py-2.5 text-sm font-medium rounded-sm transition-colors",
                    pathname === item.href
                      ? "text-neon-blue-400 bg-neon-blue-500/10"
                      : "text-metallic-400 hover:text-text-primary hover:bg-surface-elevated",
                  )}
                >
                  {item.label}
                </Link>
              ))}
            </nav>

            {/* ── Divider ── */}
            <div className="border-t border-border mb-3" />

            {/* ── Account section ── */}
            {user ? (
              <>
                <div
                  className="grid grid-cols-2 gap-1"
                  data-testid="mobile-menu-account"
                >
                  {accountMenuItems.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      className="min-w-0 px-2.5 py-2.5 text-sm font-medium rounded-sm text-metallic-400 hover:text-text-primary hover:bg-surface-elevated transition-colors"
                    >
                      {item.label}
                    </Link>
                  ))}
                </div>
                <div className="border-t border-border my-3" />
                <div className="flex flex-col gap-1" data-testid="mobile-menu-session">
                  {adminMenuItem ? (
                    <Link
                      href={adminMenuItem.href}
                      onClick={() => setMobileOpen(false)}
                      className="flex items-center gap-2 px-3 py-2.5 text-sm font-medium rounded-sm text-red-400 hover:text-red-300 hover:bg-surface-elevated transition-colors"
                    >
                      <ShieldCheck className="h-4 w-4 shrink-0" />
                      {adminMenuItem.label}
                    </Link>
                  ) : null}
                  {role === "ADMIN" && currentListingId ? (
                    <button type="button" onClick={() => { setEditingListingId(currentListingId); setMobileOpen(false); }}
                      className="flex items-center gap-2 px-3 py-2.5 text-left text-sm font-medium rounded-sm text-red-400 hover:text-red-300 hover:bg-surface-elevated transition-colors">
                      <ShieldCheck className="h-4 w-4 shrink-0" />Edit as Admin
                    </button>
                  ) : null}
                  <button
                    onClick={handleSignOut}
                    className="text-left px-3 py-2.5 text-sm font-medium rounded-sm text-metallic-400 hover:text-text-primary hover:bg-surface-elevated transition-colors"
                  >
                    Sign out
                  </button>
                </div>
              </>
            ) : (
              <div>
                <Link
                  prefetch={false} href="/sign-up"
                  onClick={() => setMobileOpen(false)}
                  className="block rounded-sm border border-neon-blue-500 bg-neon-blue-500/10 px-3 py-3 text-center text-sm font-bold uppercase italic tracking-wide text-neon-blue-400 transition-colors hover:bg-neon-blue-500/20 hover:text-neon-blue-300"
                >
                  Sign Up
                </Link>
              </div>
            )}
          </div>
        )}
      </header>

      {role === "ADMIN" && editingListingId && editingListingId === currentListingId ? (
        <ListingEditDialog listingId={editingListingId} open onOpenChange={(open) => { if (!open) setEditingListingId(null); }} />
      ) : null}

      {/* Keep the viewport backdrop below the header and its open menu. */}
      {mobileOpen && (
        <button
          type="button"
          aria-label="Close menu"
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 z-30 bg-black/25 backdrop-blur-[2px] md:hidden"
        />
      )}
    </>
  );
}
