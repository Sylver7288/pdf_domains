import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { TriangleAlert } from 'lucide-react';
import { del, patch, post } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useConfig, useToast } from '../../context/AppContext.jsx';
import { formatDate, formatDateTime, initials } from '../../lib/format.js';
import { Alert, Field, Modal, PageHead, PasswordInput, PlanBadge } from '../../components/ui.jsx';
import { useTitle } from '../../components/layouts.jsx';
import { useResendVerification } from '../../components/VerifyBanner.jsx';

function ProfileForm() {
  const { user, refresh } = useAuth();
  const { config } = useConfig();
  const { busy: resending, resend } = useResendVerification();
  const toast = useToast();
  const [name, setName] = useState(user.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const changed = name.trim() !== user.name && name.trim().length >= 2;

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await patch('/me/profile', { name: name.trim() });
      await refresh();
      toast.success('Profile updated.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card card-pad stack stack-md" onSubmit={save}>
      <h3>Account details</h3>
      <div className="row" style={{ gap: 16 }}>
        <span className="avatar" style={{ width: 56, height: 56, fontSize: '1.2rem' }} aria-hidden="true">{initials(user.email, user.name)}</span>
        <div>
          <div className="row"><strong>{user.name}</strong> <PlanBadge plan={user.plan} /> {user.role === 'admin' && <span className="badge badge-info">Admin</span>}</div>
          <div className="small muted">Member since {formatDate(user.createdAt)} | last sign-in {formatDateTime(user.lastLoginAt)}</div>
        </div>
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}
      <Field label="Full name" htmlFor="p-name">
        <input id="p-name" className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="name" />
      </Field>
      <Field label="Email" htmlFor="p-email" help="Your email is your sign-in name and cannot be changed here.">
        <input id="p-email" className="input" value={user.email} disabled readOnly />
      </Field>
      {config?.features?.email && (
        <div className="row row-wrap">
          {user.emailVerified
            ? <span className="badge badge-success">Email confirmed</span>
            : (
              <>
                <span className="badge badge-warning">Email not confirmed</span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={resend} disabled={resending}>{resending && <span className="spinner" />} Resend confirmation email</button>
              </>
            )}
        </div>
      )}
      <div><button className="btn btn-primary" disabled={!changed || busy}>{busy && <span className="spinner" />} Save changes</button></div>
    </form>
  );
}

function PasswordForm() {
  const toast = useToast();
  const [form, setForm] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const ok = form.current && form.next.length >= 8 && /[A-Za-z]/.test(form.next) && /[0-9]/.test(form.next) && form.next === form.confirm;

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/me/password', { currentPassword: form.current, newPassword: form.next });
      setForm({ current: '', next: '', confirm: '' });
      toast.success('Password changed. Your other devices were signed out.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card card-pad stack stack-md" onSubmit={save}>
      <h3>Change password</h3>
      {error && <div className="form-error" role="alert">{error}</div>}
      <Field label="Current password" htmlFor="pw-cur"><PasswordInput id="pw-cur" value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} autoComplete="current-password" /></Field>
      <Field label="New password" htmlFor="pw-new" help="At least 8 characters with a letter and a number."><PasswordInput id="pw-new" value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} autoComplete="new-password" /></Field>
      <Field label="Confirm new password" htmlFor="pw-conf" error={form.confirm && form.next !== form.confirm ? 'The passwords do not match.' : null}>
        <PasswordInput id="pw-conf" value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} autoComplete="new-password" />
      </Field>
      <div><button className="btn btn-primary" disabled={!ok || busy}>{busy && <span className="spinner" />} Update password</button></div>
    </form>
  );
}

function DangerZone() {
  const { applySession } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const remove = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await del('/me/account', { password });
      applySession(null);
      toast.success('Your account and data were deleted.');
      navigate('/');
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="card card-pad stack stack-md danger-zone">
      <h3 className="row"><TriangleAlert size={18} /> Delete account</h3>
      <p className="muted small">Permanently deletes your account, stored files, documents, monitored domains and history. Completed payment records are anonymised for accounting. This cannot be undone and Pro access is not transferable.</p>
      <div><button type="button" className="btn btn-danger-ghost" onClick={() => setOpen(true)}>Delete my account</button></div>
      <Modal open={open} title="Delete your account?" onClose={() => !busy && setOpen(false)}>
        <form className="stack stack-md" onSubmit={remove}>
          <Alert kind="danger">Everything in your account will be removed immediately.</Alert>
          {error && <div className="form-error" role="alert">{error}</div>}
          <Field label="Enter your password to confirm" htmlFor="del-pw"><PasswordInput id="del-pw" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></Field>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
            <button className="btn btn-danger" disabled={!password || busy}>{busy && <span className="spinner" />} Delete forever</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export default function Profile() {
  useTitle('Profile');
  return (
    <div className="page">
      <PageHead title="Profile" subtitle="Manage your account details and security." />
      <div className="stack stack-lg" style={{ maxWidth: 680 }}>
        <ProfileForm />
        <PasswordForm />
        <DangerZone />
      </div>
    </div>
  );
}
