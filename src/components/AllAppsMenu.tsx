import React, { useState } from 'react';
import { Activity, ArrowUpRight, Bot, Camera, Compass, Plus, ChartNoAxesCombined, Clapperboard, GitBranch, Home, ListChecks, MessageCircle, Mic, PanelsTopLeft, Plug, ScrollText, Send, Settings, Video, Workflow, X, Gamepad2, Newspaper, TrendingUp, Palette, Share2, ShieldCheck, Users, ShieldAlert, Upload, Radio, Youtube } from 'lucide-react';
import type { AppView } from '../types';
import { getVisibleModules, type TenantRole } from '../utils/navigation';

const icons = { home: Home, compass: Compass, plus: Plus, 'message-circle': MessageCircle, bot: Bot, 'git-branch': GitBranch, 'list-checks': ListChecks, clapperboard: Clapperboard, mic: Mic, send: Send, camera: Camera, video: Video, 'panels-top-left': PanelsTopLeft, workflow: Workflow, 'chart-no-axes-combined': ChartNoAxesCombined, plug: Plug, 'scroll-text': ScrollText, activity: Activity, 'gamepad-2': Gamepad2, newspaper: Newspaper, 'trending-up': TrendingUp, palette: Palette, 'share-2': Share2, 'shield-check': ShieldCheck, users: Users, 'shield-alert': ShieldAlert, upload: Upload, radio: Radio, youtube: Youtube } as const;

export const AllAppsMenu: React.FC<{
  role: TenantRole;
  onSelectView: (view: AppView) => void;
  onOpenSettings: () => void;
}> = ({ role, onSelectView, onOpenSettings }) => {
  const [open, setOpen] = useState(false);
  const modules = getVisibleModules(role);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Open all apps and modules" aria-haspopup="dialog" className="flex min-h-12 min-w-[64px] flex-col items-center justify-center rounded-xl px-2 text-blue-700 hover:bg-blue-50">
        <PanelsTopLeft className="h-5 w-5" /><span className="mt-0.5 text-[10px] font-semibold">All Apps</span>
      </button>
      {open && <div className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/40 p-0 sm:items-center sm:p-4" onMouseDown={event => { if (event.target === event.currentTarget) setOpen(false); }}>
        <section role="dialog" aria-modal="true" aria-label="All Apps and Modules" className="max-h-[85dvh] w-full max-w-2xl overflow-y-auto rounded-t-3xl border border-slate-200 bg-white p-4 shadow-2xl sm:rounded-3xl sm:p-6">
          <div className="mb-4 flex items-center justify-between gap-3"><div><h2 className="text-lg font-bold text-slate-900">All Apps & Modules</h2><p className="text-xs text-slate-500">Open an available workspace module.</p></div><button type="button" onClick={() => setOpen(false)} aria-label="Close All Apps" className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-50"><X className="h-5 w-5" /></button></div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {modules.map(module => {
              const Icon = icons[module.icon as keyof typeof icons] || ArrowUpRight;
              return <button key={module.id} type="button" onClick={() => { onSelectView(module.view); setOpen(false); }} className="flex min-h-24 flex-col items-start rounded-2xl border border-slate-200 bg-white p-3 text-left hover:border-blue-300 hover:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-blue-500">
                <span className="mb-2 flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Icon className="h-5 w-5" /></span>
                <span className="text-xs font-bold text-slate-900">{module.label}</span><span className="mt-1 text-[10px] leading-4 text-slate-500">{module.description}</span>
              </button>;
            })}
          </div>
          <div className="mt-4 border-t border-slate-100 pt-3"><button type="button" onClick={() => { onOpenSettings(); setOpen(false); }} className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"><Settings className="h-4 w-4 text-blue-700" /> Account Settings</button></div>
        </section>
      </div>}
    </>
  );
};
