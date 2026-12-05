import React, { useEffect, useMemo, useState } from 'react';
import { AlarmClock, ShieldCheck, Youtube, Clapperboard, Mic, RefreshCw, Lock, AlertTriangle, FileText, Clock3 } from 'lucide-react';
import { getCsrfHeaders } from '../utils/csrf';

type QueueItem = {
  id: string;
  prompt: string;
  platform: string;
  status: string;
  createdAt: string;
  videoUrl?: string;
  privacyStatus?: string;
};

type Notice = { kind: 'info' | 'error' | 'success'; text: string };

const styles = ['Friendly 2D cartoon', 'Bright 3D cartoon', 'Paper-cut animation', 'Minimal line-art character'];

export const YouTubeAutopilotDashboard: React.FC<{ isOwner: boolean }> = ({ isOwner }) => {
  const defaultTimezone = useMemo(() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
    catch { return 'UTC'; }
  }, []);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleTime, setScheduleTime] = useState('09:00');
  const [scheduleMode, setScheduleMode] = useState<'daily' | 'once'>('daily');
  const [scheduleDate, setScheduleDate] = useState(new Date().toISOString().slice(0, 10));
  const [timezone, setTimezone] = useState(defaultTimezone);
  const [autopilotOn, setAutopilotOn] = useState(false);
  const [topic, setTopic] = useState('');
  const [script, setScript] = useState({ hook: '', body: '', outro: '' });
  const [scriptReady, setScriptReady] = useState(false);
  const [cloneStyle, setCloneStyle] = useState(styles[0]);
  const [format, setFormat] = useState<'shorts' | 'long'>('shorts');
  const [videoUrl, setVideoUrl] = useState('');
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [tools, setTools] = useState<Record<string, any>>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [approving, setApproving] = useState(false);
  const [confirmApproval, setConfirmApproval] = useState(false);

  const selected = queue.find(item => item.id === selectedId) || queue[0] || null;
  const voiceReady = tools.elevenlabs_voice?.configured === true;
  const timezoneValid = (() => { try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date()); return true; } catch { return false; } })();

  const refresh = async () => {
    setLoadingQueue(true);
    try {
      const [actionsResponse, toolsResponse] = await Promise.all([
        fetch('/api/phase4/actions', { credentials: 'same-origin', cache: 'no-store' }),
        fetch('/api/autopilot/tools-status', { credentials: 'same-origin', cache: 'no-store' })
      ]);
      if (actionsResponse.ok) {
        const data = await actionsResponse.json();
        const items = (data.actions || [])
          .filter((item: any) => item.type === 'post_automation' && item.platform === 'youtube')
          .map((item: any) => ({
            id: String(item.id),
            prompt: String(item.prompt || 'YouTube video draft'),
            platform: String(item.platform || 'youtube'),
            status: String(item.status || 'unknown'),
            createdAt: String(item.createdAt || ''),
            videoUrl: typeof item.videoUrl === 'string' ? item.videoUrl : undefined,
            privacyStatus: typeof item.privacyStatus === 'string' ? item.privacyStatus : 'private'
          }));
        setQueue(items);
        setSelectedId(current => current && items.some((item: QueueItem) => item.id === current) ? current : (items[0]?.id || ''));
      } else {
        setNotice({ kind: 'info', text: 'Approval queue could not be refreshed. Existing queue state is not assumed.' });
      }
      if (toolsResponse.ok) {
        const data = await toolsResponse.json();
        setTools(data.tools || {});
      }
    } catch {
      setNotice({ kind: 'info', text: 'Live queue/provider status is unavailable. No success state has been assumed.' });
    } finally {
      setLoadingQueue(false);
    }
  };

  useEffect(() => { void refresh(); }, []);

  const createScriptPreview = () => {
    const cleanTopic = topic.trim();
    if (!cleanTopic) {
      setNotice({ kind: 'error', text: 'पहले topic दर्ज करें।' });
      return;
    }
    setScript({
      hook: 'What if ' + cleanTopic + ' had a surprising twist? Let’s break it down.',
      body: 'In this cartoon story, we explore ' + cleanTopic + '. The characters discover the key idea, test what they believe, and explain the facts in simple English. Keep every factual claim checked before production.',
      outro: 'That is the story behind ' + cleanTopic + '. Share your thoughts, and subscribe for the next cartoon explainer.'
    });
    setScriptReady(true);
    setNotice({ kind: 'info', text: 'Editable English starter script created locally. It is not an AI-generated or fact-checked script.' });
  };

  const stagePrivateDraft = async () => {
    if (!isOwner) { setNotice({ kind: 'error', text: 'Only the Tenant Owner can stage a YouTube draft.' }); return; }
    if (!autopilotOn) { setNotice({ kind: 'error', text: 'Autopilot is OFF. Turn it ON for this session before staging.' }); return; }
    if (!scriptReady || !topic.trim() || !videoUrl.trim()) {
      setNotice({ kind: 'error', text: 'An edited script and an existing video URL are required. Video generation is not available from this screen.' });
      return;
    }
    try {
      new URL(videoUrl);
    } catch {
      setNotice({ kind: 'error', text: 'Enter a valid HTTPS video URL from approved storage.' });
      return;
    }
    if (!videoUrl.startsWith('https://')) {
      setNotice({ kind: 'error', text: 'Only HTTPS video URLs are accepted.' });
      return;
    }
    setSavingDraft(true);
    try {
      const prompt = [topic.trim(), 'HOOK: ' + script.hook, 'MAIN BODY: ' + script.body, 'OUTRO: ' + script.outro, 'FORMAT: ' + (format === 'shorts' ? '9:16 Shorts' : '16:9 Long-form'), 'CARTOON STYLE: ' + cloneStyle].join('\n\n');
      const response = await fetch('/api/phase4/post-automation/create', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders(), 'Idempotency-Key': 'youtube-cartoon-' + crypto.randomUUID() },
        body: JSON.stringify({ prompt, summary: topic.trim(), platform: 'youtube', videoUrl, privacyStatus: 'private' })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setNotice({ kind: 'error', text: data.error || 'Draft was not added to the approval queue.' });
        return;
      }
      setNotice({ kind: 'success', text: 'Private YouTube draft request saved. Owner approval is still required; public publishing was not requested.' });
      setVideoUrl('');
      await refresh();
      if (data.task?.id) setSelectedId(String(data.task.id));
    } catch {
      setNotice({ kind: 'error', text: 'Draft request failed. No queue success is assumed.' });
    } finally {
      setSavingDraft(false);
    }
  };

  const approveSelected = async () => {
    if (!isOwner || !selected || !confirmApproval) return;
    setApproving(true);
    try {
      const listResponse = await fetch('/api/approval-requests', { credentials: 'same-origin', cache: 'no-store' });
      const listData = listResponse.ok ? await listResponse.json() : null;
      const approval = (listData?.approvals || []).find((item: any) => item.task_id === selected.id && item.status === 'pending');
      if (!approval) {
        setNotice({ kind: 'error', text: 'Pending Owner approval was not found. Refresh the queue before proceeding.' });
        return;
      }
      const response = await fetch('/api/approval-requests/' + approval.approval_id + '/approve', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        body: JSON.stringify({})
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setNotice({ kind: 'error', text: data.error || 'Approval gateway rejected the decision.' });
        return;
      }
      setNotice({ kind: 'success', text: 'Owner approval recorded by the existing gateway. Provider outcome must still be verified.' });
      setConfirmApproval(false);
      await refresh();
    } catch {
      setNotice({ kind: 'error', text: 'Approval request failed; no approval is assumed.' });
    } finally {
      setApproving(false);
    }
  };

  if (!isOwner) {
    return <main className="flex-1 overflow-y-auto p-4"><div className="mx-auto max-w-xl rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950"><ShieldCheck className="mb-2 h-6 w-6" />YouTube Autopilot is restricted to the Tenant Owner. Admin and Member accounts cannot configure or approve publishing.</div></main>;
  }

  return (
    <main className="flex-1 min-w-0 overflow-y-auto bg-slate-50 p-3 sm:p-5">
      <div className="mx-auto max-w-6xl space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-blue-100 bg-white p-4 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Youtube className="h-6 w-6" /></div>
            <div><h1 className="text-lg font-bold text-slate-900">YouTube Cartoon Clone Autopilot</h1><p className="text-xs text-slate-500">Private-first workflow · Owner controlled · No automatic public posts</p></div>
          </div>
          <span className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-bold text-amber-900">Private / Approval Queue</span>
        </header>

        {notice && <div role="status" className={'rounded-xl border p-3 text-xs ' + (notice.kind === 'error' ? 'border-rose-200 bg-rose-50 text-rose-900' : notice.kind === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-blue-200 bg-blue-50 text-blue-900')}>{notice.text}</div>}

        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2"><AlarmClock className="h-5 w-5 text-blue-700" /><h2 className="font-bold text-slate-900">Alarm / Fixed-Time Schedule</h2></div>
            <label className="flex items-center justify-between gap-3 text-sm"><span className="font-medium text-slate-700">Schedule preview enabled</span><input aria-label="Schedule preview enabled" type="checkbox" checked={scheduleEnabled} onChange={e => setScheduleEnabled(e.target.checked)} /></label>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs text-slate-600">Repeat<select className="mt-1 w-full rounded-xl border border-slate-200 bg-white p-2 text-sm" value={scheduleMode} onChange={e => setScheduleMode(e.target.value as 'daily' | 'once')}><option value="daily">Daily</option><option value="once">One time</option></select></label>
              <label className="text-xs text-slate-600">Fixed time<input aria-label="Fixed schedule time" type="time" className="mt-1 w-full rounded-xl border border-slate-200 bg-white p-2 text-sm" value={scheduleTime} onChange={e => setScheduleTime(e.target.value)} /></label>
            </div>
            <label className="block text-xs text-slate-600">Timezone (IANA)<input aria-label="Schedule timezone" className="mt-1 w-full rounded-xl border border-slate-200 bg-white p-2 text-sm" value={timezone} onChange={e => setTimezone(e.target.value)} placeholder="Asia/Kolkata" /></label>
            {scheduleMode === 'once' && <label className="block text-xs text-slate-600">Run date<input aria-label="One-time schedule date" type="date" min={new Date().toISOString().slice(0, 10)} value={scheduleDate} onChange={e => setScheduleDate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-white p-2 text-sm" /></label>}
            <p className="text-[11px] ${timezoneValid ? 'text-slate-500' : 'text-rose-700'}">{timezoneValid ? 'Schedule preview: ' + (scheduleMode === 'daily' ? 'Daily' : scheduleDate) + ' at ' + scheduleTime + ' (' + timezone + ')' : 'Invalid IANA timezone — correct it before using this preview.'}</p>
            <p className="text-[11px] text-amber-800">Preview only — schedule is not persisted or armed. No background worker is started by this control.</p>
          </div>

          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-blue-700" /><h2 className="font-bold text-slate-900">Autopilot Kill-Switch</h2></div>
            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3">
              <div><p className="text-sm font-bold text-slate-900">Autopilot {autopilotOn ? 'ON' : 'OFF'}</p><p className="text-[11px] text-slate-500">Session-only staging guard; default OFF</p></div>
              <button type="button" aria-pressed={autopilotOn} onClick={() => setAutopilotOn(value => !value)} className={'min-h-11 rounded-xl px-4 text-sm font-bold text-white ' + (autopilotOn ? 'bg-rose-600' : 'bg-blue-700')}>{autopilotOn ? 'Turn OFF' : 'Turn ON'}</button>
            </div>
            <p className="text-[11px] text-slate-600">OFF blocks new draft staging from this dashboard. It does not replace the server Emergency Halt or cancel tasks already accepted by the worker.</p>
            <div className="flex items-center gap-2 rounded-xl bg-amber-50 p-2 text-[11px] text-amber-900"><Lock className="h-4 w-4 shrink-0" />Emergency Halt and Owner Approval Gateway remain authoritative.</div>
          </div>
        </section>

        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2"><FileText className="h-5 w-5 text-blue-700" /><h2 className="font-bold text-slate-900">Trending Topic & English Script</h2></div>
            <label className="block text-xs text-slate-600">Topic<input value={topic} onChange={e => { setTopic(e.target.value); setScriptReady(false); }} placeholder="Enter a topic to develop" className="mt-1 w-full rounded-xl border border-slate-200 p-2.5 text-sm" /></label>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><strong>Trending provider: setup_required</strong><p className="mt-1">No configured trend-fetch adapter is exposed to this dashboard. Enter a topic manually; live trends are not fabricated.</p></div>
            <button type="button" onClick={createScriptPreview} className="min-h-10 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white">Create English starter preview</button>
            <p className="text-[11px] text-slate-500">Local editable starter template only — not an AI-generated or fact-checked script.</p>
            {scriptReady && <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">Hook<textarea value={script.hook} onChange={e => setScript(v => ({ ...v, hook: e.target.value }))} rows={2} className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-sm" /></label>
              <label className="block text-xs font-semibold text-slate-700">Main Body<textarea value={script.body} onChange={e => setScript(v => ({ ...v, body: e.target.value }))} rows={4} className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-sm" /></label>
              <label className="block text-xs font-semibold text-slate-700">Outro<textarea value={script.outro} onChange={e => setScript(v => ({ ...v, outro: e.target.value }))} rows={2} className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-sm" /></label>
            </div>}
          </div>

          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2"><Clapperboard className="h-5 w-5 text-blue-700" /><h2 className="font-bold text-slate-900">Cartoon Clone & Voiceover Setup</h2></div>
            <label className="block text-xs text-slate-600">Video format<select value={format} onChange={e => setFormat(e.target.value as 'shorts' | 'long')} className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-sm"><option value="shorts">YouTube Shorts · 9:16</option><option value="long">Long-form · 16:9</option></select></label>
            <label className="block text-xs text-slate-600">Cartoon avatar style<select value={cloneStyle} onChange={e => setCloneStyle(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-sm">{styles.map(style => <option key={style}>{style}</option>)}</select></label>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><strong>Avatar clone: setup_required</strong><p className="mt-1">Style selection is a creative brief only. No avatar asset, identity consent, or generation provider is assumed.</p></div>
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 p-3 text-xs"><Mic className="h-4 w-4 text-blue-700" /><span>English voiceover</span><span className="ml-auto font-bold">{voiceReady ? 'Configured · not verified' : 'setup_required'}</span></div>
            <label className="block text-xs text-slate-600">Existing rendered video HTTPS URL<input type="url" value={videoUrl} onChange={e => setVideoUrl(e.target.value)} placeholder="https://approved-storage.example/video.mp4" className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-sm" /></label>
            <p className="text-[11px] text-slate-500">This dashboard does not call paid voice/video APIs or generate a media file. Supply an existing approved asset to stage a private draft.</p>
          </div>
        </section>

        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-2"><Lock className="h-5 w-5 text-blue-700" /><h2 className="font-bold text-slate-900">Private / Owner Approval Queue</h2></div><button type="button" onClick={() => void refresh()} disabled={loadingQueue} className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-700"><RefreshCw className={'h-4 w-4 ' + (loadingQueue ? 'animate-spin' : '')} />Refresh</button></div>
          <p className="text-[11px] text-slate-600">Only real YouTube tasks returned by the server are listed. New tasks are created with privacyStatus=private; approval does not convert them to public.</p>
          <button type="button" onClick={() => void stagePrivateDraft()} disabled={!autopilotOn || !scriptReady || !videoUrl.trim() || savingDraft} className="min-h-11 rounded-xl bg-blue-700 px-4 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-40">{savingDraft ? 'Saving private draft…' : 'Stage Private Draft for Owner Review'}</button>
          {queue.length === 0 ? <div className="rounded-xl border border-dashed border-slate-300 p-5 text-center text-xs text-slate-500">No verified YouTube approval tasks are currently visible. A local script preview is not a queued video.</div> : <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="space-y-2">{queue.map(item => <button type="button" key={item.id} onClick={() => { setSelectedId(item.id); setConfirmApproval(false); }} className={'w-full rounded-xl border p-3 text-left ' + (selected?.id === item.id ? 'border-blue-400 bg-blue-50' : 'border-slate-200 bg-white')}><span className="block truncate text-sm font-semibold text-slate-900">{item.prompt.slice(0, 90)}</span><span className="mt-1 block text-[11px] text-slate-500">{item.status} · {item.privacyStatus || 'private'}</span></button>)}</div>
            {selected && <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3"><div className="flex items-center gap-2 text-xs font-bold text-slate-800"><Clock3 className="h-4 w-4" />{selected.status} · Private</div><p className="break-words text-xs text-slate-700">{selected.prompt}</p>{selected.videoUrl ? <video controls src={selected.videoUrl} className="max-h-64 w-full rounded-lg bg-black" /> : <p className="text-[11px] text-amber-800">No video preview URL returned by the server.</p>}{selected.status === 'waiting_approval' || selected.status === 'draft' ? <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3"><p className="text-xs font-bold text-amber-950">Owner approval required</p>{!confirmApproval ? <button type="button" onClick={() => setConfirmApproval(true)} className="min-h-10 rounded-lg bg-amber-700 px-3 text-xs font-bold text-white">Review approval request</button> : <div className="flex flex-wrap gap-2"><button type="button" onClick={() => void approveSelected()} disabled={approving} className="min-h-10 rounded-lg bg-blue-700 px-3 text-xs font-bold text-white">{approving ? 'Checking…' : 'Confirm Owner Approval'}</button><button type="button" onClick={() => setConfirmApproval(false)} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs">Cancel</button></div>}</div> : <p className="text-[11px] text-slate-600">No approval action is offered for this status. Verify current server status.</p>}</div>}
          </div>}
        </section>
        <p className="flex items-start gap-2 text-[11px] text-slate-500"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />Public posting is intentionally unavailable in this dashboard. Global Emergency Halt, tenant-scoped server policy, and the unified Owner approval gateway remain authoritative.</p>
      </div>
    </main>
  );
};
