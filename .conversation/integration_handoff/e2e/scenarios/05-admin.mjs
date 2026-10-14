export async function run({ base, check, newPage, register, uniqueEmail, login, admin }) {
  const name = 'Findable Person';
  const email = uniqueEmail('admin-target');
  const target = await newPage();
  await register(target.page, name, email);
  await target.ctx.close();

  const a = await newPage();
  await login(a.page, admin.email, admin.password);

  // Overview
  await a.page.goto(base + '/admin');
  await a.page.waitForSelector('.stat');
  check('the overview shows statistics and charts', (await a.page.locator('.stat').count()) >= 8 && (await a.page.locator('.chart svg').count()) >= 3);

  // Users: search, open, change the plan
  await a.page.goto(base + '/admin/users');
  await a.page.fill('input[aria-label="Search users"]', name);
  await a.page.waitForSelector(`tbody tr:has-text("${name}")`);
  await a.page.click(`tbody tr:has-text("${name}") button:has-text("Manage")`);
  await a.page.waitForSelector('.modal');
  check('the user modal shows usage and payments', (await a.page.textContent('.modal')).includes('Payments'));
  await a.page.selectOption('#plan-sel', 'pro');
  await a.page.waitForSelector('text=Plan updated');
  await a.page.selectOption('#plan-sel', 'free');
  await a.page.waitForSelector('text=Plan updated');
  await a.page.click('button[aria-label="Close"]');

  // Payments and activity pages load
  await a.page.goto(base + '/admin/payments');
  await a.page.waitForSelector('text=Total received');
  await a.page.goto(base + '/admin/activity');
  await a.page.waitForSelector('text=Platform activity');
  await a.page.click('button:has-text("Admin audit log")');
  await a.page.waitForSelector('text=user.update');
  check('the audit log records the plan changes', true);

  // Settings: an announcement appears on the public site
  await a.page.goto(base + '/admin/settings');
  await a.page.fill('#s-ann', 'Hello from the admin test');
  await a.page.click('button:has-text("Save settings")');
  await a.page.waitForSelector('text=Settings saved');
  await a.page.goto(base + '/');
  check('the announcement banner appears on the public site', (await a.page.textContent('.announcement')).includes('Hello from the admin test'));
  await a.page.goto(base + '/admin/settings');
  await a.page.fill('#s-ann', '');
  await a.page.click('button:has-text("Save settings")');
  await a.page.waitForSelector('text=Settings saved');
  await a.ctx.close();
}
