'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

process.env.ADMIN_PASSWORD = 'test-password-long-enough';
process.env.DB_PATH = path.join(os.tmpdir(), `qr-pin-test-${process.pid}.db`);

test('a known phone with a lost browser credential re-verifies with its PIN, wrong PINs lock', async () => {
  const { app, db, recordNetworkSnapshot, generateToken } = require('../server');
  const mac = '02-11-22-33-44-77';
  const userId = Number(db.prepare("INSERT INTO users (name, mac, employee_ref) VALUES ('Pin Tester', ?, '9')").run(mac).lastInsertRowid);
  recordNetworkSnapshot([{ mac, ip: '127.0.0.1' }], {
    interfaceIndex: 1, interfaceName: 'lo', localIp: '127.0.0.5', prefixLength: 8,
    cidr: '127.0.0.0/8', gateway: '127.0.0.254', networkKey: '127.0.0.0/8|127.0.0.254'
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const form = (url, fields, cookie) => fetch(base + url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) },
    body: new URLSearchParams(fields)
  });
  try {
    // Without a PIN set the old behaviour stays: rejected, nothing to type.
    let r = await form('/scan/confirm', { token: generateToken() });
    assert.equal(r.status, 403);

    // The manager sets a PIN (hash only is stored).
    const { hashPin } = require('../server');
    assert.equal(typeof hashPin, 'function');
    db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(hashPin('123456'), userId);

    r = await form('/scan/confirm', { token: generateToken() });
    assert.equal(r.status, 401);
    assert.match(await r.text(), /name="pin"/);

    // Wrong PIN: rejected, no credential issued.
    r = await form('/scan/pin', { pin: '000000' });
    assert.equal(r.status, 401);
    assert.equal(r.headers.get('set-cookie'), null);

    // Right PIN: new browser credential, then attendance works with it.
    r = await form('/scan/pin', { pin: '123456' });
    assert.equal(r.status, 200);
    const cookie = String(r.headers.get('set-cookie')).split(';')[0];
    assert.match(cookie, /^qr_device=/);
    r = await form('/scan/confirm', { token: generateToken() }, cookie);
    assert.equal(r.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM attendance WHERE user_id = ?').get(userId).c, 1);

    // Five wrong PINs in a row lock further attempts, even with the right PIN.
    db.prepare('UPDATE users SET pin_failed = 0, pin_locked_until = NULL WHERE id = ?').run(userId);
    for (let i = 0; i < 5; i += 1) await form('/scan/pin', { pin: '999999' });
    r = await form('/scan/pin', { pin: '123456' });
    assert.equal(r.status, 429);
  } finally {
    server.close();
  }
});
