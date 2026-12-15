import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Clock3, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { getCsrfHeaders } from '../utils/csrf';
import { PageState } from './PageState';

type Approval = {
  approval_id: string;
  action_type: string;
  cost_class: string;
  status: string;
  summary?: string;
  provider?: string;
  estimated_cost_inr?: string;
  expires_at: string;
  created_at: string;
};

export const OwnerApprovalPanel: React.FC = () => {
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [canDecide, setCanDecide] = useState(false);
  const [actionType, setActionType] = useState('code_proposal');
  const [summary, setSummary] = useState('');
  const [provider, setProvider] = useState('internal');
  const [estimatedCostInr, setEstimatedCostInr] = useState('');
  const [busyId, setBusyId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/approval-requests', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) {
        if (response.status === 503) throw new Error('Approval database is not ready. Requests remain blocked.');
        throw new Error('Approval list could not be loaded.');
      }
      const data = await response.json();
      setApprovals(Array.isArray(data.approvals) ? data.approvals : []);
      setCanDecide(data.permissions?.canDecide === true);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Approval service is unavailable.');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 20000);
    return () => window.clearInterval(timer);
  }, [load]);

  const submitRequest = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!summary.trim()) { setError('Request ka short reason likhein.'); return; }
    if (actionType === 'paid_spending' && (!Number.isFinite(Number(estimatedCostInr)) || Number(estimatedCostInr) <= 0)) {
      setError('Paid / spending request ke liye estimated amount ₹ mein dena zaroori hai.');
      return;
    }
    if (actionType !== 'code_proposal' && provider === 'internal') {
      setError('Is action ke liye actual provider select karein; internal/unknown provider allowed nahi hai.');
      return;
    }
    setBusyId('new');
    setError('');
    try {
      const response = await fetch('/api/approval-requests', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        body: JSON.stringify({ actionType, payload: {
          summary: summary.trim().slice(0, 240),
          provider,
          ...(estimatedCostInr.trim() ? { estimatedCostInr: Number(estimatedCostInr) } : {})
        } })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || data.error || 'Request submit nahi hui.');
      setSummary('');
      setEstimatedCostInr('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request submit nahi hui.');
    } finally { setBusyId(''); }
  };

  const decide = async (id: string, decision: 'approve'|'reject') => {
    setBusyId(id);
    setError('');
    try {
      const response = await fetch('/api/approval-requests/' + encodeURIComponent(id) + '/' + decision, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { ...getCsrfHeaders() }
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Owner decision save nahi hua.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Decision save nahi hua.');
    } finally { setBusyId(''); }
  };

  const pending = approvals.filter(item => item.status === 'pending');

  return (
    <section className="bg-white border border-slate-200 rounded-3xl p-4 sm:p-5 shadow-2xs mb-5">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck className="w-4 h-4 text-blue-700 flex-shrink-0" />
          <h3 className="text-sm font-bold text-slate-900">Pending Approvals</h3>
          <span className="text-[10px] rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-slate-700">{pending.length} pending</span>
        </div>
        <button type="button" onClick={() => void load()} className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50" aria-label="Refresh approvals">
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <form onSubmit={submitRequest} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[160px_150px_1fr_130px_auto] gap-2 mb-3">
        <select value={actionType} onChange={e => setActionType(e.target.value)} className="min-h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-800">
          <option value="code_proposal">Code proposal</option>
          <option value="autopilot">AutoPilot action</option>
          <option value="video_generation">Video generation</option>
          <option value="publishing">Publishing</option>
          <option value="external_impact">External action</option>
          <option value="paid_spending">Paid / spending</option>
        </select>
        <select value={provider} onChange={e => setProvider(e.target.value)} className="min-h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-800">
          <option value="internal">Internal / no provider</option>
          <option value="gemini">Google Gemini</option>
          <option value="brave">Brave Search</option>
          <option value="runway">Runway</option>
          <option value="elevenlabs">ElevenLabs</option>
          <option value="n8n">n8n</option>
          <option value="youtube">YouTube</option>
          <option value="github">GitHub</option>
          <option value="openai">OpenAI</option>
          <option value="google_sheets">Google Sheets</option>
        </select>
        <input value={summary} onChange={e => setSummary(e.target.value)} maxLength={240} placeholder="Request ka reason / short details" className="min-h-10 rounded-xl border border-slate-300 px-3 text-sm text-slate-800 min-w-0" />
        <input value={estimatedCostInr} onChange={e => setEstimatedCostInr(e.target.value)} inputMode="decimal" type="number" min="0" step="0.01" placeholder="Estimate ₹" className="min-h-10 rounded-xl border border-slate-300 px-3 text-sm text-slate-800 min-w-0" />
        <button type="submit" disabled={busyId === 'new'} className="min-h-10 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white disabled:opacity-50">
          {busyId === 'new' ? 'Sending…' : 'Request approval'}
        </button>
      </form>

      <p className="text-xs text-slate-500 mb-3">Paid / spending requests ke liye provider aur ₹ estimate zaroori hai. Server cost class khud decide karta hai; client cost label trusted nahi hota. Approval se execution automatic nahi hota; executor result alag verify hoga. {canDecide ? 'Aap Tenant Owner ke roop mein approve/reject kar sakte hain.' : 'Aap request bana sakte hain; approve/reject sirf Tenant Owner kar sakta hai.'}</p>
      {error && <PageState state="error" title="Approval update unavailable" detail={error} className="mb-3" actionLabel="Try again" onAction={() => void load()} />}
      {loading && approvals.length === 0 ? <PageState state="loading" title="Loading approvals" detail="Checking your pending requests." /> :
        approvals.length === 0 ? <PageState state="empty" title="No approval requests" detail="New requests will appear here." /> :
        <div className="space-y-2">
          {approvals.slice(0, 8).map(item => (
            <div key={item.approval_id} className="rounded-xl border border-slate-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-xs text-slate-900">{item.action_type.replaceAll('_',' ')}</strong>
                  <span className="text-[10px] uppercase rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">{item.cost_class}</span>
                  <span className="text-[10px] uppercase text-slate-600">{item.status}</span>
                </div>
                {item.summary && <p className="text-xs text-slate-600 mt-1 break-words">{item.summary}</p>}
                {(item.provider || item.estimated_cost_inr) && <p className="text-[10px] text-slate-600 mt-1">
                  {item.provider ? `Provider: ${item.provider}` : ''}
                  {item.estimated_cost_inr ? ` • Estimate: ₹${Number(item.estimated_cost_inr).toLocaleString('en-IN')}` : ''}
                </p>}
                <p className="text-[10px] text-slate-400 mt-1 flex items-center gap-1"><Clock3 className="w-3 h-3" /> Expires {new Date(item.expires_at).toLocaleString()}</p>
              </div>
              {canDecide && item.status === 'pending' && (
                <div className="flex gap-2 flex-shrink-0">
                  <button type="button" disabled={busyId === item.approval_id} onClick={() => void decide(item.approval_id, 'approve')} className="min-h-9 rounded-lg bg-blue-700 px-3 text-xs font-semibold text-white disabled:opacity-50 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                  </button>
                  <button type="button" disabled={busyId === item.approval_id} onClick={() => void decide(item.approval_id, 'reject')} className="min-h-9 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 disabled:opacity-50 flex items-center gap-1">
                    <XCircle className="w-3.5 h-3.5" /> Reject
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      }
    </section>
  );
};
