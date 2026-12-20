import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Crown, Download, FileText, Globe, History as HistoryIcon, ShieldCheck } from 'lucide-react';
import { get } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { TOOLS, toolLabel } from '../../lib/tools.js';
import { activityLabel, emailFirstName, formatBytes, formatDate, formatMoney, formatNumber, timeAgo } from '../../lib/format.js';
import { Alert, Empty, Meter, PageHead, PageLoader, PlanBadge, StatusBadge } from '../../components/ui.jsx';
import { BarChart } from '../../components/BarChart.jsx';
import { useTitle } from '../../components/layouts.jsx';
import { DaysBadge, formatDay } from '../../components/domainBits.jsx';

const SERIES = [
  { key: 'pdf', name: 'PDF operations', color: 'var(--series-1)' },
  { key: 'ai', name: 'AI queries', color: 'var(--series-2)' },
];

function UsageCard({ title, used, limit, window, note }) {
  const unlimited = limit === -1;
  return (
    <div className="card stat">
      <div className="stat-label">{title}</div>
      <div className="stat-value tnum">
        {formatNumber(used)}
        <span className="faint" style={{ fontSize: '1.05rem', fontWeight: 600 }}> {unlimited ? 'used' : `/ ${formatNumber(limit)}`}</span>
      </div>
      <div style={{ margin: '10px 0 6px' }}><Meter used={used} limit={limit} label={title} /></div>
      <div className="stat-sub">
        {unlimited ? 'Unlimited on your plan' : window === 'day' ? 'Daily fair-use allowance, resets at midnight UTC' : note}
      </div>
    </div>
  );
}

// Domain monitor at a glance: the next domains to expire, or an invitation to start.
function DomainCard() {
  const [data, setData] = useState(null);
  useEffect(() => {
    let live = true;
    get('/domains/summary').then((d) => live && setData(d)).catch(() => {});
    return () => { live = false; };
  }, []);
  if (!data) return null;
  const { counts, upcoming } = data;

  if (!counts.total) {
    return (
      <div className="card card-pad mb-2 row row-between row-wrap">
        <div className="row" style={{ gap: 14 }}>
          <span className="tool-ico sm" style={{ '--hue': '#0e7490' }}><Globe size={20} /></span>
          <div>
            <strong>Never let a domain expire by accident</strong>
            <p className="muted small" style={{ margin: 0 }}>Add your domains and get a reminder by email or Telegram before each one runs out.</p>
          </div>
        </div>
        <Link to="/domains" className="btn btn-secondary btn-sm">Open domain monitor <ArrowRight size={15} /></Link>
      </div>
    );
  }

  const urgent = counts.expired + counts.critical;
  return (
    <div className="card mb-2">
      <div className="card-head">
        <h3>Domains</h3>
        <div className="actions"><Link to="/domains" className="btn btn-ghost btn-sm">Domain monitor <ArrowRight size={15} /></Link></div>
      </div>
      <div className="card-body">
        <div className="row row-wrap small mb-2" style={{ gap: 8 }}>
          <span className="badge">{counts.total} monitored</span>
          {urgent > 0 && <span className="badge badge-danger">{urgent} expired or within 7 days</span>}
          {counts.soon > 0 && <span className="badge badge-warning">{counts.soon} within 30 days</span>}
          {counts.unknown > 0 && <span className="badge">{counts.unknown} without a date</span>}
        </div>
        <ul className="domain-upcoming">
          {upcoming.slice(0, 4).map((d) => (
            <li key={d.id}>
              <span className="semibold truncate">{d.name}</span>
              <span className="row" style={{ gap: 10 }}><span className="muted small nowrap">{formatDay(d.expiresOn)}</span><DaysBadge domain={d} /></span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export default function Dashboard() {
  useTitle('Dashboard');
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let live = true;
    get('/me/dashboard').then((d) => live && setData(d)).catch((e) => live && setError(e));
    return () => { live = false; };
  }, []);

  if (error) return <div className="page"><Alert kind="danger">{error.message}</Alert></div>;
  if (!data) return <PageLoader />;

  const { usage, stats, series, recent, activity, lastPayment } = data;
  const isPro = user.plan === 'pro';
  const chart = series.map((d) => ({ label: new Date(d.day + 'T00:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }), values: { pdf: d.pdf, ai: d.ai } }));
  const first = emailFirstName(user.email, user.name);

  return (
    <div className="page">
      <PageHead
        title={`Welcome back, ${first}`}
        subtitle="Your plan, usage, domains and recent work at a glance."
        actions={!isPro && <Link to="/billing" className="btn btn-primary"><Crown size={17} /> Upgrade to Pro</Link>}
      />

      <div className="grid grid-3 mb-2">
        <div className="card stat">
          <div className="stat-label">Current plan</div>
          <div className="row" style={{ marginTop: 6 }}>
            <PlanBadge plan={user.plan} />
            <span className="badge badge-success">Active</span>
          </div>
          <div className="stat-value" style={{ fontSize: '1.4rem', marginTop: 10 }}>{isPro ? 'Pro' : 'Free'}</div>
          <div className="stat-sub">
            {isPro
              ? `Unlocked ${formatDate(user.planActivatedAt)}${lastPayment ? ` | paid ${formatMoney(lastPayment.amount, lastPayment.currency)}` : ''}`
              : 'Member since ' + formatDate(user.createdAt)}
          </div>
        </div>
        <UsageCard title="PDF operations" used={usage.pdf.used} limit={usage.pdf.limit} note="Free allowance in total" />
        <UsageCard title="AI queries" used={usage.ai.used} limit={usage.ai.limit} window={usage.ai.window} note="Free allowance in total" />
      </div>

      {!isPro && (usage.pdf.remaining === 0 || usage.ai.remaining === 0) && (
        <div className="mb-2">
          <Alert kind="warning" action={<Link to="/billing" className="btn btn-primary btn-sm">Upgrade</Link>}>
            You have used up part of your free allowance. Pro removes the PDF limit and raises the AI limit.
          </Alert>
        </div>
      )}

      <div className="dash-grid mb-2">
        <div className="card">
          <div className="card-head"><h3>Activity, last 14 days</h3></div>
          <div className="card-body">
            <BarChart data={chart} series={SERIES} title="Operations per day" />
          </div>
        </div>
        <div className="card">
          <div className="card-head"><h3>Your totals</h3></div>
          <div className="card-body stack stack-md">
            <div className="kv"><span>Operations completed</span><strong className="tnum">{formatNumber(stats.succeeded)}</strong></div>
            <div className="kv"><span>Failed attempts</span><strong className="tnum">{formatNumber(stats.failed)}</strong></div>
            <div className="kv"><span>Documents saved for AI</span><strong className="tnum">{formatNumber(stats.documents)}</strong></div>
            <hr />
            <div className="small muted semibold">Most used</div>
            {stats.byTool.length === 0 && <p className="muted small">Nothing yet. Try one of the tools below.</p>}
            {stats.byTool.slice(0, 4).map((t) => (
              <div className="kv" key={t.tool}><span>{toolLabel(t.tool)}</span><strong className="tnum">{t.n}</strong></div>
            ))}
          </div>
        </div>
      </div>

      <DomainCard />

      <h2 style={{ fontSize: '1.15rem' }} className="mb-2">Jump into a tool</h2>
      <div className="quick-grid mb-2">
        {TOOLS.map((t) => (
          <Link key={t.slug} to={`/tools/${t.slug}`} className="card card-hover quick-tool">
            <span className="tool-ico sm" style={{ '--hue': t.hue }}><t.icon size={20} /></span>
            <span>{t.name}</span>
          </Link>
        ))}
        <Link to="/domains" className="card card-hover quick-tool">
          <span className="tool-ico sm" style={{ '--hue': '#0e7490' }}><Globe size={20} /></span>
          <span>Domain monitor</span>
        </Link>
      </div>

      <div className="dash-grid">
        <div className="card">
          <div className="card-head">
            <h3>Recent processing</h3>
            <div className="actions"><Link to="/history" className="btn btn-ghost btn-sm">View all <ArrowRight size={15} /></Link></div>
          </div>
          {recent.length === 0 ? (
            <Empty icon={FileText} title="No documents processed yet" action={<Link to="/tools/merge" className="btn btn-primary btn-sm">Process your first PDF</Link>}>
              Your finished files and AI answers will show up here.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="table stack-mobile">
                <thead><tr><th>Activity</th><th>Status</th><th>When</th><th /></tr></thead>
                <tbody>
                  {recent.map((o) => (
                    <tr key={o.id}>
                      <td data-label="Activity" className="cell-stack">
                        <div className="cell-main">{toolLabel(o.tool)}</div>
                        <div className="cell-sub truncate">{o.inputName || '-'}</div>
                      </td>
                      <td data-label="Status"><StatusBadge status={o.status} /></td>
                      <td data-label="When" className="nowrap muted">{timeAgo(o.createdAt)}</td>
                      <td className="table-actions">
                        {o.downloadable && <a className="btn btn-secondary btn-sm" href={o.downloadUrl} download><Download size={15} /> {formatBytes(o.outputBytes)}</a>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-head"><h3>Account activity</h3></div>
          <ul className="activity">
            {activity.map((a) => (
              <li key={a.id}>
                <span className="dot" />
                <div>
                  <strong>{activityLabel(a.type)}</strong>
                  <span>{timeAgo(a.createdAt)}</span>
                </div>
              </li>
            ))}
          </ul>
          <div style={{ padding: '0 22px 18px' }}>
            <Link to="/history" className="small"><HistoryIcon size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /> Full processing history</Link>
          </div>
        </div>
      </div>

      {user.role === 'admin' && (
        <div className="mt-3"><Alert kind="info" action={<Link to="/admin" className="btn btn-secondary btn-sm"><ShieldCheck size={15} /> Open admin</Link>}>You are signed in as an administrator.</Alert></div>
      )}
    </div>
  );
}
