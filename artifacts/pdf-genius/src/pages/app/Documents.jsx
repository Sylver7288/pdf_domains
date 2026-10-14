import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText, MessagesSquare, Sparkles, Trash2, UploadCloud } from 'lucide-react';
import { del, get, upload } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/AppContext.jsx';
import { formatBytes, formatDate } from '../../lib/format.js';
import { Alert, ConfirmDialog, Empty, PageHead, PageLoader } from '../../components/ui.jsx';
import { useTitle } from '../../components/layouts.jsx';

export default function Documents() {
  useTitle('My documents');
  const { limits } = useAuth();
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(null);
  const [busyDelete, setBusyDelete] = useState(false);
  const [drag, setDrag] = useState(false);
  const input = useRef(null);

  const load = useCallback(async () => {
    try {
      setData(await get('/documents'));
    } catch (e) {
      setError(e.message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const add = async (file) => {
    if (!file) return;
    setError(null);
    if (!(file.type === 'application/pdf' || /\.pdf$/i.test(file.name))) return setError('Please choose a PDF file.');
    if (file.size > limits.maxFileBytes) return setError(`That file is ${formatBytes(file.size)}. Your plan allows up to ${Math.round(limits.maxFileBytes / 1048576)} MB.`);
    const form = new FormData();
    form.append('file', file, file.name);
    setUploading(true);
    try {
      const res = await upload('/documents', form);
      toast.success(`"${res.document.name}" added.`);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setUploading(false);
    }
  };

  const remove = async () => {
    setBusyDelete(true);
    try {
      await del('/documents/' + removing.id);
      toast.success('Document deleted.');
      setRemoving(null);
      await load();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusyDelete(false);
    }
  };

  return (
    <div className="page">
      <PageHead title="My documents" subtitle="PDFs you have added for the AI. We keep only their text, and only you can see them." />

      <div
        className={'dropzone compact mb-2' + (drag ? ' drag' : '')}
        role="button"
        tabIndex={0}
        aria-label="Add a PDF document"
        onClick={() => !uploading && input.current?.click()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), !uploading && input.current?.click())}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files?.[0]); }}
      >
        {uploading ? <><span className="spinner spinner-lg" /><div className="dz-hint">Reading the document...</div></> : (
          <>
            <div className="dz-icon" style={{ width: 44, height: 44, borderRadius: 12 }}><UploadCloud /></div>
            <strong>Drop a PDF here or click to add one</strong>
            <div className="dz-hint">{data ? `${data.items.length} of ${data.limit} saved documents` : ''} | up to {Math.round(limits.maxFileBytes / 1048576)} MB</div>
          </>
        )}
        <input ref={input} type="file" hidden accept="application/pdf,.pdf" onChange={(e) => { add(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      {error && <div className="mb-2"><Alert kind="danger">{error}</Alert></div>}

      {!data ? <PageLoader /> : data.items.length === 0 ? (
        <div className="card"><Empty icon={FileText} title="No documents yet">Add a PDF above, then summarise it or chat with it.</Empty></div>
      ) : (
        <div className="grid grid-3">
          {data.items.map((d) => (
            <div className="card card-pad stack stack-md" key={d.id}>
              <div className="row" style={{ alignItems: 'flex-start' }}>
                <span className="file-ico" style={{ width: 42, height: 42, borderRadius: 12, background: 'var(--brand-soft)', color: 'var(--brand-ink)', display: 'grid', placeItems: 'center', flex: 'none' }}><FileText size={20} /></span>
                <div style={{ minWidth: 0 }}>
                  <strong className="truncate" style={{ display: 'block' }} title={d.name}>{d.name}</strong>
                  <span className="small faint">{d.pages} pages | {formatBytes(d.size)} | added {formatDate(d.createdAt)}</span>
                </div>
              </div>
              <div className="row row-wrap">
                <Link to={`/ai/summarize?doc=${d.id}`} className="btn btn-secondary btn-sm"><Sparkles size={15} /> Summarise</Link>
                <Link to={`/ai/chat?doc=${d.id}`} className="btn btn-secondary btn-sm"><MessagesSquare size={15} /> Chat</Link>
                <button type="button" className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }} onClick={() => setRemoving(d)} aria-label={`Delete ${d.name}`}><Trash2 size={15} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog open={Boolean(removing)} title="Delete this document?" confirmLabel="Delete" danger busy={busyDelete} onConfirm={remove} onCancel={() => setRemoving(null)}>
        <strong>{removing?.name}</strong> and its chat history will be deleted. Queries you already used are not refunded.
      </ConfirmDialog>
    </div>
  );
}
