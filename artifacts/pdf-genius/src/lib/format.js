export function formatBytes(bytes) {
  if (bytes == null || Number.isNaN(bytes)) return '-';
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return (value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)).replace(/\.?0+$/, '') + ' ' + units[i];
}

const dateFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export const formatDate = (ts) => (ts ? dateFmt.format(new Date(ts)) : '-');
export const formatDateTime = (ts) => (ts ? dateTimeFmt.format(new Date(ts)) : '-');

export function timeAgo(ts) {
  if (!ts) return '-';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60);
  if (h < 24) return h + ' hr ago';
  const d = Math.round(h / 24);
  if (d < 30) return d + ' day' + (d === 1 ? '' : 's') + ' ago';
  return formatDate(ts);
}

export function formatUsd(cents, { decimals = false } = {}) {
  const dollars = (cents ?? 0) / 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: decimals ? 2 : 0,
    maximumFractionDigits: decimals ? 2 : 0,
  }).format(dollars);
}

export function formatInr(paise, { decimals = false } = {}) {
  return formatUsd(paise, { decimals });
}

export function formatMoney(cents, currency = 'USD', opts = {}) {
  if (currency === 'INR') {
    const rupees = (cents ?? 0) / 100;
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: opts.decimals ? 2 : 0,
      maximumFractionDigits: opts.decimals ? 2 : 0,
    }).format(rupees);
  }
  return formatUsd(cents, opts);
}

export const formatNumber = (n) => new Intl.NumberFormat('en-IN').format(n ?? 0);

// 1,284 / 12.9K / 4.2M for tight spaces such as chart axes.
export function compact(n) {
  const abs = Math.abs(n);
  if (abs >= 1e6) return (n / 1e6).toFixed(abs >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (abs >= 1e3) return (n / 1e3).toFixed(abs >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
  return String(n);
}

export const plural = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many);

export const initials = (email, fallbackName) => {
  const source = String(email || fallbackName || '?').trim();
  return (source[0] || '?').toUpperCase();
};

export const emailFirstName = (email, fallbackName = '') => {
  const local = String(email || '').trim().split('@')[0] || '';
  const firstPart = local.split(/[._+-]+/).find(Boolean) || '';
  const cleaned = firstPart.replace(/\d+$/, '') || firstPart;
  if (!cleaned) return String(fallbackName || '').trim().split(/\s+/)[0] || 'there';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase();
};

const ACTIVITY_LABELS = {
  register: 'Account created',
  login: 'Signed in',
  logout: 'Signed out',
  password_changed: 'Password changed',
  profile_updated: 'Profile updated',
  upgrade: 'Upgraded to Pro',
  checkout_started: 'Started checkout',
  payment_verification_failed: 'Payment could not be verified',
  document_added: 'Document added for AI',
  document_deleted: 'Document deleted',
  plan_changed_by_admin: 'Plan changed by an administrator',
  status_changed_by_admin: 'Account status changed by an administrator',
  role_changed: 'Role changed',
  usage_reset_by_admin: 'Usage limits reset by an administrator',
  email_verified: 'Email address confirmed',
  password_reset: 'Password reset with an emailed link',
  email_verified_by_admin: 'Email status changed by an administrator',
};
export const activityLabel = (type) => ACTIVITY_LABELS[type] || type.replace(/_/g, ' ');
