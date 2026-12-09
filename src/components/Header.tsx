import React, { useState } from 'react';
import { useUiLanguage, translateUi } from '../utils/uiLanguage';
import {
  Activity, AlertTriangle, Bot, Compass, Film, GitBranch, HelpCircle,
  Home, Menu, MessageCircle, MoreVertical, Plus, Settings, ShieldCheck,
  UserCircle2, Users, X, Cpu
} from 'lucide-react';
import type { ServerHealth, AppView } from '../types';
import type { TenantRole } from '../utils/navigation';
import { AllAppsMenu } from './AllAppsMenu';

interface HeaderProps {
  onOpenDrawer: () => void;
  onNewChat: () => void;
  onOpenGuide: () => void;
  onOpenSettings: () => void;
  conversationCount: number;
  serverHealth: ServerHealth | null;
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  onBack: () => void;
  canGoBack: boolean;
  onLogout: (entryMode?: 'login' | 'invite') => void;
  userRole: TenantRole;
}

const primaryNavigation: Array<{ id: AppView; label: string; icon: React.ComponentType<{ className?: string }>; ownerOnly?: boolean }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'reels', label: 'Reels', icon: Film },
  { id: 'explore', label: 'Explore', icon: Compass },
  { id: 'chat', label: 'AI Chat', icon: Bot },
  { id: 'create', label: 'Create', icon: Plus },
  { id: 'github', label: 'Projects', icon: GitBranch },
  { id: 'autopilot', label: 'AutoPilot', icon: Activity, ownerOnly: true },
  { id: 'messages', label: 'Messages', icon: MessageCircle },
  { id: 'profile', label: 'Profile', icon: UserCircle2 }
];

export const Header: React.FC<HeaderProps> = ({
  onOpenDrawer, onNewChat, onOpenGuide, onOpenSettings,
  conversationCount, serverHealth, activeView, onSelectView, onBack, canGoBack, onLogout, userRole
}) => {
  const language = useUiLanguage();
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const visibleNav = primaryNavigation.filter(item => !item.ownerOnly || userRole === 'owner');

  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-50 hidden w-60 flex-col border-r border-slate-200 bg-white shadow-sm lg:flex">
        <button type="button" onClick={() => onSelectView('home')} className="flex min-h-20 items-center gap-3 border-b border-slate-100 px-4 text-left">
          <img src="/aaksh-ai-autopilot-icon.svg" alt="AAKSH AI AUTOPILOT" className="h-10 w-10 shrink-0 rounded-full border border-blue-200 object-cover" />
          <span className="min-w-0"><span className="block text-sm font-extrabold text-slate-900">AAKSH AI</span><span className="block text-xs font-semibold text-blue-700">AUTOPILOT</span><span className="mt-0.5 block text-[10px] text-slate-500">Royal Blue Workspace</span></span>
        </button>
        <nav aria-label="Desktop primary navigation" className="flex-1 space-y-1 overflow-y-auto p-3">
          <p className="px-3 pb-2 pt-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Workspace</p>
          {visibleNav.map(item => {
            const Icon = item.icon;
            const active = activeView === item.id || (item.id === 'home' && activeView === 'create');
            return <button key={item.id} type="button" onClick={() => onSelectView(item.id)} aria-current={active ? 'page' : undefined} className={'flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-semibold transition-colors ' + (active ? 'bg-blue-50 text-blue-800' : 'text-slate-600 hover:bg-slate-50 hover:text-blue-800')}>
              <Icon className="h-4 w-4 shrink-0" /><span>{item.label}</span>
            </button>;
          })}
          <div className="my-3 border-t border-slate-100" />
          <AllAppsMenu role={userRole} onSelectView={onSelectView} onOpenSettings={onOpenSettings} />
        </nav>
        <div className="border-t border-slate-100 p-3">
          <div className="mb-2 flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
            <span className={'h-2 w-2 rounded-full ' + (serverHealth?.backend?.status === 'online' ? 'bg-blue-600' : 'bg-amber-500')} />
            Backend {serverHealth?.backend?.status === 'online' ? 'Online' : 'Checking'}
          </div>
          <button type="button" onClick={onOpenSettings} className="flex min-h-10 w-full items-center gap-2 rounded-xl px-3 text-sm text-slate-600 hover:bg-slate-50"><Settings className="h-4 w-4" />Settings</button>
        </div>
      </aside>

      <header className="sticky top-0 z-40 w-full max-w-full border-b border-slate-200 bg-white/95 px-2.5 py-1.5 shadow-2xs backdrop-blur-md sm:px-4 lg:px-6">
        <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-1.5">
          <div className="flex w-full min-w-0 items-center justify-between gap-1.5 sm:gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2.5">
              <button type="button" onClick={onBack} disabled={!canGoBack && activeView === 'home'} className="flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-2 text-slate-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-40" title="Back to previous page" aria-label="Back to previous page">
                <span aria-hidden="true" className="text-lg leading-none">←</span><span className="hidden text-xs font-semibold sm:inline">Back</span>
              </button>
              <button type="button" onClick={onOpenDrawer} className="relative flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600 hover:bg-blue-50 hover:text-blue-700" title={translateUi('Open chat history', language)} aria-label={translateUi('Open chat history', language)}>
                <Menu className="h-4 w-4" />
                {conversationCount > 0 && <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-blue-600 text-[9px] font-bold text-white">{conversationCount}</span>}
              </button>
              <button type="button" onClick={() => onSelectView('home')} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                <img src="/aaksh-ai-autopilot-icon.svg" alt="AAKSH AI AUTOPILOT" className="h-8 w-8 shrink-0 rounded-full border border-blue-300 object-cover sm:h-9 sm:w-9" />
                <span className="min-w-0"><span className="block truncate text-xs font-extrabold text-slate-900 sm:text-sm">AAKSH AI AUTOPILOT</span><span className="hidden truncate text-[10px] text-slate-500 sm:block">Royal Blue AI Workspace</span></span>
              </button>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <div className="relative">
                <button type="button" onClick={() => setAccountMenuOpen(value => !value)} className="flex min-h-10 min-w-10 items-center justify-center rounded-full border border-slate-200 bg-white text-blue-700 hover:bg-blue-50" aria-label="Account menu" aria-expanded={accountMenuOpen}><UserCircle2 className="h-5 w-5" /></button>
                {accountMenuOpen && <div role="menu" aria-label="Account menu" className="absolute right-0 top-12 z-50 max-h-[75dvh] w-64 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
                  <button role="menuitem" type="button" onClick={() => { onSelectView('profile'); setAccountMenuOpen(false); }} className="flex min-h-11 w-full items-center rounded-xl px-3 text-left text-sm text-slate-700 hover:bg-blue-50">My Profile & Account</button>
                  <button role="menuitem" type="button" onClick={() => { void onLogout('login'); setAccountMenuOpen(false); }} className="flex min-h-11 w-full items-center rounded-xl px-3 text-left text-sm text-slate-700 hover:bg-blue-50">Login</button>
                  <button role="menuitem" type="button" onClick={() => { void onLogout('invite'); setAccountMenuOpen(false); }} className="flex min-h-11 w-full items-center rounded-xl px-3 text-left text-sm text-slate-700 hover:bg-blue-50">New Registration</button>
                  <button role="menuitem" type="button" onClick={() => { onOpenSettings(); setAccountMenuOpen(false); }} className="flex min-h-11 w-full items-center rounded-xl px-3 text-left text-sm text-slate-700 hover:bg-blue-50">Forgot / Change Password</button>
                  <div className="my-1 border-t border-slate-100" />
                  <button role="menuitem" type="button" onClick={() => { void onLogout(); setAccountMenuOpen(false); }} className="flex min-h-11 w-full items-center rounded-xl px-3 text-left text-sm font-semibold text-blue-700 hover:bg-blue-50">Logout</button>
                </div>}
              </div>
              <div className="relative">
                <button type="button" onClick={() => setMoreMenuOpen(value => !value)} className="flex min-h-10 min-w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-blue-50" aria-label="More options" aria-expanded={moreMenuOpen}>{moreMenuOpen ? <X className="h-5 w-5" /> : <MoreVertical className="h-5 w-5" />}</button>
                {moreMenuOpen && <div className="absolute right-0 top-12 z-50 max-h-[75dvh] w-64 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
                  {userRole === 'owner' && <>
                    <button type="button" onClick={() => { onSelectView('approvals'); setMoreMenuOpen(false); }} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-slate-700 hover:bg-blue-50"><ShieldCheck className="h-4 w-4 text-blue-700" />Approval Gateway</button>
                    <p className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">Owner Controls</p>
                    <button type="button" onClick={() => { onSelectView('emergencyHalt'); setMoreMenuOpen(false); }} id="owner-emergency-halt" className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-slate-700 hover:bg-blue-50"><AlertTriangle className="h-4 w-4 text-red-600" />Emergency Halt Status</button>
                    <button type="button" onClick={() => { onSelectView('logs'); setMoreMenuOpen(false); }} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-slate-700 hover:bg-blue-50"><Activity className="h-4 w-4 text-blue-700" />Activity Logs</button>
                    <button type="button" onClick={() => { onSelectView('invitations'); setMoreMenuOpen(false); }} id="owner-invitation-panel" className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-slate-700 hover:bg-blue-50"><Users className="h-4 w-4 text-blue-700" />Team Invitations</button>
                    <div className="my-1 border-t border-slate-100" />
                  </>}
                  <button type="button" onClick={() => { onOpenSettings(); setMoreMenuOpen(false); }} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-slate-700 hover:bg-blue-50"><Settings className="h-4 w-4" />Account Settings</button>
                  <button type="button" onClick={() => { onOpenGuide(); setMoreMenuOpen(false); }} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-slate-700 hover:bg-blue-50"><HelpCircle className="h-4 w-4" />Help & AI Guide</button>
                  <button type="button" onClick={() => { onSelectView('chat'); onNewChat(); setMoreMenuOpen(false); }} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-slate-700 hover:bg-blue-50"><Plus className="h-4 w-4" />New AI Chat</button>
                </div>}
              </div>
              <button type="button" onClick={onOpenGuide} className="hidden min-h-10 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-600 hover:bg-blue-50 md:flex" aria-label="Help guide"><HelpCircle className="h-4 w-4 text-blue-700" /><span>Guide</span></button>
              <button type="button" onClick={() => { onSelectView('chat'); onNewChat(); }} className="flex min-h-10 items-center gap-1 rounded-xl bg-blue-600 px-2.5 text-xs font-semibold text-white shadow-sm hover:bg-blue-700 sm:px-3"><Plus className="h-4 w-4" /><span className="hidden xs:inline">New Chat</span></button>
            </div>
          </div>
          <nav aria-label="Dashboard navigation" className="flex min-w-0 items-center gap-1 overflow-x-auto py-1 scrollbar-none lg:hidden">
            {[
              { id: 'home' as AppView, label: 'Social Feed', icon: Home },
              { id: 'command' as AppView, label: 'AAKSH Command Center', icon: Bot },
              ...(userRole === 'owner' ? [{ id: 'monitor' as AppView, label: 'System Monitor', icon: Cpu }] : [])
            ].map(tab => {
              const Icon = tab.icon;
              const active = activeView === tab.id;
              return <button key={tab.id} type="button" onClick={() => onSelectView(tab.id)} className={'flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-xs font-semibold ' + (active ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-blue-50')}>
                <Icon className="h-3.5 w-3.5" />{translateUi(tab.label, language)}
              </button>;
            })}
          </nav>
        </div>
      </header>
    </>
  );
};
