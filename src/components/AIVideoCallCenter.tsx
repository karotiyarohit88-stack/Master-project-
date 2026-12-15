import React, { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, Mic, MicOff, PhoneOff, Send, Volume2, VolumeX, ShieldCheck } from 'lucide-react';
import type { AppSettings, ChatMessageItem } from '../types';

type Props = {
  messages: ChatMessageItem[];
  onSendMessage: (text: string) => void;
  isLoading: boolean;
  settings: AppSettings;
};

export const AIVideoCallCenter: React.FC<Props> = ({ messages, onSendMessage, isLoading, settings }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<any>(null);
  const lastSpokenId = useRef<string>('');
  const [cameraOn, setCameraOn] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [draft, setDraft] = useState('');
  const [callNote, setCallNote] = useState('Camera and microphone are off until you enable them.');
  const [transcript, setTranscript] = useState('');

  useEffect(() => {
    if (videoRef.current && streamRef.current) videoRef.current.srcObject = streamRef.current;
  }, [cameraOn]);

  useEffect(() => () => {
    recognitionRef.current?.stop?.();
    streamRef.current?.getTracks().forEach(track => track.stop());
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }, []);

  useEffect(() => {
    if (!speakerOn || !('speechSynthesis' in window)) return;
    const latest = [...messages].reverse().find(message => message.role === 'assistant' && message.content.trim());
    if (!latest || latest.id === lastSpokenId.current) return;
    lastSpokenId.current = latest.id;
    const utterance = new SpeechSynthesisUtterance(latest.content.slice(0, 1800));
    const locale = settings.voiceLanguage || settings.selectedLanguage || 'en-IN';
    utterance.lang = locale === 'hi' || locale === 'hinglish' ? 'hi-IN' : locale === 'en' ? 'en-IN' : locale;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }, [messages, speakerOn, settings.voiceLanguage, settings.selectedLanguage]);

  const toggleCamera = async () => {
    if (cameraOn) {
      streamRef.current?.getTracks().filter(track => track.kind === 'video').forEach(track => track.stop());
      streamRef.current = null;
      setCameraOn(false);
      setCallNote('Camera is off.');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCallNote('Camera access is not supported in this browser. Use HTTPS and a supported browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      setCameraOn(true);
      setCallNote('Camera preview is on. Your video is not being uploaded or streamed to another person.');
    } catch {
      setCallNote('Camera permission was denied or the camera is unavailable.');
    }
  };

  const startVoice = () => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setCallNote('Voice recognition is not supported in this browser. You can type to the AI instead.');
      return;
    }
    try {
      const recognition = new SpeechRecognition();
      recognitionRef.current = recognition;
      recognition.lang = settings.voiceLanguage === 'hi' || settings.voiceLanguage === 'hinglish' ? 'hi-IN' : settings.voiceLanguage === 'en' ? 'en-IN' : settings.voiceLanguage || 'en-IN';
      recognition.interimResults = false;
      recognition.continuous = false;
      recognition.onresult = (event: any) => {
        const text = String(event.results?.[0]?.[0]?.transcript || '').trim();
        if (text) {
          setTranscript(text);
          onSendMessage(text);
          setCallNote('Voice message sent to your authenticated AAKSH AI chat.');
        }
      };
      recognition.onerror = () => { setMicOn(false); setCallNote('Microphone recognition stopped. Check browser permission and try again.'); };
      recognition.onend = () => setMicOn(false);
      recognition.start();
      setMicOn(true);
      setCallNote('Listening… speak your request.');
    } catch {
      setMicOn(false);
      setCallNote('Could not start microphone recognition.');
    }
  };

  const stopVoice = () => {
    recognitionRef.current?.stop?.();
    setMicOn(false);
  };

  const endCall = () => {
    stopVoice();
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    setCameraOn(false);
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setCallNote('Call session ended. Camera and microphone are off.');
  };

  const sendText = () => {
    const value = draft.trim();
    if (!value || isLoading) return;
    onSendMessage(value);
    setDraft('');
  };

  const avatar = settings.assistantAvatarDataUrl;
  return <main className="flex-1 min-w-0 overflow-y-auto bg-slate-100 p-3 sm:p-5">
    <div className="mx-auto max-w-5xl space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-xs font-semibold uppercase tracking-wider text-blue-700">AAKSH Live Assistant</p><h2 className="text-2xl font-bold text-slate-900">AI Video Call</h2><p className="text-sm text-slate-500">Camera preview + voice-enabled AI chat</p></div>
        <span className="inline-flex items-center gap-2 rounded-full bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800"><ShieldCheck className="h-4 w-4"/>Private device preview</span>
      </header>
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(260px,0.8fr)]">
        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-slate-950 shadow-sm">
          <div className="relative aspect-video min-h-64">
            {cameraOn ? <video ref={videoRef} autoPlay muted playsInline className="h-full w-full object-cover"/> : <div className="flex h-full min-h-64 items-center justify-center bg-gradient-to-br from-slate-900 to-blue-950"><div className="text-center text-white"><div className="mx-auto flex h-24 w-24 items-center justify-center overflow-hidden rounded-full border-2 border-blue-300 bg-blue-800">{avatar ? <img src={avatar} alt="AAKSH assistant avatar" className="h-full w-full object-cover"/> : <span className="text-3xl font-bold">AA</span>}</div><p className="mt-3 text-sm font-semibold">AAKSH AI Assistant</p><p className="mt-1 text-xs text-slate-300">AI avatar preview</p></div></div>}
            <div className="absolute bottom-3 left-3 rounded-lg bg-black/60 px-3 py-1.5 text-xs text-white">{cameraOn ? 'Your camera preview' : 'Camera off'}</div>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 p-4">
            <button type="button" onClick={() => void toggleCamera()} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/20">{cameraOn ? <CameraOff className="h-4 w-4"/> : <Camera className="h-4 w-4"/>}{cameraOn ? 'Camera off' : 'Camera on'}</button>
            <button type="button" onClick={micOn ? stopVoice : startVoice} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500">{micOn ? <MicOff className="h-4 w-4"/> : <Mic className="h-4 w-4"/>}{micOn ? 'Stop listening' : 'Talk to AI'}</button>
            <button type="button" onClick={() => { setSpeakerOn(value => !value); if (speakerOn) window.speechSynthesis?.cancel(); }} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/20">{speakerOn ? <Volume2 className="h-4 w-4"/> : <VolumeX className="h-4 w-4"/>}{speakerOn ? 'Voice on' : 'Voice off'}</button>
            <button type="button" onClick={endCall} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-rose-600 px-4 text-sm font-semibold text-white hover:bg-rose-500"><PhoneOff className="h-4 w-4"/>End session</button>
          </div>
        </div>
        <aside className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="font-semibold text-slate-900">Talk with AAKSH</h3>
          <p className="text-xs leading-5 text-slate-500">Your voice is converted to text in this browser and sent to the existing authenticated AI chat. AI replies can be read aloud using your device voice.</p>
          <div className="rounded-xl bg-blue-50 p-3 text-xs text-blue-900" role="status">{callNote}</div>
          {transcript && <div className="rounded-xl bg-slate-50 p-3"><p className="text-[10px] font-semibold uppercase text-slate-500">Last voice request</p><p className="mt-1 text-sm text-slate-800">{transcript}</p></div>}
          <label className="block text-xs font-semibold text-slate-600" htmlFor="aaksh-video-call-message">Type a message</label>
          <textarea id="aaksh-video-call-message" value={draft} onChange={event => setDraft(event.target.value)} rows={4} maxLength={5000} placeholder="Tell AAKSH what you want to do…" className="w-full rounded-xl border border-slate-200 p-3 text-sm outline-none focus:border-blue-500"/>
          <button type="button" disabled={!draft.trim() || isLoading} onClick={sendText} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4"/>{isLoading ? 'AI is working…' : 'Send to AI'}</button>
          <p className="text-[10px] leading-4 text-slate-400">Beta limitation: this is not a real-time streamed video call. Camera stays on this device; no video is sent to Gemini or stored. Live avatar animation and low-latency two-way audio require a separately configured real-time provider.</p>
        </aside>
      </section>
    </div>
  </main>;
};
