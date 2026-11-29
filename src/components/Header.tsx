import React, { useEffect, useState } from 'react';
import {
  ArrowLeft, BarChart3, Bot, Camera, ChevronDown, Compass, Cpu,
  Film, GitBranch, Home, Layers, Menu, MessageSquare, Mic, Share2,
  Settings, ShieldCheck, Terminal, Users, WandSparkles, X
} from 'lucide-react';
import { useUiLanguage, translateUi } from '../utils/uiLanguage';
import { ServerHealth, AppView } from '../types';

interface HeaderProps {
  onOpenDrawer: () => void;
  onNewChat: () => void;
  onOpenGuide: () => void;
  onOpenSettings: () => void;
  conversationCount: number;
  serverHealth: ServerHealth | null;
  activeView: AppView;
  onSelectView: (view: AppView) => void;
}

type CurrentUser = { displayName?: string; email?: string; role?: string };

const navigationGroups: { title: string; items: { id: AppView; label: string; icon: React.ElementType }[] }[] = [
  { title: 'Community', items: [
    { id: 'home', label: 'Aakash Social', icon: Users },
    { id: 'overview', label: 'System Overview', icon: Home }
  ]},
  { title: 'AI & Automation', items: [
    { id: 'chat', label: 'AI Agent Chat', icon: Bot },
    { id: 'agent', label: 'Agent & Live Call', icon: MessageSquare },
    { id: 'autopilot', label: 'AutoPilot Workflows', icon: Compass }
  ]},
  { title: 'Create & Build', items: [
    { id: 'studio', label: 'Generator Studio', icon: WandSparkles },
    { id: 'builders', label: 'Marketing & Builders', icon: Layers },
    { id: 'video', label: 'Video Generator', icon: Film },
    { id: 'voice', label: 'Voice Studio', icon: Mic },
    { id: 'camera', label: 'Photo & Vision', icon: Camera }
  ]},
  { title: 'Manage', items: [
    { id: 'publishing', label: 'Social Publishing', icon: Share2 },
    { id: 'analytics', label: 'Analytics', icon: BarChart3 },
    { id: 'connections', label: 'Connections', icon: Cpu },
    { id: 'aaksh', label: 'AAKSH Workspace', icon: Layers },
    { id: 'github', label: 'GitHub Projects', icon: GitBranch },
    { id: 'tasks', label: 'Tasks & Approvals', icon: ShieldCheck },
    { id: 'agents', label: 'Worker Agents', icon: Bot },
    { id: 'logs', label: 'Audit Logs', icon: Terminal }
  ]}
];

export const Header: React.FC<HeaderProps> = ({
  onOpenDrawer, onNewChat, onOpenGuide, onOpenSettings,
  conversationCount, serverHealth, activeView, onSelectView
}) => {
  const language = useUiLanguage();
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);

  useEffect(() => {
    if (!profileOpen || currentUser || profileLoading) return;
    setProfileLoading(true);
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then(async response => response.ok ? response.json() : null)
      .then(data => { if (data?.user) setCurrentUser(data.user); })
      .catch(() => { /* profile details remain unavailable rather than fabricated */ })
      .finally(() => setProfileLoading(false));
  }, [profileOpen, currentUser, profileLoading]);

  const select = (view: AppView) => {
    onSelectView(view);
    setMenuOpen(false);
    setProfileOpen(false);
  };
  const initials = (currentUser?.displayName || currentUser?.email || 'A')
    .split(/[ @._-]+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join('') || 'A';

  return (
    <header className="sticky top-0 z-50 w-full border-b border-slate-200 bg-white/95 px-3 py-2 shadow-sm backdrop-blur-md sm:px-5">
      <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <button type="button" onClick={() => setMenuOpen(value => !value)}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-blue-50 hover:text-blue-700"
            aria-label={menuOpen ? 'Close dashboard menu' : 'Open dashboard menu'} aria-expanded={menuOpen}>
            {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
          {activeView !== 'home' && (
            <button type="button" onClick={() => select('home')}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-blue-700 hover:bg-blue-50"
              aria-label="Back to Aakash Social Home" title="Back to Home">
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <button type="button" onClick={() => select('home')} className="flex min-w-0 items-center gap-2 text-left">
            <img src="/aaksh-ai-autopilot-icon.svg" alt="AAKSH" className="h-9 w-9 shrink-0 rounded-xl border border-blue-100 object-cover" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-extrabold tracking-tight text-slate-950 sm:text-base">AAKSH AI AUTOPILOT</span>
              <span className="hidden truncate text-[11px] text-slate-500 sm:block">Social · Intelligence · Automation</span>
            </span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span className="hidden items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-semibold text-slate-600 md:inline-flex">
            <span className={`h-2 w-2 rounded-full ${serverHealth?.status === 'ok' ? 'bg-blue-600' : 'bg-slate-400'}`} />
            {serverHealth?.status === 'ok' ? 'Server available' : 'Status unknown'}
          </span>
          <button type="button" onClick={onOpenSettings}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-blue-50 hover:text-blue-700"
            aria-label="Settings" title="Settings"><Settings className="h-5 w-5" /></button>
          <button type="button" onClick={() => { setProfileOpen(value => !value); setMenuOpen(false); }}
            className="flex h-10 w-10 items-center justify-center rounded-full border-2 border-blue-500 bg-gradient-to-br from-blue-100 to-violet-100 text-sm font-extrabold text-blue-900 shadow-sm"
            aria-label="Open profile menu" aria-expanded={profileOpen} title="Profile">
            {initials}
          </button>
        </div>
      </div>

      {menuOpen && (
        <div className="absolute left-3 right-3 top-[calc(100%+0.5rem)] z-[80] max-h-[min(75dvh,680px)] overflow-y-auto rounded-3xl border border-slate-200 bg-white p-3 shadow-2xl sm:left-5 sm:right-auto sm:w-[min(680px,calc(100vw-2.5rem))]">
          <div className="mb-3 flex items-center justify-between px-2">
            <div><p className="text-sm font-extrabold text-slate-900">All dashboards</p><p className="text-xs text-slate-500">Choose a workspace</p></div>
            <button type="button" onClick={() => setMenuOpen(false)} className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-slate-100" aria-label="Close menu"><X className="h-4 w-4" /></button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {navigationGroups.map(group => (
              <section key={group.title}>
                <h3 className="px-2 pb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">{group.title}</h3>
                <div className="grid grid-cols-1 gap-1">
                  {group.items.map(item => {
                    const Icon = item.icon;
                    return <button key={item.id} type="button" onClick={() => select(item.id)}
                      className={`flex min-h-11 items-center gap-3 rounded-xl px-3 text-left text-sm font-semibold transition ${activeView === item.id ? 'bg-blue-50 text-blue-800' : 'text-slate-700 hover:bg-slate-50'}`}>
                      <Icon className="h-4 w-4 shrink-0" /><span>{item.label}</span>
                    </button>;
                  })}
                </div>
              </section>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-2 pt-3">
            <button type="button" onClick={() => { onOpenDrawer(); setMenuOpen(false); }} className="inline-flex min-h-10 items-center gap-2 rounded-xl px-3 text-xs font-semibold text-slate-600 hover:bg-slate-100">
              <MessageSquare className="h-4 w-4" />Chat history ({conversationCount})
            </button>
            <button type="button" onClick={() => { onNewChat(); select('chat'); }} className="min-h-10 rounded-xl bg-blue-600 px-4 text-xs font-bold text-white hover:bg-blue-700">New chat</button>
          </div>
        </div>
      )}

      {profileOpen && (
        <div className="absolute right-3 top-[calc(100%+0.5rem)] z-[90] w-[min(340px,calc(100vw-1.5rem))] rounded-3xl border border-slate-200 bg-white p-4 shadow-2xl sm:right-5">
          <div className="flex items-center gap-3 border-b border-slate-100 pb-4">
            <div className="flex h-12 w-12 items-center justify-center rounded-full border-2 border-blue-500 bg-gradient-to-br from-blue-100 to-violet-100 text-base font-extrabold text-blue-900">{initials}</div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold text-slate-900">{currentUser?.displayName || (profileLoading ? 'Loading profile…' : 'Signed-in account')}</p>
              <p className="truncate text-xs text-slate-500">{currentUser?.email || 'Account details unavailable'}</p>
              {currentUser?.role && <p className="mt-1 text-[10px] font-bold uppercase text-blue-700">{currentUser.role}</p>}
            </div>
          </div>
          <div className="mt-3 space-y-1">
            <button type="button" onClick={() => select('home')} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-semibold text-slate-700 hover:bg-slate-50"><Users className="h-4 w-4" />Community home</button>
            <button type="button" onClick={() => { setProfileOpen(false); onOpenSettings(); }} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-semibold text-slate-700 hover:bg-slate-50"><Settings className="h-4 w-4" />Account & settings</button>
          </div>
          <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">Account switching is not enabled by the current authentication API. This menu shows the active signed-in account only.</p>
        </div>
      )}

      <nav aria-label="Desktop dashboard shortcuts" className="mx-auto mt-2 hidden max-w-7xl gap-1 overflow-x-auto pb-0.5 scrollbar-none lg:flex">
        {[
          { id: 'home' as AppView, label: 'Social', icon: Users },
          { id: 'overview' as AppView, label: 'Overview', icon: Home },
          { id: 'agent' as AppView, label: 'AI Agent', icon: Bot },
          { id: 'autopilot' as AppView, label: 'AutoPilot', icon: Compass },
          { id: 'studio' as AppView, label: 'Studio', icon: WandSparkles },
          { id: 'builders' as AppView, label: 'Builders', icon: Layers },
          { id: 'publishing' as AppView, label: 'Publishing', icon: Share2 },
          { id: 'analytics' as AppView, label: 'Analytics', icon: BarChart3 }
        ].map(item => {
          const Icon = item.icon;
          return <button key={item.id} type="button" onClick={() => select(item.id)}
            className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl px-3 text-xs font-bold ${activeView === item.id ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-600 hover:bg-blue-50 hover:text-blue-700'}`}>
            <Icon className="h-3.5 w-3.5" />{translateUi(item.label, language)}
          </button>;
        })}
      </nav>
    </header>
  );
};
