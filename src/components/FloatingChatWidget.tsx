import React, { useState, useRef, useEffect } from 'react';
import { 
  MessageSquare, 
  X, 
  Send, 
  Bot, 
  Maximize2, 
  Minimize2,
  ImageIcon, 
  Camera,
  Mic, 
  MicOff, 
  XCircle, 
  ShieldCheck,
  Play,
  HelpCircle,
  Wrench,
  Eye,
  Sparkles,
  Globe,
  Plus,
  Volume2
} from 'lucide-react';
import { ChatMessageItem, AppSettings, AppView, SUPPORTED_LANGUAGES } from '../types';
import { ChatMessage } from './ChatMessage';

interface FloatingChatWidgetProps {
  currentMessages: ChatMessageItem[];
  onSendMessage: (text: string, imageAttachment?: string) => void;
  isLoading: boolean;
  onOpenFullChat: () => void;
  onNewChat?: () => void;
  onNavigateToView?: (view: AppView) => void;
  currentView?: AppView;
  settings?: AppSettings;
  selectedLanguage?: string;
  onLanguageChange?: (lang: string) => void;
  voiceAssistantEnabled?: boolean;
  onVoiceAssistantToggle?: () => void;
  safetyControlsEnabled?: boolean;
  onSafetyControlsToggle?: () => void;
}

export const FloatingChatWidget: React.FC<FloatingChatWidgetProps> = ({
  currentMessages,
  onSendMessage,
  isLoading,
  onOpenFullChat,
  onNewChat,
  onNavigateToView,
  currentView = 'home',
  settings,
  selectedLanguage = 'auto',
  onLanguageChange,
  voiceAssistantEnabled = false,
  onVoiceAssistantToggle,
  safetyControlsEnabled = false,
  onSafetyControlsToggle
}) => {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const pageLabels: Partial<Record<AppView, string>> = { home: 'Home Feed', profile: 'Multiple Dashboards Hub', command: 'AI Old Command Center', youtubeAutopilot: 'YouTube Cartoon Clone Autopilot', video: 'AI Video Generator', gameGenerator: 'AI Video Game Generator', videoCall: 'AI Video Call & Chat', liveNews: 'Live News', marketingGrowth: 'Marketing & Business Growth', generatorStudio: 'All-in-One AI Generator Studio', sharing: 'Link & Profile Sharing', approvals: 'Approval Gateway', emergencyHalt: 'Emergency Halt', invitations: 'Team Invitations', logs: 'Activity Logs', chat: 'AI Chat', tasks: 'Tasks & Approvals', monitor: 'System Monitor' };
  const currentPageLabel = pageLabels[currentView] || 'AAKSH Workspace';
  const [input, setInput] = useState<string>('');
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [isListening, setIsListening] = useState<boolean>(false);
  const [speechSupported, setSpeechSupported] = useState<boolean>(false);
  
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<any>(null);
  const onNavigateToViewRef = useRef(onNavigateToView);
  useEffect(() => { onNavigateToViewRef.current = onNavigateToView; }, [onNavigateToView]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [visualViewportBounds, setVisualViewportBounds] = useState(() => ({
    height: typeof window !== 'undefined'
      ? (window.visualViewport?.height ?? window.innerHeight)
      : 0,
    offsetTop: typeof window !== 'undefined'
      ? (window.visualViewport?.offsetTop ?? 0)
      : 0
  }));

  // Track the visible viewport, which shrinks or pans independently of the
  // layout viewport when Android's on-screen keyboard is shown.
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

  // Focus the composer when the floating chat opens; viewport updates then
  // resize the drawer around the keyboard without stealing focus again.
  useEffect(() => {
    if (!isOpen) return;
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus({ preventScroll: true });
    }, 80);
    return () => window.clearTimeout(focusTimer);
  }, [isOpen]);

  // Let multi-line floating messages remain readable while keeping the
  // composer bounded so the message list retains its own scroll area.
  useEffect(() => {
    const textarea = inputRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    const nextHeight = Math.min(textarea.scrollHeight, 112);
    textarea.style.height = `${nextHeight}px`;
    textarea.style.overflowY = textarea.scrollHeight > 112 ? 'auto' : 'hidden';
  }, [input, isOpen]);

  // Initialize Speech Recognition if supported
  useEffect(() => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (SpeechRecognition) {
      setSpeechSupported(true);
      const recognition = new SpeechRecognition();
      recognition.continuous = false;
      recognition.interimResults = true;
      const speechLocale: Record<string, string> = { hi: 'hi-IN', hinglish: 'hi-IN', en: 'en-IN', pa: 'pa-IN', ur: 'ur-PK', bn: 'bn-IN', ta: 'ta-IN', te: 'te-IN', mr: 'mr-IN', gu: 'gu-IN' };
      recognition.lang = speechLocale[selectedLanguage] || (selectedLanguage === 'auto' ? 'hi-IN' : selectedLanguage);

      recognition.onresult = (event: any) => {
        let transcript = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          transcript += event.results[i][0].transcript;
        }
        const spoken = transcript.trim();
        if (!spoken) return;
        const normalized = spoken.toLowerCase();
        const navigationCommands: Array<{ pattern: RegExp; view: AppView }> = [
          { pattern: /^(open|show|go to|खोलो|दिखाओ|जाओ)\\s*(home|होम)?$|^(home|होम)( खोलो)?$/, view: 'home' },
          { pattern: /^(open|show|go to|खोलो|दिखाओ|जाओ)\\s*(chat|ai chat|चैट)?$|^(chat|चैट)( खोलो)?$/, view: 'chat' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(autopilot|auto pilot|ऑटोपायलट|ऑटो पायलट)/, view: 'autopilot' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(video call|वीडियो कॉल)/, view: 'videoCall' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(video|reel|वीडियो|रील)/, view: 'video' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(voice studio|वॉइस स्टूडियो)/, view: 'voice' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(publishing|publish|पब्लिशिंग)/, view: 'publishing' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(analytics|एनालिटिक्स)/, view: 'analytics' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(projects|github|प्रोजेक्ट)/, view: 'github' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(tasks|approvals|टास्क)/, view: 'tasks' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(connections|कनेक्शन)/, view: 'connections' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(logs|audit|लॉग)/, view: 'logs' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(workspace|aaksh|आकाश वर्कस्पेस)/, view: 'aaksh' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(camera|कैमरा)/, view: 'camera' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(social|feed|फीड)/, view: 'home' },
          { pattern: /(open|show|go to|खोलो|दिखाओ).*(monitor|system status|मॉनिटर)/, view: 'monitor' }
        ];
        const matched = navigationCommands.find(command => command.pattern.test(normalized));
        if (matched && onNavigateToViewRef.current) {
          onNavigateToViewRef.current(matched.view);
          setInput('');
        } else {
          // Keep execution commands in the composer. The user submits them,
          // and server-side AutoPilot/approval guards remain authoritative.
          setInput(spoken);
        }
      };

      recognition.onerror = () => setIsListening(false);
      recognition.onend = () => setIsListening(false);

      recognitionRef.current = recognition;
    }
  }, [selectedLanguage]);

  useEffect(() => {
    if ((!voiceAssistantEnabled || !safetyControlsEnabled) && isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
    }
  }, [voiceAssistantEnabled, safetyControlsEnabled, isListening]);

  const toggleMic = () => {
    if (!safetyControlsEnabled || !voiceAssistantEnabled || !recognitionRef.current) return;
    if (isListening) {
      recognitionRef.current.stop();
      setIsListening(false);
    } else {
      try {
        recognitionRef.current.start();
        setIsListening(true);
      } catch (e) {
        console.warn('Mic error:', e);
      }
    }
  };

  // Auto-scroll messages in floating overlay
  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [isOpen, currentMessages, isLoading]);

  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        setImagePreview(reader.result as string);
      };
      reader.readAsDataURL(file);
    }
  };

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if ((!input.trim() && !imagePreview) || isLoading) return;
    const contextualQuestion = `[Current page: ${currentPageLabel}] Please explain the visible controls and safe next step for this page. User question: ${input.trim()}`;
    onSendMessage(contextualQuestion, imagePreview || undefined);
    setInput('');
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <>
      {/* Unified Help, language and voice action bar; positioned above mobile navigation. */}
      <div className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] right-2 z-[60] flex max-w-[calc(100vw-1rem)] items-center gap-1.5 rounded-full border border-blue-100 bg-white/95 p-1.5 shadow-lg backdrop-blur-md sm:bottom-4 sm:right-4">
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#2563eb] px-3 text-white transition-colors hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-400"
          title="Open Help Chat"
          aria-label="Open Help Chat"
        >
          <HelpCircle className="h-4 w-4" />
          <span className="text-xs font-semibold">Help</span>
        </button>
        {onLanguageChange && (
          <label className="flex min-h-10 items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 text-blue-800">
            <Globe className="h-4 w-4 shrink-0" />
            <select value={selectedLanguage === "auto" ? "hi" : selectedLanguage} onChange={event => onLanguageChange(event.target.value)} aria-label="Language" className="max-w-[5.5rem] bg-transparent text-xs font-semibold outline-none">
              <option value="hi">हिन्दी</option><option value="hinglish">Hinglish</option><option value="en">English</option>
            </select>
          </label>
        )}
        {onVoiceAssistantToggle && (
          <button type="button" onClick={onVoiceAssistantToggle} disabled={!safetyControlsEnabled} aria-pressed={Boolean(voiceAssistantEnabled && safetyControlsEnabled)} title={!safetyControlsEnabled ? 'Enable Safety & Security first' : 'Toggle voice assistant'} className={'inline-flex min-h-10 items-center gap-1 rounded-full border px-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ' + (voiceAssistantEnabled && safetyControlsEnabled ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-200 bg-slate-50 text-slate-700')}>
            <Mic className="h-4 w-4" /><Volume2 className="h-4 w-4" /><span className="hidden xs:inline">Voice</span>
          </button>
        )}
      </div>

      {/* Floating Help Chat Window Overlay / Drawer */}
      {isOpen && (
        <div
          className="fixed inset-x-0 top-[var(--chat-visual-offset,0px)] bottom-auto sm:inset-x-auto sm:top-auto sm:bottom-6 sm:right-6 w-full sm:w-[min(28rem,calc(100vw-3rem))] h-[var(--chat-visual-height,100dvh)] sm:h-[min(48rem,calc(100dvh-3rem))] max-h-full bg-slate-50 shadow-2xl z-[70] flex flex-col border border-slate-200 text-slate-800 overflow-hidden sm:rounded-2xl animate-in slide-in-from-right duration-200 min-w-0"
          style={{
            '--chat-visual-height': `${visualViewportBounds.height}px`,
            '--chat-visual-offset': `${visualViewportBounds.offsetTop}px`
          } as React.CSSProperties}
        >
          
          {/* Header */}
          <div className="p-3 sm:p-4 pt-[max(0.75rem,env(safe-area-inset-top))] bg-[#1d4ed8] text-white flex justify-between items-center shadow-xs flex-shrink-0 gap-2 min-w-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-full bg-white p-0.5 border border-emerald-300 flex-shrink-0">
                <img 
                  src={settings?.assistantAvatarDataUrl || "/aaksh-ai-autopilot-icon.svg"} 
                  className="w-full h-full object-cover rounded-full" 
                  alt="Master AI Agent Avatar" 
                />
              </div>
              <div className="min-w-0">
                <h3 className="font-bold text-sm truncate">Help Chat — Master AI Agent</h3>
                <p className="text-[10px] text-blue-100 font-mono truncate">Guide for: {currentPageLabel}</p>
              </div>
            </div>

            <div data-safety-controls-slot="true" className="flex items-center gap-1 flex-shrink-0" aria-label="Voice assistant and AutoPilot safety controls">
              {onSafetyControlsToggle && (
                <button type="button" onClick={onSafetyControlsToggle} aria-pressed={safetyControlsEnabled} title={safetyControlsEnabled ? 'Turn Safety & Security OFF — return to Safe Chat-Only Mode' : 'Turn Safety & Security ON — allow approved voice and AutoPilot controls'} className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[10px] font-bold border transition-colors ${safetyControlsEnabled ? 'bg-white text-emerald-800 border-white' : 'bg-amber-100 text-amber-900 border-amber-200'}`}>
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Safety {safetyControlsEnabled ? 'ON' : 'OFF'}</span>
                </button>
              )}
              {onVoiceAssistantToggle && (
                <button type="button" onClick={onVoiceAssistantToggle} disabled={!safetyControlsEnabled} aria-pressed={Boolean(voiceAssistantEnabled && safetyControlsEnabled)} title={!safetyControlsEnabled ? 'Enable Safety & Security first' : 'Voice Assistant ON/OFF'} className={`px-2 py-1.5 rounded-lg text-[10px] font-bold border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${voiceAssistantEnabled && safetyControlsEnabled ? 'bg-white text-emerald-800 border-white' : 'bg-white/15 text-white border-white/30'}`}>
                  {voiceAssistantEnabled && safetyControlsEnabled ? 'Voice ON' : 'Voice OFF'}
                </button>
              )}
            </div>
            <div className="flex items-center gap-1 sm:gap-1.5 flex-shrink-0">
              {/* New Chat Button */}
              {onNewChat && (
                <button
                  type="button"
                  onClick={onNewChat}
                  className="px-2 py-1 bg-white/20 hover:bg-white/30 text-white rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                  title="Start New Chat"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">New</span>
                </button>
              )}

              {/* Expand to Full Chat View */}
              <button
                type="button"
                onClick={() => {
                  setIsOpen(false);
                  onOpenFullChat();
                }}
                className="p-1.5 hover:bg-emerald-700/80 rounded-lg transition-colors cursor-pointer text-emerald-100 hover:text-white"
                title="Expand Full Screen Chat"
              >
                <Maximize2 className="w-4 h-4" />
              </button>

              {/* Close Floating Window */}
              <button 
                type="button"
                onClick={() => setIsOpen(false)} 
                className="p-1.5 hover:bg-emerald-700/80 rounded-lg transition-colors cursor-pointer text-emerald-100 hover:text-white"
                title="Close Help Chat"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Sub Header Notice & Language Selector */}
          <div className="bg-blue-50 border-b border-blue-200/80 px-3 py-1.5 text-[11px] text-blue-900 flex items-center justify-between font-mono flex-shrink-0 gap-2">
            {onLanguageChange ? (
              <div className="flex items-center gap-1 bg-white border border-blue-300 rounded-lg px-2 py-0.5 text-blue-900 font-medium text-[11px] truncate">
                <Globe className="w-3.5 h-3.5 text-blue-700 flex-shrink-0" />
                <select
                  value={selectedLanguage}
                  onChange={(e) => onLanguageChange(e.target.value)}
                  className="bg-transparent text-blue-900 font-bold focus:outline-none cursor-pointer py-0.5 text-[11px]"
                  title="Select Language"
                >
                  {SUPPORTED_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code} className="bg-white text-slate-800 font-sans">
                      {lang.nativeLabel !== lang.label ? `${lang.label} (${lang.nativeLabel})` : lang.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <span className="truncate">Type commands to run workflows or query AI agent</span>
            )}
            <span className={`font-bold flex-shrink-0 ${safetyControlsEnabled ? 'text-emerald-700' : 'text-amber-700'}`}>{safetyControlsEnabled ? '● Safety Enabled' : '● Safe Chat-Only Mode'}</span>
          </div>

          {/* Chat Messages Area */}
          <div className="flex-1 p-3 overflow-y-auto space-y-3 min-h-0">
            {currentMessages.length === 0 ? (
              <div className="text-center py-12 text-slate-400 text-xs">
                <Bot className="w-10 h-10 mx-auto mb-2 opacity-30 text-emerald-600" />
                Ask about this page, its buttons, or the next safe step...
              </div>
            ) : (
              currentMessages.map((msg) => (
                <ChatMessage
                  key={msg.id}
                  message={msg}
                  onApproveAction={() => {}}
                  onRejectAction={() => {}}
                  settings={settings}
                  onNavigateToView={onNavigateToView}
                />
              ))
            )}

            {isLoading && (
              <div className="flex items-center gap-2 p-2.5 rounded-xl bg-white border border-emerald-200 text-xs font-mono text-slate-600 shadow-2xs animate-pulse">
                <div className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
                <span>Master Agent processing request...</span>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Input & Image Preview Footer */}
          <div className="p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-slate-200 bg-white space-y-2 flex-shrink-0">
            
            {/* Image Preview if attached */}
            {imagePreview && (
              <div className="relative inline-block max-w-[90px]">
                <img
                  src={imagePreview}
                  alt="Upload preview"
                  className="w-14 h-14 object-cover rounded-xl border border-slate-200"
                />
                <button
                  type="button"
                  onClick={() => setImagePreview(null)}
                  className="absolute -top-1.5 -right-1.5 bg-slate-900 text-white rounded-full p-0.5 hover:bg-amber-600"
                >
                  <XCircle className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Input Bar */}
            <form onSubmit={handleSubmit} className="flex items-center gap-1 sm:gap-1.5 min-w-0">
              <input 
                type="file"
                ref={fileInputRef}
                accept="image/*"
                onChange={handleImageChange}
                className="hidden"
              />
              <input
                type="file"
                ref={cameraInputRef}
                accept="image/*"
                capture="environment"
                onChange={handleImageChange}
                className="hidden"
              />

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isLoading}
                className="p-1.5 sm:p-2 text-slate-500 hover:text-emerald-600 transition-colors rounded-xl hover:bg-slate-100 cursor-pointer flex-shrink-0"
                title="Attach photo"
              >
                <ImageIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                disabled={isLoading}
                className="p-2 text-slate-500 hover:text-emerald-600 transition-colors rounded-xl hover:bg-slate-100 cursor-pointer flex-shrink-0"
                title="Take a photo with your camera"
                aria-label="Take a photo with your camera"
              >
                <Camera className="w-4 h-4" />
              </button>

              {speechSupported && (
                <button
                  type="button"
                  onClick={toggleMic}
                  disabled={isLoading}
                  className={`p-2 transition-colors rounded-xl cursor-pointer flex-shrink-0 ${
                    isListening ? 'bg-amber-100 text-amber-700 animate-pulse' : 'text-slate-500 hover:text-emerald-600 hover:bg-slate-100'
                  }`}
                  title={!voiceAssistantEnabled ? 'Turn Voice Assistant ON first' : (isListening ? 'Stop listening' : 'Voice input')}
                >
                  {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                </button>
              )}

              <textarea
                ref={inputRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                disabled={isLoading}
                placeholder={isListening ? 'Listening...' : 'Ask AI or type command...'}
                aria-label="Help Chat message"
                className="flex-1 min-w-0 max-h-28 resize-none overflow-y-auto border border-slate-300 rounded-2xl px-3 py-2.5 text-xs leading-relaxed focus:outline-none focus:border-emerald-500 bg-slate-50 font-sans"
              />

              <button 
                type="submit"
                disabled={(!input.trim() && !imagePreview) || isLoading}
                className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white px-3 py-2.5 rounded-full text-xs font-semibold shadow-2xs transition-colors cursor-pointer flex-shrink-0"
              >
                Send
              </button>
            </form>
          </div>

        </div>
      )}
    </>
  );
};
