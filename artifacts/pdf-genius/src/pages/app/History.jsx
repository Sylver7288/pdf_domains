import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, Eye, FileText, Trash2 } from 'lucide-react';
import { del, get, post } from '../../lib/api.js';
import { useToast } from '../../context/AppContext.jsx';
import { toolLabel } from '../../lib/tools.js';
import { formatBytes, formatDateTime } from '../../lib/format.js';
import { Alert, ConfirmDialog, CopyButton, Empty, Modal, PageHead, PageLoader, Pagination, StatusBadge } from '../../components/ui.jsx';
import { Markdown } from '../../components/Markdown.jsx';
import { useTitle } from '../../components/layouts.jsx';

const PAGE_SIZE = 15;

function detail(o) {
  const m = o.meta || {};
  if (o.status === 'failed') return o.error || 'Failed';
  if (o.kind === 'ai') return m.question || m.message || (m.length && `${m.length} summary`) || (m.count && `${m.count} key points`) || '';
  if (o.tool === 'compress' && m.savedPercent != null) return m.noGain ? 'Already optimised' : `Saved ${m.savedPercent}%`;
  if (m.pages) return `${m.pages} page${m.pages === 1 ? '' : 's'}`;
  return '';
}

export default function History() {
  useTitle('History');
  const toast = useToast();
  const [kind, setKind] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [viewing, setViewing] = useState(null); // { op, result }
  const [loadingView, setLoadingView] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams({ page, pageSize: PAGE_SIZE });
      if (kind) q.set('kind', kind);
      setData(await get('/history?' + q));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [kind, page]);

  useEffect(() => { load(); }, [load]);

  const openResult = async (op) => {
    setLoadingView(true);
    setViewing({ op, result: null });
    try {
      const res = await get('/history/' + op.id);
      setViewing({ op, result: res.result });
    } catch (e) {
      toast.error(e.message);
      setViewing(null);
    } finally {
      setLoadingView(false);
    }
  };

  const removeFile = async (op) => {
    try {
      await del('/files/' + op.id);
      toast.success('File deleted.');
      load();
    } catch (e) {
      toast.error(e.message);
    }
  };

  const clearAll = async () => {
    setClearing(true);
    try {
      const res = await post('/history/clear');
      toast.success(`Deleted ${res.filesDeleted} stored file${res.filesDeleted === 1 ? '' : 's'} and cleared your history details.`);
      setConfirmClear(false);
      load();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="page">
      <PageHead
        title="History"
        subtitle="Everything you have processed, with downloads for files that are still stored."
        actions={<button type="button" className="btn btn-danger-ghost" onClick={() => setConfirmClear(true)}><Trash2 size={16} /> Clear history</button>}
      />

      <div className="segmented mb-2" role="group" aria-label="Filter">
        {[['', 'All'], ['pdf', 'PDF tools'], ['ai', 'AI']].map(([v, label]) => (
          <button type="button" key={v || 'all'} aria-pressed={kind === v} onClick={() => { setKind(v); setPage(1); }}>{label}</button>
        ))}
      </div>

      {error && <Alert kind="danger">{error.message}</Alert>}
      {!data && !error ? <PageLoader /> : data && (
        <div className="card">
          {data.items.length === 0 ? (
            <Empty icon={FileText} title="Nothing here yet" action={<Link to="/tools" className="btn btn-primary btn-sm">Browse tools</Link>}>
              When you process a file or ask the AI something, it will appear here.
            </Empty>
          ) : (
            <>
              <div className="table-wrap">
                <table className="table stack-mobile">
                  <thead><tr><th>When</th><th>Tool</th><th>Input</th><th>Details</th><th>Status</th><th /></tr></thead>
                  <tbody>
                    {data.items.map((o) => (
                      <tr key={o.id}>
                        <td data-label="When" className="nowrap muted">{formatDateTime(o.createdAt)}</td>
                        <td data-label="Tool"><span className="cell-main">{toolLabel(o.tool)}</span></td>
                        <td data-label="Input" className="cell-file"><span className="truncate" style={{ display: 'block' }}>{o.inputName || <span className="faint">Cleared</span>}</span></td>
                        <td data-label="Details" className="cell-file muted"><span className="truncate" style={{ display: 'block' }}>{detail(o)}</span></td>
                        <td data-label="Status"><StatusBadge status={o.status} /></td>
                        <td className="table-actions">
                          {o.kind === 'ai' && o.hasResult && <button type="button" className="btn btn-secondary btn-sm" onClick={() => openResult(o)}><Eye size={15} /> View</button>}
                          {o.downloadable && (
                            <>
                              <a className="btn btn-secondary btn-sm" href={o.downloadUrl} download><Download size={15} /> {formatBytes(o.outputBytes)}</a>
                              <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => removeFile(o)} aria-label="Delete stored file"><Trash2 size={15} /></button>
                            </>
                          )}
                          {o.kind === 'pdf' && o.status === 'success' && !o.downloadable && <span className="faint small">Expired</span>}
                        </td>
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

      <Modal open={Boolean(viewing)} title={viewing ? toolLabel(viewing.op.tool) + ' result' : ''} onClose={() => setViewing(null)} wide
        footer={viewing?.result ? <CopyButton text={viewing.result} /> : null}>
        {loadingView || !viewing?.result ? <PageLoader label="" /> : (
          <>
            <p className="muted small mb-2">{viewing.op.inputName} | {formatDateTime(viewing.op.createdAt)}</p>
            <Markdown>{viewing.result}</Markdown>
          </>
        )}
      </Modal>

      <ConfirmDialog open={confirmClear} title="Clear your history?" confirmLabel="Delete everything" danger busy={clearing} onConfirm={clearAll} onCancel={() => setConfirmClear(false)}>
        This deletes every stored output file and removes file names and AI answers from your history. Your usage counters are not reset.
      </ConfirmDialog>
    </div>
  );
}
