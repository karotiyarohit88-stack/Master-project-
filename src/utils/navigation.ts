import type { AppView } from '../types';

export type TenantRole = 'owner' | 'admin' | 'member';

export type AppModule = {
  id: string;
  label: string;
  view: AppView;
  description: string;
  icon: string;
  ownerOnly?: boolean;
};

export const APP_MODULES: readonly AppModule[] = [
  { id: 'home', label: 'Home', view: 'home', description: 'Workspace social feed', icon: 'home' },
  { id: 'reels', label: 'Reels', view: 'reels', description: 'Vertical short-video feed · integration planned', icon: 'clapperboard' },
  { id: 'explore', label: 'Explore', view: 'explore', description: 'Discover people and content · integration planned', icon: 'compass' },
  { id: 'create', label: 'Create', view: 'create', description: 'Open existing post and video creation tools', icon: 'plus' },
  { id: 'messages', label: 'Messages', view: 'messages', description: 'Direct and group messaging · integration planned', icon: 'message-circle' },
  { id: 'chat', label: 'AI Chat', view: 'chat', description: 'Talk with your AI assistant', icon: 'message-circle' },
  { id: 'command', label: 'AI Command Center', view: 'command', description: 'Explore available AI tools', icon: 'bot' },
  { id: 'github', label: 'Projects', view: 'github', description: 'Browse connected repositories', icon: 'git-branch' },
  { id: 'tasks', label: 'Tasks & Approvals', view: 'tasks', description: 'View tenant task status', icon: 'list-checks' },
  { id: 'video', label: 'Video Studio', view: 'video', description: 'Create and review video jobs', icon: 'clapperboard' },
  { id: 'voice', label: 'Voice Studio', view: 'voice', description: 'Create voiceovers', icon: 'mic' },
  { id: 'publishing', label: 'Publishing Center', view: 'publishing', description: 'Prepare and review publishing tasks', icon: 'send' },
  { id: 'camera', label: 'Camera Studio', view: 'camera', description: 'Use local camera tools', icon: 'camera' },
  { id: 'video-call', label: 'AI Video Call', view: 'videoCall', description: 'Camera-assisted AI conversation', icon: 'video' },
  { id: 'workspace', label: 'AAKSH Workspace', view: 'aaksh', description: 'Shared work and social workspace', icon: 'panels-top-left' },
  { id: 'autopilot', label: 'AutoPilot Management', view: 'autopilot', description: 'Manage owner-authorized workflows', icon: 'workflow', ownerOnly: true },
  { id: 'youtube-autopilot', label: 'YouTube Cartoon Autopilot', view: 'youtubeAutopilot', description: 'Private-first cartoon video workflow', icon: 'youtube', ownerOnly: true },
  { id: 'game-generator', label: 'AI Video Game Generator', view: 'gameGenerator', description: 'Game creation workspace · provider setup required', icon: 'gamepad-2' },
  { id: 'live-news', label: 'Live News', view: 'liveNews', description: 'Verified news workspace · provider setup required', icon: 'newspaper' },
  { id: 'marketing-growth', label: 'Marketing & Business Growth', view: 'marketingGrowth', description: 'Campaign planning and guarded external actions', icon: 'trending-up' },
  { id: 'generator-studio', label: 'All-in-One AI Generator Studio', view: 'generatorStudio', description: 'Banner, poster and content workspace', icon: 'palette' },
  { id: 'link-sharing', label: 'Link & Profile Sharing', view: 'sharing', description: 'Social sharing and profile links', icon: 'share-2' },
  { id: 'video-upload', label: 'Video Upload', view: 'videoUpload', description: 'Video upload adapter readiness', icon: 'upload' },
  { id: 'live-share', label: 'Live Share', view: 'liveShare', description: 'Live streaming setup and readiness', icon: 'radio' },
  { id: 'approval-gateway', label: 'Approval Gateway', view: 'approvals', description: 'Owner-controlled approval decisions', icon: 'shield-check', ownerOnly: true },
  { id: 'team-invitations', label: 'Team Invitations', view: 'invitations', description: 'Invitation management entry point', icon: 'users', ownerOnly: true },
  { id: 'emergency-halt', label: 'Emergency Halt', view: 'emergencyHalt', description: 'Authoritative safety control status', icon: 'shield-alert', ownerOnly: true },
  { id: 'analytics', label: 'Analytics & Accounting', view: 'analytics', description: 'Owner operational reporting', icon: 'chart-no-axes-combined', ownerOnly: true },
  { id: 'connections', label: 'Connections & Secrets', view: 'connections', description: 'Manage protected integrations', icon: 'plug', ownerOnly: true },
  { id: 'agents', label: 'Worker Agents', view: 'agents', description: 'Owner agent configuration', icon: 'bot', ownerOnly: true },
  { id: 'logs', label: 'Audit Logs', view: 'logs', description: 'Owner-only audit history', icon: 'scroll-text', ownerOnly: true },
  { id: 'monitor', label: 'System Monitor', view: 'monitor', description: 'Owner-only system diagnostics', icon: 'activity', ownerOnly: true }
] as const;

export function getVisibleModules(role: TenantRole | null | undefined): AppModule[] {
  const effectiveRole: TenantRole = role === 'owner' || role === 'admin' ? role : 'member';
  return APP_MODULES.filter(module => !module.ownerOnly || effectiveRole === 'owner');
}

export function isOwnerOnlyView(view: AppView): boolean {
  return APP_MODULES.some(module => module.view === view && module.ownerOnly === true);
}

export function roleLabel(role: TenantRole | null | undefined): string {
  if (role === 'owner') return 'Owner';
  if (role === 'admin') return 'Admin';
  return 'Customer / Member';
}
