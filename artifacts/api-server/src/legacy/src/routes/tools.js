import fs from 'node:fs/promises';
import express from 'express';
import { z } from 'zod';
import { requireAuth, requireVerified, blockDuringMaintenance } from '../middleware/auth.js';
import { toolLimiter } from '../middleware/security.js';
import { receiveUploads, assertPdfFiles, assertImageFiles } from '../middleware/upload.js';
import { ApiError, asyncHandler, badRequest } from '../lib/errors.js';
import { DAY, removeFile, safeFileName } from '../lib/util.js';
import { limitsFor } from '../plans.js';
import { getSettings } from '../settings.js';
import { db } from '../db.js';
import { reserve, complete, fail, getUsage, operationView } from '../services/usage.js';
import { outputPathFor, storedBytes } from '../services/storage.js';
import { acquireJobSlot } from '../services/gate.js';
import { runJob } from '../services/pdf/jobPool.js';
import { parsePageSpec } from '../services/pdf/ops/common.js';

export const toolsRouter = express.Router();
toolsRouter.use(requireAuth, requireVerified, blockDuringMaintenance, toolLimiter);

// Multipart form fields always arrive as strings, so booleans need an explicit parser.
const bool = (fallback) =>
  z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0', 'on', 'off'])])
    .optional()
    .transform((v) => (v === undefined ? fallback : v === true || v === 'true' || v === '1' || v === 'on'));

const pagesField = z.string().trim().max(300).optional();

const proRequired = (message) => new ApiError(403, 'PRO_REQUIRED', message);

const checkPages = (spec) => {
  if (spec && spec !== 'all') parsePageSpec(spec, Infinity);
};

const TOOLS = {
  merge: {
    kind: 'pdf', multiple: true, minFiles: 2, op: 'merge',
    schema: z.object({}),
    prepare: () => ({}),
  },
  split: {
    kind: 'pdf', multiple: false, op: 'split',
    schema: z.object({
      mode: z.enum(['ranges', 'every', 'extract', 'remove']),
      pages: pagesField,
      every: z.coerce.number().int().min(1).max(5000).optional(),
    }),
    prepare: (f) => {
      if (f.mode === 'every') {
        if (!f.every) throw badRequest('Enter how many pages each file should contain.', 'BAD_OPTIONS');
      } else {
        checkPages(f.pages || '');
        if (!f.pages) throw badRequest('Enter the pages you want, for example 1-3, 5, 8-10.', 'BAD_OPTIONS');
      }
      return { mode: f.mode, pages: f.pages, every: f.every };
    },
  },
  compress: {
    kind: 'pdf', multiple: false, op: 'compress',
    schema: z.object({ level: z.enum(['low', 'medium', 'high']).default('medium') }),
    prepare: (f, limits) => {
      if (!limits.compressLevels.includes(f.level)) throw proRequired('Maximum compression is a Pro feature. Choose a lighter level or upgrade.');
      return { level: f.level };
    },
  },
  protect: {
    kind: 'pdf', multiple: false, op: 'protect',
    schema: z.object({
      userPassword: z.string().min(4, 'The password must be at least 4 characters.').max(64, 'The password can be at most 64 characters.'),
      ownerPassword: z.string().max(64).optional(),
      allowPrint: bool(true),
      allowCopy: bool(true),
      allowModify: bool(true),
    }),
    prepare: (f, limits) => {
      const restricted = !f.allowPrint || !f.allowCopy || !f.allowModify || Boolean(f.ownerPassword);
      if (restricted && !limits.protectPermissions) {
        throw proRequired('Owner passwords and permission controls are Pro features. You can still protect the file with an open password.');
      }
      if (f.ownerPassword && f.ownerPassword === f.userPassword) {
        throw badRequest('The owner password must be different from the open password.', 'BAD_OPTIONS');
      }
      return {
        userPassword: f.userPassword,
        ownerPassword: f.ownerPassword || undefined,
        permissions: { print: f.allowPrint, copy: f.allowCopy, modify: f.allowModify },
      };
    },
    // Never store passwords: only these fields are written to the history row.
    describe: (o) => ({ ownerPassword: Boolean(o.ownerPassword) }),
  },
  watermark: {
    kind: 'pdf', multiple: false, op: 'watermark',
    schema: z.object({
      text: z.string().trim().min(1, 'Enter the watermark text.').max(60, 'Watermark text can be at most 60 characters.'),
      fontSize: z.coerce.number().int().min(8).max(200).default(64),
      opacity: z.coerce.number().min(0.05).max(1).default(0.3),
      rotation: z.coerce.number().min(-90).max(90).default(45),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Choose a valid colour.').default('#808080'),
      position: z.enum(['center', 'top', 'bottom', 'tiled']).default('center'),
      pages: pagesField,
    }),
    prepare: (f, limits) => {
      if (f.position === 'tiled' && !limits.tiledWatermark) throw proRequired('The tiled watermark is a Pro feature.');
      checkPages(f.pages);
      return { ...f, pages: f.pages || 'all' };
    },
    describe: (o) => ({ text: o.text, position: o.position }),
  },
  'image-to-pdf': {
    kind: 'image', multiple: true, minFiles: 1, op: 'imageToPdf',
    schema: z.object({
      pageSize: z.enum(['A4', 'Letter', 'fit']).default('A4'),
      orientation: z.enum(['auto', 'portrait', 'landscape']).default('auto'),
      margin: z.enum(['none', 'small', 'large']).default('small'),
    }),
    prepare: (f) => f,
  },
  'pdf-to-image': {
    kind: 'pdf', multiple: false, op: 'pdfToImage',
    schema: z.object({
      format: z.enum(['png', 'jpg']).default('png'),
      dpi: z.coerce.number().int().min(36).max(300).default(150),
      pages: pagesField,
    }),
    prepare: (f, limits) => {
      if (f.dpi > limits.maxImageDpi) throw proRequired('Resolutions above ' + limits.maxImageDpi + ' DPI are a Pro feature.');
      checkPages(f.pages);
      return { format: f.format, dpi: f.dpi, pages: f.pages || 'all', maxDpi: limits.maxImageDpi, maxPages: limits.maxImagePages };
    },
  },
  rotate: {
    kind: 'pdf', multiple: false, op: 'rotate',
    schema: z.object({
      rotation: z.coerce.number().refine((n) => [90, 180, 270].includes(n), 'Rotation must be 90, 180, or 270 degrees.').default(90),
      scope: z.enum(['all', 'odd', 'even', 'custom']).default('all'),
      pages: pagesField,
    }),
    prepare: (f) => {
      if (f.scope === 'custom') {
        checkPages(f.pages || '');
        if (!f.pages) throw badRequest('Enter the pages you want to rotate, for example 1-3, 5, 8-10.', 'BAD_OPTIONS');
      }
      return { rotation: f.rotation, scope: f.scope, pages: f.pages };
    },
  },
};

function describeInputs(files) {
  if (files.length === 1) return files[0].name;
  return files[0].name + ' + ' + (files.length - 1) + ' more';
}

for (const [name, tool] of Object.entries(TOOLS)) {
  toolsRouter.post(
    '/' + name,
    receiveUploads({ multiple: tool.multiple }),
    asyncHandler(async (req, res) => {
      const files = req.uploads;
      if (!files.length) throw badRequest('Please choose a file to upload.', 'NO_FILE');
      if (files.length < (tool.minFiles || 1)) throw badRequest('Select at least ' + tool.minFiles + ' files for this tool.', 'NOT_ENOUGH_FILES');
      (tool.kind === 'image' ? assertImageFiles : assertPdfFiles)(files);

      const limits = limitsFor(req.user.plan);
      const fields = tool.schema.parse(req.body || {});
      const options = tool.prepare(fields, limits);

      const totalInput = files.reduce((sum, f) => sum + f.size, 0);
      if (totalInput > limits.maxTotalInputBytes) {
        throw new ApiError(413, 'INPUT_TOO_LARGE', 'These files add up to ' + Math.round(totalInput / 1048576) + ' MB. The limit for one job is ' + Math.round(limits.maxTotalInputBytes / 1048576) + ' MB in total.');
      }
      const stored = storedBytes(req.user.id);
      if (stored >= limits.storageQuotaBytes) {
        throw new ApiError(413, 'STORAGE_FULL', 'Your stored results use ' + Math.round(stored / 1048576) + ' MB of your ' + Math.round(limits.storageQuotaBytes / 1048576) + ' MB. Delete some files from History to make room.');
      }

      const release = acquireJobSlot(req.user.id, limits.concurrentJobs);
      try {
        const opId = reserve(req.user.id, 'pdf', name, {
          inputName: describeInputs(files),
          inputBytes: totalInput,
          meta: { files: files.length, ...(tool.describe ? tool.describe(options) : options) },
        });
        const out = outputPathFor(req.user.id, opId);

        try {
          const result = await runJob(tool.op, {
            inputs: files.map((f) => ({ path: f.path, name: f.name })),
            outPath: out.abs,
            options: { ...options, maxOutputBytes: limits.maxOutputBytes, maxImagePixels: limits.maxImagePixels },
          });
          const stat = await fs.stat(out.abs);
          const prev = db.prepare('SELECT meta FROM operations WHERE id = ?').get(opId);
          let merged = result.meta || {};
          try {
            merged = { ...JSON.parse(prev.meta || '{}'), ...merged };
          } catch {
            /* keep result meta only */
          }
          complete(opId, {
            outputName: safeFileName(result.filename, 'result'),
            outputPath: out.rel,
            outputBytes: stat.size,
            outputMime: result.mime,
            meta: merged,
            counted: result.counted !== false,
            expiresAt: Date.now() + getSettings().retentionDays * DAY,
          });
        } catch (err) {
          // A timeout or crash means real work was done, so it stays on the user's quota.
          fail(opId, err?.message, { charge: err?.code === 'TIMEOUT' || err?.code === 'PDF_FAILED' });
          await removeFile(out.abs);
          throw err;
        }

        const row = db.prepare('SELECT * FROM operations WHERE id = ?').get(opId);
        res.status(201).json({ ok: true, operation: operationView(row), usage: getUsage(req.user) });
      } finally {
        release();
      }
    }),
  );
}
