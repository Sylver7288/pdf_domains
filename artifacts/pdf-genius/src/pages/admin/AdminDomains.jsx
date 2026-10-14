import { useCallback, useEffect, useState } from 'react';
import { Globe, Play } from 'lucide-react';
import { get, post } from '../../lib/api.js';
import { useToast } from '../../context/AppContext.jsx';
import { formatNumber, timeAgo } from '../../lib/format.js';
import { Alert, Empty, PageHead, PageLoader, Pagination } from '../../components/ui.jsx';
import { useTitle } from '../../components/layouts.jsx';
import { DaysBadge, formatDay } from '../../components/domainBits.jsx';

const STATES = [
  ['', 'All domains'],
  ['expired', 'Expired'],
  ['critical', '7 days or less'],
  ['soon', '8 to 30 days'],
  ['ok', 'More than 30 days'],
  ['unknown', 'No date'],
  ['failing', 'Lookup failing'],
];

export default function AdminDomains() {
  useTitle('Domains');
  const toast = useToast();
  const [state, setState] = useState('');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page, pageSize: 25 });
      if (state) params.set('state', state);
      if (search) params.set('q', search);
      setData(await get('/admin/domains?' + params));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [state, search, page]);

  useEffect(() => { load(); }, [load]);

  const run = async () => {
    setRunning(true);
    try {
      const r = await post('/admin/domains/run');
      toast.success(`Looked up ${r.checked} domain${r.checked === 1 ? '' : 's'} (${r.failed} failed), ${r.renewed} renewed, ${r.alerts} reminder${r.alerts === 1 ? '' : 's'} sent.`);
      load();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setRunning(false);
    }
  };

  const s = data?.summary;

  return (
    <div className="page">
      <PageHead
        title="Domains"
        subtitle="Every domain people monitor on the platform. The check runs by itself every hour; run it now to catch up after a change."
        actions={<button type="button" className="btn btn-primary" onClick={run} disabled={running}>{running ? <span className="spinner" /> : <Play size={16} />} Run check now</button>}
      />

      {s && (
        <div className="grid grid-4 mb-2">
          <div className="card stat"><div className="stat-label">Domains monitored</div><div className="stat-value tnum">{formatNumber(s.total)}</div><div className="stat-sub">by {formatNumber(s.users)} {s.users === 1 ? 'person' : 'people'}</div></div>
          <div className="card stat"><div className="stat-label">Expired or 7 days or less</div><div className="stat-value tnum" style={{ color: s.expired + s.critical ? 'var(--danger)' : undefined }}>{formatNumber(s.expired + s.critical)}</div><div className="stat-sub">{s.expired} already expired</div></div>
          <div className="card stat"><div className="stat-label">Within 30 days</div><div className="stat-value tnum">{formatNumber(s.soon)}</div><div className="stat-sub">8 to 30 days left</div></div>
          <div className="card stat"><div className="stat-label">Lookups failing</div><div className="stat-value tnum" style={{ color: s.failing ? 'var(--warning)' : undefined }}>{formatNumber(s.failing)}</div><div className="stat-sub">{s.alertsToday} reminder{s.alertsToday === 1 ? '' : 's'} sent today</div></div>
        </div>
      )}

      <form className="row row-wrap mb-2" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); setPage(1); }}>
        <select className="select" style={{ maxWidth: 200 }} aria-label="Expiry" value={state} onChange={(e) => { setState(e.target.value); setPage(1); }}>
          {STATES.map(([v, label]) => <option key={v || 'all'} value={v}>{label}</option>)}
        </select>
        <input className="input" style={{ maxWidth: 280 }} type="search" placeholder="Domain, owner email or status" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        <button type="submit" className="btn btn-secondary">Search</button>
      </form>

      {error && <Alert kind="danger">{error.message}</Alert>}
      {!data && !error ? <PageLoader /> : data && (
        <div className="card">
          {data.items.length === 0 ? (
            <Empty icon={Globe} title={search || state ? 'Nothing matches' : 'No domains yet'}>
              {search || state ? 'Try another filter.' : 'Domains appear here once people add them in their domain monitor.'}
            </Empty>
          ) : (
            <>
              <div className="table-wrap">
                <table className="table stack-mobile">
                  <thead><tr><th>Domain</th><th>Owner</th><th>Expires</th><th>Time left</th><th>Source</th><th>Checked</th></tr></thead>
                  <tbody>
                    {data.items.map((d) => (
                      <tr key={d.id}>
                        <td data-label="Domain" className="cell-stack">
                          <div className="cell-main">{d.name}</div>
                          {d.label && <div className="cell-sub">{d.label}</div>}
                        </td>
                        <td data-label="Owner" className="cell-file"><span className="truncate" style={{ display: 'block' }}>{d.userEmail}</span></td>
                        <td data-label="Expires" className="nowrap">{formatDay(d.expiresOn)}</td>
                        <td data-label="Time left"><DaysBadge domain={d} /></td>
                        <td data-label="Source" className="small">
                          {d.manual ? <span className="muted">Entered by hand</span> : d.lastError ? <span className="error-text">{d.lastError}</span> : <span className="muted">{d.registrar || 'Registry'}</span>}
                        </td>
                        <td data-label="Checked" className="nowrap muted small">{d.manual ? '-' : timeAgo(d.lastCheckedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onChange={setPage} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
