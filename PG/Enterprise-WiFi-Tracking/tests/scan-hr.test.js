'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');

process.env.ADMIN_PASSWORD = 'test-password-long-enough';
process.env.DB_PATH = path.join(os.tmpdir(), `qr-scan-hr-test-${process.pid}.db`);
process.env.QR_API_KEY = 'scan-test-key';
const received = [];
const hr = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    received.push({ url: req.url, key: req.headers['x-api-key'], body: JSON.parse(body) });
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ outcome: 'RECORDED', updated: 1, unknownDevices: 0 }));
  });
});
hr.listen(0, '127.0.0.1');
const hrReady = once(hr, 'listening');

test('a confirmed QR scan is stored locally and delivered to the HR backend under the HR Machine ID', async () => {
  await hrReady;
  process.env.HR_BACKEND_URL = `http://127.0.0.1:${hr.address().port}`;
  // Load the server only now so it picks up the fake HR address.
  const { app, db, hrSync, recordNetworkSnapshot, generateToken } = require('../server');

  const mac = '02-11-22-33-44-66';
  const secret = crypto.randomBytes(32).toString('base64url');
  const userId = Number(db.prepare("INSERT INTO users (name, mac, employee_ref) VALUES ('Scan Tester', ?, '7')").run(mac).lastInsertRowid);
  db.prepare('INSERT INTO devices (user_id, device_cookie_hash) VALUES (?, ?)')
    .run(userId, crypto.createHash('sha256').update(secret).digest('hex'));
  recordNetworkSnapshot([{ mac, ip: '127.0.0.1' }], {
    interfaceIndex: 1, interfaceName: 'lo', localIp: '127.0.0.5', prefixLength: 8,
    cidr: '127.0.0.0/8', gateway: '127.0.0.254', networkKey: '127.0.0.0/8|127.0.0.254'
  });

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const token = generateToken();
    const post = () => fetch(`http://127.0.0.1:${server.address().port}/scan/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `qr_device=${encodeURIComponent(secret)}` },
      body: new URLSearchParams({ token })
    });

    const first = await post();
    assert.equal(first.status, 200, `scan status (body: ${await first.clone().text().then(t => t.replace(/<[^>]+>/g, ' ').slice(0, 200))})`);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM attendance WHERE user_id = ?').get(userId).c, 1, 'attendance rows');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM hr_outbox WHERE user_id = ?').get(userId).c, 1, 'outbox rows');

    // The scan already triggered a background delivery; wait for it instead of racing it.
    for (let i = 0; i < 50 && hrSync.status().sent < 1; i += 1) {
      await hrSync.flush();
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    const punches = received.filter(request => request.url === '/api/integrations/qr/punch');
    const presence = received.filter(request => request.url === '/api/integrations/qr/presence');
    assert.equal(punches.length, 1, `check-ins received by fake HR; status=${JSON.stringify(hrSync.status())}`);
    assert.equal(punches[0].key, 'scan-test-key');
    assert.equal(punches[0].body.machineId, '7');
    assert.equal(punches[0].body.type, 'CHECK_IN');
    assert.match(punches[0].body.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    assert.equal(hrSync.status().sent, 1);

    // The Wi-Fi sighting reaches HR before the check-in, so HR can judge lateness from the earlier of the two.
    assert.ok(presence.length >= 1, 'Wi-Fi presence was sent');
    assert.equal(presence[0].body.entries[0].machineId, '7');
    assert.ok(received.indexOf(presence[0]) < received.indexOf(punches[0]), 'presence sent before the check-in');

    // Scanning again the same day is rejected locally and creates nothing new for HR.
    const second = await post();
    assert.equal(second.status, 409);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM hr_outbox WHERE user_id = ?').get(userId).c, 1);
  } finally {
    server.close();
    hr.close();
  }
});
