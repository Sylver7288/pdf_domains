// End-to-end tests in a real browser.
//
//   npm run build        (the tests serve the built client)
//   npm run test:e2e
//
// The real application starts on a free port with a throwaway data folder. Gemini and Razorpay are
// replaced by local stand-ins (see server/test/helpers/harness.js) and emails are captured in memory.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createChecker, fixturesDir, launchBrowser, newPageFactory, uniqueEmail } from './lib.mjs';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'client', 'dist');
if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('The client is not built yet. Run "npm run build" first.');
  process.exit(2);
}
process.env.CLIENT_DIST = dist;

const harness = await import(pathToFileURL(path.join(root, 'server/test/helpers/harness.js')).href);
const fixtures = await import(pathToFileURL(path.join(root, 'server/test/helpers/fixtures.js')).href);
const { config } = await import(pathToFileURL(path.join(root, 'server/src/config.js')).href);
const { outbox } = await import(pathToFileURL(path.join(root, 'server/src/services/mailer.js')).href);

const files = fixturesDir();
fs.writeFileSync(path.join(files, 'a.pdf'), await fixtures.makeTextPdf(2, 'Alpha'));
fs.writeFileSync(path.join(files, 'b.pdf'), await fixtures.makeTextPdf(3, 'Beta'));
fs.writeFileSync(path.join(files, 'ten.pdf'), await fixtures.makeTextPdf(10, 'Ten'));
fs.writeFileSync(path.join(files, 'contract.pdf'), await fixtures.makeTextPdf(4, 'Contract'));
fs.writeFileSync(path.join(files, 'photos.pdf'), await fixtures.makeImagePdf());
fs.writeFileSync(path.join(files, 'notpdf.pdf'), 'MZ this is not a pdf at all');
fs.writeFileSync(path.join(files, 'pic1.jpg'), await fixtures.photoBuffer(800, 500));
fs.writeFileSync(path.join(files, 'pic2.png'), await fixtures.photoBuffer(400, 600, { format: 'png', alpha: true }));

const problems = [];
const { results, check } = createChecker();
const browser = await launchBrowser();
const newPage = newPageFactory(browser, problems);

const ctx = {
  base: harness.baseUrl,
  files,
  check,
  newPage,
  harness,
  config,
  outbox,
  uniqueEmail,
  // Opens a link from an email on the test server (the emails contain the configured public address).
  linkFromMail(email, pattern) {
    const mail = [...outbox].reverse().find((m) => m.to === email && pattern.test(m.subject));
    if (!mail) return null;
    const url = new URL(/https?:\/\/\S+token=[A-Za-z0-9_-]+/.exec(mail.text)[0]);
    return harness.baseUrl + url.pathname + url.search;
  },
  async register(page, name, email, password = 'Passw0rdTest') {
    await page.goto(ctx.base + '/register');
    await page.fill('#name', name);
    await page.fill('#email', email);
    await page.fill('#password', password);
    await page.check('input[type=checkbox]');
    await page.click('button:has-text("Create account")');
    await page.waitForURL(/dashboard/);
  },
  async login(page, email, password) {
    await page.goto(ctx.base + '/login');
    await page.fill('#email', email);
    await page.fill('#password', password);
    await page.click('button:has-text("Sign in")');
    await page.waitForURL(/dashboard/);
  },
  async download(page, linkText = 'Download') {
    const [d] = await Promise.all([page.waitForEvent('download'), page.click(`a:has-text("${linkText}")`)]);
    const target = path.join(files, 'dl-' + Date.now() + '-' + d.suggestedFilename());
    await d.saveAs(target);
    return fs.readFileSync(target);
  },
  admin: { email: harness.secrets.adminEmail, password: harness.secrets.adminPassword },
};

const only = process.argv[2];
const dir = path.join(import.meta.dirname, 'scenarios');
const scenarios = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort().filter((f) => !only || f.includes(only));

let crashed = false;
for (const file of scenarios) {
  console.log('\n' + file.replace(/\.mjs$/, ''));
  const mod = await import(pathToFileURL(path.join(dir, file)).href);
  try {
    await mod.run(ctx);
  } catch (e) {
    crashed = true;
    check('scenario ' + file + ' ran to completion', false, e.message.split('\n')[0]);
  }
}

console.log('\n--- script errors in the browser ---');
console.log(problems.length ? [...new Set(problems)].join('\n') : 'none');
const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');

await browser.close();
await harness.shutdown();
fs.rmSync(files, { recursive: true, force: true });
process.exit(failed.length || problems.some((p) => p.startsWith('[pageerror]')) || crashed ? 1 : 0);
