import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  CircleAlert,
  Coins,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  Key,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { get, post, put } from '../../lib/api.js';
import { useConfig, useToast } from '../../context/AppContext.jsx';
import { Alert, Field, PageHead, PageLoader } from '../../components/ui.jsx';
import { useTitle } from '../../components/layouts.jsx';
import { PricingCards } from '../../components/Pricing.jsx';

const NUMBERS = [
  ['freePdfOps', 'Free plan: PDF operations', 'Total allowed per free user.'],
  ['freeAiQueries', 'Free plan: AI queries', 'Total allowed per free user.'],
  ['proAiDailyLimit', 'Pro fair-use: AI queries per day', '0 means unlimited.'],
  ['freeMaxFileMb', 'Free plan: max file size (MB)', ''],
  ['proMaxFileMb', 'Pro plan: max file size (MB)', ''],
  ['retentionDays', 'Keep output files for (days)', 'Files are deleted automatically after this.'],
  ['freeMaxDomains', 'Free plan: domains monitored', 'How many domains a free user can watch. 0 hides the feature from the plan list.'],
  ['proMaxDomains', 'Pro plan: domains monitored', 'Administrators are never limited.'],
];

function Toggle({ id, checked, onChange, label, help }) {
  return (
    <label className="checkbox" htmlFor={id}>
      <input id={id} type="checkbox" checked={Boolean(checked)} onChange={(e) => onChange(e.target.checked)} />
      <span><strong>{label}</strong><br /><span className="help">{help}</span></span>
    </label>
  );
}

function SecretField({ id, label, value = '', configured = false, source = null, onChange, onClear, placeholder, help, icon }) {
  const [visible, setVisible] = useState(false);
  const isPendingClear = value === '__CLEAR__';
  const displayVal = isPendingClear ? '' : value === '••••••••' ? '' : value;
  const fromEnvOnly = configured && source === 'env';

  return (
    <div className="field">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
        <label htmlFor={id} className="label" style={{ marginBottom: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
          {icon}
          <span>{label}</span>
        </label>
        {configured && !isPendingClear && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span className="badge badge-success" style={{ padding: '2px 8px', fontSize: '0.75rem' }}>
              <CheckCircle2 size={12} /> {fromEnvOnly ? 'Configured (.env)' : 'Configured'}
            </span>
            {!fromEnvOnly && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ padding: '1px 6px', fontSize: '0.75rem', height: 'auto', color: 'var(--danger, #dc2626)' }}
                onClick={onClear}
                title="Clear saved key"
              >
                Clear
              </button>
            )}
          </span>
        )}
        {isPendingClear && (
          <span className="badge badge-warning" style={{ padding: '2px 8px', fontSize: '0.75rem' }}>
            Will clear on save
          </span>
        )}
      </div>
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
        <input
          id={id}
          className="input"
          type={visible ? 'text' : 'password'}
          value={displayVal}
          onChange={(e) => onChange(e.target.value)}
          placeholder={
            isPendingClear
              ? 'Key will be cleared when you click Save settings'
              : configured
              ? '•••••••••••••••• (Saved — leave empty to keep unchanged)'
              : placeholder
          }
          style={{ paddingRight: 40 }}
          autoComplete="new-password"
        />
        <button
          type="button"
          tabIndex={-1}
          onClick={() => setVisible(!visible)}
          style={{
            position: 'absolute',
            right: 10,
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            padding: 4,
            color: 'var(--muted, #6b7280)',
            display: 'flex',
            alignItems: 'center',
          }}
          title={visible ? 'Hide secret' : 'Show secret'}
        >
          {visible ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
      {help && <p className="help">{help}</p>}
    </div>
  );
}

function CopyUrlBox({ label, url, description }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div style={{ background: 'var(--bg-muted, rgba(0,0,0,0.02))', border: '1px solid var(--border, rgba(0,0,0,0.08))', borderRadius: 8, padding: '10px 14px', marginTop: 10 }}>
      <div style={{ fontSize: '0.825rem', fontWeight: 600, marginBottom: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span>{label}</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={copy} style={{ padding: '2px 8px', height: 'auto', display: 'flex', alignItems: 'center', gap: 4, fontSize: '0.75rem' }}>
          {copied ? <><Check size={12} style={{ color: '#16a34a' }} /> Copied!</> : <><Copy size={12} /> Copy URL</>}
        </button>
      </div>
      <code style={{ fontSize: '0.8rem', wordBreak: 'break-all', display: 'block', color: 'var(--primary, #6366f1)', background: 'transparent' }}>{url}</code>
      {description && <p className="muted small" style={{ marginTop: 6, marginBottom: 0 }}>{description}</p>}
    </div>
  );
}

// One plan's feature lines: the automatic list built from the limits, or the admin's own wording.
function FeatureEditor({ id, value, auto, onChange }) {
  const custom = value.length > 0;
  return (
    <div className="stack stack-sm">
      <Toggle
        id={id + '-custom'}
        checked={custom}
        onChange={(on) => onChange(on ? (auto.length ? [...auto] : ['']) : [])}
        label="Write my own feature list"
        help={custom ? 'Your list stays as written, even when you change a limit.' : 'Off: the list is built from the limits above and updates when you change one and save.'}
      />
      {custom ? (
        <Field label="Features" htmlFor={id} help="One feature per line, up to 20. Save an empty list to go back to the automatic one.">
          <textarea
            id={id}
            className="textarea"
            rows={Math.max(6, value.length + 1)}
            value={value.join('\n')}
            onChange={(e) => onChange(e.target.value.split('\n'))}
          />
        </Field>
      ) : (
        <ul className="muted small stack stack-sm" style={{ listStyle: 'disc', paddingLeft: 20 }}>
          {auto.map((line) => <li key={line}>{line}</li>)}
        </ul>
      )}
    </div>
  );
}

export default function AdminSettings() {
  useTitle('Platform settings');
  const toast = useToast();
  const { reload } = useConfig();
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [system, setSystem] = useState(null);
  const [secretsConfigured, setSecretsConfigured] = useState({});
  const [secretsSource, setSecretsSource] = useState({});
  const [auto, setAuto] = useState({ free: [], pro: [] });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  useEffect(() => {
    get('/admin/settings').then((r) => {
      setSaved(r.settings);
      setForm(r.settings);
      setSystem(r.system);
      setSecretsConfigured(r.secretsConfigured || {});
      setSecretsSource(r.secretsSource || {});
      setAuto(r.automaticFeatures);
    }).catch(setError);
  }, []);

  if (error) return <div className="page"><Alert kind="danger">{error.message}</Alert></div>;
  if (!form || !system) return <PageLoader />;

  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const setNum = (k) => (e) => setForm({ ...form, [k]: e.target.value === '' ? '' : Number(e.target.value) });
  const setPricePair = (usdKey, inrKey) => (e) => {
    const val = e.target.value === '' ? '' : Number(e.target.value);
    setForm({ ...form, [usdKey]: val, [inrKey]: val });
  };
  const setText = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const clearSecret = (k) => setForm({ ...form, [k]: '__CLEAR__' });

  const lines = (list, fallback) => {
    const kept = list.map((l) => l.trim()).filter(Boolean);
    return kept.length ? kept : fallback;
  };

  const currentPriceInput = form.proPriceUsd ?? form.proPriceInr ?? '';
  const currentCompareInput = form.proComparePriceUsd ?? form.proComparePriceInr ?? '';
  const previewPrice = Number(currentPriceInput) || 0;
  const previewCompare = Number(currentCompareInput) || null;

  // What visitors will see once this form is saved.
  const previewPlans = {
    free: { tagline: form.freeTagline, priceNote: form.freePriceNote, features: lines(form.freeFeatures, auto.free) },
    pro: {
      priceUsd: previewPrice,
      priceInr: previewPrice,
      comparePriceUsd: previewCompare,
      comparePriceInr: previewCompare,
      tagline: form.proTagline,
      priceNote: form.proPriceNote,
      ribbon: form.proRibbon,
      features: lines(form.proFeatures, auto.pro),
    },
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const stripeWebhookUrl = `${origin}/api/billing/stripe/webhook`;
  const cryptoIpnUrl = `${origin}/api/billing/crypto/webhook`;

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await put('/admin/settings', form);
      setSaved(res.settings);
      setForm(res.settings);
      setSystem(res.system);
      setSecretsConfigured(res.secretsConfigured || {});
      setSecretsSource(res.secretsSource || {});
      setAuto(res.automaticFeatures);
      reload();
      toast.success('Settings and gateway configuration saved successfully.');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const cleanup = async () => {
    setCleaning(true);
    try {
      const r = await post('/admin/cleanup');
      toast.success(`Cleanup done: ${r.expiredOutputs} expired file(s) and ${r.tmpRemoved} temporary upload(s) removed.`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setCleaning(false);
    }
  };

  return (
    <div className="page">
      <PageHead
        title="Platform settings"
        subtitle="Plans, limits, payment gateways, and platform behaviour. Changes take effect immediately."
      />

      <form className="stack stack-lg" style={{ maxWidth: 860 }} onSubmit={save}>
        {/* Payment Gateways Card */}
        <div className="card card-pad stack stack-lg">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                <CreditCard size={20} className="primary" />
                Payment Gateways (Stripe & Crypto)
              </h3>
              <div className="row row-wrap" style={{ gap: 8 }}>
                {system.stripeConfigured ? (
                  <span className="badge badge-success"><CheckCircle2 size={13} /> Stripe active</span>
                ) : (
                  <span className="badge badge-danger"><CircleAlert size={13} /> Stripe missing</span>
                )}
                {system.cryptoConfigured ? (
                  <span className="badge badge-success"><CheckCircle2 size={13} /> Crypto active</span>
                ) : (
                  <span className="badge badge-danger"><CircleAlert size={13} /> Crypto missing</span>
                )}
              </div>
            </div>
            <p className="muted small" style={{ marginTop: 6 }}>
              Enter your Stripe and NOWPayments credentials below. Keys saved here are encrypted at rest and allow users to purchase the Pro plan (${previewPrice || 30}/year) using cards, Apple Pay, Google Pay, or cryptocurrencies.
            </p>
          </div>

          {/* Stripe Section */}
          <div className="stack stack-md" style={{ borderTop: '1px solid var(--border, rgba(0,0,0,0.08))', paddingTop: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <CreditCard size={18} style={{ color: '#6366f1' }} />
              <h4 style={{ margin: 0 }}>Stripe (Credit Cards, Apple Pay, Google Pay)</h4>
            </div>

            <div className="grid grid-2">
              <SecretField
                id="s-stripeSecretKey"
                label="Stripe Secret Key"
                value={form.stripeSecretKey}
                configured={Boolean(secretsConfigured.stripeSecretKey)}
                source={secretsSource.stripeSecretKey}
                onChange={(val) => setForm({ ...form, stripeSecretKey: val })}
                onClear={() => clearSecret('stripeSecretKey')}
                placeholder="sk_live_... or sk_test_..."
                help="From Stripe Dashboard -> Developers -> API keys. Required for card checkout sessions."
                icon={<Key size={14} />}
              />

              <Field
                label="Stripe Publishable Key (optional)"
                htmlFor="s-stripePublishableKey"
                help="Optional for hosted Stripe Checkout; stored for future client-side Stripe Elements."
              >
                <input
                  id="s-stripePublishableKey"
                  className="input"
                  value={form.stripePublishableKey || ''}
                  onChange={setText('stripePublishableKey')}
                  placeholder="pk_live_... or pk_test_..."
                />
              </Field>
            </div>

            <SecretField
              id="s-stripeWebhookSecret"
              label="Stripe Webhook Signing Secret"
              value={form.stripeWebhookSecret}
              configured={Boolean(secretsConfigured.stripeWebhookSecret)}
              source={secretsSource.stripeWebhookSecret}
              onChange={(val) => setForm({ ...form, stripeWebhookSecret: val })}
              onClear={() => clearSecret('stripeWebhookSecret')}
              placeholder="whsec_..."
              help="From Stripe Dashboard -> Developers -> Webhooks. Used to securely verify instant subscription activations."
              icon={<Key size={14} />}
            />

            <CopyUrlBox
              label="Stripe Webhook Endpoint URL"
              url={stripeWebhookUrl}
              description="In your Stripe Dashboard, go to Developers -> Webhooks -> Add destination/endpoint. Paste this URL and select the event: checkout.session.completed."
            />
          </div>

          {/* Crypto / NOWPayments Section */}
          <div className="stack stack-md" style={{ borderTop: '1px solid var(--border, rgba(0,0,0,0.08))', paddingTop: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Coins size={18} style={{ color: '#f59e0b' }} />
              <h4 style={{ margin: 0 }}>NOWPayments (Crypto: USDT, BTC, ETH)</h4>
            </div>

            <div className="grid grid-2">
              <SecretField
                id="s-nowpaymentsApiKey"
                label="NOWPayments API Key"
                value={form.nowpaymentsApiKey}
                configured={Boolean(secretsConfigured.nowpaymentsApiKey)}
                source={secretsSource.nowpaymentsApiKey}
                onChange={(val) => setForm({ ...form, nowpaymentsApiKey: val })}
                onClear={() => clearSecret('nowpaymentsApiKey')}
                placeholder="e.g. ABC1234-XYZ5678-..."
                help="From NOWPayments Dashboard -> Settings -> API Keys (or click Integrations on your dashboard)."
                icon={<Key size={14} />}
              />

              <SecretField
                id="s-nowpaymentsIpnSecret"
                label="NOWPayments IPN Secret Key"
                value={form.nowpaymentsIpnSecret}
                configured={Boolean(secretsConfigured.nowpaymentsIpnSecret)}
                source={secretsSource.nowpaymentsIpnSecret}
                onChange={(val) => setForm({ ...form, nowpaymentsIpnSecret: val })}
                onClear={() => clearSecret('nowpaymentsIpnSecret')}
                placeholder="e.g. your_ipn_secret_key"
                help="Required for webhook verification. From NOWPayments Dashboard -> Settings -> Payment settings -> Instant Payment Notifications (IPN)."
                icon={<Key size={14} />}
              />
            </div>

            <Toggle
              id="s-nowpaymentsSandbox"
              checked={Boolean(form.nowpaymentsSandbox)}
              onChange={(v) => setForm({ ...form, nowpaymentsSandbox: v })}
              label="Enable NOWPayments Sandbox mode"
              help="Check this only if you are testing with a NOWPayments sandbox account (api-sandbox.nowpayments.io). Leave unchecked for real crypto payments."
            />

            <CopyUrlBox
              label="NOWPayments IPN Callback URL"
              url={cryptoIpnUrl}
              description="In your NOWPayments Dashboard -> Settings -> Payment settings, paste this into the 'IPN Callback URL' field so transactions are verified and activated automatically."
            />
          </div>
        </div>

        {/* AI Model Card */}
        <div className="card card-pad stack stack-md">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Sparkles size={20} className="primary" />
              AI Assistant (Google Gemini)
            </h3>
            {system.aiConfigured ? (
              <span className="badge badge-success"><CheckCircle2 size={13} /> Gemini active</span>
            ) : (
              <span className="badge badge-danger"><CircleAlert size={13} /> Gemini key missing</span>
            )}
          </div>
          <p className="muted small">
            Powers the AI Summarizer, Key Points extractor, and Chat with PDF features.
          </p>

          <SecretField
            id="s-geminiApiKey"
            label="Google Gemini API Key"
            value={form.geminiApiKey}
            configured={Boolean(secretsConfigured.geminiApiKey)}
            source={secretsSource.geminiApiKey}
            onChange={(val) => setForm({ ...form, geminiApiKey: val })}
            onClear={() => clearSecret('geminiApiKey')}
            placeholder="AIzaSy..."
            help="Get your free or pay-as-you-go key from Google AI Studio (aistudio.google.com). Once saved, all AI features activate immediately."
            icon={<Key size={14} />}
          />

          <Field
            label="Gemini model override"
            htmlFor="s-model"
            help="Leave empty to use the server default (gemini-2.5-flash). Can be set to gemini-2.5-pro or gemini-1.5-flash."
          >
            <input
              id="s-model"
              className="input"
              value={form.geminiModel || ''}
              onChange={(e) => setForm({ ...form, geminiModel: e.target.value })}
              placeholder="gemini-2.5-flash"
            />
          </Field>
        </div>

        {/* Plans and Limits Card */}
        <div className="card card-pad stack stack-md">
          <h3>Plans and limits</h3>
          <div className="grid grid-2">
            {NUMBERS.map(([key, label, help]) => (
              <Field key={key} label={label} htmlFor={'s-' + key} help={help}>
                <input id={'s-' + key} className="input" type="number" min={0} value={form[key]} onChange={setNum(key)} />
              </Field>
            ))}
          </div>
        </div>

        {/* Pricing Page Card */}
        <div className="card card-pad stack stack-lg">
          <div>
            <h3>Pricing page</h3>
            <p className="muted small">The price and wording on the plan cards, shown on the home page, the pricing page and in billing.</p>
          </div>
          <div className="grid grid-2">
            <Field label="Pro price (USD)" htmlFor="s-proPriceUsd" help={`Annual payment in USD ($${previewPrice || 30}/year). Applies to new orders only.`}>
              <input id="s-proPriceUsd" className="input" type="number" min={1} value={currentPriceInput} onChange={setPricePair('proPriceUsd', 'proPriceInr')} />
            </Field>
            <Field label="Was price (USD)" htmlFor="s-proComparePriceUsd" help="Shown crossed out before the price, for a sale. 0 hides it.">
              <input id="s-proComparePriceUsd" className="input" type="number" min={0} value={currentCompareInput} onChange={setPricePair('proComparePriceUsd', 'proComparePriceInr')} />
            </Field>
          </div>

          <div className="stack stack-md">
            <h4>Free plan card</h4>
            <div className="grid grid-2">
              <Field label="Description" htmlFor="s-freeTagline" help="The line under the plan name. Leave empty to hide it.">
                <input id="s-freeTagline" className="input" maxLength={120} value={form.freeTagline} onChange={setText('freeTagline')} />
              </Field>
              <Field label="Text after the price" htmlFor="s-freePriceNote" help="For example: forever">
                <input id="s-freePriceNote" className="input" maxLength={40} value={form.freePriceNote} onChange={setText('freePriceNote')} />
              </Field>
            </div>
            <FeatureEditor id="s-freeFeatures" value={form.freeFeatures} auto={auto.free} onChange={(v) => setForm({ ...form, freeFeatures: v })} />
          </div>

          <div className="stack stack-md">
            <h4>Pro plan card</h4>
            <div className="grid grid-2">
              <Field label="Description" htmlFor="s-proTagline" help="The line under the plan name. Leave empty to hide it.">
                <input id="s-proTagline" className="input" maxLength={120} value={form.proTagline} onChange={setText('proTagline')} />
              </Field>
              <Field label="Text after the price" htmlFor="s-proPriceNote" help="For example: / year">
                <input id="s-proPriceNote" className="input" maxLength={40} value={form.proPriceNote} onChange={setText('proPriceNote')} />
              </Field>
              <Field label="Corner badge" htmlFor="s-proRibbon" help="For example: Best value or Launch offer. Leave empty to hide it.">
                <input id="s-proRibbon" className="input" maxLength={30} value={form.proRibbon} onChange={setText('proRibbon')} />
              </Field>
            </div>
            <FeatureEditor id="s-proFeatures" value={form.proFeatures} auto={auto.pro} onChange={(v) => setForm({ ...form, proFeatures: v })} />
          </div>

          <div className="stack stack-md">
            <h4>Preview</h4>
            <p className="muted small">This is how the cards will look once you save.</p>
            <div className="pricing-preview"><PricingCards plans={previewPlans} preview /></div>
          </div>
        </div>

        {/* Platform Settings Card */}
        <div className="card card-pad stack stack-md">
          <h3>Platform</h3>
          <Toggle id="s-reg" checked={form.registrationOpen} onChange={(v) => setForm({ ...form, registrationOpen: v })} label="Allow new registrations" help="Turn off to stop new accounts being created." />
          <Toggle id="s-maint" checked={form.maintenanceMode} onChange={(v) => setForm({ ...form, maintenanceMode: v })} label="Maintenance mode" help="Pauses PDF processing and AI for everyone except administrators and shows a banner." />
          <Field label="Announcement banner" htmlFor="s-ann" help="Shown at the top of the public site. Leave empty to hide.">
            <input id="s-ann" className="input" maxLength={300} value={form.announcement} onChange={(e) => setForm({ ...form, announcement: e.target.value })} placeholder="For example: Scheduled maintenance on Sunday at 2 AM" />
          </Field>
          <Field label="Support email" htmlFor="s-mail" help="Shown in the footer, terms and privacy pages.">
            <input id="s-mail" className="input" type="email" value={form.supportEmail} onChange={(e) => setForm({ ...form, supportEmail: e.target.value })} />
          </Field>
        </div>

        {/* Submit Actions */}
        <div className="row" style={{ alignItems: 'center', gap: 12 }}>
          <button className="btn btn-primary" disabled={!dirty || busy} style={{ minWidth: 150 }}>
            {busy ? <span className="spinner" /> : <Save size={16} />} Save settings
          </button>
          {dirty && <button type="button" className="btn btn-ghost" onClick={() => setForm(saved)}>Discard changes</button>}
          {dirty && <span className="muted small">You have unsaved changes</span>}
        </div>
      </form>

      {/* Maintenance Tasks */}
      <div className="card card-pad stack stack-md mt-3" style={{ maxWidth: 860 }}>
        <h3>Maintenance tasks</h3>
        <p className="muted small">Expired files and stale temporary uploads are cleaned automatically every hour. You can also run it now.</p>
        <div>
          <button type="button" className="btn btn-secondary" onClick={cleanup} disabled={cleaning}>
            {cleaning ? <span className="spinner" /> : <Trash2 size={16} />} Run cleanup now
          </button>
        </div>
      </div>
    </div>
  );
}
