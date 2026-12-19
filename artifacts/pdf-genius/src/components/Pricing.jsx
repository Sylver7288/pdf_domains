import { Link } from 'react-router-dom';
import { Check, Crown, Minus } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useConfig } from '../context/AppContext.jsx';
import { formatUsd } from '../lib/format.js';

// A plan price with its optional crossed-out "was" price and the short note beside it.
export function PriceTag({ amountInr, amountUsd, amount, compareInr, compareUsd, compare, note }) {
  const amt = amount ?? amountUsd ?? amountInr ?? 0;
  const cmp = (compare ?? compareUsd ?? compareInr) || null;
  return (
    <div className="price">
      {cmp ? <s className="was" aria-label={"Was " + formatUsd(cmp * 100)}>{formatUsd(cmp * 100)}</s> : null}
      <span className="amount">{formatUsd(amt * 100)}</span>
      {note ? <span className="per">{note}</span> : null}
    </div>
  );
}

// `plans` overrides the live plans, and `preview` turns the buttons into plain labels (used by the
// pricing editor in the admin area).
export function PricingCards({ plans, preview = false }) {
  const { config } = useConfig();
  const { user } = useAuth();
  const shown = plans || config?.plans;
  if (!shown) return null;
  const { free, pro } = shown;

  let freeCta;
  let proCta;
  if (preview) {
    freeCta = <span className="btn btn-secondary btn-block btn-lg" aria-disabled="true">Start for free</span>;
    proCta = <span className="btn btn-primary btn-block btn-lg" aria-disabled="true"><Crown size={18} /> Get Pro</span>;
  } else {
    freeCta = user
      ? <Link to="/dashboard" className="btn btn-secondary btn-block">{user.plan === 'free' ? 'Your current plan' : 'Go to dashboard'}</Link>
      : <Link to="/register" className="btn btn-secondary btn-block btn-lg">Start for free</Link>;
    if (user?.plan === 'pro') proCta = <span className="btn btn-secondary btn-block" aria-disabled="true">You are on Pro</span>;
    else if (user) proCta = <Link to="/billing" className="btn btn-primary btn-block btn-lg"><Crown size={18} /> Upgrade to Pro</Link>;
    else proCta = <Link to="/register" className="btn btn-primary btn-block btn-lg"><Crown size={18} /> Get Pro</Link>;
  }

  return (
    <div className="pricing-grid">
      <article className="card pricing-card">
        <h3>Free</h3>
        {free.tagline && <p className="muted small">{free.tagline}</p>}
        <PriceTag amountInr={0} note={free.priceNote} />
        <ul className="plan-features">
          {free.features.map((f, i) => (
            <li key={i + f}><Check size={17} /> <span>{f}</span></li>
          ))}
        </ul>
        {freeCta}
      </article>

      <article className="card pricing-card featured">
        {pro.ribbon && <span className="ribbon">{pro.ribbon}</span>}
        <h3>Pro</h3>
        {pro.tagline && <p className="muted small">{pro.tagline}</p>}
        <PriceTag amountUsd={pro.priceUsd ?? pro.priceInr} compareUsd={pro.comparePriceUsd ?? pro.comparePriceInr} note={pro.priceNote} />
        <ul className="plan-features">
          {pro.features.map((f, i) => (
            <li key={i + f}><Check size={17} /> <span>{f}</span></li>
          ))}
        </ul>
        {proCta}
      </article>
    </div>
  );
}

export function ComparisonTable() {
  const { config } = useConfig();
  if (!config) return null;
  const f = config.plans.free.limits;
  const p = config.plans.pro.limits;
  const mb = (bytes) => Math.round(bytes / (1024 * 1024)) + ' MB';
  const yes = <Check size={18} className="cmp-yes" aria-label="Included" />;
  const no = <Minus size={18} className="cmp-no" aria-label="Not included" />;
  const rows = [
    ['PDF operations', f.pdfOps + ' in total', 'Unlimited'],
    ['AI queries', f.aiQueries + ' in total', p.aiDailyQueries ? p.aiDailyQueries + ' per day' : 'Unlimited'],
    ['Maximum file size', mb(f.maxFileBytes), mb(p.maxFileBytes)],
    ['Files per merge or image to PDF', f.maxFiles, p.maxFiles],
    ['PDF to image: pages per conversion', f.maxImagePages, p.maxImagePages],
    ['PDF to image: maximum resolution', f.maxImageDpi + ' DPI', p.maxImageDpi + ' DPI'],
    ['Merge, split, rotate, watermark, image to PDF', yes, yes],
    ['Light and recommended compression', yes, yes],
    ['Maximum compression', no, yes],
    ['Password protection (AES-256)', yes, yes],
    ['Owner password and permissions', no, yes],
    ['Tiled watermark', no, yes],
    ['AI document length', f.aiMaxChars.toLocaleString() + ' characters', p.aiMaxChars.toLocaleString() + ' characters'],
    ['Saved documents for AI', f.maxDocuments, p.maxDocuments],
    ['Domains monitored', f.maxDomains ?? '-', p.maxDomains ?? '-'],
    ['Expiry reminders by email and Telegram', yes, yes],
    ['Domain failover & Telegram page routing', no, p.maxFailoverGroups ? `Up to ${p.maxFailoverGroups} groups` : yes],
  ];
  return (
    <div className="card table-wrap">
      <table className="table cmp">
        <thead>
          <tr><th>Feature</th><th>Free</th><th>Pro</th></tr>
        </thead>
        <tbody>
          {rows.map(([name, a, b]) => (
            <tr key={name}><td>{name}</td><td>{a}</td><td className="semibold">{b}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function faqItems(config) {
  const f = config?.plans?.free?.limits;
  const p = config?.plans?.pro;
  const days = config?.retentionDays ?? 7;
  const priceFormatted = formatUsd((p?.priceUsd ?? p?.priceInr ?? 30) * 100);
  return [
    {
      q: 'Is PDF Genius AI really free?',
      a: f
        ? `Yes. Every account includes ${f.pdfOps} PDF operations and ${f.aiQueries} AI queries at no cost, with no credit card needed. When you want more, Pro is ${priceFormatted} per year.`
        : 'Yes. Every account includes a free allowance of PDF operations and AI queries, with no credit card needed.',
    },
    {
      q: 'Is Pro a yearly subscription?',
      a: `Yes. Pro is ${priceFormatted} billed annually. You can cancel anytime. After your payment is verified, Pro unlocks on your account straight away.`,
    },
    {
      q: 'What do I get with Pro?',
      a: 'Unlimited PDF operations, a much higher daily AI allowance, larger files, maximum compression, owner passwords with print, copy and edit permissions, tiled watermarks, higher resolution PDF to image exports, and longer documents for the AI.',
    },
    {
      q: 'What is the domain monitor?',
      a: `It watches the domains you own and reminds you before they expire, by email, Telegram or both. Add domains one at a time or paste them from a spreadsheet, and the expiry date is read from the registry. By default, reminders go out 60, 30, 18, 14, 7, 3 and 1 days before, and on the day itself, and you can choose your own days.${f?.maxDomains ? ` The Free plan covers ${f.maxDomains} domains${p?.limits?.maxDomains ? ` and Pro covers ${p.limits.maxDomains}` : ''}.` : ''}`,
    },
    {
      q: 'What happens to my files?',
      a: `Files you process are stored privately in your account so you can download them again, and they are deleted automatically after ${days} days. You can delete a result at any time from your history. Nobody else can open your files, including other users.`,
    },
    {
      q: 'Which AI do you use, and what does it see?',
      a: 'The AI features use Google Gemini through our secure server, so our API key is never exposed in your browser. When you ask for a summary or an answer, the text of your document is sent to Gemini to produce it. Only upload documents you are comfortable sending to an AI service.',
    },
    {
      q: 'Can the AI read scanned PDFs?',
      a: 'Not yet. The AI needs selectable text inside the PDF. A scan that is only a picture of a page has no text to read, and you will see a clear message if that is the case.',
    },
    {
      q: 'Is password protection real encryption?',
      a: 'Yes. The Protect PDF tool encrypts your file with AES-256 and the password is required to open it. We never store the passwords you choose.',
    },
    {
      q: 'How do payments work?',
      a: 'Payments are handled securely by Stripe (Cards, Apple Pay, Google Pay) and NOWPayments (Cryptocurrency: USDT, BTC, ETH). We unlock Pro immediately after payment verification, and we never see or store your payment credentials.',
    },
    {
      q: 'Is anything sent to my browser that I should worry about?',
      a: 'No secrets are ever sent to the browser. The AI key and payment keys stay on the server, and your sign-in session is held in a secure cookie that scripts cannot read.',
    },
  ];
}

export function FaqList({ limit }) {
  const { config } = useConfig();
  const items = faqItems(config).slice(0, limit || undefined);
  return (
    <div className="faq">
      {items.map((item) => (
        <details key={item.q} className="faq-item">
          <summary>{item.q}</summary>
          <p>{item.a}</p>
        </details>
      ))}
    </div>
  );
}
