import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, Check, Crown, Download, FileText, RotateCcw, Trash2, UploadCloud, X } from 'lucide-react';
import { upload } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { toolBySlug } from '../../lib/tools.js';
import { formatBytes, formatDate, formatNumber } from '../../lib/format.js';
import { Alert, PageHead } from '../../components/ui.jsx';
import { ToolField } from '../../components/Fields.jsx';
import { useTitle } from '../../components/layouts.jsx';
import { useNeedsVerification } from '../../components/VerifyBanner.jsx';
import { NotFound } from '../public/Marketing.jsx';

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|tiff?)$/i;

function acceptsFile(kind, file) {
  if (kind === 'image') return /^image\/(jpeg|png|webp|gif|tiff)$/.test(file.type) || IMAGE_EXT.test(file.name);
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

function initialValues(tool) {
  const v = {};
  for (const f of tool.fields) {
    if (f.type === 'checks') for (const o of f.options) v[o.name] = o.default ?? true;
    else v[f.name] = f.default ?? '';
  }
  return v;
}

// Plain-language summary of what the tool did, built from the real metadata returned by the server.
function summarise(tool, op) {
  const m = op.meta || {};
  switch (tool.slug) {
    case 'merge': return [`Merged ${m.files} files into ${formatNumber(m.pages)} pages.`];
    case 'split': return [m.files > 1 ? `Created ${m.files} files from a ${m.sourcePages} page document.` : `Created 1 file from a ${m.sourcePages} page document.`];
    case 'compress':
      return m.noGain
        ? ['This PDF is already well optimised, so we returned it unchanged. It did not use any of your free operations.']
        : [`Reduced from ${formatBytes(m.originalBytes)} to ${formatBytes(m.outputBytes)}, saving ${m.savedPercent}%.`,
          m.imagesRecompressed ? `${m.imagesRecompressed} of ${m.images} images were recompressed.` : 'No large images needed recompressing; the file structure was optimised.'];
    case 'protect': return [`Encrypted with ${m.algorithm}. The password is required to open the file.`, ...(m.restrictions?.length ? [`Restricted: ${m.restrictions.join(', ')}.`] : [])];
    case 'watermark': return [`Added the watermark to ${m.watermarkedPages} of ${m.pages} pages.`];
    case 'image-to-pdf': return [`Created a ${m.pages} page PDF from ${m.images} image${m.images === 1 ? '' : 's'}.`];
    case 'pdf-to-image': return [`Converted ${m.pages} page${m.pages === 1 ? '' : 's'} at ${m.dpi} DPI as ${String(m.format).toUpperCase()}.`];
    case 'rotate': return [`Rotated ${m.rotatedPages || m.pages} page${(m.rotatedPages || m.pages) === 1 ? '' : 's'} by ${m.rotation}°.`];
    default: return [];
  }
}

function UsageNote({ usage, isPro }) {
  if (!usage) return null;
  if (isPro) return <span className="badge badge-brand"><Crown /> Pro: unlimited PDF operations</span>;
  const left = usage.pdf.remaining;
  return (
    <span className={'badge ' + (left === 0 ? 'badge-danger' : left === 1 ? 'badge-warning' : '')}>
      {left} of {usage.pdf.limit} free PDF operations left
    </span>
  );
}

function ToolWorkspace({ tool }) {
  useTitle(tool.name);
  const { user, usage, limits, setUsage } = useAuth();
  const isPro = user.plan === 'pro';
  const fileInput = useRef(null);
  const abortRef = useRef(null);
  const idCounter = useRef(1);

  const [files, setFiles] = useState([]);
  const [values, setValues] = useState(() => initialValues(tool));
  const [phase, setPhase] = useState('idle'); // idle | running | done
  const [progress, setProgress] = useState({ phase: 'upload', percent: 0 });
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState([]);
  const [result, setResult] = useState(null);
  const [drag, setDrag] = useState(false);

  const outOfOps = !isPro && usage && usage.pdf.remaining === 0;
  const needsVerify = useNeedsVerification();
  const maxFiles = tool.multiple ? limits.maxFiles : 1;
  const minFiles = tool.minFiles || 1;
  const setValue = useCallback((name, v) => setValues((s) => ({ ...s, [name]: v })), []);

  // Image previews are created for image tools and always released again.
  const previews = useMemo(() => (tool.accept === 'image' ? files.map((f) => URL.createObjectURL(f.file)) : []), [files, tool.accept]);
  useEffect(() => () => {
    previews.forEach((u) => URL.revokeObjectURL(u));
  }, [previews]);
  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  const addFiles = (list) => {
    const incoming = Array.from(list || []);
    const problems = [];
    const accepted = [];
    for (const file of incoming) {
      if (!acceptsFile(tool.accept, file)) problems.push(`"${file.name}" is not ${tool.accept === 'image' ? 'a JPG, PNG, WebP, GIF or TIFF image' : 'a PDF file'}.`);
      else if (file.size === 0) problems.push(`"${file.name}" is empty.`);
      else if (file.size > limits.maxFileBytes) {
        problems.push(`"${file.name}" is ${formatBytes(file.size)}, which is over your ${Math.round(limits.maxFileBytes / 1048576)} MB limit${isPro ? '.' : '. Pro allows larger files.'}`);
      } else accepted.push({ id: idCounter.current++, file });
    }
    let next = tool.multiple ? [...files, ...accepted] : accepted.slice(0, 1);
    if (next.length > maxFiles) {
      problems.push(`You can add up to ${maxFiles} files on your plan, so extra files were skipped.`);
      next = next.slice(0, maxFiles);
    }
    if (!tool.multiple && accepted.length > 1) problems.push('This tool works on one file at a time, so only the first was used.');
    setNotice(problems);
    if (accepted.length) {
      setFiles(next);
      setResult(null);
      setError(null);
      setPhase('idle');
    }
  };

  const move = (index, delta) => {
    setFiles((list) => {
      const next = [...list];
      const j = index + delta;
      if (j < 0 || j >= next.length) return list;
      [next[index], next[j]] = [next[j], next[index]];
      return next;
    });
  };

  const reset = () => {
    setFiles([]);
    setResult(null);
    setError(null);
    setNotice([]);
    setPhase('idle');
    setValues(initialValues(tool));
  };

  const visibleFields = tool.fields.filter((f) => !f.showIf || f.showIf(values));
  const validationError = files.length < minFiles
    ? (files.length === 0 ? null : `Add at least ${minFiles} files to continue.`)
    : tool.validate?.(values) || null;
  const canRun = files.length >= minFiles && !validationError && !outOfOps && !needsVerify && phase !== 'running';

  const run = async () => {
    setError(null);
    const form = new FormData();
    for (const f of files) form.append(tool.multiple ? 'files' : 'file', f.file, f.file.name);
    for (const f of visibleFields) {
      if (f.clientOnly) continue;
      if (f.type === 'checks') {
        for (const o of f.options) form.append(o.name, String(Boolean(values[o.name])));
        continue;
      }
      let v = values[f.name];
      if (v === '' || v === undefined || v === null) continue;
      if (f.pro && !isPro) continue;
      if (f.transform) v = f.transform(v);
      form.append(f.name, String(v));
    }
    abortRef.current = new AbortController();
    setPhase('running');
    setProgress({ phase: 'upload', percent: 0 });
    try {
      const res = await upload('/tools/' + tool.slug, form, { onProgress: setProgress, signal: abortRef.current.signal });
      setUsage(res.usage);
      setResult(res.operation);
      setPhase('done');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError(err);
      setPhase('idle');
    }
  };

  const Icon = tool.icon;
  const running = phase === 'running';

  return (
    <div className="page">
      <PageHead
        title={tool.name}
        subtitle={tool.description}
        actions={<UsageNote usage={usage} isPro={isPro} />}
      />

      {outOfOps && (
        <div className="mb-2">
          <Alert kind="warning" action={<Link to="/billing" className="btn btn-primary btn-sm"><Crown size={15} /> Upgrade</Link>}>
            You have used all {usage.pdf.limit} free PDF operations. Upgrade to Pro for unlimited processing.
          </Alert>
        </div>
      )}

      {needsVerify && (
        <div className="mb-2">
          <Alert kind="warning">Confirm your email address to use the tools. Use the banner at the top of the page to resend the link.</Alert>
        </div>
      )}

      {phase === 'done' && result ? (
        <div className="card result-card">
          <div className="result-head">
            <span className="result-check"><Check size={26} /></span>
            <div>
              <h2>Your file is ready</h2>
              {summarise(tool, result).map((line) => <p key={line} className="muted">{line}</p>)}
            </div>
          </div>
          <div className="result-file">
            <span className="file-ico"><FileText size={20} /></span>
            <div className="file-meta">
              <strong className="truncate">{result.outputName}</strong>
              <span>{formatBytes(result.outputBytes)}{result.expiresAt ? ` | available until ${formatDate(result.expiresAt)}` : ''}</span>
            </div>
            {result.downloadUrl && (
              <a className="btn btn-primary" href={result.downloadUrl} download={result.outputName}>
                <Download size={17} /> Download
              </a>
            )}
          </div>
          <div className="row row-wrap mt-3">
            <button type="button" className="btn btn-secondary" onClick={reset}><RotateCcw size={16} /> Process another file</button>
            <Link to="/history" className="btn btn-ghost">View history</Link>
          </div>
        </div>
      ) : (
        <div className="tool-layout">
          <div className="stack stack-md" style={{ minWidth: 0 }}>
            <div
              className={'dropzone' + (drag ? ' drag' : '') + (files.length ? ' compact' : '')}
              role="button"
              tabIndex={0}
              aria-label={`Choose ${tool.accept === 'image' ? 'images' : 'a PDF'} to upload`}
              onClick={() => fileInput.current?.click()}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), fileInput.current?.click())}
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles(e.dataTransfer.files); }}
            >
              <div className="dz-icon"><UploadCloud /></div>
              <strong>{files.length && tool.multiple ? 'Add more files' : `Drop ${tool.accept === 'image' ? 'images' : tool.multiple ? 'PDFs' : 'a PDF'} here, or click to browse`}</strong>
              <div className="dz-hint">
                {tool.accept === 'image' ? 'JPG, PNG, WebP, GIF or TIFF' : 'PDF files only'} | up to {Math.round(limits.maxFileBytes / 1048576)} MB each
                {tool.multiple ? ` | up to ${maxFiles} files` : ''}
              </div>
              <input
                ref={fileInput}
                type="file"
                hidden
                multiple={tool.multiple}
                accept={tool.accept === 'image' ? 'image/jpeg,image/png,image/webp,image/gif,image/tiff' : 'application/pdf,.pdf'}
                onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
              />
            </div>

            {notice.length > 0 && (
              <Alert kind="warning">
                <ul>{notice.map((n) => <li key={n}>{n}</li>)}</ul>
              </Alert>
            )}

            {files.length > 0 && (
              <div className="file-list" aria-label="Selected files">
                {files.map((f, i) => (
                  <div className="file-row" key={f.id}>
                    {tool.multiple && <span className="file-order">{i + 1}</span>}
                    {tool.accept === 'image'
                      ? <img className="file-thumb" src={previews[i]} alt="" />
                      : <span className="file-ico"><FileText /></span>}
                    <div className="file-meta">
                      <strong className="truncate">{f.file.name}</strong>
                      <span>{formatBytes(f.file.size)}</span>
                    </div>
                    {tool.multiple && files.length > 1 && (
                      <>
                        <button type="button" className="btn btn-ghost btn-icon" onClick={() => move(i, -1)} disabled={i === 0 || running} aria-label={`Move ${f.file.name} up`}><ArrowUp size={17} /></button>
                        <button type="button" className="btn btn-ghost btn-icon" onClick={() => move(i, 1)} disabled={i === files.length - 1 || running} aria-label={`Move ${f.file.name} down`}><ArrowDown size={17} /></button>
                      </>
                    )}
                    <button type="button" className="btn btn-ghost btn-icon" onClick={() => setFiles((l) => l.filter((x) => x.id !== f.id))} disabled={running} aria-label={`Remove ${f.file.name}`}>
                      {tool.multiple ? <Trash2 size={17} /> : <X size={17} />}
                    </button>
                  </div>
                ))}
              </div>
            )}
            {tool.slug === 'merge' && files.length === 1 && <p className="help">Add at least one more PDF to merge.</p>}
          </div>

          <aside className="card card-pad stack stack-md tool-options" aria-label="Options">
            <div className="row">
              <span className="tool-ico sm" style={{ '--hue': tool.hue }}><Icon size={20} /></span>
              <h3>{tool.fields.length ? 'Options' : tool.name}</h3>
            </div>
            {visibleFields.length === 0 && <p className="muted small">No options needed. Add your files and run the tool.</p>}
            {visibleFields.map((f) => (
              <ToolField key={f.name} field={f} values={values} setValue={setValue} isPro={isPro} />
            ))}

            {validationError && files.length >= minFiles && <p className="error-text" role="alert">{validationError}</p>}
            {error && (
              <Alert
                kind="danger"
                action={['LIMIT_REACHED', 'PRO_REQUIRED', 'DAILY_LIMIT_REACHED'].includes(error.code) ? <Link to="/billing" className="btn btn-primary btn-sm">Upgrade</Link> : null}
              >
                {error.message}
              </Alert>
            )}

            {running && (
              <div aria-live="polite">
                <div className={'progress-line' + (progress.phase === 'processing' ? ' indeterminate' : '')}>
                  <span style={{ width: progress.percent + '%' }} />
                </div>
                <p className="help mt-1">{progress.phase === 'upload' ? `Uploading... ${progress.percent}%` : 'Processing your file...'}</p>
              </div>
            )}

            <button type="button" className="btn btn-primary btn-lg btn-block" onClick={run} disabled={!canRun}>
              {running && <span className="spinner" />}
              {running ? 'Working...' : tool.action}
            </button>
            {files.length === 0 && <p className="help center">Add a file to enable this button.</p>}
          </aside>
        </div>
      )}
    </div>
  );
}

export default function ToolPage() {
  const { slug } = useParams();
  const tool = toolBySlug(slug);
  if (!tool) return <NotFound />;
  return <ToolWorkspace key={slug} tool={tool} />;
}
