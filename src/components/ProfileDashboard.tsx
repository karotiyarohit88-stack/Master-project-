import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CircleUserRound, Settings, ShieldCheck, UserRound, Youtube, Clapperboard, Gamepad2, Video, Newspaper, TrendingUp, Palette, Share2, Bot, Lock } from 'lucide-react';
import type { AppView } from '../types';
import { roleLabel, type TenantRole } from '../utils/navigation';
import { PageState } from './PageState';

type SessionUser = { id: string; email: string; displayName: string; role: TenantRole };
const dashboards: Array<{ title: string; detail: string; view: AppView; icon: React.FC<{ className?: string }>; ownerOnly?: boolean; readiness: string }> = [
  { title: 'YouTube Cartoon Clone Autopilot', detail: 'Alarm preview, trending setup, English script, cartoon clone and private approval queue', view: 'youtubeAutopilot', icon: Youtube, ownerOnly: true, readiness: 'Owner-only · private drafts' },
  { title: 'AI Video Generator', detail: 'Open the existing video generation workspace', view: 'video', icon: Clapperboard, readiness: 'Provider readiness checked in workspace' },
  { title: 'AI Video Game Generator', detail: 'Game concepts and generation workspace', view: 'gameGenerator', icon: Gamepad2, readiness: 'setup_required until provider is verified' },
  { title: 'AI Video Call & Chat', detail: 'Open the existing camera-assisted AI conversation', view: 'videoCall', icon: Video, readiness: 'Camera / voice permissions may be required' },
  { title: 'Live News Dashboard', detail: 'Verified live-news sources, summaries and alerts', view: 'liveNews', icon: Newspaper, readiness: 'setup_required until provider is verified' },
  { title: 'Marketing & Business Growth', detail: 'Campaign planning, content and guarded automation', view: 'marketingGrowth', icon: TrendingUp, readiness: 'External actions require Owner approval' },
  { title: 'All-in-One AI Generator Studio', detail: 'Banner, poster and content creation workspace', view: 'generatorStudio', icon: Palette, readiness: 'setup_required until generator is verified' },
  { title: 'Link & Profile Sharing Dashboard', detail: 'Social feed sharing and public profile links', view: 'sharing', icon: Share2, readiness: 'Existing social sharing only' },
  { title: 'AI Old Command Center', detail: 'Classic AAKSH assistant and command workspace', view: 'command', icon: Bot, readiness: 'Existing assistant workspace' }
];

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
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void loadUser(); }, [loadUser]);

  return (
    <main className="flex-1 min-w-0 overflow-y-auto bg-slate-50 p-3 sm:p-5">
      <section className="mx-auto w-full max-w-5xl space-y-4">
        <button type="button" onClick={() => onSelectView('home')} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-blue-50"><ArrowLeft className="h-4 w-4" /> Back to Home</button>
        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
          <div className="bg-gradient-to-r from-blue-800 to-blue-600 px-5 py-7 text-white sm:px-7">
            <div className="flex items-center gap-3"><div className="flex h-14 w-14 items-center justify-center rounded-full border border-white/30 bg-white/15"><CircleUserRound className="h-8 w-8" /></div><div><p className="text-xs font-semibold uppercase tracking-wider text-blue-100">Personal account</p><h1 className="text-xl font-bold">My Profile & Dashboards</h1><p className="text-xs text-blue-100">Your AAKSH workspaces in one place</p></div></div>
          </div>
          <div className="space-y-4 p-4 sm:p-6">
            {loading && <PageState state="loading" title="Loading account details" detail="Please wait while we open your profile." />}
            {error && <PageState state="error" title="Account details unavailable" detail={error} actionLabel="Try again" onAction={() => void loadUser()} />}
            {!loading && !error && !user && <PageState state="empty" title="No account details available" detail="Sign in again or contact your workspace owner if this continues." />}
            {!loading && !error && user && <>
              <PageState state="success" title="Profile loaded" detail="Your account and dashboard access are ready." />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4"><UserRound className="h-5 w-5 text-blue-700"/><div className="min-w-0"><p className="text-xs text-slate-500">Name</p><p className="break-words text-sm font-semibold text-slate-900">{user.displayName || 'Account user'}</p></div></div>
                <div className="rounded-2xl border border-slate-200 p-4"><p className="text-xs text-slate-500">Email</p><p className="break-all text-sm font-semibold text-slate-900">{user.email}</p></div>
                <div className="flex items-center gap-3 rounded-2xl border border-blue-100 bg-blue-50 p-4"><ShieldCheck className="h-5 w-5 text-blue-700"/><div><p className="text-xs text-blue-700">Workspace role</p><p className="text-sm font-bold text-blue-900">{roleLabel(user.role)}</p></div></div>
              </div>
              <div className="flex flex-wrap items-end justify-between gap-2"><div><h2 className="text-base font-bold text-slate-900">Multiple Dashboards Hub</h2><p className="mt-1 text-xs text-slate-500">Choose a workspace. Missing integrations are clearly marked setup_required.</p></div><span className="rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-800">9 Dashboards</span></div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {dashboards.map(item => { const Icon = item.icon; const locked = Boolean(item.ownerOnly && user.role !== 'owner'); return <button key={item.view} type="button" disabled={locked} onClick={() => onSelectView(item.view)} className="group flex min-h-36 flex-col items-start rounded-2xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-blue-300 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60">
                  <span className="flex w-full items-center justify-between"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Icon className="h-5 w-5"/></span>{locked ? <Lock className="h-4 w-4 text-slate-400"/> : <span className="text-[10px] font-bold text-blue-700">OPEN →</span>}</span>
                  <span className="mt-3 text-sm font-bold text-slate-900">{item.title}</span><span className="mt-1 text-xs leading-5 text-slate-600">{item.detail}</span><span className="mt-auto pt-2 text-[10px] font-semibold text-slate-500">{locked ? 'Owner access required' : item.readiness}</span>
                </button>; })}
              </div>
              <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                <button type="button" onClick={onOpenSettings} className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800"><Settings className="h-4 w-4" /> Account & Settings</button>
                <button type="button" onClick={() => onSelectView('home')} className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"><ArrowLeft className="h-4 w-4" /> Return to Home Feed</button>
              </div>
            </>}
          </div>
        </div>
      </section>
    </main>
  );
};
