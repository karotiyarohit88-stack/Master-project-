import React, { useEffect, useState } from 'react';
import { Copy, Link2, RefreshCw, ShieldOff } from 'lucide-react';
import { getCsrfHeaders } from '../utils/csrf';

type ShareItem = { id: string; title: string; expires_at: string; revoked_at?: string | null; created_at: string };

export const PublicSharePanel: React.FC = () => {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [expiryHours, setExpiryHours] = useState(168);
  const [shares, setShares] = useState<ShareItem[]>([]);
  const [createdLink, setCreatedLink] = useState('');
  const [pendingApprovalId, setPendingApprovalId] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      const response = await fetch('/api/phase4/public-share/list', { credentials: 'same-origin' });
      const data = response.ok ? await response.json() : null;
      if (data?.shares) setShares(data.shares);
    } catch { setMessage('Share links could not be loaded.'); }
  };
  useEffect(() => { void refresh(); }, []);

  const create = async () => {
    setBusy(true); setMessage(''); setCreatedLink('');
    try {
      const response = await fetch('/api/phase4/public-share/create', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        body: JSON.stringify({ title, text, ...(url.trim() ? { url: url.trim() } : {}), expiryHours })
      });
      const data = await response.json();
      if (!response.ok) { setMessage(data.error || 'Share link creation was blocked.'); return; }
      const link = window.location.origin + data.share.path;
      setCreatedLink(link); setTitle(''); setText(''); setUrl('');
      setMessage('Secure public link created. Copy it now; the token is shown only once.');
      await refresh();
    } catch { setMessage('Share link creation failed.'); }
    finally { setBusy(false); }
  };

  const revoke = async (id: string) => {
    setBusy(true); setMessage('');
    try {
      const response = await fetch('/api/phase4/public-share/' + id + '/revoke', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        body: JSON.stringify({})
      });
      const data = await response.json();
      if (!response.ok) { setMessage(data.error || 'Link revocation failed.'); return; }
      setMessage('Public link revoked.'); await refresh();
    } catch { setMessage('Link revocation failed.'); }
    finally { setBusy(false); }
  };

  return (
    <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Link2 className="w-4 h-4 text-blue-700" />
          <h3 className="text-sm font-bold text-slate-900">Public Share / Links</h3>
        </div>
        <button type="button" onClick={refresh} className="p-2 rounded-lg border border-slate-200 text-slate-600" aria-label="Refresh share links">
          <RefreshCw className="w-4 h-4" />
        </button>
      </div>
      <p className="text-xs text-slate-500">Create expiring, revocable links. Private customer data is not shared automatically.</p>
      <input value={title} onChange={e => setTitle(e.target.value)} maxLength={160} placeholder="Share title" className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
      <textarea value={text} onChange={e => setText(e.target.value)} maxLength={8000} placeholder="Public text or description (optional if URL is provided)" rows={3} className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
      <input value={url} onChange={e => setUrl(e.target.value)} maxLength={2048} placeholder="Optional HTTPS link" className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
      <div className="flex flex-wrap items-center gap-2">
        <select value={expiryHours} onChange={e => setExpiryHours(Number(e.target.value))} className="text-xs border border-slate-200 rounded-lg px-2 py-2">
          <option value={24}>24 hours</option><option value={168}>7 days</option><option value={720}>30 days</option>
        </select>
        <button type="button" disabled={busy || !title.trim() || (!text.trim() && !url.trim())} onClick={create} className="px-3 py-2 rounded-lg bg-blue-700 text-white text-xs font-semibold disabled:opacity-50">
          {busy ? 'Working...' : 'Create Public Link'}
        </button>
      </div>
      {createdLink && <div className="flex gap-2 items-center min-w-0">
        <input readOnly value={createdLink} className="min-w-0 flex-1 text-xs border border-slate-200 rounded-lg px-2 py-2" />
        <button type="button" onClick={() => navigator.clipboard.writeText(createdLink).then(() => setMessage('Link copied.')).catch(() => setMessage('Copy unavailable; select the link manually.'))} className="p-2 border border-slate-200 rounded-lg" aria-label="Copy public link"><Copy className="w-4 h-4" /></button>
      </div>}
      {message && <p role="status" className="text-xs text-slate-600">{message}</p>}
      <div className="space-y-2">
        {shares.map(share => <div key={share.id} className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-800 truncate">{share.title}</p>
            <p className="text-[10px] text-slate-500">Expires {new Date(share.expires_at).toLocaleString()}</p>
          </div>
          {share.revoked_at ? <span className="text-[10px] text-slate-500">Revoked</span> : <button type="button" disabled={busy} onClick={() => revoke(share.id)} className="flex items-center gap-1 text-xs text-red-700 border border-red-100 rounded-lg px-2 py-1 disabled:opacity-50"><ShieldOff className="w-3 h-3" />Revoke</button>}
        </div>)}
      </div>
    </section>
  );
};
