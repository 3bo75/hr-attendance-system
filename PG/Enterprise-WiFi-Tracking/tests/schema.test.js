'use strict';
const test = require('node:test');
const after = require('node:test').after;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3');

const prefix = `qr-schema-test-${process.pid}`;
const dbPath = path.join(os.tmpdir(), `${prefix}.db`);
const legacyPath = path.join(os.tmpdir(), `${prefix}-legacy.db`);
process.env.ADMIN_PASSWORD = 'test-password-long-enough';
process.env.DB_PATH = dbPath;
const { db } = require('../server');

const expectedTables = [
  'users',
  'sessions',
  'attendance',
  'enrollment_codes',
  'devices',
  'scan_events',
  'audit_log',
  'shifts',
  'device_sightings',
  'daily_presence',
  'hr_outbox'
].sort();

function listTables(database) {
  return database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map(row => row.name);
}

test('keeps the original tables and one simple sightings table', () => {
  assert.deepEqual(listTables(db), expectedTables);
  const columns = db.prepare('PRAGMA table_info(device_sightings)').all().map(column => column.name);
  assert.deepEqual(columns, ['mac', 'user_id', 'first_seen_at', 'last_seen_at', 'status']);
  const attendanceColumns = db.prepare('PRAGMA table_info(attendance)').all().map(column => column.name);
  assert.ok(attendanceColumns.includes('check_in'));
  assert.ok(!attendanceColumns.includes('first_seen_at'));
  assert.equal(db.pragma('user_version', { simple: true }), 6);
});

test('daily_presence keeps the daily sighting and check-in per device', () => {
  const columns = db.prepare('PRAGMA table_info(daily_presence)').all().map(column => column.name);
  assert.deepEqual(columns, ['date', 'mac', 'user_id', 'first_seen_at', 'last_seen_at', 'check_in_at']);
});

test('migrates an existing complex database to the simple schema', () => {
  const legacy = new Database(legacyPath);
  legacy.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      mac TEXT UNIQUE NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE device_sightings (
      mac TEXT PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      last_ip TEXT,
      last_network TEXT,
      status TEXT NOT NULL DEFAULT 'OFFLINE' CHECK (status IN ('ONLINE','OFFLINE'))
    );
    CREATE TABLE wifi_device_macs (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mac TEXT NOT NULL UNIQUE,
      label TEXT,
      created_at TEXT NOT NULL,
      first_seen_at TEXT,
      last_seen_at TEXT
    );
    CREATE TABLE wifi_connection_events (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mac TEXT NOT NULL,
      ip TEXT,
      connected_at TEXT NOT NULL,
      disconnected_at TEXT
    );
    CREATE TABLE wifi_presence (
      user_id INTEGER PRIMARY KEY REFERENCES users(id),
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      last_ip TEXT,
      status TEXT NOT NULL DEFAULT 'OFFLINE' CHECK (status IN ('ONLINE','OFFLINE'))
    );
  `);
  legacy.prepare('INSERT INTO users (name, mac) VALUES (?, ?)').run('Existing User', '02-11-22-33-44-01');
  legacy.prepare(`INSERT INTO device_sightings
    (mac, user_id, first_seen_at, last_seen_at, last_ip, last_network, status)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run('02-11-22-33-44-01', 1, '2026-11-26T08:00:00.000Z', '2026-11-26T08:05:00.000Z', '10.23.4.77', '10.23.4.0/24', 'ONLINE');
  legacy.prepare(`INSERT INTO wifi_device_macs
    (user_id, mac, label, created_at, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(1, '02-11-22-33-44-02', 'Secondary device', '2026-11-26T07:00:00.000Z', '2026-11-26T08:01:00.000Z', '2026-11-26T08:06:00.000Z');
  legacy.prepare(`INSERT INTO wifi_connection_events
    (user_id, mac, ip, connected_at, disconnected_at) VALUES (?, ?, ?, ?, NULL)`)
    .run(1, '02-11-22-33-44-02', '10.23.4.78', '2026-11-26T08:01:00.000Z');
  legacy.pragma('user_version = 3');
  legacy.close();

  const serverPath = path.resolve(__dirname, '..', 'server.js');
  execFileSync(process.execPath, ['-e', `const { db } = require(${JSON.stringify(serverPath)}); db.close();`], {
    env: { ...process.env, DB_PATH: legacyPath },
    encoding: 'utf8',
    timeout: 30000
  });

  const migrated = new Database(legacyPath, { readonly: true });
  try {
    assert.deepEqual(listTables(migrated), expectedTables);
    const columns = migrated.prepare('PRAGMA table_info(device_sightings)').all().map(column => column.name);
    assert.deepEqual(columns, ['mac', 'user_id', 'first_seen_at', 'last_seen_at', 'status']);
    const preserved = migrated.prepare('SELECT * FROM device_sightings WHERE mac = ?').get('02-11-22-33-44-01');
    assert.equal(preserved.first_seen_at, '2026-11-26T08:00:00.000Z');
    assert.equal(preserved.last_seen_at, '2026-11-26T08:05:00.000Z');
    assert.equal(preserved.status, 'ONLINE');
    const migratedSecondary = migrated.prepare('SELECT * FROM device_sightings WHERE mac = ?').get('02-11-22-33-44-02');
    assert.equal(migratedSecondary.user_id, 1);
    assert.equal(migratedSecondary.first_seen_at, '2026-11-26T08:01:00.000Z');
    assert.equal(migratedSecondary.status, 'ONLINE');
    assert.equal(migrated.pragma('user_version', { simple: true }), 6);
  } finally {
    migrated.close();
  }

  assert.ok(fs.readdirSync(os.tmpdir()).some(name => name.startsWith(`${path.basename(legacyPath)}.pre-migration-`)));
});

after(() => {
  try { db.close(); } catch (_) {}
  for (const file of fs.readdirSync(os.tmpdir())) {
    if (file.startsWith(prefix)) fs.rmSync(path.join(os.tmpdir(), file), { force: true });
  }
});
