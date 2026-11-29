import React, { useRef, useEffect, useState } from 'react';
import { ArrowUp, XCircle, Image as ImageIcon, Mic, MicOff, Sparkles, HelpCircle, Play, Wrench, Eye, Globe } from 'lucide-react';
import { SUPPORTED_LANGUAGES } from '../types';

interface ChatInputProps {
  input: string;
  setInput: (value: string) => void;
  onSend: (text: string, imageAttachment?: string, paidApiApproved?: boolean) => void;
  isLoading: boolean;
  disabled?: boolean;
  sendOnEnter?: boolean;
  selectedLanguage?: string;
  onLanguageChange?: (lang: string) => void;
  onActionClick?: (actionType: 'help' | 'next_step' | 'run_task' | 'open_tools' | 'view_results') => void;
  voiceAssistantEnabled?: boolean;
  onVoiceAssistantToggle?: () => void;
}

export const ChatInput: React.FC<ChatInputProps> = ({
  input,
  setInput,
  onSend,
  isLoading,
  disabled,
  sendOnEnter = true,
  selectedLanguage = 'auto',
  onLanguageChange,
  onActionClick,
  voiceAssistantEnabled = false,
  onVoiceAssistantToggle
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [paidApiApproved, setPaidApiApproved] = useState(false);
  const [approvalError, setApprovalError] = useState('');
  const [attachmentError, setAttachmentError] = useState('');
  const [isListening, setIsListening] = useState<boolean>(false);
  const [speechSupported, setSpeechSupported] = useState<boolean>(false);
  const recognitionRef = useRef<any>(null);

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

      recognition.onerror = (event: any) => {
        console.warn('Speech recognition error:', event.error);
        setIsListening(false);
      };

      recognition.onend = () => {
        setIsListening(false);
      };

      recognitionRef.current = recognition;
    }
  }, [setInput]);

  useEffect(() => {
    if (!voiceAssistantEnabled && isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
    }
  }, [voiceAssistantEnabled, isListening]);

  const toggleMic = () => {
    if (!voiceAssistantEnabled || !recognitionRef.current) return;
    if (isListening) {
      recognitionRef.current.stop();
      setIsListening(false);
    } else {
      try {
        recognitionRef.current.start();
        setIsListening(true);
      } catch (e) {
        console.warn('Mic start error:', e);
      }
    }
  };

  // Auto-resize textarea based on content
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 120)}px`;
    }
  }, [input]);

  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowedTypes.includes(file.type)) {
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
      else setAttachmentError('Image could not be read. Please choose another file.');
    };
    reader.onerror = () => setAttachmentError('Image could not be read. Please choose another file.');
    reader.readAsDataURL(file);
  };

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if ((!input.trim() && !imagePreview) || isLoading || disabled) return;
    if (!paidApiApproved) { setApprovalError('Approve this one Gemini request before sending. It may incur API usage charges.'); return; }
    onSend(input, imagePreview || undefined, true);
    setPaidApiApproved(false);
    setApprovalError('');
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (sendOnEnter && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <div className="w-full max-w-full min-w-0 space-y-2">
      {/* Quick Actions & Language Selector Toolbar */}
      {(onActionClick || onLanguageChange || onVoiceAssistantToggle) && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar text-xs">
          {/* Language Selector Dropdown */}
          {onLanguageChange && (
            <div className="flex items-center gap-1 bg-blue-50 hover:bg-blue-100 border border-blue-300 rounded-xl px-2 py-0.5 text-blue-900 font-medium text-[11px] flex-shrink-0 transition-colors">
              <Globe className="w-3.5 h-3.5 text-blue-600 flex-shrink-0" />
              <select
                value={selectedLanguage}
                onChange={(e) => onLanguageChange(e.target.value)}
                className="bg-transparent text-blue-900 font-bold focus:outline-none cursor-pointer py-0.5 text-[11px]"
                title="Select Language"
              >
                {SUPPORTED_LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code} className="bg-white text-slate-800">
                    {lang.nativeLabel !== lang.label ? `${lang.label} (${lang.nativeLabel})` : lang.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {onActionClick && (
            <>
              <button
                type="button"
                onClick={() => onActionClick('help')}
                className="px-2.5 py-1 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200/80 font-medium transition-colors cursor-pointer flex items-center gap-1 flex-shrink-0 text-[11px]"
              >
                <HelpCircle className="w-3 h-3 text-blue-600" />
                <span>Help Me</span>
              </button>

              <button
                type="button"
                onClick={() => onActionClick('next_step')}
                className="px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 font-medium transition-colors cursor-pointer flex items-center gap-1 flex-shrink-0 text-[11px]"
              >
                <Play className="w-3 h-3 text-slate-600" />
                <span>Next Step</span>
              </button>

              <button
                type="button"
                onClick={() => onActionClick('run_task')}
                className="px-2.5 py-1 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium transition-colors cursor-pointer flex items-center gap-1 flex-shrink-0 text-[11px] shadow-2xs"
              >
                <Sparkles className="w-3 h-3" />
                <span>Run Task</span>
              </button>

              <button
                type="button"
                onClick={() => onActionClick('open_tools')}
                className="px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 font-medium transition-colors cursor-pointer flex items-center gap-1 flex-shrink-0 text-[11px]"
              >
                <Wrench className="w-3 h-3 text-slate-600" />
                <span>Open Tools</span>
              </button>

              <button
                type="button"
                onClick={() => onActionClick('view_results')}
                className="px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 font-medium transition-colors cursor-pointer flex items-center gap-1 flex-shrink-0 text-[11px]"
              >
                <Eye className="w-3 h-3 text-slate-600" />
                <span>View Results</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Main Input Form Container */}
      <form onSubmit={handleSubmit} className="relative w-full max-w-full min-w-0">
        <div className="relative flex flex-col bg-white border border-slate-300 focus-within:border-blue-500 focus-within:ring-3 focus-within:ring-blue-500/15 rounded-2xl p-2 shadow-xs transition-all w-full min-w-0">
          
          {/* Image Thumbnail Preview if Attached */}
          {imagePreview && (
            <div className="relative inline-block mb-2 ml-1 max-w-[120px]">
              <img
                src={imagePreview}
                alt="Upload preview"
                className="w-16 h-16 object-cover rounded-xl border border-slate-200 shadow-2xs"
              />
              <button
                type="button"
                onClick={() => setImagePreview(null)}
                className="absolute -top-1.5 -right-1.5 bg-slate-900 text-white rounded-full p-0.5 hover:bg-amber-600 transition-colors"
                title="Remove attachment"
              >
                <XCircle className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Elongated text composer: only attachment, text and Send share this row. */}
          <div className="flex items-end gap-2 min-w-0">
            <input
              type="file"
              ref={fileInputRef}
              accept="image/jpeg,image/png,image/webp,image/gif"
              onChange={handleImageChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isLoading || disabled}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-600 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40"
              title="Attach image or screenshot"
              aria-label="Attach image or screenshot"
            >
              <ImageIcon className="h-5 w-5" />
            </button>
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isLoading || disabled}
              placeholder={isListening ? 'Listening…' : 'Message AAKSH…'}
              rows={1}
              className="min-h-11 max-h-32 min-w-0 flex-1 resize-none bg-transparent px-2 py-3 text-base leading-6 text-slate-800 placeholder:text-slate-400 focus:outline-none disabled:opacity-50"
              aria-label="Message AAKSH"
            />
            {input.length > 0 && !isLoading && (
              <button
                type="button"
                onClick={() => setInput('')}
                className="mb-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                title="Clear message"
                aria-label="Clear message"
              >
                <XCircle className="h-4 w-4" />
              </button>
            )}
            <button
              type="submit"
              disabled={(!input.trim() && !imagePreview) || isLoading || disabled}
              className="mb-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white shadow-md transition hover:bg-blue-700 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
              title="Send message"
              aria-label="Send message"
            >
              {isLoading
                ? <div className="h-5 w-5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                : <ArrowUp className="h-6 w-6 stroke-[2.5]" />}
            </button>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
            <label className="flex min-h-9 items-center gap-2 text-[11px] font-medium text-slate-600">
              <input type="checkbox" checked={paidApiApproved} onChange={event => { setPaidApiApproved(event.target.checked); setApprovalError(''); }} />
              Approve this one Gemini chat / Vision request (may incur charges)
            </label>
            {approvalError && <span role="alert" className="text-[11px] text-amber-700">{approvalError}</span>}
          </div>

          {attachmentError && <p role="alert" className="mt-1 text-xs text-rose-700">{attachmentError}</p>}

          {/* Voice controls are on their own row and never compete with Send. */}
          {(speechSupported || onVoiceAssistantToggle) && (
            <div className="mt-2 flex min-h-10 flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
              {speechSupported && (
                <button
                  type="button"
                  onClick={toggleMic}
                  disabled={isLoading || disabled || !voiceAssistantEnabled}
                  className={`inline-flex min-h-9 items-center gap-2 rounded-full border px-3 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    isListening
                      ? 'border-amber-300 bg-amber-50 text-amber-800'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-200 hover:bg-blue-50'
                  }`}
                  title={!voiceAssistantEnabled ? 'Turn Voice Assistant ON first' : (isListening ? 'Stop listening' : 'Voice input')}
                  aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
                >
                  {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  {isListening ? 'Listening' : 'Speak'}
                </button>
              )}
              {onVoiceAssistantToggle && (
                <button
                  type="button"
                  onClick={onVoiceAssistantToggle}
                  aria-pressed={voiceAssistantEnabled}
                  title="Voice Assistant ON/OFF; microphone is never active in the background"
                  className={`min-h-9 rounded-full border px-3 text-xs font-semibold ${
                    voiceAssistantEnabled
                      ? 'border-blue-200 bg-blue-50 text-blue-800'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  Voice {voiceAssistantEnabled ? 'ON' : 'OFF'}
                </button>
              )}
              <span className="ml-auto text-[11px] text-slate-400">Microphone starts only when tapped</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between mt-1 px-1 text-[10px] text-slate-500 font-mono flex-wrap gap-1 min-w-0">
          <span className="truncate">
            {sendOnEnter ? 'Enter sends • Shift+Enter newline' : 'Tap Send button'}
          </span>
          <span className="text-blue-700 font-medium flex-shrink-0">AAKSH · Secure chat</span>
        </div>
      </form>
    </div>
  );
};
