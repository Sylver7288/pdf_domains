import express from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, notFound } from '../lib/errors.js';
import { db } from '../db.js';
import { operationView } from '../services/usage.js';
import { deleteOperationFile } from '../services/storage.js';

export const historyRouter = express.Router();
historyRouter.use(requireAuth);

const listQuery = z.object({
  kind: z.enum(['pdf', 'ai']).optional(),
  status: z.enum(['success', 'failed', 'pending']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

historyRouter.get('/', (req, res) => {
  const q = listQuery.parse(req.query);
  const where = ['user_id = ?'];
  const args = [req.user.id];
  if (q.kind) {
    where.push('kind = ?');
    args.push(q.kind);
  }
  if (q.status) {
    where.push('status = ?');
    args.push(q.status);
  }
  const clause = where.join(' AND ');
  const total = db.prepare('SELECT COUNT(*) AS n FROM operations WHERE ' + clause).get(...args).n;
  const rows = db
    .prepare('SELECT * FROM operations WHERE ' + clause + ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?')
    .all(...args, q.pageSize, (q.page - 1) * q.pageSize);
  res.json({ ok: true, items: rows.map(operationView), total, page: q.page, pageSize: q.pageSize });
});

// Privacy control: delete every stored output file, AI answer and chat message, while keeping the usage counters intact.
historyRouter.post(
  '/clear',
  asyncHandler(async (req, res) => {
    const rows = db.prepare('SELECT id FROM operations WHERE user_id = ? AND output_path IS NOT NULL').all(req.user.id);
    for (const r of rows) await deleteOperationFile(r.id);
    const info = db
      .prepare("UPDATE operations SET result = NULL, input_name = NULL, output_name = NULL, meta = NULL WHERE user_id = ? AND status != 'pending'")
      .run(req.user.id);
    db.prepare('DELETE FROM chat_messages WHERE user_id = ?').run(req.user.id);
    res.json({ ok: true, cleared: info.changes, filesDeleted: rows.length });
  }),
);

historyRouter.get('/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = Number.isInteger(id) ? db.prepare('SELECT * FROM operations WHERE id = ? AND user_id = ?').get(id, req.user.id) : null;
  if (!row) throw notFound('Activity not found.');
  res.json({ ok: true, operation: operationView(row), result: row.result });
});
