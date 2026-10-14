import express from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { emailLimiter, loginLimiter, registerLimiter, tokenLimiter } from '../middleware/security.js';
import { ApiError, asyncHandler, conflict } from '../lib/errors.js';
import { emailEnabled } from '../config.js';
import { db, logActivity } from '../db.js';
import { getSettings } from '../settings.js';
import { limitsFor } from '../plans.js';
import { getUsage } from '../services/usage.js';
import { consumeToken, onCooldown, peekToken } from '../services/emailTokens.js';
import { queuePasswordChangedEmail, queueResetEmail, queueVerificationEmail } from '../services/accountEmails.js';
import {
  clearAuthCookie, createUser, emailSchema, getUserByEmail, getUserById, hashPassword, nameSchema, passwordSchema,
  publicUser, revokeToken, setAuthCookie, signToken, verifyPassword,
} from '../services/auth.js';

export const authRouter = express.Router();

const session = (user) => ({ user: publicUser(user), usage: getUsage(user), limits: limitsFor(user.plan) });

const EMAIL_OFF = () => new ApiError(503, 'EMAIL_DISABLED', 'Email is not set up on this server, so this is unavailable. Please contact support.');
const BAD_LINK = 'This link is invalid or has expired. Please request a new one.';

authRouter.post(
  '/register',
  registerLimiter,
  asyncHandler(async (req, res) => {
    if (!getSettings().registrationOpen) throw new ApiError(403, 'REGISTRATION_CLOSED', 'New registrations are currently closed.');
    const body = z.object({ name: nameSchema, email: emailSchema, password: passwordSchema }).parse(req.body);
    if (getUserByEmail(body.email)) throw conflict('An account with this email already exists. Try signing in instead.', 'EMAIL_TAKEN');

    // Without any way to send email, addresses cannot be confirmed, so they are treated as confirmed.
    const user = await createUser({ ...body, emailVerified: !emailEnabled() });
    logActivity(user.id, 'register', 'Account created', req.ip);
    if (!user.email_verified) queueVerificationEmail(user);
    setAuthCookie(res, signToken(user));
    res.status(201).json({ ok: true, ...session(user) });
  }),
);

authRouter.post(
  '/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const body = z.object({ email: emailSchema, password: z.string().min(1, 'Enter your password.').max(200) }).parse(req.body);
    const user = getUserByEmail(body.email);
    const ok = await verifyPassword(body.password, user?.password_hash);
    if (!user || !ok) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
    if (user.status !== 'active') throw new ApiError(403, 'ACCOUNT_SUSPENDED', 'This account has been suspended. Please contact support.');

    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(Date.now(), user.id);
    logActivity(user.id, 'login', 'Signed in', req.ip);
    setAuthCookie(res, signToken(user));
    res.json({ ok: true, ...session({ ...user, last_login_at: Date.now() }) });
  }),
);

authRouter.post('/logout', (req, res) => {
  if (req.user) logActivity(req.user.id, 'logout', 'Signed out', req.ip);
  revokeToken(req.session);
  clearAuthCookie(res);
  res.json({ ok: true });
});

// Used by the app on load. Unlike /me it answers 200 with user: null for visitors who are not signed in.
authRouter.get('/session', (req, res) => {
  res.json({ ok: true, ...(req.user ? session(req.user) : { user: null, usage: null, limits: null }) });
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ ok: true, ...session(req.user) });
});

// ------------------------------------------------------------------ email verification

// The link in the email lands on a page that posts the token here. It works whether or not the visitor
// is signed in on this device, and a token can only be used once.
authRouter.post(
  '/verify-email',
  tokenLimiter,
  asyncHandler(async (req, res) => {
    const { token } = z.object({ token: z.string().min(10).max(200) }).parse(req.body);
    const userId = consumeToken(token, 'verify');
    if (!userId) throw new ApiError(400, 'INVALID_TOKEN', BAD_LINK);
    db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(userId);
    logActivity(userId, 'email_verified', 'Email address confirmed', req.ip);
    const own = req.user?.id === userId;
    res.json({ ok: true, signedIn: own, ...(own ? session(getUserById(userId)) : {}) });
  }),
);

authRouter.post(
  '/resend-verification',
  requireAuth,
  emailLimiter,
  asyncHandler(async (req, res) => {
    if (!emailEnabled()) throw EMAIL_OFF();
    if (req.user.email_verified) return res.json({ ok: true, already: true });
    if (onCooldown(req.user.id, 'verify')) {
      throw new ApiError(429, 'EMAIL_COOLDOWN', 'We just sent you an email. Please wait a minute before asking for another, and check your spam folder.');
    }
    queueVerificationEmail(req.user);
    res.json({ ok: true });
  }),
);

// ------------------------------------------------------------------ password reset

// Always answers the same way, whether or not the address belongs to an account, so it cannot be used
// to find out who is registered. Suspended accounts and repeat requests inside a minute get no email.
authRouter.post(
  '/forgot-password',
  emailLimiter,
  asyncHandler(async (req, res) => {
    if (!emailEnabled()) throw EMAIL_OFF();
    const { email } = z.object({ email: emailSchema }).parse(req.body);
    const user = getUserByEmail(email);
    if (user && user.status === 'active' && !onCooldown(user.id, 'reset')) queueResetEmail(user);
    res.json({ ok: true, message: 'If an account exists for that address, we have emailed a link to reset the password. It expires in 1 hour.' });
  }),
);

authRouter.post(
  '/check-reset-token',
  tokenLimiter,
  asyncHandler(async (req, res) => {
    const { token } = z.object({ token: z.string().min(10).max(200) }).parse(req.body);
    res.json({ ok: true, valid: peekToken(token, 'reset') });
  }),
);

// The password is validated before the token is spent, so a weak password does not use up the link.
authRouter.post(
  '/reset-password',
  tokenLimiter,
  asyncHandler(async (req, res) => {
    const body = z.object({ token: z.string().min(10).max(200), password: passwordSchema }).parse(req.body);
    const userId = consumeToken(body.token, 'reset');
    if (!userId) throw new ApiError(400, 'INVALID_TOKEN', BAD_LINK);

    const user = getUserById(userId);
    const hash = await hashPassword(body.password);
    // Raising token_version signs the account out everywhere. Following the emailed link also proves
    // the address belongs to them, so it counts as confirmed.
    db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1, email_verified = 1 WHERE id = ?').run(hash, userId);
    logActivity(userId, 'password_reset', 'Password reset with an emailed link', req.ip);
    queuePasswordChangedEmail(user);
    clearAuthCookie(res);
    res.json({ ok: true });
  }),
);
