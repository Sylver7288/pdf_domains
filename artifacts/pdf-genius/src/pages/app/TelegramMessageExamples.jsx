import { useState } from 'react';
import { Copy } from 'lucide-react';
import { Field } from '../../components/ui.jsx';
import { useToast } from '../../context/AppContext.jsx';

export default function TelegramMessageExamples() {
  const toast = useToast();
  const [url, setUrl] = useState('https://main.example.com/post-name');
  const [downReason, setDownReason] = useState('Page returned 404');
  const [upReason, setUpReason] = useState('');
  let validUrl = false;
  try {
    const parsed = new URL(url.trim());
    validUrl = ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password && !parsed.hash;
  } catch { /* Incomplete URLs remain editable, but cannot be copied as a report. */ }
  const messages = [
    { status: 'DOWN', reason: downReason.trim(), valid: validUrl && Boolean(downReason.trim()) },
    { status: 'UP', reason: upReason.trim(), valid: validUrl },
  ];
  const copy = async (message) => {
    try {
      await navigator.clipboard.writeText(message);
      toast.success('Message copied.');
    } catch {
      toast.error('Could not copy. Select the message below and copy it manually.');
    }
  };
  return <section className="tg-message-examples" aria-label="Editable Telegram message examples">
    <p className="small muted">404 is only an example. Describe any failure, such as a timeout, connection error, blank page or missing content. STATUS determines whether the destination is held unavailable or restored—not the reason wording.</p>
    <Field label="Page or post URL" htmlFor="tg-example-url">
      <input id="tg-example-url" className="input tg-mono" type="url" value={url} maxLength={2048}
        onChange={(event) => setUrl(event.target.value)} data-testid="input-example-url" />
    </Field>
    {!validUrl && <p className="small" role="status">Enter a complete HTTP or HTTPS URL without credentials or a fragment to copy a message.</p>}
    <Field label="Failure reason" htmlFor="tg-example-down-reason" help="Required for DOWN. Any description is accepted; it does not have to be an HTTP error code.">
      <input id="tg-example-down-reason" className="input" value={downReason} maxLength={240}
        placeholder="For example: Connection timed out" onChange={(event) => setDownReason(event.target.value)}
        data-testid="input-example-down-reason" />
    </Field>
    <Field label="Recovery reason (optional)" htmlFor="tg-example-up-reason">
      <input id="tg-example-up-reason" className="input" value={upReason} maxLength={240}
        placeholder="For example: Page loads correctly again" onChange={(event) => setUpReason(event.target.value)}
        data-testid="input-example-up-reason" />
    </Field>
    {messages.map(({ status, reason, valid }) => {
      const message = `URL: ${url.trim()}\nSTATUS: ${status}${reason ? `\nREASON: ${reason}` : ''}`;
      return <div className="tg-message-example" key={status}>
        <div className="tg-message-heading"><strong className="small">{status} message</strong>
          <button type="button" className="btn btn-sm btn-secondary" disabled={!valid}
            onClick={() => copy(message)} data-testid={`button-copy-example-${status.toLowerCase()}`}>
            <Copy size={14} /> Copy {status}
          </button>
        </div>
        <pre className="tg-format" data-testid={`text-format-${status.toLowerCase()}`}>{message}</pre>
      </div>;
    })}
    <p className="small muted">These are editable examples only; changes are not saved or sent. Your checking bot must report the actual URL, status and reason. Editing these examples does not change what the bot detects.</p>
  </section>;
}
