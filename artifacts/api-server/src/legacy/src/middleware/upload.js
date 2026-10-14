import crypto from 'node:crypto';
import fs from 'node:fs';
import multer from 'multer';
import { config } from '../config.js';
import { limitsFor } from '../plans.js';
import { ApiError, badRequest } from '../lib/errors.js';
import { removeFile, safeFileName } from '../lib/util.js';

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.tmpDir),
  filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + '.upload'),
});

const cache = new Map();

// One multer instance per distinct set of limits, so each plan is cut off at its own size and count.
function instanceFor(maxBytes, maxFiles) {
  const key = maxBytes + ':' + maxFiles;
  if (!cache.has(key)) {
    cache.set(
      key,
      multer({
        storage,
        limits: { fileSize: maxBytes, files: maxFiles, fields: 40, fieldSize: 20 * 1024, parts: maxFiles + 60 },
      }),
    );
  }
  return cache.get(key);
}

function describeMulterError(err, limits, maxFiles) {
  if (err.code === 'LIMIT_FILE_SIZE') {
    const mb = Math.round(limits.maxFileBytes / (1024 * 1024));
    return new ApiError(413, 'FILE_TOO_LARGE', 'That file is too large. Your plan allows files up to ' + mb + ' MB.');
  }
  if (err.code === 'LIMIT_FILE_COUNT') return new ApiError(400, 'TOO_MANY_FILES', 'You can upload up to ' + maxFiles + ' files at once on your plan.', { max: maxFiles });
  if (err.code === 'LIMIT_UNEXPECTED_FILE') return badRequest('Unexpected file field in the upload.', 'BAD_UPLOAD');
  return badRequest('The upload could not be read. Please try again.', 'BAD_UPLOAD');
}

// Accepts `files` (or a single `file`) as multipart form data, using the signed-in user's plan limits.
// Temporary files are always removed when the response finishes.
export function receiveUploads({ multiple }) {
  return (req, res, next) => {
    const limits = limitsFor(req.user.plan);
    const maxFiles = multiple ? limits.maxFiles : 1;
    const upload = instanceFor(limits.maxFileBytes, maxFiles);
    // Both field names are accepted, so API clients cannot trip over single versus multiple.
    const handler = upload.fields([
      { name: 'files', maxCount: maxFiles },
      { name: 'file', maxCount: maxFiles },
    ]);

    const received = () => Object.values(req.files || {}).flat();
    res.on('close', () => {
      for (const f of received()) removeFile(f.path);
    });

    handler(req, res, (err) => {
      if (err) return next(err instanceof multer.MulterError ? describeMulterError(err, limits, maxFiles) : err);
      const list = received();
      if (!multiple && list.length > 1) return next(new ApiError(400, 'TOO_MANY_FILES', 'This tool accepts one file at a time.'));
      req.uploads = list.map((f) => ({
        path: f.path,
        name: safeFileName(f.originalname, 'file'),
        size: f.size,
        mimetype: f.mimetype,
      }));
      next();
    });
  };
}

const IMAGE_SIGNATURES = [
  { type: 'jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'png', test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { type: 'gif', test: (b) => b.toString('latin1', 0, 4) === 'GIF8' },
  { type: 'webp', test: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
  { type: 'tiff', test: (b) => (b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 0x2a) },
];

function readHead(file, length = 1024) {
  const fd = fs.openSync(file.path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

// File names and MIME types come from the client and cannot be trusted, so check the real content.
export function assertPdfFiles(files) {
  for (const f of files) {
    if (!readHead(f).includes('%PDF-')) {
      throw badRequest('"' + f.name + '" is not a valid PDF file.', 'NOT_A_PDF');
    }
  }
}

export function assertImageFiles(files) {
  for (const f of files) {
    const head = readHead(f, 16);
    if (!IMAGE_SIGNATURES.some((s) => s.test(head))) {
      throw badRequest('"' + f.name + '" is not a supported image. Use JPG, PNG, WebP, GIF or TIFF.', 'NOT_AN_IMAGE');
    }
  }
}
