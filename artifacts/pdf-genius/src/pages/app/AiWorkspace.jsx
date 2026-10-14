import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, useParams, useSearchParams } from 'react-router-dom';
import { Bot, Crown, FileText, Plus, Send, Sparkles, Trash2, UploadCloud, User } from 'lucide-react';
import { del, get, post, upload } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useConfig, useToast } from '../../context/AppContext.jsx';
import { AI_MODES, aiModeBySlug } from '../../lib/tools.js';
import { formatBytes } from '../../lib/format.js';
import { Alert, ConfirmDialog, CopyButton, PageHead, PageLoader } from '../../components/ui.jsx';
import { Markdown } from '../../components/Markdown.jsx';
import { useTitle } from '../../components/layouts.jsx';
import { useNeedsVerification } from '../../components/VerifyBanner.jsx';
import { NotFound } from '../public/Marketing.jsx';

function AiUsage({ usage, isPro }) {
  if (!usage) return null;
  const { ai } = usage;
  if (ai.limit === -1) return <span className="badge badge-brand"><Crown /> Pro: unlimited AI queries</span>;
  const left = ai.remaining;
  const label = ai.window === 'day' ? `${left} of ${ai.limit} AI queries left today` : `${left} of ${ai.limit} free AI queries left`;
  return <span className={'badge ' + (left === 0 ? 'badge-danger' : left <= 1 ? 'badge-warning' : isPro ? 'badge-brand' : '')}>{label}</span>;
}

// Runs one AI request and keeps the usage meter in sync.
function useAiAction({ docId, path, onResult }) {
  const { setUsage } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (body) => {
    setBusy(true);
    setError(null);
    try {
      const res = await post(path, { documentId: docId, ...body });
      setUsage(res.usage);
      onResult?.(res, body);
      return res;
    } catch (e) {
      setError(e);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, error, clearError: () => setError(null) };
}

function ErrorBox({ error }) {
  if (!error) return null;
  const upgrade = ['LIMIT_REACHED'].includes(error.code);
  return (
    <Alert kind="danger" action={upgrade ? <Link to="/billing" className="btn btn-primary btn-sm">Upgrade</Link> : null}>
      {error.message}
    </Alert>
  );
}

function Truncated({ res }) {
  if (!res?.truncated) return null;
  return (
    <Alert kind="info">
      This document is longer than your plan reads at once, so the AI used pages 1 to {res.includedPages} of {res.totalPages}. Pro reads much longer documents.
    </Alert>
  );
}

function ResultCard({ title, text, children }) {
  return (
    <div className="card">
      <div className="card-head">
        <Sparkles size={18} style={{ color: 'var(--brand-ink)' }} />
        <h3>{title}</h3>
        <div className="actions"><CopyButton text={text} /></div>
      </div>
      <div className="card-body">{children}</div>
    </div>
  );
}

/* ----------------------------- Modes ----------------------------- */

function SummarizeMode({ docId, disabled }) {
  const [length, setLength] = useState('medium');
  const [out, setOut] = useState(null);
  const { run, busy, error } = useAiAction({ docId, path: '/ai/summarize', onResult: setOut });
  useEffect(() => {
    setOut(null);
  }, [docId]);
  return (
    <div className="stack stack-md">
      <div className="card card-pad stack stack-md">
        <div className="field">
          <span className="label">Summary length</span>
          <div className="segmented" role="group" aria-label="Summary length">
            {[['short', 'Short'], ['medium', 'Medium'], ['detailed', 'Detailed']].map(([v, label]) => (
              <button type="button" key={v} aria-pressed={length === v} onClick={() => setLength(v)}>{label}</button>
            ))}
          </div>
        </div>
        <div>
          <button type="button" className="btn btn-primary" disabled={disabled || busy} onClick={() => run({ length })}>
            {busy ? <span className="spinner" /> : <Sparkles size={17} />} {busy ? 'Reading the document...' : 'Summarise this PDF'}
          </button>
        </div>
      </div>
      <ErrorBox error={error} />
      <Truncated res={out} />
      {out && <ResultCard title="Summary" text={out.result}><Markdown>{out.result}</Markdown></ResultCard>}
    </div>
  );
}

function KeyPointsMode({ docId, disabled }) {
  const [count, setCount] = useState(8);
  const [out, setOut] = useState(null);
  const { run, busy, error } = useAiAction({ docId, path: '/ai/key-points', onResult: setOut });
  useEffect(() => {
    setOut(null);
  }, [docId]);
  const plain = out?.points?.map((p, i) => `${i + 1}. ${p.point}${p.page ? ` (p. ${p.page})` : ''}`).join('\n') || out?.result || '';
  return (
    <div className="stack stack-md">
      <div className="card card-pad stack stack-md">
        <div className="field" style={{ maxWidth: 260 }}>
          <label className="label" htmlFor="kp-count">Number of key points</label>
          <select id="kp-count" className="select" value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {[5, 8, 10, 15, 20].map((n) => <option key={n} value={n}>{n} key points</option>)}
          </select>
        </div>
        <div>
          <button type="button" className="btn btn-primary" disabled={disabled || busy} onClick={() => run({ count })}>
            {busy ? <span className="spinner" /> : <Sparkles size={17} />} {busy ? 'Extracting...' : 'Extract key points'}
          </button>
        </div>
      </div>
      <ErrorBox error={error} />
      <Truncated res={out} />
      {out && (
        <ResultCard title="Key points" text={plain}>
          {out.points?.length ? (
            <ol className="points">
              {out.points.map((p, i) => (
                <li key={i}>
                  <span className="point-n">{i + 1}</span>
                  <span>{p.point}</span>
                  {p.page && <span className="cite">p. {p.page}</span>}
                </li>
              ))}
            </ol>
          ) : <Markdown>{out.result}</Markdown>}
        </ResultCard>
      )}
    </div>
  );
}

function QaMode({ docId, disabled }) {
  const [question, setQuestion] = useState('');
  const [items, setItems] = useState([]);
  const { run, busy, error } = useAiAction({
    docId,
    path: '/ai/qa',
    onResult: (res) => {
      setItems((list) => [{ id: res.operationId, question: res.question, answer: res.result, truncated: res.truncated }, ...list]);
      setQuestion('');
    },
  });
  useEffect(() => {
    setItems([]);
  }, [docId]);
  const submit = (e) => {
    e.preventDefault();
    if (question.trim().length >= 3) run({ question: question.trim() });
  };
  return (
    <div className="stack stack-md">
      <form className="card card-pad stack stack-md" onSubmit={submit}>
        <div className="field">
          <label className="label" htmlFor="qa-q">Your question</label>
          <textarea id="qa-q" className="textarea" rows={3} maxLength={2000} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="For example: What are the payment terms, and when is the first payment due?" />
          <span className="help">The answer is based only on this document, with page references.</span>
        </div>
        <div>
          <button className="btn btn-primary" disabled={disabled || busy || question.trim().length < 3}>
            {busy ? <span className="spinner" /> : <Send size={17} />} {busy ? 'Finding the answer...' : 'Ask'}
          </button>
        </div>
      </form>
      <ErrorBox error={error} />
      {items.map((it) => (
        <div className="card" key={it.id}>
          <div className="card-head"><User size={18} /><h3 className="truncate">{it.question}</h3><div className="actions"><CopyButton text={it.answer} /></div></div>
          <div className="card-body"><Markdown>{it.answer}</Markdown></div>
        </div>
      ))}
    </div>
  );
}

function ChatMode({ docId, disabled }) {
  const { setUsage } = useAuth();
  const toast = useToast();
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const endRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    get('/ai/chat/' + docId)
      .then((r) => !cancelled && setMessages(r.messages))
      .catch(() => !cancelled && setMessages([]))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [docId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [messages, busy]);

  const send = async (e) => {
    e?.preventDefault();
    const message = text.trim();
    if (!message || busy || disabled) return;
    setError(null);
    setBusy(true);
    setMessages((m) => [...m, { id: 'tmp-' + Date.now(), role: 'user', content: message }]);
    setText('');
    try {
      const res = await post('/ai/chat', { documentId: docId, message });
      setUsage(res.usage);
      setMessages((m) => [...m, { id: 'a-' + res.operationId, role: 'model', content: res.result }]);
    } catch (err) {
      setError(err);
      setMessages((m) => m.slice(0, -1));
      setText(message);
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    try {
      await del('/ai/chat/' + docId);
      setMessages([]);
      toast.success('Conversation cleared.');
    } catch (err) {
      toast.error(err.message);
    }
    setConfirmClear(false);
  };

  return (
    <div className="card chat">
      <div className="card-head">
        <Bot size={18} style={{ color: 'var(--brand-ink)' }} />
        <h3>Conversation</h3>
        <div className="actions">
          <button type="button" className="btn btn-ghost btn-sm" disabled={!messages.length} onClick={() => setConfirmClear(true)}><Trash2 size={15} /> Clear</button>
        </div>
      </div>
      <div className="chat-thread" aria-live="polite">
        {loading ? <PageLoader label="Loading conversation..." /> : (
          <>
            {messages.length === 0 && (
              <div className="empty" style={{ padding: '32px 12px' }}>
                <Bot />
                <h3>Ask me anything about this document</h3>
                <p>Each message you send uses one AI query.</p>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={'msg ' + (m.role === 'user' ? 'user' : 'ai')}>
                <span className="msg-ico" aria-hidden="true">{m.role === 'user' ? <User size={16} /> : <Sparkles size={16} />}</span>
                <div className="msg-body">{m.role === 'user' ? <p style={{ whiteSpace: 'pre-wrap' }}>{m.content}</p> : <Markdown>{m.content}</Markdown>}</div>
              </div>
            ))}
            {busy && <div className="msg ai"><span className="msg-ico"><Sparkles size={16} /></span><div className="msg-body"><span className="typing-dots"><i /><i /><i /></span></div></div>}
            <div ref={endRef} />
          </>
        )}
      </div>
      {error && <div style={{ padding: '0 18px 12px' }}><ErrorBox error={error} /></div>}
      <form className="chat-input" onSubmit={send}>
        <textarea
          className="textarea"
          rows={1}
          maxLength={4000}
          value={text}
          disabled={disabled}
          placeholder={disabled ? 'No AI queries left' : 'Type your question and press Enter'}
          aria-label="Message"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
        />
        <button className="btn btn-primary btn-icon" disabled={disabled || busy || !text.trim()} aria-label="Send message"><Send size={18} /></button>
      </form>
      <ConfirmDialog open={confirmClear} title="Clear this conversation?" confirmLabel="Clear" danger onConfirm={clear} onCancel={() => setConfirmClear(false)}>
        The messages for this document will be deleted. Queries you already used are not refunded.
      </ConfirmDialog>
    </div>
  );
}

/* --------------------------- Workspace --------------------------- */

export default function AiWorkspace() {
  const { mode } = useParams();
  const info = aiModeBySlug(mode);
  useTitle(info?.name || 'AI assistant');
  const { user, usage, limits, setUsage } = useAuth();
  const { config } = useConfig();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [docs, setDocs] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const [drag, setDrag] = useState(false);
  const fileInput = useRef(null);

  const selected = Number(params.get('doc')) || null;
  const isPro = user.plan === 'pro';
  const needsVerify = useNeedsVerification();

  const load = useCallback(async () => {
    try {
      const res = await get('/documents');
      setDocs(res);
      return res;
    } catch {
      setDocs({ items: [], limit: limits.maxDocuments });
      return null;
    }
  }, [limits.maxDocuments]);

  useEffect(() => { load(); }, [load]);

  // Keep a valid document selected: the one in the URL, otherwise the newest.
  useEffect(() => {
    if (!docs) return;
    const exists = docs.items.some((d) => d.id === selected);
    if (!exists && docs.items.length) setParams({ doc: String(docs.items[0].id) }, { replace: true });
    if (!docs.items.length && selected) setParams({}, { replace: true });
  }, [docs, selected, setParams]);

  const choose = (id) => setParams({ doc: String(id) });

  const addFile = async (file) => {
    if (!file) return;
    setUploadError(null);
    if (!(file.type === 'application/pdf' || /\.pdf$/i.test(file.name))) return setUploadError('Please choose a PDF file.');
    if (file.size > limits.maxFileBytes) return setUploadError(`That file is ${formatBytes(file.size)}. Your plan allows up to ${Math.round(limits.maxFileBytes / 1048576)} MB.`);
    const form = new FormData();
    form.append('file', file, file.name);
    setUploading(true);
    try {
      const res = await upload('/documents', form);
      toast.success(`"${res.document.name}" is ready.`);
      await load();
      setParams({ doc: String(res.document.id) });
    } catch (e) {
      setUploadError(e.message);
    } finally {
      setUploading(false);
    }
  };

  if (!info) return <NotFound />;
  const Icon = info.icon;
  const outOfQueries = usage && usage.ai.limit !== -1 && usage.ai.remaining === 0;
  const aiOff = config && !config.features.ai;
  const selectedDoc = docs?.items.find((d) => d.id === selected);
  const disabled = outOfQueries || aiOff || needsVerify;

  return (
    <div className="page">
      <PageHead title={info.name} subtitle={info.tagline} actions={<AiUsage usage={usage} isPro={isPro} />} />

      <div className="tabs mb-2" role="tablist" aria-label="AI features">
        {AI_MODES.map((m) => (
          <NavLink key={m.slug} to={{ pathname: `/ai/${m.slug}`, search: selected ? `?doc=${selected}` : '' }} className={({ isActive }) => 'tab' + (isActive ? ' active' : '')}>
            <m.icon /> {m.short}
          </NavLink>
        ))}
      </div>

      {needsVerify && <div className="mb-2"><Alert kind="warning">Confirm your email address to use the AI features. Use the banner at the top of the page to resend the link.</Alert></div>}
      {aiOff && <div className="mb-2"><Alert kind="warning">AI features are not available right now because the server has no AI key configured. Please try again later.</Alert></div>}
      {outOfQueries && (
        <div className="mb-2">
          <Alert kind="warning" action={<Link to="/billing" className="btn btn-primary btn-sm"><Crown size={15} /> Upgrade</Link>}>
            {usage.ai.window === 'day' ? 'You have reached the daily AI allowance. It resets at midnight UTC.' : `You have used all ${usage.ai.limit} free AI queries. Upgrade to Pro to keep going.`}
          </Alert>
        </div>
      )}

      <div className="ai-layout">
        <aside className="stack stack-md" aria-label="Document">
          <div className="card card-pad stack stack-md">
            <h3 className="row"><FileText size={18} /> Document</h3>
            {docs === null ? <PageLoader label="" /> : docs.items.length > 0 && (
              <div className="field">
                <label className="label" htmlFor="doc-select">Choose a document</label>
                <select id="doc-select" className="select" value={selected || ''} onChange={(e) => choose(e.target.value)}>
                  {docs.items.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
                {selectedDoc && <span className="help">{selectedDoc.pages} pages | {formatBytes(selectedDoc.size)} | {selectedDoc.chars.toLocaleString()} characters</span>}
              </div>
            )}
            <div
              className={'dropzone compact' + (drag ? ' drag' : '')}
              role="button"
              tabIndex={0}
              aria-label="Add a PDF"
              onClick={() => !uploading && fileInput.current?.click()}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), !uploading && fileInput.current?.click())}
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); addFile(e.dataTransfer.files?.[0]); }}
            >
              {uploading ? <><span className="spinner spinner-lg" /><div className="dz-hint">Reading the document...</div></> : (
                <>
                  <div className="dz-icon" style={{ width: 42, height: 42, borderRadius: 12 }}>{docs?.items.length ? <Plus /> : <UploadCloud />}</div>
                  <strong>{docs?.items.length ? 'Add another PDF' : 'Add a PDF to get started'}</strong>
                  <div className="dz-hint">PDF with selectable text | up to {Math.round(limits.maxFileBytes / 1048576)} MB</div>
                </>
              )}
              <input ref={fileInput} type="file" hidden accept="application/pdf,.pdf" onChange={(e) => { addFile(e.target.files?.[0]); e.target.value = ''; }} />
            </div>
            {uploadError && <Alert kind="danger">{uploadError}</Alert>}
            {docs && <p className="help">{docs.items.length} of {docs.limit} saved documents. <Link to="/documents">Manage</Link></p>}
          </div>
        </aside>

        <section aria-label={info.name} style={{ minWidth: 0 }}>
          {docs === null ? <PageLoader /> : !selected ? (
            <div className="card empty">
              <Icon />
              <h3>Add a document to begin</h3>
              <p>Upload a PDF on the left. We extract its text once, and you can then use any AI feature on it.</p>
            </div>
          ) : (
            <div key={selected + mode}>
              {mode === 'summarize' && <SummarizeMode docId={selected} disabled={disabled} />}
              {mode === 'key-points' && <KeyPointsMode docId={selected} disabled={disabled} />}
              {mode === 'qa' && <QaMode docId={selected} disabled={disabled} />}
              {mode === 'chat' && <ChatMode docId={selected} disabled={disabled} />}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
