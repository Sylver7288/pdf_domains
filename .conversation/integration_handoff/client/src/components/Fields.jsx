import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { Field, PasswordInput, ProBadge } from './ui.jsx';

// Renders one option from a tool definition. Pro-only options stay visible but are locked for free users,
// and the server enforces the same rules, so hiding them in the UI is only a convenience.
export function ToolField({ field, values, setValue, isPro, id }) {
  const value = values[field.name];
  const locked = Boolean(field.pro) && !isPro;
  const inputId = id || 'f-' + field.name;

  if (field.type === 'choice') {
    return (
      <div className="field">
        <span className="label" id={inputId + '-l'}>{field.label}</span>
        <div className="choice-grid" role="group" aria-labelledby={inputId + '-l'}>
          {field.options.map((o) => {
            const disabled = Boolean(o.pro) && !isPro;
            return (
              <button
                type="button"
                key={o.value}
                className="choice"
                aria-pressed={value === o.value}
                disabled={disabled}
                onClick={() => setValue(field.name, o.value)}
              >
                <span className="choice-title">{o.title} {o.pro && <ProBadge />}</span>
                <span className="choice-desc">{o.desc}</span>
              </button>
            );
          })}
        </div>
        {field.options.some((o) => o.pro) && !isPro && (
          <span className="help"><Lock size={12} style={{ display: 'inline', verticalAlign: '-1px' }} /> Pro options need an upgrade. <Link to="/billing">See Pro</Link></span>
        )}
      </div>
    );
  }

  if (field.type === 'select') {
    return (
      <Field label={field.label} htmlFor={inputId} help={field.help}>
        <select id={inputId} className="select" value={value} onChange={(e) => setValue(field.name, Number.isNaN(Number(e.target.value)) ? e.target.value : Number(e.target.value))}>
          {field.options.map((o) => (
            <option key={o.value} value={o.value} disabled={Boolean(o.pro) && !isPro}>
              {o.label}{o.pro && !isPro ? ' (Pro)' : ''}
            </option>
          ))}
        </select>
      </Field>
    );
  }

  if (field.type === 'checks') {
    return (
      <div className="field">
        <span className="label">{field.label} {field.pro && <ProBadge />}</span>
        <div className="stack stack-sm">
          {field.options.map((o) => (
            <label key={o.name} className={'checkbox' + (locked ? ' disabled' : '')}>
              <input type="checkbox" checked={Boolean(values[o.name])} disabled={locked} onChange={(e) => setValue(o.name, e.target.checked)} />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
        {locked && <span className="help">Permission controls are a Pro feature. <Link to="/billing">Upgrade</Link></span>}
      </div>
    );
  }

  if (field.type === 'range') {
    return (
      <Field label={`${field.label}: ${value}${field.unit || ''}`} htmlFor={inputId}>
        <input id={inputId} type="range" min={field.min} max={field.max} step={field.step} value={value} onChange={(e) => setValue(field.name, Number(e.target.value))} />
      </Field>
    );
  }

  if (field.type === 'color') {
    return (
      <Field label={field.label} htmlFor={inputId}>
        <div className="row">
          <input id={inputId} type="color" value={value} onChange={(e) => setValue(field.name, e.target.value)} />
          <code className="muted">{value}</code>
        </div>
      </Field>
    );
  }

  if (field.type === 'password') {
    return (
      <Field label={field.label} htmlFor={inputId} help={locked ? 'Pro feature. Upgrade to set an owner password.' : field.help} pro={field.pro}>
        {locked ? (
          <input id={inputId} className="input" type="password" disabled placeholder="Available on Pro" />
        ) : (
          <PasswordInput id={inputId} value={value || ''} onChange={(e) => setValue(field.name, e.target.value)} autoComplete={field.autoComplete} placeholder={field.placeholder} />
        )}
      </Field>
    );
  }

  return (
    <Field label={field.label} htmlFor={inputId} help={field.help} pro={field.pro}>
      <input
        id={inputId}
        className="input"
        type={field.type === 'number' ? 'number' : 'text'}
        value={value ?? ''}
        min={field.min}
        max={field.max}
        maxLength={field.maxLength}
        placeholder={field.placeholder}
        disabled={locked}
        onChange={(e) => setValue(field.name, e.target.value)}
      />
    </Field>
  );
}
