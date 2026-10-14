import * as ops from './ops/index.js';

// Runs inside a child process (see jobPool.js). A separate process, unlike a thread, can be killed
// with SIGKILL, which really does stop native PDF and image work that has gone out of control.
process.on('message', async ({ id, op, payload }) => {
  try {
    const fn = ops[op];
    if (typeof fn !== 'function') throw new Error('Unknown operation: ' + op);
    const result = await fn(payload);
    process.send({ id, ok: true, result });
  } catch (e) {
    const expose = Boolean(e?.expose);
    process.send({
      id,
      ok: false,
      error: {
        expose,
        status: expose ? e.status || 422 : 500,
        code: expose ? e.code || 'PDF_ERROR' : 'PDF_FAILED',
        message: expose ? e.message : 'Something went wrong while processing this file.',
        detail: expose ? undefined : String(e?.stack || e),
      },
    });
  }
});

// If the API process goes away, never leave an orphan behind.
process.on('disconnect', () => process.exit(0));
