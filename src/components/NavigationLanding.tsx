import React from 'react';
import { ArrowRight, Clapperboard, Compass, MessageCircle, Plus, Video } from 'lucide-react';
import type { AppView } from '../types';

type LandingView = 'reels' | 'explore' | 'create' | 'messages';

const copy: Record<LandingView, { title: string; description: string; status: string }> = {
  reels: { title: 'Reels', description: 'The vertical Reels feed, durable media playback and creator interactions are scheduled for later implementation phases. No sample or fake videos are displayed here.', status: 'NOT_TESTED' },
  explore: { title: 'Explore', description: 'People discovery, hashtag search and ranked content discovery will be connected to the real social APIs in a later phase. No demo search results are shown.', status: 'NOT_TESTED' },
  create: { title: 'Create', description: 'Choose an existing creation workflow. These destinations use the current application modules; they do not imply that future Reels processing is already available.', status: 'VERIFIED_PASS' },
  messages: { title: 'Messages', description: 'Direct and group messaging will be connected to tenant-scoped PostgreSQL APIs in a later phase. No fake conversations are displayed.', status: 'NOT_TESTED' }
};

export const NavigationLanding: React.FC<{ view: LandingView; onSelectView: (view: AppView) => void }> = ({ view, onSelectView }) => {
  const item = copy[view];
  const actions = view === 'create'
    ? [
        { label: 'Create a social post', detail: 'Open the existing Social Feed composer', icon: Plus, target: 'home' as AppView },
        { label: 'Upload a video', detail: 'Open the current video upload workflow', icon: Video, target: 'videoUpload' as AppView },
        { label: 'Open Video Studio', detail: 'Use the existing video generation workspace', icon: Clapperboard, target: 'video' as AppView }
      ]
    : view === 'reels'
      ? [{ label: 'Open Video Studio', detail: 'Existing video creation workspace', icon: Clapperboard, target: 'video' as AppView }]
      : view === 'explore'
        ? [{ label: 'Open Social Feed', detail: 'View posts already available in your workspace', icon: Compass, target: 'home' as AppView }]
        : [{ label: 'Open AI Chat', detail: 'Use the existing AI assistant', icon: MessageCircle, target: 'chat' as AppView }];

  return (
    <main className="min-w-0 flex-1 overflow-y-auto bg-slate-50 p-3 pb-24 sm:p-5">
      <section className="mx-auto w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
        <p className="text-xs font-bold uppercase tracking-wider text-blue-700">AAKSH AI AUTOPILOT</p>
        <h1 className="mt-2 text-2xl font-bold text-slate-900">{item.title}</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">{item.description}</p>
        <div className="mt-4 inline-flex rounded-full border border-blue-100 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-800">
          {item.status}
        </div>
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          {actions.map(action => {
            const Icon = action.icon;
            return (
              <button key={action.label} type="button" onClick={() => onSelectView(action.target)} className="flex min-h-20 items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-blue-300 hover:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-blue-500">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Icon className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-slate-900">{action.label}</span><span className="mt-1 block text-xs text-slate-500">{action.detail}</span></span>
                <ArrowRight className="h-4 w-4 shrink-0 text-blue-700" />
              </button>
            );
          })}
        </div>
      </section>
    </main>
  );
};
