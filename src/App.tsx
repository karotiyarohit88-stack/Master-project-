/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { 
  Bot, 
  ShieldCheck, 
  AlertTriangle, 
  Layout, 
  Search, 
  FileCode2, 
  Plus, 
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { 
  TaskStatus, 
  AICategory, 
  ChatMessageItem, 
  ConversationSession, 
  ServerHealth, 
  RiskDetails, 
  AppSettings,
  AppView
} from './types';
import { Header } from './components/Header';
import { ChatMessage } from './components/ChatMessage';
import { ChatInput } from './components/ChatInput';
import { TaskStatusTracker } from './components/TaskStatusTracker';
import { PromptBlueprints } from './components/PromptBlueprints';
import { ConversationDrawer } from './components/ConversationDrawer';
import { TestingGuideModal } from './components/TestingGuideModal';
import { SettingsModal } from './components/SettingsModal';
import { TaskWorkflowModal, WorkflowStepItem } from './components/TaskWorkflowModal';
import { generateSandboxSimulation } from './utils/fallbackAgent';

// New Module Centers
import { HomeDashboard } from './components/HomeDashboard';
import { SocialDashboard } from './components/SocialDashboard';
import { BottomNavigation } from './components/BottomNavigation';
import { AutoPilotCenter } from './components/AutoPilotCenter';
import { YouTubeAutopilotDashboard } from './components/YouTubeAutopilotDashboard';
import { VideoGeneratorCenter } from './components/VideoGeneratorCenter';
import { VoiceStudioCenter } from './components/VoiceStudioCenter';
import { PublishingCenter } from './components/PublishingCenter';
import { ConnectionsCenter } from './components/ConnectionsCenter';
import { AutomationLogsCenter } from './components/AutomationLogsCenter';
import { GitHubCodeExplorer } from './components/GitHubCodeExplorer';
import { AnalyticsCenter } from './components/AnalyticsCenter';
import { getCsrfHeaders } from './utils/csrf';
import { DurableTaskQueuePanel } from './components/DurableTaskQueuePanel';
import { WorkerAgentsCenter } from './components/WorkerAgentsCenter';
import { AAKSHWorkspaceCenter } from './components/AAKSHWorkspaceCenter';
import { FloatingChatWidget } from './components/FloatingChatWidget';
import { CameraMediaStudio } from './components/CameraMediaStudio';
import { AIVideoCallCenter } from './components/AIVideoCallCenter';
import { ProfileDashboard } from './components/ProfileDashboard';
import { SuperAppDashboard } from './components/SuperAppDashboard';
import { OwnerApprovalPanel } from './components/OwnerApprovalPanel';
import { NavigationLanding } from './components/NavigationLanding';
import { isOwnerOnlyView, type TenantRole } from './utils/navigation';

const STORAGE_KEY = 'master_project_ai_agent_sessions_v1';
const ACTIVE_SESSION_KEY = 'master_project_ai_agent_active_v1';
const SETTINGS_KEY = 'master_project_ai_agent_settings_v1';

const DEFAULT_SETTINGS: AppSettings = {
  sendOnEnter: true,
  bubbleDensity: 'comfortable',
  fontSize: 'medium',
  showStatusTracker: true,
  soundEffects: false,
  selectedLanguage: 'auto',
  safetyControlsEnabled: false,
  alwaysActiveAfterLogin: false,
  voiceAssistantEnabled: false,
  voiceLanguage: 'en-US',
  voiceGender: 'female',
};

export default function App() {
  const [conversations, setConversations] = useState<ConversationSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [input, setInput] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [currentTaskStatus, setCurrentTaskStatus] = useState<TaskStatus>('idle');
  const [isRiskyCurrent, setIsRiskyCurrent] = useState<boolean>(false);
  const [isApproving, setIsApproving] = useState<boolean>(false);

  // Active Control Center View - defaults to Home
  const [activeView, setActiveView] = useState<AppView>('home');
  const navigationHistoryRef = useRef<AppView[]>([]);
  const previousViewRef = useRef<AppView>('home');
  const suppressHistoryRef = useRef(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [sessionRole, setSessionRole] = useState<TenantRole>('member');

  // Track in-app navigation centrally so the global Back control works on
  // dashboards and every module without changing each page component.
  useEffect(() => {
    if (suppressHistoryRef.current) {
      suppressHistoryRef.current = false;
    } else if (previousViewRef.current !== activeView) {
      navigationHistoryRef.current.push(previousViewRef.current);
      if (navigationHistoryRef.current.length > 50) navigationHistoryRef.current.shift();
    }
    previousViewRef.current = activeView;
    setCanGoBack(navigationHistoryRef.current.length > 0 || activeView !== 'home');
  }, [activeView]);

  const handleGoBack = () => {
    const previous = navigationHistoryRef.current.pop();
    suppressHistoryRef.current = true;
    setActiveView(previous || 'home');
    setCanGoBack(navigationHistoryRef.current.length > 0 || Boolean(previous && previous !== 'home'));
  };

  const handleLogout = async (entryMode: 'login' | 'invite' = 'login') => {
    try {
      sessionStorage.setItem('aaksh_auth_entry_mode', entryMode);
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        body: JSON.stringify({})
      });
    } finally {
      window.location.reload();
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('Authenticated account role is unavailable.');
        const data = await response.json();
        const role = data?.user?.role;
        if (!cancelled) setSessionRole(role === 'owner' || role === 'admin' ? role : 'member');
      })
      .catch(() => { if (!cancelled) setSessionRole('member'); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (sessionRole !== 'owner' && isOwnerOnlyView(activeView)) setActiveView('home');
  }, [activeView, sessionRole]);

  // Workflow Modal state
  const [isWorkflowModalOpen, setIsWorkflowModalOpen] = useState<boolean>(false);
  const [workflowTitle, setWorkflowTitle] = useState<string>('Master AI Task Execution Workflow');
  const [workflowCurrentStep, setWorkflowCurrentStep] = useState<number>(0);
  const [workflowSteps, setWorkflowSteps] = useState<WorkflowStepItem[]>([
    { id: 's1', name: 'Durable Task Intake', description: 'Store the requested read-only project-status task in the tenant PostgreSQL queue', toolName: 'Task Queue API', status: 'pending', expectedResult: 'PostgreSQL task ID' },
    { id: 's2', name: 'Human Approval Gate', description: 'Require an authenticated tenant Owner approval before execution', toolName: 'Approval API', status: 'waiting_approval', expectedResult: 'Recorded approval timestamp' },
    { id: 's3', name: 'Background Worker Execution', description: 'Read the fixed PROJECT_STATUS.md source; no shell commands or arbitrary file paths', toolName: 'Read-only Worker', status: 'pending', expectedResult: 'Bounded task result' },
    { id: 's4', name: 'Persist & Review Result', description: 'Save the verified output and show the task state from PostgreSQL', toolName: 'PostgreSQL', status: 'pending', expectedResult: 'Completed task result' }
  ]);
  const [workflowLogs, setWorkflowLogs] = useState<string[]>([]);
  const [modalRequiresApproval, setModalRequiresApproval] = useState<boolean>(true);
  const [workflowTaskId, setWorkflowTaskId] = useState<string | null>(null);
  const [workflowTaskStatus, setWorkflowTaskStatus] = useState<string>('not_started');
  const [isWorkflowSubmitting, setIsWorkflowSubmitting] = useState<boolean>(false);

  // Settings
  const [settings, setSettings] = useState<AppSettings>(() => {
    try {
      const saved = localStorage.getItem(SETTINGS_KEY);
      return saved ? { ...DEFAULT_SETTINGS, ...JSON.parse(saved) } : DEFAULT_SETTINGS;
    } catch {
      return DEFAULT_SETTINGS;
    }
  });

  // UI modals
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
  const [isGuideOpen, setIsGuideOpen] = useState<boolean>(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [showBlueprints, setShowBlueprints] = useState<boolean>(true);

  // Server state
  const [serverHealth, setServerHealth] = useState<ServerHealth | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const [visualViewportBounds, setVisualViewportBounds] = useState(() => ({
    height: typeof window !== 'undefined'
      ? (window.visualViewport?.height ?? window.innerHeight)
      : 0,
    offsetTop: typeof window !== 'undefined'
      ? (window.visualViewport?.offsetTop ?? 0)
      : 0
  }));

  // Keep the app frame inside the actually visible mobile viewport when the
  // on-screen keyboard opens, closes, or pans the visual viewport.
  useEffect(() => {
    const viewport = window.visualViewport;
    const updateViewportBounds = () => {
      const height = Math.max(1, Math.round(viewport?.height ?? window.innerHeight));
      const offsetTop = Math.max(0, Math.round(viewport?.offsetTop ?? 0));
      setVisualViewportBounds((current) =>
        current.height === height && current.offsetTop === offsetTop
          ? current
          : { height, offsetTop }
      );
    };

    updateViewportBounds();
    viewport?.addEventListener('resize', updateViewportBounds);
    viewport?.addEventListener('scroll', updateViewportBounds);
    window.addEventListener('resize', updateViewportBounds);
    window.addEventListener('orientationchange', updateViewportBounds);

    return () => {
      viewport?.removeEventListener('resize', updateViewportBounds);
      viewport?.removeEventListener('scroll', updateViewportBounds);
      window.removeEventListener('resize', updateViewportBounds);
      window.removeEventListener('orientationchange', updateViewportBounds);
    };
  }, []);

  // Load conversations on mount
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed: ConversationSession[] = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setConversations(parsed);
          const savedActive = localStorage.getItem(ACTIVE_SESSION_KEY);
          if (savedActive && parsed.some(c => c.id === savedActive)) {
            setActiveSessionId(savedActive);
            return;
          }
          setActiveSessionId(parsed[0].id);
          return;
        }
      }
    } catch (e) {
      console.warn('Failed to parse saved sessions:', e);
    }

    // Initialize with a default welcome session
    initNewSession(true);
  }, []);

  // Fetch server health on mount
  useEffect(() => {
    let cancelled = false;
    const loadHealth = async () => {
      try {
        const [liveness, diagnostics] = await Promise.all([
          fetch('/healthz', { cache: 'no-store' }),
          fetch('/api/health', { credentials: 'same-origin', cache: 'no-store' }).catch(() => null)
        ]);
        const liveData = liveness.ok ? await liveness.json() : null;
        const diagnosticData = diagnostics?.ok ? await diagnostics.json() : null;
        if (cancelled) return;
        setServerHealth({
          ...(diagnosticData || {}),
          status: liveData?.status || 'unavailable',
          backend: { status: liveData?.status === 'ok' ? 'online' : 'offline', checkedAt: liveData?.timestamp },
          ai: diagnosticData?.ai || {
            provider: 'Google Gemini',
            model: diagnosticData?.model || 'gemini-3.8-flash',
            configured: false,
            status: 'unavailable',
            liveConnectivityCheck: 'not_run',
            note: 'Owner-only AI diagnostics are unavailable for this session.'
          }
        } as ServerHealth);
      } catch (err) {
        if (!cancelled) console.warn('Backend health check note:', err);
      }
    };
    void loadHealth();
    const healthTimer = window.setInterval(() => void loadHealth(), 60000);
    return () => { cancelled = true; window.clearInterval(healthTimer); };
  }, []);

  // Poll the durable task queue for the workflow modal; only database-confirmed states are shown.
  useEffect(() => {
    if (!workflowTaskId || !isWorkflowModalOpen) return;
    let active = true;
    const poll = async () => {
      try {
        const response = await fetch('/api/tasks?limit=100');
        if (!response.ok) return;
        const data = await response.json();
        const task = (data.tasks || []).find((item: any) => item.id === workflowTaskId);
        if (!task || !active) return;
        setWorkflowTaskStatus(task.status);
        if (task.status === 'completed') {
          const resultResponse = await fetch('/api/tasks/' + workflowTaskId + '/result');
          const resultData = resultResponse.ok ? await resultResponse.json() : null;
          if (active && resultData?.result) {
            setWorkflowSteps(prev => prev.map((step, index) => index === prev.length - 1 ? { ...step, status: 'completed', outputSummary: 'Worker saved the read-only task result.' } : step));
            setWorkflowLogs(prev => prev.some(line => line.includes('Task result saved')) ? prev : [...prev, '[' + new Date().toLocaleTimeString() + '] Task result saved: ' + JSON.stringify(resultData.result).slice(0, 500)]);
          }
        } else if (task.status === 'failed' || task.status === 'cancelled' || task.status === 'rejected') {
          setWorkflowLogs(prev => prev.some(line => line.includes('Task status: ' + task.status)) ? prev : [...prev, '[' + new Date().toLocaleTimeString() + '] Task status: ' + task.status]);
        }
      } catch { /* transient polling errors do not alter task state */ }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2500);
    return () => { active = false; window.clearInterval(timer); };
  }, [workflowTaskId, isWorkflowModalOpen]);

  // AuthGate renders App only after /api/auth/me confirms an OTP-issued session.
  // The server remains authoritative for the Safety & Security switch.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then((sessionResponse) => sessionResponse.ok
        ? fetch('/api/autopilot/config', { credentials: 'same-origin' })
        : null)
      .then((response) => response?.ok ? response.json() : null)
      .then((data) => {
        if (cancelled || typeof data?.config?.safetyEnabled !== 'boolean') return;
        setSettings((prev) => ({
          ...prev,
          safetyControlsEnabled: data.config.safetyEnabled,
          ...(data.config.safetyEnabled ? {} : { voiceAssistantEnabled: false })
        }));
      })
      .catch((error) => console.warn('AutoPilot safety status unavailable:', error));
    return () => { cancelled = true; };
  }, []);

  // "Always Active after Login" is a local opt-in. AutoPilot can start only
  // when this authenticated app session is valid and the server safety switch is ON.
  useEffect(() => {
    if (!settings.alwaysActiveAfterLogin || !settings.safetyControlsEnabled) return;
    let cancelled = false;
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then(async (sessionResponse) => {
        if (!sessionResponse.ok) return null;
        const sessionData = await sessionResponse.json();
        if (sessionData?.user?.role !== 'owner') return null;
        const configResponse = await fetch('/api/autopilot/config', { credentials: 'same-origin' });
        return configResponse.ok ? configResponse.json() : null;
      })
      .then(async (data) => {
        if (cancelled || !data?.config?.safetyEnabled || data.config.isRunning) return;
        const response = await fetch('/api/autopilot/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
          credentials: 'same-origin',
          body: JSON.stringify({ isRunning: true })
        });
        if (!cancelled && !response.ok) {
          console.warn('AutoPilot post-login activation was rejected:', response.status);
        }
      })
      .catch((error) => console.warn('AutoPilot post-login activation unavailable:', error));
    return () => { cancelled = true; };
  }, [settings.alwaysActiveAfterLogin, settings.safetyControlsEnabled]);

  // Save conversations to localStorage
  useEffect(() => {
    if (conversations.length > 0) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
      } catch (e) {
        console.error('Failed to save to localStorage:', e);
      }
    }
  }, [conversations]);

  // Save active session id
  useEffect(() => {
    if (activeSessionId) {
      localStorage.setItem(ACTIVE_SESSION_KEY, activeSessionId);
    }
  }, [activeSessionId]);

  // Save settings
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (e) {
      console.error('Failed to save settings:', e);
    }
  }, [settings]);

  // Auto-scroll to bottom of messages
  const scrollToBottom = () => {
    if (activeView === 'chat') {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  };

  useEffect(() => {
    scrollToBottom();
  }, [conversations, activeSessionId, currentTaskStatus, activeView]);

  // Current active session
  const activeSession = conversations.find(c => c.id === activeSessionId) || null;
  const currentMessages = activeSession ? activeSession.messages : [];

  // Initialize a fresh new session
  const initNewSession = (isFirst = false) => {
    const newId = 'session_' + Date.now();
    const initialWelcomeMessage: ChatMessageItem = {
      id: 'welcome_' + Date.now(),
      role: 'assistant',
      content: `### 👋 Welcome to Master Project AI Agent

I am your central AI assistant and command center. You can manage engineering tasks, autonomous pipelines, video generation, and multi-channel publishing.

#### 💡 Core Capabilities:
- **AI Chat & Command:** Software architecture, programming, database planning, testing, and worker agent design
- **Auto Pilot:** Trigger center with scheduled, manual, and authenticated webhook triggers
- **Video Generator:** Scriptwriting via Gemini, voice synthesis via ElevenLabs, and video provider adapters
- **Voice Studio:** Neural text-to-speech voice selection and playback
- **Publishing Workflow:** Social previews and explicit human approval gates
- **Connections:** Dedicated server-side settings for Gemini, n8n, ElevenLabs, Video, and Sheets

---

> **Sandbox Notice:** All credentials and secrets are isolated on the server. Destructive mutations and public postings require explicit **Human Approval**.

*Select any suggested action below or switch tabs in the top Control Center to explore.*`,
      timestamp: new Date().toISOString(),
      category: 'general',
      status: 'Completed'
    };

    const newSession: ConversationSession = {
      id: newId,
      title: isFirst ? 'Master Project Overview' : `Chat ${conversations.length + 1}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [initialWelcomeMessage]
    };

    setConversations(prev => [newSession, ...prev]);
    setActiveSessionId(newId);
    setCurrentTaskStatus('idle');
    setIsRiskyCurrent(false);
  };

  // Delete a conversation
  const handleDeleteConversation = (id: string) => {
    setConversations(prev => {
      const filtered = prev.filter(c => c.id !== id);
      if (filtered.length === 0) {
        setTimeout(() => initNewSession(true), 50);
        return [];
      }
      if (activeSessionId === id) {
        setActiveSessionId(filtered[0].id);
      }
      return filtered;
    });
  };

  // Clear all history
  const handleClearAllHistory = () => {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(ACTIVE_SESSION_KEY);
    initNewSession(true);
  };

  // Update Settings
  const handleUpdateSettings = (newSettings: Partial<AppSettings>) => {
    setSettings(prev => ({ ...prev, ...newSettings }));
  };

  const handleSafetyControlsToggle = async () => {
    const nextEnabled = !settings.safetyControlsEnabled;
    try {
      const response = await fetch('/api/autopilot/safety', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        credentials: 'same-origin',
        body: JSON.stringify({ safetyEnabled: nextEnabled })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.safetyEnabled !== nextEnabled) {
        console.warn('Safety & Security switch was not accepted:', data.error || response.status);
        return;
      }
      setSettings((prev) => ({
        ...prev,
        safetyControlsEnabled: nextEnabled,
        ...(nextEnabled ? {} : { voiceAssistantEnabled: false })
      }));
    } catch (error) {
      console.warn('Could not update Safety & Security:', error);
    }
  };

  const handleResetSettings = () => {
    fetch('/api/autopilot/safety', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
      credentials: 'same-origin',
      body: JSON.stringify({ safetyEnabled: false })
    }).catch((error) => console.warn('Could not reset server safety switch:', error));
    setSettings(DEFAULT_SETTINGS);
  };

  // Action Click Handler from Chat Input Toolbar
  const handleChatActionClick = async (actionType: 'help' | 'next_step' | 'run_task' | 'open_tools' | 'view_results') => {
    if (actionType === 'help' || actionType === 'next_step' || actionType === 'run_task') {
      setWorkflowTaskId(null);
      setWorkflowTaskStatus('not_started');
      setModalRequiresApproval(true);
      setWorkflowCurrentStep(0);
      setWorkflowSteps(prev => prev.map((step, index) => ({ ...step, status: index === 1 ? 'waiting_approval' : 'pending', outputSummary: undefined })));
      setWorkflowLogs([ '[' + new Date().toLocaleTimeString() + '] Ready to create a durable read-only task.' ]);
      setIsWorkflowModalOpen(true);
    } else if (actionType === 'open_tools') {
      setActiveView('connections');
    } else if (actionType === 'view_results') {
      setActiveView('analytics');
    }
  };

  const handleLanguageChange = (lang: string) => {
    setSettings(prev => ({ ...prev, selectedLanguage: lang }));
  };

  // Send message flow
  const handleSendMessage = async (promptText: string, imageAttachment?: string, gitContext?: { path: string; repo: string; branch: string; snippet?: string }) => {
    const trimmed = promptText.trim();
    if ((!trimmed && !imageAttachment) || isLoading) return;

    if (activeView !== 'chat') {
      setActiveView('chat');
    }

    setInput('');
    setIsLoading(true);

    const userMessageId = 'msg_user_' + Date.now();
    const assistantMessageId = 'msg_asst_' + (Date.now() + 1);

    const userMessage: ChatMessageItem = {
      id: userMessageId,
      role: 'user',
      content: imageAttachment ? `${trimmed}\n\n![Uploaded Attachment](${imageAttachment})` : trimmed,
      timestamp: new Date().toISOString(),
    };

    // Update conversation session with user message
    setConversations(prev => prev.map(conv => {
      if (conv.id === activeSessionId) {
        const isDefaultTitle = conv.title.startsWith('Chat ') || conv.title === 'Master Project Overview';
        const updatedTitle = (isDefaultTitle && conv.messages.length <= 1)
          ? trimmed.slice(0, 32) + (trimmed.length > 32 ? '...' : '')
          : conv.title;

        return {
          ...conv,
          title: updatedTitle,
          updatedAt: new Date().toISOString(),
          messages: [...conv.messages, userMessage]
        };
      }
      return conv;
    }));

    // Stage 1: Understanding
    setCurrentTaskStatus('Understanding');
    await new Promise(r => setTimeout(r, 250));

    // Stage 2: Planning
    setCurrentTaskStatus('Planning');
    await new Promise(r => setTimeout(r, 300));

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        body: JSON.stringify({
          prompt: trimmed || 'Please analyze the attached image.',
          imageAttachment: imageAttachment || undefined,
          conversationHistory: currentMessages.map(m => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            // Do not resend embedded data URLs from earlier image messages as text history.
            content: m.content.replace(/!\\[Uploaded Attachment\\]\\(data:[^)]+\\)/g, '[Earlier image attachment]')
          })),
          gitContext,
          targetLanguage: settings.selectedLanguage || 'auto'
        })
      });

      const data = await response.json();

      // Check if risky action detected -> Waiting for Approval
      if (data.status === 'waiting_approval') {
        setIsRiskyCurrent(true);
        setCurrentTaskStatus('Waiting for Approval');

        const approvalMessage: ChatMessageItem = {
          id: assistantMessageId,
          role: 'assistant',
          content: data.agentResponse,
          timestamp: new Date().toISOString(),
          category: data.category || 'general',
          status: 'Waiting for Approval',
          isRiskyAction: true,
          riskDetails: data.riskDetails,
          executionPlan: data.executionPlan
        };

        setConversations(prev => prev.map(conv => {
          if (conv.id === activeSessionId) {
            return {
              ...conv,
              updatedAt: new Date().toISOString(),
              lastCategory: data.category,
              messages: [...conv.messages, approvalMessage]
            };
          }
          return conv;
        }));

        setIsLoading(false);
        return;
      }

      // Check if standard error occurred
      if (!response.ok || data.error) {
        if (data.canUseFallback) {
          setCurrentTaskStatus('Running');
          await new Promise(r => setTimeout(r, 300));
          
          const cat: AICategory = data.category || 'programming';
          const fallbackContent = generateSandboxSimulation(trimmed, cat);

          const fallbackMessage: ChatMessageItem = {
            id: assistantMessageId,
            role: 'assistant',
            content: `${fallbackContent}\n\n> ℹ️ **Prototype Engine Notice:** Active Gemini API response via sandbox simulation. Full server-side proxy active.`,
            timestamp: new Date().toISOString(),
            category: cat,
            status: 'Completed',
            integrationNote: trimmed.toLowerCase().includes('search') 
              ? 'Web Search Integration: Simulated in Phase 1 (live search index not connected)' 
              : undefined
          };

          setCurrentTaskStatus('Completed');
          setConversations(prev => prev.map(conv => {
            if (conv.id === activeSessionId) {
              return {
                ...conv,
                updatedAt: new Date().toISOString(),
                messages: [...conv.messages, fallbackMessage]
              };
            }
            return conv;
          }));

          setIsLoading(false);
          return;
        }

        // Show exact error and troubleshooting steps
        setCurrentTaskStatus('Failed');
        const errorMessage: ChatMessageItem = {
          id: assistantMessageId,
          role: 'assistant',
          content: 'The Master Project AI Agent encountered an issue executing this command.',
          timestamp: new Date().toISOString(),
          status: 'Failed',
          error: data.error || 'Server returned an error.',
          troubleshooting: data.troubleshooting || [
            'Verify server network connectivity.',
            'Check that GEMINI_API_KEY is configured in Connection Settings.',
            'Verify prompt formatting and try again.'
          ]
        };

        setConversations(prev => prev.map(conv => {
          if (conv.id === activeSessionId) {
            return {
              ...conv,
              updatedAt: new Date().toISOString(),
              messages: [...conv.messages, errorMessage]
            };
          }
          return conv;
        }));

        setIsLoading(false);
        return;
      }

      // Normal success flow: Running -> Completed
      setCurrentTaskStatus('Running');
      await new Promise(r => setTimeout(r, 300));

      const isSearchPrompt = trimmed.toLowerCase().includes('search');

      const successMessage: ChatMessageItem = {
        id: assistantMessageId,
        role: 'assistant',
        content: data.agentResponse || 'Task completed.',
        timestamp: new Date().toISOString(),
        category: data.category || 'general',
        status: 'Completed',
        integrationNote: isSearchPrompt
          ? 'Live Web Search: Simulated knowledge response (external search crawler not connected in Phase 1)'
          : undefined
      };

      setCurrentTaskStatus('Completed');
      setIsRiskyCurrent(false);

      setConversations(prev => prev.map(conv => {
        if (conv.id === activeSessionId) {
          return {
            ...conv,
            updatedAt: new Date().toISOString(),
            lastCategory: data.category,
            messages: [...conv.messages, successMessage]
          };
        }
        return conv;
      }));

    } catch (err: any) {
      console.error('Chat error:', err);
      setCurrentTaskStatus('Failed');

      const failMessage: ChatMessageItem = {
        id: assistantMessageId,
        role: 'assistant',
        content: 'Execution failed due to a network or transport disruption.',
        timestamp: new Date().toISOString(),
        status: 'Failed',
        error: err?.message || 'Network request failed.',
        troubleshooting: [
          'Ensure the local dev server is running on port 3000.',
          'Check browser network tab for failed /api/chat requests.',
          'Retry sending the command.'
        ]
      };

      setConversations(prev => prev.map(conv => {
        if (conv.id === activeSessionId) {
          return {
            ...conv,
            updatedAt: new Date().toISOString(),
            messages: [...conv.messages, failMessage]
          };
        }
        return conv;
      }));
    } finally {
      setIsLoading(false);
    }
  };

  // Human Operator: Approve Risky Action
  const handleApproveAction = async (messageId: string, riskDetails: RiskDetails) => {
    setIsApproving(true);
    setCurrentTaskStatus('Running');

    try {
      const response = await fetch('/api/approve-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        body: JSON.stringify({
          actionDescription: riskDetails.actionDescription,
          actionId: messageId
        })
      });

      const data = await response.json();

      // A transport success is not proof of approval or execution.
      if (!response.ok || data?.status === 'not_applied' || data?.approved !== true) {
        const notice = data?.message || data?.error || 'Approval was not recorded. No action was executed.';
        setConversations(prev => prev.map(conv => conv.id === activeSessionId ? {
          ...conv,
          messages: conv.messages.map(msg => msg.id === messageId ? {
            ...msg,
            status: 'Failed',
            isApproved: false,
            executionHash: undefined,
            verificationAudit: undefined,
            error: notice,
            content: `${msg.content}\n\n---\n\n**Not applied:** ${notice}`
          } : msg)
        } : conv));
        setCurrentTaskStatus('Failed');
        return;
      }

      const executionVerified = data.executed === true && data.verified === true;
      const resultNotice = executionVerified
        ? (data.agentResponse || 'Execution completed and verified.')
        : 'Owner approval was recorded, but execution has not been verified and is not claimed.';
      setConversations(prev => prev.map(conv => {
        if (conv.id === activeSessionId) {
          return {
            ...conv,
            messages: conv.messages.map(msg => {
              if (msg.id === messageId) {
                return {
                  ...msg,
                  status: executionVerified ? 'Completed' : 'Waiting for Approval',
                  isApproved: true,
                  executionHash: data.executionHash,
                  verificationAudit: executionVerified ? data.verificationAudit : undefined,
                  content: `${msg.content}\n\n---\n\n${resultNotice}`
                };
              }
              return msg;
            })
          };
        }
        return conv;
      }));

      setCurrentTaskStatus(executionVerified ? 'Completed' : 'Waiting for Approval');
    } catch (e: any) {
      console.error('Failed to approve action:', e);
      setCurrentTaskStatus('Failed');
    } finally {
      setIsApproving(false);
    }
  };

  // Human Operator: Reject Risky Action
  const handleRejectAction = (messageId: string) => {
    setConversations(prev => prev.map(conv => {
      if (conv.id === activeSessionId) {
        return {
          ...conv,
          messages: conv.messages.map(msg => {
            if (msg.id === messageId) {
              return {
                ...msg,
                status: 'Completed',
                isRejected: true,
                content: `${msg.content}\n\n> 🛑 **Operator Override:** Destructive action rejected. Requesting alternative safe plan...`
              };
            }
            return msg;
          })
        };
      }
      return conv;
    }));

    setCurrentTaskStatus('Completed');
    setIsRiskyCurrent(false);
  };

  // Retry command
  const handleRetry = (content: string) => {
    handleSendMessage(content);
  };

  return (
    <div
      className="flex flex-col w-full max-w-full bg-slate-50 text-slate-800 font-sans overflow-hidden antialiased selection:bg-blue-500/20 selection:text-blue-950 lg:pl-60"
      style={{
        position: 'fixed',
        top: `${visualViewportBounds.offsetTop}px`,
        left: 0,
        right: 0,
        height: visualViewportBounds.height ? `${visualViewportBounds.height}px` : '100dvh',
        minHeight: 0
      }}
    >
      {/* Top Header with Module Navigation */}
      <Header
        onOpenDrawer={() => setIsDrawerOpen(true)}
        onNewChat={() => initNewSession(false)}
        onOpenGuide={() => setIsGuideOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        conversationCount={conversations.length}
        serverHealth={serverHealth}
        activeView={activeView}
        onSelectView={setActiveView}
        onBack={handleGoBack}
        canGoBack={canGoBack}
        onLogout={handleLogout}
        userRole={sessionRole}
      />

      {/* Main Viewport Container */}
      <div className="flex-1 flex overflow-hidden relative pb-[4.5rem] sm:pb-0">
        {/* VIEW 0: Professional Mobile-First Home Dashboard */}
        {activeView === 'reels' && <NavigationLanding view="reels" onSelectView={setActiveView} />}
        {activeView === 'explore' && <NavigationLanding view="explore" onSelectView={setActiveView} />}
        {activeView === 'create' && <NavigationLanding view="create" onSelectView={setActiveView} />}
        {activeView === 'messages' && <NavigationLanding view="messages" onSelectView={setActiveView} />}
        {activeView === 'home' && (
          <SocialDashboard onSelectView={setActiveView} onOpenSettings={() => setIsSettingsOpen(true)} serverHealth={serverHealth} userRole={sessionRole} />
        )}

        {activeView === 'command' && (
          <HomeDashboard
            onSelectView={setActiveView}
            onNewChat={() => {
              initNewSession(false);
              setActiveView('chat');
            }}
            onOpenSettings={() => setIsSettingsOpen(true)}
            serverHealth={serverHealth}
            currentTaskStatus={currentTaskStatus}
            isOwner={sessionRole === 'owner'}
            onLaunchTaskWithPrompt={(prompt) => {
              initNewSession(false);
              setActiveView('chat');
              setTimeout(() => {
                handleSendMessage(prompt);
              }, 120);
            }}
          />
        )}

        {/* VIEW 1: AI Chat & Command Center */}
        {activeView === 'profile' && <ProfileDashboard onOpenSettings={() => setIsSettingsOpen(true)} onSelectView={setActiveView} />}
        {activeView === 'approvals' && <main className="flex-1 min-w-0 overflow-y-auto bg-slate-50 p-3 sm:p-5"><section className="mx-auto w-full max-w-5xl"><div className="mb-3 flex items-center justify-between gap-2"><h1 className="text-lg font-bold text-slate-900">Approval Gateway</h1><button type="button" onClick={() => setActiveView('home')} className="min-h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700">Home</button></div><OwnerApprovalPanel /></section></main>}
        {['gameGenerator','liveNews','marketingGrowth','generatorStudio','sharing','invitations','emergencyHalt','videoUpload','liveShare'].includes(activeView) && <SuperAppDashboard view={activeView} onSelectView={setActiveView} role={sessionRole} />}

        {activeView === 'chat' && (
          <main className="flex-1 flex flex-col max-w-4xl w-full mx-auto overflow-hidden relative px-2 sm:px-4 min-w-0">
            {/* Safety & Protocol Banner */}
            <div className="py-1.5 sm:py-2 px-0.5 flex-shrink-0 w-full min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-1.5 bg-white border border-emerald-100 rounded-xl px-2.5 sm:px-3 py-1.5 text-[11px] text-slate-600 shadow-2xs w-full min-w-0">
                <div className="flex items-center gap-1.5 min-w-0 flex-1 truncate">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />
                  <span className="truncate">
                    Midnight Navy & White • <strong className="text-emerald-900 font-medium">Command Center</strong>
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono text-amber-800 bg-amber-50 px-1.5 py-0.2 rounded border border-amber-200">
                    <AlertTriangle className="w-3 h-3 text-amber-600 flex-shrink-0" />
                    <span>Approval Gate</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowBlueprints(!showBlueprints)}
                    className="text-[10px] font-medium text-emerald-700 hover:text-emerald-800 flex items-center gap-0.5 cursor-pointer flex-shrink-0"
                  >
                    {showBlueprints ? (
                      <>Hide <ChevronUp className="w-3 h-3" /></>
                    ) : (
                      <>Actions <ChevronDown className="w-3 h-3" /></>
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Task Lifecycle Status Stepper */}
            {settings.showStatusTracker && currentTaskStatus !== 'idle' && (
              <div className="mb-1.5 sm:mb-2 flex-shrink-0 w-full min-w-0">
                <TaskStatusTracker
                  currentStatus={currentTaskStatus}
                  isRisky={isRiskyCurrent}
                />
              </div>
            )}

            {/* Chat Messages Scrollable Area */}
            <div className="flex-1 overflow-y-auto overflow-x-hidden space-y-3 py-1.5 sm:py-2 pr-0.5 sm:pr-1 scrollbar-thin scrollbar-thumb-emerald-200 w-full min-w-0">
              {currentMessages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-4 sm:p-6 text-slate-500 min-w-0">
                  <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mb-2.5 shadow-xs flex-shrink-0">
                    <Bot className="w-7 h-7 sm:w-8 sm:h-8" />
                  </div>
                  <h3 className="text-sm sm:text-base font-bold text-slate-900">How can I help you build today?</h3>
                  <p className="text-xs text-slate-500 max-w-sm mt-1 px-2 leading-relaxed">
                    Enter your questions, code requests, architecture ideas, or tap a suggested action below.
                  </p>

                  <div className="grid grid-cols-1 xs:grid-cols-2 gap-2 mt-4 max-w-md w-full min-w-0 px-1">
                    <button
                      type="button"
                      onClick={() => handleSendMessage('Build UI: Create a clean, mobile-responsive React + Tailwind CSS dashboard cards layout')}
                      className="p-2.5 sm:p-3 rounded-xl bg-white border border-emerald-100 hover:border-emerald-300 hover:bg-emerald-50/50 text-left transition-all shadow-2xs cursor-pointer min-w-0"
                    >
                      <Layout className="w-4 h-4 text-emerald-600 mb-1" />
                      <span className="text-xs font-semibold text-slate-900 block truncate">Build UI</span>
                      <span className="text-[10px] text-slate-500 block truncate">Responsive dashboards</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSendMessage('Search Information: Explain the best architecture for event-driven microservices')}
                      className="p-2.5 sm:p-3 rounded-xl bg-white border border-emerald-100 hover:border-emerald-300 hover:bg-emerald-50/50 text-left transition-all shadow-2xs cursor-pointer min-w-0"
                    >
                      <Search className="w-4 h-4 text-emerald-600 mb-1" />
                      <span className="text-xs font-semibold text-slate-900 block truncate">Search Info</span>
                      <span className="text-[10px] text-slate-500 block truncate">Architectural research</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSendMessage('Review Project: Review the Master Project AI Agent codebase and recommend 3 optimizations')}
                      className="p-2.5 sm:p-3 rounded-xl bg-white border border-emerald-100 hover:border-emerald-300 hover:bg-emerald-50/50 text-left transition-all shadow-2xs cursor-pointer min-w-0"
                    >
                      <FileCode2 className="w-4 h-4 text-emerald-600 mb-1" />
                      <span className="text-xs font-semibold text-slate-900 block truncate">Review Project</span>
                      <span className="text-[10px] text-slate-500 block truncate">Quality & security audit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSendMessage('Create Agent: Draft a mission specification for an automated Database Migration Worker Agent')}
                      className="p-2.5 sm:p-3 rounded-xl bg-white border border-emerald-100 hover:border-emerald-300 hover:bg-emerald-50/50 text-left transition-all shadow-2xs cursor-pointer min-w-0"
                    >
                      <Bot className="w-4 h-4 text-emerald-600 mb-1" />
                      <span className="text-xs font-semibold text-slate-900 block truncate">Create Agent</span>
                      <span className="text-[10px] text-slate-500 block truncate">Sub-agent delegation</span>
                    </button>
                  </div>
                </div>
              ) : (
                currentMessages.map((msg) => (
                  <ChatMessage
                    key={msg.id}
                    message={msg}
                    onApproveAction={handleApproveAction}
                    onRejectAction={handleRejectAction}
                    onRetry={handleRetry}
                    isApproving={isApproving}
                    settings={settings}
                    onNavigateToView={setActiveView}
                  />
                ))
              )}

              {/* Visual Loading State */}
              {isLoading && currentTaskStatus !== 'Waiting for Approval' && (
                <div className="flex items-center gap-2 p-3 rounded-2xl bg-white border border-emerald-200/80 text-xs font-mono text-slate-600 shadow-2xs animate-pulse max-w-full min-w-0">
                  <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping flex-shrink-0" />
                  <span className="truncate">
                    Master Agent status: <strong className="text-emerald-800 uppercase font-bold">{currentTaskStatus}</strong>...
                  </span>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>

            {/* Bottom Panel: Suggested Action Buttons + Chat Input */}
            <div className="py-2 flex-shrink-0 bg-gradient-to-t from-slate-50 via-slate-50 to-transparent w-full min-w-0">
              {showBlueprints && (
                <div className="mb-1.5 w-full min-w-0">
                  <PromptBlueprints
                    onSelectPrompt={(p) => handleSendMessage(p)}
                    disabled={isLoading}
                  />
                </div>
              )}

              <ChatInput
                input={input}
                setInput={setInput}
                onSend={(text, img) => handleSendMessage(text, img)}
                isLoading={isLoading}
                sendOnEnter={settings.sendOnEnter}
                selectedLanguage={settings.selectedLanguage || 'auto'}
                onLanguageChange={handleLanguageChange}
                onActionClick={handleChatActionClick}
                voiceAssistantEnabled={Boolean(settings.voiceAssistantEnabled && settings.safetyControlsEnabled)}
                onVoiceAssistantToggle={settings.safetyControlsEnabled ? () => handleUpdateSettings({ voiceAssistantEnabled: !settings.voiceAssistantEnabled }) : undefined}
              />
            </div>
          </main>
        )}

        {/* VIEW 2: Analytics Center */}
        {activeView === 'analytics' && <AnalyticsCenter />}
        {activeView === 'monitor' && (
          <main className="flex-1 min-w-0 overflow-y-auto p-3 sm:p-5 space-y-4">
            <section className="max-w-6xl mx-auto space-y-4">
              <div><h2 className="text-xl font-bold text-slate-900">System & Live Monitoring</h2><p className="text-sm text-slate-500">Infrastructure liveness and Owner-authorized diagnostics.</p></div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-2xl border border-slate-200 bg-white p-4"><p className="text-xs text-slate-500">Backend</p><p className="mt-1 text-lg font-bold text-slate-900">{serverHealth?.backend?.status === 'online' ? 'Online' : 'Unavailable'}</p><p className="text-xs text-slate-500">Independent /healthz liveness probe</p></div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4"><p className="text-xs text-slate-500">Gemini AI</p><p className="mt-1 text-lg font-bold text-slate-900">{serverHealth?.ai?.status === 'online' ? 'Online' : serverHealth?.ai?.status === 'blocked' ? 'Blocked by Emergency Halt' : serverHealth?.ai?.status === 'offline' ? 'Offline' : serverHealth?.ai?.status === 'unavailable' ? 'Owner diagnostics unavailable' : serverHealth?.ai?.configured ? 'Configured · not verified' : 'Not configured'}</p><p className="text-xs text-slate-500">{serverHealth?.ai?.note || 'Owner-scoped diagnostics'}</p></div>
              </div>
              <AnalyticsCenter />
              <AutomationLogsCenter />
            </section>
          </main>
        )}

        {/* Durable tenant-scoped tasks use the shared Master Project task API. */}
        {activeView === 'tasks' && (
          <main className="flex-1 overflow-y-auto w-full max-w-5xl mx-auto p-3 sm:p-5 min-w-0">
            <div className="mb-3">
              <h2 className="text-lg font-bold text-slate-900">Tasks & Approvals</h2>
              <p className="text-xs text-slate-500 mt-1">One tenant-scoped task queue for all workspaces. Approval records do not start a worker by themselves.</p>
            </div>
            <DurableTaskQueuePanel />
          </main>
        )}

        {activeView === 'agents' && <WorkerAgentsCenter />}

        {/* AAKSH capabilities use the canonical Master login, tenant DB and approvals. */}
        {activeView === 'aaksh' && <AAKSHWorkspaceCenter onOpenTasks={() => setActiveView('tasks')} onOpenPublishing={() => setActiveView('publishing')} />}

        {/* VIEW 3: Auto Pilot & Trigger Center */}
        {activeView === 'youtubeAutopilot' && <YouTubeAutopilotDashboard isOwner={sessionRole === 'owner'} />}

        {activeView === 'autopilot' && (
          <AutoPilotCenter
            voiceAssistantEnabled={Boolean(settings.voiceAssistantEnabled && settings.safetyControlsEnabled)}
            safetyControlsEnabled={Boolean(settings.safetyControlsEnabled)}
            voiceLanguage={settings.selectedLanguage || 'auto'}
          />
        )}

        {/* VIEW 4: AI Video Generator */}
        {activeView === 'video' && <VideoGeneratorCenter />}

        {/* VIEW 5: Voice Studio */}
        {activeView === 'voice' && <VoiceStudioCenter />}

        {activeView === 'camera' && <CameraMediaStudio onAnalyze={(image) => handleSendMessage('Please analyze this live camera snapshot and explain what is visible.', image)} />}

        {activeView === 'videoCall' && <AIVideoCallCenter messages={currentMessages} onSendMessage={(text) => handleSendMessage(text)} isLoading={isLoading} settings={settings} />}

        {/* VIEW 6: Publishing Queue & Approvals */}
        {activeView === 'publishing' && <PublishingCenter />}

        {/* VIEW 7: Connection Settings */}
        {activeView === 'connections' && <ConnectionsCenter />}

        {/* VIEW 8: Automation & Audit Logs */}
        {activeView === 'logs' && <AutomationLogsCenter />}

        {/* VIEW 9: GitHub Code Explorer */}
        {activeView === 'github' && (
          <GitHubCodeExplorer
            onAskChatWithFile={(prompt, gitContext) => {
              setActiveView('chat');
              handleSendMessage(prompt, undefined, gitContext);
            }}
          />
        )}
      </div>

      {/* Floating Help Chat Widget */}
      <FloatingChatWidget
        currentMessages={currentMessages}
        onSendMessage={(text, img) => handleSendMessage(text, img)}
        isLoading={isLoading}
        onOpenFullChat={() => setActiveView('chat')}
        onNewChat={() => {
          initNewSession(false);
          setActiveView('chat');
        }}
        onNavigateToView={(view) => setActiveView(view)}
        currentView={activeView}
        settings={settings}
        selectedLanguage={settings.selectedLanguage || 'auto'}
        onLanguageChange={handleLanguageChange}
        voiceAssistantEnabled={Boolean(settings.voiceAssistantEnabled)}
        onVoiceAssistantToggle={() => handleUpdateSettings({ voiceAssistantEnabled: !settings.voiceAssistantEnabled })}
        safetyControlsEnabled={Boolean(settings.safetyControlsEnabled)}
        onSafetyControlsToggle={handleSafetyControlsToggle}
      />

      {/* Mobile-Friendly Bottom Navigation Bar */}
      <BottomNavigation
        activeView={activeView}
        onSelectView={setActiveView}
        onOpenSettings={() => setIsSettingsOpen(true)}
        userRole={sessionRole}
      />

      {/* Drawer: Collapsible Chat History Sidebar */}
      <ConversationDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        conversations={conversations}
        activeId={activeSessionId}
        onSelectConversation={(id) => {
          setActiveSessionId(id);
          setActiveView('chat');
        }}
        onNewChat={() => {
          initNewSession(false);
          setActiveView('chat');
        }}
        onDeleteConversation={handleDeleteConversation}
        onOpenGitHub={() => setActiveView('github')}
        onSelectView={setActiveView}
        activeView={activeView}
      />

      {/* Modal: Settings & Interface Preferences */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onResetSettings={handleResetSettings}
        onClearHistory={handleClearAllHistory}
        serverHealth={serverHealth}
        onOpenConnections={sessionRole === 'owner' ? () => setActiveView('connections') : undefined}
        onOpenGitHub={() => setActiveView('github')}
      />

      {/* Modal: Testing & Architecture Guide */}
      <TestingGuideModal
        isOpen={isGuideOpen}
        onClose={() => setIsGuideOpen(false)}
        hasApiKey={Boolean(serverHealth?.hasApiKey)}
        model={serverHealth?.model || 'gemini-3.8-flash'}
      />

      {/* Modal: AI Agent Help and Workflow Modal */}
      <TaskWorkflowModal
        isOpen={isWorkflowModalOpen}
        onClose={() => setIsWorkflowModalOpen(false)}
        taskTitle={workflowTitle}
        currentStepIndex={workflowCurrentStep}
        steps={workflowSteps}
        logs={workflowLogs}
        onStart={async () => {
          if (workflowTaskId || isWorkflowSubmitting) return;
          setIsWorkflowSubmitting(true);
          try {
            const response = await fetch('/api/tasks', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'workflow-modal-' + crypto.randomUUID(), ...getCsrfHeaders() },
              body: JSON.stringify({
                taskType: 'read_only',
                prompt: workflowTitle + ': ' + workflowSteps.map(step => step.name + ' - ' + step.description).join('; '),
                payload: { action: 'read_project_status' }
              })
            });
            const data = await response.json();
            if (!response.ok || !data.task?.id) throw new Error(data.error || 'Durable workflow task could not be created.');
            setWorkflowTaskId(data.task.id);
            setWorkflowTaskStatus(data.task.status);
            setWorkflowCurrentStep(0);
            setWorkflowLogs(prev => [...prev, '[' + new Date().toLocaleTimeString() + '] Durable task created: ' + data.task.id, 'Task is stored in PostgreSQL and awaits Owner/Admin approval.']);
          } catch (error) {
            setWorkflowLogs(prev => [...prev, '[' + new Date().toLocaleTimeString() + '] Queue error: ' + (error instanceof Error ? error.message : 'unknown error')]);
          } finally { setIsWorkflowSubmitting(false); }
        }}
        onApproveStep={async () => {
          if (!workflowTaskId || isWorkflowSubmitting) return;
          setIsWorkflowSubmitting(true);
          try {
            const response = await fetch('/api/tasks/' + workflowTaskId + '/approve', {
              method: 'POST', headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() }, body: JSON.stringify({})
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Task approval failed.');
            setModalRequiresApproval(false);
            setWorkflowTaskStatus(data.status || 'queued');
            setWorkflowSteps(prev => prev.map((step, index) => index === 1 ? { ...step, status: 'running' } : step));
            setWorkflowLogs(prev => [...prev, '[' + new Date().toLocaleTimeString() + '] Human approval recorded in PostgreSQL. Task queued for worker execution.']);
          } catch (error) {
            setWorkflowLogs(prev => [...prev, '[' + new Date().toLocaleTimeString() + '] Approval error: ' + (error instanceof Error ? error.message : 'unknown error')]);
          } finally { setIsWorkflowSubmitting(false); }
        }}
        onNextStep={() => {
          setWorkflowLogs(prev => [...prev, '[' + new Date().toLocaleTimeString() + '] Worker execution is asynchronous; the durable queue status is shown above.']);
        }}
        onRetry={async () => {
          if (!workflowTaskId || !['failed','cancelled'].includes(workflowTaskStatus) || isWorkflowSubmitting) {
            setWorkflowLogs(prev => [...prev, 'Retry is available only after a failed or cancelled durable task.']);
            return;
          }
          setIsWorkflowSubmitting(true);
          try {
            const response = await fetch('/api/tasks', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'workflow-retry-' + crypto.randomUUID(), ...getCsrfHeaders() },
              body: JSON.stringify({ taskType: 'read_only', prompt: workflowTitle + ' (manual retry)', payload: { action: 'read_project_status' } })
            });
            const data = await response.json();
            if (!response.ok || !data.task?.id) throw new Error(data.error || 'Retry task could not be queued.');
            setWorkflowTaskId(data.task.id);
            setWorkflowTaskStatus(data.task.status);
            setModalRequiresApproval(true);
            setWorkflowLogs(prev => [...prev, '[' + new Date().toLocaleTimeString() + '] Retry created as a new approval-gated task: ' + data.task.id]);
          } catch (error) {
            setWorkflowLogs(prev => [...prev, 'Retry failed: ' + (error instanceof Error ? error.message : 'unknown error')]);
          } finally { setIsWorkflowSubmitting(false); }
        }}
        onCancel={async () => {
          if (workflowTaskId && ['queued','retry_wait','waiting_approval'].includes(workflowTaskStatus)) {
            try {
              await fetch('/api/tasks/' + workflowTaskId + '/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() }, body: JSON.stringify({}) });
            } catch { /* modal may close while cancellation is retried from the task queue */ }
          }
          setIsWorkflowModalOpen(false);
        }}
        requiresApproval={modalRequiresApproval}
        canStart={!workflowTaskId}
        canApprove={Boolean(workflowTaskId && workflowTaskStatus === 'waiting_approval')}
      />
    </div>
  );
}
