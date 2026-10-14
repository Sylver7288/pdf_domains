import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

// Opens a browser. By default Playwright's own Chromium is used (install it once with
// "npx playwright install chromium"). On a machine that already has Edge or Chrome you can instead set
// E2E_CHANNEL=msedge, E2E_CHANNEL=chrome, or E2E_EXECUTABLE=/path/to/browser.
export async function launchBrowser() {
  const base = { headless: !process.env.E2E_HEADED };
  const attempts = [];
  if (process.env.E2E_EXECUTABLE) attempts.push({ executablePath: process.env.E2E_EXECUTABLE });
  if (process.env.E2E_CHANNEL) attempts.push({ channel: process.env.E2E_CHANNEL });
  attempts.push({}, { channel: 'msedge' }, { channel: 'chrome' });
  let last;
  for (const extra of attempts) {
    try {
      return await chromium.launch({ ...base, ...extra });
    } catch (e) {
      last = e;
    }
  }
  throw new Error('No browser could be started. Run "npx playwright install chromium", or set E2E_CHANNEL / E2E_EXECUTABLE. Last error: ' + last?.message);
}

export function createChecker() {
  const results = [];
  const check = (name, ok, extra = '') => {
    results.push({ name, ok: Boolean(ok) });
    console.log((ok ? '  PASS ' : '  FAIL ') + name + (!ok && extra ? '  -> ' + extra : ''));
  };
  return { results, check };
}

// Failed requests that the scenarios cause on purpose (wrong password, forbidden page, and so on)
// show up in the browser console. Only genuine script errors fail the run.
const EXPECTED_NOISE = /Failed to load resource: the server responded with a status of (400|401|403|404|409|429|503)/;

export function newPageFactory(browser, problems) {
  return async function newPage({ width = 1280, height = 900, colorScheme = 'light' } = {}) {
    const ctx = await browser.newContext({ viewport: { width, height }, colorScheme, acceptDownloads: true });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => problems.push('[pageerror] ' + page.url() + ' ' + e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' && !EXPECTED_NOISE.test(m.text())) problems.push('[console] ' + page.url() + ' ' + m.text().slice(0, 200));
    });
    return { ctx, page };
  };
}

export function fixturesDir() {
  const dir = path.resolve(import.meta.dirname, '.files');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export const uniqueEmail = (prefix = 'e2e') => prefix + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) + '@example.test';
