import { useEffect, useState } from 'react';
import { CircleAlert, ExternalLink, LoaderCircle, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { useToast } from '../../context/AppContext.jsx';
import { del, get, patch, post } from '../../lib/api.js';
import { Alert } from '../../components/ui.jsx';

export default function GlobalFallbackPoolCard() {
  const toast = useToast();
  const [targets, setTargets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');

  const load = async () => {
    try {
      const data = await get('/failover-extras/fallback-pool');
      setTargets(data.targets || []);
      setError('');
    } catch (err) {
      setError(err?.message || 'Could not load global fallback pool.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const add = async (event) => {
    event.preventDefault();
    setError('');
    if (!/^https?:\/\//i.test(url.trim())) {
      setError('Enter a full URL starting with http:// or https://.');
      return;
    }
    setAdding(true);
    try {
      const data = await post('/failover-extras/fallback-pool', {
        url: url.trim(),
        label: label.trim(),
      });
      setTargets(data.targets || []);
      setUrl('');
      setLabel('');
      toast.success('Added to global fallback pool.');
    } catch (err) {
      setError(err?.message || 'Could not add fallback domain.');
    } finally {
      setAdding(false);
    }
  };

  const toggle = async (item) => {
    try {
      const data = await patch(`/failover-extras/fallback-pool/${item.id}`, { enabled: !item.enabled });
      setTargets(data.targets || []);
    } catch (err) {
      toast.error(err?.message || 'Could not update fallback domain.');
    }
  };

  const remove = async (item) => {
    try {
      const data = await del(`/failover-extras/fallback-pool/${item.id}`);
      setTargets(data.targets || []);
      toast.success('Removed from fallback pool.');
    } catch (err) {
      toast.error(err?.message || 'Could not remove fallback domain.');
    }
  };

  const checkAll = async () => {
    setChecking(true);
    setError('');
    try {
      const data = await post('/failover-extras/fallback-pool/check');
      setTargets(data.targets || []);
      toast.success(`Checked ${data.checkedCount} fallback domain${data.checkedCount === 1 ? '' : 's'}: ${data.healthyCount} healthy.`);
    } catch (err) {
      setError(err?.message || 'Could not check fallback pool.');
    } finally {
      setChecking(false);
    }
  };

  return (
    <section className="card failover-section" style={{ marginTop: 16 }} data-testid="card-global-fallback-pool">
      <div className="card-head failover-section-head">
        <div>
          <span className="failover-kicker">Last-resort safety net</span>
          <h2>Global fallback pool <span className="faint">({targets.length})</span></h2>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={checking || !targets.some((t) => t.enabled)}
          onClick={checkAll}
        >
          {checking ? <LoaderCircle size={14} className="failover-rotate" /> : <RefreshCw size={14} />}
          {checking ? 'Checking…' : 'Check pool'}
        </button>
      </div>

      <div style={{ padding: '16px 22px 20px' }}>
        <p className="muted small" style={{ marginBottom: 14 }}>
          Healthy, enabled URLs here are automatically appended behind every failover group in your account if a group&apos;s own destinations are all down or blocked.
        </p>

        <form onSubmit={add} className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
          <input
            className="input"
            type="url"
            required
            placeholder="https://emergency-backup.example.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            style={{ flex: '2 1 260px' }}
          />
          <input
            className="input"
            type="text"
            maxLength={100}
            placeholder="Label (optional)"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            style={{ flex: '1 1 160px' }}
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={adding}>
            <Plus size={14} /> {adding ? 'Adding…' : 'Add fallback'}
          </button>
        </form>

        {error && <div style={{ marginBottom: 12 }}><Alert kind="danger">{error}</Alert></div>}

        {loading ? (
          <p className="muted small">Loading fallback pool…</p>
        ) : targets.length === 0 ? (
          <p className="muted small">No fallback pool domains configured yet.</p>
        ) : (
          <div className="failover-groups" style={{ padding: 0 }}>
            {targets.map((item) => (
              <div className="failover-group-row" key={item.id} style={{ gridTemplateColumns: 'minmax(0, 1fr) auto', padding: '12px 0' }}>
                <div className="group-overview">
                  <div className="group-title-line">
                    <strong>{item.label}</strong>
                    <span className={`failover-health health-${!item.enabled ? 'paused' : item.health || 'unknown'}`}>
                      <i />{!item.enabled ? 'Paused' : item.health === 'unknown' ? 'Not checked' : item.health}
                    </span>
                  </div>
                  <div className="group-meta">
                    <a href={item.url} target="_blank" rel="noreferrer" className="target-url" style={{ marginTop: 0 }}>
                      <span>{item.url}</span><ExternalLink size={12} />
                    </a>
                    {item.lastError && <span style={{ color: 'var(--danger)' }}><CircleAlert size={12} /> {item.lastError}</span>}
                    {item.httpStatus && <span>HTTP {item.httpStatus}</span>}
                    {item.responseTimeMs != null && <span>{item.responseTimeMs} ms</span>}
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggle(item)}>
                    {item.enabled ? 'Pause' : 'Enable'}
                  </button>
                  <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Remove ${item.label}`} onClick={() => remove(item)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10 }}>
          <ShieldCheck size={14} /> Run <strong>Check pool</strong> after adding a URL so it becomes eligible for failover routing.
        </div>
      </div>
    </section>
  );
}
