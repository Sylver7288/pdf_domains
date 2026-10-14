import path from 'node:path';

export async function run({ base, check, newPage, register, login, uniqueEmail, files, config, harness, outbox, linkFromMail }) {
  const f = (name) => path.join(files, name);
  const email = uniqueEmail('mail');
  const { ctx, page } = await newPage();

  // From here on the site requires a confirmed address before processing files.
  config.mail.requireVerification = true;
  try {
    await register(page, 'Mail Tester', email);
    await page.waitForSelector('.verify-banner');
    check('a banner asks the new user to confirm their email', (await page.textContent('.verify-banner')).includes('Confirm your email to start processing files'));
    check('a confirmation email was sent', outbox.some((m) => m.to === email && /Confirm your email/i.test(m.subject)));

    // Tools are blocked until the address is confirmed
    await page.goto(base + '/tools/merge');
    await page.setInputFiles('input[type=file]', [f('a.pdf'), f('b.pdf')]);
    check('the tool explains why it is disabled', (await page.textContent('main')).includes('Confirm your email address to use the tools'));
    check('and the run button is disabled', await page.locator('button:has-text("Merge PDFs")').isDisabled());

    // Resend: refused inside the cooldown, allowed after it
    await page.click('.verify-banner button:has-text("Resend email")');
    await page.waitForSelector('text=wait a minute');
    check('asking again straight away is refused politely', true);
    harness.db.prepare('UPDATE email_tokens SET created_at = created_at - 120000').run();
    await page.click('.verify-banner button:has-text("Resend email")');
    await page.waitForSelector('text=Confirmation email sent');
    check('after the cooldown a new email is sent', outbox.filter((m) => m.to === email && /Confirm your email/i.test(m.subject)).length === 2);

    // Following the emailed link confirms the address and unlocks the tools
    const link = linkFromMail(email, /Confirm your email/i);
    await page.goto(link);
    await page.waitForSelector('text=Email confirmed');
    check('the confirmation link works', true);
    check('the token is removed from the address bar', !page.url().includes('token='));
    await page.goto(base + '/tools/merge');
    await page.waitForSelector('.dropzone');
    check('the banner is gone once confirmed', (await page.locator('.verify-banner').count()) === 0);
    await page.setInputFiles('input[type=file]', [f('a.pdf'), f('b.pdf')]);
    check('and the run button works again', !(await page.locator('button:has-text("Merge PDFs")').isDisabled()));

    // The same link cannot be used twice
    const second = await newPage();
    await second.page.goto(link);
    await second.page.waitForSelector('text=This link will not work');
    check('a confirmation link only works once', true);
    await second.ctx.close();
  } finally {
    config.mail.requireVerification = false;
  }

  // ---- Forgotten password
  await page.click('button:has-text("Sign out")');
  await page.waitForURL(base + '/');
  await page.goto(base + '/login');
  await page.click('a:has-text("Forgot password?")');
  await page.waitForURL(/forgot-password/);
  await page.fill('#fp-email', 'nobody-' + Date.now() + '@example.test');
  await page.click('button:has-text("Send reset link")');
  await page.waitForSelector('text=Check your email');
  const unknownMails = outbox.length;

  await page.goto(base + '/forgot-password');
  harness.db.prepare('UPDATE email_tokens SET created_at = created_at - 120000').run();
  await page.fill('#fp-email', email);
  await page.click('button:has-text("Send reset link")');
  await page.waitForSelector('text=Check your email');
  check('the page gives the same answer for any address', true);
  check('but only the real account received a reset email', outbox.length === unknownMails + 1 && outbox.at(-1).to === email);

  const reset = linkFromMail(email, /Reset your password/i);
  await page.goto(reset);
  await page.waitForSelector('#rp-pass');
  check('the token is removed from the address bar on the reset page', !page.url().includes('token='));
  await page.fill('#rp-pass', 'short');
  await page.fill('#rp-confirm', 'short');
  check('a weak new password cannot be submitted', await page.locator('button:has-text("Update password")').isDisabled());
  await page.fill('#rp-pass', 'BrandNewPass77');
  await page.fill('#rp-confirm', 'BrandNewPass77');
  await page.click('button:has-text("Update password")');
  await page.waitForSelector('text=Password updated');
  check('the password is reset', true);
  check('a security notice email was sent', outbox.some((m) => m.to === email && /password was changed/i.test(m.subject)));

  await login(page, email, 'Passw0rdTest').then(() => check('the old password still works (it must not)', false), () => check('the old password no longer works', true));
  await login(page, email, 'BrandNewPass77');
  check('the new password works', page.url().includes('dashboard'));

  // A reset link also only works once
  const again = await newPage();
  await again.page.goto(reset);
  await again.page.waitForSelector('text=This link will not work');
  check('a reset link only works once', true);
  await again.ctx.close();
  await ctx.close();
}
