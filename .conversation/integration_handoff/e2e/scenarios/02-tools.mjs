import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

export async function run({ base, check, newPage, register, uniqueEmail, files, download }) {
  const { ctx, page } = await newPage();
  await register(page, 'Tool Tester', uniqueEmail('tools'));
  const f = (name) => path.join(files, name);

  // Merge: two files, reorder, real download
  await page.goto(base + '/tools/merge');
  await page.setInputFiles('input[type=file]', [f('a.pdf'), f('b.pdf')]);
  check('two files are listed', (await page.locator('.file-row').count()) === 2);
  await page.click('button[aria-label="Move a.pdf down"]');
  check('files can be reordered', (await page.locator('.file-row strong').first().textContent()) === 'b.pdf');
  await page.click('button:has-text("Merge PDFs")');
  await page.waitForSelector('text=Your file is ready', { timeout: 30000 });
  check('the merge summary shows the real page count', (await page.textContent('.result-card')).includes('5 pages'));
  const merged = await PDFDocument.load(await download(page));
  check('the downloaded merged PDF has 5 pages', merged.getPageCount() === 5);
  check('the usage meter in the sidebar updated', (await page.textContent('.sidebar')).includes('1/3'));

  // Rejected files
  await page.goto(base + '/tools/compress');
  await page.setInputFiles('input[type=file]', [f('pic1.jpg')]);
  check('a wrong file type is rejected with a message', (await page.textContent('.alert')).includes('is not a PDF'));
  await page.setInputFiles('input[type=file]', [f('notpdf.pdf')]);
  await page.click('button:has-text("Compress PDF")');
  await page.waitForSelector('.alert-danger', { timeout: 20000 });
  check('a fake PDF is refused by the server with a readable error', (await page.textContent('.alert-danger')).includes('not a valid PDF'));

  // Compress: real before and after sizes
  await page.goto(base + '/tools/compress');
  await page.setInputFiles('input[type=file]', [f('photos.pdf')]);
  await page.click('button:has-text("Compress PDF")');
  await page.waitForSelector('text=Your file is ready', { timeout: 30000 });
  check('compress reports a real size reduction', /Reduced from .* saving \d+/.test(await page.textContent('.result-card')));

  // Protect: mismatch is caught, the result is really encrypted
  await page.goto(base + '/tools/protect');
  await page.setInputFiles('input[type=file]', [f('contract.pdf')]);
  await page.fill('#f-userPassword', 'secret-pass-1');
  await page.fill('#f-confirm', 'different');
  check('mismatched passwords are caught', await page.locator('button:has-text("Protect PDF")').isDisabled());
  await page.fill('#f-confirm', 'secret-pass-1');
  check('the owner password is locked on the free plan', await page.locator('#f-ownerPassword').isDisabled());
  await page.click('button:has-text("Protect PDF")');
  await page.waitForSelector('text=Your file is ready', { timeout: 30000 });
  let encrypted = false;
  try {
    await PDFDocument.load(await download(page));
  } catch (e) {
    encrypted = /encrypt/i.test(e.message);
  }
  check('the downloaded protected PDF is encrypted', encrypted);

  // Free allowance used up
  await page.goto(base + '/tools/watermark');
  await page.waitForSelector('.sidebar');
  check('after 3 operations the meter reads 3/3', (await page.textContent('.sidebar')).includes('3/3'));
  check('an upgrade banner is shown when the free allowance is used', (await page.textContent('main')).includes('used all 3 free PDF operations'));
  check('the run button is disabled when out of operations', await page.locator('button:has-text("Add watermark")').isDisabled());
  await ctx.close();
}
