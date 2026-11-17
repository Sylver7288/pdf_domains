import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, Coins, CreditCard, Crown, Lock, PartyPopper, Receipt, ShieldCheck, Sparkles } from 'lucide-react';
import { get, post } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useConfig, useToast } from '../../context/AppContext.jsx';
import { formatDate, formatDateTime, formatUsd } from '../../lib/format.js';
import { Alert, Empty, PageHead, PageLoader } from '../../components/ui.jsx';
import { ComparisonTable, PriceTag } from '../../components/Pricing.jsx';
import { useTitle } from '../../components/layouts.jsx';
import { useNeedsVerification } from '../../components/VerifyBanner.jsx';

const STATUS = {
  paid: <span className="badge badge-success"><Check /> Paid</span>,
  created: <span className="badge badge-warning">Not completed</span>,
  failed: <span className="badge badge-danger">Failed</span>,
};

export default function Billing() {
  useTitle('Plan and billing');
  const { user, applySession } = useAuth();
  const { config } = useConfig();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [payments, setPayments] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(null);
  const [justUpgraded, setJustUpgraded] = useState(false);
  const busyRef = useRef(false);

  const isPro = user.plan === 'pro';
  const price = config?.pro?.priceUsd ?? config?.pro?.priceInr ?? 30;
  const stripeOn = config?.features?.stripe;
  const cryptoOn = config?.features?.crypto;
  const paymentsOn = config?.features?.payments;
  const isDev = config?.environment === 'development';
  const needsVerify = useNeedsVerification();

  const loadPayments = useCallback(async () => {
    try {
      setPayments((await get('/billing/payments')).items);
    } catch {
      setPayments([]);
    }
  }, []);
  useEffect(() => { loadPayments(); }, [loadPayments]);

  // Check URL query parameters upon returning from Stripe or Crypto gateways
  useEffect(() => {
    const sessionId = searchParams.get('stripe_session_id');
    const stripeSuccess = searchParams.get('stripe_success');
    const cryptoSuccess = searchParams.get('crypto_success');
    const canceled = searchParams.get('stripe_canceled') || searchParams.get('canceled');

    if (canceled) {
      toast.info('Payment was canceled. You were not charged.');
      setSearchParams({}, { replace: true });
    } else if (cryptoSuccess) {
      toast.success('Crypto payment initiated! Pro unlocks automatically upon network confirmation.');
      setSearchParams({}, { replace: true });
      loadPayments();
    } else if (sessionId && stripeSuccess) {
      setBusy(true);
      post('/billing/stripe/verify', { sessionId })
        .then((res) => {
          applySession(res);
          setJustUpgraded(true);
          toast.success('Payment verified! Pro is now active on your account.');
          loadPayments();
        })
        .catch((err) => {
          toast.error(err.message || 'Could not verify Stripe payment.');
        })
        .finally(() => {
          setBusy(false);
          setSearchParams({}, { replace: true });
        });
    }
  }, [searchParams, setSearchParams, applySession, loadPayments, toast]);

  const payWithStripe = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await post('/billing/stripe/session');
      if (res.url) {
        window.location.href = res.url;
      } else {
        throw new Error('Stripe session URL was not returned.');
      }
    } catch (e) {
      setError(e.message);
      busyRef.current = false;
      setBusy(false);
    }
  };

  const payWithCrypto = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await post('/billing/crypto/invoice');
      if (res.invoiceUrl) {
        window.location.href = res.invoiceUrl;
      } else {
        throw new Error('Crypto invoice URL was not returned.');
      }
    } catch (e) {
      setError(e.message);
      busyRef.current = false;
      setBusy(false);
    }
  };

  const devSimulate = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await post('/billing/dev-simulate');
      applySession(res);
      setJustUpgraded(true);
      toast.success('Simulation: Pro successfully unlocked!');
      loadPayments();
    } catch (e) {
      setError(e.message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHead title="Plan and billing" subtitle="See your plan, upgrade to Pro, and review your payments." />

      {justUpgraded && (
        <div className="mb-2">
          <Alert kind="success"><strong>Welcome to Pro!</strong> Unlimited PDF operations and all premium features are now unlocked.</Alert>
        </div>
      )}
      {pending && (
        <div className="mb-2">
          <Alert kind="warning">
            <strong>Your payment was received, but we could not confirm it just yet.</strong> {pending.message} Do not pay again. Pro is normally activated automatically within a minute, and you can refresh this page to check. If it does not appear, contact support with payment id <code>{pending.paymentId}</code>.
          </Alert>
        </div>
      )}

      <div className="billing-grid mb-2">
        <div className="card card-pad stack stack-md">
          <div className="row">
            <h3>Your plan</h3>
            <span className="badge badge-success" style={{ marginLeft: 'auto' }}>Active</span>
          </div>
          <div className="plan-now">
            <span className="plan-name">{isPro ? 'Pro' : 'Free'}</span>
            {isPro && <Crown size={22} style={{ color: '#e5a100' }} />}
          </div>
          <p className="muted small">
            {isPro ? `Pro unlocked on ${formatDate(user.planActivatedAt)}. Yearly plan ($30/year).` : `You are on the Free plan. Upgrade for ${formatUsd(price * 100)}/year and unlock Pro.`}
          </p>
          {isPro && <Link to="/dashboard" className="btn btn-secondary">Go to dashboard</Link>}
        </div>

        {!isPro && (
          <div className="card card-pad upgrade-card stack stack-md">
            <span className="pill-pro" style={{ alignSelf: 'flex-start' }}><Crown size={10} /> Pro</span>
            <div>
              <PriceTag amountInr={price} compareInr={config?.plans?.pro?.comparePriceInr} note={config?.plans?.pro?.priceNote ?? '/ year'} />
              <p className="muted small mt-1">Choose Credit/Debit Card or Cryptocurrency:</p>
            </div>
            <ul className="plan-features compact">
              {(config?.plans?.pro?.features || []).slice(0, 6).map((f) => <li key={f}><Check size={16} /> <span>{f}</span></li>)}
            </ul>
            {error && <Alert kind="danger">{error}</Alert>}
            {needsVerify && <Alert kind="warning">Confirm your email address before upgrading. Use the banner at the top of the page to resend the link.</Alert>}
            
            <div className="stack stack-sm">
              <button
                type="button"
                className="btn btn-primary btn-lg btn-block"
                onClick={payWithStripe}
                disabled={busy || (!stripeOn && !isDev) || needsVerify}
              >
                {busy ? <span className="spinner" /> : <CreditCard size={18} />} Pay ${price} with Card / Apple Pay (Stripe)
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-lg btn-block"
                onClick={payWithCrypto}
                disabled={busy || (!cryptoOn && !isDev) || needsVerify}
              >
                {busy ? <span className="spinner" /> : <Coins size={18} />} Pay ${price} with Crypto (USDT, BTC, ETH)
              </button>

              {isDev && !stripeOn && !cryptoOn && (
                <div style={{ background: 'var(--surface-2)', padding: '12px', borderRadius: '10px', textAlign: 'center' }}>
                  <p className="small muted mb-1">Gateway keys not set in <code>.env</code> yet. You can simulate the upgrade below:</p>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={devSimulate} disabled={busy}>
                    <Sparkles size={14} /> Simulate Pro Upgrade (Dev Mode)
                  </button>
                </div>
              )}
            </div>
            <p className="help center"><ShieldCheck size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> Pro is unlocked immediately after payment is verified.</p>
          </div>
        )}
        {isPro && (
          <div className="card card-pad stack stack-md">
            <h3><PartyPopper size={18} style={{ display: 'inline', verticalAlign: '-3px' }} /> Thank you!</h3>
            <p className="muted">Your support keeps PDF Genius AI running. Everything in Pro is unlocked, including maximum compression, owner passwords, tiled watermarks and longer AI documents.</p>
          </div>
        )}
      </div>

      <div className="card mb-2">
        <div className="card-head"><Receipt size={18} /><h3>Payment history</h3></div>
        {payments === null ? <PageLoader label="" /> : payments.length === 0 ? (
          <Empty icon={Receipt} title="No payments yet">Your receipts will appear here after you upgrade.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table stack-mobile">
              <thead><tr><th>Date</th><th>Description</th><th>Order</th><th>Payment id</th><th className="num">Amount</th><th>Status</th></tr></thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td data-label="Date" className="nowrap">{formatDateTime(p.paidAt || p.createdAt)}</td>
                    <td data-label="Description">Pro plan (yearly)</td>
                    <td data-label="Order"><code className="small">{p.orderId}</code></td>
                    <td data-label="Payment id"><code className="small">{p.paymentId || '-'}</code></td>
                    <td data-label="Amount" className="num">{formatInr(p.amount)}</td>
                    <td data-label="Status">{STATUS[p.status]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <h2 style={{ fontSize: '1.15rem' }} className="mb-2">What each plan includes</h2>
      <ComparisonTable />
    </div>
  );
}
