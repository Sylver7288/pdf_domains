import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { db } from '../db.js';
import { ensureDir, removeDir, removeFile } from '../lib/util.js';
import { purgeExpiredTokens } from './emailTokens.js';

// Output files live at data/outputs/<userId>/<operationId>. The database stores the path relative
// to the data directory, and every read goes through resolveStored() so it cannot escape it.
export function outputPathFor(userId, opId) {
  const rel = path.join('outputs', String(userId), String(opId));
  ensureDir(path.join(config.dataDir, 'outputs', String(userId)));
  return { rel, abs: path.join(config.dataDir, rel) };
}

export function resolveStored(rel) {
  if (!rel) return null;
  const abs = path.resolve(config.dataDir, rel);
  const root = path.resolve(config.outputDir) + path.sep;
  return abs.startsWith(root) ? abs : null;
}

// Total size of the result files a user currently has stored.
export function storedBytes(userId) {
  return db.prepare('SELECT COALESCE(SUM(output_bytes), 0) AS n FROM operations WHERE user_id = ? AND output_path IS NOT NULL').get(userId).n;
}

export async function deleteUserFiles(userId) {
  await removeDir(path.join(config.outputDir, String(userId)));
}

// Remove one operation's output file and forget its path.
export async function deleteOperationFile(opId) {
  const row = db.prepare('SELECT output_path FROM operations WHERE id = ?').get(opId);
  const abs = resolveStored(row?.output_path);
  if (abs) await removeFile(abs);
  db.prepare('UPDATE operations SET output_path = NULL WHERE id = ?').run(opId);
}

// Deletes expired outputs and stale temporary uploads. Safe to run repeatedly.
export async function cleanupExpired() {
  const rows = db
    .prepare('SELECT id, output_path FROM operations WHERE output_path IS NOT NULL AND expires_at IS NOT NULL AND expires_at < ?')
    .all(Date.now());
  for (const row of rows) {
    const abs = resolveStored(row.output_path);
    if (abs) await removeFile(abs);
    db.prepare('UPDATE operations SET output_path = NULL WHERE id = ?').run(row.id);
  }

  db.prepare('DELETE FROM revoked_tokens WHERE expires_at < ?').run(Date.now());
  purgeExpiredTokens();

  let tmpRemoved = 0;
  try {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const name of await fs.readdir(config.tmpDir)) {
      const p = path.join(config.tmpDir, name);
      const st = await fs.stat(p).catch(() => null);
      if (st && st.isFile() && st.mtimeMs < cutoff) {
        await removeFile(p);
        tmpRemoved++;
      }
    }
  } catch {
    // tmp dir may not exist yet
  }
  return { expiredOutputs: rows.length, tmpRemoved };
}
