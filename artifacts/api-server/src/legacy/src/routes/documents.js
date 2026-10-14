import express from 'express';
import { requireAuth, requireVerified, blockDuringMaintenance } from '../middleware/auth.js';
import { toolLimiter } from '../middleware/security.js';
import { receiveUploads, assertPdfFiles } from '../middleware/upload.js';
import { ApiError, asyncHandler, badRequest, notFound } from '../lib/errors.js';
import { limitsFor } from '../plans.js';
import { db, logActivity, tx } from '../db.js';
import { acquireJobSlot } from '../services/gate.js';
import { runJob } from '../services/pdf/jobPool.js';

export const documentsRouter = express.Router();
documentsRouter.use(requireAuth);

const view = (d) => ({ id: d.id, name: d.name, size: d.size, pages: d.pages, chars: d.char_count, createdAt: d.created_at });

documentsRouter.get('/', (req, res) => {
  const rows = db.prepare('SELECT id, name, size, pages, char_count, created_at FROM documents WHERE user_id = ? ORDER BY created_at DESC, id DESC').all(req.user.id);
  const limits = limitsFor(req.user.plan);
  res.json({ ok: true, items: rows.map(view), limit: limits.maxDocuments });
});

// Upload a PDF once so it can be summarised and questioned repeatedly. Only the extracted text is kept.
documentsRouter.post(
  '/',
  requireVerified,
  blockDuringMaintenance,
  toolLimiter,
  receiveUploads({ multiple: false }),
  asyncHandler(async (req, res) => {
    const [file] = req.uploads;
    if (!file) throw badRequest('Please choose a PDF to upload.', 'NO_FILE');
    assertPdfFiles([file]);

    const limits = limitsFor(req.user.plan);
    const count = db.prepare('SELECT COUNT(*) AS n FROM documents WHERE user_id = ?').get(req.user.id).n;
    if (count >= limits.maxDocuments) {
      throw new ApiError(403, 'DOCUMENT_LIMIT', 'You have reached the limit of ' + limits.maxDocuments + ' saved documents. Delete one to add another' + (req.user.plan === 'free' ? ', or upgrade to Pro for more.' : '.'));
    }

    // One extraction at a time per user. Only as much text as the biggest plan can use is stored.
    const release = acquireJobSlot(req.user.id, limits.concurrentJobs);
    let info;
    let extracted;
    try {
      extracted = await runJob('extractText', { inputs: [{ path: file.path, name: file.name }], options: { maxPages: 1000, maxChars: 400000 } });
      if (extracted.chars < 20) {
        throw new ApiError(422, 'NO_TEXT', 'No readable text was found in this PDF. It may be a scanned document made of images, which the AI cannot read yet.');
      }
      // Check the limit again inside the same transaction as the insert, so parallel uploads cannot exceed it.
      info = tx(() => {
        const now = db.prepare('SELECT COUNT(*) AS n FROM documents WHERE user_id = ?').get(req.user.id).n;
        if (now >= limits.maxDocuments) {
          throw new ApiError(403, 'DOCUMENT_LIMIT', 'You have reached the limit of ' + limits.maxDocuments + ' saved documents. Delete one to add another' + (req.user.plan === 'free' ? ', or upgrade to Pro for more.' : '.'));
        }
        return db
          .prepare('INSERT INTO documents (user_id, name, size, pages, char_count, page_texts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(req.user.id, file.name, file.size, extracted.pageCount, extracted.chars, JSON.stringify(extracted.pages), Date.now());
      });
    } finally {
      release();
    }
    logActivity(req.user.id, 'document_added', null);
    const doc = db.prepare('SELECT id, name, size, pages, char_count, created_at FROM documents WHERE id = ?').get(Number(info.lastInsertRowid));
    res.status(201).json({ ok: true, document: view(doc), truncated: extracted.truncated });
  }),
);

function ownedDocument(req) {
  const id = Number(req.params.id);
  const row = Number.isInteger(id) ? db.prepare('SELECT * FROM documents WHERE id = ? AND user_id = ?').get(id, req.user.id) : null;
  if (!row) throw notFound('Document not found.');
  return row;
}

documentsRouter.get('/:id', (req, res) => {
  const doc = ownedDocument(req);
  const pages = JSON.parse(doc.page_texts);
  res.json({ ok: true, document: view(doc), preview: (pages.find((p) => p) || '').slice(0, 1200) });
});

documentsRouter.delete('/:id', (req, res) => {
  const doc = ownedDocument(req);
  db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(doc.id, req.user.id);
  logActivity(req.user.id, 'document_deleted', null);
  res.json({ ok: true });
});
