import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Globe2 } from 'lucide-react';
import {
  getGetRotationGroupQueryKey, getGetRotationSummaryQueryKey, getListRotationGroupsQueryKey,
  useStartEntryDomainVerification, useVerifyEntryDomain, usePreviewEntryDomain,
} from '@workspace/api-client-react';
import { ConfirmDialog } from '../../components/ui.jsx';

export default function EntryDomainCard({ group }) {
  const client = useQueryClient();
  const start = useStartEntryDomainVerification();
  const verify = useVerifyEntryDomain();
  const preview = usePreviewEntryDomain();
  const [message, setMessage] = useState('');
  const [destination, setDestination] = useState('');
  const [confirmRestart, setConfirmRestart] = useState(false);
  const busy = start.isPending || verify.isPending || preview.isPending;
  const verified = group.entryDomainStatus === 'verified';
  const challenge = group.entryDomainChallenge;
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
  return <section className="card failover-share-card" data-testid="card-entry-domain">
    <span className="failover-kicker">Entry domain</span>
    <h3>{verified ? 'Ownership verified · hosting not connected' : challenge ? 'Waiting for ownership proof' : group.entryDomain ? 'Ownership not verified' : 'Not configured'}</h3>
    <div className="failover-copy-field"><Globe2 size={15} /><span data-testid="text-entry-domain">{group.entryDomain || 'Not configured'}</span></div>
    {!group.entryDomain && <p className="muted small">Add your domain in Settings. Leave it blank if you only want to use the generated /r link.</p>}
    {group.entryDomain && <>
      {verified && <p className="muted small">DNS TXT ownership was verified on {new Date(group.entryDomainVerifiedAt).toLocaleString()}. This is not a live hosting or traffic connection.</p>}
      {!verified && <p className="muted small">Generate a TXT challenge to prove ownership. If you choose to verify, add only the TXT record below at your DNS provider, then check it here. This does not move visitor traffic.</p>}
      {challenge && <div className="small">
        <p><strong>Type:</strong> TXT<br /><strong>Name:</strong> <code style={{ overflowWrap: 'anywhere' }}>{challenge.recordName}</code></p>
        <label className="label" htmlFor="entry-domain-txt">TXT value (copy exactly)</label>
        <textarea id="entry-domain-txt" className="input" readOnly value={challenge.recordValue} rows={3} />
        <p className="muted">Expires {new Date(challenge.expiresAt).toLocaleString()}. Some DNS providers expect only the record name relative to your zone. DNS propagation can take time.</p>
      </div>}
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => verified ? setConfirmRestart(true) : generate()}>{start.isPending ? 'Generating…' : challenge || verified ? 'Generate new record' : 'Generate TXT record'}</button>
        {challenge && <button className="btn btn-primary btn-sm" type="button" disabled={busy} onClick={check}>{verify.isPending ? 'Checking DNS…' : 'Check ownership'}</button>}
        {verified && <button className="btn btn-primary btn-sm" type="button" disabled={busy} onClick={testRoute}>{preview.isPending ? 'Selecting…' : 'Preview routing'}</button>}
      </div>
      {destination && <p className="small" role="status"><strong>Routing preview:</strong> <span style={{ overflowWrap: 'anywhere' }}>{destination}</span><br />No navigation or hosting activation occurred. Round-robin previews advance the selection.</p>}
      {message && <p className="failover-form-error" role="alert">{message}</p>}
      <details className="small" style={{ marginTop: 16 }}>
        <summary>Hosting setup — requires separate approval</summary>
        <p>This SQLite preview is not a public hosting connection. No publication, A/AAAA/CNAME change, or TLS setup has been performed.</p>
        <p>For a later approved deployment, connect the exact hostname and HTTPS certificate to a durable hosting service. Configure its ingress to send entry-domain visits to <code>/api/entry</code> while preserving the original <code>Host</code>. Forwarded-host headers are ignored. Do not use the current preview address as a DNS target.</p>
        <p>Verify real ingress and redirect behavior before sending traffic. Unknown or unverified hosts, paused groups, inactive or non-Pro owners, stale checks, and groups without healthy destinations do not route.</p>
        <p>Changing or clearing the domain in Settings removes its verification and claim. Deleting the group releases it. Another group needs a new TXT proof to claim it; old TXT values are not reusable. Your generated /r link remains unchanged.</p>
      </details>
    </>}
    <ConfirmDialog open={confirmRestart} title="Reset domain verification?" confirmLabel="Reset and generate" onConfirm={generate} onCancel={() => setConfirmRestart(false)}>
      This immediately releases the verified claim and stops entry-domain routing until you verify the new TXT record.
    </ConfirmDialog>
  </section>;
}
