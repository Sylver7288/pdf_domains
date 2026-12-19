import { Link } from 'react-router-dom';
import { ArrowRight, BellRing, ClipboardPaste, Compass, Globe, RefreshCw, Search, ShieldCheck, Sparkles } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { useConfig } from '../../context/AppContext.jsx';
import { AI_MODES, TOOLS } from '../../lib/tools.js';
import { ComparisonTable, FaqList, PricingCards } from '../../components/Pricing.jsx';
import { useTitle } from '../../components/layouts.jsx';
import { formatUsd } from '../../lib/format.js';

export function ToolsIndex() {
  useTitle('Tools');
  const { user } = useAuth();
  return (
    <section className="section">
      <div className="container">
        <div className="section-head">
          <span className="eyebrow">All tools</span>
          <h1 style={{ fontSize: 'clamp(2rem, 4vw, 2.8rem)' }}>PDF tools, AI and domain monitoring</h1>
          <p>{user ? 'Pick a tool to get started.' : 'Create a free account to use any tool. Processing requires you to be signed in.'}</p>
        </div>
        <div className="grid grid-3 tool-grid">
          {TOOLS.map((t) => (
            <Link key={t.slug} to={`/tools/${t.slug}`} className="card card-pad card-hover tool-card">
              <span className="tool-ico" style={{ '--hue': t.hue }}><t.icon size={24} /></span>
              <h3>{t.name}</h3>
              <p>{t.description}</p>
              <span className="tool-go">Open tool <ArrowRight size={15} /></span>
            </Link>
          ))}
        </div>
        <div className="section-head" style={{ marginTop: 72 }}>
          <span className="eyebrow">AI assistant</span>
          <h2>Understand a document without reading it</h2>
        </div>
        <div className="grid grid-4 tool-grid">
          {AI_MODES.map((m) => (
            <Link key={m.slug} to={`/ai/${m.slug}`} className="card card-pad card-hover tool-card">
              <span className="tool-ico ai"><m.icon size={24} /></span>
              <h3>{m.name}</h3>
              <p>{m.tagline}.</p>
              <span className="tool-go">Open <ArrowRight size={15} /></span>
            </Link>
          ))}
        </div>
        <div className="section-head" style={{ marginTop: 72 }}>
          <span className="eyebrow">Monitoring</span>
          <h2>Keep your domains from expiring</h2>
        </div>
        <div className="grid grid-3 tool-grid">
          <Link to="/domains" className="card card-pad card-hover tool-card">
            <span className="tool-ico" style={{ '--hue': DOMAIN_HUE }}><Globe size={24} /></span>
            <h3>Domain monitor</h3>
            <p>Track the expiry date of every domain you own and get a reminder by email or Telegram before it runs out.</p>
            <span className="tool-go">Open monitor <ArrowRight size={15} /></span>
          </Link>
          <Link to="/domain-monitor" className="card card-pad card-hover tool-card">
            <span className="tool-ico" style={{ '--hue': DOMAIN_HUE }}><Compass size={24} /></span>
            <h3>How it works</h3>
            <p>Where the dates come from, when reminders go out, and how renewals are picked up.</p>
            <span className="tool-go">Read more <ArrowRight size={15} /></span>
          </Link>
        </div>
      </div>
    </section>
  );
}

const DOMAIN_HUE = '#0e7490';

const DOMAIN_FEATURES = [
  { icon: Search, title: 'Dates from the registry', text: 'Expiry dates and registrars are read from each registry over RDAP, the successor to WHOIS. If a registry does not publish a date, you can enter it by hand.' },
  { icon: ClipboardPaste, title: 'Paste a whole list', text: 'Add domains one at a time, or copy rows from Google Sheets or Excel. The domain goes first, and dates, status and notes are picked up from the other columns.' },
  { icon: BellRing, title: 'Reminders where you look', text: 'Get reminders by email, through your own Telegram bot, or both. By default they go out 60, 30, 18, 14, 7, 3 and 1 days before expiry and on the day itself.' },
  { icon: RefreshCw, title: 'Renewals picked up', text: 'Domains within 90 days of expiry, or up to 60 days past it, are re-checked every day. When the registry shows a later date, you get a renewal notice.' },
  { icon: ShieldCheck, title: 'Sent once, never lost', text: 'Each reminder is sent once, even if the server restarts. If every channel fails, the reminder is tried again on the next hourly run.' },
  { icon: Globe, title: 'Part of your account', text: 'The domain monitor uses the same sign-in as the PDF tools. Upcoming expiries also show on your dashboard.' },
];

export function DomainMonitorInfo() {
  useTitle('Domain monitor');
  const { user } = useAuth();
  const { config } = useConfig();
  const free = config?.plans?.free?.limits?.maxDomains;
  const pro = config?.plans?.pro?.limits?.maxDomains;
  return (
    <>
      <section className="section">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">Domain monitor</span>
            <h1 style={{ fontSize: 'clamp(2rem, 4vw, 2.8rem)' }}>Never lose a domain to a missed renewal</h1>
            <p>Add the domains you own. We read their expiry dates from the registry and remind you before each one runs out.</p>
            <div className="row row-wrap mt-2" style={{ gap: 12, justifyContent: 'center' }}>
              <Link to={user ? '/domains' : '/register'} className="btn btn-primary btn-lg">
                <Globe size={18} /> {user ? 'Open domain monitor' : 'Start monitoring free'}
              </Link>
              <Link to="/pricing" className="btn btn-secondary btn-lg">See plans</Link>
            </div>
          </div>
          <div className="grid grid-3 tool-grid">
            {DOMAIN_FEATURES.map((f) => (
              <div key={f.title} className="card card-pad tool-card">
                <span className="tool-ico" style={{ '--hue': DOMAIN_HUE }}><f.icon size={24} /></span>
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </div>
            ))}
          </div>
          {free != null && pro != null && (
            <p className="center muted mt-3">
              The Free plan monitors up to {free} domains. Pro monitors up to {pro}.
            </p>
          )}
        </div>
      </section>
    </>
  );
}

export function Pricing() {
  useTitle('Pricing');
  const { config } = useConfig();
  const price = formatUsd((config?.pro?.priceUsd ?? config?.pro?.priceInr ?? 30) * 100);
  return (
    <>
      <section className="section">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">Pricing</span>
            <h1 style={{ fontSize: 'clamp(2rem, 4vw, 2.8rem)' }}>Start free. Upgrade to Pro for {price}/year.</h1>
            <p>Billed annually at {price}. Cancel anytime. Your account is upgraded as soon as the payment is verified.</p>
          </div>
          <PricingCards />
        </div>
      </section>
      <section className="section-sm">
        <div className="container container-narrow">
          <h2 className="center mb-2" style={{ fontSize: '1.6rem' }}>Compare plans</h2>
          <ComparisonTable />
        </div>
      </section>
      <section className="section">
        <div className="container container-narrow">
          <h2 className="center mb-2" style={{ fontSize: '1.6rem' }}>Billing questions</h2>
          <FaqList limit={3} />
        </div>
      </section>
    </>
  );
}

export function Faq() {
  useTitle('FAQ');
  const { config } = useConfig();
  const email = config?.supportEmail || 'support@pdfgenius.ai';
  return (
    <section className="section">
      <div className="container container-narrow">
        <div className="section-head">
          <span className="eyebrow">FAQ</span>
          <h1 style={{ fontSize: 'clamp(2rem, 4vw, 2.8rem)' }}>Frequently asked questions</h1>
          <p>Cannot find what you need? Email <a href={`mailto:${email}`}>{email}</a>.</p>
        </div>
        <FaqList />
      </div>
    </section>
  );
}

function Legal({ title, updated, children }) {
  useTitle(title);
  return (
    <section className="section">
      <div className="container container-narrow legal">
        <h1 style={{ fontSize: 'clamp(2rem, 4vw, 2.6rem)' }}>{title}</h1>
        <p className="muted mt-1">Last updated {updated}</p>
        <div className="mt-3">{children}</div>
      </div>
    </section>
  );
}

export function Terms() {
  const { config } = useConfig();
  const email = config?.supportEmail || 'support@pdfgenius.ai';
  const priceFormatted = formatUsd((config?.pro?.priceUsd || config?.pro?.priceInr || 30) * 100);
  return (
    <Legal title="Terms of service" updated="14 October 2026">
      <h2>Using the service</h2>
      <p>PDF Genius AI provides tools to process PDF files, AI features that read documents you upload, and a domain monitor that reminds you before your domains expire. You must be signed in to use them, and you are responsible for keeping your password safe.</p>
      <h2>Your content</h2>
      <p>You keep all rights to the documents you upload. You confirm that you have the right to process them and that they do not break the law or anyone else's rights. We use your files only to provide the features you ask for.</p>
      <h2>Plans and limits</h2>
      <p>The Free plan includes a fixed allowance of PDF operations and AI queries. Pro is an annual payment ({priceFormatted}/year) that raises or removes those limits as described on the pricing page. Pro AI use is subject to a fair-use daily allowance. Limits may be adjusted by the administrator, and changes apply to new usage.</p>
      <h2>Payments</h2>
      <p>Payments are processed securely by Stripe and Cryptocurrency gateways. Pro is activated only after we verify the payment with the payment provider. If a payment is completed but Pro does not appear, contact us at <a href={`mailto:${email}`}>{email}</a> with your payment reference.</p>
      <h2>Acceptable use</h2>
      <p>Do not use the service to upload unlawful content, to attack or overload it, to try to access other users' data, or to resell access. We may suspend accounts that do.</p>
      <h2>AI output</h2>
      <p>AI answers can be wrong or incomplete. Check important information against your document, using the page references provided. Do not rely on the AI for legal, medical or financial decisions.</p>
      <h2>Domain reminders</h2>
      <p>Expiry dates come from the domain registries and can be missing or out of date. Reminders are a convenience, and renewing your domains on time stays your responsibility.</p>
      <h2>Availability</h2>
      <p>We work to keep the service running but cannot promise it will always be available. Features may change over time.</p>
      <h2>Contact</h2>
      <p>Questions about these terms? Email <a href={`mailto:${email}`}>{email}</a>.</p>
    </Legal>
  );
}

export function Privacy() {
  const { config } = useConfig();
  const email = config?.supportEmail || 'support@pdfgenius.ai';
  const days = config?.retentionDays ?? 7;
  return (
    <Legal title="Privacy policy" updated="14 October 2026">
      <h2>What we collect</h2>
      <p>Your name, email address and a securely hashed password; the files you upload and the results we create; the text we extract from documents you add for the AI features; the domains you add to the domain monitor, with your reminder settings; and a record of your activity such as sign-ins, tool usage and payments.</p>
      <h2>How files are handled</h2>
      <p>Uploaded files are used to produce your result and then removed from temporary storage. Results are kept privately in your account for {days} days so you can download them again, then deleted automatically. You can delete a result or clear your history at any time. Documents added for the AI keep only their extracted text until you delete them.</p>
      <h2>AI processing</h2>
      <p>When you use an AI feature, the text of the selected document and your question are sent to Google's Gemini API to generate the answer. Do not upload documents you are not comfortable sending to an AI provider.</p>
      <h2>Domain monitor</h2>
      <p>To find expiry dates, the domain names you add are looked up at the public domain registries. Reminders are sent to your email address and, if you set it up, to your own Telegram bot. Your Telegram bot token is kept on our server to send those messages and is never shown again after you save it.</p>
      <h2>Payments</h2>
      <p>Payments are handled securely by Stripe and Cryptocurrency providers. We receive only transaction identifiers and order amounts, never your card, banking or private key details.</p>
      <h2>Who can see your data</h2>
      <p>Only you can open your files, history and documents. Administrators can see account details, usage totals and payment status to run the service, but not your file names, document text or AI conversations. Administrators can see the domain names you monitor and their expiry dates, so they can run the reminder checks.</p>
      <h2>Security</h2>
      <p>Sessions use secure cookies that scripts cannot read, passwords are hashed, and our API keys are stored only on the server.</p>
      <h2>Your choices</h2>
      <p>You can change your name and password, delete individual items, or delete your account from the Profile page. Deleting your account removes your files, documents, history and monitored domains.</p>
      <h2>Contact</h2>
      <p>Email <a href={`mailto:${email}`}>{email}</a> with any privacy question.</p>
    </Legal>
  );
}

export function NotFound() {
  useTitle('Page not found');
  return (
    <section className="section">
      <div className="container container-narrow center">
        <Compass size={44} style={{ margin: '0 auto 16px', color: 'var(--text-3)' }} />
        <h1 style={{ fontSize: '2.4rem' }}>Page not found</h1>
        <p className="muted mt-1">The page you are looking for does not exist or has moved.</p>
        <div className="row mt-3" style={{ justifyContent: 'center' }}>
          <Link to="/" className="btn btn-primary">Back to home</Link>
          <Link to="/tools" className="btn btn-secondary"><Sparkles size={16} /> Browse tools</Link>
        </div>
      </div>
    </section>
  );
}
