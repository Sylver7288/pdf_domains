import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { unzipSync } from 'fflate';

export async function run({ base, check, newPage, register, uniqueEmail, files, download, harness }) {
  const email = uniqueEmail('more');
  const { ctx, page } = await newPage();
  await register(page, 'More Tools', email);
  // A Pro account, so the free allowance does not interfere with this long scenario.
  harness.db.prepare("UPDATE users SET plan = 'pro' WHERE email = ?").run(email);
  await page.reload();
  const f = (name) => path.join(files, name);

  // Split
  await page.goto(base + '/tools/split');
  await page.setInputFiles('input[type=file]', [f('ten.pdf')]);
  await page.fill('#f-pages', '1-3, 5, 8-10');
  await page.click('button:has-text("Split PDF")');
  await page.waitForSelector('text=Your file is ready', { timeout: 30000 });
  check('splitting by ranges returns a ZIP of 3 PDFs', Object.keys(unzipSync(new Uint8Array(await download(page)))).length === 3);

  await page.goto(base + '/tools/split');
  await page.setInputFiles('input[type=file]', [f('ten.pdf')]);
  await page.click('.choice:has-text("Extract pages")');
  await page.fill('#f-pages', '99');
  await page.click('button:has-text("Split PDF")');
  await page.waitForSelector('.alert-danger');
  check('pages outside the document give a clear error', (await page.textContent('.alert-danger')).includes('outside the document'));
  await page.fill('#f-pages', '2, 4');
  await page.click('button:has-text("Split PDF")');
  await page.waitForSelector('text=Your file is ready');
  check('extracting pages gives a 2 page PDF', (await PDFDocument.load(await download(page))).getPageCount() === 2);

  // Image to PDF
  await page.goto(base + '/tools/image-to-pdf');
  await page.setInputFiles('input[type=file]', [f('pic1.jpg'), f('pic2.png')]);
  check('image thumbnails are shown', (await page.locator('img.file-thumb').count()) === 2);
  await page.click('.choice:has-text("US Letter")');
  await page.click('button:has-text("Create PDF")');
  await page.waitForSelector('text=Your file is ready', { timeout: 30000 });
  const img = await PDFDocument.load(await download(page));
  check('image to PDF makes 2 Letter pages', img.getPageCount() === 2 && Math.abs(Math.max(img.getPage(1).getWidth(), img.getPage(1).getHeight()) - 792) < 1);

  // PDF to image
  await page.goto(base + '/tools/pdf-to-image');
  await page.setInputFiles('input[type=file]', [f('ten.pdf')]);
  await page.fill('#f-pages', '2');
  await page.click('button:has-text("Convert to images")');
  await page.waitForSelector('text=Your file is ready', { timeout: 30000 });
  const png = await download(page);
  check('one page converts to a real PNG', png[0] === 0x89 && png[1] === 0x50 && png.length > 3000);
  await page.goto(base + '/tools/pdf-to-image');
  await page.setInputFiles('input[type=file]', [f('ten.pdf')]);
  await page.click('button:has-text("Convert to images")');
  await page.waitForSelector('text=Your file is ready', { timeout: 60000 });
  check('all pages convert to a ZIP of 10 PNGs', Object.keys(unzipSync(new Uint8Array(await download(page)))).length === 10);

  // Documents and history
  await page.goto(base + '/documents');
  await page.setInputFiles('input[type=file]', [f('ten.pdf')]);
  await page.waitForSelector('text=ten.pdf');
  check('the document appears in the library', (await page.locator('.card:has-text("ten.pdf")').count()) >= 1);
  await page.goto(base + '/ai/qa');
  await page.waitForSelector('#qa-q');
  await page.fill('#qa-q', 'What is this?');
  await page.click('button:has-text("Ask")');
  await page.waitForSelector('.card-head:has-text("What is this?")', { timeout: 20000 });

  await page.goto(base + '/history');
  await page.waitForSelector('tbody tr');
  await page.click('tbody tr:has-text("Question") button:has-text("View")');
  await page.waitForSelector('.modal .md');
  check('history opens a stored AI answer', (await page.textContent('.modal')).includes('Mock answer'));
  await page.click('button[aria-label="Close"]');
  const before = await page.locator('a:has-text("KB")').count();
  await page.click('button[aria-label="Delete stored file"] >> nth=0');
  await page.waitForSelector('text=File deleted.');
  await page.waitForTimeout(500);
  check('a stored file can be deleted from the history', (await page.locator('a:has-text("KB")').count()) === before - 1);
  await page.click('button:has-text("Clear history")');
  await page.click('.modal button:has-text("Delete everything")');
  await page.waitForSelector('text=Deleted');
  check('clearing the history works', true);

  await page.goto(base + '/documents');
  await page.click('button[aria-label^="Delete ten.pdf"]');
  await page.click('.modal button:has-text("Delete")');
  await page.waitForSelector('text=Document deleted.');
  check('a document can be deleted', true);

  // Theme
  await page.goto(base + '/dashboard');
  await page.click('button[aria-label="Switch to dark theme"]');
  check('the dark theme applies', (await page.getAttribute('html', 'data-theme')) === 'dark');
  await ctx.close();
}
