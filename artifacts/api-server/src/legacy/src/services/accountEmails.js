import { config } from '../config.js';
import { issueToken } from './emailTokens.js';
import { passwordChangedEmail, resetEmail, sendMail, verificationEmail } from './mailer.js';

const link = (path, token) => config.appUrl + path + '?token=' + encodeURIComponent(token);

// These are deliberately fire-and-forget. A request that sends an email must take the same time and
// give the same answer whether or not delivery works, or it could be used to probe for accounts.
export function queueVerificationEmail(user) {
  const url = link('/verify-email', issueToken(user.id, 'verify'));
  void sendMail({ to: user.email, ...verificationEmail({ name: user.name, url }) });
}

export function queueResetEmail(user) {
  const url = link('/reset-password', issueToken(user.id, 'reset'));
  void sendMail({ to: user.email, ...resetEmail({ name: user.name, url }) });
}

export function queuePasswordChangedEmail(user) {
  void sendMail({ to: user.email, ...passwordChangedEmail({ name: user.name }) });
}
