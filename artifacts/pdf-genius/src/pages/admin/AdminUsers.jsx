import { useCallback, useEffect, useState } from 'react';
import { RotateCcw, Search, ShieldAlert, Trash2, UserCheck, UserX, Users } from 'lucide-react';
import { del, get, patch, post } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/AppContext.jsx';
import { activityLabel, formatBytes, formatDate, formatDateTime, formatMoney, timeAgo } from '../../lib/format.js';
import { toolLabel } from '../../lib/tools.js';
import { Alert, ConfirmDialog, Empty, Meter, Modal, PageHead, PageLoader, Pagination, PlanBadge, StatusBadge } from '../../components/ui.jsx';
import { useTitle } from '../../components/layouts.jsx';

const PAGE_SIZE = 15;

function limitText(u) {
  return u === -1 ? 'unlimited' : u;
}

function UserDetail({ id, onClose, onChanged }) {
  const { user: me } = useAuth();
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(null); // 'delete' | 'suspend' | 'reset'

  const load = useCallback(async () => {
    try {
      setData(await get('/admin/users/' + id));
    } catch (e) {
      setError(e);
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const act = async (fn, success) => {
    setBusy(true);
    try {
      await fn();
      toast.success(success);
      await load();
      onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  const u = data?.user;
  const self = u && u.id === me.id;
  const update = (body, msg) => act(() => patch('/admin/users/' + id, body), msg);

  return (
    <Modal open title={u ? u.name : 'User'} onClose={onClose} wide>
      {error && <Alert kind="danger">{error.message}</Alert>}
      {!data && !error && <PageLoader label="" />}
      {data && (
        <div className="stack stack-lg">
          <div className="row row-wrap" style={{ alignItems: 'flex-start' }}>
            <div style={{ minWidth: 0 }}>
              <div className="row"><strong style={{ fontSize: '1.1rem' }}>{u.name}</strong> <PlanBadge plan={u.plan} /> {u.role === 'admin' && <span className="badge badge-info">Admin</span>} {u.status === 'suspended' && <span className="badge badge-danger">Suspended</span>}</div>
              <div className="muted">{u.email} {u.emailVerified ? <span className="badge badge-success">Confirmed</span> : <span className="badge badge-warning">Not confirmed</span>}</div>
              <div className="small faint">Joined {formatDate(u.createdAt)} | last sign-in {u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'never'} | {data.documents} saved document{data.documents === 1 ? '' : 's'}</div>
            </div>
          </div>

          <div className="grid grid-2">
            <div className="card card-pad">
              <div className="row row-between small"><span className="muted">PDF operations</span><strong className="tnum">{data.usage.pdf.used} / {limitText(data.usage.pdf.limit)}</strong></div>
              <div className="mt-1"><Meter used={data.usage.pdf.used} limit={data.usage.pdf.limit} label="PDF operations" /></div>
            </div>
            <div className="card card-pad">
              <div className="row row-between small"><span className="muted">AI queries {data.usage.ai.window === 'day' ? '(today)' : ''}</span><strong className="tnum">{data.usage.ai.used} / {limitText(data.usage.ai.limit)}</strong></div>
              <div className="mt-1"><Meter used={data.usage.ai.used} limit={data.usage.ai.limit} label="AI queries" /></div>
            </div>
          </div>

          <div>
            <h3 className="mb-2" style={{ fontSize: '1rem' }}>Manage account</h3>
            <div className="row row-wrap">
              <label className="small muted" htmlFor="plan-sel">Plan</label>
              <select id="plan-sel" className="select" style={{ width: 130 }} value={u.plan} disabled={busy} onChange={(e) => update({ plan: e.target.value }, 'Plan updated.')}>
                <option value="free">Free</option><option value="pro">Pro</option>
              </select>
              <label className="small muted" htmlFor="role-sel">Role</label>
              <select id="role-sel" className="select" style={{ width: 130 }} value={u.role} disabled={busy || self} onChange={(e) => update({ role: e.target.value }, 'Role updated.')}>
                <option value="user">User</option><option value="admin">Admin</option>
              </select>
              <span className="spacer" />
              {!u.emailVerified && <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => update({ emailVerified: true }, 'Email marked as confirmed.')}>Mark email confirmed</button>}
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirm('reset')}><RotateCcw size={15} /> Reset usage</button>
              {u.status === 'active'
                ? <button type="button" className="btn btn-secondary btn-sm" disabled={busy || self} onClick={() => setConfirm('suspend')}><UserX size={15} /> Suspend</button>
                : <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => update({ status: 'active' }, 'Account reactivated.')}><UserCheck size={15} /> Reactivate</button>}
              <button type="button" className="btn btn-danger-ghost btn-sm" disabled={busy || self} onClick={() => setConfirm('delete')}><Trash2 size={15} /> Delete</button>
            </div>
            {self && <p className="help mt-1">You cannot suspend, demote or delete your own account here.</p>}
            <p className="help mt-1">Changing the plan to Pro grants access manually. It does not create a payment record.</p>
          </div>

          <div>
            <h3 className="mb-2" style={{ fontSize: '1rem' }}>Recent operations <span className="faint small">(details only, no file names or content)</span></h3>
            {data.recent.length === 0 ? <p className="muted small">No operations yet.</p> : (
              <div className="card table-wrap">
                <table className="table">
                  <thead><tr><th>When</th><th>Feature</th><th>Status</th><th className="num">Input</th><th>Counted</th></tr></thead>
                  <tbody>
                    {data.recent.map((o) => (
                      <tr key={o.id}><td className="nowrap muted">{formatDateTime(o.createdAt)}</td><td>{toolLabel(o.tool)}</td><td><StatusBadge status={o.status} /></td><td className="num">{o.inputBytes != null ? formatBytes(o.inputBytes) : '-'}</td><td>{o.counted ? 'Yes' : 'No'}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="grid grid-2">
            <div>
              <h3 className="mb-2" style={{ fontSize: '1rem' }}>Payments</h3>
              {data.payments.length === 0 ? <p className="muted small">No payments.</p> : (
                <ul className="activity">
                  {data.payments.map((p) => (
                    <li key={p.id}><span className="dot" /><div><strong>{formatMoney(p.amount, p.currency)} | {p.status === 'created' ? 'not completed' : p.status}</strong><span>{formatDateTime(p.paidAt || p.createdAt)}{p.verifiedVia ? ` | via ${p.verifiedVia}` : ''}</span></div></li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="mb-2" style={{ fontSize: '1rem' }}>Account activity</h3>
              <ul className="activity">
                {data.activity.slice(0, 8).map((a) => (
                  <li key={a.id}><span className="dot" /><div><strong>{activityLabel(a.type)}</strong><span>{formatDateTime(a.createdAt)}{a.ip ? ` | ${a.ip}` : ''}</span></div></li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog open={confirm === 'delete'} title="Delete this user?" confirmLabel="Delete user" danger busy={busy}
        onConfirm={() => act(async () => { await del('/admin/users/' + id); onClose(); }, 'User deleted.')} onCancel={() => setConfirm(null)}>
        <strong>{u?.email}</strong> and all of their files, documents, domains and history will be permanently removed. Completed payment records are anonymised for accounting.
      </ConfirmDialog>
      <ConfirmDialog open={confirm === 'suspend'} title="Suspend this account?" confirmLabel="Suspend" danger busy={busy}
        onConfirm={() => update({ status: 'suspended' }, 'Account suspended.')} onCancel={() => setConfirm(null)}>
        They will be signed out immediately and will not be able to sign in until you reactivate the account.
      </ConfirmDialog>
      <ConfirmDialog open={confirm === 'reset'} title="Reset usage limits?" confirmLabel="Reset usage" busy={busy}
        onConfirm={() => act(() => post('/admin/users/' + id + '/reset-usage'), 'Usage reset.')} onCancel={() => setConfirm(null)}>
        Their past operations stay in history but stop counting toward the plan limits.
      </ConfirmDialog>
    </Modal>
  );
}

export default function AdminUsers() {
  useTitle('Users');
  const [filters, setFilters] = useState({ q: '', plan: '', status: '', role: '' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [openId, setOpenId] = useState(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page, pageSize: PAGE_SIZE });
      for (const [k, v] of Object.entries(filters)) if (v.trim()) params.set(k, v.trim());
      setData(await get('/admin/users?' + params));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [filters, page]);

  useEffect(() => {
    const t = setTimeout(load, filters.q ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, filters.q]);

  const set = (k) => (e) => { setFilters((f) => ({ ...f, [k]: e.target.value })); setPage(1); };

  return (
    <div className="page">
      <PageHead title="Users" subtitle="Search accounts, change plans, suspend or remove users." />
      <div className="row row-wrap mb-2">
        <div className="input-group" style={{ flex: '1 1 260px', maxWidth: 360 }}>
          <input className="input" placeholder="Search by name or email" aria-label="Search users" value={filters.q} onChange={set('q')} />
          <span className="input-btn" style={{ pointerEvents: 'none' }}><Search size={17} /></span>
        </div>
        <select className="select" style={{ maxWidth: 150 }} aria-label="Plan" value={filters.plan} onChange={set('plan')}><option value="">All plans</option><option value="free">Free</option><option value="pro">Pro</option></select>
        <select className="select" style={{ maxWidth: 160 }} aria-label="Status" value={filters.status} onChange={set('status')}><option value="">All statuses</option><option value="active">Active</option><option value="suspended">Suspended</option></select>
        <select className="select" style={{ maxWidth: 150 }} aria-label="Role" value={filters.role} onChange={set('role')}><option value="">All roles</option><option value="user">Users</option><option value="admin">Admins</option></select>
      </div>

      {error && <Alert kind="danger">{error.message}</Alert>}
      {!data && !error ? <PageLoader /> : data && (
        <div className="card">
          {data.items.length === 0 ? <Empty icon={Users} title="No users match">Try changing your search or filters.</Empty> : (
            <>
              <div className="table-wrap">
                <table className="table stack-mobile">
                  <thead><tr><th>User</th><th>Plan</th><th>Status</th><th className="num">PDF ops</th><th className="num">AI queries</th><th>Joined</th><th /></tr></thead>
                  <tbody>
                    {data.items.map((u) => (
                      <tr key={u.id}>
                        <td data-label="User"><div className="cell-main">{u.name} {u.role === 'admin' && <ShieldAlert size={14} style={{ display: 'inline', verticalAlign: '-2px', color: 'var(--info)' }} aria-label="Administrator" />}</div><div className="cell-sub">{u.email} {!u.emailVerified && <span className="badge badge-warning">Unconfirmed</span>}</div></td>
                        <td data-label="Plan"><PlanBadge plan={u.plan} /></td>
                        <td data-label="Status">{u.status === 'active' ? <span className="badge badge-success">Active</span> : <span className="badge badge-danger">Suspended</span>}</td>
                        <td data-label="PDF ops" className="num">{u.pdfUsed}</td>
                        <td data-label="AI queries" className="num">{u.aiUsed}</td>
                        <td data-label="Joined" className="nowrap muted">{formatDate(u.createdAt)}</td>
                        <td className="table-actions"><button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenId(u.id)}>Manage</button></td>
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
      {openId && <UserDetail id={openId} onClose={() => setOpenId(null)} onChanged={load} />}
    </div>
  );
}
