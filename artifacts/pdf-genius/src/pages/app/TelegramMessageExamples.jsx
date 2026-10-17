import { useState } from 'react';
import { Copy } from 'lucide-react';
import { Field } from '../../components/ui.jsx';
import { useToast } from '../../context/AppContext.jsx';

const EXAMPLE_URL = 'https://main.example.com/post-name';

export default function TelegramMessageExamples() {
  const toast = useToast();
  const [downReason, setDownReason] = useState('Page returned 404');
  const [upReason, setUpReason] = useState('');
  const messages = [
    { status: 'DOWN', reason: downReason.trim(), valid: Boolean(downReason.trim()) },
    { status: 'UP', reason: upReason.trim(), valid: true },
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
    <p className="small muted" data-testid="text-bot-supplied-url"><strong>URL supplied by your bot.</strong> You do not enter it here. The address below is only an example; your checking bot reports the actual address from its internet check.</p>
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
      const message = `URL: ${EXAMPLE_URL}\nSTATUS: ${status}${reason ? `\nREASON: ${reason}` : ''}`;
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
