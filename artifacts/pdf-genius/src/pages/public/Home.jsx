import { Link } from 'react-router-dom';
import {
  ArrowRight, BellRing, Check, ClipboardPaste, FileText, Globe, Lock, RefreshCw, Send, ShieldCheck, Sparkles, Trash2, Upload, Wand2, Zap,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { useConfig } from '../../context/AppContext.jsx';
import { AI_MODES, TOOLS } from '../../lib/tools.js';
import { formatUsd } from '../../lib/format.js';
import { FaqList, PricingCards } from '../../components/Pricing.jsx';
import { useTitle } from '../../components/layouts.jsx';

function HeroVisual() {
  return (
    <div className="hero-visual" aria-hidden="true">
      <div className="mock-window">
        <div className="mock-bar"><i /><i /><i /><span>contract-2026.pdf</span></div>
        <div className="mock-body">
          <div className="mock-page">
            <div className="line w60" /><div className="line" /><div className="line" /><div className="line w80" />
            <div className="line hl" /><div className="line" /><div className="line w40" />
            <div className="line" /><div className="line w80" /><div className="line" />
          </div>
          <div className="mock-chat">
            <div className="bubble user">What is the notice period?</div>
            <div className="bubble ai">
              <Sparkles size={14} /> The notice period is <b>60 days</b>, given in writing by either party <span className="cite">p. 4</span>
            </div>
            <div className="bubble user">Summarise the payment terms</div>
            <div className="bubble ai typing"><span /><span /><span /></div>
          </div>
        </div>
      </div>
      <div className="float-chip chip-1"><Lock size={14} /> AES-256 protected</div>
      <div className="float-chip chip-2"><Zap size={14} /> Smaller files</div>
    </div>
  );
}

// Example rows for the domain monitor preview on the home page. These are not real domains.
const DEMO_DOMAINS = [
  { name: 'yourshop.com', date: '18 Oct 2026', badge: 'badge-danger', label: '4 days left' },
  { name: 'yourshop.co.uk', date: '3 Nov 2026', badge: 'badge-warning', label: '20 days left' },
  { name: 'yourbrand.io', date: '9 Jan 2027', badge: 'badge-success', label: '87 days left' },
  { name: 'yourbrand.net', date: '22 Jun 2027', badge: 'badge-success', label: '251 days left' },
];

function DomainDemo() {
  return (
    <div className="card ai-demo" aria-hidden="true">
      <div className="ai-demo-head"><Globe size={16} /> Domain monitor <span className="badge">Example</span></div>
      <ul className="domain-upcoming">
        {DEMO_DOMAINS.map((d) => (
          <li key={d.name}>
            <span className="semibold truncate">{d.name}</span>
            <span className="row" style={{ gap: 10 }}><span className="muted small nowrap">{d.date}</span><span className={'badge ' + d.badge}>{d.label}</span></span>
          </li>
        ))}
      </ul>
      <div className="ai-demo-input"><span><BellRing size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /> Reminder sent to Telegram: yourshop.com expires in 4 days</span></div>
    </div>
  );
}

export default function Home() {
  useTitle();
  const { user } = useAuth();
  const { config } = useConfig();
  const free = config?.plans?.free?.limits;
  const days = config?.retentionDays ?? 7;
  const priceFormatted = formatUsd((config?.pro?.priceUsd || config?.pro?.priceInr || 30) * 100);

  return (
    <>
      <section className="hero">
        <div className="container hero-grid">
          <div>
            <span className="hero-badge"><Sparkles size={14} /> Chat with your PDFs, powered by Gemini</span>
            <h1>
              Every PDF tool you need, <span className="gradient-text">with an AI that reads for you</span>
            </h1>
            <p className="hero-sub">
              Merge, split, compress, protect and convert PDFs in seconds. Then summarise, question and chat with any document.
              The same account also watches your domains and reminds you before they expire.
            </p>
            <div className="row row-wrap" style={{ gap: 12 }}>
              {user ? (
                <Link to="/dashboard" className="btn btn-primary btn-lg">Go to dashboard <ArrowRight size={18} /></Link>
              ) : (
                <Link to="/register" className="btn btn-primary btn-lg">Get started free <ArrowRight size={18} /></Link>
              )}
              <Link to="/tools" className="btn btn-secondary btn-lg">Explore tools</Link>
            </div>
            <ul className="hero-points">
              <li><Check size={16} /> {free ? `${free.pdfOps} free PDF operations and ${free.aiQueries} AI queries` : 'A free allowance to start'}</li>
              <li><Check size={16} /> No credit card</li>
              <li><Check size={16} /> Upgrade to Pro anytime ({priceFormatted}/year)</li>
            </ul>
          </div>
          <HeroVisual />
        </div>
      </section>

      <section className="section" aria-labelledby="tools-h">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">PDF tools</span>
            <h2 id="tools-h">Eight tools. Real processing, no shortcuts.</h2>
            <p>Every tool works on your actual file and gives you a real result you can download.</p>
          </div>
          <div className="grid grid-4 tool-grid">
            {TOOLS.map((t) => (
              <Link key={t.slug} to={`/tools/${t.slug}`} className="card card-pad card-hover tool-card">
                <span className="tool-ico" style={{ '--hue': t.hue }}><t.icon size={24} /></span>
                <h3>{t.name}</h3>
                <p>{t.tagline}</p>
                <span className="tool-go">Open tool <ArrowRight size={15} /></span>
              </Link>
            ))}
            <Link to="/ai/summarize" className="card card-pad card-hover tool-card tool-card-ai">
              <span className="tool-ico ai"><Sparkles size={24} /></span>
              <h3>AI assistant</h3>
              <p>Summaries, key points, questions and chat for any PDF with text.</p>
              <span className="tool-go">Try the AI <ArrowRight size={15} /></span>
            </Link>
          </div>
        </div>
      </section>

      <section className="section band" aria-labelledby="ai-h">
        <div className="container ai-split">
          <div>
            <span className="eyebrow">AI features</span>
            <h2 id="ai-h">Stop scrolling. Start asking.</h2>
            <p className="muted mt-2" style={{ fontSize: '1.05rem' }}>
              Upload a PDF once, then let the AI do the reading. Answers cite the page they came from, so you can check them in seconds.
            </p>
            <ul className="feature-list">
              {AI_MODES.map((m) => (
                <li key={m.slug}>
                  <span className="f-ico"><m.icon size={20} /></span>
                  <div>
                    <strong>{m.name}</strong>
                    <p>{m.tagline}.</p>
                  </div>
                </li>
              ))}
            </ul>
            <Link to={user ? '/ai/summarize' : '/register'} className="btn btn-primary mt-3">
              <Wand2 size={17} /> Try the AI assistant
            </Link>
          </div>
          <div className="card ai-demo" aria-hidden="true">
            <div className="ai-demo-head"><Sparkles size={16} /> Summary <span className="badge badge-brand">Medium</span></div>
            <p><b>Overview.</b> This agreement sets out the terms between the supplier and the client for a 12 month service contract.</p>
            <ul>
              <li>Fees are invoiced monthly and due within 30 days <span className="cite">p. 2</span></li>
              <li>Either party may end the contract with 60 days notice <span className="cite">p. 4</span></li>
              <li>Data is handled under the privacy schedule <span className="cite">p. 7</span></li>
            </ul>
            <div className="ai-demo-input"><span>Ask a follow-up question...</span><Send size={16} /></div>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="domains-h">
        <div className="container ai-split">
          <DomainDemo />
          <div>
            <span className="eyebrow">Domain monitor</span>
            <h2 id="domains-h">Never lose a domain to a missed renewal</h2>
            <p className="muted mt-2" style={{ fontSize: '1.05rem' }}>
              Add the domains you own and we read their expiry dates straight from the registry. You get a reminder before each one runs out.
            </p>
            <ul className="feature-list">
              <li>
                <span className="f-ico"><ClipboardPaste size={20} /></span>
                <div><strong>Paste from a spreadsheet</strong><p>Copy rows from Google Sheets or Excel. Dates, status and notes are picked up from the other columns.</p></div>
              </li>
              <li>
                <span className="f-ico"><BellRing size={20} /></span>
                <div><strong>Reminders by email or Telegram</strong><p>Sent on the days you choose, from 60 days before expiry down to the day itself. Each reminder goes out once.</p></div>
              </li>
              <li>
                <span className="f-ico"><RefreshCw size={20} /></span>
                <div><strong>Renewals noticed automatically</strong><p>Domains close to expiry are re-checked daily, and you are told when a renewal goes through.</p></div>
              </li>
            </ul>
            <div className="row row-wrap mt-3" style={{ gap: 12 }}>
              <Link to={user ? '/domains' : '/register'} className="btn btn-primary">
                <Globe size={17} /> {user ? 'Open domain monitor' : 'Start monitoring free'}
              </Link>
              <Link to="/domain-monitor" className="btn btn-secondary">How it works</Link>
            </div>
          </div>
        </div>
      </section>

      <section className="section band" aria-labelledby="how-h">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">How it works</span>
            <h2 id="how-h">From upload to result in three steps</h2>
          </div>
          <ol className="steps">
            <li className="card card-pad">
              <span className="step-n">1</span>
              <Upload size={24} />
              <h3>Add your file</h3>
              <p>Create a free account, then drop in a PDF or images. We check every file before touching it.</p>
            </li>
            <li className="card card-pad">
              <span className="step-n">2</span>
              <Wand2 size={24} />
              <h3>Pick a tool or ask the AI</h3>
              <p>Choose what to do, adjust a few options, and run it. Quotas are shown before you start.</p>
            </li>
            <li className="card card-pad">
              <span className="step-n">3</span>
              <FileText size={24} />
              <h3>Download or read the answer</h3>
              <p>Get your finished file or an answer with page references. Everything stays in your history.</p>
            </li>
          </ol>
        </div>
      </section>

      <section className="section" aria-labelledby="privacy-h">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">Privacy and security</span>
            <h2 id="privacy-h">Your documents stay yours</h2>
          </div>
          <div className="grid grid-3">
            <div className="card card-pad"><ShieldCheck className="sec-ico" /><h3>Private by design</h3><p className="muted mt-1">Your files, history and documents are only visible to you. Every request is checked against your account.</p></div>
            <div className="card card-pad"><Trash2 className="sec-ico" /><h3>Deleted automatically</h3><p className="muted mt-1">Processed files are removed after {days} days, and you can delete results or documents whenever you like.</p></div>
            <div className="card card-pad"><Lock className="sec-ico" /><h3>Keys stay on the server</h3><p className="muted mt-1">The AI and payment keys never reach your browser, and your session cookie cannot be read by scripts.</p></div>
          </div>
        </div>
      </section>

      <section className="section band" aria-labelledby="pricing-h">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">Pricing</span>
            <h2 id="pricing-h">Simple pricing. Billed yearly.</h2>
            <p>Start free. Upgrade to Pro with a simple yearly payment of {priceFormatted} when you need more.</p>
          </div>
          <PricingCards />
        </div>
      </section>

      <section className="section" aria-labelledby="faq-h">
        <div className="container container-narrow">
          <div className="section-head">
            <span className="eyebrow">FAQ</span>
            <h2 id="faq-h">Questions, answered</h2>
          </div>
          <FaqList limit={6} />
          <p className="center mt-3"><Link to="/faq">See all questions <ArrowRight size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /></Link></p>
        </div>
      </section>

      <section className="section-sm">
        <div className="container">
          <div className="cta-band">
            <h2>Ready to get your PDFs and domains under control?</h2>
            <p>Create your free account in under a minute.</p>
            <Link to={user ? '/dashboard' : '/register'} className="btn btn-lg cta-btn">
              {user ? 'Open dashboard' : 'Get started free'} <ArrowRight size={18} />
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
