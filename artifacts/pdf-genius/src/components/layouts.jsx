import { useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard, FolderOpen, History, CreditCard, UserCircle, ShieldCheck, LogOut, Menu, X, Crown, Users,
  Receipt, Activity, Settings, BarChart3, ArrowLeft, Lock, Globe, BellRing, ShieldAlert, ChevronDown,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useConfig } from '../context/AppContext.jsx';
import { AI_MODES, TOOLS } from '../lib/tools.js';
import { initials } from '../lib/format.js';
import { Logo, Meter, PageLoader, ThemeToggle } from './ui.jsx';
import { VerifyBanner } from './VerifyBanner.jsx';

export function useTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} | PDF Genius AI` : 'PDF Genius AI | Smart PDF tools powered by AI';
  }, [title]);
}

export function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

/* ------------------------------ Guards ------------------------------ */

export function RequireAuth() {
  const { user, loading, sessionExpired } = useAuth();
  const location = useLocation();
  if (loading) return <PageLoader />;
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search, expired: sessionExpired.current }} />;
  }
  return <Outlet />;
}

export function RequireAdmin() {
  const { user } = useAuth();
  useTitle('Not authorised');
  if (user?.role !== 'admin') {
    return (
      <div className="page">
        <div className="card card-pad center" style={{ maxWidth: 520, margin: '60px auto' }}>
          <Lock size={36} style={{ margin: '0 auto 12px', color: 'var(--text-3)' }} />
          <h2 style={{ fontSize: '1.4rem' }}>Administrators only</h2>
          <p className="muted mt-1">Your account does not have access to the admin area.</p>
          <Link to="/dashboard" className="btn btn-primary mt-3">Back to my dashboard</Link>
        </div>
      </div>
    );
  }
  return <Outlet />;
}

export function GuestOnly() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <PageLoader />;
  if (user) return <Navigate to={location.state?.from || '/dashboard'} replace />;
  return <Outlet />;
}

/* --------------------------- Public layout --------------------------- */

function Announcement() {
  const { config } = useConfig();
  if (!config) return null;
  if (config.maintenance) {
    return <div className="announcement warn" role="status">Maintenance mode: document processing is temporarily paused.</div>;
  }
  if (config.announcement) return <div className="announcement" role="status">{config.announcement}</div>;
  return null;
}

function Navbar() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  const links = [
    { to: '/tools', label: 'Tools' },
    { to: '/domain-monitor', label: 'Domain monitor' },
    { to: '/domains/failover', label: 'Domain failover' },
    { to: '/pricing', label: 'Pricing' },
    { to: '/faq', label: 'FAQ' },
  ];
  const signOut = async () => {
    await logout();
    navigate('/');
  };

  return (
    <header className="navbar">
      <div className="container navbar-inner">
        <Logo />
        <nav className="nav-links" aria-label="Main">
          {links.map((l) => (
            <NavLink key={l.to} to={l.to} className={({ isActive }) => (isActive ? 'active' : '')}>
              {l.label}
            </NavLink>
          ))}
        </nav>
        <div className="nav-actions">
          <ThemeToggle />
          {user ? (
            <>
              <Link to="/dashboard" className="btn btn-primary hide-mobile">Dashboard</Link>
              <button type="button" className="btn btn-ghost hide-mobile" onClick={signOut}>Sign out</button>
            </>
          ) : (
            <>
              <Link to="/login" className="btn btn-ghost hide-mobile">Sign in</Link>
              <Link to="/register" className="btn btn-primary hide-mobile">Get started free</Link>
            </>
          )}
          <button type="button" className="btn btn-ghost btn-icon nav-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label="Menu">
            {open ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </div>
      {open && (
        <div className="nav-drawer">
          {links.map((l) => (
            <Link key={l.to} to={l.to} className="nav-item">{l.label}</Link>
          ))}
          {user ? (
            <div className="row">
              <Link to="/dashboard" className="btn btn-primary" style={{ flex: 1 }}>Dashboard</Link>
              <button type="button" className="btn btn-secondary" onClick={signOut}>Sign out</button>
            </div>
          ) : (
            <div className="row">
              <Link to="/login" className="btn btn-secondary" style={{ flex: 1 }}>Sign in</Link>
              <Link to="/register" className="btn btn-primary" style={{ flex: 1 }}>Get started</Link>
            </div>
          )}
        </div>
      )}
    </header>
  );
}

function Footer() {
  const { config } = useConfig();
  const email = config?.supportEmail || 'support@pdfgenius.ai';
  return (
    <footer className="footer">
      <div className="container">
        <div className="footer-grid">
          <div>
            <Logo />
            <p className="muted small mt-2" style={{ maxWidth: 300 }}>
              Everything you need to work with PDFs, an AI assistant that reads them for you, and reminders before your domains expire.
            </p>
          </div>
          <div>
            <h4>PDF tools</h4>
            <ul>
              {TOOLS.slice(0, 4).map((t) => (
                <li key={t.slug}><Link to={`/tools/${t.slug}`}>{t.name}</Link></li>
              ))}
            </ul>
          </div>
          <div>
            <h4>More tools</h4>
            <ul>
              {TOOLS.slice(4).map((t) => (
                <li key={t.slug}><Link to={`/tools/${t.slug}`}>{t.name}</Link></li>
              ))}
              <li><Link to="/ai/chat">Chat with PDF</Link></li>
              <li><Link to="/domain-monitor">Domain monitor</Link></li>
              <li><Link to="/domains/failover">Domain failover</Link></li>
            </ul>
          </div>
          <div>
            <h4>Company</h4>
            <ul>
              <li><Link to="/pricing">Pricing</Link></li>
              <li><Link to="/faq">FAQ</Link></li>
              <li><Link to="/terms">Terms of service</Link></li>
              <li><Link to="/privacy">Privacy policy</Link></li>
              <li><a href={`mailto:${email}`}>Contact support</a></li>
            </ul>
          </div>
        </div>
        <div className="footer-bottom">
          <span>&copy; {new Date().getFullYear()} PDF Genius AI. All rights reserved.</span>
          <span>Files are processed securely and deleted automatically.</span>
        </div>
      </div>
    </footer>
  );
}

export function PublicLayout() {
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <Announcement />
      <Navbar />
      <main id="main">
        <Outlet />
      </main>
      <Footer />
    </>
  );
}

/* ------------------------ Signed-in app shell ------------------------ */

function SideLink({ to, icon: Icon, children, end, pill }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => 'side-link' + (isActive ? ' active' : '')}>
      <Icon /> <span>{children}</span> {pill}
    </NavLink>
  );
}

const SIDEBAR_PREFS_KEY = 'sidebar-sections-v1';

function readSidebarPrefs() {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_PREFS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function SideSection({ id, label, prefixes = [], children, defaultOpen = false, style }) {
  const { pathname } = useLocation();
  const isActiveSection = prefixes.some((p) => pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`));
  const [open, setOpen] = useState(() => {
    const prefs = readSidebarPrefs();
    if (typeof prefs[id] === 'boolean') return prefs[id];
    return defaultOpen || isActiveSection;
  });

  useEffect(() => {
    if (isActiveSection) setOpen(true);
  }, [isActiveSection]);

  const toggle = () => {
    setOpen((prev) => {
      const next = !prev;
      try {
        const prefs = readSidebarPrefs();
        prefs[id] = next;
        window.localStorage.setItem(SIDEBAR_PREFS_KEY, JSON.stringify(prefs));
      } catch { /* ignore storage errors */ }
      return next;
    });
  };

  return (
    <div className="sidebar-section" style={style}>
      <button
        type="button"
        className={'sidebar-label sidebar-toggle' + (isActiveSection ? ' has-active' : '')}
        aria-expanded={open}
        aria-controls={`sidebar-group-${id}`}
        onClick={toggle}
      >
        <span>{label}</span>
        <ChevronDown className={'sidebar-chevron' + (open ? ' is-open' : '')} size={14} aria-hidden="true" />
      </button>
      {open && (
        <div id={`sidebar-group-${id}`} className="sidebar-group">
          {children}
        </div>
      )}
    </div>
  );
}

function Shell({ sidebar, admin }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      {admin && <div className="admin-bar">ADMIN AREA - changes here affect every user</div>}
      <div className="shell">
        <div className={'scrim' + (open ? ' show' : '')} onClick={() => setOpen(false)} />
        <aside className={'sidebar' + (open ? ' open' : '')} aria-label="Sidebar">
          {sidebar}
        </aside>
        <div className="shell-main">
          <div className="topbar">
            <button type="button" className="btn btn-ghost btn-icon" onClick={() => setOpen(true)} aria-label="Open menu">
              <Menu size={22} />
            </button>
            <Logo to={admin ? '/admin' : '/dashboard'} />
            <span className="spacer" />
            <ThemeToggle />
          </div>
          <VerifyBanner />
          <main id="main">
            <Outlet />
          </main>
        </div>
      </div>
    </>
  );
}

function UserFoot({ showPlan = true }) {
  const { user, usage, logout } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;
  const signOut = async () => {
    await logout();
    navigate('/');
  };
  return (
    <div className="sidebar-foot stack stack-md">
      {showPlan && user.plan === 'free' && usage && (
        <div className="card card-pad" style={{ padding: 14 }}>
          <div className="row row-between small">
            <span className="muted">PDF operations</span>
            <span className="tnum semibold">{usage.pdf.used}/{usage.pdf.limit}</span>
          </div>
          <Meter used={usage.pdf.used} limit={usage.pdf.limit} label="PDF operations used" />
          <div className="row row-between small mt-1">
            <span className="muted">AI queries</span>
            <span className="tnum semibold">{usage.ai.used}/{usage.ai.limit}</span>
          </div>
          <Meter used={usage.ai.used} limit={usage.ai.limit} label="AI queries used" />
          <Link to="/billing" className="btn btn-primary btn-sm btn-block mt-2"><Crown size={15} /> Upgrade to Pro</Link>
        </div>
      )}
      <div className="user-chip">
        <span className="avatar" aria-hidden="true">{initials(user.email, user.name)}</span>
        <div className="who truncate">
          <strong className="truncate">{user.name}</strong>
          <span>{user.plan === 'pro' ? 'Pro plan' : 'Free plan'}</span>
        </div>
      </div>
      <div className="row">
        <button type="button" className="btn btn-secondary btn-sm" style={{ flex: 1 }} onClick={signOut}>
          <LogOut size={15} /> Sign out
        </button>
        <ThemeToggle />
      </div>
    </div>
  );
}

export function AppLayout() {
  const { user } = useAuth();
  return (
    <Shell
      sidebar={
        <>
          <Logo to="/dashboard" />
          <nav aria-label="App">
            <SideLink to="/dashboard" icon={LayoutDashboard} end>Dashboard</SideLink>
            <SideSection id="pdf-tools" label="PDF tools" prefixes={['/tools']}>
              {TOOLS.map((t) => (
                <SideLink key={t.slug} to={`/tools/${t.slug}`} icon={t.icon}>{t.name}</SideLink>
              ))}
            </SideSection>
            <SideSection id="ai-assistant" label="AI assistant" prefixes={['/ai']}>
              {AI_MODES.map((m) => (
                <SideLink key={m.slug} to={`/ai/${m.slug}`} icon={m.icon}>{m.name}</SideLink>
              ))}
            </SideSection>
            <SideSection id="monitoring" label="Monitoring" prefixes={['/domains']}>
              <SideLink to="/domains" icon={Globe} end>Domain monitor</SideLink>
              <SideLink to="/domains/failover" icon={ShieldCheck}>Domain failover</SideLink>
              <SideLink to="/domains/failover/indonesia" icon={ShieldAlert}>Indonesia checker</SideLink>
              <SideLink to="/domains/alerts" icon={BellRing}>Domain alerts</SideLink>
            </SideSection>
            <SideSection id="library" label="Library" prefixes={['/documents', '/history']}>
              <SideLink to="/documents" icon={FolderOpen}>My documents</SideLink>
              <SideLink to="/history" icon={History}>History</SideLink>
            </SideSection>
            <SideSection id="account" label="Account" prefixes={['/billing', '/profile', '/admin']}>
              <SideLink to="/billing" icon={CreditCard}>Plan and billing</SideLink>
              <SideLink to="/profile" icon={UserCircle}>Profile</SideLink>
              {user?.role === 'admin' && <SideLink to="/admin" icon={ShieldCheck}>Admin panel</SideLink>}
            </SideSection>
          </nav>
          <UserFoot />
        </>
      }
    />
  );
}

export function AdminLayout() {
  return (
    <Shell
      admin
      sidebar={
        <>
          <Logo to="/admin" />
          <nav aria-label="Admin">
            <SideSection id="admin-nav" label="Administration" prefixes={['/admin']} defaultOpen style={{ marginTop: 0 }}>
              <SideLink to="/admin" icon={BarChart3} end>Overview</SideLink>
              <SideLink to="/admin/users" icon={Users}>Users</SideLink>
              <SideLink to="/admin/payments" icon={Receipt}>Payments</SideLink>
              <SideLink to="/admin/activity" icon={Activity}>Activity</SideLink>
              <SideLink to="/admin/domains" icon={Globe}>Domains</SideLink>
              <SideLink to="/domains/failover" icon={ShieldCheck}>Domain failover</SideLink>
              <SideLink to="/admin/settings" icon={Settings}>Settings</SideLink>
            </SideSection>
            <SideSection id="admin-account" label="Your account" prefixes={['/dashboard']} defaultOpen>
              <SideLink to="/dashboard" icon={ArrowLeft}>Back to my app</SideLink>
            </SideSection>
          </nav>
          <UserFoot showPlan={false} />
        </>
      }
    />
  );
}
