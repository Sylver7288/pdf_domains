import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, CircleAlert, Receipt } from 'lucide-react';
import { get } from '../../lib/api.js';
import { formatBytes, formatDateTime, formatInr, formatMoney, formatNumber } from '../../lib/format.js';
import { toolLabel } from '../../lib/tools.js';
import { Alert, Empty, PageHead, PageLoader, Pagination, StatusBadge } from '../../components/ui.jsx';
import { BarChart } from '../../components/BarChart.jsx';
import { useTitle } from '../../components/layouts.jsx';

const dayLabel = (day) => new Date(day + 'T00:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

function Tile({ label, value, sub }) {
  return (
    <div className="card stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value tnum">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

function SystemFlag({ ok, label }) {
  return ok
    ? <span className="badge badge-success"><CheckCircle2 /> {label} configured</span>
    : <span className="badge badge-danger"><CircleAlert /> {label} not configured</span>;
}

export function AdminOverview() {
  useTitle('Admin overview');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    get('/admin/stats').then(setData).catch(setError);
  }, []);
  if (error) return <div className="page"><Alert kind="danger">{error.message}</Alert></div>;
  if (!data) return <PageLoader />;

  const { users, revenue, operations, storage, tools, series, system } = data;
  const signups = series.map((d) => ({ label: dayLabel(d.day), values: { signups: d.signups } }));
  const ops = series.map((d) => ({ label: dayLabel(d.day), values: { pdf: d.pdf, ai: d.ai } }));
  const money = series.map((d) => ({ label: dayLabel(d.day), values: { revenue: d.revenue / 100 } }));

  return (
    <div className="page">
      <PageHead
        title="Admin overview"
        subtitle="Platform health, usage and revenue."
        actions={<><SystemFlag ok={system.aiConfigured} label="Gemini" /><SystemFlag ok={system.stripeConfigured} label="Stripe" /><SystemFlag ok={system.cryptoConfigured} label="Crypto" /></>}
      />

      <div className="grid grid-4 mb-2">
        <Tile label="Total users" value={formatNumber(users.total)} sub={`${users.newToday} today | ${users.newWeek} this week`} />
        <Tile label="Pro users" value={formatNumber(users.pro)} sub={users.total ? `${Math.round((users.pro / users.total) * 100)}% of users | ${users.suspended} suspended` : '-'} />
        <Tile label="Revenue" value={formatInr(revenue.totalPaise)} sub={`${revenue.payments} verified payment${revenue.payments === 1 ? '' : 's'} | ${revenue.pending} not completed`} />
        <Tile label="Operations today" value={formatNumber(operations.todayPdf + operations.todayAi)} sub={`${operations.todayPdf} PDF | ${operations.todayAi} AI`} />
      </div>
      <div className="grid grid-4 mb-2">
        <Tile label="PDF operations (all time)" value={formatNumber(operations.pdf)} />
        <Tile label="AI queries (all time)" value={formatNumber(operations.ai)} />
        <Tile label="Failed attempts" value={formatNumber(operations.failed)} sub="Not counted against user limits" />
        <Tile label="Stored output files" value={formatBytes(storage.bytes)} sub={`${formatNumber(storage.files)} file${storage.files === 1 ? '' : 's'}`} />
      </div>

      <div className="card mb-2">
        <div className="card-head"><h3>Operations per day</h3></div>
        <div className="card-body">
          <BarChart data={ops} series={[{ key: 'pdf', name: 'PDF operations', color: 'var(--series-1)' }, { key: 'ai', name: 'AI queries', color: 'var(--series-2)' }]} title="Operations per day" />
        </div>
      </div>

      <div className="grid grid-2 mb-2">
        <div className="card">
          <div className="card-head"><h3>New users per day</h3></div>
          <div className="card-body"><BarChart data={signups} series={[{ key: 'signups', name: 'New users', color: 'var(--series-1)' }]} title="New users per day" /></div>
        </div>
        <div className="card">
          <div className="card-head"><h3>Revenue per day</h3></div>
          <div className="card-body">
            <BarChart data={money} series={[{ key: 'revenue', name: 'Revenue', color: 'var(--series-1)' }]} formatValue={(v) => formatInr(v * 100)} title="Revenue per day" />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h3>Most used features</h3></div>
        {tools.length === 0 ? <Empty title="No usage yet" /> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Feature</th><th>Type</th><th className="num">Successful runs</th></tr></thead>
              <tbody>
                {tools.map((t) => (
                  <tr key={t.tool}><td className="cell-main">{toolLabel(t.tool)}</td><td>{t.kind === 'ai' ? 'AI' : 'PDF tool'}</td><td className="num">{formatNumber(t.n)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

const PAY_STATUS = {
  paid: <span className="badge badge-success">Paid</span>,
  created: <span className="badge badge-warning">Not completed</span>,
  failed: <span className="badge badge-danger">Failed</span>,
};

export function AdminPayments() {
  useTitle('Payments');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page, pageSize: 20 });
      if (status) params.set('status', status);
      if (q.trim()) params.set('q', q.trim());
      setData(await get('/admin/payments?' + params));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [page, status, q]);

  useEffect(() => {
    const t = setTimeout(load, q ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  return (
    <div className="page">
      <PageHead title="Payments" subtitle="Orders and verified payments. Pro is activated only after verification, never by an admin clicking paid." />
      {data && (
        <div className="grid grid-4 mb-2">
          <Tile label="Total received" value={formatInr(data.summary.paidTotalPaise)} />
          <Tile label="Verified payments" value={formatNumber(data.summary.paid)} />
          <Tile label="Not completed" value={formatNumber(data.summary.pending)} sub="Checkout opened, no payment" />
          <Tile label="Failed" value={formatNumber(data.summary.failed)} />
        </div>
      )}
      <div className="row row-wrap mb-2">
        <input className="input" style={{ maxWidth: 320 }} placeholder="Search email, order or payment id" aria-label="Search payments" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <select className="select" style={{ maxWidth: 200 }} aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          <option value="paid">Paid</option>
          <option value="created">Not completed</option>
          <option value="failed">Failed</option>
        </select>
      </div>
      {error && <Alert kind="danger">{error.message}</Alert>}
      {!data && !error ? <PageLoader /> : data && (
        <div className="card">
          {data.items.length === 0 ? <Empty icon={Receipt} title="No payments match">Try a different filter.</Empty> : (
            <>
              <div className="table-wrap">
                <table className="table stack-mobile">
                  <thead><tr><th>Date</th><th>User</th><th>Order and payment</th><th className="num">Amount</th><th>Status</th></tr></thead>
                  <tbody>
                    {data.items.map((p) => (
                      <tr key={p.id}>
                        <td data-label="Date" className="nowrap">{formatDateTime(p.paidAt || p.createdAt)}</td>
                        <td data-label="User" className="cell-stack"><div className="cell-main">{p.userName}</div><div className="cell-sub truncate">{p.userEmail}</div></td>
                        <td data-label="Order and payment"><code className="small">{p.orderId}</code><div className="cell-sub"><code className="small">{p.paymentId || 'no payment yet'}</code></div></td>
                        <td data-label="Amount" className="num">{formatMoney(p.amount, p.currency)}</td>
                        <td data-label="Status">{PAY_STATUS[p.status]}{p.verifiedVia && <div className="cell-sub">verified via {p.verifiedVia}</div>}</td>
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

function auditText(l) {
  const d = l.details;
  if (!d) return '';
  if (d.changes) return d.changes.join(', ');
  const entries = Object.entries(d);
  if (entries.every(([, v]) => v && typeof v === 'object' && 'to' in v)) return entries.map(([k, v]) => `${k}: ${String(v.from)} to ${String(v.to)}`).join('; ');
  return entries.map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('; ');
}

export function AdminActivity() {
  useTitle('Activity');
  const [tab, setTab] = useState('ops');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page, pageSize: 25 });
      if (tab === 'ops') {
        if (kind) params.set('kind', kind);
        if (status) params.set('status', status);
      }
      setData(await get((tab === 'ops' ? '/admin/operations?' : '/admin/audit?') + params));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [tab, kind, status, page]);

  useEffect(() => { setData(null); load(); }, [load]);

  return (
    <div className="page">
      <PageHead title="Activity" subtitle="Platform-wide usage and administrator actions. File names and AI content are never shown here." />
      <div className="tabs mb-2" role="tablist">
        <button type="button" className={'tab' + (tab === 'ops' ? ' active' : '')} style={{ background: 'none', border: 0, borderBottom: tab === 'ops' ? undefined : '2px solid transparent' }} onClick={() => { setTab('ops'); setPage(1); }}>Platform activity</button>
        <button type="button" className={'tab' + (tab === 'audit' ? ' active' : '')} style={{ background: 'none', border: 0, borderBottom: tab === 'audit' ? undefined : '2px solid transparent' }} onClick={() => { setTab('audit'); setPage(1); }}>Admin audit log</button>
      </div>

      {tab === 'ops' && (
        <div className="row row-wrap mb-2">
          <select className="select" style={{ maxWidth: 180 }} aria-label="Type" value={kind} onChange={(e) => { setKind(e.target.value); setPage(1); }}>
            <option value="">All types</option><option value="pdf">PDF tools</option><option value="ai">AI</option>
          </select>
          <select className="select" style={{ maxWidth: 180 }} aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option><option value="success">Done</option><option value="failed">Failed</option>
          </select>
        </div>
      )}

      {error && <Alert kind="danger">{error.message}</Alert>}
      {!data && !error ? <PageLoader /> : data && (
        <div className="card">
          {data.items.length === 0 ? <Empty title="Nothing to show yet" /> : tab === 'ops' ? (
            <>
              <div className="table-wrap">
                <table className="table stack-mobile">
                  <thead><tr><th>When</th><th>User</th><th>Feature</th><th>Status</th><th className="num">Input</th><th className="num">Output</th><th>Counted</th><th>Error</th></tr></thead>
                  <tbody>
                    {data.items.map((o) => (
                      <tr key={o.id}>
                        <td data-label="When" className="nowrap muted">{formatDateTime(o.createdAt)}</td>
                        <td data-label="User" className="cell-file"><span className="truncate" style={{ display: 'block' }}>{o.userEmail}</span></td>
                        <td data-label="Feature" className="cell-main">{toolLabel(o.tool)}</td>
                        <td data-label="Status"><StatusBadge status={o.status} /></td>
                        <td data-label="Input" className="num">{o.inputBytes != null ? formatBytes(o.inputBytes) : '-'}</td>
                        <td data-label="Output" className="num">{o.outputBytes != null ? formatBytes(o.outputBytes) : '-'}</td>
                        <td data-label="Counted">{o.counted ? 'Yes' : <span className="faint">No</span>}</td>
                        <td data-label="Error" className="cell-file muted"><span className="truncate" style={{ display: 'block' }}>{o.error || ''}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onChange={setPage} />
            </>
          ) : (
            <>
              <div className="table-wrap">
                <table className="table stack-mobile">
                  <thead><tr><th>When</th><th>Administrator</th><th>Action</th><th>Target user</th><th>Details</th></tr></thead>
                  <tbody>
                    {data.items.map((l) => (
                      <tr key={l.id}>
                        <td data-label="When" className="nowrap muted">{formatDateTime(l.createdAt)}</td>
                        <td data-label="Administrator">{l.adminEmail}</td>
                        <td data-label="Action"><code className="small">{l.action}</code></td>
                        <td data-label="Target user">{l.targetEmail || (l.targetUserId ? `#${l.targetUserId}` : '-')}</td>
                        <td data-label="Details" className="muted">{auditText(l)}</td>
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
      <p className="help mt-2">Looking for a person? <Link to="/admin/users">Open the user list</Link>.</p>
    </div>
  );
}
