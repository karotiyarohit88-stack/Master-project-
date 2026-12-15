import React, { useEffect, useState } from 'react';
import { ArrowLeft, ShieldCheck, CircleHelp, Video, Gamepad2, Newspaper, TrendingUp, Palette, Share2, Users, AlertTriangle } from 'lucide-react';
import type { AppView } from '../types';
import type { TenantRole } from '../utils/navigation';
import { getCsrfHeaders } from '../utils/csrf';

const config: Partial<Record<AppView, { title: string; description: string; provider: string; detail: string; status?: 'setup_required' | 'ready' }>> = {
  videoUpload: { title: 'Video Upload', description: 'Upload an existing video asset to your workspace.', provider: 'Media upload / storage adapter', detail: 'No dedicated upload endpoint and verified storage workflow is exposed by this dashboard yet.' },
  liveShare: { title: 'Live Share', description: 'Prepare a live sharing session.', provider: 'Live streaming provider', detail: 'No live-streaming provider, stream key, or verified session endpoint is configured. Live broadcast is not started.' },
  gameGenerator: { title: 'AI Video Game Generator', description: 'Plan game concepts, characters, levels and playable builds.', provider: 'Game engine / generation provider', detail: 'No verified game-generation adapter is currently exposed in this workspace.' },
  liveNews: { title: 'Live News Dashboard', description: 'A workspace for verified live-news sources, summaries and alerts.', provider: 'Live News / search provider', detail: 'Live news retrieval is not enabled here until an Owner configures and verifies a provider.' },
  marketingGrowth: { title: 'Marketing & Business Growth', description: 'Prepare campaigns, content calendars and business growth workflows.', provider: 'Marketing / publishing integrations', detail: 'External campaign execution and paid promotion remain disabled until configured and Owner-approved.' },
  generatorStudio: { title: 'All-in-One AI Generator Studio', description: 'Organize banner, poster and content creation in one place.', provider: 'Image / content generation provider', detail: 'No image-generation provider is connected to this workspace view. No asset has been generated.' },
  sharing: { title: 'Link & Profile Sharing Dashboard', description: 'Manage profile links and shareable workspace content.', provider: 'Public profile / link service', detail: 'Only existing social-feed sharing is available. A dedicated public-profile link adapter is not verified.' },
  invitations: { title: 'Team Invitations', description: 'Review the invitation-management entry point.', provider: 'Tenant invitation service', status: 'ready', detail: 'Use the existing Owner-only invitation panel in the top-right account shell. This workspace itself does not create invitations; no invitation has been sent.' },
  emergencyHalt: { title: 'Emergency Halt', description: 'Review the safety control entry point.', provider: 'Server-side Emergency Halt', status: 'ready', detail: 'This page reads and changes only the authoritative server-side Emergency Halt through the existing Owner-only, CSRF-protected endpoint.' }
};

const icons: Partial<Record<AppView, React.FC<{ className?: string }>>> = {
  videoUpload: Video, liveShare: Video, gameGenerator: Gamepad2, liveNews: Newspaper, marketingGrowth: TrendingUp,
  generatorStudio: Palette, sharing: Share2, invitations: Users, emergencyHalt: AlertTriangle
};

export const SuperAppDashboard: React.FC<{ view: AppView; onSelectView: (view: AppView) => void; role: TenantRole }> = ({ view, onSelectView, role }) => {
  const [haltState, setHaltState] = useState<{ halted: boolean; reason?: string; updatedAt?: string } | null>(null);
  const [haltError, setHaltError] = useState('');
  const [haltBusy, setHaltBusy] = useState(false);
  useEffect(() => {
    if (view !== 'emergencyHalt' || role !== 'owner') return;
    let active = true;
    fetch('/api/emergency-halt', { credentials: 'same-origin', cache: 'no-store' })
      .then(async response => { const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || 'Emergency Halt status is unavailable.'); if (active && data.state) setHaltState(data.state); })
      .catch(error => { if (active) setHaltError(error instanceof Error ? error.message : 'Emergency Halt status is unavailable.'); });
    return () => { active = false; };
  }, [view, role]);
  const changeHalt = async () => {
    if (role !== 'owner' || !haltState || haltBusy) return;
    const nextHalted = !haltState.halted;
    const reason = nextHalted ? window.prompt('Reason for activating Emergency Halt (required):') : 'Owner explicitly released Emergency Halt';
    if (reason === null || (nextHalted && !reason.trim())) return;
    if (!window.confirm(nextHalted ? 'Confirm: block AI and agent execution for this Owner?' : 'Confirm: release Emergency Halt?')) return;
    setHaltBusy(true); setHaltError('');
    try {
      const response = await fetch('/api/emergency-halt', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() }, body: JSON.stringify({ confirm: true, halted: nextHalted, reason }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.state) throw new Error(data.error || 'Emergency Halt update was not confirmed by the server.');
      setHaltState(data.state);
    } catch (error) { setHaltError(error instanceof Error ? error.message : 'Emergency Halt update failed.'); }
    finally { setHaltBusy(false); }
  };
  const item = config[view];
  if (!item) return null;
  const Icon = icons[view] || CircleHelp;
  const isOwner = role === 'owner';
  return <main className="flex-1 min-w-0 overflow-y-auto bg-slate-50 p-3 sm:p-5">
    <section className="mx-auto w-full max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={() => onSelectView('profile')} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-blue-50"><ArrowLeft className="h-4 w-4"/> Back to Dashboards</button>
        <button type="button" onClick={() => onSelectView('home')} className="min-h-10 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800">Home</button>
      </div>
      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
        <div className="flex items-start gap-3"><span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-blue-50 text-blue-700"><Icon className="h-6 w-6"/></span><div className="min-w-0"><p className="text-xs font-bold uppercase tracking-wide text-blue-700">AAKSH Workspace</p><h1 className="mt-1 text-xl font-bold text-slate-900">{item.title}</h1><p className="mt-1 text-sm text-slate-600">{item.description}</p></div></div>
        <div className={'mt-5 rounded-2xl border p-4 ' + (item.status === 'ready' ? 'border-blue-200 bg-blue-50' : 'border-amber-200 bg-amber-50')}>
          <div className={'flex items-center gap-2 text-sm font-bold ' + (item.status === 'ready' ? 'text-blue-900' : 'text-amber-900')}><AlertTriangle className="h-4 w-4"/>{item.status === 'ready' ? 'Existing integration available' : 'Setup required'}</div>
          <p className={'mt-2 text-sm ' + (item.status === 'ready' ? 'text-blue-950' : 'text-amber-950')}>{item.detail}</p>
          <p className={'mt-2 text-xs ' + (item.status === 'ready' ? 'text-blue-900' : 'text-amber-900')}>Provider: {item.provider} · Status: <strong>{item.status || 'setup_required'}</strong></p>
        </div>
        <div className="mt-4 rounded-2xl border border-blue-100 bg-blue-50 p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-blue-900"><ShieldCheck className="h-4 w-4"/> Owner Approval Gate</div>
          <p className="mt-2 text-sm text-blue-900">Generation, paid API use, publishing, live calls, or other external-impact actions must pass the existing server-side policy and Tenant Owner approval. {isOwner ? 'You are signed in as Tenant Owner; approval is still action-specific.' : 'You can prepare or request work, but cannot approve or execute Owner-only actions.'}</p>
        </div>
        {view === 'emergencyHalt' && role === 'owner' && <div className="mt-4 rounded-2xl border border-slate-200 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-xs text-slate-500">Server-confirmed state</p><p className="mt-1 text-base font-bold text-slate-900">{haltState ? (haltState.halted ? 'Emergency Halt ACTIVE' : 'Emergency Halt RELEASED') : 'Checking status…'}</p>{haltState?.reason && <p className="mt-1 text-xs text-slate-600">Reason: {haltState.reason}</p>}</div>
          <button type="button" disabled={!haltState || haltBusy} onClick={() => void changeHalt()} className="min-h-11 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50">{haltBusy ? 'Saving…' : haltState?.halted ? 'Release Halt' : 'Activate Halt'}</button></div>
          {haltError && <p role="alert" className="mt-3 text-xs text-amber-800">{haltError} Execution remains fail-closed if state cannot be verified.</p>}
          <p className="mt-3 text-xs text-slate-500">Owner-only control. A change is shown only after the existing server endpoint confirms the saved state.</p>
        </div>}
        {view === 'emergencyHalt' && role !== 'owner' && <p className="mt-4 text-sm text-slate-600">This control is available to the Tenant Owner only.</p>}
        {view !== 'emergencyHalt' && <p className="mt-4 text-xs text-slate-500">No API call, external action, paid usage, or successful generation is claimed by opening this workspace.</p>}
      </section>
      <div className="flex flex-wrap gap-2"><button type="button" onClick={() => onSelectView('command')} className="min-h-11 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-blue-50">Open AI Command Center</button><button type="button" onClick={() => onSelectView('profile')} className="min-h-11 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800">All Dashboards</button></div>
    </section>
  </main>;
};
