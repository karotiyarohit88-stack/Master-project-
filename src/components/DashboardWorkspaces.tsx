import React, { useState } from 'react';
import { getCsrfHeaders } from '../utils/csrf';
import {
  Activity, ArrowRight, BarChart3, Bot, Code2, Film, ImagePlus,
  Mic2, MonitorPlay, Smartphone, Video, WandSparkles, Workflow
} from 'lucide-react';
import type { AppView } from '../types';

type HubProps = { onNavigate: (view: AppView) => void };

const Card = ({ title, description, icon: Icon, tone, status, onClick }: {
  title: string; description: string; icon: React.ElementType;
  tone: string; status?: string; onClick?: () => void;
}) => (
  <button type="button" onClick={onClick} disabled={!onClick}
    className={`group flex min-h-40 flex-col justify-between rounded-3xl border p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-lg disabled:cursor-default ${tone}`}>
    <div className="flex items-start justify-between gap-3">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/80 shadow-sm">
        <Icon className="h-6 w-6" />
      </span>
      {status && <span className="rounded-full bg-white/80 px-2.5 py-1 text-[11px] font-bold">{status}</span>}
    </div>
    <div className="mt-6">
      <h3 className="text-base font-bold">{title}</h3>
      <p className="mt-1 text-sm opacity-75">{description}</p>
      {onClick && <span className="mt-3 inline-flex items-center gap-1 text-xs font-bold">Open <ArrowRight className="h-3.5 w-3.5 transition group-hover:translate-x-1" /></span>}
    </div>
  </button>
);

export const AgentDashboard: React.FC<HubProps> = ({ onNavigate }) => {
  const [question, setQuestion] = useState('');
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const [sources, setSources] = useState<Array<{ title?: string; url?: string; domain?: string }>>([]);
  const [notice, setNotice] = useState('');

  const runResearch = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!question.trim() || !approved || busy) return;
    setBusy(true); setNotice(''); setAnswer(''); setSources([]);
    try {
      const response = await fetch('/api/research', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        body: JSON.stringify({ prompt: question.trim(), paidApiApproved: true })
      });
      const type = response.headers.get('content-type') || '';
      if (!type.includes('application/json')) throw new Error(`Research API returned a non-JSON response (HTTP ${response.status}).`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Research request failed (${response.status}).`);
      setAnswer(String(data.answer || 'No answer was returned.'));
      setSources(Array.isArray(data.liveSearch?.sources) ? data.liveSearch.sources : []);
      setNotice(`RAG matches: ${data.retrieval?.matches?.length || 0} · Live search results: ${data.liveSearch?.resultCount || 0} · Model: ${data.model || 'unknown'}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Research request failed safely.');
    } finally {
      setBusy(false);
      setApproved(false);
    }
  };

  return (
    <main className="min-w-0 flex-1 overflow-y-auto bg-slate-50 p-4 sm:p-6">
      <div className="mx-auto max-w-6xl">
        <p className="text-sm font-bold uppercase tracking-[0.16em] text-blue-700">Aakash Intelligence</p>
        <h1 className="mt-2 text-2xl font-extrabold text-slate-950 sm:text-3xl">AI Agent & Live Conversation</h1>
        <p className="mt-2 max-w-2xl text-sm text-slate-600">Authenticated agent workspace for chat, tenant memory, planning, approved tools and retrieval-augmented research.</p>
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Card title="AI Agent Chat" description="Conversational AI with tenant memory, planning and approved tools." icon={Bot} tone="border-blue-200 bg-gradient-to-br from-blue-100 to-white text-blue-950" onClick={() => onNavigate('chat')} status="Available" />
          <Card title="RAG & Knowledge" description="Search tenant knowledge documents and live web sources with Gemini function calling." icon={Workflow} tone="border-violet-200 bg-gradient-to-br from-violet-100 to-white text-violet-950" status="Approval required" />
          <Card title="Live Video Call" description="Live media transport and signaling are not configured in this repository yet." icon={Video} tone="border-amber-200 bg-gradient-to-br from-amber-100 to-white text-amber-950" status="NOT CONNECTED" />
        </div>

        <form onSubmit={runResearch} className="mt-6 rounded-3xl border border-violet-200 bg-white p-4 shadow-sm sm:p-6">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-violet-100 text-violet-800"><Workflow className="h-5 w-5" /></span>
            <div><h2 className="text-base font-extrabold text-slate-900">RAG + Live Web Research</h2><p className="text-xs text-slate-500">Tenant documents + current web evidence + Gemini synthesis</p></div>
          </div>
          <textarea value={question} onChange={event => setQuestion(event.target.value)} rows={3} maxLength={5000} placeholder="Ask a research question…" className="mt-4 w-full rounded-2xl border border-slate-200 p-3 text-sm outline-none focus:border-violet-400" />
          <label className="mt-3 flex items-start gap-2 rounded-2xl bg-amber-50 p-3 text-xs leading-5 text-amber-950">
            <input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} className="mt-0.5" />
            <span><strong>Approve this request:</strong> I authorize one Gemini and Live Search API call for this research question. Provider usage may incur charges. This approval does not authorize publishing or other external actions.</span>
          </label>
          <button type="submit" disabled={!question.trim() || !approved || busy} className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-full bg-violet-700 px-5 text-sm font-bold text-white hover:bg-violet-800 disabled:opacity-40">{busy ? <Activity className="h-4 w-4 animate-pulse" /> : <WandSparkles className="h-4 w-4" />}{busy ? 'Researching…' : 'Run approved research'}</button>
          {notice && <p role="status" className="mt-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-700">{notice}</p>}
          {answer && <div className="mt-4 rounded-2xl border border-violet-100 bg-violet-50/50 p-4"><h3 className="text-sm font-bold text-slate-900">Research answer</h3><div className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-800">{answer}</div></div>}
          {sources.length > 0 && <div className="mt-4"><h3 className="text-sm font-bold text-slate-900">Live sources</h3><ul className="mt-2 space-y-2">{sources.map((source, index) => <li key={source.url || index} className="rounded-xl border border-slate-200 p-3"><a href={source.url} target="_blank" rel="noreferrer" className="text-sm font-semibold text-blue-700 underline">{source.title || source.domain || source.url}</a><p className="mt-1 text-xs text-slate-500">{source.domain}</p></li>)}</ul></div>}
        </form>
        <div className="mt-6 rounded-2xl border border-blue-100 bg-white p-4 text-sm text-slate-600">
          <strong className="text-slate-900">Safety:</strong> Research runs only after explicit per-request Owner approval. Agent tools remain authenticated and tenant-scoped. External actions still require the existing Human Approval Gateway.
        </div>
      </div>
    </main>
  );
};

export const StudioDashboard: React.FC<HubProps> = ({ onNavigate }) => (
  <main className="min-w-0 flex-1 overflow-y-auto bg-slate-50 p-4 sm:p-6">
    <div className="mx-auto max-w-6xl">
      <p className="text-sm font-bold uppercase tracking-[0.16em] text-fuchsia-700">Create & Publish</p>
      <h1 className="mt-2 text-2xl font-extrabold text-slate-950 sm:text-3xl">AI Generator & Media Studio</h1>
      <p className="mt-2 max-w-2xl text-sm text-slate-600">Create media with existing provider-backed tools, then prepare a draft for the shared approval queue.</p>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Card title="Photo & Vision Capture" description="Capture a local camera snapshot and send it to the authenticated Vision chat." icon={ImagePlus} tone="border-fuchsia-200 bg-gradient-to-br from-fuchsia-100 to-white text-fuchsia-950" onClick={() => onNavigate('camera')} status="Available" />
        <Card title="Image & Poster Generation" description="A dedicated Gemini image-generation and asset library adapter is not implemented yet." icon={WandSparkles} tone="border-violet-200 bg-gradient-to-br from-violet-100 to-white text-violet-950" status="PLANNED" />
        <Card title="Photo Editing" description="Non-destructive crop, layers and AI editing tools are not implemented yet." icon={ImagePlus} tone="border-pink-200 bg-gradient-to-br from-pink-100 to-white text-pink-950" status="PLANNED" />
        <Card title="Video Generator" description="Generate scripts and submit video jobs; final rendering depends on a real configured provider adapter." icon={Film} tone="border-indigo-200 bg-gradient-to-br from-indigo-100 to-white text-indigo-950" onClick={() => onNavigate('video')} status="Provider dependent" />
        <Card title="Voice Studio" description="Voice generation uses ElevenLabs when configured; prototype fallback is labeled separately." icon={Mic2} tone="border-cyan-200 bg-gradient-to-br from-cyan-100 to-white text-cyan-950" onClick={() => onNavigate('voice')} status="Provider dependent" />
        <Card title="Publish a Draft" description="Send supported generated assets into the review queue; public dispatch remains approval-gated." icon={MonitorPlay} tone="border-orange-200 bg-gradient-to-br from-orange-100 to-white text-orange-950" onClick={() => onNavigate('publishing')} status="Approval required" />
      </div>
    </div>
  </main>
);

export const MarketingBuildersDashboard: React.FC<HubProps> = ({ onNavigate }) => (
  <main className="min-w-0 flex-1 overflow-y-auto bg-slate-50 p-4 sm:p-6">
    <div className="mx-auto max-w-6xl">
      <p className="text-sm font-bold uppercase tracking-[0.16em] text-orange-700">Grow & Build</p>
      <h1 className="mt-2 text-2xl font-extrabold text-slate-950 sm:text-3xl">Marketing & Builders</h1>
      <p className="mt-2 max-w-2xl text-sm text-slate-600">Use the existing analytics and GitHub tools. Dedicated app and website generation builders are clearly marked as not yet implemented.</p>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Card title="Marketing Analytics" description="View available platform and operational analytics." icon={BarChart3} tone="border-orange-200 bg-gradient-to-br from-orange-100 to-white text-orange-950" onClick={() => onNavigate('analytics')} status="Existing module" />
        <Card title="Programming & Code Lab" description="Inspect repositories, branches and code through GitHub Explorer." icon={Code2} tone="border-blue-200 bg-gradient-to-br from-blue-100 to-white text-blue-950" onClick={() => onNavigate('github')} status="Existing module" />
        <Card title="AAKSH Project Workspace" description="Manage tenant-scoped work items and shared approval tasks." icon={Activity} tone="border-violet-200 bg-gradient-to-br from-violet-100 to-white text-violet-950" onClick={() => onNavigate('aaksh')} status="Existing module" />
        <Card title="Android App Builder" description="Dedicated build, signing and release pipeline is not implemented yet." icon={Smartphone} tone="border-rose-200 bg-gradient-to-br from-rose-100 to-white text-rose-950" status="PLANNED" />
        <Card title="Website Builder" description="Dedicated visual website builder is not implemented yet." icon={WandSparkles} tone="border-emerald-200 bg-gradient-to-br from-emerald-100 to-white text-emerald-950" status="PLANNED" />
        <Card title="Automation Workflows" description="Manage scheduled workflows and approval-gated runs." icon={Workflow} tone="border-cyan-200 bg-gradient-to-br from-cyan-100 to-white text-cyan-950" onClick={() => onNavigate('autopilot')} status="Existing module" />
      </div>
    </div>
  </main>
);
