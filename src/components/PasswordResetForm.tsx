import React, { useState } from 'react';

async function readJson(response: Response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

export const PasswordResetForm: React.FC<{ onBack: () => void; onResetComplete?: () => void }> = ({ onBack, onResetComplete }) => {
  const [email, setEmail] = useState('');
  const [challengeToken, setChallengeToken] = useState('');
  const [otp, setOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const requestCode = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/auth/password-reset/request', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email })
      });
      const data = await readJson(response);
      setChallengeToken(data.challengeToken || '');
      setNotice(data.message || 'If this email can receive verification, a reset code has been sent.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not request a password reset.');
    } finally { setBusy(false); }
  };

  const resendCode = async () => {
    if (!challengeToken || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/auth/resend-otp', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ challengeToken })
      });
      const data = await readJson(response);
      setNotice(data.message || 'A new verification code has been sent.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend the code.');
    } finally { setBusy(false); }
  };

  const confirmReset = async (event: React.FormEvent) => {
    event.preventDefault();
    if (newPassword !== confirmPassword) { setError('New passwords do not match.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/auth/password-reset/confirm', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken, otp, newPassword })
      });
      const data = await readJson(response);
      setChallengeToken(''); setOtp(''); setNewPassword(''); setConfirmPassword('');
      setNotice(data.message || 'Password updated. Please sign in again.');
      onResetComplete?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password reset failed.');
    } finally { setBusy(false); }
  };

  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
      <div>
        <h3 className="text-sm font-bold text-slate-900">Forgot password</h3>
        <p className="mt-1 text-xs text-slate-500">Verify access to your email with a one-time code. Codes expire after 10 minutes.</p>
      </div>
      {error && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-blue-100 bg-blue-50 p-2 text-xs text-blue-800">{notice}</p>}
      {!challengeToken ? (
        <form onSubmit={requestCode} className="space-y-2">
          <label className="block text-xs font-semibold text-slate-700">Account email
            <input required type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-sm" />
          </label>
          <button disabled={busy} className="min-h-10 w-full rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white disabled:opacity-60">{busy ? 'Sending…' : 'Send reset code'}</button>
        </form>
      ) : (
        <form onSubmit={confirmReset} className="space-y-2">
          <label className="block text-xs font-semibold text-slate-700">6-digit email code
            <input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} value={otp} onChange={e => setOtp(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))} className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-center text-lg tracking-widest" />
          </label>
          <label className="block text-xs font-semibold text-slate-700">New password
            <input required type="password" minLength={12} maxLength={128} autoComplete="new-password" value={newPassword} onChange={e => setNewPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-sm" />
          </label>
          <label className="block text-xs font-semibold text-slate-700">Confirm new password
            <input required type="password" minLength={12} maxLength={128} autoComplete="new-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-sm" />
          </label>
          <button disabled={busy || otp.length !== 6} className="min-h-10 w-full rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white disabled:opacity-60">{busy ? 'Updating…' : 'Verify code & reset password'}</button>
          <button type="button" disabled={busy} onClick={resendCode} className="min-h-10 w-full rounded-lg border border-blue-200 px-3 text-sm font-semibold text-blue-700 disabled:opacity-60">Resend code</button>
          <button type="button" disabled={busy} onClick={() => { setChallengeToken(''); setOtp(''); setNotice(''); setError(''); }} className="w-full py-1 text-xs text-slate-500">Use a different email</button>
        </form>
      )}
      <button type="button" onClick={onBack} className="w-full py-1 text-xs font-semibold text-slate-600 hover:text-blue-700">Back to sign in</button>
    </section>
  );
};
