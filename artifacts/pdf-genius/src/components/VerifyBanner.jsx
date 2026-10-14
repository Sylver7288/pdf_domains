import { useCallback, useEffect, useState } from 'react';
import { MailWarning } from 'lucide-react';
import { post } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useConfig, useToast } from '../context/AppContext.jsx';

// True when the server will refuse processing until the email address is confirmed.
export function useNeedsVerification() {
  const { user } = useAuth();
  const { config } = useConfig();
  return Boolean(user && config?.features?.emailVerificationRequired && !user.emailVerified && user.role !== 'admin');
}

export function useResendVerification() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const resend = useCallback(async () => {
    setBusy(true);
    try {
      const res = await post('/auth/resend-verification');
      toast.success(res.already ? 'Your email is already confirmed.' : 'Confirmation email sent. Check your inbox and spam folder.');
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return { busy, resend };
}

export function VerifyBanner() {
  const { user, refresh } = useAuth();
  const { config } = useConfig();
  const { busy, resend } = useResendVerification();
  const show = Boolean(user && !user.emailVerified && config?.features?.email);
  const required = Boolean(config?.features?.emailVerificationRequired) && user?.role !== 'admin';

  // The link in the email often opens in another tab, so check again when this tab is shown.
  useEffect(() => {
    if (!show) return undefined;
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [show, refresh]);

  if (!show) return null;
  return (
    <div className="verify-banner" role="status">
      <MailWarning size={18} />
      <span style={{ flex: '1 1 320px' }}>
        {required ? 'Confirm your email to start processing files. ' : 'Please confirm your email address. '}
        We sent a link to <strong>{user.email}</strong>.
      </span>
      <div className="row">
        <button type="button" className="btn btn-secondary btn-sm" onClick={resend} disabled={busy}>
          {busy && <span className="spinner" />} Resend email
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={refresh}>I have confirmed it</button>
      </div>
    </div>
  );
}
