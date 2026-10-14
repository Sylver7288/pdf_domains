import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { CheckCircle2, MailCheck, XCircle } from 'lucide-react';
import { post } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useConfig } from '../../context/AppContext.jsx';
import { Alert, Field, PasswordInput, Spinner } from '../../components/ui.jsx';
import { useTitle } from '../../components/layouts.jsx';

// Reads the one-time token from the address bar once, then removes it from the visible URL so it does
// not linger in the browser history, screenshots or shared links.
function useUrlToken() {
  const location = useLocation();
  const [token] = useState(() => new URLSearchParams(location.search).get('token') || '');
  useEffect(() => {
    if (token) window.history.replaceState(null, '', location.pathname);
  }, [token, location.pathname]);
  return token;
}

function passwordRules(pw) {
  return [
    { ok: pw.length >= 8, label: 'At least 8 characters' },
    { ok: /[A-Za-z]/.test(pw), label: 'A letter' },
    { ok: /[0-9]/.test(pw), label: 'A number' },
  ];
}

export function ForgotPassword() {
  useTitle('Forgot password');
  const { config } = useConfig();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/auth/forgot-password', { email: email.trim() });
      setSent(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (config && !config.features.email) {
    return (
      <div className="auth-wrap">
        <div className="card auth-card">
          <h1>Password reset</h1>
          <p className="sub">Resetting a password by email is not set up on this site yet.</p>
          <Alert kind="info">Please contact <a href={`mailto:${config.supportEmail}`}>{config.supportEmail}</a> and we will help you get back in.</Alert>
          <p className="auth-foot"><Link to="/login">Back to sign in</Link></p>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-wrap">
      <div className="card auth-card">
        {sent ? (
          <div className="center">
            <MailCheck size={40} style={{ margin: '0 auto 12px', color: 'var(--brand-ink)' }} />
            <h1>Check your email</h1>
            <p className="sub">If an account exists for <strong>{email.trim()}</strong>, we have sent a link to reset the password. It works once and expires in 1 hour.</p>
            <p className="help">Nothing arrived? Check your spam folder, or try again in a minute.</p>
            <p className="auth-foot"><Link to="/login">Back to sign in</Link></p>
          </div>
        ) : (
          <>
            <h1>Forgot your password?</h1>
            <p className="sub">Enter your email address and we will send you a link to choose a new one.</p>
            <form className="stack stack-md" onSubmit={submit} noValidate>
              {error && <div className="form-error" role="alert">{error}</div>}
              <Field label="Email" htmlFor="fp-email">
                <input id="fp-email" className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
              </Field>
              <button className="btn btn-primary btn-lg btn-block" disabled={busy || !/\S+@\S+\.\S+/.test(email)}>
                {busy && <span className="spinner" />} Send reset link
              </button>
            </form>
            <p className="auth-foot">Remembered it? <Link to="/login">Sign in</Link></p>
          </>
        )}
      </div>
    </div>
  );
}

export function ResetPassword() {
  useTitle('Choose a new password');
  const token = useUrlToken();
  const { refresh } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [expired, setExpired] = useState(false);
  const [checking, setChecking] = useState(Boolean(token));
  const [done, setDone] = useState(false);
  const rules = passwordRules(password);

  // Find out straight away whether the link still works, instead of after a new password is typed.
  useEffect(() => {
    if (!token) return undefined;
    let live = true;
    post('/auth/check-reset-token', { token })
      .then((r) => live && !r.valid && setExpired(true))
      .catch(() => {})
      .finally(() => live && setChecking(false));
    return () => {
      live = false;
    };
  }, [token]);
  const valid = rules.every((r) => r.ok) && password === confirm;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/auth/reset-password', { token, password });
      setDone(true);
      await refresh(); // every session was signed out, so the app should notice
    } catch (err) {
      if (err.code === 'INVALID_TOKEN') setExpired(true);
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (checking) {
    return (
      <div className="auth-wrap">
        <div className="card auth-card center"><Spinner large /><p className="sub" style={{ marginTop: 16 }}>Checking your link...</p></div>
      </div>
    );
  }

  if (!token || expired) {
    return (
      <div className="auth-wrap">
        <div className="card auth-card center">
          <XCircle size={40} style={{ margin: '0 auto 12px', color: 'var(--danger)' }} />
          <h1>This link will not work</h1>
          <p className="sub">{expired ? 'The reset link is invalid, has already been used, or has expired.' : 'The reset link is incomplete. Please use the full link from your email.'}</p>
          <Link to="/forgot-password" className="btn btn-primary btn-block">Get a new link</Link>
          <p className="auth-foot"><Link to="/login">Back to sign in</Link></p>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className="auth-wrap">
        <div className="card auth-card center">
          <CheckCircle2 size={40} style={{ margin: '0 auto 12px', color: 'var(--success)' }} />
          <h1>Password updated</h1>
          <p className="sub">Your password was changed and every device was signed out. Sign in with your new password.</p>
          <Link to="/login" className="btn btn-primary btn-block">Sign in</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-wrap">
      <div className="card auth-card">
        <h1>Choose a new password</h1>
        <p className="sub">Pick something you do not use anywhere else.</p>
        <form className="stack stack-md" onSubmit={submit} noValidate>
          {error && <div className="form-error" role="alert">{error}</div>}
          <Field label="New password" htmlFor="rp-pass">
            <PasswordInput id="rp-pass" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            <ul className="pw-rules" aria-label="Password requirements">
              {rules.map((r) => <li key={r.label} className={r.ok ? 'ok' : ''}>{r.ok ? '✓' : '•'} {r.label}</li>)}
            </ul>
          </Field>
          <Field label="Confirm new password" htmlFor="rp-confirm" error={confirm && confirm !== password ? 'The passwords do not match.' : null}>
            <PasswordInput id="rp-confirm" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </Field>
          <button className="btn btn-primary btn-lg btn-block" disabled={busy || !valid}>
            {busy && <span className="spinner" />} Update password
          </button>
        </form>
      </div>
    </div>
  );
}

export function VerifyEmail() {
  useTitle('Confirm your email');
  const token = useUrlToken();
  const { user, refresh } = useAuth();
  const [state, setState] = useState(token ? 'working' : 'invalid');
  const started = useRef(false);

  useEffect(() => {
    // The token can be spent only once. A ref stops React's development double render from using it twice.
    if (!token || started.current) return;
    started.current = true;
    post('/auth/verify-email', { token })
      .then(async () => {
        setState('ok');
        await refresh();
      })
      .catch(() => setState('invalid'));
  }, [token, refresh]);

  return (
    <div className="auth-wrap">
      <div className="card auth-card center">
        {state === 'working' && (
          <>
            <Spinner large />
            <h1 style={{ marginTop: 16 }}>Confirming your email...</h1>
          </>
        )}
        {state === 'ok' && (
          <>
            <CheckCircle2 size={44} style={{ margin: '0 auto 12px', color: 'var(--success)' }} />
            <h1>Email confirmed</h1>
            <p className="sub">Thank you. Your email address is now confirmed and your account is fully unlocked.</p>
            <Link to={user ? '/dashboard' : '/login'} className="btn btn-primary btn-block">{user ? 'Go to dashboard' : 'Sign in'}</Link>
          </>
        )}
        {state === 'invalid' && (
          <>
            <XCircle size={44} style={{ margin: '0 auto 12px', color: 'var(--danger)' }} />
            <h1>This link will not work</h1>
            <p className="sub">It may have expired or already been used. Sign in and use the banner at the top of the page to get a new confirmation email.</p>
            <Link to={user ? '/dashboard' : '/login'} className="btn btn-primary btn-block">{user ? 'Go to dashboard' : 'Sign in'}</Link>
          </>
        )}
      </div>
    </div>
  );
}
