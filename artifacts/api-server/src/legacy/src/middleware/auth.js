import { COOKIE_NAME, getUserById, isRevoked, verifyToken } from '../services/auth.js';
import { forbidden, unauthorized, ApiError } from '../lib/errors.js';
import { getSettings } from '../settings.js';
import { config } from '../config.js';

// Reads the session from the httpOnly cookie (or a Bearer token for API clients) and loads
// the current user from the database, so suspended users and revoked sessions stop working at once.
export function attachUser(req, res, next) {
  req.user = null;
  req.suspended = false;
  req.session = null;
  let token = req.cookies?.[COOKIE_NAME];
  const header = req.headers.authorization;
  if (!token && header?.startsWith('Bearer ')) token = header.slice(7);
  if (!token) return next();

  const payload = verifyToken(token);
  if (!payload) return next();
  req.session = payload; // lets sign-out revoke exactly this token, even if the account is not usable
  if (isRevoked(payload.jti)) return next();
  const user = getUserById(Number(payload.sub));
  if (!user || user.token_version !== payload.tv) return next();
  if (user.status !== 'active') {
    req.suspended = true;
    return next();
  }
  req.user = user;
  next();
}

export function requireAuth(req, res, next) {
  if (req.suspended) return next(forbidden('This account has been suspended. Please contact support.', 'ACCOUNT_SUSPENDED'));
  if (!req.user) return next(unauthorized());
  next();
}

export function requireAdmin(req, res, next) {
  if (req.suspended) return next(forbidden('This account has been suspended.', 'ACCOUNT_SUSPENDED'));
  if (!req.user) return next(unauthorized());
  if (req.user.role !== 'admin') return next(forbidden('Administrator access is required.'));
  next();
}

// While maintenance mode is on, document processing is paused for everyone except administrators.
export function blockDuringMaintenance(req, res, next) {
  if (getSettings().maintenanceMode && req.user?.role !== 'admin') {
    return next(new ApiError(503, 'MAINTENANCE', 'PDF Genius AI is undergoing maintenance. Please try again soon.'));
  }
  next();
}

// When email verification is required, an account must confirm its address before processing files,
// using the AI, or paying. Administrators are exempt. Reading pages and signing in still work.
export function requireVerified(req, res, next) {
  if (config.mail.requireVerification && !req.user.email_verified && req.user.role !== 'admin') {
    return next(new ApiError(403, 'EMAIL_NOT_VERIFIED', 'Please confirm your email address first. We sent you a link when you signed up, and you can ask for a new one from the banner at the top of the page.'));
  }
  next();
}
