'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const crypto = require('node:crypto');
process.env.ADMIN_PASSWORD = 'test-password-long-enough';
process.env.DB_PATH = path.join(os.tmpdir(), `qr-attendance-test-${process.pid}.db`);
const { app, db, normalizeMac, normalizeIp, isIpInCidr, parseArpOutput, recordNetworkSnapshot, getMacFromIP } = require('../server');

test('normalizes MAC addresses in common Windows formats', () => {
  assert.equal(normalizeMac('ee-ad-45-2e-2c-a3'), 'EE-AD-45-2E-2C-A3');
  assert.equal(normalizeMac('ee:ad:45:2e:2c:a3'), 'EE-AD-45-2E-2C-A3');
  assert.equal(normalizeMac('not-a-mac'), null);
});

test('validates IPv4 octets rather than only matching a pattern', () => {
  assert.equal(normalizeIp('192.168.137.45'), '192.168.137.45');
  assert.equal(normalizeIp('999.999.1.1'), null);
  assert.equal(normalizeIp('192.168.137.4x'), null);
});

test('parses ARP rows without depending on localized dynamic/static words', () => {
  const rows = parseArpOutput('Interface: 192.168.137.1 --- 0x12\n  192.168.137.45    ee-ad-45-2e-2c-a3     dynamic\n  192.168.137.46    ee:ad:45:2e:2c:a4     statique');
  assert.deepEqual(rows, [
    { ip: '192.168.137.45', mac: 'EE-AD-45-2E-2C-A3' },
    { ip: '192.168.137.46', mac: 'EE-AD-45-2E-2C-A4' }
  ]);
});

test('matches arbitrary IPv4 networks and CIDR boundaries', () => {
  assert.equal(isIpInCidr('10.23.4.77', '10.23.4.0/24'), true);
  assert.equal(isIpInCidr('10.23.5.2', '10.23.4.0/24'), false);
  assert.equal(isIpInCidr('10.23.4.127', '10.23.4.0/25'), true);
  assert.equal(isIpInCidr('10.23.4.128', '10.23.4.0/25'), false);
});

test('records first and last sighting before attendance on a normal network', async () => {
  const mac = '02-11-22-33-44-55';
  const unassignedMac = '02-AA-BB-CC-DD-EE';
  const user = db.prepare('INSERT INTO users (name, mac) VALUES (?, ?)').run('Network Test User', mac);
  const userId = Number(user.lastInsertRowid);
  const network = {
    interfaceIndex: 12,
    interfaceName: 'Wi-Fi',
    localIp: '10.23.4.12',
    prefixLength: 24,
    cidr: '10.23.4.0/24',
    gateway: '10.23.4.1',
    networkKey: '10.23.4.0/24|10.23.4.1'
  };
  const firstSeen = '2026-11-26T08:00:00.000Z';
  const lastSeen = '2026-11-26T08:05:00.000Z';
  const disconnectedAt = '2026-11-26T08:10:00.000Z';

  recordNetworkSnapshot([
    { mac, ip: '10.23.4.77' },
    { mac: unassignedMac, ip: '10.23.4.78' }
  ], network, firstSeen, 'subnet_sweep');

  const firstRow = db.prepare('SELECT * FROM device_sightings WHERE mac = ?').get(mac);
  assert.equal(firstRow.user_id, userId);
  assert.equal(firstRow.first_seen_at, firstSeen);
  assert.equal(firstRow.last_seen_at, firstSeen);
  assert.equal(firstRow.status, 'ONLINE');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM attendance WHERE user_id = ?').get(userId).count, 0);
  const unassignedRow = db.prepare('SELECT * FROM device_sightings WHERE mac = ?').get(unassignedMac);
  assert.equal(unassignedRow.user_id, null);
  assert.equal(unassignedRow.first_seen_at, firstSeen);
  assert.equal(unassignedRow.status, 'ONLINE');

  const resolved = await getMacFromIP('10.23.4.77');
  assert.equal(resolved.mac, mac);
  assert.equal(resolved.evidence, 'arp_neighbor_scan');

  recordNetworkSnapshot([{ mac, ip: '10.23.4.79' }], network, lastSeen, 'subnet_sweep');
  const secondRow = db.prepare('SELECT * FROM device_sightings WHERE mac = ?').get(mac);
  assert.equal(secondRow.first_seen_at, firstSeen);
  assert.equal(secondRow.last_seen_at, lastSeen);
  assert.equal(db.prepare('SELECT status FROM device_sightings WHERE mac = ?').get(unassignedMac).status, 'OFFLINE');

  recordNetworkSnapshot([], network, disconnectedAt, 'subnet_sweep');
  const offlineRow = db.prepare('SELECT * FROM device_sightings WHERE mac = ?').get(mac);
  assert.equal(offlineRow.status, 'OFFLINE');
  // last_seen_at means the last time the device was actually seen, not when its absence was noticed.
  assert.equal(offlineRow.last_seen_at, lastSeen);
});

test('daily_presence keeps first/last seen per day and a separate check-in time', () => {
  const mac = '02-DD-00-00-00-01';
  const userId = Number(db.prepare('INSERT INTO users (name, mac) VALUES (?, ?)').run('Daily Test User', mac).lastInsertRowid);
  const network = { interfaceIndex: 1, interfaceName: 'Wi-Fi', localIp: '10.9.9.2', prefixLength: 24, cidr: '10.9.9.0/24', gateway: '10.9.9.1', networkKey: '10.9.9.0/24|10.9.9.1' };
  const day1a = '2026-11-20T07:00:00.000Z';
  const day1b = '2026-11-20T09:30:00.000Z';
  const day2 = '2026-11-21T07:15:00.000Z';

  recordNetworkSnapshot([{ mac, ip: '10.9.9.50' }], network, day1a, 'subnet_sweep');
  recordNetworkSnapshot([{ mac, ip: '10.9.9.50' }], network, day1b, 'subnet_sweep');
  let row = db.prepare('SELECT * FROM daily_presence WHERE date = ? AND mac = ?').get('2026-11-20', mac);
  assert.equal(row.user_id, userId);
  assert.equal(row.first_seen_at, day1a);
  assert.equal(row.last_seen_at, day1b);
  assert.equal(row.check_in_at, null);

  // Check-in is recorded separately and never overwrites the sighting times.
  const checkIn = db.prepare(`INSERT INTO daily_presence (date, mac, user_id, check_in_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(date, mac) DO UPDATE SET check_in_at=COALESCE(daily_presence.check_in_at, excluded.check_in_at)`);
  checkIn.run('2026-11-20', mac, userId, '2026-11-20T08:00:00.000Z');
  checkIn.run('2026-11-20', mac, userId, '2026-11-20T08:45:00.000Z');
  row = db.prepare('SELECT * FROM daily_presence WHERE date = ? AND mac = ?').get('2026-11-20', mac);
  assert.equal(row.first_seen_at, day1a);
  assert.equal(row.check_in_at, '2026-11-20T08:00:00.000Z');

  // A new day gets its own row; the previous day is untouched.
  recordNetworkSnapshot([{ mac, ip: '10.9.9.50' }], network, day2, 'subnet_sweep');
  const next = db.prepare('SELECT * FROM daily_presence WHERE date = ? AND mac = ?').get('2026-11-21', mac);
  assert.equal(next.first_seen_at, day2);
  assert.equal(next.check_in_at, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM daily_presence WHERE mac = ?').get(mac).c, 2);
});

test('device only goes OFFLINE after the grace period and the gateway is never recorded', () => {
  const mac = '02-EE-00-00-00-01';
  const gatewayMac = '02-EE-00-00-00-FF';
  const network = { interfaceIndex: 1, interfaceName: 'Wi-Fi', localIp: '10.8.8.2', prefixLength: 24, cidr: '10.8.8.0/24', gateway: '10.8.8.1', networkKey: '10.8.8.0/24|10.8.8.1' };
  const t0 = '2026-11-22T08:00:00.000Z';
  const t1 = '2026-11-22T08:01:00.000Z'; // absent 60s  -> still ONLINE
  const t2 = '2026-11-22T08:03:30.000Z'; // absent 210s -> OFFLINE
  const t3 = '2026-11-22T08:04:00.000Z'; // back

  recordNetworkSnapshot([{ mac, ip: '10.8.8.20' }, { mac: gatewayMac, ip: '10.8.8.1' }], network, t0, 'subnet_sweep');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM device_sightings WHERE mac = ?').get(gatewayMac).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM daily_presence WHERE mac = ?').get(gatewayMac).c, 0);

  recordNetworkSnapshot([{ mac: gatewayMac, ip: '10.8.8.1' }], network, t1, 'subnet_sweep');
  let row = db.prepare('SELECT * FROM device_sightings WHERE mac = ?').get(mac);
  assert.equal(row.status, 'ONLINE');
  assert.equal(row.last_seen_at, t0);

  recordNetworkSnapshot([{ mac: gatewayMac, ip: '10.8.8.1' }], network, t2, 'subnet_sweep');
  row = db.prepare('SELECT * FROM device_sightings WHERE mac = ?').get(mac);
  assert.equal(row.status, 'OFFLINE');
  assert.equal(row.last_seen_at, t0);

  recordNetworkSnapshot([{ mac, ip: '10.8.8.20' }], network, t3, 'subnet_sweep');
  row = db.prepare('SELECT * FROM device_sightings WHERE mac = ?').get(mac);
  assert.equal(row.status, 'ONLINE');
  const daily = db.prepare('SELECT * FROM daily_presence WHERE date = ? AND mac = ?').get('2026-11-22', mac);
  assert.equal(daily.first_seen_at, t0);
  assert.equal(daily.last_seen_at, t3);
});

test('manager pages separate QR display from enrollment code generation', async () => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const authorization = `Basic ${Buffer.from('admin:test-password-long-enough').toString('base64')}`;

    assert.equal((await fetch(`${base}/admin-qr`)).status, 401);
    assert.equal((await fetch(`${base}/admin-codes`)).status, 401);
    assert.equal((await fetch(`${base}/api/enrollment-codes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Unauthorized Test' })
    })).status, 401);

    const adminPage = await fetch(`${base}/admin-qr`, { headers: { authorization } });
    assert.equal(adminPage.status, 200);
    const adminHtml = await adminPage.text();
    assert.match(adminHtml, /id="qr"/);
    assert.match(adminHtml, /\/api\/qr-token/);
    assert.doesNotMatch(adminHtml, /id="employee-name"/);
    assert.doesNotMatch(adminHtml, /\/api\/enrollment-codes/);

    const codePage = await fetch(`${base}/admin-codes`, { headers: { authorization } });
    assert.equal(codePage.status, 200);
    const codeHtml = await codePage.text();
    assert.match(codeHtml, /id="employee-name"/);
    assert.match(codeHtml, /\/api\/enrollment-codes/);
    assert.match(codeHtml, /id="generated-code"/);
    assert.doesNotMatch(codeHtml, /id="qr"/);

    const codeResponse = await fetch(`${base}/api/enrollment-codes`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Code Generator Test', employeeRef: 'EMP-UI-1' })
    });
    assert.equal(codeResponse.status, 201);
    const codeData = await codeResponse.json();
    assert.equal(codeData.success, true);
    assert.match(codeData.code, /^[A-Za-z0-9_-]{24}$/);
    assert.ok(Date.parse(codeData.expiresAt) > Date.now());
    const codeHash = crypto.createHash('sha256').update(codeData.code).digest('hex');
    const storedCode = db.prepare('SELECT * FROM enrollment_codes WHERE code_hash = ?').get(codeHash);
    assert.equal(storedCode.employee_name, 'Code Generator Test');
    assert.equal(storedCode.employee_ref, 'EMP-UI-1');
    assert.equal(storedCode.used_at, null);

    const sightingsResponse = await fetch(`${base}/api/device-sightings`, { headers: { authorization } });
    assert.equal(sightingsResponse.status, 200);
    const sightings = await sightingsResponse.json();
    const sighting = sightings.devices.find(device => device.mac === '02-11-22-33-44-55');
    assert.ok(sighting);
    assert.equal('last_ip' in sighting, false);
    assert.equal('last_network' in sighting, false);

    const qrResponse = await fetch(`${base}/api/qr-image`, { headers: { authorization } });
    assert.equal(qrResponse.status, 200);
    assert.match(qrResponse.headers.get('content-type') || '', /^image\/png/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('converts legacy Cairo wall-clock check-ins to UTC ISO (incl. DST)', () => {
  const { localDateTimeToUtcIso, toCairoIso } = require('../server');
  assert.equal(localDateTimeToUtcIso('2026-11-26', '22:55:58'), '2026-11-26T20:55:58.000Z'); // UTC+2 in winter
  assert.equal(localDateTimeToUtcIso('2026-07-01', '12:00:00'), '2026-07-01T09:00:00.000Z'); // UTC+3 in summer
  assert.equal(localDateTimeToUtcIso('bad', '12:00:00'), null);
  assert.equal(toCairoIso('2026-11-26T20:55:58.000Z'), '2026-11-26T22:55:58.000+02:00');
});
