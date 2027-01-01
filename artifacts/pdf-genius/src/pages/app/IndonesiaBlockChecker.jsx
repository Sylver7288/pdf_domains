import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, CheckCircle2, ChevronRight, CircleAlert, Copy, Globe2,
  LoaderCircle, ShieldAlert, ShieldCheck, XCircle,
} from 'lucide-react';
import {
  getGetRotationSummaryQueryKey,
  getListRotationGroupsQueryKey,
} from '@workspace/api-client-react';
import { useTitle } from '../../components/layouts.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/AppContext.jsx';
import { get, post } from '../../lib/api.js';
import { Alert, ConfirmDialog, Field, PageHead } from '../../components/ui.jsx';
import './domain-failover.css';
import './telegram-reports.css';

const STATUS_META = {
  clean: { label: 'Clean', tone: 'clean', Icon: ShieldCheck },
  blocked: { label: 'Blocked', tone: 'blocked', Icon: ShieldAlert },
  down: { label: 'Down / Expired', tone: 'down', Icon: XCircle },
  inconclusive: { label: 'Inconclusive', tone: 'inconclusive', Icon: CircleAlert },
};

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'clean', label: 'Clean' },
  { id: 'down', label: 'Down / Expired' },
  { id: 'inconclusive', label: 'Inconclusive' },
];

export default function IndonesiaBlockChecker() {
  const { user } = useAuth();
  const toast = useToast();
  const client = useQueryClient();
  useTitle('Indonesia block checker');

  const [domainsInput, setDomainsInput] = useState('');
  const [proxy, setProxy] = useState('');
  const [useCheckHost, setUseCheckHost] = useState(true);
  const [running, setRunning] = useState(false);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [marking, setMarking] = useState(false);
  const [confirmMark, setConfirmMark] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);
  const [filter, setFilter] = useState('all');

  const allowed = user?.plan === 'pro' || user?.role === 'admin';

  const blockedRows = useMemo(
    () => (report?.results || []).filter((r) => r.status === 'blocked'),
    [report],
  );
  const actionableBlocked = useMemo(
    () => blockedRows.filter((r) => r.matchedGroups.length > 0 && !r.alreadyHeld),
    [blockedRows],
  );
  const filteredRows = useMemo(() => {
    const rows = report?.results || [];
    if (filter === 'all') return rows;
    return rows.filter((r) => r.status === filter);
  }, [report, filter]);

  if (!allowed) {
    return (
      <div className="page failover-page">
        <PageHead
          title="Indonesia block checker"
          subtitle="A Pro feature for checking domains against TrustPositif, Indonesian DNS, and live ID nodes."
        />
        <section className="card card-pad">
          <h2>Indonesia block checker requires Pro</h2>
          <p className="muted mt-2">
            Upgrade to Pro to run bulk Indonesia block checks, inspect source reachability, and hold blocked domains in your failover groups.
          </p>
          <Link to="/billing" className="btn btn-primary mt-3">View Pro plan</Link>
        </section>
      </div>
    );
  }

  const loadSavedDomains = async (mode) => {
    setError('');
    setLoadingSaved(true);
    try {
      const data = await get('/regional-checks/indonesia/my-domains');
      const list = mode === 'failover' ? (data.failoverDomains || []) : (data.allDomains || []);
      if (!list.length) {
        toast.info(mode === 'failover' ? 'No domains found in your failover groups yet.' : 'No saved domains found in your account yet.');
        return;
      }
      setDomainsInput(list.join('\n'));
      toast.success(`Loaded ${list.length} domain${list.length === 1 ? '' : 's'} into the checker.`);
    } catch (err) {
      setError(err?.message || 'Could not load your saved domains.');
    } finally {
      setLoadingSaved(false);
    }
  };

  const runCheck = async (event) => {
    event.preventDefault();
    setError('');
    if (!domainsInput.trim()) {
      setError('Enter at least one domain or URL to check.');
      return;
    }
    setRunning(true);
    try {
      const data = await post('/regional-checks/indonesia/bulk', {
        domains: domainsInput,
        proxy: proxy.trim(),
        useCheckHost,
      });
      setReport(data);
      setFilter('all');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (data.summary.blocked > 0) {
        toast.info(`Check complete: ${data.summary.blocked} blocked, ${data.summary.clean} clean.`);
      } else {
        toast.success(`Checked ${data.summary.total} domain${data.summary.total === 1 ? '' : 's'}.`);
      }
    } catch (err) {
      setError(err?.message || 'Could not complete the Indonesia check.');
    } finally {
      setRunning(false);
    }
  };

  const copyBlocked = async () => {
    if (!blockedRows.length) return;
    try {
      await navigator.clipboard.writeText(blockedRows.map((r) => r.domain).join('\n'));
      toast.success(`Copied ${blockedRows.length} blocked domain${blockedRows.length === 1 ? '' : 's'}.`);
    } catch {
      toast.error('Clipboard access is unavailable.');
    }
  };

  const markBlocked = async () => {
    const domains = actionableBlocked.map((r) => r.domain);
    if (!domains.length) return;
    setMarking(true);
    try {
      const res = await post('/regional-checks/indonesia/mark-blocked', {
        domains,
        reason: 'Blocked in Indonesia (bulk regional check)',
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: getListRotationGroupsQueryKey() }),
        client.invalidateQueries({ queryKey: getGetRotationSummaryQueryKey() }),
        client.invalidateQueries({ predicate: (q) => String(q.queryKey?.[0] || '').includes('/rotation-groups') }),
      ]);
      setReport((prev) => {
        if (!prev) return prev;
        const markedSet = new Set(domains);
        return {
          ...prev,
          results: prev.results.map((row) =>
            markedSet.has(row.domain) ? { ...row, alreadyHeld: true } : row,
          ),
        };
      });
      toast.success(`Held ${res.updatedTargets} target${res.updatedTargets === 1 ? '' : 's'} across ${res.affectedGroupCount} group${res.affectedGroupCount === 1 ? '' : 's'} and rotated traffic.`);
      setConfirmMark(false);
    } catch (err) {
      toast.error(err?.message || 'Could not hold blocked domains.');
    } finally {
      setMarking(false);
    }
  };

  return (
    <div className="page failover-page">
      <div className="failover-breadcrumb">
        <Link to="/domains">Domains</Link>
        <ChevronRight size={14} />
        <Link to="/domains/failover">Failover</Link>
        <ChevronRight size={14} />
        <span>Indonesia checker</span>
      </div>

      <PageHead
        title="Indonesia block checker"
        subtitle="Check up to 200 domains against Komdigi TrustPositif, Indonesian filtering DNS, an optional ID HTTP proxy, and check-host.net Indonesian nodes."
        actions={
          <Link to="/domains/failover" className="btn btn-secondary">
            <ArrowLeft size={15} /> Back to failover
          </Link>
        }
      />

      {report && (
        <div className="id-results-top" style={{ marginBottom: 16 }}>
          <section className="card card-pad id-sources-card" data-testid="id-sources-status">
            <div className="id-sources-head">
              <span className="failover-kicker">Source status</span>
              <span className="muted small">
                Checked {new Date(report.checkedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
              </span>
            </div>
            <div className="id-source-chips">
              {report.sources.map((src) => (
                <div
                  key={src.id}
                  className={`id-source-chip ${src.reachable ? 'is-reachable' : 'is-unreachable'}`}
                >
                  {src.reachable ? <CheckCircle2 size={14} /> : <CircleAlert size={14} />}
                  <strong>{src.label}</strong>
                  <span>{src.note}</span>
                </div>
              ))}
            </div>
            {!report.regionalOk && (
              <div className="mt-2">
                <Alert kind="warning">
                  None of the live Indonesian regional sources responded from this server location. Results below rely on global DNS and your saved account alert records — enable check-host.net ID nodes or supply an Indonesian HTTP proxy for live verification.
                </Alert>
              </div>
            )}
          </section>

          <div className="failover-metrics id-summary-metrics" aria-label="Check summary">
            {[
              { id: 'all', label: 'Total checked', value: report.summary.total, tone: '' },
              { id: 'clean', label: 'Clean', value: report.summary.clean, tone: 'metric-good' },
              { id: 'blocked', label: 'Blocked', value: report.summary.blocked, tone: report.summary.blocked ? 'metric-danger' : '' },
              { id: 'down', label: 'Down / Expired', value: report.summary.down, tone: report.summary.down ? 'metric-warn' : '' },
              { id: 'inconclusive', label: 'Inconclusive', value: report.summary.inconclusive, tone: '' },
            ].map((card) => (
              <button
                key={card.id}
                type="button"
                className={`failover-metric id-metric-btn ${card.tone} ${filter === card.id ? 'is-active' : ''}`}
                aria-pressed={filter === card.id}
                onClick={() => setFilter(card.id)}
              >
                <span>{card.label}</span>
                <strong>{card.value}</strong>
              </button>
            ))}
          </div>

          <section className="card failover-section">
            <div className="card-head id-results-head">
              <div className="id-filter-pills" role="tablist" aria-label="Filter results">
                {FILTERS.map((f) => {
                  const count = f.id === 'all' ? report.summary.total : report.summary[f.id] ?? 0;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      role="tab"
                      aria-selected={filter === f.id}
                      className={`id-filter-pill ${filter === f.id ? 'active' : ''}`}
                      onClick={() => setFilter(f.id)}
                    >
                      {f.label} <span className="tnum">{count}</span>
                    </button>
                  );
                })}
              </div>

              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={!blockedRows.length}
                  onClick={copyBlocked}
                >
                  <Copy size={14} /> Copy blocked list
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!actionableBlocked.length || marking}
                  onClick={() => setConfirmMark(true)}
                  data-testid="button-mark-blocked-rotate"
                >
                  <ShieldAlert size={14} /> Mark blocked &amp; auto-rotate
                  {actionableBlocked.length > 0 ? ` (${actionableBlocked.length})` : ''}
                </button>
              </div>
            </div>

            <div className="id-results-table-wrap">
              <table className="id-results-table">
                <thead>
                  <tr>
                    <th>Domain</th>
                    <th>Status</th>
                    <th>Reason / Evidence</th>
                    <th>Your failover groups</th>
                    <th>ID nodes</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="muted center" style={{ padding: '28px 16px' }}>
                        No domains match the current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((row) => {
                      const meta = STATUS_META[row.status] || STATUS_META.inconclusive;
                      const Icon = meta.Icon;
                      return (
                        <tr key={row.domain}>
                          <td className="tg-mono"><strong>{row.domain}</strong></td>
                          <td>
                            <span className={`id-status-pill status-${meta.tone}`}>
                              <Icon size={13} /> {meta.label}
                            </span>
                            {row.alreadyHeld && <span className="id-held-badge">Held</span>}
                          </td>
                          <td className="id-reason-cell">{row.reason}</td>
                          <td>
                            {row.matchedGroups.length ? (
                              <div className="id-group-tags">
                                {row.matchedGroups.map((g) => (
                                  <span key={g} className="tg-chip">{g}</span>
                                ))}
                              </div>
                            ) : (
                              <span className="muted small">Not in groups</span>
                            )}
                          </td>
                          <td className="tnum small">
                            {row.idNodes
                              ? row.idNodes.responded > 0
                                ? `${row.idNodes.up}/${row.idNodes.responded}`
                                : '—'
                              : '—'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      <section className="card card-pad id-checker-form-card">
        <form className="failover-form" onSubmit={runCheck}>
          <div className="row row-between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: -8 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={loadingSaved || running}
                onClick={() => loadSavedDomains('failover')}
                data-testid="button-load-failover-domains"
              >
                {loadingSaved ? <LoaderCircle size={14} className="failover-rotate" /> : <Globe2 size={14} />}
                Load failover domains
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={loadingSaved || running}
                onClick={() => loadSavedDomains('all')}
                data-testid="button-load-all-domains"
              >
                Load all saved domains
              </button>
            </div>
            {domainsInput.trim() && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={running}
                onClick={() => setDomainsInput('')}
              >
                Clear list
              </button>
            )}
          </div>

          <Field
            label="Domains or URLs (up to 200)"
            htmlFor="id-domains-input"
            help="Paste one domain per line, or separate by spaces or commas. Protocols, paths, and www. are normalized automatically."
          >
            <textarea
              id="id-domains-input"
              className="input id-domains-textarea"
              rows={6}
              maxLength={20000}
              placeholder={'example.com\nhttps://mirror-1.example.com/landing\nmirror-2.example.com'}
              value={domainsInput}
              onChange={(e) => setDomainsInput(e.target.value)}
            />
          </Field>

          <div className="id-checker-options">
            <Field
              label="Indonesian HTTP proxy (optional)"
              htmlFor="id-proxy-input"
              help="Format: http://user:pass@ip:port or ip:port. Private/reserved IPs are rejected."
            >
              <input
                id="id-proxy-input"
                className="input"
                type="text"
                maxLength={300}
                placeholder="http://user:pass@proxy.example.com:8080"
                value={proxy}
                onChange={(e) => setProxy(e.target.value)}
              />
            </Field>

            <label className="id-checkhost-toggle">
              <input
                type="checkbox"
                checked={useCheckHost}
                onChange={(e) => setUseCheckHost(e.target.checked)}
              />
              <span>
                <strong>Probe via check-host.net Indonesian nodes</strong>
                <small>Runs on the first 5 domains to stay within public rate limits.</small>
              </span>
            </label>
          </div>

          {error && <Alert kind="danger">{error}</Alert>}

          <div className="row row-between">
            <span className="muted small">
              Results show which sources actually responded. CAPTCHAs or WAF challenges are never bypassed.
            </span>
            <button type="submit" className="btn btn-primary" disabled={running}>
              {running ? <LoaderCircle size={16} className="failover-rotate" /> : <Globe2 size={16} />}
              {running ? 'Checking…' : 'Run Indonesia check'}
            </button>
          </div>
        </form>
      </section>

      <ConfirmDialog
        open={confirmMark}
        title="Mark blocked & auto-rotate?"
        confirmLabel={marking ? 'Holding…' : 'Mark blocked & rotate'}
        danger
        onConfirm={markBlocked}
        onCancel={() => !marking && setConfirmMark(false)}
      >
        This places a hold on <strong>{actionableBlocked.length}</strong> blocked domain{actionableBlocked.length === 1 ? '' : 's'} matching your failover groups and immediately selects the next healthy destination. You can manually restore any target later from its group page.
      </ConfirmDialog>
    </div>
  );
}
