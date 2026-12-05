import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CircleUserRound, Settings, ShieldCheck, UserRound, LayoutDashboard, Youtube, ScrollText } from 'lucide-react';
import type { AppView } from '../types';
import { roleLabel, type TenantRole } from '../utils/navigation';
import { PageState } from './PageState';

type SessionUser = { id: string; email: string; displayName: string; role: TenantRole };

export const ProfileDashboard: React.FC<{
  onOpenSettings: () => void;
  onSelectView: (view: AppView) => void;
}> = ({ onOpenSettings, onSelectView }) => {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadUser = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.user) throw new Error('unavailable');
      setUser(data.user as SessionUser);
    } catch {
      setError('We could not load your account details. Please try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadUser(); }, [loadUser]);

  return (
    <main className="flex-1 min-w-0 overflow-y-auto bg-slate-50 p-3 sm:p-5">
      <section className="mx-auto w-full max-w-3xl space-y-4">
        <button type="button" onClick={() => onSelectView('home')} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-blue-50">
          <ArrowLeft className="h-4 w-4" /> Back to Home
        </button>
        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
          <div className="bg-gradient-to-r from-blue-800 to-blue-600 px-5 py-7 text-white sm:px-7">
            <div className="flex items-center gap-3">
              <div className="flex h-14 w-14 items-center justify-center rounded-full border border-white/30 bg-white/15"><CircleUserRound className="h-8 w-8" /></div>
              <div><p className="text-xs font-semibold uppercase tracking-wider text-blue-100">Personal account</p><h1 className="text-xl font-bold">My Profile</h1><p className="text-xs text-blue-100">Your identity and workspace access</p></div>
            </div>
          </div>
          <div className="space-y-4 p-4 sm:p-6">
            {loading && <PageState state="loading" title="Loading account details" detail="Please wait while we open your profile." />}
            {error && <PageState state="error" title="Account details unavailable" detail={error} actionLabel="Try again" onAction={() => void loadUser()} />}
            {!loading && !error && !user && <PageState state="empty" title="No account details available" detail="Sign in again or contact your workspace owner if this continues." />}
            {!loading && !error && user && <>
              <PageState state="success" title="Your account is ready" detail="Your profile details were loaded successfully." />
              <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <UserRound className="h-5 w-5 text-blue-700" />
                <div className="min-w-0"><p className="text-xs text-slate-500">Name</p><p className="break-words text-sm font-semibold text-slate-900">{user.displayName || 'Account user'}</p></div>
              </div>
              <div className="rounded-2xl border border-slate-200 p-4"><p className="text-xs text-slate-500">Email</p><p className="break-all text-sm font-semibold text-slate-900">{user.email}</p></div>
              <div className="flex items-center gap-3 rounded-2xl border border-blue-100 bg-blue-50 p-4">
                <ShieldCheck className="h-5 w-5 text-blue-700" />
                <div><p className="text-xs text-blue-700">Workspace role</p><p className="text-sm font-bold text-blue-900">{roleLabel(user.role)}</p></div>
              </div>
              <div className="space-y-2">
                <h2 className="text-sm font-bold text-slate-900">Your dashboards</h2>
                <p className="text-xs text-slate-500">Open a workspace using your existing sign-in and role permissions.</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button type="button" onClick={() => onSelectView('command')} className="flex min-h-20 items-center gap-3 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-left hover:bg-blue-100">
                    <LayoutDashboard className="h-5 w-5 shrink-0 text-blue-700" />
                    <span><span className="block text-sm font-bold text-slate-900">Main Assistant Dashboard</span><span className="block text-xs text-slate-600">Open your existing assistant workspace</span></span>
                  </button>
                  <button type="button" onClick={() => onSelectView('youtubeAutopilot')} className="flex min-h-20 items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-left hover:bg-blue-50">
                    <Youtube className="h-5 w-5 shrink-0 text-blue-700" />
                    <span><span className="block text-sm font-bold text-slate-900">YouTube Autopilot</span><span className="block text-xs text-slate-600">Dedicated cartoon workflow · private drafts and Owner approval</span></span>
                  </button>
                  <button type="button" onClick={() => onSelectView('logs')} className="flex min-h-20 items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-left hover:bg-blue-50">
                    <ScrollText className="h-5 w-5 shrink-0 text-blue-700" />
                    <span><span className="block text-sm font-bold text-slate-900">Logs / Settings Dashboard</span><span className="block text-xs text-slate-600">View permitted logs or open account settings</span></span>
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button type="button" onClick={onOpenSettings} className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800"><Settings className="h-4 w-4" /> Account & Settings</button>
                <button type="button" onClick={() => onSelectView('home')} className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"><ArrowLeft className="h-4 w-4" /> Return to Dashboard</button>
              </div>
            </>}
          </div>
        </div>
      </section>
    </main>
  );
};
