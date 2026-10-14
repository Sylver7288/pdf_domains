import path from 'node:path';

export async function run({ base, check, newPage, register, uniqueEmail, files, harness }) {
  const { ctx, page } = await newPage();
  await register(page, 'Pro Buyer', uniqueEmail('billing'));
  const f = (name) => path.join(files, name);

  // AI summary and chat on a document
  await page.goto(base + '/ai/summarize');
  await page.setInputFiles('.ai-layout input[type=file]', [f('contract.pdf')]);
  await page.waitForSelector('#doc-select', { timeout: 20000 });
  await page.click('button:has-text("Summarise this PDF")');
  await page.waitForSelector('.card-head h3:has-text("Summary")', { timeout: 20000 });
  check('the AI summary is shown', (await page.textContent('main')).includes('Mock answer'));
  check('the AI usage badge updated', (await page.textContent('main')).includes('4 of 5 free AI queries left'));

  await page.goto(base + '/ai/chat');
  await page.fill('textarea[aria-label="Message"]', 'Who are the parties?');
  await page.press('textarea[aria-label="Message"]', 'Enter');
  await page.waitForSelector('.msg.ai .md', { timeout: 20000 });
  check('the chat reply appears in the conversation', (await page.locator('.msg').count()) === 2);

  await page.goto(base + '/ai/key-points');
  await page.waitForSelector('#doc-select');
  await page.click('button:has-text("Extract key points")');
  await page.waitForSelector('ol.points li', { timeout: 20000 });
  check('key points list their page references', (await page.locator('ol.points li').count()) === 3 && (await page.textContent('ol.points')).includes('p. 1'));

  await page.goto(base + '/ai/qa');
  await page.waitForSelector('#qa-q');
  await page.fill('#qa-q', 'What is on the last page?');
  await page.click('button:has-text("Ask")');
  await page.waitForSelector('.card-head:has-text("What is on the last page?")', { timeout: 20000 });
  check('question and answer are shown together', (await page.textContent('main')).includes('Mock answer'));

  // Checkout with a stand-in for the Razorpay window and a correctly signed callback
  await page.route('**/checkout.razorpay.com/v1/checkout.js', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `
      window.Razorpay = function (o) { this.o = o; this.h = {}; };
      window.Razorpay.prototype.on = function (e, f) { this.h[e] = f; };
      window.Razorpay.prototype.open = async function () {
        var o = this.o, pid = 'pay_E2E' + Date.now();
        window.__rzpOptions = { amount: o.amount, currency: o.currency, order_id: o.order_id, key: o.key };
        var key = await crypto.subtle.importKey('raw', new TextEncoder().encode(${JSON.stringify(harness.secrets.razorpayKeySecret)}), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        var sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(o.order_id + '|' + pid));
        var hex = Array.from(new Uint8Array(sig)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
        setTimeout(function () { o.handler({ razorpay_order_id: o.order_id, razorpay_payment_id: pid, razorpay_signature: hex }); }, 300);
      };`,
  }));
  await page.goto(base + '/billing');
  check('billing shows the one-time price', (await page.textContent('.upgrade-card')).includes('₹109'));
  await page.click('button:has-text("Pay")');
  await page.waitForSelector('text=Welcome to Pro', { timeout: 20000 });
  const opts = await page.evaluate(() => window.__rzpOptions);
  check('checkout opened with the server price in paise', opts && opts.amount === 10900 && opts.currency === 'INR' && opts.key === harness.secrets.razorpayKeyId);
  check('the plan is Pro after the verified payment', (await page.textContent('.sidebar')).includes('Pro plan'));
  await page.waitForTimeout(400);
  check('the payment appears in the history as paid', (await page.textContent('main')).includes('Paid'));

  // Pro features
  await page.goto(base + '/tools/watermark');
  await page.setInputFiles('input[type=file]', [f('contract.pdf')]);
  check('the tiled watermark is unlocked on Pro', !(await page.locator('.choice:has-text("Tiled")').isDisabled()));
  await page.click('.choice:has-text("Tiled")');
  await page.click('button:has-text("Add watermark")');
  await page.waitForSelector('text=Your file is ready', { timeout: 30000 });
  check('a Pro user can keep processing', true);
  await ctx.close();
}
