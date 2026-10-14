import { ZodError } from 'zod';
import { config } from '../config.js';

export function notFoundHandler(req, res) {
  res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'That endpoint does not exist.' } });
}

// Flatten Zod issues into { field: message } plus a readable summary.
export function zodDetails(err) {
  const fields = {};
  for (const issue of err.issues) {
    const key = issue.path.join('.') || '_';
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return;

  if (err instanceof ZodError) {
    const fields = zodDetails(err);
    const message = Object.values(fields)[0] || 'Some of the information provided is not valid.';
    return res.status(400).json({ ok: false, error: { code: 'VALIDATION', message, fields } });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ ok: false, error: { code: 'PAYLOAD_TOO_LARGE', message: 'That request is too large.' } });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, error: { code: 'BAD_JSON', message: 'The request body is not valid JSON.' } });
  }
  if (err?.expose) {
    return res.status(err.status || 500).json({
      ok: false,
      error: { code: err.code || 'ERROR', message: err.message, ...(err.details ? { details: err.details } : {}) },
    });
  }

  if (!config.isTest) console.error('[error]', req.method, req.originalUrl, err);
  res.status(500).json({ ok: false, error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' } });
}
