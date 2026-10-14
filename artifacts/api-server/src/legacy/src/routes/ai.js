import express from 'express';
import { z } from 'zod';
import { requireAuth, requireVerified, blockDuringMaintenance } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/security.js';
import { asyncHandler, notFound } from '../lib/errors.js';
import { limitsFor } from '../plans.js';
import { db } from '../db.js';
import { reserve, complete, fail, getUsage } from '../services/usage.js';
import { aiConfigured } from '../config.js';
import { ApiError } from '../lib/errors.js';
import * as ai from '../services/ai.js';

export const aiRouter = express.Router();
aiRouter.use(requireAuth, requireVerified);

const documentId = z.coerce.number().int().positive('Choose a document first.');

function ownedDocument(userId, id) {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND user_id = ?').get(id, userId);
  if (!doc) throw notFound('Document not found. Upload it again from the AI page.');
  return doc;
}

// Shared flow for every AI feature: check ownership, reserve one query, call Gemini, record the result.
// A failed call releases the reserved query so users are never charged for errors.
async function runAi(req, res, { tool, documentId: id, meta, run }) {
  if (!aiConfigured()) throw new ApiError(503, 'AI_NOT_CONFIGURED', 'AI features are not set up on this server yet. Please contact the administrator.');
  const doc = ownedDocument(req.user.id, id);
  const limits = limitsFor(req.user.plan);
  const pages = JSON.parse(doc.page_texts);
  const context = ai.buildDocumentBlock(doc, pages, limits.aiMaxChars);

  const opId = reserve(req.user.id, 'ai', tool, { inputName: doc.name, inputBytes: doc.size, meta: { documentId: doc.id, ...meta } });
  let outcome;
  try {
    outcome = await run(context, doc);
    complete(opId, { result: outcome.stored, meta: { documentId: doc.id, ...meta, model: outcome.model, truncated: context.truncated } });
  } catch (err) {
    fail(opId, err?.message);
    throw err;
  }
  res.json({
    ok: true,
    tool,
    operationId: opId,
    ...outcome.payload,
    truncated: context.truncated,
    includedPages: context.includedPages,
    totalPages: context.totalPages,
    usage: getUsage(req.user),
  });
}

aiRouter.use(blockDuringMaintenance, aiLimiter);

aiRouter.post(
  '/summarize',
  asyncHandler(async (req, res) => {
    const body = z.object({ documentId, length: z.enum(['short', 'medium', 'detailed']).default('medium') }).parse(req.body);
    await runAi(req, res, {
      tool: 'summarize',
      documentId: body.documentId,
      meta: { length: body.length },
      run: async (ctx) => {
        const out = await ai.summarize({ block: ctx.block, length: body.length });
        return { stored: out.text, model: out.model, payload: { result: out.text } };
      },
    });
  }),
);

aiRouter.post(
  '/key-points',
  asyncHandler(async (req, res) => {
    const body = z.object({ documentId, count: z.coerce.number().int().min(3).max(25).default(8) }).parse(req.body);
    await runAi(req, res, {
      tool: 'key-points',
      documentId: body.documentId,
      meta: { count: body.count },
      run: async (ctx) => {
        const out = await ai.keyPoints({ block: ctx.block, count: body.count, totalPages: ctx.totalPages });
        const markdown = out.points.length
          ? out.points.map((p) => '- ' + p.point + (p.page ? ' (p. ' + p.page + ')' : '')).join('\n')
          : out.text || '';
        return { stored: markdown, model: out.model, payload: { points: out.points, result: markdown } };
      },
    });
  }),
);

aiRouter.post(
  '/qa',
  asyncHandler(async (req, res) => {
    const body = z.object({ documentId, question: z.string().trim().min(3, 'Please type a question.').max(2000, 'Questions can be at most 2000 characters.') }).parse(req.body);
    await runAi(req, res, {
      tool: 'qa',
      documentId: body.documentId,
      meta: { question: body.question.slice(0, 300) },
      run: async (ctx) => {
        const out = await ai.answerQuestion({ block: ctx.block, question: body.question });
        return { stored: out.text, model: out.model, payload: { question: body.question, result: out.text } };
      },
    });
  }),
);

aiRouter.post(
  '/chat',
  asyncHandler(async (req, res) => {
    const body = z.object({ documentId, message: z.string().trim().min(1, 'Type a message first.').max(4000, 'Messages can be at most 4000 characters.') }).parse(req.body);
    await runAi(req, res, {
      tool: 'chat',
      documentId: body.documentId,
      meta: { message: body.message.slice(0, 300) },
      run: async (ctx, doc) => {
        const history = db
          .prepare('SELECT role, content FROM chat_messages WHERE document_id = ? AND user_id = ? ORDER BY id DESC LIMIT 10')
          .all(doc.id, req.user.id)
          .reverse()
          .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));
        const out = await ai.chat({ block: ctx.block, history, message: body.message });
        const insert = db.prepare('INSERT INTO chat_messages (user_id, document_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)');
        db.transaction(() => {
          insert.run(req.user.id, doc.id, 'user', body.message, Date.now());
          insert.run(req.user.id, doc.id, 'model', out.text, Date.now() + 1);
        })();
        return { stored: out.text, model: out.model, payload: { result: out.text } };
      },
    });
  }),
);

aiRouter.get('/chat/:documentId', (req, res) => {
  const doc = ownedDocument(req.user.id, Number(req.params.documentId));
  const messages = db
    .prepare('SELECT id, role, content, created_at FROM chat_messages WHERE document_id = ? AND user_id = ? ORDER BY id ASC LIMIT 200')
    .all(doc.id, req.user.id)
    .map((m) => ({ id: m.id, role: m.role, content: m.content, createdAt: m.created_at }));
  res.json({ ok: true, messages });
});

aiRouter.delete('/chat/:documentId', (req, res) => {
  const doc = ownedDocument(req.user.id, Number(req.params.documentId));
  db.prepare('DELETE FROM chat_messages WHERE document_id = ? AND user_id = ?').run(doc.id, req.user.id);
  res.json({ ok: true });
});
