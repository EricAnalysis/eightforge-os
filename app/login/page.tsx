'use client';

export const dynamic = 'force-dynamic';

import { useState, FormEvent } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabaseClient';
import { useRouter } from 'next/navigation';
import { EightForgeLogo } from '@/components/ui/EightForgeLogo';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    setLoading(false);

    if (error) {
      setError(error.message);
      return;
    }

    const next = new URLSearchParams(window.location.search).get('next');
    router.push(next === '/platform/workflows/assessment' ? next : '/platform/dashboard');
  };

  return (
    <div className="ef-intel-canvas flex min-h-screen flex-col items-center justify-center bg-[var(--ef-background-primary)] px-4 py-10 text-[var(--ef-text-primary)]">
      <div className="w-full max-w-[400px]">
        <div className="mb-6 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] shadow-[var(--ef-rim-light)]">
              <EightForgeLogo size={20} />
            </span>
            <span className="ef-display text-[17px] font-bold tracking-tight text-[var(--ef-text-primary)]">
              EightForge
            </span>
          </Link>
          <Link
            href="/"
            className="text-[12px] font-medium text-[var(--ef-text-muted)] transition hover:text-[var(--ef-text-primary)]"
          >
            ← Overview
          </Link>
        </div>

        <div className="ef-precision-card p-6 sm:p-7">
          <div className="mb-5">
            <h1 className="ef-display text-[20px] font-bold tracking-tight text-[var(--ef-text-primary)]">
              Sign in to EightForge
            </h1>
            <p className="mt-1 text-[13px] text-[var(--ef-text-muted)]">
              Organization-scoped authentication for your operational intelligence workspace.
            </p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label
                htmlFor="login-email"
                className="mb-1.5 block text-[12px] font-semibold text-[var(--ef-text-secondary)]"
              >
                Work Email
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] px-3.5 py-2.5 text-[13.5px] text-[var(--ef-text-primary)] placeholder:text-[var(--ef-text-muted)] outline-none transition focus:border-[var(--ef-purple-primary)]"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                required
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="mb-1.5 block text-[12px] font-semibold text-[var(--ef-text-secondary)]"
              >
                Password
              </label>
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] px-3.5 py-2.5 text-[13.5px] text-[var(--ef-text-primary)] placeholder:text-[var(--ef-text-muted)] outline-none transition focus:border-[var(--ef-purple-primary)]"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                required
              />
            </div>

            {error ? (
              <div
                role="alert"
                className="rounded-lg border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--ef-critical)]"
              >
                {error}
              </div>
            ) : null}

            <button
              type="submit"
              disabled={loading}
              className="ef-btn-primary mt-1 w-full rounded-lg px-4 py-2.5 text-[13px] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? 'Signing in…' : 'Continue to Workspace'}
            </button>
          </form>
        </div>

        <p className="mt-5 text-center text-[12px] text-[var(--ef-text-muted)]">
          Evidence-backed operational truth · Human-authorized decisions
        </p>
      </div>
    </div>
  );
}
