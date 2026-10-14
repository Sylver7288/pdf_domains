import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, BellRing, Send } from 'lucide-react';
import { get, post, put } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/AppContext.jsx';
import { timeAgo } from '../../lib/format.js';
import { Alert, Empty, Field, PageHead, PageLoader } from '../../components/ui.jsx';
import { useTitle } from '../../components/layouts.jsx';
import { formatDay } from '../../components/domainBits.jsx';

// Where domain reminders go and when, kept apart from the domain list so adding domains stays simple.

function AlertSettings({ settings, email, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState(() => ({
    emailEnabled: settings.emailEnabled,
    telegramEnabled: settings.telegramEnabled,
    telegramToken: '',
    telegramChatId: settings.telegramChatId || '',
    thresholds: settings.thresholds.join(', '),
  }));
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  const save = async (e) => {
    e.preventDefault();
    const thresholds = form.thresholds.split(/[\s,]+/).filter(Boolean).map(Number);
    if (!thresholds.length || thresholds.some((n) => !Number.isInteger(n) || n < 0 || n > 365)) {
      toast.error('Reminder days must be whole numbers from 0 to 365, separated by commas.');
      return;
    }
    setBusy(true);
    try {
      // A token typed while Telegram was on, then switched off, is ignored rather than blocking the save.
      const res = await put('/domains/settings', { ...form, telegramToken: form.telegramEnabled ? form.telegramToken : '', thresholds });
      setForm((f) => ({ ...f, telegramToken: '', thresholds: res.settings.thresholds.join(', ') }));
      onSaved(res.settings);
      toast.success('Alert settings saved.');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setTesting(true);
    try {
      const res = await post('/domains/settings/test');
      const failed = res.results.filter((r) => !r.ok);
      if (failed.length) toast.error(failed.map((r) => r.error).join(' '));
      else toast.success('Test sent by ' + res.results.map((r) => (r.channel === 'email' ? 'email' : 'Telegram')).join(' and ') + '.');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setTesting(false);
    }
  };

  return (
    <form className="card-body stack stack-md" onSubmit={save}>
      <label className="checkbox" htmlFor="al-email">
        <input id="al-email" type="checkbox" checked={form.emailEnabled} onChange={set('emailEnabled')} disabled={!settings.emailAvailable} />
        <span>
          <strong>Email</strong><br />
          <span className="help">{settings.emailAvailable ? 'Sent to ' + email : 'Email is not set up on this server yet.'}</span>
        </span>
      </label>
      <label className="checkbox" htmlFor="al-tg">
        <input id="al-tg" type="checkbox" checked={form.telegramEnabled} onChange={set('telegramEnabled')} />
        <span><strong>Telegram</strong><br /><span className="help">Messages from your own bot to a chat or group</span></span>
      </label>
      {(form.telegramEnabled || settings.telegramTokenSet) && (
        <div className="stack stack-md" style={{ paddingLeft: 4 }}>
          <Field label="Bot token" htmlFor="al-token" help={settings.telegramTokenSet ? 'A token is saved. Paste a new one only to replace it.' : 'Create a bot with @BotFather in Telegram and paste the token it gives you.'}>
            <input id="al-token" className="input" type="password" autoComplete="off" value={form.telegramToken} onChange={set('telegramToken')} placeholder={settings.telegramTokenSet ? 'Saved' : '123456789:ABC...'} />
          </Field>
          <Field label="Chat ID" htmlFor="al-chat" help="Add the bot to your group, then use the group's ID (it starts with -100) or a channel name such as @mychannel.">
            <input id="al-chat" className="input" autoComplete="off" value={form.telegramChatId} onChange={set('telegramChatId')} placeholder="-1001234567890" />
          </Field>
        </div>
      )}
      <Field label="Remind me this many days before expiry" htmlFor="al-days" help="Each reminder is sent once. 0 means on the day it expires.">
        <input id="al-days" className="input" value={form.thresholds} onChange={set('thresholds')} placeholder="60, 30, 14, 7, 3, 1, 0" />
      </Field>
      {settings.lastDeliveryError && <Alert kind="danger">The last alert could not be delivered. {settings.lastDeliveryError}</Alert>}
      <div className="row row-wrap">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy && <span className="spinner" />} Save alert settings</button>
        <button type="button" className="btn btn-secondary" onClick={test} disabled={testing || (!settings.emailEnabled && !settings.telegramEnabled)}>
          {testing ? <span className="spinner" /> : <Send size={15} />} Send a test
        </button>
      </div>
    </form>
  );
}

export default function DomainAlerts() {
  useTitle('Domain alerts');
  const { user } = useAuth();
  const [settings, setSettings] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const [s, recent] = await Promise.all([get('/domains/settings'), get('/domains/alerts')]);
      setSettings(s.settings);
      setAlerts(recent.items);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (error) return <div className="page"><Alert kind="danger">{error.message}</Alert></div>;
  if (!settings) return <PageLoader />;

  return (
    <div className="page">
      <PageHead
        title="Domain alerts"
        subtitle="Choose how and when you are reminded before a domain expires."
        actions={<Link to="/domains" className="btn btn-secondary"><ArrowLeft size={16} /> Back to domains</Link>}
      />

      <div className="dash-grid">
        <div className="card">
          <div className="card-head"><h3>Alert settings</h3></div>
          <AlertSettings key={JSON.stringify(settings)} settings={settings} email={user.email} onSaved={setSettings} />
        </div>
        <div className="card">
          <div className="card-head"><h3>Recent alerts</h3></div>
          {alerts.length === 0 ? (
            <Empty icon={BellRing} title="No alerts yet">Reminders appear here as they are sent.</Empty>
          ) : (
            <ul className="activity">
              {alerts.map((a) => (
                <li key={a.id}>
                  <span className="dot" />
                  <div>
                    <strong>
                      {a.domain}:{' '}
                      {a.kind === 'renewal' ? 'renewed until ' + formatDay(a.expiresOn)
                        : a.daysLeft < 0 ? 'expired' : a.daysLeft === 0 ? 'expires today' : a.daysLeft + ' days left'}
                    </strong>
                    <span>{timeAgo(a.createdAt)} · {a.channels.includes('app') || !a.channels.length ? 'shown in the app only' : 'by ' + a.channels.map((c) => (c === 'email' ? 'email' : 'Telegram')).join(' and ')}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
