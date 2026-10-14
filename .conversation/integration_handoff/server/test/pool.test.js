import './helpers/env.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

// A very short job timeout for this file only. It must be set before the pool module loads.
process.env.NODE_ENV = 'test';
process.env.JOB_TIMEOUT_MS = '1200';
const { pdfPool, runJob } = await import('../src/services/pdf/jobPool.js');

after(async () => {
  await pdfPool.close();
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('a job that never finishes is stopped with a timeout and its process is really killed', async () => {
  const started = Date.now();
  const promise = runJob('__hang', {});
  await new Promise((r) => setTimeout(r, 300));
  const [pid] = pdfPool.pids();
  assert.ok(pid && alive(pid), 'worker process is running');

  await assert.rejects(promise, (e) => e.code === 'TIMEOUT' && e.status === 504);
  assert.ok(Date.now() - started < 4000, 'stopped promptly');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(alive(pid), false, 'the stuck process is dead, not leaking CPU in the background');
});

test('the pool keeps working after a timeout', async () => {
  const res = await runJob('extractText', { inputs: [{ path: 'does-not-exist.pdf', name: 'x.pdf' }], options: {} }).catch((e) => e);
  assert.equal(res.code, 'FILE_MISSING', 'a fresh worker answered normally');
});

test('a crashing worker is reported cleanly and replaced', async () => {
  const before = pdfPool.pids();
  const p = runJob('__hang', {});
  await new Promise((r) => setTimeout(r, 200));
  for (const pid of pdfPool.pids()) process.kill(pid, 'SIGKILL');
  await assert.rejects(p, (e) => e.code === 'PDF_FAILED');
  const again = await runJob('extractText', { inputs: [{ path: 'nope.pdf', name: 'x.pdf' }], options: {} }).catch((e) => e);
  assert.equal(again.code, 'FILE_MISSING');
  assert.ok(before);
});
