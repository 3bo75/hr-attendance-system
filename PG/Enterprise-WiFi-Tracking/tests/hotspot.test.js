'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = 'test-password-long-enough';
process.env.DB_PATH = path.join(os.tmpdir(), `qr-hotspot-test-${process.pid}.db`);

test('a phone on the hotspot hosted by this laptop is resolved to its MAC', async () => {
  const { recordNetworkSnapshot, getMacFromIP } = require('../server');
  const wifiMac = '02-aa-00-00-00-01';
  const hotspotMac = '02-aa-00-00-00-02';
  recordNetworkSnapshot(
    [{ mac: wifiMac, ip: '192.168.3.50' }],
    { interfaceIndex: 4, interfaceName: 'Wi-Fi', localIp: '192.168.3.165', prefixLength: 24, cidr: '192.168.3.0/24', gateway: '192.168.3.1', networkKey: '192.168.3.0/24|192.168.3.1' },
    new Date().toISOString(),
    'subnet_sweep',
    [{ network: { interfaceName: 'Local Area Connection* 10', localIp: '192.168.137.1', cidr: '192.168.137.0/24' }, clients: [{ mac: hotspotMac, ip: '192.168.137.23', state: 'Reachable' }] }]
  );
  assert.equal((await getMacFromIP('192.168.137.23')).mac, hotspotMac);
  assert.equal((await getMacFromIP('192.168.3.50')).mac, wifiMac);
  assert.equal((await getMacFromIP('10.9.9.9')).mac, null, 'unrelated networks are still rejected');
});

test('removing an employee deletes their QR records', async () => {
  const { app, db } = require('../server');
  const { once } = require('node:events');
  const id = Number(db.prepare("INSERT INTO users (name, mac, employee_ref) VALUES ('Remove Me', '02-bb-00-00-00-09', '55')").run().lastInsertRowid);
  db.prepare('INSERT INTO devices (user_id, device_cookie_hash) VALUES (?, ?)').run(id, 'x'.repeat(64));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const auth = 'Basic ' + Buffer.from('admin:' + process.env.ADMIN_PASSWORD).toString('base64');
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/users/${id}`, { method: 'DELETE', headers: { authorization: auth } });
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get(id).c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(id).c, 0);
    const again = await fetch(`http://127.0.0.1:${server.address().port}/api/users/${id}`, { method: 'DELETE', headers: { authorization: auth } });
    assert.equal(again.status, 404);
  } finally {
    server.close();
  }
});
