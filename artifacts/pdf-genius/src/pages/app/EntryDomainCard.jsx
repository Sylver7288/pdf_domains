import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Copy, ExternalLink, Globe2 } from 'lucide-react';
import {
  getGetRotationGroupQueryKey, getGetRotationSummaryQueryKey, getListRotationGroupsQueryKey,
  useStartEntryDomainVerification, useVerifyEntryDomain, usePreviewEntryDomain,
} from '@workspace/api-client-react';
import { useToast } from '../../context/AppContext.jsx';
import { ConfirmDialog } from '../../components/ui.jsx';

export default function EntryDomainCard({ group }) {
  const client = useQueryClient();
  const toast = useToast();
  const start = useStartEntryDomainVerification();
  const verify = useVerifyEntryDomain();
  const preview = usePreviewEntryDomain();
  const [message, setMessage] = useState('');
  const [destination, setDestination] = useState('');
  const [confirmRestart, setConfirmRestart] = useState(false);
  const busy = start.isPending || verify.isPending || preview.isPending;
  const verified = group.entryDomainStatus === 'verified';
  const challenge = group.entryDomainChallenge;
  const [open, setOpen] = useState(() => {
    try {
      const saved = window.localStorage.getItem('failover-entry-open');
      if (saved === '1') return true;
      if (saved === '0') return false;
    } catch { /* ignore */ }
    return !verified;
  });
  const toggleOpen = () => setOpen((prev) => {
    const next = !prev;
    try { window.localStorage.setItem('failover-entry-open', next ? '1' : '0'); } catch { /* ignore */ }
    return next;
  });
  const copyText = async (value, label) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied.`);
    } catch {
      toast.error('Clipboard access is unavailable.');
    }
  };
  useEffect(() => {
    setMessage('');
    setDestination('');
  }, [group.id, group.entryDomain, group.entryDomainVerifiedAt, challenge?.recordValue]);
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: getGetRotationGroupQueryKey(group.id) }),
      client.invalidateQueries({ queryKey: getListRotationGroupsQueryKey() }),
      client.invalidateQueries({ queryKey: getGetRotationSummaryQueryKey() }),
    ]);
  };
  const failed = (error) => {
    setDestination('');
    setMessage(error?.data?.error?.message || error?.message || 'Could not complete this action. Try again.');
    void refresh();
  };
  const generate = () => {
    setConfirmRestart(false);
    setMessage('');
    setDestination('');
    start.mutate({ groupId: group.id }, { onSuccess: refresh, onError: failed });
  };
  const check = () => {
    setMessage('');
    verify.mutate({ groupId: group.id }, { onSuccess: refresh, onError: failed });
  };
  const testRoute = () => {
    setMessage('');
    setDestination('');
    preview.mutate({ groupId: group.id }, {
      onSuccess: (result) => { setDestination(result.destinationUrl); void refresh(); },
      onError: failed,
    });
  };
  const entryHref = group.entryDomain ? `https://${group.entryDomain}` : '';
  const serverCmd = group.entryDomain ? `sudo add-entry-domain ${group.entryDomain}` : '';
  return <section className="card failover-check-card" data-testid="card-entry-domain">
    <button type="button" className="card-head failover-check-toggle" aria-expanded={open} onClick={toggleOpen}>
      <div style={{ minWidth: 0 }}>
        <span className="failover-kicker">Entry domain</span>
        <h3 style={{ marginTop: 3 }}>{verified ? 'Ownership verified' : challenge ? 'Step 2 · Verify DNS TXT' : group.entryDomain ? 'Step 1 · Verify ownership' : 'Not configured'}</h3>
        {!open && group.entryDomain && <span className="muted small" style={{ display: 'block', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis' }}>{group.entryDomain}</span>}
      </div>
      <span className="failover-check-toggle-right"><ChevronDown size={16} className={`failover-check-chevron ${open ? 'is-open' : ''}`} aria-hidden="true" /></span>
    </button>
    {open && <div style={{ padding: '14px 18px 18px' }}>
    <div className="failover-copy-field" style={{ marginTop: 0 }}>
      <Globe2 size={15} />
      <span data-testid="text-entry-domain" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{group.entryDomain || 'Not configured'}</span>
      {verified && entryHref && <button type="button" onClick={() => copyText(entryHref, 'Entry domain URL')} aria-label="Copy entry domain URL"><Copy size={14} /></button>}
    </div>
    {verified && entryHref && <a href={entryHref} target="_blank" rel="noreferrer" className="failover-open-link">Open {group.entryDomain} <ExternalLink size={13} /></a>}
    {!group.entryDomain && <p className="muted small">Click <strong>Settings</strong> above to add your custom domain (e.g. <code>go.yourbrand.com</code>). Leave blank to use the generated <code>/r/</code> link.</p>}
    {group.entryDomain && <>
      <div className="small" style={{ display: 'grid', gap: 5, margin: '10px 0 12px', padding: '9px 11px', borderRadius: 9, background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--success)' }}><Check size={13} /> 1. Entry domain saved</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: verified ? 'var(--success)' : 'var(--text-2)' }}>{verified ? <Check size={13} /> : <strong style={{ width: 13, textAlign: 'center' }}>2</strong>} {verified ? '2. DNS TXT ownership verified' : '2. Add TXT record & verify ownership'}</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-2)' }}><strong style={{ width: 13, textAlign: 'center' }}>3</strong> 3. Point A record to your server &amp; enable HTTPS</span>
      </div>
      {verified && <p className="muted small">Verified on {new Date(group.entryDomainVerifiedAt).toLocaleString()}. To connect live traffic (one-time per domain), point its <code>A</code> record to your server and run the command below:</p>}
      {verified && serverCmd && <div className="failover-copy-field" style={{ marginTop: 8, marginBottom: 10 }}>
        <input readOnly value={serverCmd} aria-label="Server HTTPS setup command" />
        <button type="button" onClick={() => copyText(serverCmd, 'Server command')} aria-label="Copy server command"><Copy size={14} /></button>
      </div>}
      {!verified && <p className="muted small">Generate a TXT challenge to prove ownership, add it at your DNS provider, then click <strong>Check ownership</strong>.</p>}
      {challenge && <div className="small" style={{ marginBottom: 10 }}>
        <p><strong>Type:</strong> TXT<br /><strong>Name:</strong> <code style={{ overflowWrap: 'anywhere' }}>{challenge.recordName}</code></p>
        <div className="row row-between" style={{ marginBottom: 4 }}>
          <label className="label" htmlFor="entry-domain-txt" style={{ margin: 0 }}>TXT value (copy exactly)</label>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyText(challenge.recordValue, 'TXT value')}><Copy size={13} /> Copy</button>
        </div>
        <textarea id="entry-domain-txt" className="input" readOnly value={challenge.recordValue} rows={3} />
        <p className="muted">Expires {new Date(challenge.expiresAt).toLocaleString()}.</p>
      </div>}
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => verified ? setConfirmRestart(true) : generate()}>{start.isPending ? 'Generating…' : challenge || verified ? 'Generate new record' : 'Generate TXT record'}</button>
        {challenge && <button className="btn btn-primary btn-sm" type="button" disabled={busy} onClick={check}>{verify.isPending ? 'Checking DNS…' : 'Check ownership'}</button>}
        {verified && <button className="btn btn-primary btn-sm" type="button" disabled={busy} onClick={testRoute}>{preview.isPending ? 'Selecting…' : 'Preview routing'}</button>}
      </div>
      {destination && <p className="small" role="status"><strong>Routing preview:</strong> <span style={{ overflowWrap: 'anywhere' }}>{destination}</span></p>}
      {message && <p className="failover-form-error" role="alert">{message}</p>}
      <details className="small" style={{ marginTop: 14 }}>
        <summary>DNS &amp; hosting notes</summary>
        <p>Make sure <strong>{group.entryDomain}</strong> is <strong>not</strong> listed as a destination in this group (otherwise it redirects to itself in a loop).</p>
        <p>On Cloudflare, switch the <code>A</code> record to <strong>DNS only (grey cloud)</strong> while issuing HTTPS, then you can switch SSL/TLS to <strong>Full (strict)</strong> and re-enable proxying.</p>
        <p>Changing or clearing the domain in Settings removes its verification and claim. Your generated <code>/r/</code> link remains unchanged.</p>
      </details>
    </>}
    </div>}
    <ConfirmDialog open={confirmRestart} title="Reset domain verification?" confirmLabel="Reset and generate" onConfirm={generate} onCancel={() => setConfirmRestart(false)}>
      This immediately releases the verified claim and stops entry-domain routing until you verify the new TXT record.
    </ConfirmDialog>
  </section>;
}
