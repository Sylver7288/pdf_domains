import { createUser, getUserByEmail, hashPassword } from '../artifacts/api-server/src/legacy/src/services/auth.js';
import { db } from '../artifacts/api-server/src/legacy/src/db.js';

async function run() {
  const email = process.argv[2] || 'teenpattistarsofficial@gmail.com';
  const password = process.argv[3] || 'AdminPdf2026!';
  const hash = await hashPassword(password);
  const existing = getUserByEmail(email);

  if (existing) {
    db.prepare("UPDATE users SET password_hash = ?, role = 'admin', status = 'active', email_verified = 1 WHERE email = ?").run(hash, email);
    console.log(`[success] Updated existing user ${email} to admin with new password.`);
  } else {
    await createUser({ name: 'Admin', email, password, role: 'admin', emailVerified: true });
    console.log(`[success] Created new admin user ${email} with password.`);
  }
}

run().catch((e) => {
  console.error('[error]', e);
  process.exit(1);
});
