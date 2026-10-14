import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createGroup, db, startApi, stopApi, user } from './helpers/failover.js';

before(startApi);
after(stopApi);

test('existing SQLite targets gain destination revisions without losing data, and startup is idempotent', async () => {
  const detail = await createGroup(user());
  // Reproduce the prior schema after its original rows and history are present.
  db.exec('ALTER TABLE rotation_targets DROP COLUMN destination_version');
  const targets = db.prepare('SELECT * FROM rotation_targets ORDER BY id').all();
  const checks = db.prepare('SELECT * FROM rotation_checks ORDER BY id').all();
  const verify = `
    import assert from 'node:assert/strict';
    import { db } from './src/legacy/src/db.js';
    const rows = db.prepare('SELECT * FROM rotation_targets ORDER BY id').all();
    assert.ok(rows.every((row) => row.destination_version === 0));
    assert.deepEqual(rows.map(({ destination_version, ...row }) => row), ${JSON.stringify(targets)});
    assert.deepEqual(db.prepare('SELECT * FROM rotation_checks ORDER BY id').all(), ${JSON.stringify(checks)});
    assert.equal(db.prepare('SELECT active_target_id FROM rotation_groups WHERE id = ?').get(${detail.group.id}).active_target_id, ${detail.group.activeTargetId});
    db.close();
  `;
  for (let i = 0; i < 2; i++) {
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', verify], {
      cwd: new URL('..', import.meta.url),
      timeout: 10000,
    });
  }
  assert.ok(db.prepare('PRAGMA table_info(rotation_targets)').all().some((column) => column.name === 'destination_version'));
});
