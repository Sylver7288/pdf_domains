import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { signup, adminClient, shutdown, geminiMock, secrets, db, updateSettings } from './helpers/harness.js';
import { makeTextPdf, makeImagePdf, photoBuffer } from './helpers/fixtures.js';

after(shutdown);
beforeEach(() => geminiMock.reset());

const pdf = async (pages, label, name = 'doc.pdf') => ({ name, bytes: await makeTextPdf(pages, label), type: 'application/pdf' });
const pageCount = async (buf) => (await PDFDocument.load(buf)).getPageCount();

test('merge works end to end and the result can be downloaded', async () => {
  const { client } = await signup();
  const res = await client.upload('/api/tools/merge', [await pdf(2, 'A', 'a.pdf'), await pdf(3, 'B', 'b.pdf')]);
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(res.data.operation.tool, 'merge');
  assert.equal(res.data.operation.meta.pages, 5);
  assert.equal(res.data.usage.pdf.used, 1);
  assert.equal(res.data.usage.pdf.remaining, 2);
  assert.ok(res.data.operation.downloadUrl);
  assert.equal(res.data.operation.outputPath, undefined, 'server paths are never exposed');

  const file = await client.get(res.data.operation.downloadUrl);
  assert.equal(file.status, 200);
  assert.match(file.headers.get('content-disposition'), /attachment; filename="merged\.pdf"/);
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await pageCount(file.data), 5);
});

test('every PDF tool runs through the API', async () => {
  const { client } = await signup();
  await client.patch('/api/me/profile', { name: 'Tool Runner' });
  db.prepare("UPDATE users SET plan = 'pro' WHERE email = (SELECT email FROM users ORDER BY id DESC LIMIT 1)").run();

  let res = await client.upload('/api/tools/split', [await pdf(6, 'S')], { mode: 'ranges', pages: '1-2, 4-6' }, 'files');
  assert.equal(res.status, 201, JSON.stringify(res.data));
  let zip = unzipSync(new Uint8Array((await client.get(res.data.operation.downloadUrl)).data));
  assert.equal(Object.keys(zip).length, 2);

  res = await client.upload('/api/tools/compress', [{ name: 'photos.pdf', bytes: await makeImagePdf(), type: 'application/pdf' }], { level: 'medium' });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.ok(res.data.operation.meta.savedPercent > 20, 'compression saved space');
  assert.ok(res.data.operation.meta.outputBytes < res.data.operation.meta.originalBytes);

  res = await client.upload('/api/tools/protect', [await pdf(2, 'P')], { userPassword: 'open-pass-1', ownerPassword: 'owner-pass-2', allowCopy: 'false' });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const locked = (await client.get(res.data.operation.downloadUrl)).data;
  await assert.rejects(PDFDocument.load(locked), /encrypted/i);
  const stored = db.prepare('SELECT meta FROM operations WHERE id = ?').get(res.data.operation.id).meta;
  assert.ok(!stored.includes('open-pass-1') && !stored.includes('owner-pass-2'), 'passwords are never stored');

  res = await client.upload('/api/tools/watermark', [await pdf(2, 'W')], { text: 'CONFIDENTIAL', opacity: '0.4', rotation: '45', color: '#ff0000', position: 'tiled' });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(await pageCount((await client.get(res.data.operation.downloadUrl)).data), 2);

  res = await client.upload('/api/tools/image-to-pdf', [
    { name: 'a.jpg', bytes: await photoBuffer(600, 400), type: 'image/jpeg' },
    { name: 'b.png', bytes: await photoBuffer(300, 500, { format: 'png', alpha: true }), type: 'image/png' },
  ], { pageSize: 'A4', orientation: 'auto', margin: 'small' });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(await pageCount((await client.get(res.data.operation.downloadUrl)).data), 2);

  res = await client.upload('/api/tools/pdf-to-image', [await pdf(3, 'I')], { format: 'png', dpi: '120', pages: 'all' });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  zip = unzipSync(new Uint8Array((await client.get(res.data.operation.downloadUrl)).data));
  assert.equal(Object.keys(zip).length, 3);
});

test('free plan stops after 3 PDF operations, and failures do not count', async () => {
  const { client } = await signup();

  const bad = await client.upload('/api/tools/compress', [{ name: 'fake.pdf', bytes: Buffer.from('%PDF-1.4 broken broken broken'), type: 'application/pdf' }], { level: 'medium' });
  assert.equal(bad.status, 422);
  assert.equal(bad.data.error.code, 'PDF_INVALID');

  const notPdf = await client.upload('/api/tools/compress', [{ name: 'photo.pdf', bytes: Buffer.from('MZ this is an exe'), type: 'application/pdf' }], { level: 'medium' });
  assert.equal(notPdf.status, 400);
  assert.equal(notPdf.data.error.code, 'NOT_A_PDF');

  let me = await client.get('/api/auth/me');
  assert.equal(me.data.usage.pdf.used, 0, 'failed and rejected requests used no quota');

  for (let i = 1; i <= 3; i++) {
    const ok = await client.upload('/api/tools/split', [await pdf(4, 'Q')], { mode: 'extract', pages: '1-2' });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.usage.pdf.used, i);
  }
  const blocked = await client.upload('/api/tools/split', [await pdf(4, 'Q')], { mode: 'extract', pages: '1' });
  assert.equal(blocked.status, 402);
  assert.equal(blocked.data.error.code, 'LIMIT_REACHED');

  me = await client.get('/api/auth/me');
  assert.equal(me.data.usage.pdf.used, 3);
  assert.equal(me.data.usage.pdf.remaining, 0);

  const hist = await client.get('/api/history?kind=pdf');
  assert.equal(hist.data.total, 4, '1 failed processing attempt + 3 successful (the non-PDF was rejected before any work started)');
  assert.equal(hist.data.items.filter((i) => i.status === 'failed').length, 1);
});

test('free plan limits and Pro-only options are enforced on the server', async () => {
  const { client } = await signup();
  const one = [await pdf(2, 'L')];

  let res = await client.upload('/api/tools/protect', one, { userPassword: 'abcd1234', ownerPassword: 'owner9999' });
  assert.equal(res.status, 403);
  assert.equal(res.data.error.code, 'PRO_REQUIRED');
  res = await client.upload('/api/tools/protect', one, { userPassword: 'abcd1234', allowCopy: 'false' });
  assert.equal(res.data.error.code, 'PRO_REQUIRED');
  res = await client.upload('/api/tools/compress', one, { level: 'high' });
  assert.equal(res.data.error.code, 'PRO_REQUIRED');
  res = await client.upload('/api/tools/watermark', one, { text: 'X', position: 'tiled' });
  assert.equal(res.data.error.code, 'PRO_REQUIRED');
  res = await client.upload('/api/tools/pdf-to-image', one, { dpi: '300' });
  assert.equal(res.data.error.code, 'PRO_REQUIRED');

  const six = await Promise.all(Array.from({ length: 6 }, (_, i) => pdf(1, 'M' + i, 'f' + i + '.pdf')));
  res = await client.upload('/api/tools/merge', six);
  assert.equal(res.status, 400);
  assert.equal(res.data.error.code, 'TOO_MANY_FILES');

  const big = { name: 'big.pdf', bytes: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(11 * 1024 * 1024, 32)]), type: 'application/pdf' };
  res = await client.upload('/api/tools/compress', [big], { level: 'low' });
  assert.equal(res.status, 413);
  assert.equal(res.data.error.code, 'FILE_TOO_LARGE');

  res = await client.upload('/api/tools/merge', [one[0]]);
  assert.equal(res.status, 400, 'merge needs two files');
  res = await client.upload('/api/tools/split', one, { mode: 'extract', pages: '9' });
  assert.equal(res.status, 400);
  assert.equal(res.data.error.code, 'BAD_RANGE');
  res = await client.upload('/api/tools/split', one, { mode: 'bogus' });
  assert.equal(res.status, 400);
  res = await client.upload('/api/tools/image-to-pdf', [{ name: 'x.png', bytes: Buffer.from('not an image at all'), type: 'image/png' }]);
  assert.equal(res.data.error.code, 'NOT_AN_IMAGE');

  assert.equal((await client.get('/api/auth/me')).data.usage.pdf.used, 0, 'none of those counted');
});

test('users can never see each other\'s files, history, documents or AI results', async () => {
  const alice = await signup('Alice');
  const bob = await signup('Bob');
  const admin = await adminClient();

  const op = await alice.client.upload('/api/tools/merge', [await pdf(1, 'A1'), await pdf(1, 'A2')]);
  const opId = op.data.operation.id;
  const doc = await alice.client.upload('/api/documents', [await pdf(2, 'Private')], {}, 'file');
  assert.equal(doc.status, 201);
  const docId = doc.data.document.id;
  const ai = await alice.client.post('/api/ai/summarize', { documentId: docId, length: 'short' });
  assert.equal(ai.status, 200);

  for (const who of [bob.client, admin]) {
    assert.equal((await who.get('/api/files/' + opId)).status, 404, 'file download');
    assert.equal((await who.del('/api/files/' + opId)).status, 404, 'file delete');
    assert.equal((await who.get('/api/history/' + opId)).status, 404, 'history item');
    assert.equal((await who.get('/api/history/' + ai.data.operationId)).status, 404, 'AI result');
    assert.equal((await who.get('/api/documents/' + docId)).status, 404, 'document');
    assert.equal((await who.del('/api/documents/' + docId)).status, 404, 'document delete');
    assert.equal((await who.post('/api/ai/summarize', { documentId: docId })).status, 404, 'AI on foreign document');
    assert.equal((await who.get('/api/ai/chat/' + docId)).status, 404, 'foreign chat');
  }
  const bobHistory = await bob.client.get('/api/history');
  assert.equal(bobHistory.data.total, 0);
  assert.equal((await bob.client.get('/api/documents')).data.items.length, 0);

  // The administrator view of a user never includes file names or AI content.
  const detail = await admin.get('/api/admin/users/' + alice.user.id);
  const text = JSON.stringify(detail.data);
  assert.ok(!text.includes('Private') && !text.includes('doc.pdf') && !text.includes('Mock answer'), 'admin sees metadata only');
  const feed = JSON.stringify((await admin.get('/api/admin/operations')).data);
  assert.ok(!feed.includes('Mock answer') && !feed.includes('Private'));

  assert.equal((await alice.client.get('/api/files/' + opId)).status, 200, 'owner still has access');
});

test('documents: upload, list, preview, delete, limits and scanned PDFs', async () => {
  const { client } = await signup();
  let res = await client.upload('/api/documents', [await pdf(3, 'Report', 'report.pdf')], {}, 'file');
  assert.equal(res.status, 201);
  assert.equal(res.data.document.pages, 3);
  const id = res.data.document.id;

  res = await client.get('/api/documents');
  assert.equal(res.data.items.length, 1);
  assert.equal(res.data.limit, 5);
  assert.equal(res.data.items[0].text, undefined, 'list never returns the document text');

  res = await client.get('/api/documents/' + id);
  assert.match(res.data.preview, /Report page 1/);

  const blank = await PDFDocument.create();
  blank.addPage([300, 300]);
  res = await client.upload('/api/documents', [{ name: 'scan.pdf', bytes: await blank.save(), type: 'application/pdf' }], {}, 'file');
  assert.equal(res.status, 422);
  assert.equal(res.data.error.code, 'NO_TEXT');

  for (let i = 0; i < 4; i++) {
    assert.equal((await client.upload('/api/documents', [await pdf(1, 'D' + i)], {}, 'file')).status, 201);
  }
  res = await client.upload('/api/documents', [await pdf(1, 'Extra')], {}, 'file');
  assert.equal(res.status, 403);
  assert.equal(res.data.error.code, 'DOCUMENT_LIMIT');

  assert.equal((await client.del('/api/documents/' + id)).status, 200);
  assert.equal((await client.get('/api/documents/' + id)).status, 404);
});

test('AI features: summarise, key points, Q&A and chat call Gemini securely and count usage', async () => {
  const { client } = await signup();
  const doc = (await client.upload('/api/documents', [await pdf(2, 'Contract')], {}, 'file')).data.document;

  let res = await client.post('/api/ai/summarize', { documentId: doc.id, length: 'medium' });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.match(res.data.result, /Mock answer/);
  assert.equal(res.data.usage.ai.used, 1);
  assert.equal(res.data.usage.ai.remaining, 4);

  const call = geminiMock.calls[0];
  assert.equal(call.headers['x-goog-api-key'], secrets.geminiKey, 'key is sent in a header');
  assert.ok(!call.url.includes(secrets.geminiKey), 'key is never in the URL');
  assert.match(call.url, /\/models\/gemini-test-model:generateContent$/);
  const system = call.body.systemInstruction.parts[0].text;
  assert.match(system, /Contract page 1/, 'document text is sent');
  assert.match(system, /untrusted data/, 'prompt injection guard is present');
  assert.match(system, /\[Page 2\]/, 'page markers are present');

  res = await client.post('/api/ai/key-points', { documentId: doc.id, count: 5 });
  assert.equal(res.status, 200);
  assert.equal(res.data.points.length, 3);
  assert.deepEqual(res.data.points[0], { point: 'First key point.', page: 1 });
  assert.equal(geminiMock.calls.at(-1).body.generationConfig.responseMimeType, 'application/json');

  res = await client.post('/api/ai/qa', { documentId: doc.id, question: 'Who signs the contract?' });
  assert.equal(res.status, 200);
  assert.match(geminiMock.calls.at(-1).body.contents[0].parts[0].text, /Who signs the contract\?/);

  res = await client.post('/api/ai/chat', { documentId: doc.id, message: 'Hello there' });
  assert.equal(res.status, 200);
  res = await client.post('/api/ai/chat', { documentId: doc.id, message: 'And the second page?' });
  assert.equal(res.status, 200);
  const contents = geminiMock.calls.at(-1).body.contents;
  assert.equal(contents.length, 3, 'earlier turns are sent as history');
  assert.equal(contents[0].role, 'user');
  assert.equal(contents[1].role, 'model');
  assert.equal(res.data.usage.ai.used, 5);

  const history = await client.get('/api/ai/chat/' + doc.id);
  assert.equal(history.data.messages.length, 4);
  assert.equal((await client.del('/api/ai/chat/' + doc.id)).status, 200);
  assert.equal((await client.get('/api/ai/chat/' + doc.id)).data.messages.length, 0);

  res = await client.post('/api/ai/summarize', { documentId: doc.id });
  assert.equal(res.status, 402, 'sixth query is blocked on the free plan');
  assert.equal(res.data.error.code, 'LIMIT_REACHED');

  const dash = await client.get('/api/history?kind=ai');
  assert.equal(dash.data.items.filter((i) => i.status === 'success').length, 5);
  const detail = await client.get('/api/history/' + dash.data.items.at(-1).id);
  assert.match(detail.data.result, /Mock answer|key point/i);
});

test('AI failures are not charged and do not leak internals', async () => {
  const { client } = await signup();
  const doc = (await client.upload('/api/documents', [await pdf(1, 'Err')], {}, 'file')).data.document;

  for (const [mode, status, code] of [['error', 502, 'AI_UNAVAILABLE'], ['busy', 503, 'AI_BUSY'], ['blocked', 422, 'AI_BLOCKED'], ['empty', 502, 'AI_EMPTY']]) {
    geminiMock.mode = mode;
    const res = await client.post('/api/ai/qa', { documentId: doc.id, question: 'What is this?' });
    assert.equal(res.status, status, mode);
    assert.equal(res.data.error.code, code, mode);
    assert.ok(!JSON.stringify(res.data).includes('boom internal detail'), 'upstream error text is not leaked');
  }
  assert.equal((await client.get('/api/auth/me')).data.usage.ai.used, 0);

  const bad = await client.post('/api/ai/qa', { documentId: doc.id, question: 'x' });
  assert.equal(bad.status, 400);
  assert.equal((await client.post('/api/ai/summarize', {})).status, 400);
});

test('free AI context is trimmed to the plan limit and flagged', async () => {
  const { client } = await signup();
  const { PDFDocument: Doc, StandardFonts } = await import('pdf-lib');
  const d = await Doc.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 40; i++) {
    const p = d.addPage([595, 842]);
    for (let l = 0; l < 40; l++) p.drawText('Line ' + l + ' of page ' + (i + 1) + ' lorem ipsum dolor sit amet consectetur adipiscing elit sed do', { x: 20, y: 800 - l * 18, size: 8, font });
  }
  const doc = await client.upload('/api/documents', [{ name: 'long.pdf', bytes: await d.save(), type: 'application/pdf' }], {}, 'file');
  assert.equal(doc.status, 201);
  assert.ok(doc.data.document.chars > 60000, 'document is longer than the free context');
  const res = await client.post('/api/ai/summarize', { documentId: doc.data.document.id });
  assert.equal(res.data.truncated, true);
  assert.ok(res.data.includedPages < res.data.totalPages);
  const sent = geminiMock.calls.at(-1).body.systemInstruction.parts[0].text;
  assert.ok(sent.length < 62000, 'prompt respects the plan limit');
});

test('maintenance mode pauses processing for users but not administrators', async () => {
  const { client } = await signup();
  const admin = await adminClient();
  updateSettings({ maintenanceMode: true });
  try {
    const res = await client.upload('/api/tools/merge', [await pdf(1), await pdf(1)]);
    assert.equal(res.status, 503);
    assert.equal(res.data.error.code, 'MAINTENANCE');
    const adminRes = await admin.upload('/api/tools/merge', [await pdf(1), await pdf(1)]);
    assert.equal(adminRes.status, 201);
  } finally {
    updateSettings({ maintenanceMode: false });
  }
});

test('output files can be deleted and expire after the retention period', async () => {
  const { client } = await signup();
  const res = await client.upload('/api/tools/merge', [await pdf(1), await pdf(1)]);
  const id = res.data.operation.id;
  assert.equal((await client.del('/api/files/' + id)).status, 200);
  assert.equal((await client.get('/api/files/' + id)).status, 404);

  const second = await client.upload('/api/tools/merge', [await pdf(1), await pdf(1)]);
  db.prepare('UPDATE operations SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, second.data.operation.id);
  const expired = await client.get('/api/files/' + second.data.operation.id);
  assert.equal(expired.status, 410);
  const { cleanupExpired } = await import('../src/services/storage.js');
  const result = await cleanupExpired();
  assert.ok(result.expiredOutputs >= 1);
  const hist = await client.get('/api/history');
  assert.equal(hist.data.items.find((i) => i.id === second.data.operation.id).downloadable, false);
});

test('clearing history deletes stored files and answers but keeps usage counters', async () => {
  const { client } = await signup();
  const r = await client.upload('/api/tools/merge', [await pdf(1), await pdf(1)]);
  const before = (await client.get('/api/auth/me')).data.usage.pdf.used;
  const cleared = await client.post('/api/history/clear');
  assert.equal(cleared.status, 200);
  assert.equal((await client.get('/api/files/' + r.data.operation.id)).status, 404);
  assert.equal((await client.get('/api/auth/me')).data.usage.pdf.used, before, 'quota is not refunded by clearing history');
});

test('admin settings change what free users are allowed', async () => {
  const { client } = await signup();
  const admin = await adminClient();
  assert.equal((await admin.put('/api/admin/settings', { freePdfOps: 1 })).status, 200);
  try {
    assert.equal((await client.upload('/api/tools/split', [await pdf(2)], { mode: 'extract', pages: '1' })).status, 201);
    assert.equal((await client.upload('/api/tools/split', [await pdf(2)], { mode: 'extract', pages: '1' })).status, 402);
  } finally {
    await admin.put('/api/admin/settings', { freePdfOps: 3 });
  }
});
