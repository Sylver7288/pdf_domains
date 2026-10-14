import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { useConfig } from '../../context/AppContext.jsx';
import { Alert, Field, PasswordInput } from '../../components/ui.jsx';
import { useTitle } from '../../components/layouts.jsx';

function checkPassword(pw) {
  return [
    { ok: pw.length >= 8, label: 'At least 8 characters' },
    { ok: /[A-Za-z]/.test(pw), label: 'A letter' },
    { ok: /[0-9]/.test(pw), label: 'A number' },
  ];
}

export function Login() {
  useTitle('Sign in');
  const { login } = useAuth();
  const { config } = useConfig();
  const navigate = useNavigate();
  const location = useLocation();
  const from = location.state?.from || '/dashboard';
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(form.email.trim(), form.password);
      navigate(from, { replace: true });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <div className="card auth-card">
        <h1>Welcome back</h1>
        <p className="sub">Sign in to your PDF Genius AI account.</p>
        {location.state?.expired && <div className="mb-2"><Alert kind="warning">Your session has ended. Please sign in again.</Alert></div>}
        {location.state?.from && !location.state?.expired && <div className="mb-2"><Alert kind="info">Please sign in to continue.</Alert></div>}
        <form className="stack stack-md" onSubmit={submit} noValidate>
          {error && <div className="form-error" role="alert">{error}</div>}
          <Field label="Email" htmlFor="email">
            <input id="email" className="input" type="email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="you@example.com" />
          </Field>
          <Field label="Password" htmlFor="password">
            <PasswordInput id="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <Link to="/forgot-password" className="small" style={{ alignSelf: 'flex-end' }}>Forgot password?</Link>
          </Field>
          <button className="btn btn-primary btn-lg btn-block" disabled={busy || !form.email || !form.password}>
            {busy && <span className="spinner" />} Sign in
          </button>
        </form>
        <p className="auth-foot">
          New here? <Link to="/register" state={location.state}>Create a free account</Link>
        </p>
      </div>
    </div>
  );
}

export function Register() {
  useTitle('Create account');
  const { register } = useAuth();
  const { config } = useConfig();
  const navigate = useNavigate();
  const location = useLocation();
  const [form, setForm] = useState({ name: '', email: '', password: '', agree: false });
  const [error, setError] = useState(null);
  const [fields, setFields] = useState({});
  const [busy, setBusy] = useState(false);
  const rules = checkPassword(form.password);
  const valid = form.name.trim().length >= 2 && /\S+@\S+\.\S+/.test(form.email) && rules.every((r) => r.ok) && form.agree;

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setFields({});
    setBusy(true);
    try {
      await register(form.name.trim(), form.email.trim(), form.password);
      navigate(location.state?.from || '/dashboard', { replace: true });
    } catch (err) {
      setError(err.message);
      setFields(err.fields || {});
      setBusy(false);
    }
  };

  if (config && !config.registrationOpen) {
    return (
      <div className="auth-wrap">
        <div className="card auth-card">
          <h1>Registration is closed</h1>
          <p className="sub">New accounts are not being accepted right now. Please check back later.</p>
          <Link to="/login" className="btn btn-primary btn-block">Sign in instead</Link>
        </div>
      </div>
    );
  }

  const free = config?.plans?.free?.limits;
  return (
    <div className="auth-wrap">
      <div className="card auth-card">
        <h1>Create your account</h1>
        <p className="sub">
          {free ? `Free forever: ${free.pdfOps} PDF operations and ${free.aiQueries} AI queries.` : 'Start with a free account.'}
        </p>
        <form className="stack stack-md" onSubmit={submit} noValidate>
          {error && <div className="form-error" role="alert">{error}</div>}
          <Field label="Full name" htmlFor="name" error={fields.name}>
            <input id="name" className="input" autoComplete="name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Your name" maxLength={80} />
          </Field>
          <Field label="Email" htmlFor="email" error={fields.email}>
            <input id="email" className="input" type="email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="you@example.com" />
          </Field>
          <Field label="Password" htmlFor="password" error={fields.password}>
            <PasswordInput id="password" autoComplete="new-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <ul className="pw-rules" aria-label="Password requirements">
              {rules.map((r) => (
                <li key={r.label} className={r.ok ? 'ok' : ''}>{r.ok ? '✓' : '•'} {r.label}</li>
              ))}
            </ul>
          </Field>
          <label className="checkbox">
            <input type="checkbox" checked={form.agree} onChange={(e) => setForm({ ...form, agree: e.target.checked })} />
            <span>I agree to the <Link to="/terms" target="_blank">Terms</Link> and <Link to="/privacy" target="_blank">Privacy Policy</Link>.</span>
          </label>
          <button className="btn btn-primary btn-lg btn-block" disabled={busy || !valid}>
            {busy && <span className="spinner" />} Create account
          </button>
        </form>
        <p className="auth-foot">
          Already have an account? <Link to="/login" state={location.state}>Sign in</Link>
        </p>
      </div>
    </div>
  );
}
