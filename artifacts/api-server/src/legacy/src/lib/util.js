import fs from 'node:fs';
import path from 'node:path';

export const now = () => Date.now();
export const MB = 1024 * 1024;
export const DAY = 24 * 60 * 60 * 1000;

export function startOfUtcDay(ts = Date.now()) {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** Strip any path, control characters and odd symbols from a user-supplied file name. */
export function safeFileName(name, fallback = 'file') {
  // Normalise first: full-width characters such as U+FF0F become real slashes only after NFKC.
  let base = String(name ?? '').normalize('NFKC').replace(/\x5c/g, '/').split('/').pop() || '';
  base = base.replace(/[\u0000-\u001f\u007f<>:"|?*/]/g, '').replace(/\s+/g, ' ').trim();
  base = base.replace(/^\.+/, '');
  if (!base) base = fallback;
  if (base.length > 120) {
    const ext = path.extname(base).slice(0, 10);
    base = base.slice(0, 120 - ext.length) + ext;
  }
  return base;
}

export const stripExt = (name) => name.replace(/\.[^.]+$/, '');

export async function removeFile(p) {
  if (!p) return;
  try {
    await fs.promises.unlink(p);
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[cleanup] could not remove', p, e.message);
  }
}

export async function removeDir(p) {
  try {
    await fs.promises.rm(p, { recursive: true, force: true });
  } catch (e) {
    console.warn('[cleanup] could not remove dir', p, e.message);
  }
}

export function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

/** Escape a string for use in a Content-Disposition filename parameter. */
export function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\x5c]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
