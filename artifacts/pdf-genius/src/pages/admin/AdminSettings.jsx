import { useEffect, useState } from 'react';
import { CheckCircle2, CircleAlert, Save, Trash2 } from 'lucide-react';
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
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span><strong>{label}</strong><br /><span className="help">{help}</span></span>
    </label>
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
  const [auto, setAuto] = useState({ free: [], pro: [] });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  useEffect(() => {
    get('/admin/settings').then((r) => { setSaved(r.settings); setForm(r.settings); setSystem(r.system); setAuto(r.automaticFeatures); }).catch(setError);
  }, []);

  if (error) return <div className="page"><Alert kind="danger">{error.message}</Alert></div>;
  if (!form) return <PageLoader />;

  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const setNum = (k) => (e) => setForm({ ...form, [k]: e.target.value === '' ? '' : Number(e.target.value) });
  const setText = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const lines = (list, fallback) => {
    const kept = list.map((l) => l.trim()).filter(Boolean);
    return kept.length ? kept : fallback;
  };
  // What visitors will see once this form is saved.
  const previewPlans = {
    free: { tagline: form.freeTagline, priceNote: form.freePriceNote, features: lines(form.freeFeatures, auto.free) },
    pro: {
      priceInr: Number(form.proPriceInr) || 0,
      comparePriceInr: Number(form.proComparePriceInr) || null,
      tagline: form.proTagline,
      priceNote: form.proPriceNote,
      ribbon: form.proRibbon,
      features: lines(form.proFeatures, auto.pro),
    },
  };

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await put('/admin/settings', form);
      setSaved(res.settings);
      setForm(res.settings);
      setAuto(res.automaticFeatures);
      reload();
      toast.success('Settings saved.');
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
      <PageHead title="Platform settings" subtitle="Plans, limits and platform behaviour. Changes take effect immediately." />
      <form className="stack stack-lg" style={{ maxWidth: 820 }} onSubmit={save}>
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

        <div className="card card-pad stack stack-lg">
          <div>
            <h3>Pricing page</h3>
            <p className="muted small">The price and wording on the plan cards, shown on the home page, the pricing page and in billing.</p>
          </div>
          <div className="grid grid-2">
            <Field label="Pro price (INR)" htmlFor="s-proPriceInr" help="One-time payment in rupees. Applies to new orders only.">
              <input id="s-proPriceInr" className="input" type="number" min={1} value={form.proPriceInr} onChange={setNum('proPriceInr')} />
            </Field>
            <Field label="Was price (INR)" htmlFor="s-proComparePriceInr" help="Shown crossed out before the price, for a sale. 0 hides it.">
              <input id="s-proComparePriceInr" className="input" type="number" min={0} value={form.proComparePriceInr} onChange={setNum('proComparePriceInr')} />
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
              <Field label="Text after the price" htmlFor="s-proPriceNote" help="For example: one-time payment">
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

        <div className="card card-pad stack stack-md">
          <h3>AI model</h3>
          <Field label="Gemini model override" htmlFor="s-model" help="Leave empty to use the server default from GEMINI_MODEL. The API key itself is never editable or visible here.">
            <input id="s-model" className="input" value={form.geminiModel} onChange={(e) => setForm({ ...form, geminiModel: e.target.value })} placeholder="Server default" />
          </Field>
          <div className="row row-wrap">
            {system.aiConfigured ? <span className="badge badge-success"><CheckCircle2 /> Gemini API key is set</span> : <span className="badge badge-danger"><CircleAlert /> Gemini API key is missing</span>}
            {system.paymentsConfigured ? <span className="badge badge-success"><CheckCircle2 /> Razorpay keys are set</span> : <span className="badge badge-danger"><CircleAlert /> Razorpay keys are missing</span>}
          </div>
        </div>

        <div className="row">
          <button className="btn btn-primary" disabled={!dirty || busy}>{busy ? <span className="spinner" /> : <Save size={16} />} Save settings</button>
          {dirty && <button type="button" className="btn btn-ghost" onClick={() => setForm(saved)}>Discard changes</button>}
        </div>
      </form>

      <div className="card card-pad stack stack-md mt-3" style={{ maxWidth: 820 }}>
        <h3>Maintenance tasks</h3>
        <p className="muted small">Expired files and stale temporary uploads are cleaned automatically every hour. You can also run it now.</p>
        <div><button type="button" className="btn btn-secondary" onClick={cleanup} disabled={cleaning}>{cleaning ? <span className="spinner" /> : <Trash2 size={16} />} Run cleanup now</button></div>
      </div>
    </div>
  );
}
