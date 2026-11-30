import React, { useState } from 'react';
import { useUiLanguage, translateUi } from '../utils/uiLanguage';
import { 
  Home,
  Bot, 
  Plus, 
  Menu, 
  HelpCircle, 
  Settings,
  Compass,
  Film,
  Mic,
  Share2,
  Cpu,
  Terminal,
  GitBranch,
  BarChart3,
  Layers,
  Camera,
  UserCircle2,
  Video,
  MoreVertical,
  X
} from 'lucide-react';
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

export const Header: React.FC<HeaderProps> = ({
  onOpenDrawer,
  onNewChat,
  onOpenGuide,
  onOpenSettings,
  conversationCount,
  serverHealth,
  activeView,
  onSelectView
}) => {
  const language = useUiLanguage();
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const navTabs: { id: AppView; label: string; icon: React.FC<{ className?: string }> }[] = [
    { id: 'home', label: 'Social Feed', icon: Home },
    { id: 'command', label: 'AAKSH Command Center', icon: Bot },
    { id: 'monitor', label: 'System Monitor', icon: Cpu },
  ];

  return (
    <header className="sticky top-0 z-40 w-full max-w-full bg-white/95 backdrop-blur-md border-b border-slate-200 px-2.5 sm:px-4 md:px-6 py-1.5 shadow-2xs">
      <div className="max-w-6xl mx-auto flex flex-col gap-1.5 w-full min-w-0">
        
        {/* Top Header Row */}
        <div className="flex items-center justify-between gap-1.5 sm:gap-3 w-full min-w-0">
          {/* Left: Sidebar toggle & Title */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={onOpenDrawer}
              className="p-2 min-w-[38px] min-h-[38px] rounded-xl text-slate-600 hover:text-blue-700 bg-slate-50 hover:bg-blue-50 border border-slate-200 hover:border-emerald-200 transition-colors relative flex items-center justify-center cursor-pointer flex-shrink-0"
              title={translateUi("Open chat history", language)}
              aria-label={translateUi("Open chat history", language)}
            >
              <Menu className="w-4 h-4" />
              {conversationCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-blue-700 text-[9px] font-mono text-white flex items-center justify-center font-bold shadow-xs">
                  {conversationCount}
                </span>
              )}
            </button>

            <div 
              onClick={() => onSelectView('home')}
              className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer"
            >
              <img 
                src="/aaksh-ai-autopilot-icon.svg" 
                alt="AAKSH AI AUTOPILOT" 
                className="w-8 h-8 sm:w-9 sm:h-9 rounded-full object-cover border border-blue-500 shadow-xs flex-shrink-0" 
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <h1 className="font-bold text-xs sm:text-sm md:text-base text-slate-900 truncate">
                    AAKSH AI AUTOPILOT
                  </h1>
                  <span className="hidden md:inline-flex text-[9px] font-mono uppercase px-1.5 py-0.2 rounded-md bg-blue-100 text-blue-900 border border-blue-300 font-bold flex-shrink-0">
                    Techar Aaksh
                  </span>
                </div>
                <p className="text-[10px] text-slate-500 font-mono hidden xs:block truncate">
                  Midnight Navy AI Control Center
                </p>
              </div>
            </div>
          </div>

          {/* Right: Actions */}
          <div className="flex items-center gap-1 sm:gap-1.5 flex-shrink-0">
            <div className="relative">
              <button type="button" onClick={() => { setProfileMenuOpen(v => !v); setMoreMenuOpen(false); }} className="p-2 min-w-[40px] min-h-[40px] rounded-full border border-slate-200 bg-white text-slate-700 hover:bg-blue-50" aria-label="Switch dashboard" aria-expanded={profileMenuOpen}>
                <UserCircle2 className="w-5 h-5" />
              </button>
              {profileMenuOpen && <div className="absolute right-0 top-12 z-50 w-64 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
                <button type="button" onClick={() => { onOpenSettings(); setProfileMenuOpen(false); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm font-semibold text-slate-800 hover:bg-blue-50"><Settings className="h-4 w-4 text-blue-700"/>Profile & Settings</button>
                <div className="my-1 border-t border-slate-100"/><p className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Switch dashboard</p>
                {navTabs.map(tab => { const Icon = tab.icon; return <button key={tab.id} type="button" onClick={() => { onSelectView(tab.id); setProfileMenuOpen(false); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-slate-700 hover:bg-blue-50"><Icon className="h-4 w-4 text-blue-700"/><span>{tab.label}</span></button>; })}
              </div>}
            </div>
            <div className="relative">
              <button type="button" onClick={() => { setMoreMenuOpen(v => !v); setProfileMenuOpen(false); }} className="p-2 min-w-[40px] min-h-[40px] rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-blue-50" aria-label="More settings" aria-expanded={moreMenuOpen}>
                {moreMenuOpen ? <X className="w-5 h-5"/> : <MoreVertical className="w-5 h-5"/>}
              </button>
              {moreMenuOpen && <div className="absolute right-0 top-12 z-50 w-56 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
                <button type="button" onClick={() => { onOpenSettings(); setMoreMenuOpen(false); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-slate-700 hover:bg-blue-50"><Settings className="h-4 w-4"/>Settings & Preferences</button>
                <button type="button" onClick={() => { onSelectView('videoCall'); setMoreMenuOpen(false); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-slate-700 hover:bg-blue-50"><Video className="h-4 w-4"/>AI Video Call</button>
                <button type="button" onClick={() => { onOpenGuide(); setMoreMenuOpen(false); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-slate-700 hover:bg-blue-50"><HelpCircle className="h-4 w-4"/>Help & Testing Guide</button>
                <button type="button" onClick={() => { onSelectView('chat'); onNewChat(); setMoreMenuOpen(false); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-slate-700 hover:bg-blue-50"><Plus className="h-4 w-4"/>New AI Chat</button>
              </div>}
            </div>

            {/* Guide & testing button */}
            <button
              type="button"
              onClick={onOpenGuide}
              className="flex items-center gap-1 px-2 sm:px-2.5 py-1.5 min-h-[38px] rounded-xl text-slate-600 hover:text-emerald-700 bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-200 text-xs transition-colors cursor-pointer"
              title="Testing guide"
              aria-label="Testing guide"
            >
              <HelpCircle className="w-4 h-4 text-emerald-600 flex-shrink-0" />
              <span className="hidden md:inline font-medium">{translateUi("Guide", language)}</span>
            </button>

            {/* New Chat Button */}
            <button
              type="button"
              onClick={() => {
                onSelectView('chat');
                onNewChat();
              }}
              className="flex items-center gap-1 px-2.5 sm:px-3 py-1.5 min-h-[38px] rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-medium text-xs shadow-xs transition-all cursor-pointer"
              title={translateUi("Start new chat", language)}
              aria-label={translateUi("Start new chat", language)}
            >
              <Plus className="w-4 h-4 flex-shrink-0" />
              <span className="hidden xs:inline">{translateUi("New Chat", language)}</span>
            </button>
          </div>
        </div>

        {/* Bottom: Control Center Module Navigation Tabs (Responsive & Touch Friendly) */}
        <nav 
          aria-label="Triple dashboard navigation"
          className="flex items-center gap-1 sm:gap-1.5 overflow-x-auto scrollbar-none py-1 -mx-1 px-1 min-w-0"
        >
          {navTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectView(tab.id)}
                className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer flex-shrink-0 min-h-[34px] ${
                  isActive
                    ? 'bg-blue-700 text-white shadow-2xs font-bold'
                    : 'text-slate-600 hover:text-blue-900 hover:bg-blue-50/70 bg-slate-50 border border-slate-200/70'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-white' : 'text-blue-700'}`} />
                <span>{translateUi(tab.label, language)}</span>
              </button>
            );
          })}
        </nav>

      </div>
    </header>
  );
};
