import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { BellRing, ChevronRight, CircleAlert, Copy, Inbox, KeyRound, Pause, Play, RefreshCw, Send, ShieldAlert, Unplug, Webhook } from 'lucide-react';
import {
  getGetRotationSummaryQueryKey, getListRotationGroupsQueryKey,
  getGetTelegramReportSettingsQueryKey, getListTelegramReportsQueryKey, useCheckTelegramReports,
  useDisconnectTelegramReports, useGetTelegramReportSettings, useListTelegramReports, useSaveTelegramReportSettings,
} from '@workspace/api-client-react';
import { useTitle } from '../../components/layouts.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/AppContext.jsx';
import { Alert, ConfirmDialog, Empty, Field, PageHead } from '../../components/ui.jsx';
import { get, post, put } from '../../lib/api.js';
import TelegramMessageExamples from './TelegramMessageExamples.jsx';
import './domain-failover.css';
import './telegram-reports.css';

const REFRESH_MS = 15000;
const errorMessage = (error, fallback) => error?.data?.error?.message || error?.message || fallback;
const dateTime = (v) => v ? new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never';
const ALERT_LABEL = { pending: 'Alert pending', sent: 'Alert sent', not_configured: 'Alerts not configured', failed: 'Alert failed' };
const ACTION_LABEL = { reported_only: 'Reported only', automation_disabled: 'Automation off', unmatched: 'No matching target URL', marked_unavailable: 'Destination held unavailable', restored: 'Hold released' };
const invalidateRouting = (client) => Promise.all([
  client.invalidateQueries({ queryKey: getListRotationGroupsQueryKey() }),
  client.invalidateQueries({ queryKey: getGetRotationSummaryQueryKey() }),
  client.invalidateQueries({ predicate: (q) => typeof q.queryKey?.[0] === 'string' && q.queryKey[0].startsWith('/api/rotation-groups/') }),
]);
const parseSenders = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);

function TelegramGate({ children }) {
  const { user } = useAuth();
  useTitle('Telegram block reports');
  if (user?.plan === 'pro' || user?.role === 'admin') return children;
  return <div className="page failover-page">
    <PageHead title="Telegram block reports" subtitle="A Pro feature for logging block reports from a Telegram group." />
    <section className="card card-pad">
      <h2>Telegram block reports require Pro</h2>
      <p className="muted mt-2">The Free plan does not include domain failover tools. Upgrade to Pro to log block reports from your Telegram group and notify administrators.</p>
      <Link to="/billing" className="btn btn-primary mt-3">View Pro plan</Link>
    </section>
  </div>;
}

export default function TelegramReports() {
  return <TelegramGate><TelegramReportsContent /></TelegramGate>;
}

function StatusPanel({ settings }) {
  let tone = 'off'; let label = 'Not configured'; let note = 'Add a bot token and group to start receiving reports.';
  if (settings?.tokenSet && settings.sourceGroupId) {
    if (!settings.enabled) { tone = 'paused'; label = 'Paused'; note = 'Saved token kept. Resume to poll again.'; }
    else if (settings.lastError) { tone = 'error'; label = 'Receiver error'; note = 'The last poll failed; receiving messages is not confirmed.'; }
    else if (settings.lastPolledAt) { tone = 'on'; label = 'Connected'; note = 'Polling roughly every 15 seconds while the server is running.'; }
    else { tone = 'waiting'; label = 'Enabled, awaiting first poll'; note = 'No successful poll has been recorded yet.'; }
  }
  return <section className={`card tg-status tg-${tone}`} data-testid="status-telegram">
    <div className="tg-status-main"><span className="tg-dot" /><div><span className="failover-kicker">Receiver status</span><h2 data-testid="text-telegram-status">{label}</h2><p className="muted small">{note}</p></div></div>
    <dl className="tg-status-facts">
      <div><dt>Bot</dt><dd data-testid="text-bot-name">{settings?.botName ? `@${settings.botName}` : 'None'}</dd></div>
      <div><dt>Group</dt><dd><code>{settings?.sourceGroupId || 'None'}</code></dd></div>
      <div><dt>Last poll</dt><dd data-testid="text-last-poll">{dateTime(settings?.lastPolledAt)}</dd></div>
    </dl>
    {settings?.lastError && <div className="failover-form-error tg-last-error" role="alert" data-testid="text-last-error"><CircleAlert size={16} />{settings.lastError}</div>}
  </section>;
}

function SettingsForm({ settings }) {
  const toast = useToast();
  const client = useQueryClient();
  const save = useSaveTelegramReportSettings();
  const disconnect = useDisconnectTelegramReports();
  const [enabled, setEnabled] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const [groupId, setGroupId] = useState('');
  const [senders, setSenders] = useState('');
  const [token, setToken] = useState('');
  const [formError, setFormError] = useState('');
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const initKey = useRef(null);
  const key = settings ? `${settings.enabled}|${settings.sourceGroupId}|${(settings.trustedSenderIds || []).join(',')}|${settings.tokenSet}|${Boolean(settings.automaticRotation)}` : null;
  useEffect(() => {
    if (!settings || initKey.current === key) return;
    const first = initKey.current === null;
    initKey.current = key;
    if (first || !save.isPending) {
      setEnabled(Boolean(settings.enabled));
      setAutomatic(Boolean(settings.automaticRotation));
      setGroupId(settings.sourceGroupId || '');
      setSenders((settings.trustedSenderIds || []).join(', '));
    }
  }, [settings, key, save.isPending]);
  const invalidate = () => Promise.all([
    client.invalidateQueries({ queryKey: getGetTelegramReportSettingsQueryKey() }),
    client.invalidateQueries({ queryKey: getListTelegramReportsQueryKey() }),
    invalidateRouting(client),
  ]);
  const submit = (e) => {
    e.preventDefault();
    setFormError('');
    const gid = groupId.trim();
    if (!/^-\d{1,19}$/.test(gid)) return setFormError('Group ID must be a negative number, for example -1001234567890.');
    const ids = parseSenders(senders);
    if (ids.some((id) => !/^[1-9]\d*$/.test(id))) return setFormError('Trusted sender IDs must be positive numeric Telegram user IDs, separated by commas.');
    if (!settings?.tokenSet && !token.trim()) return setFormError('Enter the bot token for your dedicated bot.');
    if (automatic && ids.length === 0) return setFormError('Automatic switching requires at least one trusted sender ID.');
    const data = { enabled, sourceGroupId: gid, trustedSenderIds: ids, automaticRotation: automatic };
    if (token.trim()) data.botToken = token.trim();
    save.mutate({ data }, {
      onSuccess: async (result) => {
        setToken('');
        initKey.current = null;
        client.setQueryData(getGetTelegramReportSettingsQueryKey(), result);
        await invalidate();
        toast.success(result?.enabled ? (result?.automaticRotation ? 'Saved. Automatic switching is on for trusted senders.' : 'Telegram receiver saved; reporting only.') : 'Telegram receiver saved (paused).');
      },
      onError: (err) => { setToken(''); setFormError(errorMessage(err, 'Could not save Telegram settings.')); },
    });
  };
  const runDisconnect = () => disconnect.mutate(undefined, {
    onSuccess: async () => {
      setToken(''); initKey.current = null; setConfirmDisconnect(false);
      await invalidate();
      toast.success('Telegram receiver disconnected. Report history was kept.');
    },
    onError: (err) => toast.error(errorMessage(err, 'Could not disconnect the receiver.')),
  });
  return <section className="card tg-settings">
    <div className="card-head failover-section-head"><div><span className="failover-kicker">Receiver</span><h2>Bot settings</h2></div><span className="failover-section-aside"><KeyRound size={15} /> Token is write-only</span></div>
    <form className="failover-form tg-form" onSubmit={submit} autoComplete="off">
      <label className={`tg-toggle ${enabled ? 'is-on' : ''}`}>
        <input type="checkbox" data-testid="toggle-telegram-enabled" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span className="tg-switch" aria-hidden="true"><i /></span>
        <span><strong>{enabled ? 'Receiving enabled' : 'Receiving paused'}</strong><small>Pause or resume using the saved token. Takes effect when you save.</small></span>
      </label>
      <label className={`tg-toggle tg-toggle-auto ${automatic ? 'is-on' : ''}`}>
        <input type="checkbox" data-testid="toggle-automatic-rotation" checked={automatic} disabled={!automatic && (!enabled || parseSenders(senders).length === 0)} onChange={(e) => setAutomatic(e.target.checked)} />
        <span className="tg-switch" aria-hidden="true"><i /></span>
        <span><strong>{automatic ? 'Automatic switching on' : 'Automatic switching off'}</strong><small>{!enabled || parseSenders(senders).length === 0 ? 'Requires receiving enabled and at least one trusted sender ID. ' : ''}When on, a trusted DOWN report for an exact target URL holds that destination unavailable; UP releases the hold. Turning this off, pausing or disconnecting stops future actions but keeps existing holds.</small></span>
      </label>
      <Field label="Bot token" htmlFor="tg-token" help={settings?.tokenSet ? 'A token is saved. Leave blank to keep it; enter a new one to replace it.' : 'From BotFather. Enter it here only, never in a chat.'}>
        <input id="tg-token" data-testid="input-bot-token" className="input" type="password" autoComplete="new-password" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} placeholder={settings?.tokenSet ? 'Saved token kept' : '123456789:AA...'} />
      </Field>
      <Field label="Source group ID" htmlFor="tg-group" help="Negative numeric chat ID of the group the bot reads, e.g. -1001234567890.">
        <input id="tg-group" data-testid="input-group-id" className="input tg-mono" inputMode="numeric" value={groupId} onChange={(e) => setGroupId(e.target.value)} placeholder="-1001234567890" />
      </Field>
      <Field label="Trusted sender IDs (optional)" htmlFor="tg-senders" help={automatic ? 'Required for automatic switching. Only these user or bot IDs can change routing.' : 'Comma-separated positive numeric user or bot IDs. Leave empty to log posts from anyone in the group (reporting only).'}>
        <input id="tg-senders" data-testid="input-trusted-senders" className="input tg-mono" value={senders} onChange={(e) => setSenders(e.target.value)} placeholder="123456789, 987654321" />
      </Field>
      <p className="muted small">Saving a new token or group verifies the bot and its group membership, refuses tokens with an active webhook or that are already in use, and skips messages queued before the save.</p>
      {formError && <div className="failover-form-error" role="alert" data-testid="text-form-error"><CircleAlert size={16} />{formError}</div>}
      <div className="row row-between failover-modal-actions">
        <button type="button" className="btn btn-ghost" data-testid="button-disconnect" disabled={!settings?.tokenSet || disconnect.isPending || save.isPending} onClick={() => setConfirmDisconnect(true)}><Unplug size={15} /> Disconnect</button>
        <button type="submit" className="btn btn-primary" data-testid="button-save-telegram" disabled={save.isPending}>{save.isPending ? <span className="spinner" /> : enabled ? <Play size={15} /> : <Pause size={15} />} {save.isPending ? 'Verifying...' : 'Save settings'}</button>
      </div>
    </form>
    <ConfirmDialog open={confirmDisconnect} title="Disconnect Telegram receiver?" danger busy={disconnect.isPending} confirmLabel={disconnect.isPending ? 'Disconnecting...' : 'Disconnect'} onConfirm={runDisconnect} onCancel={() => !disconnect.isPending && setConfirmDisconnect(false)}>
      This removes the saved bot token and group, and stops polling. Your received report history is retained and stays visible on this page.
    </ConfirmDialog>
  </section>;
}

function ReportsList({ query }) {
  const reports = (query.data || []).slice(0, 100);
  if (query.isLoading) return <div className="failover-skeleton"><div /><div /></div>;
  if (query.isError) return <div className="failover-inline-error">Reports couldn't be loaded. {errorMessage(query.error, '')} <button type="button" onClick={() => query.refetch()}>Retry</button></div>;
  if (!reports.length) return <Empty icon={Inbox} title="No reports received">Reports posted in your configured group will appear here after the bot picks them up.</Empty>;
  return <ol className="tg-reports">
    {reports.map((r) => <li key={r.id} className="tg-report" data-testid={`row-report-${r.id}`}>
      <div className="tg-report-time"><strong>{new Date(r.receivedAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}</strong><small>{new Date(r.receivedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</small></div>
      <div className="tg-report-body">
        <div className="tg-report-head"><code className="tg-domain" data-testid={`text-report-domain-${r.id}`}>{r.pageUrl || r.domain}</code>{!r.pageUrl && <span className="tg-chip">Legacy domain report</span>}{r.pageStatus && <span className={`tg-chip tg-page-${r.pageStatus.toLowerCase()}`} data-testid={`status-page-${r.id}`}>{r.pageStatus}</span>}{r.action && <span className={`tg-action tg-action-${r.action}`} data-testid={`status-action-${r.id}`}>{ACTION_LABEL[r.action] || r.action}</span>}{r.country && <span className="tg-chip">{r.country}</span>}<span className={`tg-alert tg-alert-${r.alertStatus}`} data-testid={`status-alert-${r.id}`}>{ALERT_LABEL[r.alertStatus] || r.alertStatus}</span></div>
        {r.reason ? <p>{r.reason}</p> : <p className="muted small">No reason given.</p>}
        <div className="group-meta"><span>Group {r.sourceGroupId}</span><span>Message #{r.messageId}</span><span>{r.matchedGroups?.length ? `Matches: ${r.matchedGroups.join(', ')}` : 'No matching failover group'}</span><span>{r.matchedGroups?.length ? `In use by: ${r.matchedGroups.join(', ')}` : 'Not in use by any group'}</span></div>
      </div>
    </li>)}
  </ol>;
}

function ExtrasCard({ receiverReady }) {
  const toast = useToast();
  const [extras, setExtras] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const loadExtras = async () => {
    try {
      const data = await get('/telegram-reports/extras');
      setExtras(data);
      setError('');
    } catch (err) {
      setError(err?.message || 'Could not load Telegram automation extras.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadExtras();
  }, [receiverReady]);

  const updateToggle = async (field, value) => {
    if (!extras) return;
    setBusy(field);
    setError('');
    try {
      const updated = await put('/telegram-reports/extras', { [field]: value });
      setExtras(updated);
      toast.success('Automation setting updated.');
    } catch (err) {
      setError(err?.message || 'Could not update setting.');
    } finally {
      setBusy('');
    }
  };

  const toggleWebhook = async (enable) => {
    setBusy('webhook');
    setError('');
    try {
      const updated = await post(enable ? '/telegram-reports/webhook/setup' : '/telegram-reports/webhook/disable');
      setExtras(updated);
      toast.success(enable ? 'Instant Telegram webhook enabled.' : 'Webhook disabled; polling mode is available again.');
    } catch (err) {
      setError(err?.message || 'Could not update webhook.');
    } finally {
      setBusy('');
    }
  };

  const sendTest = async () => {
    setBusy('test');
    setError('');
    try {
      await post('/telegram-reports/send-test');
      toast.success('Test alert sent to your outgoing Telegram chat.');
    } catch (err) {
      setError(err?.message || 'Could not send test alert.');
    } finally {
      setBusy('');
    }
  };

  const sendDownReport = async () => {
    setBusy('report');
    setError('');
    try {
      const res = await post('/telegram-reports/send-down-report');
      toast.success(
        res.downCount > 0
          ? `Sent down report (${res.downCount} destination${res.downCount === 1 ? '' : 's'} across ${res.groupCount} group${res.groupCount === 1 ? '' : 's'}).`
          : 'Sent summary: all enabled destinations are healthy.',
      );
    } catch (err) {
      setError(err?.message || 'Could not send down report.');
    } finally {
      setBusy('');
    }
  };

  const copyWebhookUrl = async () => {
    if (!extras?.webhookUrl) return;
    try {
      await navigator.clipboard.writeText(extras.webhookUrl);
      toast.success('Webhook URL copied.');
    } catch {
      toast.error('Clipboard access is unavailable.');
    }
  };

  return (
    <section className="card tg-extras-card" data-testid="card-telegram-extras">
      <div className="card-head failover-section-head">
        <div>
          <span className="failover-kicker">Automation &amp; webhooks</span>
          <h2>Instant webhook, legacy auto-hold &amp; alert tools</h2>
        </div>
        <span className="failover-section-aside"><Webhook size={15} /> Optional upgrades</span>
      </div>
      <div className="tg-extras-body">
        {loading && <p className="muted small">Loading extra Telegram controls…</p>}
        {error && <div className="failover-form-error" role="alert"><CircleAlert size={15} />{error}</div>}
        {extras && (
          <>
            <div className="tg-extras-grid">
              <div className="tg-extras-col">
                <label className={`tg-toggle ${extras.autoBlockLegacy ? 'is-on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={extras.autoBlockLegacy}
                    disabled={!receiverReady || busy === 'autoBlockLegacy'}
                    onChange={(e) => updateToggle('autoBlockLegacy', e.target.checked)}
                  />
                  <span className="tg-switch" aria-hidden="true"><i /></span>
                  <span>
                    <strong>Auto-hold legacy Komdigi / ISP blocks</strong>
                    <small>Automatically hold matching targets across your groups when a trusted sender posts Komdigi, Internet Positif, Nawala, or “diblokir” alerts.</small>
                  </span>
                </label>

                <label className={`tg-toggle ${extras.notifyOnBlocked ? 'is-on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={extras.notifyOnBlocked}
                    disabled={!receiverReady || busy === 'notifyOnBlocked'}
                    onChange={(e) => updateToggle('notifyOnBlocked', e.target.checked)}
                  />
                  <span className="tg-switch" aria-hidden="true"><i /></span>
                  <span>
                    <strong>Notify when a destination goes down</strong>
                    <small>Includes the active backup serving traffic, or warns when 0 working backups remain.</small>
                  </span>
                </label>

                <label className={`tg-toggle ${extras.notifyOnRecovery ? 'is-on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={extras.notifyOnRecovery}
                    disabled={!receiverReady || busy === 'notifyOnRecovery'}
                    onChange={(e) => updateToggle('notifyOnRecovery', e.target.checked)}
                  />
                  <span className="tg-switch" aria-hidden="true"><i /></span>
                  <span>
                    <strong>Notify when a destination recovers</strong>
                    <small>Send an alert when an unhealthy destination becomes healthy again.</small>
                  </span>
                </label>
              </div>

              <div className="tg-extras-col">
                <div className="tg-extras-panel">
                  <strong>Outgoing alert actions</strong>
                  <p className="muted small">Uses your outgoing Telegram bot &amp; chat ID from <Link to="/domains/alerts">Domain alerts</Link>.</p>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={busy === 'test'} onClick={sendTest}>
                      <Send size={14} /> {busy === 'test' ? 'Sending…' : 'Send test alert'}
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy === 'report'} onClick={sendDownReport}>
                      <ShieldAlert size={14} /> {busy === 'report' ? 'Sending…' : 'Send down report'}
                    </button>
                  </div>
                </div>

                <div className="tg-extras-panel">
                  <div className="row row-between" style={{ gap: 8 }}>
                    <strong>Instant webhook mode</strong>
                    <span className={`tg-chip ${extras.webhookEnabled ? 'tg-page-up' : ''}`}>
                      {extras.webhookEnabled ? 'Webhook active' : 'Polling mode'}
                    </span>
                  </div>
                  <p className="muted small">Receive alerts instantly via HTTPS POST (requires an HTTPS <code>APP_URL</code>). Also enables <code>/id</code> &amp; <code>/chatid</code> helper commands.</p>
                  <div className="failover-copy-field" style={{ marginTop: 8 }}>
                    <Webhook size={14} />
                    <input readOnly value={extras.webhookUrl} aria-label="Telegram webhook URL" />
                    <button type="button" onClick={copyWebhookUrl} aria-label="Copy webhook URL"><Copy size={14} /></button>
                  </div>
                  <div className="row" style={{ gap: 8, marginTop: 10 }}>
                    {extras.webhookEnabled ? (
                      <button type="button" className="btn btn-secondary btn-sm" disabled={busy === 'webhook'} onClick={() => toggleWebhook(false)}>
                        {busy === 'webhook' ? 'Disabling…' : 'Disable webhook'}
                      </button>
                    ) : (
                      <button type="button" className="btn btn-secondary btn-sm" disabled={!receiverReady || busy === 'webhook'} onClick={() => toggleWebhook(true)}>
                        {busy === 'webhook' ? 'Registering…' : 'Enable instant webhook'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {extras.webhookLogs?.length > 0 && (
              <div className="tg-webhook-logs">
                <div className="row row-between" style={{ marginBottom: 6 }}>
                  <strong className="small">Recent webhook activity</strong>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={loadExtras}>Refresh</button>
                </div>
                <ul>
                  {extras.webhookLogs.slice(0, 12).map((log) => (
                    <li key={log.id}>
                      <span className="tg-chip">{log.eventType}</span>
                      {log.domain && <code className="small">{log.domain}</code>}
                      <span className="small muted">{log.summary}</span>
                      <time className="small faint">{new Date(log.createdAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}</time>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function TelegramReportsContent() {
  const toast = useToast();
  const client = useQueryClient();
  const settingsQuery = useGetTelegramReportSettings({ query: { queryKey: getGetTelegramReportSettingsQueryKey(), refetchInterval: REFRESH_MS } });
  const reportsQuery = useListTelegramReports({ query: { queryKey: getListTelegramReportsQueryKey(), refetchInterval: REFRESH_MS } });
  const check = useCheckTelegramReports();
  const settings = settingsQuery.data;
  const latestId = reportsQuery.data?.[0]?.id;
  const seenId = useRef(null);
  useEffect(() => {
    if (latestId == null) return;
    if (seenId.current !== null && seenId.current !== latestId) invalidateRouting(client);
    seenId.current = latestId;
  }, [latestId, client]);
  const canCheck = Boolean(settings?.enabled && settings?.tokenSet);
  const runCheck = () => check.mutate(undefined, {
    onSuccess: async (res) => {
      await Promise.all([client.invalidateQueries({ queryKey: getGetTelegramReportSettingsQueryKey() }), client.invalidateQueries({ queryKey: getListTelegramReportsQueryKey() }), invalidateRouting(client)]);
      toast.success(res?.initialized ? 'Receiver initialized; older queued messages were skipped.' : `Checked Telegram: ${res?.importedCount ?? 0} new report${res?.importedCount === 1 ? '' : 's'}.`);
    },
    onError: (err) => toast.error(errorMessage(err, 'Could not check Telegram.')),
  });
  return <div className="page failover-page tg-page">
    <div className="failover-breadcrumb"><Link to="/domains">Domains</Link><ChevronRight size={14} /><Link to="/domains/failover">Failover</Link><ChevronRight size={14} /><span>Telegram reports</span></div>
    <PageHead title="Telegram block reports" subtitle="Log page reports from trusted Telegram bots and, optionally, switch failover away from reported pages." actions={<button type="button" className="btn btn-secondary" data-testid="button-check-now" disabled={!canCheck || check.isPending} title={canCheck ? undefined : 'Enable the receiver with a saved token first.'} onClick={runCheck}>{check.isPending ? <span className="spinner" /> : <RefreshCw size={16} />} Check now</button>} />
    {settings && <p className="failover-reachability-notice small" data-testid="text-mode-notice"><CircleAlert size={14} /> {settings.automaticRotation && settings.enabled ? 'Automatic switching is on. A trusted DOWN report for an exact target URL keeps that destination out of routing even if server checks pass, until a trusted UP report or a manual Restore. Domain-only reports are logged only; untrusted messages are ignored.' : `${settings.enabled ? 'Reporting only.' : 'Receiving paused.'} New reports do not change routing in this mode. Any holds already in place stay until restored.`}</p>}
    {settingsQuery.isError && <Alert kind="danger" action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => settingsQuery.refetch()}>Try again</button>}>{errorMessage(settingsQuery.error, 'Telegram settings could not be loaded.')}</Alert>}
    {settingsQuery.isLoading ? <div className="failover-skeleton"><div /><div /></div> : settings && <>
      <StatusPanel settings={settings} />
      <div className="tg-grid">
        <SettingsForm settings={settings} />
        <aside className="card tg-guide">
          <span className="failover-kicker">Setup</span><h2>Connect a dedicated bot</h2>
          <ol>
            <li>Create a new bot with <strong>@BotFather</strong> used only for this receiver.</li>
            <li>Add it to the group where block reports are posted.</li>
            <li>Make the bot a group admin, or disable Group Privacy in BotFather so it can read messages.</li>
            <li>If reports are posted by another bot, enable Bot-to-Bot Communication Mode in BotFather.</li>
            <li>Paste the token into the settings form here. Never post the token in any chat.</li>
          </ol>
          <h3 className="tg-guide-sub">Supported message format</h3>
          <p className="small muted">Your sender bot must post exactly this plain-text format. The URL must be the full target URL of a destination in an existing failover group that has backups. No path rewriting or homepage fallback.</p>
          <TelegramMessageExamples />
          <ul className="tg-guide-rules small">
            <li>DOWN holds the matched destination unavailable, even if its server responds.</li>
            <li>UP releases the hold; the destination must still pass a fresh server check before visitors are routed to it.</li>
            <li>Visitors use the public or entry-domain route, which picks an eligible backup. If every destination is unavailable, the route fails closed instead of sending visitors to a reported page.</li>
            <li>Only new messages are processed. Domain-only (Komdigi-style) reports are logged and never trigger switching. There is no country or government-wide rotation.</li>
          </ul>
          <div className="tg-guide-note"><BellRing size={16} /><p>Administrator alerts reuse your <Link to="/domains/alerts">Domain monitor alert settings</Link>. Email delivery requires configured SMTP; preview email logging is not delivery. Without a delivery channel, reports are still saved here and marked as not configured.</p></div>
        </aside>
      </div>
      <ExtrasCard receiverReady={Boolean(settings.tokenSet && settings.sourceGroupId)} />
    </>}
    <section className="card failover-section">
      <div className="card-head failover-section-head"><div><span className="failover-kicker">History</span><h2>Received reports <span className="faint">(latest 100)</span></h2></div><span className="failover-section-aside"><Send size={15} /> Refreshes every 15s</span></div>
      <ReportsList query={reportsQuery} />
    </section>
  </div>;
}
