import type { SupabaseClient } from '@supabase/supabase-js';

type Profile = {
  display_name: string | null;
  role: string | null;
  email: string | null;
};

type TeamMember = {
  id: string;
  display_name: string | null;
  role: string | null;
  created_at: string | null;
};

export type SettingsDirectory = {
  profile: Profile | null;
  team: { members: TeamMember[]; count: number | null } | null;
};

export async function readSettingsDirectory(
  client: SupabaseClient,
  userId: string,
  organizationId: string,
  signal: AbortSignal,
): Promise<SettingsDirectory> {
  const [account, profile, team] = await Promise.allSettled([
    client.auth.getUser(),
    client
      .from('user_profiles')
      .select('display_name, role')
      .eq('id', userId)
      .eq('organization_id', organizationId)
      .abortSignal(signal)
      .maybeSingle(),
    client
      .from('user_profiles')
      .select('id, display_name, role, created_at', { count: 'exact' })
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true })
      .limit(50)
      .abortSignal(signal),
  ]);

  // The email is Auth account data and is only displayed for the signed-in user.
  if (account.status !== 'fulfilled' || account.value.error || account.value.data.user?.id !== userId) {
    return { profile: null, team: null };
  }

  return {
    profile: profile.status === 'fulfilled' && !profile.value.error && profile.value.data
      ? { ...profile.value.data, email: account.value.data.user.email ?? null }
      : null,
    team: team.status === 'fulfilled' && !team.value.error && team.value.data
      ? { members: team.value.data, count: team.value.count }
      : null,
  };
}
