import './helpers/env.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pdfPool, runJob } from '../src/services/pdf/jobPool.js';
import { tempDir, makeTextPdf, makeImagePdf, photoBuffer, writeFixture } from './helpers/fixtures.js';

const dir = await tempDir();
const out = (name) => path.join(dir, name);

after(async () => {
  await pdfPool.close();
  await fs.rm(dir, { recursive: true, force: true });
});

async function pageCountOf(file) {
  return (await PDFDocument.load(await fs.readFile(file))).getPageCount();
}

async function pdfjsText(file, password) {
  const task = pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(file)), password, verbosity: 0 });
  const doc = await task.promise;
  const texts = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    texts.push(content.items.map((it) => it.str).join(' '));
  }
  const perms = await doc.getPermissions();
  await task.destroy();
  return { texts, perms };
}

test('merge combines files in order', async () => {
  const a = await writeFixture(dir, 'a.pdf', await makeTextPdf(2, 'Alpha'));
  const b = await writeFixture(dir, 'b.pdf', await makeTextPdf(3, 'Beta'));
  const res = await runJob('merge', { inputs: [a, b], outPath: out('merged.pdf') });
  assert.equal(res.meta.pages, 5);
  assert.equal(await pageCountOf(out('merged.pdf')), 5);
  const { texts } = await pdfjsText(out('merged.pdf'));
  assert.match(texts[0], /Alpha page 1/);
  assert.match(texts[4], /Beta page 3/);
});

test('merge rejects corrupt and password protected input with clear errors', async () => {
  const good = await writeFixture(dir, 'good.pdf', await makeTextPdf(1));
  const bad = await writeFixture(dir, 'bad.pdf', Buffer.from('%PDF-1.4 this is not really a pdf'));
  await assert.rejects(runJob('merge', { inputs: [good, bad], outPath: out('x.pdf') }), (e) => e.code === 'PDF_INVALID' && e.status === 422);

  await runJob('protect', { inputs: [good], outPath: out('locked.pdf'), options: { userPassword: 'pw12345' } });
  const locked = { path: out('locked.pdf'), name: 'locked.pdf' };
  await assert.rejects(runJob('merge', { inputs: [good, locked], outPath: out('x.pdf') }), (e) => e.code === 'PDF_ENCRYPTED');
});

test('split: ranges, every, extract and remove', async () => {
  const src = await writeFixture(dir, 'ten.pdf', await makeTextPdf(10, 'Ten'));

  let res = await runJob('split', { inputs: [src], outPath: out('s1'), options: { mode: 'ranges', pages: '1-3, 5, 8-10' } });
  assert.equal(res.mime, 'application/zip');
  let zip = unzipSync(new Uint8Array(await fs.readFile(out('s1'))));
  assert.equal(Object.keys(zip).length, 3);
  const counts = await Promise.all(Object.values(zip).map(async (b) => (await PDFDocument.load(b)).getPageCount()));
  assert.deepEqual(counts, [3, 1, 3]);

  res = await runJob('split', { inputs: [src], outPath: out('s2'), options: { mode: 'every', every: 4 } });
  zip = unzipSync(new Uint8Array(await fs.readFile(out('s2'))));
  assert.equal(Object.keys(zip).length, 3);

  res = await runJob('split', { inputs: [src], outPath: out('s3'), options: { mode: 'extract', pages: '9,2' } });
  assert.equal(res.mime, 'application/pdf');
  const { texts } = await pdfjsText(out('s3'));
  assert.match(texts[0], /Ten page 9/);
  assert.match(texts[1], /Ten page 2/);

  res = await runJob('split', { inputs: [src], outPath: out('s4'), options: { mode: 'remove', pages: '1-9' } });
  assert.equal(await pageCountOf(out('s4')), 1);

  await assert.rejects(runJob('split', { inputs: [src], outPath: out('s5'), options: { mode: 'extract', pages: '11' } }), (e) => e.code === 'BAD_RANGE');
  await assert.rejects(runJob('split', { inputs: [src], outPath: out('s6'), options: { mode: 'remove', pages: '1-10' } }), (e) => e.code === 'BAD_RANGE');
  await assert.rejects(runJob('split', { inputs: [src], outPath: out('s7'), options: { mode: 'extract', pages: 'abc' } }), (e) => e.code === 'BAD_RANGE');
});

test('compress makes an image heavy PDF smaller and keeps it valid', async () => {
  const bytes = await makeImagePdf();
  const src = await writeFixture(dir, 'photos.pdf', bytes);
  const sizes = {};
  for (const level of ['low', 'medium', 'high']) {
    const res = await runJob('compress', { inputs: [src], outPath: out('c-' + level), options: { level } });
    sizes[level] = res.meta.outputBytes;
    assert.equal(res.meta.originalBytes, bytes.length);
    assert.ok(!res.meta.noGain, level + ' should reduce size');
    assert.equal(res.meta.outputBytes, (await fs.stat(out('c-' + level))).size);
    assert.equal(await pageCountOf(out('c-' + level)), 2);
    // pdf.js can still open and render the compressed file.
    const task = pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(out('c-' + level))), verbosity: 0 });
    const doc = await task.promise;
    assert.equal(doc.numPages, 2);
    await task.destroy();
  }
  assert.ok(sizes.medium < bytes.length * 0.7, 'medium saves at least 30 percent: ' + JSON.stringify({ sizes, original: bytes.length }));
  assert.ok(sizes.high < sizes.medium, 'high is smaller than medium');
});

test('compress returns the original when there is nothing to gain', async () => {
  // Compressing an already compressed file again has nothing left to save.
  const once = await runJob('compress', { inputs: [await writeFixture(dir, 'again.pdf', await makeImagePdf())], outPath: out('again-1'), options: { level: 'high' } });
  assert.ok(!once.meta.noGain);
  const src = { path: out('again-1'), name: 'again-1.pdf' };
  const res = await runJob('compress', { inputs: [src], outPath: out('again-2'), options: { level: 'high' } });
  assert.equal(res.meta.noGain, true);
  assert.equal(res.counted, false);
  assert.equal(res.meta.savedBytes, 0);
  assert.deepEqual(await fs.readFile(out('again-2')), await fs.readFile(src.path));
});

test('protect encrypts with AES-256 and enforces the password', async () => {
  const src = await writeFixture(dir, 'secret.pdf', await makeTextPdf(2, 'Secret'));
  const res = await runJob('protect', {
    inputs: [src],
    outPath: out('secret-locked'),
    options: { userPassword: 'open-sesame', ownerPassword: 'boss-pw-9', permissions: { print: true, copy: false, modify: false } },
  });
  assert.equal(res.meta.algorithm, 'AES-256');
  assert.deepEqual(res.meta.restrictions, ['copy', 'modify']);

  await assert.rejects(pdfjsText(out('secret-locked')), (e) => e.name === 'PasswordException');
  await assert.rejects(pdfjsText(out('secret-locked'), 'wrong'), (e) => e.name === 'PasswordException');
  const { texts, perms } = await pdfjsText(out('secret-locked'), 'open-sesame');
  assert.match(texts[1], /Secret page 2/);
  assert.ok(perms.has(pdfjs.PermissionFlag.PRINT), 'print allowed');
  assert.ok(!perms.has(pdfjs.PermissionFlag.COPY), 'copy blocked');
  assert.ok(!perms.has(pdfjs.PermissionFlag.MODIFY_CONTENTS), 'modify blocked');

  const raw = (await fs.readFile(out('secret-locked'))).toString('latin1');
  assert.ok(!raw.includes('Secret page'), 'plain text must not appear in the encrypted file');
});

test('protect refuses an already protected PDF', async () => {
  const locked = { path: out('secret-locked'), name: 'secret-locked.pdf' };
  await assert.rejects(runJob('protect', { inputs: [locked], outPath: out('again'), options: { userPassword: 'abc12345' } }), (e) => e.code === 'PDF_ENCRYPTED');
});

test('watermark adds visible text on the chosen pages', async () => {
  const src = await writeFixture(dir, 'wm.pdf', await makeTextPdf(3, 'Doc'));
  const res = await runJob('watermark', {
    inputs: [src],
    outPath: out('wm-out'),
    options: { text: 'CONFIDENTIAL', fontSize: 60, opacity: 0.3, rotation: 45, color: '#ff0000', position: 'center', pages: '1,3' },
  });
  assert.equal(res.meta.watermarkedPages, 2);
  const { texts } = await pdfjsText(out('wm-out'));
  assert.match(texts[0], /CONFIDENTIAL/);
  assert.doesNotMatch(texts[1], /CONFIDENTIAL/);
  assert.match(texts[2], /CONFIDENTIAL/);

  const tiled = await runJob('watermark', { inputs: [src], outPath: out('wm-tiled'), options: { text: 'DRAFT', position: 'tiled', pages: 'all' } });
  assert.equal(tiled.meta.watermarkedPages, 3);
  const t = await pdfjsText(out('wm-tiled'));
  assert.ok((t.texts[0].match(/DRAFT/g) || []).length > 4, 'tiled watermark repeats');

  await assert.rejects(runJob('watermark', { inputs: [src], outPath: out('wm-bad'), options: { text: 'Price ₹109' } }), (e) => e.code === 'WATERMARK_CHARS');
});

test('image to PDF converts jpeg, png with alpha and webp', async () => {
  const jpg = await writeFixture(dir, 'one.jpg', await photoBuffer(800, 600, { format: 'jpeg' }));
  const png = await writeFixture(dir, 'two.png', await photoBuffer(400, 700, { format: 'png', alpha: true }));
  const webp = await writeFixture(dir, 'three.webp', await photoBuffer(500, 500, { format: 'webp' }));
  const res = await runJob('imageToPdf', { inputs: [jpg, png, webp], outPath: out('img-out'), options: { pageSize: 'A4', orientation: 'auto', margin: 'small' } });
  assert.equal(res.meta.pages, 3);
  const doc = await PDFDocument.load(await fs.readFile(out('img-out')));
  assert.equal(doc.getPageCount(), 3);
  const [w0, h0] = [doc.getPage(0).getWidth(), doc.getPage(0).getHeight()];
  assert.ok(w0 > h0, 'landscape image gets a landscape A4 page');
  assert.ok(Math.abs(doc.getPage(1).getWidth() - 595.28) < 0.1, 'portrait image gets a portrait A4 page');

  const fit = await runJob('imageToPdf', { inputs: [jpg], outPath: out('img-fit'), options: { pageSize: 'fit', margin: 'none' } });
  assert.equal(fit.filename, 'one.pdf');

  const notImage = await writeFixture(dir, 'fake.png', Buffer.from('definitely not an image'));
  await assert.rejects(runJob('imageToPdf', { inputs: [notImage], outPath: out('img-bad'), options: {} }), (e) => e.code === 'IMAGE_INVALID');
});

test('PDF to image renders real pages', async () => {
  const src = await writeFixture(dir, 'render.pdf', await makeTextPdf(3, 'Render'));
  const res = await runJob('pdfToImage', { inputs: [src], outPath: out('render-zip'), options: { format: 'png', dpi: 100, maxDpi: 150, maxPages: 10, pages: 'all' } });
  assert.equal(res.mime, 'application/zip');
  const zip = unzipSync(new Uint8Array(await fs.readFile(out('render-zip'))));
  const names = Object.keys(zip);
  assert.deepEqual(names, ['render_page-1.png', 'render_page-2.png', 'render_page-3.png']);
  for (const n of names) assert.deepEqual([...zip[n].subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(res.meta.dpi, 100);

  const one = await runJob('pdfToImage', { inputs: [src], outPath: out('render-one'), options: { format: 'jpg', dpi: 300, maxDpi: 150, maxPages: 10, pages: '2' } });
  assert.equal(one.mime, 'image/jpeg');
  assert.equal(one.meta.dpi, 150, 'dpi is clamped to the plan maximum');
  const jpg = await fs.readFile(out('render-one'));
  assert.deepEqual([...jpg.subarray(0, 2)], [0xff, 0xd8]);

  await assert.rejects(runJob('pdfToImage', { inputs: [src], outPath: out('render-limit'), options: { maxPages: 2, pages: 'all' } }), (e) => e.code === 'TOO_MANY_PAGES');
});

test('extractText returns text per page', async () => {
  const src = await writeFixture(dir, 'text.pdf', await makeTextPdf(2, 'Words'));
  const res = await runJob('extractText', { inputs: [src], options: {} });
  assert.equal(res.pageCount, 2);
  assert.match(res.pages[0], /Words page 1/);
  assert.match(res.pages[1], /quick brown fox/);
});

test('rotate rotates pages by specified angle', async () => {
  const src = await writeFixture(dir, 'rot-src.pdf', await makeTextPdf(3, 'Rotation'));
  const res = await runJob('rotate', { inputs: [src], outPath: out('rot-res.pdf'), options: { rotation: 90, scope: 'all' } });
  assert.equal(res.meta.pages, 3);
  assert.equal(res.meta.rotatedPages, 3);

  const doc = await PDFDocument.load(await fs.readFile(out('rot-res.pdf')));
  assert.equal(doc.getPage(0).getRotation().angle, 90);
  assert.equal(doc.getPage(1).getRotation().angle, 90);
  assert.equal(doc.getPage(2).getRotation().angle, 90);

  // Odd pages only
  const odd = await runJob('rotate', { inputs: [src], outPath: out('rot-odd.pdf'), options: { rotation: 180, scope: 'odd' } });
  assert.equal(odd.meta.rotatedPages, 2);
  const oddDoc = await PDFDocument.load(await fs.readFile(out('rot-odd.pdf')));
  assert.equal(oddDoc.getPage(0).getRotation().angle, 180);
  assert.equal(oddDoc.getPage(1).getRotation().angle, 0);
  assert.equal(oddDoc.getPage(2).getRotation().angle, 180);
});
