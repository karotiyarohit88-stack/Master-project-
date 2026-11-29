import React, { useState, useRef, useEffect } from 'react';
import { 
  MessageSquare, 
  X, 
  ArrowUp, 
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
  Plus
} from 'lucide-react';
import { ChatMessageItem, AppSettings, AppView, SUPPORTED_LANGUAGES } from '../types';
import { ChatMessage } from './ChatMessage';

interface FloatingChatWidgetProps {
  currentMessages: ChatMessageItem[];
  onSendMessage: (text: string, imageAttachment?: string, paidApiApproved?: boolean) => void;
  isLoading: boolean;
  onOpenFullChat: () => void;
  onNewChat?: () => void;
  onNavigateToView?: (view: AppView) => void;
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
  settings,
  selectedLanguage = 'auto',
  onLanguageChange,
  voiceAssistantEnabled = false,
  onVoiceAssistantToggle,
  safetyControlsEnabled = false,
  onSafetyControlsToggle
}) => {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [input, setInput] = useState<string>('');
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [paidApiApproved, setPaidApiApproved] = useState(false);
  const [approvalError, setApprovalError] = useState('');
  const [attachmentError, setAttachmentError] = useState('');
  const [isListening, setIsListening] = useState<boolean>(false);
  const [speechSupported, setSpeechSupported] = useState<boolean>(false);
  
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<any>(null);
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
      recognition.lang = 'en-US';

      recognition.onresult = (event: any) => {
        let transcript = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          transcript += event.results[i][0].transcript;
        }
        if (transcript) setInput(transcript);
      };

      recognition.onerror = () => setIsListening(false);
      recognition.onend = () => setIsListening(false);

      recognitionRef.current = recognition;
    }
  }, []);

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
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
      setAttachmentError('Use a JPEG, PNG, WEBP, or GIF image.');
      e.target.value = '';
      return;
    }
    if (file.size > 4_500_000) {
      setAttachmentError('Image is too large. Choose an image smaller than 4.5 MB.');
      e.target.value = '';
      return;
    }
    setAttachmentError('');
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') setImagePreview(reader.result);
      else setAttachmentError('Image could not be read.');
    };
    reader.onerror = () => setAttachmentError('Image could not be read.');
    reader.readAsDataURL(file);
  };

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if ((!input.trim() && !imagePreview) || isLoading) return;
    if (!paidApiApproved) { setApprovalError('Approve this one Gemini request before sending.'); return; }
    onSendMessage(input, imagePreview || undefined, true);
    setPaidApiApproved(false);
    setApprovalError('');
    setInput('');
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <>
      {/* Floating Help Chat Button (Green Circle with Speech Bubble & Question Mark) */}
      <div className="fixed bottom-[calc(6rem+env(safe-area-inset-bottom))] sm:bottom-6 right-3 sm:right-6 z-[60]">
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className="relative group w-14 h-14 sm:w-[4.5rem] sm:h-[4.5rem] bg-[#0b7a3e] hover:bg-[#086332] text-white rounded-full flex flex-col items-center justify-center shadow-xl hover:shadow-2xl transition-all transform hover:scale-105 active:scale-95 cursor-pointer border-2 border-white p-1 select-none"
          title="Open Help Chat"
          aria-label="Open Help Chat"
        >
          {/* Question mark inside speech bubble */}
          <div className="relative flex items-center justify-center">
            <HelpCircle className="w-8 h-8 sm:w-9 sm:h-9 text-white stroke-[2.2]" />
          </div>
          <span className="text-[10px] sm:text-[11px] font-bold text-white tracking-tight leading-none mt-0.5">
            Help Chat
          </span>
          <span className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-blue-400 border-2 border-white rounded-full animate-ping" />
          <span className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-blue-400 border-2 border-white rounded-full" />
        </button>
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
          <div className="p-3 sm:p-4 pt-[max(0.75rem,env(safe-area-inset-top))] bg-[#0b7a3e] text-white flex justify-between items-center shadow-xs flex-shrink-0 gap-2 min-w-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-full bg-white p-0.5 border border-blue-300 flex-shrink-0">
                <img 
                  src={settings?.assistantAvatarDataUrl || "/assets/aistudio/1791973196299_d0ac9fe0.png"} 
                  className="w-full h-full object-cover rounded-full" 
                  alt="Master AI Agent Avatar" 
                />
              </div>
              <div className="min-w-0">
                <h3 className="font-bold text-sm truncate">Help Chat — Master AI Agent</h3>
                <p className="text-[10px] text-blue-100 font-mono truncate">Techar Aaksh • Live Execution & Outputs</p>
              </div>
            </div>

            <div data-safety-controls-slot="true" className="flex items-center gap-1 flex-shrink-0" aria-label="Voice assistant and AutoPilot safety controls">
              {onSafetyControlsToggle && (
                <button type="button" onClick={onSafetyControlsToggle} aria-pressed={safetyControlsEnabled} title={safetyControlsEnabled ? 'Turn Safety & Security OFF — return to Safe Chat-Only Mode' : 'Turn Safety & Security ON — allow approved voice and AutoPilot controls'} className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[10px] font-bold border transition-colors ${safetyControlsEnabled ? 'bg-white text-blue-800 border-white' : 'bg-amber-100 text-amber-900 border-amber-200'}`}>
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Safety {safetyControlsEnabled ? 'ON' : 'OFF'}</span>
                </button>
              )}
              {onVoiceAssistantToggle && (
                <button type="button" onClick={onVoiceAssistantToggle} disabled={!safetyControlsEnabled} aria-pressed={Boolean(voiceAssistantEnabled && safetyControlsEnabled)} title={!safetyControlsEnabled ? 'Enable Safety & Security first' : 'Voice Assistant ON/OFF'} className={`px-2 py-1.5 rounded-lg text-[10px] font-bold border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${voiceAssistantEnabled && safetyControlsEnabled ? 'bg-white text-blue-800 border-white' : 'bg-white/15 text-white border-white/30'}`}>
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
                className="p-1.5 hover:bg-blue-700/80 rounded-lg transition-colors cursor-pointer text-blue-100 hover:text-white"
                title="Expand Full Screen Chat"
              >
                <Maximize2 className="w-4 h-4" />
              </button>

              {/* Close Floating Window */}
              <button 
                type="button"
                onClick={() => setIsOpen(false)} 
                className="p-1.5 hover:bg-blue-700/80 rounded-lg transition-colors cursor-pointer text-blue-100 hover:text-white"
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
                <Globe className="w-3.5 h-3.5 text-blue-600 flex-shrink-0" />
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
            <span className={`font-bold flex-shrink-0 ${safetyControlsEnabled ? 'text-blue-700' : 'text-amber-700'}`}>{safetyControlsEnabled ? '● Safety Enabled' : '● Safe Chat-Only Mode'}</span>
          </div>

          {/* Chat Messages Area */}
          <div className="flex-1 p-3 overflow-y-auto space-y-3 min-h-0">
            {currentMessages.length === 0 ? (
              <div className="text-center py-12 text-slate-400 text-xs">
                <Bot className="w-10 h-10 mx-auto mb-2 opacity-30 text-blue-600" />
                Ask questions, generate posters, or type commands to start...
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
              <div className="flex items-center gap-2 p-2.5 rounded-xl bg-white border border-blue-200 text-xs font-mono text-slate-600 shadow-2xs animate-pulse">
                <div className="w-2 h-2 rounded-full bg-blue-500 animate-ping" />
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
                accept="image/jpeg,image/png,image/webp,image/gif"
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
                className="p-1.5 sm:p-2 text-slate-500 hover:text-blue-600 transition-colors rounded-xl hover:bg-slate-100 cursor-pointer flex-shrink-0"
                title="Attach photo"
              >
                <ImageIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                disabled={isLoading}
                className="p-2 text-slate-500 hover:text-blue-600 transition-colors rounded-xl hover:bg-slate-100 cursor-pointer flex-shrink-0"
                title="Take a photo with your camera"
                aria-label="Take a photo with your camera"
              >
                <Camera className="w-4 h-4" />
              </button>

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
                className="flex-1 min-w-0 max-h-28 resize-none overflow-y-auto border border-slate-300 rounded-2xl px-3 py-2.5 text-xs leading-relaxed focus:outline-none focus:border-blue-500 bg-slate-50 font-sans"
              />

              <button 
                type="submit"
                disabled={(!input.trim() && !imagePreview) || isLoading}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-40"
                aria-label="Send message"
              >
                <ArrowUp className="h-5 w-5 stroke-[2.5]" />
              </button>
            </form>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
              <label className="flex min-h-9 items-center gap-2 text-[10px] font-medium text-slate-600">
                <input type="checkbox" checked={paidApiApproved} onChange={event => { setPaidApiApproved(event.target.checked); setApprovalError(''); }} />
                Approve this one Gemini request (may incur charges)
              </label>
              {speechSupported && <button type="button" onClick={toggleMic} disabled={isLoading || !voiceAssistantEnabled || !safetyControlsEnabled} className={`inline-flex min-h-9 items-center gap-2 rounded-full border px-3 text-xs font-semibold disabled:opacity-40 ${isListening ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>{isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}{isListening ? 'Listening' : 'Speak'}</button>}
              {attachmentError && <span role="alert" className="text-[10px] text-rose-700">{attachmentError}</span>}
              {approvalError && <span role="alert" className="text-[10px] text-amber-700">{approvalError}</span>}
            </div>
          </div>

        </div>
      )}
    </>
  );
};
