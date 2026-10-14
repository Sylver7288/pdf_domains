// Visits every internal link reachable from the home page, a signed-in user's dashboard and the admin
// overview, and fails if any of them shows the "not found" or crash screens.
export async function run({ base, check, newPage, register, login, uniqueEmail, admin }) {
  async function crawl(label, page, seeds) {
    const seen = new Set();
    const queue = [...seeds];
    const broken = [];
    while (queue.length) {
      const route = queue.shift();
      if (seen.has(route)) continue;
      seen.add(route);
      await page.goto(base + route);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(150);
      const text = await page.textContent('body');
      if (text.includes('Page not found') || text.includes('Something went wrong')) broken.push(route);
      const hrefs = await page.$$eval('a[href^="/"]', (links) => links.map((a) => a.getAttribute('href').split('#')[0].split('?')[0]));
      for (const href of hrefs) if (!seen.has(href) && !href.startsWith('/api/')) queue.push(href);
    }
    check(`${label}: ${seen.size} pages crawled, none broken`, broken.length === 0, broken.join(', '));
  }

  const guest = await newPage();
  await crawl('guest', guest.page, ['/']);
  await guest.ctx.close();

  const user = await newPage();
  await register(user.page, 'Crawler', uniqueEmail('crawl'));
  await crawl('signed-in user', user.page, ['/dashboard']);
  await user.ctx.close();

  const adm = await newPage();
  await login(adm.page, admin.email, admin.password);
  await crawl('administrator', adm.page, ['/admin']);
  await adm.ctx.close();
}
