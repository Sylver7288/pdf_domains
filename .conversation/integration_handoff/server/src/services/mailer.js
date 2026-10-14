import nodemailer from 'nodemailer';
import { config } from '../config.js';

// Emails kept by the "memory" transport (used by the automated tests).
export const outbox = [];

let smtp = null;
function transporter() {
  if (!smtp) {
    const { url, host, port, user, pass, secure } = config.mail.smtp;
    smtp = url
      ? nodemailer.createTransport(url)
      : nodemailer.createTransport({ host, port, secure, auth: user ? { user, pass } : undefined });
  }
  return smtp;
}

// Sends one email. It never throws: a failed send is logged and the caller carries on, because
// requests must not reveal (through errors or timing) whether an email could be delivered.
export async function sendMail({ to, subject, text, html }) {
  const message = { from: config.mail.from, to, subject, text, html };
  try {
    switch (config.mail.transport) {
      case 'memory':
        outbox.push({ ...message, at: Date.now() });
        return true;
      case 'log':
        console.log('\n[mail:dev] To: ' + to + '\n[mail:dev] Subject: ' + subject + '\n' + text + '\n');
        return true;
      case 'smtp':
        await transporter().sendMail(message);
        return true;
      default:
        return false;
    }
  } catch (e) {
    console.error('[mail] could not send "' + subject + '":', e?.message);
    return false;
  }
}

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// A simple, mobile friendly layout. Everything dynamic is escaped.
function render({ heading, paragraphs, button, footer }) {
  const text = [heading, '', ...paragraphs, ...(button ? ['', button.label + ':', button.url] : []), '', footer, '', 'PDF Genius AI'].join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#f7f7f5;font-family:Arial,Helvetica,sans-serif;color:#0f0f0e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" style="max-width:520px;background:#ffffff;border:1px solid #e4e3de;border-radius:14px" cellpadding="0" cellspacing="0"><tr><td style="padding:32px">
<div style="font-size:18px;font-weight:700;color:#4338ca;margin-bottom:20px">PDF Genius AI</div>
<h1 style="font-size:22px;margin:0 0 16px">${escapeHtml(heading)}</h1>
${paragraphs.map((p) => `<p style="font-size:15px;line-height:1.6;margin:0 0 14px;color:#4a4944">${escapeHtml(p)}</p>`).join('\n')}
${button ? `<p style="margin:24px 0"><a href="${escapeHtml(button.url)}" style="background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px;display:inline-block">${escapeHtml(button.label)}</a></p>
<p style="font-size:12px;color:#6f6e68;word-break:break-all">If the button does not work, copy this address into your browser:<br>${escapeHtml(button.url)}</p>` : ''}
<p style="font-size:12px;color:#6f6e68;margin:24px 0 0;border-top:1px solid #e4e3de;padding-top:16px">${escapeHtml(footer)}</p>
</td></tr></table></td></tr></table></body></html>`;
  return { text, html };
}

const first = (name) => String(name || 'there').trim().split(/\s+/)[0] || 'there';

export function verificationEmail({ name, url }) {
  return {
    subject: 'Confirm your email address',
    ...render({
      heading: 'Confirm your email',
      paragraphs: [
        'Hi ' + first(name) + ', welcome to PDF Genius AI. Please confirm that this is your email address.',
        'The link works once and expires in 24 hours.',
      ],
      button: { label: 'Confirm my email', url },
      footer: 'If you did not create an account, you can ignore this email.',
    }),
  };
}

export function resetEmail({ name, url }) {
  return {
    subject: 'Reset your password',
    ...render({
      heading: 'Reset your password',
      paragraphs: [
        'Hi ' + first(name) + ', we received a request to reset the password for your account.',
        'The link works once and expires in 1 hour.',
      ],
      button: { label: 'Choose a new password', url },
      footer: 'If you did not ask for this, ignore this email. Your password has not been changed.',
    }),
  };
}

// One email per check with every domain that needs attention. `items` are plain-text lines.
export function domainAlertEmail({ name, expiring = [], renewed = [], url }) {
  const total = expiring.length + renewed.length;
  const subject = expiring.length
    ? (expiring.length === 1 ? '1 domain needs renewing' : expiring.length + ' domains need renewing')
    : (renewed.length === 1 ? '1 domain was renewed' : renewed.length + ' domains were renewed');
  const paragraphs = ['Hi ' + first(name) + ', here is your domain update (' + total + (total === 1 ? ' domain' : ' domains') + ').'];
  if (expiring.length) paragraphs.push('Expiring soon:', ...expiring);
  if (renewed.length) paragraphs.push('Renewed:', ...renewed);
  return {
    subject,
    ...render({
      heading: expiring.length ? 'Domains expiring soon' : 'Domains renewed',
      paragraphs,
      button: { label: 'Open domain monitor', url },
      footer: 'You get these emails because you turned on email alerts in the domain monitor. You can turn them off there.',
    }),
  };
}

export function domainTestEmail({ name, url }) {
  return {
    subject: 'Test alert from your domain monitor',
    ...render({
      heading: 'Email alerts work',
      paragraphs: ['Hi ' + first(name) + ', this is a test. Domain expiry alerts will arrive at this address.'],
      button: { label: 'Open domain monitor', url },
      footer: 'You asked for this test from the domain monitor.',
    }),
  };
}

export function passwordChangedEmail({ name }) {
  return {
    subject: 'Your password was changed',
    ...render({
      heading: 'Your password was changed',
      paragraphs: [
        'Hi ' + first(name) + ', the password for your PDF Genius AI account was just changed, and any other devices were signed out.',
        'If this was you, there is nothing more to do. If it was not, reset your password straight away and contact support.',
      ],
      footer: 'You are receiving this security notice because your password changed.',
    }),
  };
}
