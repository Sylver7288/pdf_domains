export async function run({ base, check, newPage, register, uniqueEmail, admin, login }) {
  const email = uniqueEmail('account');
  const { ctx, page } = await newPage();

  // Registration form
  await page.goto(base + '/register');
  await page.fill('#name', 'Account Tester');
  await page.fill('#email', email);
  await page.fill('#password', 'Passw0rdTest');
  check('register button stays disabled until the terms are accepted', await page.locator('button:has-text("Create account")').isDisabled());
  await page.check('input[type=checkbox]');
  await page.click('button:has-text("Create account")');
  await page.waitForURL(/dashboard/);
  check('registering lands on the dashboard', (await page.textContent('h1')).includes('Welcome back, Account'));

  // Guests cannot reach protected pages
  const guest = await newPage();
  await guest.page.goto(base + '/tools/merge');
  await guest.page.waitForURL(/login/);
  await guest.page.goto(base + '/admin');
  await guest.page.waitForURL(/login/);
  check('guests are sent to the login page from tools and admin', true);
  await guest.ctx.close();

  // Profile and sign out
  await page.goto(base + '/profile');
  await page.fill('#p-name', 'Account Renamed');
  await page.click('button:has-text("Save changes")');
  await page.waitForSelector('text=Profile updated');
  check('the profile name can be changed', (await page.textContent('.sidebar')).includes('Account Renamed'));
  await page.click('button:has-text("Sign out")');
  await page.waitForURL(base + '/');

  // Wrong password
  await page.goto(base + '/login');
  await page.fill('#email', email);
  await page.fill('#password', 'WrongPass999');
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('.form-error');
  check('a wrong password shows a clear error', (await page.textContent('.form-error')).includes('Incorrect email or password'));
  await ctx.close();

  // A normal user cannot use the admin area, in the interface or the API
  const user = await newPage();
  await login(user.page, email, 'Passw0rdTest');
  await user.page.goto(base + '/admin/users');
  await user.page.waitForSelector('text=Administrators only');
  const status = await user.page.evaluate(async () => (await fetch('/api/admin/users')).status);
  check('a normal user sees the admin-only message and the admin API refuses them', status === 403);
  await user.ctx.close();

  // The administrator can sign in and sees the admin banner
  const adm = await newPage();
  await login(adm.page, admin.email, admin.password);
  await adm.page.goto(base + '/admin');
  await adm.page.waitForSelector('text=ADMIN AREA');
  check('the administrator reaches the admin panel', (await adm.page.textContent('h1')).includes('Admin overview'));
  await adm.ctx.close();
}
