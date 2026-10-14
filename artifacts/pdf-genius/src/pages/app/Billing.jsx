import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Crown, Lock, PartyPopper, Receipt, ShieldCheck } from 'lucide-react';
import { get, post } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useConfig, useToast } from '../../context/AppContext.jsx';
import { formatDate, formatDateTime, formatInr } from '../../lib/format.js';
import { Alert, Empty, PageHead, PageLoader } from '../../components/ui.jsx';
import { ComparisonTable, PriceTag } from '../../components/Pricing.jsx';
import { useTitle } from '../../components/layouts.jsx';
import { useNeedsVerification } from '../../components/VerifyBanner.jsx';

function loadCheckout() {
  return new Promise((resolve, reject) => {
    if (window.Razorpay) return resolve();
    const existing = document.querySelector('script[data-razorpay]');
    if (existing) {
      existing.addEventListener('load', resolve);
      existing.addEventListener('error', () => reject(new Error('load')));
      return undefined;
    }
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.async = true;
    s.dataset.razorpay = '1';
    s.onload = resolve;
    s.onerror = () => reject(new Error('load'));
    document.body.appendChild(s);
    return undefined;
  });
}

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
  const [payments, setPayments] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(null); // paid at Razorpay but verification call failed
  const [justUpgraded, setJustUpgraded] = useState(false);
  const busyRef = useRef(false);

  const isPro = user.plan === 'pro';
  const price = config?.pro?.priceInr ?? 109;
  const paymentsOn = config?.features?.payments;
  const needsVerify = useNeedsVerification();

  const loadPayments = useCallback(async () => {
    try {
      setPayments((await get('/billing/payments')).items);
    } catch {
      setPayments([]);
    }
  }, []);
  useEffect(() => { loadPayments(); }, [loadPayments]);

  const verify = useCallback(async (response) => {
    try {
      const res = await post('/billing/verify', {
        razorpay_order_id: response.razorpay_order_id,
        razorpay_payment_id: response.razorpay_payment_id,
        razorpay_signature: response.razorpay_signature,
      });
      applySession(res);
      setJustUpgraded(true);
      setPending(null);
      toast.success('Payment verified. Pro is now active on your account!');
      loadPayments();
    } catch (e) {
      // The money may have moved even though verification failed, so never ask the user to pay twice.
      setPending({ paymentId: response.razorpay_payment_id, message: e.message });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [applySession, loadPayments, toast]);

  const pay = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const { order } = await post('/billing/order');
      try {
        await loadCheckout();
      } catch {
        throw new Error('The payment window could not be loaded. Check your connection or disable any ad blocker, then try again.');
      }
      const checkout = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: order.name,
        description: order.description,
        order_id: order.orderId,
        prefill: order.prefill,
        theme: { color: '#4f46e5' },
        handler: verify,
        modal: {
          ondismiss: () => {
            busyRef.current = false;
            setBusy(false);
          },
        },
      });
      checkout.on('payment.failed', (r) => {
        setError(r?.error?.description || 'The payment did not go through. You have not been charged.');
        busyRef.current = false;
        setBusy(false);
      });
      checkout.open();
    } catch (e) {
      setError(e.message);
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
            {isPro ? `Pro unlocked on ${formatDate(user.planActivatedAt)}. One-time payment, no renewals.` : `You are on the Free plan. Upgrade once for ${formatInr(price * 100)} and keep Pro for good.`}
          </p>
          {isPro && <Link to="/dashboard" className="btn btn-secondary">Go to dashboard</Link>}
        </div>

        {!isPro && (
          <div className="card card-pad upgrade-card stack stack-md">
            <span className="pill-pro" style={{ alignSelf: 'flex-start' }}><Crown size={10} /> Pro</span>
            <div>
              <PriceTag amountInr={price} compareInr={config?.plans?.pro?.comparePriceInr} note={config?.plans?.pro?.priceNote ?? 'one-time payment'} />
              <p className="muted small mt-1">Pay with UPI, card or net banking through Razorpay.</p>
            </div>
            <ul className="plan-features compact">
              {(config?.plans?.pro?.features || []).slice(0, 6).map((f) => <li key={f}><Check size={16} /> <span>{f}</span></li>)}
            </ul>
            {error && <Alert kind="danger">{error}</Alert>}
            {config && !paymentsOn && (
              <Alert kind="warning">Online payments are not enabled on this server yet, so checkout is unavailable. Please contact support.</Alert>
            )}
            {needsVerify && <Alert kind="warning">Confirm your email address before upgrading. Use the banner at the top of the page to resend the link.</Alert>}
            <button type="button" className="btn btn-primary btn-lg btn-block" onClick={pay} disabled={busy || !paymentsOn || needsVerify}>
              {busy ? <span className="spinner" /> : <Lock size={17} />} {busy ? 'Opening secure checkout...' : `Pay ${formatInr(price * 100)} and unlock Pro`}
            </button>
            <p className="help center"><ShieldCheck size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> Pro is unlocked only after your payment is verified on our server.</p>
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
                    <td data-label="Description">Pro plan (one-time)</td>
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
