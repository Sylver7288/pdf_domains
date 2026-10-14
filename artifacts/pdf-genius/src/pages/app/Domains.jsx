import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BellRing, Crown, Globe, Pencil, Plus, RefreshCw, Search, Trash2, Upload } from 'lucide-react';
import { del, get, patch, post } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/AppContext.jsx';
import { timeAgo } from '../../lib/format.js';
import { Alert, ConfirmDialog, Empty, Field, Modal, PageHead, PageLoader } from '../../components/ui.jsx';
import { useTitle } from '../../components/layouts.jsx';
import { DaysBadge, formatDay } from '../../components/domainBits.jsx';


const FILTERS = [
  ['expired', 'Expired', 'danger'],
  ['critical', '7 days or less', 'danger'],
  ['soon', '30 days or less', 'warning'],
  ['ok', 'Later', 'success'],
  ['unknown', 'No date', ''],
];

const IMPORT_EXAMPLE = 'example.com\tActive\t2027-01-15\tClient pays\nmy-shop.co.id\nportfolio.dev, 2026-12-01, Personal';

function DomainForm({ initial, onSaved, onCancel }) {
  const toast = useToast();
  const editing = Boolean(initial);
  const [name, setName] = useState('');
  const [label, setLabel] = useState(initial?.label || '');
  const [notes, setNotes] = useState(initial?.notes || '');
  const [manual, setManual] = useState(initial?.manual || false);
  const [expiresOn, setExpiresOn] = useState(initial?.expiresOn || '');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});

  const submit = async (e) => {
    e.preventDefault();
    if (manual && !expiresOn) {
      setErrors({ expiresOn: 'Enter the expiry date, or choose to look it up automatically.' });
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      const res = editing
        ? await patch('/domains/' + initial.id, { label, notes, manual, ...(manual ? { expiresOn } : {}) })
        : await post('/domains', { name, label, notes, ...(manual ? { expiresOn } : {}) });
      if (res.lookupError) toast.error(res.lookupError);
      else toast.success(editing ? 'Saved ' + res.domain.name + '.' : 'Added ' + res.domain.name + (res.domain.expiresOn ? ', expires ' + formatDay(res.domain.expiresOn) + '.' : '.'));
      onSaved(res.domain);
    } catch (err) {
      if (err.fields) setErrors(err.fields);
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form id="domain-form" className="stack stack-md" onSubmit={submit}>
      {!editing && (
        <Field label="Domain" htmlFor="dm-name" error={errors.name} help="Paste a web address or type the name. www and https:// are removed for you.">
          <input id="dm-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="example.com" autoComplete="off" required autoFocus />
        </Field>
      )}
      <div className="grid grid-2">
        <Field label="Status (optional)" htmlFor="dm-label" error={errors.label}>
          <input id="dm-label" className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Active, Parked, Client..." maxLength={60} />
        </Field>
        <Field label="Notes (optional)" htmlFor="dm-notes" error={errors.notes}>
          <input id="dm-notes" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Registrar, owner, renewal plan" maxLength={300} />
        </Field>
      </div>
      <div className="field">
        <span className="label">Expiry date</span>
        <div className="choice-grid" role="group" aria-label="Expiry date">
          <button type="button" className="choice" aria-pressed={!manual} onClick={() => setManual(false)}>
            <span className="choice-title">Look it up</span>
            <span className="choice-desc">From the registry, re-checked automatically</span>
          </button>
          <button type="button" className="choice" aria-pressed={manual} onClick={() => setManual(true)}>
            <span className="choice-title">Enter it by hand</span>
            <span className="choice-desc">For domains the registry can't find</span>
          </button>
        </div>
      </div>
      {manual && (
        <Field label="Expires on" htmlFor="dm-date" error={errors.expiresOn}>
          <input id="dm-date" className="input" type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} required style={{ maxWidth: 220 }} />
        </Field>
      )}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy && <span className="spinner" />} {editing ? 'Save' : manual ? 'Add domain' : 'Add and look up'}
        </button>
      </div>
    </form>
  );
}

function ImportForm({ onDone, onCancel }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await post('/domains/import', { text });
      setResult(res);
      toast.success(`Added ${res.added} domain${res.added === 1 ? '' : 's'}. Missing dates are being looked up now.`);
      onDone();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    const problems = result.skipped.filter((s) => !s.added);
    const notes = result.skipped.filter((s) => s.added);
    return (
      <div className="stack stack-md">
        <Alert kind="success">Added {result.added} domain{result.added === 1 ? '' : 's'}. Dates that were missing are being looked up now, so refresh the list in a minute.</Alert>
        {[...problems, ...notes].length > 0 && (
          <div>
            <p className="semibold small mb-2">{problems.length} line{problems.length === 1 ? '' : 's'} skipped{notes.length ? `, ${notes.length} added with a note` : ''}:</p>
            <ul className="stack stack-sm small" style={{ maxHeight: 220, overflow: 'auto', paddingLeft: 18, margin: 0 }}>
              {[...problems, ...notes].map((s) => <li key={s.line + s.input}><span className="semibold">Line {s.line}</span> {s.input}: <span className="muted">{s.reason}</span></li>)}
            </ul>
          </div>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-primary" onClick={onCancel}>Done</button>
        </div>
      </div>
    );
  }

  return (
    <form className="stack stack-md" onSubmit={submit}>
      <p className="muted small" style={{ margin: 0 }}>
        Copy the rows from your Google Sheet or Excel file and paste them here, one domain per line. Put the domain first. A date in
        any other column is used as the expiry date, and the first other text becomes the status. A header row is skipped.
      </p>
      <Field label="Rows to import" htmlFor="dm-import">
        <textarea id="dm-import" className="textarea" rows={9} value={text} onChange={(e) => setText(e.target.value)} placeholder={IMPORT_EXAMPLE} required style={{ fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 13 }} />
      </Field>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>{busy && <span className="spinner" />} Import</button>
      </div>
    </form>
  );
}

export default function Domains() {
  useTitle('Domain monitor');
  const toast = useToast();
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState('');
  const [q, setQ] = useState('');
  const [modal, setModal] = useState(null); // 'add' | 'import' | { edit: domain }
  const [deleting, setDeleting] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [checking, setChecking] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await get('/domains'));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => {
    const c = { expired: 0, critical: 0, soon: 0, ok: 0, unknown: 0 };
    for (const d of data?.items || []) c[d.state]++;
    return c;
  }, [data]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.items || []).filter((d) => (!filter || d.state === filter) && (!needle || [d.name, d.label, d.notes, d.registrar].join(' ').toLowerCase().includes(needle)));
  }, [data, filter, q]);

  if (error) return <div className="page"><Alert kind="danger">{error.message}</Alert></div>;
  if (!data) return <PageLoader />;

  const { limit, settings } = data;
  const atLimit = limit.max !== -1 && limit.used >= limit.max;

  const refresh = async (d) => {
    setBusyId(d.id);
    try {
      const res = await post('/domains/' + d.id + '/refresh');
      if (res.lookupError) toast.error(res.lookupError);
      else if (res.renewed) toast.success(d.name + ' was renewed. It now expires ' + formatDay(res.domain.expiresOn) + '.');
      else toast.success(d.name + ' expires ' + formatDay(res.domain.expiresOn) + '.');
      load();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusyId(null);
    }
  };

  const remove = async () => {
    try {
      await del('/domains/' + deleting.id);
      toast.success('Removed ' + deleting.name + '.');
      setDeleting(null);
      load();
    } catch (e) {
      toast.error(e.message);
    }
  };

  const checkNow = async () => {
    setChecking(true);
    try {
      const r = await post('/domains/check', {});
      const parts = [r.checked ? `Looked up ${r.checked} domain${r.checked === 1 ? '' : 's'}` : 'Every date is up to date'];
      if (r.renewed) parts.push(`${r.renewed} renewed`);
      parts.push(r.alerts ? `${r.alerts} reminder${r.alerts === 1 ? '' : 's'} sent` : 'no reminders due');
      toast.success(parts.join(', ') + '.');
      load();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setChecking(false);
    }
  };

  const alertsOff = !settings.emailEnabled && !settings.telegramEnabled;

  return (
    <div className="page">
      <PageHead
        title="Domain monitor"
        subtitle="Know before a domain expires. Dates come straight from the registry, renewals are noticed automatically, and reminders go out by email or Telegram."
        actions={
          <>
            <Link to="/domains/failover" className="btn btn-secondary"><Globe size={16} /> Domain failover</Link>
            <Link to="/domains/alerts" className="btn btn-secondary"><BellRing size={16} /> Alert settings</Link>
            <button type="button" className="btn btn-secondary" onClick={() => setModal('import')} disabled={atLimit}><Upload size={16} /> Import</button>
            <button type="button" className="btn btn-secondary" onClick={checkNow} disabled={checking || !data.items.length}>
              {checking ? <span className="spinner" /> : <RefreshCw size={16} />} Check now
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setModal('add')} disabled={atLimit}><Plus size={17} /> Add domain</button>
          </>
        }
      />

      <div className="row row-between row-wrap mb-2 small">
        <span className="muted">
          {limit.max === -1 ? `${limit.used} domains monitored` : `${limit.used} of ${limit.max} domains used on the ${user.plan === 'pro' ? 'Pro' : 'Free'} plan`}
        </span>
        {atLimit && user.plan === 'free' && <Link to="/billing" className="btn btn-primary btn-sm"><Crown size={14} /> Upgrade to monitor more</Link>}
      </div>

      {alertsOff && data.items.length > 0 && (
        <div className="mb-2"><Alert kind="warning" action={<Link to="/domains/alerts" className="btn btn-secondary btn-sm">Alert settings</Link>}>Alerts are turned off, so you will not be reminded by email or Telegram.</Alert></div>
      )}

      <div className="domain-counts mb-2" role="group" aria-label="Filter by expiry">
        {FILTERS.map(([key, label, tone]) => (
          <button key={key} type="button" className={'card domain-count ' + tone} aria-pressed={filter === key} onClick={() => setFilter(filter === key ? '' : key)}>
            <span className="domain-count-n tnum">{counts[key]}</span>
            <span className="domain-count-l">{label}</span>
          </button>
        ))}
      </div>

      <div className="card mb-2">
        {data.items.length === 0 ? (
          <Empty
            icon={Globe}
            title="No domains yet"
            action={
              <div className="row row-wrap" style={{ justifyContent: 'center' }}>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setModal('add')}><Plus size={15} /> Add a domain</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setModal('import')}><Upload size={15} /> Import from a spreadsheet</button>
              </div>
            }
          >
            Add the domains you look after. Their expiry dates are looked up for you, and you get a reminder before each one runs out.
          </Empty>
        ) : (
          <>
            <div className="card-head">
              <h3>{filter ? FILTERS.find((f) => f[0] === filter)[1] : 'All domains'} <span className="faint">({shown.length})</span></h3>
              <div className="actions">
                <div className="input-group" style={{ maxWidth: 260 }}>
                  <input className="input" type="search" placeholder="Search domains" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search domains" style={{ paddingLeft: 34 }} />
                  <Search size={16} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-3)', pointerEvents: 'none' }} />
                </div>
              </div>
            </div>
            {shown.length === 0 ? <Empty title="Nothing matches" /> : (
              <div className="table-wrap">
                <table className="table stack-mobile">
                  <thead><tr><th>Domain</th><th>Expires</th><th>Time left</th><th>Source</th><th>Checked</th><th /></tr></thead>
                  <tbody>
                    {shown.map((d) => (
                      <tr key={d.id}>
                        <td data-label="Domain" className="cell-stack">
                          <div className="cell-main">{d.name}</div>
                          {(d.label || d.notes) && <div className="cell-sub">{[d.label, d.notes].filter(Boolean).join(' · ')}</div>}
                        </td>
                        <td data-label="Expires" className="nowrap">{formatDay(d.expiresOn)}</td>
                        <td data-label="Time left"><DaysBadge domain={d} /></td>
                        <td data-label="Source" className="small">
                          {d.manual ? <span className="muted">Entered by hand</span>
                            : d.lastError ? <span className="error-text" style={{ display: 'block', maxWidth: 280 }}>{d.lastError}</span>
                              : <span className="muted">{d.registrar || 'Registry'}</span>}
                        </td>
                        <td data-label="Checked" className="nowrap muted small">{d.manual ? '-' : timeAgo(d.lastCheckedAt)}</td>
                        <td className="table-actions">
                          {!d.manual && (
                            <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => refresh(d)} disabled={busyId === d.id} aria-label={'Look up ' + d.name + ' again'} title="Look up again">
                              {busyId === d.id ? <span className="spinner" /> : <RefreshCw size={15} />}
                            </button>
                          )}
                          <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => setModal({ edit: d })} aria-label={'Edit ' + d.name} title="Edit"><Pencil size={15} /></button>
                          <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => setDeleting(d)} aria-label={'Remove ' + d.name} title="Remove"><Trash2 size={15} /></button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>

      <Modal open={modal === 'add' || Boolean(modal?.edit)} title={modal?.edit ? 'Edit ' + modal.edit.name : 'Add a domain'} onClose={() => setModal(null)}>
        {(modal === 'add' || modal?.edit) && (
          <DomainForm key={modal?.edit?.id || 'new'} initial={modal?.edit} onCancel={() => setModal(null)} onSaved={() => { setModal(null); load(); }} />
        )}
      </Modal>

      <Modal open={modal === 'import'} title="Import domains" onClose={() => setModal(null)} wide>
        {modal === 'import' && <ImportForm onDone={load} onCancel={() => { setModal(null); load(); }} />}
      </Modal>

      <ConfirmDialog open={Boolean(deleting)} title={'Remove ' + (deleting?.name || '') + '?'} confirmLabel="Remove" danger onConfirm={remove} onCancel={() => setDeleting(null)}>
        It stops being monitored and its alert history is deleted. The domain itself is not affected.
      </ConfirmDialog>
    </div>
  );
}
