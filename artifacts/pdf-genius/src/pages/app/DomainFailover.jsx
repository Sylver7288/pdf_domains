import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  Activity, ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, ChevronRight, CircleAlert, Clock3,
  Copy, ExternalLink, Globe2, Link2, LoaderCircle, Plus, RefreshCw, RotateCcw, Send, ShieldAlert, ShieldCheck,
  SlidersHorizontal, Trash2, X,
} from 'lucide-react';
import {
  getGetRotationGroupQueryKey, getGetRotationSummaryQueryKey, getListRotationChecksQueryKey,
  getListRotationGroupsQueryKey, getResolveRotationLinkQueryKey, useAddRotationTarget,
  useCheckRotationGroup, useCreateRotationGroup, useDeleteRotationGroup,
  useDeleteRotationTarget, useGetRotationGroup, useGetRotationSummary, useHealthCheck,
  useListRotationChecks, useListRotationGroups, useResolveRotationLink,
  useUpdateRotationGroup, useUpdateRotationTarget,
} from '@workspace/api-client-react';
import { useTitle } from '../../components/layouts.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/AppContext.jsx';
import { Alert, ConfirmDialog, Empty, Field, PageHead, PageLoader } from '../../components/ui.jsx';
import { get, post } from '../../lib/api.js';
import './domain-failover.css';
import EntryDomainCard from './EntryDomainCard.jsx';
import GlobalFallbackPoolCard from './GlobalFallbackPoolCard.jsx';

const dateTime = (value) => value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Not checked yet';
const ago = (value) => {
  if (!value) return 'Never checked';
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
};
const errorMessage = (error, fallback) => error?.data?.error?.message || error?.message || fallback;
const MONITORING_COUNTRIES = [
  { code: 'IN', name: 'India' },
  { code: 'ID', name: 'Indonesia' },
  { code: 'VN', name: 'Vietnam' },
  { code: 'MY', name: 'Malaysia' },
];
const COUNTRY_CODES = MONITORING_COUNTRIES.map((c) => c.code);
const countryNames = (codes) => (codes || []).map((code) => MONITORING_COUNTRIES.find((c) => c.code === code)?.name || code);
const COUNTRY_REQUIRED_MESSAGE = 'Select at least one monitoring country (India, Indonesia, Vietnam or Malaysia) to save this group.';
const REGIONAL_NOT_CONNECTED = 'Indonesia checks are available via Komdigi TrustPositif, Indonesian DNS, optional HTTP proxy, and check-host.net ID nodes (plus live browser probing on /r/ links). Regional block detection for India, Vietnam, and Malaysia is not connected yet.';

function CountryPicker({ idPrefix, value, onChange, invalid }) {
  const toggle = (code) => onChange(value.includes(code) ? value.filter((c) => c !== code) : COUNTRY_CODES.filter((c) => c === code || value.includes(c)));
  return <fieldset className="field failover-country-fieldset" aria-describedby={`${idPrefix}-help`} aria-invalid={invalid || undefined} aria-required="true">
    <legend className="label">Monitoring countries (required)</legend>
    <div className="failover-country-options">
      {MONITORING_COUNTRIES.map((country) => <label key={country.code} className={value.includes(country.code) ? 'failover-country-option chosen' : 'failover-country-option'}>
        <input type="checkbox" data-testid={`checkbox-country-${country.code}`} checked={value.includes(country.code)} onChange={() => toggle(country.code)} />
        <span>{country.name}</span><small>{country.code}</small>
      </label>)}
    </div>
    <p id={`${idPrefix}-help`} className="muted small">Choose at least one. {REGIONAL_NOT_CONNECTED}</p>
  </fieldset>;
}

function HealthPill({ health, enabled = true }) {
  const text = !enabled ? 'Paused' : health || 'unknown';
  return <span className={`failover-health health-${!enabled ? 'paused' : text}`}><i />{text === 'unknown' ? 'Not checked' : text}</span>;
}

function Metric({ label, value, note, tone = '' }) {
  return <div className={`failover-metric ${tone}`}><span>{label}</span><strong>{value}</strong>{note && <small>{note}</small>}</div>;
}

function GroupForm({ onClose }) {
  const { user, limits } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const client = useQueryClient();
  const create = useCreateRotationGroup();
  const maxTargets = user?.role === 'admin' ? 20 : (limits?.maxFailoverTargets ?? 2);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [strategy, setStrategy] = useState('priority');
  const [entryDomain, setEntryDomain] = useState('');
  const [countries, setCountries] = useState([]);
  const [quickPasteOpen, setQuickPasteOpen] = useState(false);
  const [quickPasteText, setQuickPasteText] = useState('');
  const [targets, setTargets] = useState([{ url: '', label: 'Primary', priority: 1 }, { url: '', label: 'Backup', priority: 2 }]);
  const [formError, setFormError] = useState('');
  const updateTarget = (index, key, value) => setTargets((old) => old.map((target, i) => i === index ? { ...target, [key]: value } : target));
  const autoSlug = (value) => value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  const applyQuickPaste = () => {
    setFormError('');
    const lines = quickPasteText.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    const urls = [];
    const seen = new Set();
    for (const raw of lines) {
      const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      try {
        const parsed = new URL(normalized);
        if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname.includes('.')) continue;
        const href = parsed.toString();
        if (seen.has(href)) continue;
        seen.add(href);
        urls.push({
          url: href,
          label: urls.length === 0 ? 'Primary' : `Backup ${urls.length}`,
          priority: urls.length + 1,
        });
        if (urls.length >= maxTargets) break;
      } catch { /* skip invalid entry */ }
    }
    if (urls.length < 2) {
      setFormError('Paste at least 2 valid domain names or URLs (one per line).');
      return;
    }
    setTargets(urls);
    setQuickPasteOpen(false);
    setQuickPasteText('');
    toast.success(`Loaded ${urls.length} destination${urls.length === 1 ? '' : 's'}.`);
  };
  const submit = (event) => {
    event.preventDefault();
    setFormError('');
    if (targets.some((target) => !/^https?:\/\//i.test(target.url.trim()))) {
      setFormError('Each destination must start with http:// or https://.');
      return;
    }
    if (countries.length === 0) {
      setFormError(COUNTRY_REQUIRED_MESSAGE);
      return;
    }
    create.mutate({ data: { name: name.trim(), slug: slug.trim(), strategy, entryDomain: entryDomain.trim() || null, monitoringCountries: countries, targets: targets.map((t, i) => ({ ...t, url: t.url.trim(), priority: i + 1 })) } }, {
      onSuccess: async (result) => {
        await Promise.all([
          client.invalidateQueries({ queryKey: getListRotationGroupsQueryKey() }),
          client.invalidateQueries({ queryKey: getGetRotationSummaryQueryKey() }),
        ]);
        toast.success(`Failover group “${result.group.name}” created.`);
        onClose();
        if (result?.group?.id) navigate(`/domains/failover/${result.group.id}`);
      },
      onError: (error) => setFormError(errorMessage(error, 'Could not create this group. Please try again.')),
    });
  };
  return (
    <div className="failover-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !create.isPending) onClose(); }}>
      <section className="failover-modal" role="dialog" aria-modal="true" aria-labelledby="new-group-title">
        <div className="failover-modal-head"><div><span className="failover-kicker">New route</span><h2 id="new-group-title">Create failover group</h2></div><button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close form"><X size={19} /></button></div>
        <p className="muted small">Create a shareable route with at least two destinations. We’ll check their availability before sending visitors.</p>
        <form className="failover-form" onSubmit={submit}>
          <Field label="Group name" htmlFor="rotation-name"><input id="rotation-name" className="input" required maxLength={100} value={name} onChange={(e) => { setName(e.target.value); setSlug(autoSlug(e.target.value)); }} placeholder="Customer portal" /></Field>
          <Field label="Public link slug" htmlFor="rotation-slug" help="Lowercase letters, numbers, and hyphens."><div className="failover-slug-field"><span>{window.location.host}/r/</span><input id="rotation-slug" value={slug} onChange={(e) => setSlug(autoSlug(e.target.value))} required minLength={3} maxLength={48} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" /></div></Field>
          <Field label="Entry domain (optional)" htmlFor="rotation-entry-domain" help="Saving does not verify ownership or connect hosting. After saving, generate a TXT record in the entry-domain card. Live DNS/hosting setup requires separate approval."><input id="rotation-entry-domain" data-testid="input-entry-domain" className="input" maxLength={253} value={entryDomain} onChange={(e) => setEntryDomain(e.target.value)} placeholder="go.example.com" /></Field>
          <CountryPicker idPrefix="create-countries" value={countries} onChange={setCountries} invalid={formError === COUNTRY_REQUIRED_MESSAGE} />
          <div className="field"><span className="label">Routing strategy</span><div className="failover-strategies">
            <button type="button" className={strategy === 'priority' ? 'strategy-option chosen' : 'strategy-option'} aria-pressed={strategy === 'priority'} onClick={() => setStrategy('priority')}><strong>Priority</strong><small>Use destinations in the order listed.</small></button>
            <button type="button" className={strategy === 'round_robin' ? 'strategy-option chosen' : 'strategy-option'} aria-pressed={strategy === 'round_robin'} onClick={() => setStrategy('round_robin')}><strong>Round robin</strong><small>Rotate traffic across healthy destinations.</small></button>
          </div></div>
          <div className="failover-target-form-head"><strong>Destinations</strong><div className="row" style={{ gap: 8, alignItems: 'center' }}><button type="button" className="btn btn-ghost btn-sm" onClick={() => setQuickPasteOpen((v) => !v)}>{quickPasteOpen ? 'Hide quick paste' : 'Quick paste URLs'}</button><span>Min 2 · Max {maxTargets}</span></div></div>
          {quickPasteOpen && <div className="card card-pad" style={{ padding: 12, background: 'var(--surface-2)', display: 'grid', gap: 8 }}>
            <textarea className="input" rows={4} placeholder={'https://primary.example.com\nhttps://backup1.example.com\nhttps://backup2.example.com'} value={quickPasteText} onChange={(e) => setQuickPasteText(e.target.value)} />
            <div className="row row-between"><span className="muted small">One URL per line (or comma-separated).</span><button type="button" className="btn btn-secondary btn-sm" onClick={applyQuickPaste}>Fill destinations</button></div>
          </div>}
          {targets.map((target, index) => <div className="failover-target-input" key={index}>
            <div className="target-index">{String(index + 1).padStart(2, '0')}</div>
            <div className="target-inputs"><input className="input" aria-label={`Destination ${index + 1} URL`} type="url" required placeholder="https://app.example.com" value={target.url} onChange={(e) => updateTarget(index, 'url', e.target.value)} /><input className="input" aria-label={`Destination ${index + 1} label`} maxLength={100} required value={target.label} onChange={(e) => updateTarget(index, 'label', e.target.value)} placeholder="Primary" /></div>
            {targets.length > 2 && <button type="button" className="btn btn-ghost btn-icon" aria-label={`Remove destination ${index + 1}`} onClick={() => setTargets((old) => old.filter((_, i) => i !== index))}><X size={16} /></button>}
          </div>)}
          {targets.length < maxTargets && <button type="button" className="btn btn-secondary btn-sm failover-add-destination" onClick={() => setTargets((old) => [...old, { url: '', label: `Destination ${old.length + 1}`, priority: old.length + 1 }])}><Plus size={15} /> Add destination</button>}
          {formError && <div className="failover-form-error" role="alert"><CircleAlert size={16} />{formError}</div>}
          <div className="row row-between failover-modal-actions"><button type="button" className="btn btn-ghost" onClick={onClose} disabled={create.isPending}>Cancel</button><button type="submit" className="btn btn-primary" disabled={create.isPending}>{create.isPending && <span className="spinner" />} Create group</button></div>
        </form>
      </section>
    </div>
  );
}

function FailoverPlanGate({ children }) {
  const { user } = useAuth();
  useTitle('Domain failover');
  if (user?.plan === 'pro' || user?.role === 'admin') return children;
  return <div className="page failover-page">
    <PageHead title="Domain failover" subtitle="A Pro feature for routing visitors to healthy destinations." />
    <section className="card card-pad">
      <h2>Domain failover requires Pro</h2>
      <p className="muted mt-2">The Free plan does not include domain failover. Upgrade to Pro to create and manage failover groups with up to 20 destinations per group.</p>
      <Link to="/billing" className="btn btn-primary mt-3">View Pro plan</Link>
    </section>
  </div>;
}

export function FailoverOverview() {
  return <FailoverPlanGate><FailoverOverviewContent /></FailoverPlanGate>;
}

function FailoverOverviewContent() {
  const { user, limits } = useAuth();
  useTitle('Domain failover');
  const toast = useToast();
  const [showCreate, setShowCreate] = useState(false);
  const summaryQuery = useGetRotationSummary();
  const groupsQuery = useListRotationGroups();
  const healthQuery = useHealthCheck();
  const summary = summaryQuery.data;
  const groups = groupsQuery.data || summary?.groups || [];
  const maxGroups = user?.role === 'admin' ? -1 : (limits?.maxFailoverGroups ?? 1);
  const groupLimitReached = Boolean(summary && maxGroups !== -1 && summary.groupCount >= maxGroups);
  const loading = summaryQuery.isLoading || groupsQuery.isLoading;
  const error = summaryQuery.error || groupsQuery.error;
  const deleteGroup = useDeleteRotationGroup();
  const client = useQueryClient();
  const [deleting, setDeleting] = useState(null);
  const remove = () => {
    if (!deleting) return;
    deleteGroup.mutate({ groupId: deleting.id }, {
      onSuccess: async () => {
        await Promise.all([client.invalidateQueries({ queryKey: getListRotationGroupsQueryKey() }), client.invalidateQueries({ queryKey: getGetRotationSummaryQueryKey() })]);
        toast.success(`“${deleting.name}” and its check history were removed.`);
        setDeleting(null);
      },
      onError: (err) => toast.error(errorMessage(err, 'Could not remove the group.')),
    });
  };
  if (loading) return <div className="page"><div className="failover-skeleton"><div /><div /><div /></div></div>;
  return <div className="page failover-page">
    <div className="failover-breadcrumb"><Link to="/domains">Domains</Link><ChevronRight size={14} /><span>Failover</span></div>
    <PageHead title="Domain failover" subtitle="Keep important links reachable. Route visitors to a healthy destination when another one is unavailable." actions={<><Link to="/domains/failover/indonesia" className="btn btn-secondary" data-testid="link-indonesia-checker"><Globe2 size={16} /> Indonesia checker</Link><Link to="/domains/failover/telegram" className="btn btn-secondary" data-testid="link-telegram-reports"><Send size={16} /> Telegram reports</Link><button type="button" className="btn btn-primary" disabled={groupLimitReached} title={groupLimitReached ? `Your plan allows up to ${maxGroups} failover group${maxGroups === 1 ? '' : 's'}.` : undefined} onClick={() => setShowCreate(true)}><Plus size={17} /> Create failover group</button></>} />
    <div className="failover-healthline"><span className={`health-indicator ${healthQuery.isError ? 'is-down' : healthQuery.data ? 'is-up' : ''}`} /><span>{healthQuery.isLoading ? 'Checking service status…' : healthQuery.isError ? 'Service status unavailable' : 'Failover service operational'}</span><span className="healthline-divider" />Independent of domain expiry monitoring</div>
    <p className="failover-reachability-notice small" data-testid="text-reachability-notice"><CircleAlert size={14} /> Default health checks measure server availability only. Use the Indonesia checker (or “Check from Indonesia” inside a group) for Indonesian ISP/DNS visibility; IN, VN, and MY regional detection are not connected yet.</p>
    {error && <Alert kind="danger" action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => { summaryQuery.refetch(); groupsQuery.refetch(); }}>Try again</button>}>{errorMessage(error, 'Failover data could not be loaded.')}</Alert>}
    {groupLimitReached && <p className="muted small">Your plan allows up to {maxGroups} failover group{maxGroups === 1 ? '' : 's'}. Delete an existing group or upgrade your plan to add another.</p>}
    {!error && summary && <div className="failover-metrics" aria-label="Failover summary">
      <Metric label="Groups" value={summary.groupCount} note={`${summary.enabledGroupCount} enabled`} />
      <Metric label="Servers available" value={summary.healthyTargetCount} note="Across your groups" tone="metric-good" />
      <Metric label="Servers unavailable" value={summary.unhealthyTargetCount} note="Review destinations" tone={summary.unhealthyTargetCount ? 'metric-warn' : ''} />
      <Metric label="Checks today" value={summary.checksToday} note="Server availability checks" />
    </div>}
    <section className="card failover-section">
      <div className="card-head failover-section-head"><div><span className="failover-kicker">Your routes</span><h2>Failover groups <span className="faint">({groups.length})</span></h2></div><span className="failover-section-aside"><ShieldCheck size={16} /> Account-owned</span></div>
      {groupsQuery.isError && !summary ? <div className="failover-inline-error">Groups couldn’t be loaded. <button type="button" onClick={() => groupsQuery.refetch()}>Retry</button></div> : groups.length === 0 ? <Empty icon={Globe2} title="No failover groups yet" action={<button type="button" className="btn btn-primary btn-sm" onClick={() => setShowCreate(true)}><Plus size={15} /> Create your first group</button>}>A failover group gives you one public link and multiple destinations. If a destination becomes unhealthy, visitors can be routed to another.</Empty> : <div className="failover-groups">
        {groups.map((group, index) => <article className="failover-group-row" key={group.id} data-testid={`card-failover-group-${group.id}`}>
          <div className="group-ordinal">{String(index + 1).padStart(2, '0')}</div>
          <div className="group-overview"><div className="group-title-line"><Link className="group-title" to={`/domains/failover/${group.id}`}>{group.name}<ChevronRight size={16} /></Link><HealthPill enabled={group.enabled} health={group.healthyTargetCount === group.targetCount && group.targetCount ? 'healthy' : group.healthyTargetCount ? 'unknown' : 'unhealthy'} /></div><div className="group-meta"><span><Link2 size={13} /> /r/{group.slug}</span><span><SlidersHorizontal size={13} /> {group.strategy === 'priority' ? 'Priority' : 'Round robin'}</span><span><Activity size={13} /> {group.healthyTargetCount}/{group.targetCount} servers available</span></div></div>
          <div className="group-last-check"><span>Last checked</span><strong>{ago(group.lastCheckedAt)}</strong></div>
          <div className="group-row-actions"><Link to={`/domains/failover/${group.id}`} className="btn btn-secondary btn-sm">Manage</Link><button type="button" className="btn btn-ghost btn-icon" title={`Delete ${group.name}`} aria-label={`Delete ${group.name}`} onClick={() => setDeleting(group)}><Trash2 size={16} /></button></div>
        </article>)}
      </div>}
    </section>
    <section className="failover-lower-grid">
      <div className="card failover-info-card"><div className="failover-info-icon"><Link2 size={19} /></div><div><span className="failover-kicker">Public links</span><h3>One link, healthy destinations</h3><p>Share <code>/r/your-slug</code>. The link resolves to an enabled, healthy destination in this group (and forwards incoming paths &amp; query strings).</p></div></div>
      <div className="card failover-info-card"><div className="failover-info-icon info-muted"><Clock3 size={19} /></div><div><span className="failover-kicker">Separate monitoring</span><h3>Expiry tracking stays as-is</h3><p>Failover targets and availability checks are separate from your domain registrations and renewal reminders.</p><Link to="/domains" className="small">Go to domain expiry monitor <ArrowLeft size={13} className="arrow-forward" /></Link></div></div>
    </section>
    <GlobalFallbackPoolCard />
    {showCreate && <GroupForm onClose={() => setShowCreate(false)} />}
    <ConfirmDialog open={Boolean(deleting)} title={`Delete ${deleting?.name || 'group'}?`} confirmLabel={deleteGroup.isPending ? 'Deleting…' : 'Delete group'} danger onConfirm={remove} onCancel={() => !deleteGroup.isPending && setDeleting(null)}>This removes the failover group, all its destinations, and its check history. Existing public links will stop resolving.</ConfirmDialog>
  </div>;
}

function TargetEditor({ groupId, target, onClose }) {
  const toast = useToast();
  const client = useQueryClient();
  const update = useUpdateRotationTarget();
  const [label, setLabel] = useState(target?.label || '');
  const [url, setUrl] = useState(target?.url || '');
  const [priority, setPriority] = useState(target?.priority || 1);
  const [formError, setFormError] = useState('');
  const save = (e) => {
    e.preventDefault();
    setFormError('');
    if (!/^https?:\/\//i.test(url)) return setFormError('Use a destination beginning with http:// or https://.');
    update.mutate({ groupId, targetId: target.id, data: { label: label.trim(), url: url.trim(), priority: Number(priority) } }, {
      onSuccess: async () => {
        await Promise.all([client.invalidateQueries({ queryKey: getGetRotationGroupQueryKey(groupId) }), client.invalidateQueries({ queryKey: getGetRotationSummaryQueryKey() }), client.invalidateQueries({ queryKey: getListRotationChecksQueryKey(groupId) })]);
        toast.success('Destination updated.');
        onClose();
      },
      onError: (err) => setFormError(errorMessage(err, 'Could not update destination.')),
    });
  };
  return <div className="failover-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !update.isPending) onClose(); }}><section className="failover-modal compact-modal" role="dialog" aria-modal="true" aria-labelledby="target-edit-title">
    <div className="failover-modal-head"><div><span className="failover-kicker">Destination</span><h2 id="target-edit-title">Edit destination</h2></div><button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={19} /></button></div>
    <form className="failover-form" onSubmit={save}><Field label="Destination URL" htmlFor="target-edit-url"><input id="target-edit-url" className="input" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} /></Field><Field label="Label" htmlFor="target-edit-label"><input id="target-edit-label" className="input" required maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} /></Field><Field label="Priority" htmlFor="target-edit-priority" help="Lower numbers are preferred first in priority strategy."><input id="target-edit-priority" className="input" type="number" min="1" max="100" value={priority} onChange={(e) => setPriority(e.target.value)} /></Field>{formError && <div className="failover-form-error" role="alert"><CircleAlert size={16} />{formError}</div>}<div className="row row-between failover-modal-actions"><button type="button" className="btn btn-ghost" onClick={onClose} disabled={update.isPending}>Cancel</button><button type="submit" className="btn btn-primary" disabled={update.isPending}>{update.isPending && <span className="spinner" />} Save destination</button></div></form>
  </section></div>;
}

function GroupSettings({ group, onClose }) {
  const toast = useToast();
  const client = useQueryClient();
  const update = useUpdateRotationGroup();
  const [name, setName] = useState(group.name);
  const [strategy, setStrategy] = useState(group.strategy);
  const [entryDomain, setEntryDomain] = useState(group.entryDomain || '');
  const [countries, setCountries] = useState(() => COUNTRY_CODES.filter((c) => (group.monitoringCountries || []).includes(c)));
  const [formError, setFormError] = useState('');
  const submit = (e) => {
    e.preventDefault();
    setFormError('');
    if (countries.length === 0) return setFormError(COUNTRY_REQUIRED_MESSAGE);
    update.mutate({ groupId: group.id, data: { name: name.trim(), strategy, entryDomain: entryDomain.trim() || null, monitoringCountries: countries } }, {
      onSuccess: async () => {
        await Promise.all([client.invalidateQueries({ queryKey: getGetRotationGroupQueryKey(group.id) }), client.invalidateQueries({ queryKey: getListRotationGroupsQueryKey() }), client.invalidateQueries({ queryKey: getGetRotationSummaryQueryKey() })]);
        toast.success('Group settings saved.');
        onClose();
      },
      onError: (err) => setFormError(errorMessage(err, 'Could not save settings.')),
    });
  };
  return <div className="failover-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !update.isPending) onClose(); }}><section className="failover-modal compact-modal" role="dialog" aria-modal="true" aria-labelledby="group-settings-title">
    <div className="failover-modal-head"><div><span className="failover-kicker">Configuration</span><h2 id="group-settings-title">Group settings</h2></div><button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={19} /></button></div>
    <form className="failover-form" onSubmit={submit}><Field label="Group name" htmlFor="group-settings-name"><input id="group-settings-name" className="input" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></Field><div className="field"><span className="label">Routing strategy</span><select className="select" value={strategy} onChange={(e) => setStrategy(e.target.value)}><option value="priority">Priority — prefer destinations in order</option><option value="round_robin">Round robin — rotate healthy destinations</option></select></div><Field label="Entry domain (optional)" htmlFor="group-settings-entry-domain" help="Changing or clearing this hostname removes its verification and stops entry-domain routing. Saving alone does not verify ownership or connect hosting. Live DNS/hosting setup requires separate approval."><input id="group-settings-entry-domain" data-testid="input-settings-entry-domain" className="input" maxLength={253} value={entryDomain} onChange={(e) => setEntryDomain(e.target.value)} placeholder="go.example.com" /></Field><CountryPicker idPrefix="settings-countries" value={countries} onChange={setCountries} invalid={formError === COUNTRY_REQUIRED_MESSAGE} /><p className="failover-readonly-slug"><Link2 size={14} /> Public slug can’t be changed: <code>{group.slug}</code></p>{formError && <div className="failover-form-error" role="alert"><CircleAlert size={16} />{formError}</div>}<div className="row row-between failover-modal-actions"><button type="button" className="btn btn-ghost" onClick={onClose} disabled={update.isPending}>Cancel</button><button type="submit" className="btn btn-primary" disabled={update.isPending}>{update.isPending && <span className="spinner" />} Save changes</button></div></form>
  </section></div>;
}

export function FailoverGroupDetail() {
  return <FailoverPlanGate><FailoverGroupDetailContent /></FailoverPlanGate>;
}

function FailoverGroupDetailContent() {
  const { user, limits } = useAuth();
  const { groupId: rawId } = useParams();
  const groupId = Number(rawId);
  const validId = Number.isInteger(groupId) && groupId > 0;
  const toast = useToast();
  const navigate = useNavigate();
  const client = useQueryClient();
  const detailQuery = useGetRotationGroup(groupId, { query: { enabled: validId, queryKey: getGetRotationGroupQueryKey(groupId), refetchInterval: 15000 } });
  const checksQuery = useListRotationChecks(groupId, { query: { enabled: validId, queryKey: getListRotationChecksQueryKey(groupId) } });
  const check = useCheckRotationGroup();
  const updateGroup = useUpdateRotationGroup();
  const addTarget = useAddRotationTarget();
  const updateTargetStatus = useUpdateRotationTarget();
  const deleteTarget = useDeleteRotationTarget();
  const deleteGroup = useDeleteRotationGroup();
  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [deletingTarget, setDeletingTarget] = useState(null);
  const [restoring, setRestoring] = useState(null);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
  const [targetFormError, setTargetFormError] = useState('');
  const [newTarget, setNewTarget] = useState({ url: '', label: '', priority: '1' });
  const [checkAfterAdd, setCheckAfterAdd] = useState(true);
  const [deepChecking, setDeepChecking] = useState(false);
  const [checksOpen, setChecksOpen] = useState(() => {
    try { return window.localStorage.getItem('failover-checks-open') === '1'; } catch { return false; }
  });
  const toggleChecksOpen = () => setChecksOpen((prev) => {
    const next = !prev;
    try { window.localStorage.setItem('failover-checks-open', next ? '1' : '0'); } catch { /* ignore */ }
    return next;
  });
  const [regionalOpen, setRegionalOpen] = useState(() => {
    try { return window.localStorage.getItem('failover-regional-open') === '1'; } catch { return false; }
  });
  const toggleRegionalOpen = () => setRegionalOpen((prev) => {
    const next = !prev;
    try { window.localStorage.setItem('failover-regional-open', next ? '1' : '0'); } catch { /* ignore */ }
    return next;
  });
  const [idProbe, setIdProbe] = useState({ running: false, data: null, error: '', holdingTargetId: null });
  const [targetStats, setTargetStats] = useState({});
  const detail = detailQuery.data;
  const group = detail?.group;
  useEffect(() => {
    if (!validId) return;
    let cancelled = false;
    get(`/failover-extras/groups/${groupId}/stats`)
      .then((res) => { if (!cancelled && res?.stats) setTargetStats(res.stats); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [validId, groupId, group?.lastCheckedAt]);
  const maxTargets = user?.role === 'admin' ? 20 : (limits?.maxFailoverTargets ?? 2);
  const checkIntervalMinutes = user?.role === 'admin' ? 5 : (limits?.failoverCheckIntervalMinutes ?? 15);
  useTitle(group ? `${group.name} failover` : 'Failover group');
  const targets = useMemo(() => [...(detail?.targets || [])].sort((a, b) => a.priority - b.priority), [detail?.targets]);
  const latestChecks = checksQuery.data || detail?.checks || [];
  const activeTarget = targets.find((target) => target.id === group?.activeTargetId);
  const invalidateDetail = async () => Promise.all([
    client.invalidateQueries({ queryKey: getGetRotationGroupQueryKey(groupId) }),
    client.invalidateQueries({ queryKey: getListRotationChecksQueryKey(groupId) }),
    client.invalidateQueries({ queryKey: getListRotationGroupsQueryKey() }),
    client.invalidateQueries({ queryKey: getGetRotationSummaryQueryKey() }),
  ]);
  const toggleGroup = () => updateGroup.mutate({ groupId, data: { enabled: !group.enabled } }, { onSuccess: async () => { await invalidateDetail(); toast.success(`Group ${group.enabled ? 'paused' : 'enabled'}.`); }, onError: (err) => toast.error(errorMessage(err, 'Could not update group.')) });
  const runCheck = () => check.mutate({ groupId }, { onSuccess: async (result) => { await invalidateDetail(); toast.success(`Checked ${result.checkedCount} destination server${result.checkedCount === 1 ? '' : 's'}; ${result.healthyCount} responding.`); }, onError: (err) => toast.error(errorMessage(err, 'Health check failed.')) });
  const runDeepCheck = async () => {
    setDeepChecking(true);
    try {
      const result = await post(`/rotation-groups/${groupId}/check`, { deepCheck: true, retry: true });
      await invalidateDetail();
      toast.success(`Deep check finished: ${result.healthyCount}/${result.checkedCount} healthy (DNS, expired/parked, ISP block, Cloudflare, SSL & retry).`);
    } catch (err) {
      toast.error(err?.message || 'Deep health check failed.');
    } finally {
      setDeepChecking(false);
    }
  };
  const runIndonesiaGroupCheck = async () => {
    setIdProbe((prev) => ({ ...prev, running: true, error: '' }));
    try {
      const data = await post(`/regional-checks/indonesia/group/${groupId}`);
      setIdProbe({ running: false, data, error: '', holdingTargetId: null });
      const blockedCount = data.results.filter((r) => r.regionalStatus === 'likely_blocked').length;
      if (blockedCount > 0) {
        toast.info(`Indonesia probe found ${blockedCount} destination${blockedCount === 1 ? '' : 's'} likely blocked.`);
      } else {
        toast.success('Indonesia node probe complete.');
      }
    } catch (err) {
      setIdProbe((prev) => ({ ...prev, running: false, error: err?.message || 'Could not run Indonesian node check.' }));
    }
  };
  const holdBlockedTarget = async (item) => {
    let host = '';
    try { host = new URL(item.url).hostname; } catch { return; }
    setIdProbe((prev) => ({ ...prev, holdingTargetId: item.targetId }));
    try {
      await post('/regional-checks/indonesia/mark-blocked', {
        domains: [host],
        reason: `0/${item.idNodesResponded} Indonesian check-host.net nodes reached this target`,
      });
      await invalidateDetail();
      setIdProbe((prev) => ({
        ...prev,
        holdingTargetId: null,
        data: prev.data ? {
          ...prev.data,
          results: prev.data.results.map((r) => r.targetId === item.targetId ? { ...r, heldUnavailable: true } : r),
        } : null,
      }));
      toast.success(`${item.label} placed on hold and traffic rotated.`);
    } catch (err) {
      setIdProbe((prev) => ({ ...prev, holdingTargetId: null }));
      toast.error(err?.message || 'Could not hold target.');
    }
  };
  const add = (e) => {
    e.preventDefault();
    setTargetFormError('');
    if (!/^https?:\/\//i.test(newTarget.url.trim())) return setTargetFormError('Use a destination beginning with http:// or https://.');
    addTarget.mutate({ groupId, data: { url: newTarget.url.trim(), label: newTarget.label.trim(), priority: Number(newTarget.priority), enabled: true } }, {
      onSuccess: async () => {
        setAddOpen(false);
        setNewTarget({ url: '', label: '', priority: String(targets.length + 2) });
        if (checkAfterAdd) {
          try {
            const res = await post(`/rotation-groups/${groupId}/check`, { deepCheck: true, retry: true });
            toast.success(`Destination added and checked (${res.healthyCount}/${res.checkedCount} healthy).`);
          } catch {
            toast.success('Destination added.');
          }
        } else {
          toast.success('Destination added.');
        }
        await invalidateDetail();
      },
      onError: (err) => setTargetFormError(errorMessage(err, 'Could not add destination.')),
    });
  };
  const toggleTarget = (target) => updateTargetStatus.mutate({ groupId, targetId: target.id, data: { enabled: !target.enabled } }, { onSuccess: async () => { await invalidateDetail(); toast.success(`${target.label} ${target.enabled ? 'paused' : 'enabled'}.`); }, onError: (err) => toast.error(errorMessage(err, 'Could not update destination.')) });
  const restoreTarget = () => restoring && updateTargetStatus.mutate({ groupId, targetId: restoring.id, data: { clearTelegramFailure: true } }, { onSuccess: async () => { await invalidateDetail(); toast.success(`${restoring.label} released. It is used again once server checks pass.`); setRestoring(null); }, onError: (err) => toast.error(errorMessage(err, 'Could not restore destination.')) });
  const moveTarget = async (target, index, direction) => {
    const targetAt = targets[index + direction];
    if (!targetAt) return;
    const reordered = [...targets];
    reordered.splice(index, 1);
    reordered.splice(index + direction, 0, target);
    try {
      for (let i = 0; i < reordered.length; i++) {
        const expectedPriority = i + 1;
        if (reordered[i].priority !== expectedPriority) {
          await updateTargetStatus.mutateAsync({ groupId, targetId: reordered[i].id, data: { priority: expectedPriority } });
        }
      }
      await invalidateDetail();
      toast.success('Destinations reordered.');
    } catch (err) {
      toast.error(errorMessage(err, 'Could not reorder destinations.'));
    }
  };
  const removeTarget = () => deletingTarget && deleteTarget.mutate({ groupId, targetId: deletingTarget.id }, { onSuccess: async () => { await invalidateDetail(); toast.success('Destination removed.'); setDeletingTarget(null); }, onError: (err) => toast.error(errorMessage(err, 'Could not remove destination.')) });
  const removeGroup = () => deleteGroup.mutate({ groupId }, { onSuccess: async () => { await Promise.all([client.invalidateQueries({ queryKey: getListRotationGroupsQueryKey() }), client.invalidateQueries({ queryKey: getGetRotationSummaryQueryKey() })]); toast.success('Failover group deleted.'); navigate('/domains/failover'); }, onError: (err) => toast.error(errorMessage(err, 'Could not delete group.')) });
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(`${window.location.origin}/r/${group.slug}`); toast.success('Public link copied.'); }
    catch { toast.error('Clipboard access is unavailable. Copy the link from the field.'); }
  };
  if (!validId) return <div className="page"><Alert kind="danger">That failover group link is invalid.</Alert><Link className="btn btn-secondary mt-2" to="/domains/failover">Back to failover</Link></div>;
  if (detailQuery.isLoading) return <div className="page"><div className="failover-skeleton"><div /><div /><div /></div></div>;
  if (detailQuery.error || !detail) return <div className="page"><Alert kind="danger" action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => detailQuery.refetch()}>Try again</button>}>{errorMessage(detailQuery.error, 'This failover group could not be found.')}</Alert><Link className="btn btn-secondary mt-2" to="/domains/failover"><ArrowLeft size={15} /> All failover groups</Link></div>;
  const publicHref = `${window.location.origin}/r/${group.slug}`;
  return <div className="page failover-page">
    <div className="failover-breadcrumb"><Link to="/domains">Domains</Link><ChevronRight size={14} /><Link to="/domains/failover">Failover</Link><ChevronRight size={14} /><span>{group.name}</span></div>
    <div className="failover-detail-head">
       <div><Link className="failover-back-link" to="/domains/failover"><ArrowLeft size={15} /> All groups</Link><div className="failover-detail-title"><div><span className="failover-kicker">Failover group</span><h1>{group.name}</h1></div><HealthPill enabled={group.enabled} health={group.healthyTargetCount ? 'healthy' : 'unhealthy'} /></div><div className="failover-meta-line"><span><SlidersHorizontal size={14} />{group.strategy === 'priority' ? 'Priority routing' : 'Round robin'}</span><span><Activity size={14} />{group.healthyTargetCount} of {group.targetCount} servers available</span><span><Clock3 size={14} />Checked {ago(group.lastCheckedAt).toLowerCase()}</span><span><RefreshCw size={14} />Auto-check every {checkIntervalMinutes}m</span></div></div>
      <div className="failover-detail-actions"><button type="button" className="btn btn-secondary" onClick={() => setSettingsOpen(true)}>Settings</button><button type="button" className={`btn ${group.enabled ? 'btn-secondary' : 'btn-primary'}`} disabled={updateGroup.isPending} onClick={toggleGroup}>{updateGroup.isPending ? <span className="spinner" /> : null}{group.enabled ? 'Pause group' : 'Enable group'}</button><button type="button" className="btn btn-secondary" onClick={runDeepCheck} disabled={deepChecking || check.isPending} data-testid="button-deep-check">{deepChecking ? <LoaderCircle size={16} className="failover-rotate" /> : <ShieldCheck size={16} />} Deep check</button><button type="button" className="btn btn-primary" onClick={runCheck} disabled={check.isPending || deepChecking}>{check.isPending ? <LoaderCircle size={16} className="failover-rotate" /> : <RefreshCw size={16} />} Check server availability</button></div>
    </div>
    <div className="failover-detail-grid">
      <section className="card failover-targets-card"><div className="card-head failover-section-head"><div><span className="failover-kicker">Routing order</span><h2>Destinations <span className="faint">({targets.length})</span></h2></div><button type="button" className="btn btn-secondary btn-sm" title={targets.length >= maxTargets ? `Your plan allows up to ${maxTargets} destinations in this group.` : undefined} onClick={() => { setTargetFormError(''); setAddOpen((v) => !v); }} disabled={targets.length >= maxTargets}><Plus size={15} /> Add destination</button></div>
        {activeTarget && <div className="failover-active-target"><span className="active-marker"><Check size={14} /></span><div><small>Currently selected</small><strong>{activeTarget.label}</strong><span>{activeTarget.url}</span></div><span className="active-live">Serving</span></div>}
        {targets.length === 0 ? <Empty title="No destinations configured" action={<button type="button" className="btn btn-primary btn-sm" onClick={() => setAddOpen(true)}><Plus size={15} /> Add destination</button>}>Add at least two destinations for reliable failover.</Empty> : <div className="failover-target-list">{targets.map((target, index) => <article key={target.id} className={`failover-target-row ${target.id === group.activeTargetId ? 'is-active' : ''}`} data-testid={`row-failover-target-${target.id}`}>
          <div className="target-order">{String(index + 1).padStart(2, '0')}<span>{target.priority === 1 ? 'Top priority' : `Priority ${target.priority}`}</span></div>
          <div className="target-main"><div className="target-name-line"><strong>{target.label}</strong>{target.telegramUnavailable ? <span className="failover-health health-telegram" data-testid={`status-telegram-hold-${target.id}`}><i />Telegram reported unavailable</span> : <HealthPill health={target.health} enabled={target.enabled} />}{target.id === group.activeTargetId && <span className="active-tag">Active</span>}</div><a href={target.url} className="target-url" target="_blank" rel="noreferrer"><span>{target.url}</span><ExternalLink size={13} /></a><div className="target-stats"><span>{target.httpStatus ? `HTTP ${target.httpStatus}` : 'No response'}</span><span>{target.responseTimeMs != null ? `${target.responseTimeMs} ms` : '— ms'}</span><span>Checked {ago(target.lastCheckedAt).toLowerCase()}</span>{(() => { const st = targetStats[target.url]; if (!st || (!st.hits && !st.blocks)) return null; return <span data-testid={`stats-target-${target.id}`}>Hits: <strong>{st.hits}</strong> · Skipped: <strong>{st.blocks}</strong></span>; })()}</div>{target.lastError && <div className="target-last-error"><CircleAlert size={13} />{target.lastError}</div>}{target.telegramUnavailable && <div className="target-telegram-hold" data-testid={`text-telegram-reason-${target.id}`}><Send size={13} /><span>Held by Telegram report{target.telegramReportedAt ? ` · ${dateTime(target.telegramReportedAt)}` : ''}{target.telegramReason ? ` · ${target.telegramReason}` : ''}. Excluded from routing regardless of server checks.</span><button type="button" className="btn btn-secondary btn-sm" data-testid={`button-restore-target-${target.id}`} disabled={updateTargetStatus.isPending} onClick={() => setRestoring(target)}><RotateCcw size={14} /> Restore destination</button></div>}</div>
          <div className="target-controls"><button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Move ${target.label} up`} title="Move up" disabled={index === 0 || updateTargetStatus.isPending} onClick={() => moveTarget(target, index, -1)}><ArrowUp size={15} /></button><button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Move ${target.label} down`} title="Move down" disabled={index === targets.length - 1 || updateTargetStatus.isPending} onClick={() => moveTarget(target, index, 1)}><ArrowDown size={15} /></button><button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Edit ${target.label}`} title="Edit" onClick={() => setEditTarget(target)}><SlidersHorizontal size={15} /></button><button type="button" className={`btn btn-ghost btn-sm target-enable ${target.enabled ? '' : 'is-paused'}`} onClick={() => toggleTarget(target)} disabled={updateTargetStatus.isPending}>{target.enabled ? 'Pause' : 'Enable'}</button><button type="button" className="btn btn-ghost btn-icon btn-sm target-delete" aria-label={`Remove ${target.label}`} title={targets.length <= 1 ? 'At least 1 destination required — add another or delete the group' : 'Remove'} disabled={targets.length <= 1 || deleteTarget.isPending} onClick={() => setDeletingTarget(target)}><Trash2 size={15} /></button></div>
        </article>)}</div>}
        {targets.length <= 1 && <p className="muted small" style={{ padding: '0 20px 14px', margin: 0 }}>A group keeps at least 1 destination. Use the edit (sliders) icon to replace it, add another domain, or delete the group.</p>}
        {addOpen && <form className="failover-add-target" onSubmit={add}><div className="failover-add-title"><strong>Add destination</strong><button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => setAddOpen(false)} aria-label="Close"><X size={16} /></button></div><div className="failover-add-grid"><Field label="URL" htmlFor="new-target-url"><input id="new-target-url" className="input" type="url" required placeholder="https://backup.example.com" value={newTarget.url} onChange={(e) => setNewTarget((v) => ({ ...v, url: e.target.value }))} /></Field><Field label="Label" htmlFor="new-target-label"><input id="new-target-label" className="input" required maxLength={100} placeholder="Backup" value={newTarget.label} onChange={(e) => setNewTarget((v) => ({ ...v, label: e.target.value }))} /></Field><Field label="Priority" htmlFor="new-target-priority"><input id="new-target-priority" className="input" type="number" min="1" max="100" value={newTarget.priority} onChange={(e) => setNewTarget((v) => ({ ...v, priority: e.target.value }))} /></Field></div><label className="small muted row" style={{ gap: 8, alignItems: 'center' }}><input type="checkbox" checked={checkAfterAdd} onChange={(e) => setCheckAfterAdd(e.target.checked)} /> Run a deep health check immediately after adding</label>{targetFormError && <div className="failover-form-error" role="alert"><CircleAlert size={16} />{targetFormError}</div>}<div className="row" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn btn-ghost btn-sm" onClick={() => setAddOpen(false)}>Cancel</button><button type="submit" className="btn btn-primary btn-sm" disabled={addTarget.isPending}>{addTarget.isPending && <span className="spinner" />} Add destination</button></div></form>}
      </section>
      <aside className="failover-side-stack">
        <EntryDomainCard group={group} />
        <section className="card failover-share-card"><span className="failover-kicker">{group.entryDomainStatus === 'verified' ? 'Fallback /r/ link' : 'Public failover link'}</span><h3>{group.entryDomainStatus === 'verified' ? 'Backup resolver URL' : 'Share this route'}</h3><p>{group.entryDomainStatus === 'verified' ? 'Your verified entry domain is the main link above. This /r/ link stays available as a backup.' : 'Visitors are sent to an enabled destination that has passed its latest health check and is not held by a Telegram report. If none qualify, the link fails closed.'}</p><div className="failover-copy-field"><Link2 size={15} /><input readOnly value={publicHref} aria-label="Public failover link" /><button type="button" onClick={copyLink} aria-label="Copy public link"><Copy size={15} /></button></div><a href={publicHref} target="_blank" rel="noreferrer" className="failover-open-link">Open public link <ExternalLink size={13} /></a></section>
        <section className="card failover-check-card"><button type="button" className="card-head failover-check-toggle" aria-expanded={checksOpen} onClick={toggleChecksOpen}><h3>Recent server availability checks</h3><span className="failover-check-toggle-right"><span className="check-count">{latestChecks.length}</span><ChevronDown size={16} className={`failover-check-chevron ${checksOpen ? 'is-open' : ''}`} aria-hidden="true" /></span></button>{checksOpen && <div className="failover-check-body"><p className="failover-reachability-notice small" style={{ padding: '10px 17px 0', margin: 0 }}><CircleAlert size={14} /> These checks test whether each server responds. They do not test access from selected countries or ISPs.</p>{checksQuery.isError && <div className="failover-inline-error">Couldn’t load check history. <button type="button" onClick={() => checksQuery.refetch()}>Retry</button></div>}{checksQuery.isLoading ? <div className="failover-check-loading"><div /><div /><div /></div> : latestChecks.length ? <div className="failover-check-list">{latestChecks.slice(0, 8).map((item) => <div className="failover-check-entry" key={item.id}><span className={`check-dot check-${item.health}`} /><div className="check-entry-main"><strong>{item.targetUrl}</strong><span>{ago(item.checkedAt)}{item.httpStatus ? ` · HTTP ${item.httpStatus}` : ''}{item.responseTimeMs != null ? ` · ${item.responseTimeMs} ms` : ''}</span>{item.error && <small>{item.error}</small>}</div><span className={`check-health-label check-${item.health}`}>{item.health}</span></div>)}</div> : <div className="failover-check-empty"><Activity size={18} /><span>No server availability checks yet</span><small>Run a check to see whether destination servers respond.</small></div>}</div>}</section>
        <section className="card failover-check-card" data-testid="card-monitoring-countries"><button type="button" className="card-head failover-check-toggle" aria-expanded={regionalOpen} onClick={toggleRegionalOpen}><div style={{ minWidth: 0 }}><span className="failover-kicker">Monitoring countries</span><h3 style={{ marginTop: 3 }}>Regional checks</h3>{!regionalOpen && <span className="muted small" style={{ display: 'block', marginTop: 2 }}>{group.monitoringCountries?.length ? countryNames(group.monitoringCountries).join(', ') : 'No countries selected'}</span>}</div><span className="failover-check-toggle-right"><ChevronDown size={16} className={`failover-check-chevron ${regionalOpen ? 'is-open' : ''}`} aria-hidden="true" /></span></button>{regionalOpen && <div style={{ padding: '14px 18px 18px' }}><div className="failover-copy-field" style={{ marginTop: 0 }}><Globe2 size={15} /><span data-testid="text-monitoring-countries">{group.monitoringCountries?.length ? countryNames(group.monitoringCountries).join(', ') : 'No countries selected'}</span></div><p className="muted small">{REGIONAL_NOT_CONNECTED}{!group.monitoringCountries?.length && ' Open Settings to choose at least one country.'}</p><div className="row" style={{ gap: 8, marginTop: 12, flexWrap: 'wrap' }}><button type="button" className="btn btn-secondary btn-sm" onClick={runIndonesiaGroupCheck} disabled={idProbe.running} data-testid="button-check-indonesia-group">{idProbe.running ? <LoaderCircle size={14} className="failover-rotate" /> : <Globe2 size={14} />}{idProbe.running ? 'Checking ID nodes…' : 'Check from Indonesia'}</button><Link to="/domains/failover/indonesia" className="btn btn-ghost btn-sm">Bulk checker</Link></div>{idProbe.error && <div className="failover-form-error mt-2" role="alert"><CircleAlert size={14} />{idProbe.error}</div>}{idProbe.data && <div className="id-group-probe-list" data-testid="id-group-probe-results">{idProbe.data.results.map((item) => { const labelMap = { reachable: 'Reachable', likely_blocked: 'Likely blocked', unreachable: 'Unreachable', inconclusive: 'Inconclusive' }; const times = item.nodes.filter((n) => n.responseTimeMs != null).map((n) => `${n.node.split('.')[0]}: ${n.ok ? `${n.responseTimeMs}ms` : 'fail'}`); return <div className="id-group-probe-row" key={item.targetId}><div className="id-group-probe-top"><strong>{item.label}</strong><span className={`id-status-pill status-${item.regionalStatus}`}>{labelMap[item.regionalStatus] || item.regionalStatus}</span></div><div className="muted small">{item.idNodesResponded > 0 ? `${item.idNodesUp}/${item.idNodesResponded} ID node(s) up` : 'No ID nodes responded'}{times.length ? ` · ${times.join(', ')}` : ''}{item.error ? ` · ${item.error}` : ''}</div>{item.regionalStatus === 'likely_blocked' && !item.heldUnavailable && <button type="button" className="btn btn-secondary btn-sm mt-1" style={{ width: 'fit-content' }} disabled={idProbe.holdingTargetId === item.targetId} onClick={() => holdBlockedTarget(item)}><ShieldAlert size={13} /> Hold &amp; rotate</button>}{item.heldUnavailable && <span className="small muted">Currently held out of routing.</span>}</div>; })}</div>}</div>}</section>
        <button type="button" className="failover-delete-group" onClick={() => setConfirmDeleteGroup(true)}><Trash2 size={15} /> Delete this group</button>
      </aside>
    </div>
    <div className="failover-strategy-note"><span className="strategy-note-mark"><Activity size={16} /></span><p><strong>{group.strategy === 'priority' ? 'Priority routing' : 'Round robin routing'}.</strong> {group.strategy === 'priority' ? 'The lowest priority number is preferred; unavailable destinations are skipped.' : 'Traffic rotates across enabled, healthy destinations.'} {targets.length < 2 && 'Add at least two destinations for effective failover.'}</p></div>
    {editTarget && <TargetEditor groupId={groupId} target={editTarget} onClose={() => setEditTarget(null)} />}
    {settingsOpen && <GroupSettings group={group} onClose={() => setSettingsOpen(false)} />}
    <ConfirmDialog open={Boolean(deletingTarget)} title={`Remove ${deletingTarget?.label || 'destination'}?`} confirmLabel={deleteTarget.isPending ? 'Removing…' : 'Remove destination'} danger onConfirm={removeTarget} onCancel={() => !deleteTarget.isPending && setDeletingTarget(null)}>This destination will be removed from the group. A group must keep at least one destination.</ConfirmDialog>
    <ConfirmDialog open={Boolean(restoring)} title={`Restore ${restoring?.label || 'destination'}?`} confirmLabel={updateTargetStatus.isPending ? 'Restoring…' : 'Restore destination'} onConfirm={restoreTarget} onCancel={() => !updateTargetStatus.isPending && setRestoring(null)}>This clears the Telegram unavailable hold only. The destination is routed to again once it is enabled and passes a fresh server check. A new trusted DOWN report will hold it again.</ConfirmDialog>
    <ConfirmDialog open={confirmDeleteGroup} title={`Delete ${group.name}?`} confirmLabel={deleteGroup.isPending ? 'Deleting…' : 'Delete group'} danger onConfirm={removeGroup} onCancel={() => !deleteGroup.isPending && setConfirmDeleteGroup(false)}>This removes all destinations and check history. Public links for this group will stop resolving.</ConfirmDialog>
  </div>;
}

function toSafeHttpUrl(raw) {
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : '';
  } catch {
    return '';
  }
}

async function probeMirrorFromBrowser(url, timeoutMs = 3500) {
  let origin = '';
  try { origin = new URL(url).origin; } catch { return false; }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetch(`${origin}/favicon.ico?_r=${Date.now()}`, {
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    return true;
  } catch {
    // Fallback image probe when fetch is blocked by a browser extension or policy
    return await new Promise((resolve) => {
      const img = new Image();
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(imgTimer);
        img.onload = null;
        img.onerror = null;
        resolve(ok);
      };
      const imgTimer = setTimeout(() => finish(false), timeoutMs);
      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      img.src = `${origin}/favicon.ico?_i=${Date.now()}`;
    });
  } finally {
    clearTimeout(timer);
  }
}

function sendVisitorBeacon(slug, payload) {
  const endpoint = `/api/r/${encodeURIComponent(slug)}/beacon`;
  const body = JSON.stringify(payload);
  try {
    if (typeof navigator?.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon(endpoint, blob)) return;
    }
  } catch { /* fall through to keepalive fetch */ }
  try {
    void fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true });
  } catch { /* best-effort telemetry */ }
}

export function PublicFailoverResolver() {
  const params = useParams();
  const slug = params.slug || '';
  const subPath = params['*'] || '';
  const safeSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
  const [probeState, setProbeState] = useState({
    status: safeSlug ? 'loading' : 'unavailable',
    groupName: '',
    candidates: [],
    selectedUrl: '',
    useLegacyFallback: false,
  });

  useEffect(() => {
    if (!safeSlug) return;
    let cancelled = false;
    (async () => {
      try {
        const qs = new URLSearchParams(window.location.search || '');
        if (subPath) qs.set('path', subPath);
        const querySuffix = qs.toString() ? `?${qs.toString()}` : '';
        const res = await fetch(`/api/r/${encodeURIComponent(slug)}/candidates${querySuffix}`, { cache: 'no-store' });
        if (cancelled) return;
        if (res.status === 404) {
          setProbeState({ status: 'unavailable', groupName: '', candidates: [], selectedUrl: '', useLegacyFallback: false });
          return;
        }
        if (!res.ok) {
          setProbeState((prev) => ({ ...prev, status: 'legacy', useLegacyFallback: true }));
          return;
        }
        const data = await res.json();
        const safeCandidates = (Array.isArray(data?.candidates) ? data.candidates : [])
          .map((item) => ({
            url: toSafeHttpUrl(item?.url),
            baseUrl: toSafeHttpUrl(item?.baseUrl || item?.url),
            label: String(item?.label || ''),
            isFallback: Boolean(item?.isFallback),
          }))
          .filter((item) => Boolean(item.url));
        if (!safeCandidates.length) {
          setProbeState({ status: 'unavailable', groupName: data?.groupName || '', candidates: [], selectedUrl: '', useLegacyFallback: false });
          return;
        }
        setProbeState({
          status: 'probing',
          groupName: data?.groupName || '',
          candidates: safeCandidates,
          selectedUrl: '',
          useLegacyFallback: false,
        });
        const skipped = [];
        for (const candidate of safeCandidates) {
          const ok = await probeMirrorFromBrowser(candidate.url, 3500);
          if (cancelled) return;
          if (ok) {
            sendVisitorBeacon(slug, { active: candidate.baseUrl || candidate.url, blocked: skipped });
            setProbeState((prev) => ({ ...prev, status: 'redirecting', selectedUrl: candidate.url }));
            window.location.replace(candidate.url);
            return;
          }
          skipped.push(candidate.baseUrl || candidate.url);
        }
        if (skipped.length) sendVisitorBeacon(slug, { blocked: skipped });
        setProbeState((prev) => ({ ...prev, status: 'manual' }));
      } catch {
        if (!cancelled) {
          setProbeState((prev) => ({ ...prev, status: 'legacy', useLegacyFallback: true }));
        }
      }
    })();
    return () => { cancelled = true; };
  }, [slug, subPath, safeSlug]);

  const resolutionQuery = useResolveRotationLink(slug, {
    query: {
      enabled: safeSlug && probeState.useLegacyFallback,
      queryKey: getResolveRotationLinkQueryKey(slug),
      retry: false,
    },
  });
  const legacyDestination = toSafeHttpUrl(resolutionQuery.data?.destinationUrl);
  useEffect(() => {
    if (probeState.useLegacyFallback && legacyDestination) {
      window.location.assign(legacyDestination);
    }
  }, [probeState.useLegacyFallback, legacyDestination]);

  const activeName = probeState.groupName || resolutionQuery.data?.groupName || '';
  useTitle(activeName ? `Redirecting · ${activeName}` : 'Opening failover link');

  if (probeState.status === 'redirecting' && probeState.selectedUrl) {
    return (
      <main className="failover-resolver">
        <div className="resolver-card">
          <span className="resolver-mark"><Check size={22} /></span>
          <span className="failover-kicker">Route verified from your network</span>
          <h1>Taking you to a healthy destination</h1>
          <p>Opening <strong>{activeName}</strong>…</p>
          <a href={probeState.selectedUrl}>Continue if you are not redirected <ExternalLink size={14} /></a>
        </div>
      </main>
    );
  }

  if (probeState.status === 'manual' && probeState.candidates.length > 0) {
    return (
      <main className="failover-resolver">
        <div className="resolver-card">
          <span className="resolver-mark"><Globe2 size={22} /></span>
          <span className="failover-kicker">Manual selection</span>
          <h1>Choose an available link</h1>
          <p>Automatic network checks did not receive a reply. Try opening one of the healthy destinations for <strong>{activeName}</strong> directly:</p>
          <div className="resolver-fallback-list">
            {probeState.candidates.map((candidate) => (
              <a key={candidate.url} href={candidate.url} className="resolver-fallback-link">
                <span>{candidate.label || 'Open destination'}{candidate.isFallback ? ' (backup)' : ''}</span>
                <small>{candidate.url.replace(/^https?:\/\//i, '')}</small>
                <ExternalLink size={14} />
              </a>
            ))}
          </div>
        </div>
      </main>
    );
  }

  if (probeState.useLegacyFallback && legacyDestination) {
    return (
      <main className="failover-resolver">
        <div className="resolver-card">
          <span className="resolver-mark"><Check size={22} /></span>
          <span className="failover-kicker">Route resolved</span>
          <h1>Taking you to a healthy destination</h1>
          <p>Opening <strong>{activeName}</strong>…</p>
          <a href={legacyDestination}>Continue if you are not redirected <ExternalLink size={14} /></a>
        </div>
      </main>
    );
  }

  const failed = !safeSlug
    || probeState.status === 'unavailable'
    || (probeState.useLegacyFallback && (resolutionQuery.isError || (!resolutionQuery.isLoading && resolutionQuery.data && !legacyDestination)));

  return (
    <main className="failover-resolver">
      <div className="resolver-card">
        <span className={`resolver-mark ${failed ? 'resolver-failed' : ''}`}>
          {failed ? <CircleAlert size={22} /> : <LoaderCircle size={22} className="failover-rotate" />}
        </span>
        <span className="failover-kicker">PDF Genius AI · failover</span>
        <h1>{failed ? 'This link is unavailable' : probeState.status === 'probing' ? 'Testing destinations from your network' : 'Finding a healthy destination'}</h1>
        <p>{failed ? 'This route may be disabled, missing, or have no healthy destinations right now.' : probeState.status === 'probing' ? `Picking the first reachable destination for ${activeName || 'this route'} directly from your connection.` : 'Checking the route and selecting an available destination.'}</p>
        {failed && <Link to="/" className="btn btn-secondary mt-2">Back to PDF Genius AI</Link>}
      </div>
    </main>
  );
}
