import React from 'react';
import { Bot, Compass, GitBranch, Home } from 'lucide-react';
import type { AppView } from '../types';
import { AllAppsMenu } from './AllAppsMenu';
import type { TenantRole } from '../utils/navigation';

interface BottomNavigationProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  onOpenSettings: () => void;
  userRole: TenantRole;
}

export const BottomNavigation: React.FC<BottomNavigationProps> = ({ activeView, onSelectView, onOpenSettings, userRole }) => {
  const items = [
    { id: 'home' as AppView, label: 'Home', icon: Home },
    { id: 'chat' as AppView, label: 'AI Chat', icon: Bot },
    { id: 'github' as AppView, label: 'Projects', icon: GitBranch },
    ...(userRole === 'owner' ? [{ id: 'autopilot' as AppView, label: 'AutoPilot', icon: Compass }] : [])
  ];

  return (
    <nav aria-label="Mobile Bottom Navigation" className="sticky bottom-0 z-40 w-full border-t border-slate-200 bg-white/95 px-1 py-1 shadow-lg backdrop-blur-md">
      <div className="mx-auto flex max-w-lg items-center justify-around gap-1">
        {items.map(item => {
          const Icon = item.icon;
          const active = activeView === item.id;
          return <button key={item.id} type="button" onClick={() => onSelectView(item.id)} aria-current={active ? 'page' : undefined} className={'flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center rounded-xl px-1 py-1.5 ' + (active ? 'bg-blue-50 text-blue-800' : 'text-slate-500 hover:bg-slate-50')}>
            <Icon className="h-5 w-5" /><span className="mt-0.5 text-[10px] font-semibold">{item.label}</span>
          </button>;
        })}
        <div className="min-w-0 flex-1"><AllAppsMenu role={userRole} onSelectView={onSelectView} onOpenSettings={onOpenSettings} /></div>
      </div>
    </nav>
  );
};
