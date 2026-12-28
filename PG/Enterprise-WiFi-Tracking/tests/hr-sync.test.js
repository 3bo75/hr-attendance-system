'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const Database = require('better-sqlite3');

process.env.ADMIN_PASSWORD = 'test-password-long-enough';
process.env.DB_PATH = path.join(os.tmpdir(), `qr-hrsync-test-${process.pid}.db`);
const { app, db: appDb } = require('../server');
const { createHrSync, localDateTime } = require('../hr-sync');

const silent = { log() {}, warn() {}, error() {} };

function freshDb() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, mac TEXT UNIQUE NOT NULL, employee_ref TEXT)');
  db.prepare("INSERT INTO users (id, name, mac, employee_ref) VALUES (1, 'Ali', 'AA', '7')").run();
  return db;
}

async function fakeHr(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      requests.push({ headers: req.headers, body: parsed, url: req.url });
      const { status, json } = handler(parsed, requests.length);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { requests, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

function sync(db, url, clockRef = { now: new Date('2026-12-07T13:24:10Z') }) {
  return createHrSync({ db, timeZone: 'Africa/Cairo', baseUrl: url, apiKey: 'secret', logger: silent, clock: () => clockRef.now });
}

test('formats the instant as Cairo wall-clock time without a zone suffix', () => {
  assert.equal(localDateTime(new Date('2026-12-07T13:24:10Z'), 'Africa/Cairo'), '2026-12-07T15:24:10');
  assert.equal(localDateTime(new Date('2026-12-07T22:30:00Z'), 'Africa/Cairo'), '2026-12-08T00:30:00');
});

test('sends the check-in to the HR backend with the API key and Machine ID, then marks it SENT', async () => {
  const hr = await fakeHr(() => ({ status: 201, json: { outcome: 'RECORDED' } }));
  try {
    const db = freshDb();
    const s = sync(db, hr.url);
    s.enqueue(1);
    s.enqueue(1); // same second: ignored
    const result = await s.flush();
    assert.equal(result.sent, 1);
    assert.equal(hr.requests.length, 1);
    assert.equal(hr.requests[0].url, '/api/integrations/qr/punch');
    assert.equal(hr.requests[0].headers['x-api-key'], 'secret');
    assert.deepEqual(hr.requests[0].body, { machineId: '7', timestamp: '2026-12-07T15:24:10', type: 'CHECK_IN' });
    assert.equal(s.status().sent, 1);
    assert.equal((await s.flush()).sent, 0);
    assert.equal(hr.requests.length, 1);
  } finally { await hr.close(); }
});

test('keeps the punch when the HR backend is unreachable and delivers it once it is back', async () => {
  const db = freshDb();
  const clockRef = { now: new Date('2026-12-07T13:24:10Z') };
  const down = await fakeHr(() => ({ status: 201, json: {} }));
  const deadUrl = down.url;
  await down.close();

  const s = sync(db, deadUrl, clockRef);
  s.enqueue(1);
  const failed = await s.flush();
  assert.equal(failed.retry, 1);
  assert.equal(s.status().pending, 1);
  assert.match(s.status().problems[0].last_error, /Cannot reach the HR backend/);

  // Backoff: nothing is attempted again before next_attempt_at.
  assert.deepEqual(await s.flush(), { sent: 0, rejected: 0, retry: 0 });

  const up = await fakeHr(() => ({ status: 201, json: { outcome: 'RECORDED' } }));
  try {
    const s2 = sync(db, up.url, { now: new Date('2026-12-07T13:30:00Z') });
    assert.equal((await s2.flush()).sent, 1);
    assert.equal(s2.status().pending, 0);
    assert.equal(up.requests[0].body.timestamp, '2026-12-07T15:24:10');
  } finally { await up.close(); }
});

test('parks punches the HR backend rejects and re-queues them on request', async () => {
  let answer = { status: 404, json: { message: 'No employee is linked to machine ID 7' } };
  const hr = await fakeHr(() => answer);
  try {
    const db = freshDb();
    const s = sync(db, hr.url);
    s.enqueue(1);
    assert.equal((await s.flush()).rejected, 1);
    assert.equal(s.status().rejected, 1);
    assert.match(s.status().problems[0].last_error, /No employee is linked/);
    assert.equal((await s.flush()).rejected, 0);
    assert.equal(hr.requests.length, 1);

    answer = { status: 200, json: { outcome: 'DUPLICATE' } };
    assert.equal(s.retryRejected(), 1);
    assert.equal((await s.flush()).sent, 1);
    assert.equal(s.status().rejected, 0);
  } finally { await hr.close(); }
});

test('a wrong API key is retried later, not discarded', async () => {
  const hr = await fakeHr(() => ({ status: 403, json: { message: 'You do not have permission to perform this action' } }));
  try {
    const db = freshDb();
    const s = sync(db, hr.url);
    s.enqueue(1);
    assert.equal((await s.flush()).retry, 1);
    assert.equal(s.status().pending, 1);
    assert.equal(s.status().rejected, 0);
  } finally { await hr.close(); }
});

test('waits for a Machine ID link and sends once the employee is linked', async () => {
  const hr = await fakeHr(() => ({ status: 201, json: { outcome: 'RECORDED' } }));
  try {
    const db = freshDb();
    db.prepare('UPDATE users SET employee_ref = NULL WHERE id = 1').run();
    const s = sync(db, hr.url);
    s.enqueue(1);
    assert.deepEqual(await s.flush(), { sent: 0, rejected: 0, retry: 0 });
    assert.equal(hr.requests.length, 0);
    assert.equal(s.status().waitingForLink, 1);
    db.prepare("UPDATE users SET employee_ref = '7' WHERE id = 1").run();
    assert.equal((await s.flush()).sent, 1);
    assert.equal(s.status().waitingForLink, 0);
  } finally { await hr.close(); }
});

test('does nothing and reports itself as off when QR_API_KEY is missing', async () => {
  const db = freshDb();
  const s = createHrSync({ db, timeZone: 'Africa/Cairo', baseUrl: 'http://localhost:8082', apiKey: '', logger: silent });
  s.enqueue(1);
  assert.deepEqual(await s.flush(), { skipped: 'not_configured' });
  assert.equal(s.status().configured, false);
  assert.equal(s.status().pending, 1);
});

test('manager endpoint links an HR Machine ID to an employee and requires authentication', async () => {
  appDb.prepare("INSERT INTO users (id, name, mac) VALUES (501, 'Link Test', '02-AA-BB-CC-DD-EE')").run();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const authorization = `Basic ${Buffer.from('admin:test-password-long-enough').toString('base64')}`;
    const post = (url, body, headers = {}) => fetch(`${base}${url}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
    });

    assert.equal((await post('/api/users/501/employee-ref', { employeeRef: '42' })).status, 401);
    assert.equal((await fetch(`${base}/api/hr-sync/status`)).status, 401);

    const ok = await post('/api/users/501/employee-ref', { employeeRef: ' 42 ' }, { authorization });
    assert.equal(ok.status, 200);
    assert.equal(appDb.prepare('SELECT employee_ref FROM users WHERE id = 501').get().employee_ref, '42');
    assert.equal((await post('/api/users/9999/employee-ref', { employeeRef: '1' }, { authorization })).status, 404);

    const users = await (await fetch(`${base}/api/users`, { headers: { authorization } })).json();
    assert.equal(users.users.find(user => user.id === 501).employee_ref, '42');
    const status = await (await fetch(`${base}/api/hr-sync/status`, { headers: { authorization } })).json();
    assert.equal(status.success, true);
    assert.equal(typeof status.pending, 'number');

    const codePage = await (await fetch(`${base}/admin-codes`, { headers: { authorization } })).text();
    assert.match(codePage, /id="employee-ref"[^>]*required/);
    assert.match(codePage, /\/api\/hr-sync\/status/);
  } finally {
    server.close();
  }
});

function presenceDb() {
  const db = freshDb();
  db.exec(`CREATE TABLE daily_presence (date TEXT NOT NULL, mac TEXT NOT NULL, user_id INTEGER, first_seen_at TEXT,
    last_seen_at TEXT, check_in_at TEXT, PRIMARY KEY (date, mac))`);
  db.prepare("INSERT INTO users (id, name, mac, employee_ref) VALUES (2, 'Sara', 'BB', '8'), (3, 'NoLink', 'CC', NULL)").run();
  return db;
}

test('sends each employee Wi-Fi first/last seen in Cairo time, merging their phones, and only resends changes', async () => {
  const hr = await fakeHr(() => ({ status: 200, json: { updated: 1, unknownDevices: 0 } }));
  try {
    const db = presenceDb();
    const put = db.prepare('INSERT OR REPLACE INTO daily_presence (date, mac, user_id, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)');
    put.run('2026-12-07', 'AA', 1, '2026-12-07T06:50:00.000Z', '2026-12-07T09:00:00.000Z');
    put.run('2026-12-07', 'AA2', 1, '2026-12-07T06:40:00.000Z', '2026-12-07T08:00:00.000Z'); // second phone, same employee
    put.run('2026-12-07', 'CC', 3, '2026-12-07T06:00:00.000Z', '2026-12-07T07:00:00.000Z'); // no HR Machine ID: skipped
    put.run('2026-12-06', 'BB', 2, '2026-12-06T06:00:00.000Z', '2026-12-06T07:00:00.000Z'); // yesterday: not sent
    const s = sync(db, hr.url);

    assert.equal((await s.flushPresence()).sent, 1);
    assert.equal(hr.requests[0].url, '/api/integrations/qr/presence');
    assert.equal(hr.requests[0].headers['x-api-key'], 'secret');
    assert.deepEqual(hr.requests[0].body.entries, [
      { machineId: '7', firstSeenAt: '2026-12-07T08:40:00', lastSeenAt: '2026-12-07T11:00:00' }
    ]);

    assert.equal((await s.flushPresence()).sent, 0);
    assert.equal(hr.requests.length, 1);

    put.run('2026-12-07', 'AA', 1, '2026-12-07T06:50:00.000Z', '2026-12-07T09:05:00.000Z'); // still on the Wi-Fi
    assert.equal((await s.flushPresence()).sent, 1);
    assert.equal(hr.requests[1].body.entries[0].lastSeenAt, '2026-12-07T11:05:00');
    assert.equal(s.status().presence.employeesTracked, 1);
    assert.ok(s.status().presence.lastPushAt);
  } finally { await hr.close(); }
});

test('Wi-Fi presence that could not be delivered is retried, not marked as sent', async () => {
  let answer = { status: 500, json: { message: 'boom' } };
  const hr = await fakeHr(() => answer);
  try {
    const db = presenceDb();
    db.prepare("INSERT INTO daily_presence (date, mac, user_id, first_seen_at, last_seen_at) VALUES ('2026-12-07', 'AA', 1, '2026-12-07T06:50:00.000Z', '2026-12-07T07:00:00.000Z')").run();
    const s = sync(db, hr.url);
    const failed = await s.flushPresence();
    assert.equal(failed.sent, 0);
    assert.match(s.status().presence.error, /HTTP 500/);

    answer = { status: 200, json: { updated: 1, unknownDevices: 0 } };
    assert.equal((await s.flushPresence()).sent, 1);
    assert.equal(s.status().presence.error, null);
  } finally { await hr.close(); }
});
