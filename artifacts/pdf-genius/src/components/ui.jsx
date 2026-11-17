import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Copy, Check, Eye, EyeOff, Info, Moon, Sun, X, Crown,
  CircleAlert, Loader2,
} from 'lucide-react';
import { useTheme } from '../context/AppContext.jsx';

export function LogoMark({ size = 32 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id="lg-mark" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6d63ee" />
          <stop offset="1" stopColor="#4338ca" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="url(#lg-mark)" />
      <path d="M20 14h16l10 10v24a4 4 0 0 1-4 4H20a4 4 0 0 1-4-4V18a4 4 0 0 1 4-4z" fill="#fff" />
      <path d="M36 14v7a3 3 0 0 0 3 3h7z" fill="#c7c3fb" />
      <path d="M33 29l1.8 4.6L39.5 35l-4.7 1.4L33 41l-1.8-4.6L26.5 35l4.7-1.4z" fill="#4f46e5" />
    </svg>
  );
}

export function Logo({ to = '/' }) {
  return (
    <Link to={to} className="logo" aria-label="PDF Genius AI home">
      <LogoMark />
      <span>
        PDF Genius <span className="logo-ai">AI</span>
      </span>
    </Link>
  );
}

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  return (
    <button type="button" className="btn btn-ghost btn-icon" onClick={toggle} aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}>
      {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
    </button>
  );
}

export const Spinner = ({ large }) => <span className={'spinner' + (large ? ' spinner-lg' : '')} role="status" aria-label="Loading" />;

export function PageLoader({ label = 'Loading...' }) {
  return (
    <div className="empty" style={{ padding: '80px 20px' }}>
      <Spinner large />
      <p className="mt-2 muted">{label}</p>
    </div>
  );
}

export const ProBadge = () => (
  <span className="pill-pro">
    <Crown size={10} /> Pro
  </span>
);

export function PlanBadge({ plan }) {
  return plan === 'pro' ? (
    <span className="badge badge-brand">
      <Crown /> Pro
    </span>
  ) : (
    <span className="badge">Free</span>
  );
}

export function StatusBadge({ status }) {
  if (status === 'success') return <span className="badge badge-success"><CheckCircle2 /> Done</span>;
  if (status === 'failed') return <span className="badge badge-danger"><CircleAlert /> Failed</span>;
  return <span className="badge badge-info"><Loader2 /> Running</span>;
}

const ALERT_ICONS = { info: Info, success: CheckCircle2, warning: AlertTriangle, danger: CircleAlert };

export function Alert({ kind = 'info', children, action }) {
  const Icon = ALERT_ICONS[kind];
  return (
    <div className={'alert alert-' + kind} role={kind === 'danger' ? 'alert' : 'status'}>
      <Icon />
      <div className="alert-body">{children}</div>
      {action}
    </div>
  );
}

export function Empty({ icon: Icon, title, children, action }) {
  return (
    <div className="empty">
      {Icon && <Icon className="empty-icon" />}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action && <div className="mt-2 empty-action">{action}</div>}
    </div>
  );
}

export function PageHead({ title, subtitle, actions }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

// Usage meter. limit === -1 means unlimited.
export function Meter({ used, limit, label }) {
  const unlimited = limit === -1;
  const pct = unlimited ? 100 : limit === 0 ? 100 : Math.min(100, Math.round((used / limit) * 100));
  const cls = unlimited ? 'unlimited' : pct >= 100 ? 'danger' : pct >= 80 ? 'warn' : '';
  return (
    <div
      className={'meter ' + cls}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={unlimited ? undefined : limit}
      aria-valuenow={used}
    >
      <span style={{ width: pct + '%' }} />
    </div>
  );
}

export function PasswordInput({ id, value, onChange, autoComplete, placeholder, invalid, required, minLength }) {
  const [show, setShow] = useState(false);
  return (
    <div className="input-group">
      <input
        id={id}
        className="input"
        type={show ? 'text' : 'password'}
        value={value}
        onChange={onChange}
        autoComplete={autoComplete}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        required={required}
        minLength={minLength}
        maxLength={72}
      />
      <button type="button" className="input-btn" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}>
        {show ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </div>
  );
}

export function Modal({ open, title, onClose, children, footer, wide }) {
  const ref = useRef(null);
  const previous = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    previous.current = document.activeElement;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    ref.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      previous.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={'modal' + (wide ? ' modal-wide' : '')} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="btn btn-ghost btn-icon x" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({ open, title, children, confirmLabel = 'Confirm', danger, busy, onConfirm, onCancel }) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={busy ? undefined : onCancel}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={'btn ' + (danger ? 'btn-danger' : 'btn-primary')} onClick={onConfirm} disabled={busy}>
            {busy && <span className="spinner" />} {confirmLabel}
          </button>
        </>
      }
    >
      <div className="muted">{children}</div>
    </Modal>
  );
}

export function Pagination({ page, pageSize, total, onChange }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <div className="pager">
      <span>
        {from}-{to} of {total}
      </span>
      <div className="row">
        <button type="button" className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => onChange(page - 1)}>
          <ChevronLeft size={16} /> Prev
        </button>
        <span className="small">
          Page {page} of {pages}
        </span>
        <button type="button" className="btn btn-secondary btn-sm" disabled={page >= pages} onClick={() => onChange(page + 1)}>
          Next <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}

export function CopyButton({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1800);
  };
  return (
    <button type="button" className="btn btn-secondary btn-sm" onClick={copy}>
      {done ? <Check size={15} /> : <Copy size={15} />} {done ? 'Copied' : label}
    </button>
  );
}

export function Field({ label, htmlFor, help, error, children, pro }) {
  return (
    <div className="field">
      {label && (
        <label className="label" htmlFor={htmlFor}>
          {label} {pro && <ProBadge />}
        </label>
      )}
      {children}
      {help && !error && <span className="help">{help}</span>}
      {error && <span className="error-text">{error}</span>}
    </div>
  );
}
