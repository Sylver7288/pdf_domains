import fs from 'node:fs/promises';
import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { ApiError, asyncHandler, notFound } from '../lib/errors.js';
import { contentDisposition } from '../lib/util.js';
import { db } from '../db.js';
import { deleteOperationFile, resolveStored } from '../services/storage.js';

export const filesRouter = express.Router();
filesRouter.use(requireAuth);

// Owner only. The query filters on user_id, so another user's file id looks exactly like a missing one.
function ownedOperation(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw notFound('File not found.');
  const row = db.prepare('SELECT * FROM operations WHERE id = ? AND user_id = ?').get(id, req.user.id);
  if (!row) throw notFound('File not found.');
  return row;
}

filesRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const row = ownedOperation(req);
    if (!row.output_path || row.status !== 'success') throw notFound('File not found.');
    if (row.expires_at && row.expires_at < Date.now()) {
      throw new ApiError(410, 'EXPIRED', 'This file has expired and was deleted. Please process the document again.');
    }
    const abs = resolveStored(row.output_path);
    const stat = abs ? await fs.stat(abs).catch(() => null) : null;
    if (!stat) throw new ApiError(410, 'EXPIRED', 'This file is no longer available. Please process the document again.');

    res.set({
      'Content-Type': row.output_mime || 'application/octet-stream',
      'Content-Length': String(stat.size),
      'Content-Disposition': contentDisposition(row.output_name || 'download'),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    res.sendFile(abs, { dotfiles: 'allow', cacheControl: false, lastModified: false, etag: false }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'File not found.' } });
    });
  }),
);

filesRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const row = ownedOperation(req);
    await deleteOperationFile(row.id);
    res.json({ ok: true });
  }),
);
