import React, { useState } from 'react';
import { getCsrfHeaders } from '../utils/csrf';
import { PasswordResetForm } from './PasswordResetForm';

async function readJson(response: Response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

export const PasswordSecurityPanel: React.FC = () => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [showReset, setShowReset] = useState(false);

  const changePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (newPassword !== confirmPassword) { setError('New passwords do not match.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/auth/password/change', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        body: JSON.stringify({ currentPassword, newPassword })
      });
      const data = await readJson(response);
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword('');
      setNotice(data.message || 'Password changed successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password change failed.');
    } finally { setBusy(false); }
  };

  if (showReset) return <PasswordResetForm onBack={() => setShowReset(false)} onResetComplete={() => window.dispatchEvent(new Event('aaksh:session-expired'))} />;

  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
      <div>
        <h3 className="text-sm font-bold text-slate-900">Password & account security</h3>
        <p className="mt-1 text-xs text-slate-500">Change your password after verifying the current password, or use email OTP if you forgot it.</p>
      </div>
      {error && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-blue-100 bg-blue-50 p-2 text-xs text-blue-800">{notice}</p>}
      <form onSubmit={changePassword} className="space-y-2">
        <label className="block text-xs font-semibold text-slate-700">Current password
          <input required type="password" autoComplete="current-password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-sm" />
        </label>
        <label className="block text-xs font-semibold text-slate-700">New password
          <input required type="password" minLength={12} maxLength={128} autoComplete="new-password" value={newPassword} onChange={e => setNewPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-sm" />
        </label>
        <label className="block text-xs font-semibold text-slate-700">Confirm new password
          <input required type="password" minLength={12} maxLength={128} autoComplete="new-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-sm" />
        </label>
        <button disabled={busy} className="min-h-10 w-full rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white disabled:opacity-60">{busy ? 'Updating…' : 'Change password'}</button>
      </form>
      <button type="button" onClick={() => { setShowReset(true); setError(''); setNotice(''); }} className="min-h-10 w-full rounded-lg border border-blue-200 px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50">Forgot password? Verify by email</button>
    </section>
  );
};
