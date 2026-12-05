'use client';

import { useEffect, useState } from 'react';
import { Moon, SlidersHorizontal, Sun } from 'lucide-react';
import { supabase } from '@/lib/supabaseClient';
import { useCurrentOrg } from '@/lib/useCurrentOrg';
import { useRouter } from 'next/navigation';
import { useUiPreferences } from '@/components/platform/UiPreferencesContext';
import { ForgeSurfaceState } from '@/components/forge/ForgeSurfaceState';

interface UserProfile {
  id: string;
  display_name: string;
  email: string;
  role: string;
  created_at: string;
}

interface TeamMember extends UserProfile {
  organization_id: string;
}

export default function SettingsPage() {
  const router = useRouter();
  const { organization, userId, loading: orgLoading } = useCurrentOrg();
  const { theme, setTheme, density, setDensity } = useUiPreferences();

  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [dataLoading, setDataLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    if (orgLoading || !userId || !organization?.id) return;

    const fetchData = async () => {
      try {
        setDataLoading(true);
        setError(null);

        const [profileRes, teamRes] = await Promise.all([
          supabase
            .from('user_profiles')
            .select('id, display_name, email, role, created_at')
            .eq('id', userId)
            .single(),
          supabase
            .from('user_profiles')
            .select('id, display_name, email, role, created_at, organization_id')
            .eq('organization_id', organization.id)
            .order('created_at', { ascending: true })
            .limit(50),
        ]);

        if (profileRes.error) throw profileRes.error;
        if (teamRes.error) throw teamRes.error;

        setUserProfile(profileRes.data);
        setTeamMembers(teamRes.data || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load profile data');
      } finally {
        setDataLoading(false);
      }
    };

    fetchData();
  }, [orgLoading, userId, organization?.id]);

  const handleSignOut = async () => {
    try {
      setSigningOut(true);
      await supabase.auth.signOut();
      router.replace('/login');
    } catch {
      setError('Failed to sign out');
    } finally {
      setSigningOut(false);
    }
  };

  const formatDate = (date: string | undefined) => {
    if (!date) return '—';
    return new Date(date).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  const truncateUuid = (uuid: string) => uuid.slice(0, 8) + '…';

  const getRoleBadgeClasses = (role: string) => {
    switch (role?.toLowerCase()) {
      case 'admin':
        return 'border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] text-[var(--ef-purple-accent)]';
      case 'owner':
        return 'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]';
      default:
        return 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-secondary)]';
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <section>
        <p className="text-[12px] font-semibold text-[var(--ef-purple-accent)]">
          Platform · Preferences &amp; Organization
        </p>
        <h1 className="ef-display mt-1 text-[26px] font-bold tracking-tight text-[var(--ef-text-primary)]">
          Workspace Settings
        </h1>
        <p className="mt-1 text-[13.5px] text-[var(--ef-text-secondary)]">
          Manage appearance, workspace density, organization identity, and team membership.
        </p>
      </section>

      {/* Workspace Appearance & Density (Flagship Synthesis Preferences) */}
      <section className="ef-precision-card p-5">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-[var(--ef-purple-primary)]" />
          <h2 className="ef-display text-[15px] font-semibold text-[var(--ef-text-primary)]">
            Appearance &amp; Workspace Density
          </h2>
        </div>
        <p className="mt-1 text-[12.5px] text-[var(--ef-text-muted)]">
          Customize theme polarity and table spacing across Executive, Operational, and Analytical workspaces.
        </p>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] p-4">
            <p className="text-[12px] font-semibold text-[var(--ef-text-primary)]">Theme Polarity</p>
            <p className="mt-0.5 text-[12px] text-[var(--ef-text-muted)]">
              Signature Dark obsidian-violet or Precision Light cool alabaster.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => setTheme('dark')}
                aria-pressed={theme === 'dark'}
                className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-[12.5px] font-semibold transition ${
                  theme === 'dark'
                    ? 'border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] text-[var(--ef-purple-accent)]'
                    : 'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                }`}
              >
                <Moon className="h-3.5 w-3.5" />
                Dark
              </button>
              <button
                type="button"
                onClick={() => setTheme('light')}
                aria-pressed={theme === 'light'}
                className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-[12.5px] font-semibold transition ${
                  theme === 'light'
                    ? 'border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] text-[var(--ef-purple-accent)]'
                    : 'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                }`}
              >
                <Sun className="h-3.5 w-3.5" />
                Light
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] p-4">
            <p className="text-[12px] font-semibold text-[var(--ef-text-primary)]">Reading Density</p>
            <p className="mt-0.5 text-[12px] text-[var(--ef-text-muted)]">
              Comfortable default spacing or Compact mode for high-volume tables.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => setDensity('comfortable')}
                aria-pressed={density === 'comfortable'}
                className={`flex-1 rounded-lg border px-3 py-2 text-[12.5px] font-semibold transition ${
                  density === 'comfortable'
                    ? 'border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] text-[var(--ef-purple-accent)]'
                    : 'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                }`}
              >
                Comfortable
              </button>
              <button
                type="button"
                onClick={() => setDensity('compact')}
                aria-pressed={density === 'compact'}
                className={`flex-1 rounded-lg border px-3 py-2 text-[12.5px] font-semibold transition ${
                  density === 'compact'
                    ? 'border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] text-[var(--ef-purple-accent)]'
                    : 'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                }`}
              >
                Compact
              </button>
            </div>
          </div>
        </div>
      </section>

      {error ? (
        <ForgeSurfaceState
          state="error"
          title="Profile Directory Query Unavailable"
          message={error}
          actionLabel="Retry"
          onAction={() => window.location.reload()}
        />
      ) : null}

      {/* Organization */}
      <section className="ef-precision-card p-5">
        <h2 className="ef-display text-[15px] font-semibold text-[var(--ef-text-primary)]">
          Organization
        </h2>
        <div className="mt-4 divide-y divide-[var(--ef-border-subtle-a60)]">
          {orgLoading ? (
            <div className="space-y-2 py-2">
              <div className="ef-skeleton h-4 w-48" />
              <div className="ef-skeleton h-4 w-32" />
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between py-2.5 text-[13px]">
                <span className="text-[var(--ef-text-muted)]">Workspace Name</span>
                <span className="font-semibold text-[var(--ef-text-primary)]">
                  {organization?.name || '—'}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5 text-[13px]">
                <span className="text-[var(--ef-text-muted)]">Organization ID</span>
                <span className="ef-tabular text-[var(--ef-text-secondary)]">
                  {organization?.id ? truncateUuid(organization.id) : '—'}
                </span>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Profile */}
      <section className="ef-precision-card p-5">
        <h2 className="ef-display text-[15px] font-semibold text-[var(--ef-text-primary)]">
          Your Profile
        </h2>
        <div className="mt-4 divide-y divide-[var(--ef-border-subtle-a60)]">
          {dataLoading ? (
            <div className="space-y-2 py-2">
              <div className="ef-skeleton h-4 w-56" />
              <div className="ef-skeleton h-4 w-40" />
            </div>
          ) : userProfile ? (
            <>
              <div className="flex items-center justify-between py-2.5 text-[13px]">
                <span className="text-[var(--ef-text-muted)]">Display Name</span>
                <span className="font-semibold text-[var(--ef-text-primary)]">
                  {userProfile.display_name || '—'}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5 text-[13px]">
                <span className="text-[var(--ef-text-muted)]">Email</span>
                <span className="text-[var(--ef-text-secondary)]">
                  {userProfile.email || '—'}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5 text-[13px]">
                <span className="text-[var(--ef-text-muted)]">Role</span>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold capitalize ${getRoleBadgeClasses(userProfile.role)}`}
                >
                  {userProfile.role}
                </span>
              </div>
            </>
          ) : (
            <p className="py-2 text-[13px] text-[var(--ef-text-muted)]">
              Profile details unavailable in current schema view.
            </p>
          )}
        </div>
      </section>

      {/* Team Members */}
      <section className="ef-precision-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-5 py-3.5">
          <h2 className="ef-display text-[15px] font-semibold text-[var(--ef-text-primary)]">
            Team Members
          </h2>
          <span className="ef-tabular rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-2.5 py-0.5 text-[11.5px] font-semibold text-[var(--ef-text-secondary)]">
            {dataLoading ? '—' : teamMembers.length}
          </span>
        </div>
        {dataLoading ? (
          <div className="space-y-3 p-5">
            <div className="ef-skeleton h-10 w-full" />
            <div className="ef-skeleton h-10 w-full" />
          </div>
        ) : teamMembers.length > 0 ? (
          <div className="divide-y divide-[var(--ef-border-subtle-a60)]">
            {teamMembers.map((member) => (
              <div key={member.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-semibold text-[var(--ef-text-primary)]">
                    {member.display_name}
                  </p>
                  <p className="truncate text-[12px] text-[var(--ef-text-muted)]">
                    {member.email} · Joined {formatDate(member.created_at)}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold capitalize ${getRoleBadgeClasses(member.role)}`}
                >
                  {member.role}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="p-5 text-[13px] text-[var(--ef-text-muted)]">
            No organization team members returned.
          </p>
        )}
      </section>

      {/* Session Control */}
      <section className="rounded-2xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--ef-critical)]">Session Control</h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--ef-text-secondary)]">
              Sign out of this browser session across all EightForge workspaces.
            </p>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            disabled={signingOut}
            className="shrink-0 rounded-lg border border-[var(--ef-critical-a40)] bg-[var(--ef-background-secondary)] px-4 py-2 text-[12.5px] font-semibold text-[var(--ef-critical)] transition hover:bg-[var(--ef-critical-a10)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {signingOut ? 'Signing out…' : 'Sign Out'}
          </button>
        </div>
      </section>
    </div>
  );
}
