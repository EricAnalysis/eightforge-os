'use client';

import { ReactNode, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';
import { useCurrentOrg } from '@/lib/useCurrentOrg';
import {
  PlatformMobileNavDrawer,
  PlatformSideRail,
  PlatformTopNav,
} from '@/components/platform/shell';
import { PlatformSessionTokenContext } from '@/components/platform/PlatformSessionContext';
import { UiPreferencesProvider } from '@/components/platform/UiPreferencesContext';
import { CommandPalette } from '@/components/platform/CommandPalette';
import { EightForgeLogo } from '@/components/ui/EightForgeLogo';

export default function PlatformLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { organization, loading: orgLoading } = useCurrentOrg();
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [isPlatformOwner, setIsPlatformOwner] = useState(false);

  useEffect(() => {
    let active = true;
    let authRevision = 0;

    const validateAuth = async () => {
      const revision = authRevision;
      const {
        data: { user },
        error,
      } = await supabase.auth.getUser();

      if (!active || revision !== authRevision) return;
      if (error || !user) {
        router.replace('/login');
        return;
      }

      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!active || revision !== authRevision) return;
      setSessionToken(session?.access_token ?? null);
      setCheckingAuth(false);
    };

    validateAuth();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === 'SIGNED_OUT') {
        authRevision += 1;
        setSessionToken(null);
        setIsPlatformOwner(false);
        router.replace('/login');
        return;
      }

      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
        authRevision += 1;
        setSessionToken(session?.access_token ?? null);
        setCheckingAuth(false);
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [router]);

  useEffect(() => {
    if (!sessionToken) {
      setIsPlatformOwner(false);
      return;
    }
    let cancelled = false;
    void fetch('/api/session/capabilities', {
      headers: { Authorization: `Bearer ${sessionToken}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { platformOwner?: unknown } | null) => {
        if (!cancelled) {
          setIsPlatformOwner(body?.platformOwner === true);
        }
      })
      .catch(() => {
        if (!cancelled) setIsPlatformOwner(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionToken]);

  const workspaceName = organization?.name?.trim() || 'Operational Workspace';
  const loading = checkingAuth || orgLoading;

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    router.replace('/login');
  };

  if (loading) {
    return (
      <div className="ef-intel-canvas flex min-h-screen flex-col bg-[var(--ef-background-primary)] text-[var(--ef-text-primary)]">
        <div className="flex h-14 items-center justify-between border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)]">
              <EightForgeLogo size={17} />
            </span>
            <span className="ef-display text-[15px] font-bold">EightForge</span>
          </div>
          <div className="ef-skeleton h-7 w-44" />
        </div>
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="ef-precision-card w-full max-w-md p-6">
            <div className="flex items-center gap-3">
              <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[var(--ef-purple-primary)] border-t-transparent" />
              <p className="text-[13px] font-semibold text-[var(--ef-text-primary)]">
                Verifying authenticated workspace session
              </p>
            </div>
            <div className="mt-4 space-y-2.5">
              <div className="ef-skeleton h-3 w-3/4" />
              <div className="ef-skeleton h-3 w-1/2" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <UiPreferencesProvider isPlatformOwner={isPlatformOwner}>
      <div className="min-h-screen bg-[var(--ef-background-primary)] text-[var(--ef-text-primary)]">
        <PlatformTopNav workspaceName={workspaceName} onSignOut={handleSignOut} />
        <PlatformMobileNavDrawer workspaceName={workspaceName} onSignOut={handleSignOut} />
        <CommandPalette />

        <div className="flex pt-14">
          <PlatformSideRail workspaceName={workspaceName} onSignOut={handleSignOut} />
          <main className="ef-intel-canvas min-h-[calc(100vh-3.5rem)] min-w-0 flex-1 lg:h-[calc(100vh-3.5rem)] lg:overflow-y-auto">
            <PlatformSessionTokenContext.Provider value={sessionToken}>
              {children}
            </PlatformSessionTokenContext.Provider>
          </main>
        </div>
      </div>
    </UiPreferencesProvider>
  );
}
