import { createUser, emailSchema, getUserByEmail, hashPassword, passwordSchema } from '../artifacts/api-server/src/legacy/src/services/auth.js';
import { looksLikePlaceholder } from '../artifacts/api-server/src/legacy/src/config.js';
import { db } from '../artifacts/api-server/src/legacy/src/db.js';

async function run() {
  const rawEmail = process.argv[2] || process.env.ADMIN_EMAIL || '';
  const password = process.argv[3] || process.env.ADMIN_PASSWORD || '';

  if (!rawEmail || !password) {
    console.error('Usage: node scripts/create-admin.js <email> <password>');
    console.error('   or set ADMIN_EMAIL and ADMIN_PASSWORD in your environment.');
    process.exit(1);
  }

  const emailResult = emailSchema.safeParse(rawEmail);
  if (!emailResult.success) {
    console.error('[error]', emailResult.error.issues[0]?.message || 'Invalid email address.');
    process.exit(1);
  }
  const pwResult = passwordSchema.safeParse(password);
  if (!pwResult.success || looksLikePlaceholder(password)) {
    console.error('[error]', pwResult.error?.issues[0]?.message || 'Choose a real password (8+ characters with at least one letter and one number).');
    process.exit(1);
  }

  const email = emailResult.data;
  const existing = getUserByEmail(email);

  try {
    if (existing) {
      const hash = await hashPassword(password);
      db.prepare("UPDATE users SET password_hash = ?, role = 'admin', status = 'active', email_verified = 1, token_version = token_version + 1 WHERE email = ?").run(hash, email);
      console.log(`[success] Updated existing user ${email} to active admin with new password.`);
    } else {
      await createUser({ name: 'Admin', email, password, role: 'admin', emailVerified: true });
      console.log(`[success] Created new admin user ${email}.`);
    }
  } finally {
    db.close();
  }
}

run().catch((e) => {
  console.error('[error]', e);
  process.exit(1);
});
