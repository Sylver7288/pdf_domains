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

test('old draft domains gain verification fields without ownership claims or losing SQLite data', async () => {
  const detail = await createGroup(user(), {
    name: 'Draft domain', slug: 'old-draft', strategy: 'priority', entryDomain: 'go.example.com', monitoringCountries: ['IN'],
    targets: [
      { url: 'https://target-0.example.test/', label: 'Primary', priority: 1 },
      { url: 'https://target-1.example.test/', label: 'Backup', priority: 2 },
    ],
  });
  db.exec('DROP INDEX idx_rotation_verified_host');
  for (const column of ['entry_domain_token', 'entry_domain_expires_at', 'entry_domain_verified_at']) {
    db.exec(`ALTER TABLE rotation_groups DROP COLUMN ${column}`);
  }
  const rows = db.prepare('SELECT * FROM rotation_groups ORDER BY id').all();
  const verify = `
    import assert from 'node:assert/strict';
    import { db } from './src/legacy/src/db.js';
    const rows = db.prepare('SELECT * FROM rotation_groups ORDER BY id').all();
    assert.ok(rows.every((row) => row.entry_domain_token === null && row.entry_domain_expires_at === null && row.entry_domain_verified_at === null));
    assert.deepEqual(rows.map(({entry_domain_token, entry_domain_expires_at, entry_domain_verified_at, ...row}) => row), ${JSON.stringify(rows)});
    assert.equal(db.prepare('SELECT entry_domain FROM rotation_groups WHERE id = ?').get(${detail.group.id}).entry_domain, 'go.example.com');
    db.close();
  `;
  for (let i = 0; i < 2; i++) {
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', verify], {
      cwd: new URL('..', import.meta.url), timeout: 10000,
    });
  }
});
