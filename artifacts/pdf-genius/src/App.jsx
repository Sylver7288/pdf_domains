import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminLayout, AppLayout, GuestOnly, PublicLayout, RequireAdmin, RequireAuth, ScrollToTop } from './components/layouts.jsx';
import { PageLoader } from './components/ui.jsx';
import Home from './pages/public/Home.jsx';
import { DomainMonitorInfo, Faq, NotFound, Pricing, Privacy, Terms, ToolsIndex } from './pages/public/Marketing.jsx';
import { Login, Register } from './pages/public/Auth.jsx';
import { ForgotPassword, ResetPassword, VerifyEmail } from './pages/public/AuthExtra.jsx';

// Signed-in screens load on demand so the marketing site stays light.
const Dashboard = lazy(() => import('./pages/app/Dashboard.jsx'));
const ToolPage = lazy(() => import('./pages/app/ToolPage.jsx'));
const AiWorkspace = lazy(() => import('./pages/app/AiWorkspace.jsx'));
const History = lazy(() => import('./pages/app/History.jsx'));
const Documents = lazy(() => import('./pages/app/Documents.jsx'));
const Billing = lazy(() => import('./pages/app/Billing.jsx'));
const Profile = lazy(() => import('./pages/app/Profile.jsx'));
const Domains = lazy(() => import('./pages/app/Domains.jsx'));
const DomainAlerts = lazy(() => import('./pages/app/DomainAlerts.jsx'));
const FailoverOverview = lazy(() => import('./pages/app/DomainFailover.jsx').then((m) => ({ default: m.FailoverOverview })));
const FailoverGroupDetail = lazy(() => import('./pages/app/DomainFailover.jsx').then((m) => ({ default: m.FailoverGroupDetail })));
const TelegramReports = lazy(() => import('./pages/app/TelegramReports.jsx'));
const IndonesiaBlockChecker = lazy(() => import('./pages/app/IndonesiaBlockChecker.jsx'));
const PublicFailoverResolver = lazy(() => import('./pages/app/DomainFailover.jsx').then((m) => ({ default: m.PublicFailoverResolver })));
const AdminDomains = lazy(() => import('./pages/admin/AdminDomains.jsx'));
const AdminOverview = lazy(() => import('./pages/admin/Admin.jsx').then((m) => ({ default: m.AdminOverview })));
const AdminPayments = lazy(() => import('./pages/admin/Admin.jsx').then((m) => ({ default: m.AdminPayments })));
const AdminActivity = lazy(() => import('./pages/admin/Admin.jsx').then((m) => ({ default: m.AdminActivity })));
const AdminUsers = lazy(() => import('./pages/admin/AdminUsers.jsx'));
const AdminSettings = lazy(() => import('./pages/admin/AdminSettings.jsx'));

export default function App() {
  return (
    <>
      <ScrollToTop />
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route element={<PublicLayout />}>
            <Route index element={<Home />} />
            <Route path="tools" element={<ToolsIndex />} />
            <Route path="domain-monitor" element={<DomainMonitorInfo />} />
            <Route path="pricing" element={<Pricing />} />
            <Route path="faq" element={<Faq />} />
            <Route path="terms" element={<Terms />} />
            <Route path="privacy" element={<Privacy />} />
            <Route path="forgot-password" element={<ForgotPassword />} />
            <Route path="reset-password" element={<ResetPassword />} />
            <Route path="verify-email" element={<VerifyEmail />} />
            <Route element={<GuestOnly />}>
              <Route path="login" element={<Login />} />
              <Route path="register" element={<Register />} />
            </Route>
          </Route>

          <Route element={<RequireAuth />}>
            <Route element={<AppLayout />}>
              <Route path="dashboard" element={<Dashboard />} />
              <Route path="tools/:slug" element={<ToolPage />} />
              <Route path="ai" element={<Navigate to="/ai/summarize" replace />} />
              <Route path="ai/:mode" element={<AiWorkspace />} />
              <Route path="history" element={<History />} />
              <Route path="documents" element={<Documents />} />
              <Route path="domains" element={<Domains />} />
              <Route path="domains/failover" element={<FailoverOverview />} />
              <Route path="domains/failover/telegram" element={<TelegramReports />} />
              <Route path="domains/failover/indonesia" element={<IndonesiaBlockChecker />} />
              <Route path="domains/failover/:groupId" element={<FailoverGroupDetail />} />
              <Route path="domains/alerts" element={<DomainAlerts />} />
              <Route path="billing" element={<Billing />} />
              <Route path="profile" element={<Profile />} />
            </Route>
            <Route path="admin" element={<RequireAdmin />}>
              <Route element={<AdminLayout />}>
                <Route index element={<AdminOverview />} />
                <Route path="users" element={<AdminUsers />} />
                <Route path="payments" element={<AdminPayments />} />
                <Route path="activity" element={<AdminActivity />} />
                <Route path="domains" element={<AdminDomains />} />
                <Route path="settings" element={<AdminSettings />} />
              </Route>
            </Route>
          </Route>

          <Route path="r/:slug" element={<PublicFailoverResolver />} />
          <Route path="r/:slug/*" element={<PublicFailoverResolver />} />

          <Route element={<PublicLayout />}>
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </Suspense>
    </>
  );
}
