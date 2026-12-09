import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, MessageCircle, RefreshCw, Send, Users } from 'lucide-react';
import { PageState } from './PageState';

type Participant = { userId: string; joinedAt?: string };
type Conversation = {
  id: string; type: 'direct' | 'group'; title: string | null;
  participants: Participant[]; lastMessage: string | null; unreadCount: number;
  createdAt: string; lastMessageAt: string | null;
};
type Message = {
  id: string; senderUserId: string; text: string;
  clientMessageId: string | null; createdAt: string; editedAt?: string | null;
};

function friendlyApiError(status: number, data: any, fallback: string) {
  const raw = String(data?.error || data?.message || '');
  if (status === 503) return 'Direct Messages अभी सेटअप नहीं हैं। Messages database migration की approval और installation बाकी है। कोई message भेजा या save नहीं हुआ।';
  if (status === 409) return 'यह send key पहले किसी अलग message के लिए इस्तेमाल हुई थी। कृपया message दोबारा जाँचें; duplicate message नहीं भेजा गया।';
  if (status === 404) return 'Conversation उपलब्ध नहीं है या आपकी workspace membership active नहीं है। कोई बदलाव नहीं किया गया।';
  if (status === 401) return 'आपका session expire हो गया है। कृपया दोबारा sign in करें।';
  return raw || fallback;
}

function makeIdempotencyKey() {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'msg-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

export const DirectMessagesPanel: React.FC = () => {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [currentUserId, setCurrentUserId] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [selected, setSelected] = useState<Conversation | null>(null);
  const [draft, setDraft] = useState('');
  const [recipientId, setRecipientId] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pendingSend = useRef<{ body: string; key: string } | null>(null);
  const messagesEnd = useRef<HTMLDivElement>(null);

  const loadInbox = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/aaksh/social/messages/conversations', {
        credentials: 'same-origin', cache: 'no-store'
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(friendlyApiError(response.status, data, 'Inbox load नहीं हो सका।'));
      setConversations(Array.isArray(data.conversations) ? data.conversations : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Inbox load नहीं हो सका।');
      setConversations([]);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {\n    void loadInbox();\n    let active = true;\n    fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })\n      .then(response => response.ok ? response.json() : null)\n      .then(data => { if (active && typeof data?.user?.id === 'string') setCurrentUserId(data.user.id); })\n      .catch(() => { /* sender alignment is cosmetic; API authorization remains server-side */ });\n    return () => { active = false; };\n  }, [loadInbox]);

  const openConversation = async (conversation: Conversation) => {
    setSelected(conversation);
    setMessages([]);
    setLoadingMessages(true);
    setError('');
    try {
      const response = await fetch('/api/aaksh/social/messages/conversations/' + encodeURIComponent(conversation.id) + '/messages', {
        credentials: 'same-origin', cache: 'no-store'
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(friendlyApiError(response.status, data, 'Chat history load नहीं हुई।'));
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      const readResponse = await fetch('/api/aaksh/social/messages/conversations/' + encodeURIComponent(conversation.id) + '/read', {
        method: 'POST', credentials: 'same-origin'
      });
      const readData = await readResponse.json().catch(() => ({}));
      if (!readResponse.ok) throw new Error(friendlyApiError(readResponse.status, readData, 'Read status update नहीं हुआ।'));
      setConversations(items => items.map(item => item.id === conversation.id ? { ...item, unreadCount: 0 } : item));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Chat load नहीं हुई।');
      setMessages([]);
    } finally { setLoadingMessages(false); }
  };

  const startConversation = async () => {
    const id = recipientId.trim();
    if (!id) return;
    setError(''); setNotice('');
    try {
      const response = await fetch('/api/aaksh/social/messages/conversations', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipientUserId: id })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(friendlyApiError(response.status, data, 'Conversation शुरू नहीं हुई।'));
      setRecipientId('');
      await loadInbox();
      const created: Conversation = {
        id: data.conversation.id, type: data.conversation.type || 'direct',
        title: null, participants: (data.conversation.participantIds || []).map((userId: string) => ({ userId })),
        lastMessage: null, unreadCount: 0, createdAt: data.conversation.createdAt, lastMessageAt: null
      };
      await openConversation(created);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Conversation शुरू नहीं हुई।');
    }
  };

  const sendMessage = async () => {
    const body = draft.trim();
    if (!selected || !body || sending) return;
    if (!pendingSend.current || pendingSend.current.body !== body) {
      pendingSend.current = { body, key: makeIdempotencyKey() };
    }
    const key = pendingSend.current.key;
    setSending(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/aaksh/social/messages/conversations/' + encodeURIComponent(selected.id) + '/messages', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ text: body })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {\n        if (response.status === 409) pendingSend.current = null;\n        throw new Error(friendlyApiError(response.status, data, 'Message save नहीं हुआ।'));\n      }
      if (!data?.message?.id) throw new Error('Server ने saved message की पुष्टि नहीं की। Message को sent नहीं दिखाया गया।');
      setMessages(items => items.some(item => item.id === data.message.id) ? items : [...items, data.message]);
      setDraft('');
      pendingSend.current = null;
      setNotice(data.idempotentReplay ? 'पहले से save हुआ message confirm हुआ; duplicate नहीं बनाया गया।' : 'Message server द्वारा save होने की पुष्टि हुई।');
      void loadInbox();
      requestAnimationFrame(() => messagesEnd.current?.scrollIntoView({ behavior: 'smooth' }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Message save नहीं हुआ।');
      // Keep the same key and body for a safe retry after an uncertain network result.
    } finally { setSending(false); }
  };

  return <main className="min-w-0 flex-1 overflow-y-auto bg-slate-100 p-3 sm:p-5">
    <div className="mx-auto grid min-h-[min(72dvh,760px)] w-full max-w-6xl grid-cols-1 gap-4 lg:grid-cols-[minmax(260px,0.8fr)_minmax(0,1.5fr)]">
      <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="flex items-center justify-between gap-2 px-1 pb-3">
          <div><h1 className="text-lg font-bold text-slate-900">Messages</h1><p className="text-xs text-slate-500">Workspace direct inbox</p></div>
          <button type="button" onClick={() => void loadInbox()} disabled={loading} aria-label="Refresh inbox" className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-blue-700 hover:bg-blue-50 disabled:opacity-50"><RefreshCw className={'h-4 w-4 ' + (loading ? 'animate-spin' : '')}/></button>
        </div>
        <div className="space-y-2 border-b border-slate-100 pb-3">
          <label htmlFor="message-recipient-id" className="text-xs font-semibold text-slate-700">Start a conversation</label>
          <input id="message-recipient-id" value={recipientId} onChange={event => setRecipientId(event.target.value)} placeholder="Workspace member UUID" className="min-h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"/>
          <button type="button" onClick={() => void startConversation()} disabled={!recipientId.trim()} className="min-h-10 w-full rounded-xl bg-blue-700 px-3 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50">Open chat</button>
        </div>
        {loading ? <PageState state="loading" title="Loading inbox"/> : error && conversations.length === 0 ? <PageState state="error" title="Inbox unavailable" detail={error} actionLabel="Try again" onAction={() => void loadInbox()}/> : conversations.length === 0 ? <PageState state="empty" title="No conversations yet" detail="An inbox will appear here when you start a real workspace conversation."/> : <div className="mt-3 space-y-1">
          {conversations.map(item => <button key={item.id} type="button" onClick={() => void openConversation(item)} className={'flex min-h-16 w-full items-center gap-3 rounded-xl p-3 text-left ' + (selected?.id === item.id ? 'bg-blue-50 ring-1 ring-blue-200' : 'hover:bg-slate-50')}>
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-blue-100 text-blue-800"><MessageCircle className="h-5 w-5"/></span>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-800">{item.title || 'Direct conversation'}</span><span className="block truncate text-xs text-slate-500">{item.lastMessage || 'No messages yet'}</span></span>
            {item.unreadCount > 0 && <span className="rounded-full bg-blue-700 px-2 py-1 text-[10px] font-bold text-white">{item.unreadCount}</span>}
          </button>)}
        </div>}
      </section>

      <section className="flex min-h-[60dvh] min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {selected ? <>
          <div className="flex min-h-16 items-center gap-3 border-b border-slate-100 px-3 sm:px-4">
            <button type="button" onClick={() => setSelected(null)} className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 lg:hidden" aria-label="Back to inbox"><ArrowLeft className="h-5 w-5"/></button>
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-100 text-blue-800"><Users className="h-4 w-4"/></span>
            <div className="min-w-0"><h2 className="truncate text-sm font-bold text-slate-900">{selected.title || 'Direct conversation'}</h2><p className="text-xs text-slate-500">Workspace members only · unread count from server</p></div>
          </div>
          {error && <p role="alert" className="m-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{error}</p>}
          {notice && <p role="status" className="m-3 rounded-xl bg-blue-50 p-2 text-xs text-blue-800">{notice}</p>}
          <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50/70 p-3 sm:p-4">
            {loadingMessages ? <PageState state="loading" title="Loading chat history"/> : messages.length === 0 ? <PageState state="empty" title="No messages yet" detail="Messages appear only after the server confirms they are saved."/> : messages.map(message => <div key={message.id} className={'flex ' + (message.senderUserId === currentUserId ? 'justify-end' : 'justify-start')}>
              <article className="max-w-[88%] rounded-2xl border border-slate-200 bg-white px-3 py-2 shadow-sm sm:max-w-[75%]">
                <p className="whitespace-pre-wrap break-words text-sm text-slate-800">{message.text}</p>
                <p className="mt-1 text-right text-[10px] text-slate-400">{new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
              </article>
            </div>)}
            <div ref={messagesEnd}/>
          </div>
          <form className="flex items-end gap-2 border-t border-slate-100 p-3" onSubmit={event => { event.preventDefault(); void sendMessage(); }}>
            <textarea value={draft} onChange={event => setDraft(event.target.value)} maxLength={5000} rows={2} placeholder="Write a message…" className="min-h-11 min-w-0 flex-1 resize-y rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"/>
            <button type="submit" disabled={!draft.trim() || sending || loadingMessages} className="flex min-h-11 shrink-0 items-center gap-2 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50"><Send className="h-4 w-4"/>{sending ? 'Sending…' : 'Send'}</button>
          </form>
          <p className="px-3 pb-3 text-[10px] text-slate-400">Send confirmation appears only after the API returns a saved message. Retry keeps the same idempotency key.</p>
        </> : <div className="flex flex-1 flex-col items-center justify-center p-6 text-center"><span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-blue-700"><MessageCircle className="h-7 w-7"/></span><h2 className="mt-3 text-base font-bold text-slate-900">Your private workspace chat</h2><p className="mt-1 max-w-sm text-sm text-slate-500">Choose a conversation or enter an active workspace member UUID to start one. No demo messages are displayed.</p></div>}
      </section>
    </div>
  </main>;
};
