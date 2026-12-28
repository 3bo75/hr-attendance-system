'use strict';

const express = require('express');
const Database = require('better-sqlite3');
const QRCode = require('qrcode');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile, spawn } = require('child_process');
const { promisify } = require('util');
try {
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(path.join(__dirname, '.env'));
  }
} catch (_) {
  /* .env is optional */
}
const { createHrSync } = require('./hr-sync');

const execFileAsync = promisify(execFile);
const app = express();
// Only a local tunnel process (loopback) may supply X-Forwarded-For; direct LAN phones cannot spoof their IP.
app.set('trust proxy', 'loopback');
const PORT = Number(process.env.PORT || 3000);
const SERVER_IP = process.env.SERVER_IP || '';
const NETWORK_INTERFACE = process.env.NETWORK_INTERFACE || '';
const TOKEN_LIFETIME_MS = 30_000;
const TOKEN_GRACE_MS = 2_000;
const NETWORK_SCAN_INTERVAL_MS = Math.max(2_000, Number(process.env.NETWORK_SCAN_INTERVAL_MS) || 5_000);
// A device is only marked OFFLINE after it has been missing from scans for this long.
// Phones sleep and drop out of ARP/ping for short periods; this avoids false "left" flips.
const OFFLINE_GRACE_MS = Math.max(0, Number(process.env.OFFLINE_GRACE_MS ?? 120_000));
const NETWORK_SNAPSHOT_MAX_AGE_MS = 30_000;
const BUSINESS_TIME_ZONE = 'Africa/Cairo';
const SESSION_ROLLOVER_INTERVAL_MS = 30_000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'attendance.db');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const DASHBOARD_ORIGIN = process.env.DASHBOARD_ORIGIN || '';
// Optional public HTTPS address (for example a Cloudflare/ngrok tunnel). When set, the QR code points to it so
// phones can reach the laptop from ANY network (university Wi-Fi with client isolation, mobile data, ...).
let PUBLIC_URL = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
// Automatic public tunnel (Cloudflare quick tunnel). If cloudflared(.exe) is found next to server.js, it is started
// automatically and the QR code uses its https address, so phones work from ANY network. Set AUTO_TUNNEL=false to disable.
const AUTO_TUNNEL = String(process.env.AUTO_TUNNEL || 'true').toLowerCase() !== 'false';
// When the laptop cannot resolve the phone's MAC address (different subnet, isolated Wi-Fi, tunnel, hotspot...)
// fall back to the enrolled-device cookie / name + PIN instead of rejecting the phone. Set to "false" to disable.
const ALLOW_COOKIE_FALLBACK = String(process.env.ALLOW_COOKIE_FALLBACK || 'true').toLowerCase() !== 'false';
// Try to open the Windows Firewall port automatically at startup (needs Administrator). Set to "false" to disable.
const AUTO_FIREWALL = String(process.env.AUTO_FIREWALL || 'true').toLowerCase() !== 'false';
// HR backend that receives every QR check-in. QR_API_KEY must equal QR_API_KEY on the HR backend.
const HR_BACKEND_URL = process.env.HR_BACKEND_URL || 'http://localhost:8082';
const QR_API_KEY = process.env.QR_API_KEY || '';
const HR_SYNC_INTERVAL_MS = Math.max(2_000, Number(process.env.HR_SYNC_INTERVAL_MS) || 10_000);
const HR_PRESENCE_INTERVAL_MS = Math.max(5_000, Number(process.env.HR_PRESENCE_INTERVAL_MS) || 30_000);
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 60;

if (require.main === module && (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12)) {
  console.error('ADMIN_PASSWORD is required and must be at least 12 characters. Set it in PowerShell before starting.');
  process.exit(1);
}

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  if (DASHBOARD_ORIGIN && req.headers.origin === DASHBOARD_ORIGIN) {
    res.setHeader('Access-Control-Allow-Origin', DASHBOARD_ORIGIN);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '20kb' }));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
// Requests that arrive through the public tunnel may only use the phone endpoints. Manager pages and APIs
// are reachable only from the laptop itself or the local network.
const TUNNEL_ALLOWED = [/^\/scan(\/|$)/, /^\/health$/, /^\/enroll\.html$/, /^\/api\/enroll$/, /^\/favicon\.ico$/];
app.use((req, res, next) => {
  const viaTunnel = req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['cf-visitor'];
  if (viaTunnel && !TUNNEL_ALLOWED.some(rx => rx.test(req.path))) return res.status(404).send('Not found');
  next();
});

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

function backupBeforeMigration() {
  if (!fs.existsSync(DB_PATH) || fs.statSync(DB_PATH).size === 0) return;
  const backupPath = `${DB_PATH}.pre-migration-${new Date().toISOString().replace(/[:.]/g, '-')}.bak`;
  try { db.pragma('wal_checkpoint(FULL)'); } catch (_) {}
  fs.copyFileSync(DB_PATH, backupPath);
  console.log(`[DB] pre-migration backup: ${backupPath}`);
}

const migrationVersion = Number(db.pragma('user_version', { simple: true }) || 0);
if (migrationVersion < 6) backupBeforeMigration();
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    mac TEXT UNIQUE NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY,
    date TEXT UNIQUE NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSED')),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS attendance (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    session_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    check_in TEXT,
    check_out TEXT,
    ip TEXT,
    mac TEXT,
    status TEXT NOT NULL DEFAULT 'PRESENT' CHECK (status = 'PRESENT'),
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (session_id) REFERENCES sessions(id),
    UNIQUE (user_id, date)
  );
  CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(date);
  CREATE INDEX IF NOT EXISTS idx_attendance_session ON attendance(session_id);
  CREATE TABLE IF NOT EXISTS enrollment_codes (
    id INTEGER PRIMARY KEY,
    code_hash TEXT UNIQUE NOT NULL,
    employee_name TEXT NOT NULL,
    employee_ref TEXT,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS devices (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    device_cookie_hash TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS scan_events (
    id INTEGER PRIMARY KEY,
    user_id INTEGER,
    mac TEXT,
    ip TEXT,
    event_type TEXT NOT NULL,
    result TEXT NOT NULL,
    token_fingerprint TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    details TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS shifts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    grace_minutes INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS device_sightings (
    mac TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'OFFLINE' CHECK (status IN ('ONLINE','OFFLINE'))
  );
  CREATE INDEX IF NOT EXISTS idx_device_sightings_user ON device_sightings(user_id);
  -- One row per device per Cairo-local day:
  -- first/last_seen_at = when the server saw the device on the network today,
  -- check_in_at        = when the device owner actually verified attendance (QR) today.
  CREATE TABLE IF NOT EXISTS daily_presence (
    date TEXT NOT NULL,
    mac TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    first_seen_at TEXT,
    last_seen_at TEXT,
    check_in_at TEXT,
    PRIMARY KEY (date, mac)
  );
  CREATE INDEX IF NOT EXISTS idx_daily_presence_user ON daily_presence(user_id, date);
`);
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_cookie_hash_unique
  ON devices(device_cookie_hash) WHERE device_cookie_hash IS NOT NULL`);

// employee_ref = the employee's Machine ID in the HR system. QR check-ins are sent to HR under this ID.
if (!db.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'employee_ref')) {
  db.exec('ALTER TABLE users ADD COLUMN employee_ref TEXT');
}
// Personal PIN used to re-verify an already-identified phone when its browser lost the device credential
// (new network address, another browser, cleared data). Stored only as a salted scrypt hash.
for (const [column, ddl] of [['pin_hash', 'TEXT'], ['pin_failed', 'INTEGER NOT NULL DEFAULT 0'], ['pin_locked_until', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === column)) db.exec(`ALTER TABLE users ADD COLUMN ${column} ${ddl}`);
}
const hrSync = createHrSync({
  db,
  timeZone: BUSINESS_TIME_ZONE,
  baseUrl: HR_BACKEND_URL,
  apiKey: QR_API_KEY,
  intervalMs: HR_SYNC_INTERVAL_MS,
  presenceIntervalMs: HR_PRESENCE_INTERVAL_MS
});

function tableExists(name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

const expectedSightingColumns = ['mac', 'user_id', 'first_seen_at', 'last_seen_at', 'status'];
const sightingColumns = db.prepare('PRAGMA table_info(device_sightings)').all().map(column => column.name);
const simplifyDatabase = db.transaction(() => {
  if (sightingColumns.join(',') !== expectedSightingColumns.join(',')) {
    db.exec('DROP INDEX IF EXISTS idx_device_sightings_user');
    db.exec('ALTER TABLE device_sightings RENAME TO device_sightings_legacy');
    db.exec(`CREATE TABLE device_sightings (
      mac TEXT PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OFFLINE' CHECK (status IN ('ONLINE','OFFLINE'))
    )`);
    db.prepare(`INSERT INTO device_sightings (mac, user_id, first_seen_at, last_seen_at, status)
      SELECT mac, user_id, first_seen_at, last_seen_at, status FROM device_sightings_legacy`).run();
    db.exec('DROP TABLE device_sightings_legacy');
    db.exec('CREATE INDEX idx_device_sightings_user ON device_sightings(user_id)');
  }

  if (tableExists('wifi_device_macs')) {
    const wifiMacColumns = db.prepare('PRAGMA table_info(wifi_device_macs)').all().map(column => column.name);
    const firstSeen = wifiMacColumns.includes('first_seen_at') ? 'm.first_seen_at' : 'NULL';
    const lastSeen = wifiMacColumns.includes('last_seen_at') ? 'm.last_seen_at' : 'NULL';
    const status = tableExists('wifi_connection_events')
      ? `CASE WHEN EXISTS (
          SELECT 1 FROM wifi_connection_events e
          WHERE e.mac = m.mac AND e.disconnected_at IS NULL
        ) THEN 'ONLINE' ELSE 'OFFLINE' END`
      : "'OFFLINE'";
    db.prepare(`INSERT OR IGNORE INTO device_sightings (mac, user_id, first_seen_at, last_seen_at, status)
      SELECT m.mac, m.user_id,
        COALESCE(${firstSeen}, ${lastSeen}, m.created_at),
        COALESCE(${lastSeen}, ${firstSeen}, m.created_at),
        ${status}
      FROM wifi_device_macs m`).run();
  }

  db.exec('DROP TABLE IF EXISTS wifi_connection_events');
  db.exec('DROP TABLE IF EXISTS wifi_device_macs');
  db.exec('DROP TABLE IF EXISTS wifi_presence');
});
simplifyDatabase();

// attendance.check_in used to be a bare Cairo "HH:MM:SS" string while every other table stored
// UTC ISO. Normalise it to UTC ISO so all timestamps share one format; display converts to Cairo.
const legacyCheckIns = db.prepare("SELECT id, date, check_in FROM attendance WHERE check_in GLOB '[0-9][0-9]:[0-9][0-9]:[0-9][0-9]'").all();
if (legacyCheckIns.length) {
  const fixCheckIn = db.prepare('UPDATE attendance SET check_in = ? WHERE id = ?');
  db.transaction(() => {
    for (const row of legacyCheckIns) {
      const iso = localDateTimeToUtcIso(row.date, row.check_in);
      if (iso) fixCheckIn.run(iso, row.id);
    }
  })();
  console.log(`[DB] converted ${legacyCheckIns.length} legacy check-in time(s) to UTC ISO`);
}

// Read-only convenience view: each attendance row next to the device's first/last network sighting.
// Times are UTC (suffix Z); the API converts them to Africa/Cairo for display.
db.exec('DROP VIEW IF EXISTS attendance_report');
db.exec(`CREATE VIEW attendance_report AS
  SELECT a.id, a.date, u.name, a.mac, a.ip,
         p.first_seen_at, p.last_seen_at, a.check_in, a.check_out
  FROM attendance a
  JOIN users u ON u.id = a.user_id
  LEFT JOIN daily_presence p ON p.date = a.date AND p.mac = a.mac`);
db.pragma('user_version = 6');

const rateBuckets = new Map();
function rateLimit(max = RATE_MAX) {
  return (req, res, next) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || now - bucket.start >= RATE_WINDOW_MS) bucket = { start: now, count: 0 };
    bucket.count += 1;
    rateBuckets.set(key, bucket);
    if (bucket.count > max) return res.status(429).json({ success: false, error: 'Too many requests. Try again later.' });
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) if (now - bucket.start > RATE_WINDOW_MS * 2) rateBuckets.delete(key);
}, RATE_WINDOW_MS).unref();

function safeEqual(a, b) {
  const aa = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function requireAdmin(req, res, next) {
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Basic ')) {
    res.setHeader('WWW-Authenticate', 'Basic realm="QR Attendance Manager", charset="UTF-8"');
    return res.status(401).json({ success: false, error: 'Manager authentication required.' });
  }
  let decoded = '';
  try { decoded = Buffer.from(header.slice(6), 'base64').toString('utf8'); } catch (_) {}
  const split = decoded.indexOf(':');
  const username = split >= 0 ? decoded.slice(0, split) : '';
  const password = split >= 0 ? decoded.slice(split + 1) : '';
  if (!safeEqual(username, ADMIN_USER) || !safeEqual(password, ADMIN_PASSWORD)) {
    res.setHeader('WWW-Authenticate', 'Basic realm="QR Attendance Manager", charset="UTF-8"');
    return res.status(401).json({ success: false, error: 'Invalid manager credentials.' });
  }
  next();
}

let connectedMACs = new Map();
let currentNetwork = null;
let extraNetworks = [];
let networkObservedAt = null;
let networkScanMode = null;
let networkLastSuccess = 0;
let gatewayMAC = null;
let currentToken = null;
let previousToken = null;
let tokenCreatedAt = 0;
let previousTokenExpiresAt = 0;
let lastNetworkScanError = null;
let networkScanInProgress = false;
let shuttingDown = false;
const usedTokensByDevice = new Map();
const lastDeviceAction = new Map();

function normalizeMac(mac) {
  if (!mac) return null;
  const compact = String(mac).trim().replace(/[:-]/g, '').toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(compact)) return null;
  return compact.match(/.{2}/g).join('-');
}
function normalizeIp(ip) {
  if (!ip) return null;
  let value = String(ip).trim();
  if (value.startsWith('::ffff:')) value = value.slice(7);
  if (value === '::1') value = '127.0.0.1';
  const parts = value.split('.');
  if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null;
  return parts.map(Number).join('.');
}
function ipv4ToInt(ip) {
  return String(ip).split('.').reduce((value, octet) => value * 256 + Number(octet), 0);
}
function isIpInCidr(ip, cidr) {
  const normalizedIp = normalizeIp(ip);
  const match = String(cidr || '').match(/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/);
  if (!normalizedIp || !match) return false;
  const networkIp = normalizeIp(match[1]);
  const prefix = Number(match[2]);
  if (!networkIp || prefix < 0 || prefix > 32) return false;
  const size = 2 ** (32 - prefix);
  return Math.floor(ipv4ToInt(normalizedIp) / size) === Math.floor(ipv4ToInt(networkIp) / size);
}
function getClientIp(req) { return normalizeIp(req.ip) || normalizeIp(req.socket.remoteAddress) || 'unknown'; }
function getLocalDate(at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}
function getLocalTime(at = new Date()) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: BUSINESS_TIME_ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(at);
}
// Offset (ms) of the business time zone from UTC at a given instant (handles Cairo DST).
function zoneOffsetMs(at) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const v = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const asUtc = Date.UTC(+v.year, +v.month - 1, +v.day, +v.hour, +v.minute, +v.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}
// Converts a legacy Cairo wall-clock value ("YYYY-MM-DD" + "HH:MM:SS") to a UTC ISO string.
function localDateTimeToUtcIso(date, time) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
  const t = /^(\d{2}):(\d{2}):(\d{2})$/.exec(time || '');
  if (!m || !t) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +t[1], +t[2], +t[3]);
  let guess = wall - zoneOffsetMs(new Date(wall));
  guess = wall - zoneOffsetMs(new Date(guess)); // second pass settles DST edges
  return new Date(guess).toISOString();
}
function isoNow() { return new Date().toISOString(); }
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function resultPage({ title, message, color = '#b42318', details = '', action = '' }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:22px;background:#f3f5f8;font-family:Arial,sans-serif;color:#17202a}.card{width:min(100%,520px);background:#fff;border-radius:20px;padding:32px 24px;text-align:center;box-shadow:0 8px 32px #0001;border-top:9px solid ${color}}h1{font-size:clamp(27px,7vw,38px);margin:8px 0 16px;color:${color}}p{font-size:19px;line-height:1.5;overflow-wrap:anywhere}.details{font-size:14px;color:#4b5563;background:#f6f7f9;padding:12px;border-radius:10px;margin-top:18px}button{border:0;border-radius:10px;padding:14px 20px;font-size:17px;background:#17202a;color:#fff;margin-top:18px;cursor:pointer}.muted{font-size:13px;color:#6b7280;margin-top:20px}</style></head><body><main class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${details ? `<div class="details">${details}</div>` : ''}${action}<div class="muted">Company QR Attendance</div></main><script>
    // Submit forms with fetch instead of a navigation. Some in-app browsers (Google Lens, QR reader apps) silently ignore
    // form submissions on pages that were written by script, so the Confirm button would do nothing there.
    document.querySelectorAll('form').forEach(function (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var button = form.querySelector('button');
        if (button) { button.disabled = true; button.textContent = 'Please wait...'; }
        fetch(form.action, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(new FormData(form)).toString() })
          .then(function (r) { return r.text(); })
          .then(function (html) { document.open(); document.write(html); document.close(); })
          .catch(function () { if (button) { button.disabled = false; button.textContent = 'Try again'; } });
      });
    });
  </script></body></html>`;
}
function sendResult(res, options, status = 200) { return res.status(status).type('html').send(resultPage(options)); }
function generateToken() {
  previousToken = currentToken;
  previousTokenExpiresAt = Date.now() + TOKEN_GRACE_MS;
  currentToken = crypto.randomBytes(16).toString('hex');
  tokenCreatedAt = Date.now();
  return currentToken;
}
function isValidToken(token) {
  const now = Date.now();
  return (token && token === currentToken && now - tokenCreatedAt < TOKEN_LIFETIME_MS) ||
    (token && token === previousToken && now <= previousTokenExpiresAt);
}
function parseArpOutput(output) {
  const entries = [];
  // Do not depend on localized words such as "dynamic" / "static".
  const rowRegex = /^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-f]{2}(?:[:-][0-9a-f]{2}){5})(?:\s+.*)?$/gim;
  let match;
  while ((match = rowRegex.exec(String(output))) !== null) {
    const ip = normalizeIp(match[1]);
    const mac = normalizeMac(match[2]);
    if (ip && mac) entries.push({ ip, mac });
  }
  return entries;
}
async function runWindowsCommand(command, args, timeout = 3000) {
  return execFileAsync(command, args, { windowsHide: true, timeout, maxBuffer: 1024 * 1024, encoding: 'utf8' });
}
async function getMacFromIP(ipAddress) {
  const ip = normalizeIp(ipAddress);
  if (!ip || !currentNetwork || !(isIpInCidr(ip, currentNetwork.cidr) || extraNetworks.some(extra => isIpInCidr(ip, extra.cidr)))) {
    return { mac: null, error: 'Client is not on the active local network.' };
  }
  if (!networkLastSuccess || Date.now() - networkLastSuccess > NETWORK_SNAPSHOT_MAX_AGE_MS || lastNetworkScanError) {
    return { mac: null, error: 'The local network scan is unavailable or stale. Wait for a successful scan and try again.' };
  }
  const matches = Array.from(connectedMACs.entries()).filter(([, clientIp]) => normalizeIp(clientIp) === ip);
  if (matches.length !== 1) {
    return { mac: null, error: matches.length === 0
      ? 'This IP address is not present in the latest local-network scan.'
      : 'More than one network client matched this IP address.' };
  }
  return { mac: matches[0][0], error: null, evidence: 'arp_neighbor_scan', observedAt: networkObservedAt };
}
function findUserByMac(mac) {
  return db.prepare('SELECT id, name, mac FROM users WHERE mac = ?').get(mac);
}
function getFallbackLocalIp() {
  const skip = /vmware|virtualbox|vethernet|hyper-v|loopback|vpn|tap|tun|docker|wsl|bluetooth/i;
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal && !skip.test(name)) found.push(item.address);
    }
  }
  return found.find(ip => /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(ip)) || found[0] || '';
}

// ---- Automatic Cloudflare quick tunnel -----------------------------------------------------------------------
let tunnelProcess = null;
let tunnelRestartTimer = null;
function findCloudflared() {
  const names = process.platform === 'win32' ? ['cloudflared.exe'] : ['cloudflared'];
  const candidates = [process.env.CLOUDFLARED_PATH, ...names.map(n => path.join(__dirname, n)), ...names.map(n => path.join(__dirname, 'bin', n))].filter(Boolean);
  for (const file of candidates) { try { if (fs.existsSync(file)) return file; } catch (_) {} }
  return null;
}
function startTunnel() {
  if (!AUTO_TUNNEL || process.env.PUBLIC_URL) return;
  const bin = findCloudflared();
  if (!bin) { console.log('[TUNNEL] cloudflared not found next to server.js; using the local network address only.'); return; }
  console.log('[TUNNEL] Starting public tunnel (this takes a few seconds)...');
  const child = spawn(bin, ['tunnel', '--url', `http://127.0.0.1:${PORT}`, '--no-autoupdate', '--protocol', 'http2'], { windowsHide: true });
  tunnelProcess = child;
  let buffer = '';
  const onData = chunk => {
    buffer = (buffer + chunk.toString()).slice(-4000);
    const match = buffer.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (match && PUBLIC_URL !== match[0]) {
      PUBLIC_URL = match[0];
      console.log(`[TUNNEL] Ready. Phones can scan from ANY network using: ${PUBLIC_URL}`);
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('error', error => console.warn(`[TUNNEL] Could not start: ${error.message}`));
  child.on('exit', code => {
    if (tunnelProcess === child) tunnelProcess = null;
    PUBLIC_URL = '';
    if (shuttingDown) return;
    console.warn(`[TUNNEL] Stopped (code ${code}); falling back to the local network address. Retrying in 10 seconds...`);
    tunnelRestartTimer = setTimeout(startTunnel, 10000);
  });
}
function stopTunnel() {
  clearTimeout(tunnelRestartTimer);
  if (tunnelProcess) { try { tunnelProcess.kill(); } catch (_) {} }
}
process.on('exit', () => { if (tunnelProcess) { try { tunnelProcess.kill(); } catch (_) {} } });
async function ensureFirewallRule() {
  if (process.platform !== 'win32' || !AUTO_FIREWALL) return;
  const name = `QR Attendance ${PORT}`;
  try { await runWindowsCommand('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${name}`], 6000); return; } catch (_) { /* rule not found */ }
  try {
    await runWindowsCommand('netsh', ['advfirewall', 'firewall', 'add', 'rule', `name=${name}`, 'dir=in', 'action=allow', 'protocol=TCP', `localport=${PORT}`, 'profile=any'], 10000);
    console.log(`[FIREWALL] Opened TCP port ${PORT} for all network types.`);
  } catch (_) {
    console.warn(`[FIREWALL] Could not open port ${PORT} automatically. Run this program as Administrator once (or use start.bat), otherwise phones on public/university networks may not reach the laptop.`);
  }
}
async function getNetworkClients() {
  if (process.platform !== 'win32') throw new Error('Automatic network scanning is supported on Windows.');
  const scriptPath = path.join(__dirname, 'scripts', 'get-network-clients.ps1');
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath];
  if (NETWORK_INTERFACE) args.push('-InterfaceAlias', NETWORK_INTERFACE);
  let result;
  try {
    result = await runWindowsCommand('powershell.exe', args, 20000);
  } catch (error) {
    let payload = null;
    try { payload = JSON.parse(String(error.stdout || '').trim()); } catch (_) {}
    if (payload?.error) throw new Error(payload.error);
    throw error;
  }
  const payload = JSON.parse(String(result.stdout || '').trim());
  if (!payload.success) throw new Error(payload.error || 'The local-network scan returned an error.');

  const rawNetwork = payload.network || {};
  const network = {
    interfaceIndex: Number(rawNetwork.interfaceIndex) || null,
    interfaceName: String(rawNetwork.interfaceName || ''),
    localIp: normalizeIp(rawNetwork.localIp),
    prefixLength: Number(rawNetwork.prefixLength),
    cidr: String(rawNetwork.cidr || ''),
    gateway: normalizeIp(rawNetwork.gateway),
    networkKey: String(rawNetwork.networkKey || rawNetwork.cidr || '')
  };
  if (!network.localIp || !network.gateway || !isIpInCidr(network.localIp, network.cidr)) {
    throw new Error('The active network adapter returned an invalid IPv4 configuration.');
  }

  const clients = (payload.clients || []).map(client => ({
    mac: normalizeMac(client.mac),
    ip: normalizeIp(client.ip),
    state: String(client.state || '')
  })).filter(client => client.mac && client.ip && isIpInCidr(client.ip, network.cidr));
  // Hotspot adapters hosted by this laptop: phones joined to them are valid local clients too.
  const extras = [];
  for (const raw of (Array.isArray(payload.extraNetworks) ? payload.extraNetworks : [])) {
    const extraNetwork = {
      interfaceName: String(raw?.network?.interfaceName || ''),
      localIp: normalizeIp(raw?.network?.localIp),
      cidr: String(raw?.network?.cidr || '')
    };
    if (!extraNetwork.localIp || !extraNetwork.cidr || !isIpInCidr(extraNetwork.localIp, extraNetwork.cidr)) continue;
    const extraClients = (raw.clients || []).map(client => ({
      mac: normalizeMac(client.mac),
      ip: normalizeIp(client.ip),
      state: String(client.state || '')
    })).filter(client => client.mac && client.ip && client.ip !== extraNetwork.localIp && isIpInCidr(client.ip, extraNetwork.cidr));
    extras.push({ network: extraNetwork, clients: extraClients });
  }
  return { clients, network, scanMode: String(payload.scanMode || 'arp_cache'), extras };
}
function recordNetworkSnapshot(clients, network, observedAt = isoNow(), scanMode = 'arp_cache', extras = []) {
  const next = new Map(clients.map(client => [client.mac, client.ip]));
  for (const extra of extras) for (const client of extra.clients) next.set(client.mac, client.ip);
  // The router/gateway is infrastructure, not an employee device: keep it out of the records.
  const tracked = [...next.entries()].filter(([, ip]) => ip !== network.gateway).map(([mac]) => mac);
  const findOwner = db.prepare('SELECT id AS user_id FROM users WHERE mac = ?');
  const upsertSighting = db.prepare(`
    INSERT INTO device_sightings (mac, user_id, first_seen_at, last_seen_at, status)
    VALUES (?, ?, ?, ?, 'ONLINE')
    ON CONFLICT(mac) DO UPDATE SET
      user_id=COALESCE(excluded.user_id, device_sightings.user_id),
      last_seen_at=excluded.last_seen_at,
      status='ONLINE'
  `);
  const observedDate = getLocalDate(new Date(observedAt));
  const upsertDaily = db.prepare(`
    INSERT INTO daily_presence (date, mac, user_id, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(date, mac) DO UPDATE SET
      user_id=COALESCE(excluded.user_id, daily_presence.user_id),
      first_seen_at=COALESCE(daily_presence.first_seen_at, excluded.first_seen_at),
      last_seen_at=excluded.last_seen_at
  `);
  const updateSightings = db.transaction(() => {
    for (const mac of tracked) {
      const owner = findOwner.get(mac);
      upsertSighting.run(mac, owner?.user_id ?? null, observedAt, observedAt);
      upsertDaily.run(observedDate, mac, owner?.user_id ?? null, observedAt, observedAt);
    }
    // last_seen_at is never overwritten by an absence: it always means "last time actually seen".
    // A missing device only flips to OFFLINE once it has been gone longer than the grace period.
    const absentClause = next.size ? `AND mac NOT IN (${[...next.keys()].map(() => '?').join(',')})` : '';
    db.prepare(`UPDATE device_sightings
      SET status = 'OFFLINE'
      WHERE status = 'ONLINE' ${absentClause}
        AND (julianday(?) - julianday(last_seen_at)) * 86400000 > ?`).run(...next.keys(), observedAt, OFFLINE_GRACE_MS);
  });
  updateSightings();
  connectedMACs = next;
  currentNetwork = network;
  extraNetworks = extras.map(extra => extra.network);
  networkObservedAt = observedAt;
  networkScanMode = scanMode;
  networkLastSuccess = Date.now();
  gatewayMAC = Array.from(next.entries()).find(([, ip]) => ip === network.gateway)?.[0] || null;
  lastNetworkScanError = null;
  return true;
}
async function scanNetwork() {
  if (networkScanInProgress) return false;
  networkScanInProgress = true;
  try {
    const snapshot = await getNetworkClients();
    return recordNetworkSnapshot(snapshot.clients, snapshot.network, isoNow(), snapshot.scanMode, snapshot.extras);
  } catch (error) {
    lastNetworkScanError = error.message;
    return false;
  } finally {
    networkScanInProgress = false;
  }
}
function currentOpenSession(date = getLocalDate()) {
  return db.prepare("SELECT * FROM sessions WHERE date = ? AND status = 'OPEN'").get(date);
}
// Ensure the Cairo-local attendance day exists and is open. This also catches up
// automatically after downtime that spans midnight. Historical sessions remain intact.
function ensureCurrentSession() {
  const date = getLocalDate();
  const tx = db.transaction(() => {
    db.prepare("UPDATE sessions SET status = 'CLOSED' WHERE status = 'OPEN' AND date <> ?").run(date);
    db.prepare("INSERT INTO sessions (date, status) VALUES (?, 'OPEN') ON CONFLICT(date) DO UPDATE SET status = 'OPEN'").run(date);
  });
  tx();
  return date;
}
// Attach a newly enrolled/registered device to its employee everywhere it was already seen.
function linkMacToUser(mac, userId) {
  db.prepare('UPDATE device_sightings SET user_id = ? WHERE mac = ? AND user_id IS NULL').run(userId, mac);
  db.prepare('UPDATE daily_presence SET user_id = ? WHERE mac = ? AND user_id IS NULL').run(userId, mac);
}
function audit(actor, action, details = {}) {
  db.prepare('INSERT INTO audit_log (actor, action, details, created_at) VALUES (?, ?, ?, ?)')
    .run(actor, action, JSON.stringify(details), isoNow());
}
function recordScan({ userId = null, mac = null, ip = null, eventType, result, token }) {
  db.prepare('INSERT INTO scan_events (user_id, mac, ip, event_type, result, token_fingerprint, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(userId, mac, ip, eventType, result, token ? crypto.createHash('sha256').update(token).digest('hex').slice(0, 16) : null, isoNow());
}
function makeScanPage(token) {
  return `<form method="post" action="/scan/confirm"><input type="hidden" name="token" value="${escapeHtml(token)}"><button type="submit">Confirm Attendance</button></form>`;
}

const PIN_MAX_FAILURES = 5;
const PIN_LOCK_MS = 15 * 60_000;
function validPinFormat(pin) { return /^[0-9]{6,12}$/.test(String(pin || '')); }
function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(String(pin), salt, 32).toString('hex')}`;
}
function verifyPinHash(pin, stored) {
  const [saltHex, hashHex] = String(stored || '').split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(pin), Buffer.from(saltHex, 'hex'), expected.length);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function makePinPage(token, withName = false, nameValue = '') {
  const nameField = withName ? `<label for="name">Your name (as registered by the manager)</label>
    <input id="name" name="name" type="text" maxlength="100" autocomplete="name" required value="${escapeHtml(nameValue)}"
      style="display:block;width:100%;padding:13px;margin:12px 0;border:1px solid #cbd5e1;border-radius:10px;font-size:16px">` : '';
  return `<form method="post" action="/scan/pin">
    <input type="hidden" name="token" value="${escapeHtml(token)}">
    ${nameField}
    <label for="pin">Your personal PIN</label>
    <input id="pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]{6,12}" minlength="6" maxlength="12" autocomplete="off" required
      style="display:block;width:100%;padding:13px;margin:12px 0;border:1px solid #cbd5e1;border-radius:10px;font-size:16px">
    <button type="submit">Verify This Browser</button>
  </form>`;
}
function makeLoginPage(token) {
  return `${makePinPage(token, true)}<hr style="margin:22px 0;border:none;border-top:1px solid #e2e8f0"><p style="margin:0 0 6px;color:#475569">First time on this system?</p>${makeEnrollmentPage(token)}`;
}
function makeEnrollmentPage(token) {
  return `<form method="post" action="/scan/enroll">
    <input type="hidden" name="token" value="${escapeHtml(token)}">
    <label for="code">Manager-issued Enrollment Code</label>
    <input id="code" name="code" type="text" minlength="20" maxlength="100" autocomplete="one-time-code" required
      style="display:block;width:100%;padding:13px;margin:12px 0;border:1px solid #cbd5e1;border-radius:10px;font-size:16px">
    <button type="submit">Register This Phone</button>
  </form>`;
}
function readCookie(req, name) {
  const raw = String(req.headers.cookie || '');
  const item = raw.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  if (!item) return null;
  try { return decodeURIComponent(item.slice(name.length + 1)); } catch (_) { return null; }
}
function sha256(value) { return crypto.createHash('sha256').update(String(value)).digest('hex'); }
function setDeviceCookie(res, req, secret) {
  // Secure is enabled automatically for direct HTTPS or explicitly behind a trusted TLS proxy.
  const secure = req.secure === true || PUBLIC_URL.startsWith('https://') || String(process.env.COOKIE_SECURE || '').toLowerCase() === 'true';
  const parts = [
    `qr_device=${encodeURIComponent(secret)}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    'Max-Age=31536000'
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
function authenticateEnrolledDevice(req, userId) {
  const secret = readCookie(req, 'qr_device');
  if (!secret || secret.length < 32 || secret.length > 128) return { ok: false, reason: 'DEVICE_AUTH_REQUIRED' };
  const hash = sha256(secret);
  const device = db.prepare(`SELECT id, user_id, revoked_at FROM devices WHERE device_cookie_hash = ? LIMIT 1`).get(hash);
  if (!device) return { ok: false, reason: 'DEVICE_AUTH_INVALID' };
  if (device.revoked_at) return { ok: false, reason: 'DEVICE_REVOKED' };
  if (Number(device.user_id) !== Number(userId)) return { ok: false, reason: 'DEVICE_AUTH_WRONG_USER' };
  return { ok: true, deviceId: device.id };
}


// Resolve who is scanning. Preferred: the MAC address seen on the local network. Fallback (when the MAC cannot be
// resolved, or it is unknown because the phone uses a randomized/private MAC on this network): the enrolled-device cookie.
async function identifyDevice(req, ip) {
  const macResult = await getMacFromIP(ip);
  if (macResult.mac) {
    const macUser = findUserByMac(macResult.mac);
    if (macUser) return { mode: 'mac_user', user: macUser, mac: macUser.mac, macResult };
  }
  if (ALLOW_COOKIE_FALLBACK) {
    const secret = readCookie(req, 'qr_device');
    if (secret && secret.length >= 32 && secret.length <= 128) {
      const device = db.prepare('SELECT id, user_id, revoked_at FROM devices WHERE device_cookie_hash = ? LIMIT 1').get(sha256(secret));
      if (device) {
        if (device.revoked_at) return { mode: 'revoked', macResult };
        const cookieUser = db.prepare('SELECT id, name, mac FROM users WHERE id = ?').get(device.user_id);
        if (cookieUser) return { mode: 'cookie_user', user: cookieUser, mac: cookieUser.mac, macResult };
      }
    }
  }
  return { mode: macResult.mac ? 'mac_unknown' : 'unresolved', macResult, mac: macResult.mac || null };
}

// Manager-only pages and QR endpoints.
app.get('/admin-qr', requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin-qr.html')));
app.get('/admin-presence', requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin-presence.html')));
app.get('/admin-attendance', requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin-attendance.html')));
app.get('/admin-codes', requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin-codes.html')));
app.get('/enroll.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'enroll.html'));
});
app.get('/api/qr-token', requireAdmin, rateLimit(120), (req, res) => {
  if (!currentToken || Date.now() - tokenCreatedAt >= TOKEN_LIFETIME_MS) generateToken();
  res.json({ expiresIn: Math.max(0, Math.ceil((TOKEN_LIFETIME_MS - (Date.now() - tokenCreatedAt)) / 1000)) });
});
app.get('/api/qr-image', requireAdmin, rateLimit(120), async (req, res, next) => {
  try {
    if (!currentToken || Date.now() - tokenCreatedAt >= TOKEN_LIFETIME_MS) generateToken();
    // When this laptop hosts a hotspot, phones joined to it can only reach the laptop at the hotspot address.
    const phoneIp = SERVER_IP || extraNetworks[0]?.localIp || currentNetwork?.localIp || getFallbackLocalIp();
    if (!PUBLIC_URL && !phoneIp) return res.status(503).json({ success: false, error: 'No network address was found on this laptop. Connect to Wi-Fi or set SERVER_IP.' });
    const qrBase = PUBLIC_URL || `http://${phoneIp}:${PORT}`;
    const qrUrl = `${qrBase}/scan#token=${currentToken}`;
    const imageBuffer = await QRCode.toBuffer(qrUrl, { type: 'png', width: 360, margin: 2, errorCorrectionLevel: 'M' });
    res.type('png').send(imageBuffer);
  } catch (error) { next(error); }
});

// QR token is carried in the URL fragment, which browsers do not send to the server.
// The landing page removes the fragment immediately and submits the token in a POST body.
app.get('/scan', rateLimit(30), (req, res) => {
  res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Attendance</title><body style="font-family:Arial,sans-serif;text-align:center;padding:40px;color:#182230"><p id="msg">Verifying QR code...</p><script>
    const token = new URLSearchParams(location.hash.slice(1)).get('token') || '';
    history.replaceState(null, '', location.pathname);
    fetch('/scan/open', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({token}) })
      .then(async r => { const html = await r.text(); document.open(); document.write(html); document.close(); })
      .catch(() => { document.getElementById('msg').textContent = 'Unable to verify QR code. Please scan again.'; });
  </script></body></html>`);
});

// Public landing page is deliberately read-only. Attendance changes only through POST confirmation.
app.post('/scan/open', rateLimit(30), async (req, res) => {
  const token = String(req.body?.token || '');
  if (!token) return sendResult(res, { title: 'Scan the QR Code Again', message: 'This page cannot be reloaded or reopened. Scan the QR code shown on the screen to continue.', color: '#ca8a04' }, 410);
  if (!isValidToken(token)) return sendResult(res, { title: 'QR Expired', message: 'Scan the currently displayed QR code.', color: '#dc2626' }, 410);
  const session = currentOpenSession();
  if (!session) return sendResult(res, { title: 'Attendance Not Open', message: 'The manager has not started today\'s attendance session.', color: '#dc2626' }, 409);

  const ip = getClientIp(req);
  const id = await identifyDevice(req, ip);
  if (id.mode === 'revoked') {
    return sendResult(res, { title: 'Device Authentication Failed', message: 'This device registration has been revoked. Contact the manager.', color: '#dc2626' }, 403);
  }
  if (id.mode === 'unresolved' || id.mode === 'mac_unknown') {
    recordScan({ mac: id.mac, ip, eventType: id.mode === 'unresolved' ? 'ATTENDANCE' : 'ENROLLMENT', result: id.mode === 'unresolved' ? 'MAC_NOT_RESOLVED' : 'ENROLLMENT_REQUIRED', token });
    if (ALLOW_COOKIE_FALLBACK) {
      return sendResult(res, { title: 'Verify Your Identity', message: 'Enter your name and PIN, or the one-time enrollment code if this is your first time.', color: '#2563eb', action: makeLoginPage(token) });
    }
    if (id.mode === 'unresolved') {
      return sendResult(res, { title: 'Device Verification Unavailable', message: 'The laptop could not identify this phone on the local Wi-Fi network.', color: '#dc2626' }, 403);
    }
    return sendResult(res, { title: 'Device Enrollment', message: 'This phone is not registered yet. Enter the one-time code provided by the manager.', color: '#2563eb', action: makeEnrollmentPage(token) });
  }
  const user = id.user;

  // Cross-browser mode: resolve the enrolled employee by the MAC observed on the local network.
  // MAC addresses can be randomized or spoofed; use managed AP/controller authentication for stronger assurance.

  return sendResult(res, { title: 'Confirm Attendance', message: `Welcome ${user.name}. Press the button below to submit your attendance.`, color: '#2563eb', action: makeScanPage(token) });
});

app.post('/scan/enroll', rateLimit(5), async (req, res) => {
  // The QR token is checked when the landing page is opened. Enrollment itself
  // may take longer than 10 seconds, so authorization here relies on the
  // manager-issued, one-time, expiring enrollment code plus local MAC lookup.
  const token = String(req.body?.token || '');

  const session = currentOpenSession();
  if (!session) return sendResult(res, { title: 'Attendance Not Open', message: 'The manager has not started today\'s attendance session.', color: '#dc2626' }, 409);

  const code = String(req.body?.code || '').trim();
  if (code.length < 20 || code.length > 100) {
    return sendResult(res, { title: 'Invalid Enrollment Code', message: 'Enter the one-time code provided by the manager.', color: '#dc2626' }, 400);
  }

  const hash = crypto.createHash('sha256').update(code).digest('hex');
  const row = db.prepare('SELECT * FROM enrollment_codes WHERE code_hash = ? AND used_at IS NULL').get(hash);
  if (!row || new Date(row.expires_at).getTime() < Date.now()) {
    return sendResult(res, { title: 'Enrollment Code Invalid', message: 'The code is invalid, expired, or already used. Ask the manager for a new code.', color: '#dc2626' }, 400);
  }

  const ip = getClientIp(req);
  const macResult = await getMacFromIP(ip);
  const virtualDevice = !macResult.mac && ALLOW_COOKIE_FALLBACK;
  const enrollMac = macResult.mac || (virtualDevice ? `DEV-${crypto.randomBytes(6).toString('hex').toUpperCase()}` : null);
  if (!enrollMac) {
    recordScan({ ip, eventType: 'ENROLLMENT', result: 'MAC_NOT_RESOLVED', token });
    return sendResult(res, { title: 'Device Verification Unavailable', message: 'The laptop could not identify this phone on the local Wi-Fi network.', color: '#dc2626', details: escapeHtml(macResult.error || '') }, 403);
  }

  const existingUser = virtualDevice ? null : findUserByMac(macResult.mac);
  if (existingUser) {
    return sendResult(res, { title: 'Device Already Registered', message: `This device is already assigned to ${existingUser.name}. Contact the manager if the assignment needs to change.`, color: '#dc2626' }, 409);
  }

  try {
    const enroll = db.transaction(() => {
      const current = db.prepare('SELECT used_at, expires_at FROM enrollment_codes WHERE id = ?').get(row.id);
      if (!current || current.used_at || new Date(current.expires_at).getTime() < Date.now()) {
        throw new Error('Enrollment code has already been used or expired.');
      }

      // Without a MAC address the device is identified by its cookie. If the manager issued the code for an employee
      // who already exists, attach this browser to that employee instead of creating a duplicate.
      let userId;
      const existingEmployee = virtualDevice
        ? (row.employee_ref ? db.prepare('SELECT id FROM users WHERE employee_ref = ?').get(row.employee_ref) : null)
          || db.prepare('SELECT id FROM users WHERE lower(name) = lower(?)').get(row.employee_name)
        : null;
      if (existingEmployee) {
        userId = Number(existingEmployee.id);
      } else {
        const inserted = db.prepare('INSERT INTO users (name, mac, employee_ref) VALUES (?, ?, ?)').run(row.employee_name, enrollMac, row.employee_ref || null);
        userId = Number(inserted.lastInsertRowid);
        if (!virtualDevice) linkMacToUser(enrollMac, userId);
      }
      const deviceSecret = crypto.randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO devices (user_id, device_cookie_hash) VALUES (?, ?)').run(userId, sha256(deviceSecret));
      db.prepare('UPDATE enrollment_codes SET used_at = ? WHERE id = ? AND used_at IS NULL').run(isoNow(), row.id);
      audit('ENROLLMENT', 'DEVICE_ENROLLED_VIA_QR', { userId, mac: enrollMac, employeeRef: row.employee_ref });
      recordScan({ userId, mac: enrollMac, ip, eventType: 'ENROLLMENT', result: 'DEVICE_ENROLLED', token });
      return { userId: userId, deviceSecret, name: row.employee_name };
    });

    const enrolled = enroll();
    setDeviceCookie(res, req, enrolled.deviceSecret);

    // Enrollment can take longer than the 10-second QR lifetime. Issue a fresh token for the confirmation form.
    if (!currentToken || Date.now() - tokenCreatedAt >= TOKEN_LIFETIME_MS) generateToken();
    return sendResult(res, {
      title: 'Enrollment Successful',
      message: `${enrolled.name}, your phone is now registered. Continue to confirm attendance.`,
      color: '#16a34a',
      action: makeScanPage(currentToken)
    }, 201);
  } catch (error) {
    console.error('[ENROLLMENT]', error);
    if (String(error.code).includes('SQLITE_CONSTRAINT')) {
      return sendResult(res, { title: 'Device Already Registered', message: 'This phone MAC address is already registered to an employee.', color: '#dc2626' }, 409);
    }
    return sendResult(res, { title: 'Enrollment Failed', message: error.message || 'Could not register this phone.', color: '#dc2626' }, 409);
  }
});
app.post('/scan/pin', rateLimit(8), async (req, res) => {
  // The PIN step can take longer than the 10-second QR lifetime, so like enrollment it relies on the PIN plus the
  // MAC observed on the local network, and then issues a fresh token for the confirmation form.
  if (!currentOpenSession(ensureCurrentSession())) return sendResult(res, { title: 'Attendance Not Open', message: 'The manager has not started today\'s attendance session.', color: '#dc2626' }, 409);
  const ip = getClientIp(req);
  const macResult = await getMacFromIP(ip);
  let user = macResult.mac ? findUserByMac(macResult.mac) : null;
  const needName = !user;
  const nameInput = String(req.body?.name || '').trim().slice(0, 100);
  if (!user) {
    if (!ALLOW_COOKIE_FALLBACK) {
      if (!macResult.mac) {
        recordScan({ ip, eventType: 'PIN', result: 'MAC_NOT_RESOLVED' });
        return sendResult(res, { title: 'Device Verification Unavailable', message: 'The laptop could not resolve this phone on the local Wi-Fi network.', color: '#dc2626', details: escapeHtml(macResult.error || '') }, 403);
      }
      recordScan({ mac: macResult.mac, ip, eventType: 'PIN', result: 'DEVICE_NOT_REGISTERED' });
      return sendResult(res, { title: 'Device Not Registered', message: 'Ask the manager to enroll this phone before recording attendance.', color: '#dc2626' }, 403);
    }
    // MAC unavailable or unknown: identify the employee by registered name, then prove it with the PIN below.
    const candidates = nameInput ? db.prepare('SELECT id, name, mac FROM users WHERE lower(name) = lower(?)').all(nameInput) : [];
    if (candidates.length !== 1) {
      recordScan({ ip, eventType: 'PIN', result: 'PIN_WRONG' });
      if (!currentToken || Date.now() - tokenCreatedAt >= TOKEN_LIFETIME_MS) generateToken();
      return sendResult(res, { title: 'Wrong Name or PIN', message: 'Check your name and PIN and try again.', color: '#dc2626', action: makePinPage(currentToken, true, nameInput) }, 401);
    }
    user = candidates[0];
  }
  const mac = user.mac;
  const row = db.prepare('SELECT pin_hash, pin_failed, pin_locked_until FROM users WHERE id = ?').get(user.id);
  if (!row?.pin_hash) {
    return sendResult(res, { title: 'No PIN Set', message: 'Ask the manager to set a PIN for you.', color: '#dc2626' }, 403);
  }
  if (db.prepare('SELECT 1 FROM devices WHERE user_id = ? AND revoked_at IS NOT NULL LIMIT 1').get(user.id)) {
    recordScan({ userId: user.id, mac, ip, eventType: 'PIN', result: 'DEVICE_REVOKED' });
    return sendResult(res, { title: 'Device Authentication Failed', message: 'This device registration has been revoked. Contact the manager.', color: '#dc2626' }, 403);
  }
  if (row.pin_locked_until && new Date(row.pin_locked_until).getTime() > Date.now()) {
    recordScan({ userId: user.id, mac, ip, eventType: 'PIN', result: 'PIN_LOCKED' });
    return sendResult(res, { title: 'Too Many Attempts', message: 'PIN entry is locked for a while. Try again later or contact the manager.', color: '#dc2626' }, 429);
  }
  const pin = String(req.body?.pin || '');
  if (!validPinFormat(pin) || !verifyPinHash(pin, row.pin_hash)) {
    const failed = Number(row.pin_failed || 0) + 1;
    const lock = failed >= PIN_MAX_FAILURES ? new Date(Date.now() + PIN_LOCK_MS).toISOString() : null;
    db.prepare('UPDATE users SET pin_failed = ?, pin_locked_until = ? WHERE id = ?').run(lock ? 0 : failed, lock, user.id);
    recordScan({ userId: user.id, mac, ip, eventType: 'PIN', result: lock ? 'PIN_LOCKED' : 'PIN_WRONG' });
    if (!currentToken || Date.now() - tokenCreatedAt >= TOKEN_LIFETIME_MS) generateToken();
    return sendResult(res, { title: lock ? 'Too Many Attempts' : 'Wrong PIN', message: lock ? 'PIN entry is locked for 15 minutes.' : 'The PIN is not correct. Try again.', color: '#dc2626', action: lock ? undefined : makePinPage(currentToken, needName, nameInput) }, lock ? 429 : 401);
  }
  const deviceSecret = crypto.randomBytes(32).toString('base64url');
  db.transaction(() => {
    db.prepare('UPDATE users SET pin_failed = 0, pin_locked_until = NULL WHERE id = ?').run(user.id);
    db.prepare('INSERT INTO devices (user_id, device_cookie_hash) VALUES (?, ?)').run(user.id, sha256(deviceSecret));
    recordScan({ userId: user.id, mac, ip, eventType: 'PIN', result: 'BROWSER_VERIFIED' });
    audit('ENROLLMENT', 'BROWSER_VERIFIED_BY_PIN', { userId: user.id, mac });
  })();
  setDeviceCookie(res, req, deviceSecret);
  if (!currentToken || Date.now() - tokenCreatedAt >= TOKEN_LIFETIME_MS) generateToken();
  return sendResult(res, { title: 'Browser Verified', message: `${user.name}, this browser is now verified. Press the button to confirm attendance.`, color: '#16a34a', action: makeScanPage(currentToken) }, 200);
});
app.post('/scan/confirm', rateLimit(12), async (req, res) => {
  const ip = getClientIp(req);
  const token = String(req.body?.token || '');
  if (!isValidToken(token)) return sendResult(res, { title: 'QR Expired', message: 'Scan the latest QR code and confirm again.', color: '#dc2626' }, 410);
  const date = ensureCurrentSession();
  const session = currentOpenSession(date);
  if (!session) return sendResult(res, { title: 'Attendance Not Open', message: 'The manager has not started today\'s attendance session.', color: '#dc2626' }, 409);
  const id = await identifyDevice(req, ip);
  if (id.mode === 'revoked') {
    return sendResult(res, { title: 'Device Authentication Failed', message: 'This device registration has been revoked. Contact the manager.', color: '#dc2626' }, 403);
  }
  if (id.mode === 'unresolved' || id.mode === 'mac_unknown') {
    recordScan({ mac: id.mac, ip, eventType: 'ATTENDANCE', result: id.mode === 'unresolved' ? 'MAC_NOT_RESOLVED' : 'DEVICE_NOT_REGISTERED', token });
    if (ALLOW_COOKIE_FALLBACK) {
      return sendResult(res, { title: 'Verify Your Identity', message: 'Enter your name and PIN, or the one-time enrollment code if this is your first time.', color: '#2563eb', action: makeLoginPage(token) }, 401);
    }
    if (id.mode === 'unresolved') {
      return sendResult(res, { title: 'Device Verification Unavailable', message: 'The laptop could not resolve this phone on the local Wi-Fi network.', color: '#dc2626', details: escapeHtml(id.macResult.error || '') }, 403);
    }
    return sendResult(res, { title: 'Device Not Registered', message: 'Ask the manager to enroll this phone before recording attendance.', color: '#dc2626', details: `MAC: ${escapeHtml(id.mac)}` }, 403);
  }
  const user = id.user;
  const mac = id.mac;
  if (id.mode === 'mac_user') {
    const deviceAuth = authenticateEnrolledDevice(req, user.id);
    if (!deviceAuth.ok) {
      recordScan({ userId: user.id, mac, ip, eventType: 'ATTENDANCE', result: deviceAuth.reason, token });
      const pinRow = db.prepare('SELECT pin_hash FROM users WHERE id = ?').get(user.id);
      if ((deviceAuth.reason === 'DEVICE_AUTH_REQUIRED' || deviceAuth.reason === 'DEVICE_AUTH_INVALID') && pinRow?.pin_hash) {
        return sendResult(res, { title: 'Verify This Browser', message: `Welcome ${user.name}. This browser is new to the system. Enter your personal PIN once to continue.`, color: '#2563eb', action: makePinPage(token) }, 401);
      }
      const message = deviceAuth.reason === 'DEVICE_REVOKED'
        ? 'This device registration has been revoked. Contact the manager.'
        : deviceAuth.reason === 'DEVICE_AUTH_REQUIRED'
          ? 'This browser is not authenticated as an enrolled device. Use the browser that completed device enrollment or contact the manager.'
          : 'This device could not be authenticated. Contact the manager.';
      return sendResult(res, { title: 'Device Authentication Failed', message, color: '#dc2626' }, 403);
    }
  }
  // Resolve every registered MAC (primary or linked private MAC) to one employee,
  // then require the HttpOnly enrollment credential for that same employee.
  // The database UNIQUE(user_id, date) constraint is the final concurrency guard.
  try {
    let message;
    let title;
    let color;
    let result;
    const now = new Date();
    const checkInIso = now.toISOString();
    const localTime = getLocalTime(now);
    const transaction = db.transaction(() => {
      const inserted = db.prepare(`
        INSERT INTO attendance (user_id, session_id, date, check_in, ip, mac, status)
        VALUES (?, ?, ?, ?, ?, ?, 'PRESENT')
        ON CONFLICT(user_id, date) DO NOTHING
      `).run(user.id, session.id, date, checkInIso, ip, mac);
      if (inserted.changes === 1) {
        result = 'CHECK_IN'; title = `Welcome ${user.name}`; message = `Attendance recorded at ${localTime}`; color = '#16a34a';
        hrSync.enqueue(user.id, now); // delivered to the HR backend in the background; saved atomically with the attendance row
      } else {
        result = 'ALREADY_REGISTERED'; title = 'Already Registered Today'; message = 'Your attendance has already been recorded for today.'; color = '#ca8a04';
      }
      recordScan({ userId: user.id, mac, ip, eventType: 'ATTENDANCE', result, token });
      // Verified check-in time for this device today (kept even if the first
      // network sighting happened earlier; never overwritten once set).
      db.prepare(`
        INSERT INTO daily_presence (date, mac, user_id, first_seen_at, last_seen_at, check_in_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(date, mac) DO UPDATE SET
          user_id=COALESCE(excluded.user_id, daily_presence.user_id),
          first_seen_at=COALESCE(daily_presence.first_seen_at, excluded.first_seen_at),
          last_seen_at=COALESCE(daily_presence.last_seen_at, excluded.last_seen_at),
          check_in_at=COALESCE(daily_presence.check_in_at, excluded.check_in_at)
      `).run(date, mac, user.id, networkObservedAt || checkInIso, networkObservedAt || checkInIso, checkInIso);
    });
    transaction.immediate();
    if (result === 'CHECK_IN') hrSync.kick();
    return sendResult(res, { title, message, color, details: `Attendance date: ${date}` }, result === 'ALREADY_REGISTERED' ? 409 : 200);
  } catch (error) {
    console.error('[SCAN]', error);
    return sendResult(res, { title: 'Attendance Error', message: 'Could not safely save attendance. Contact the manager.', color: '#dc2626' }, 500);
  }
});

// Manager APIs.
app.get('/api/network', requireAdmin, rateLimit(), (req, res) => {
  const ageMs = networkLastSuccess ? Date.now() - networkLastSuccess : null;
  const evidenceStatus = !networkLastSuccess || lastNetworkScanError ? 'unknown' : ageMs > NETWORK_SNAPSHOT_MAX_AGE_MS ? 'stale' : 'arp_neighbor_scan';
  res.json({
    connectedCount: connectedMACs.size,
    network: currentNetwork,
    gatewayMAC,
    evidenceStatus,
    evidence: 'Windows IPv4 neighbor/ARP scan on the active local network',
    scanMode: networkScanMode,
    lastSuccessfulScan: networkLastSuccess ? new Date(networkLastSuccess).toISOString() : null,
    lastObservedAt: networkObservedAt,
    lastScanError: lastNetworkScanError,
    devices: Array.from(connectedMACs.entries()).map(([mac, ip]) => ({ ip, mac, status: evidenceStatus }))
  });
});
app.get('/api/my-mac', rateLimit(10), async (req, res) => {
  const ip = getClientIp(req);
  const result = await getMacFromIP(ip);
  if (!result.mac) return res.status(404).json({ success: false, ip, mac: null, error: result.error, evidence: 'network_scan_unavailable' });
  res.json({ ip, mac: result.mac, evidence: result.evidence, warning: 'MAC/ARP is a supporting network signal, not strong identity authentication.' });
});
app.post('/api/register', requireAdmin, rateLimit(30), (req, res) => {
  const name = String(req.body?.name || '').trim();
  const mac = normalizeMac(req.body?.mac);
  const employeeRef = req.body?.employeeRef ? String(req.body.employeeRef).trim().slice(0, 100) : null;
  if (!name || name.length > 100 || !mac) return res.status(400).json({ success: false, error: 'Provide a name (1-100 characters) and a valid MAC address.' });
  try {
    const register = db.transaction(() => {
      const info = db.prepare('INSERT INTO users (name, mac, employee_ref) VALUES (?, ?, ?)').run(name, mac, employeeRef);
      linkMacToUser(mac, Number(info.lastInsertRowid));
      audit(ADMIN_USER, 'DEVICE_REGISTERED', { userId: Number(info.lastInsertRowid), mac });
      return info;
    });
    const info = register.immediate();
    return res.status(201).json({ success: true, user: { id: Number(info.lastInsertRowid), name, mac } });
  } catch (error) {
    if (String(error.code).includes('SQLITE_CONSTRAINT')) return res.status(409).json({ success: false, error: 'This MAC address is already registered.' });
    throw error;
  }
});
app.post('/api/enrollment-codes', requireAdmin, rateLimit(30), (req, res) => {
  const employeeName = String(req.body?.name || '').trim();
  const employeeRef = req.body?.employeeRef ? String(req.body.employeeRef).trim().slice(0, 100) : null;
  if (!employeeName || employeeName.length > 100) return res.status(400).json({ success: false, error: 'A valid employee name is required.' });
  const code = crypto.randomBytes(18).toString('base64url');
  const codeHash = crypto.createHash('sha256').update(code).digest('hex');
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
  db.prepare('INSERT INTO enrollment_codes (code_hash, employee_name, employee_ref, expires_at) VALUES (?, ?, ?, ?)').run(codeHash, employeeName, employeeRef, expiresAt);
  audit(ADMIN_USER, 'ENROLLMENT_CODE_ISSUED', { employeeRef });
  res.status(201).json({ success: true, code, expiresAt, note: 'Show this one-time code only to the intended employee.' });
});
app.post('/api/enroll', rateLimit(5), async (req, res) => {
  const code = String(req.body?.code || '');
  if (code.length < 20 || code.length > 100) return res.status(400).json({ success: false, error: 'Invalid enrollment code.' });
  const hash = crypto.createHash('sha256').update(code).digest('hex');
  const row = db.prepare('SELECT * FROM enrollment_codes WHERE code_hash = ? AND used_at IS NULL').get(hash);
  if (!row || new Date(row.expires_at).getTime() < Date.now()) return res.status(400).json({ success: false, error: 'Enrollment code is invalid, expired, or already used.' });
  const ip = getClientIp(req);
  const macResult = await getMacFromIP(ip);
  if (!macResult.mac) return res.status(403).json({ success: false, error: 'Could not verify this device on the local Wi-Fi network.', detail: macResult.error });
  try {
    const enroll = db.transaction(() => {
      const current = db.prepare('SELECT used_at FROM enrollment_codes WHERE id = ?').get(row.id);
      if (!current || current.used_at) throw new Error('Enrollment code has already been used.');
      const inserted = db.prepare('INSERT INTO users (name, mac, employee_ref) VALUES (?, ?, ?)').run(row.employee_name, macResult.mac, row.employee_ref || null);
      linkMacToUser(macResult.mac, Number(inserted.lastInsertRowid));
      const deviceSecret = crypto.randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO devices (user_id, device_cookie_hash) VALUES (?, ?)').run(Number(inserted.lastInsertRowid), sha256(deviceSecret));
      db.prepare('UPDATE enrollment_codes SET used_at = ? WHERE id = ? AND used_at IS NULL').run(isoNow(), row.id);
      audit('ENROLLMENT', 'DEVICE_ENROLLED', { userId: Number(inserted.lastInsertRowid), mac: macResult.mac, employeeRef: row.employee_ref });
      return { userId: Number(inserted.lastInsertRowid), deviceSecret };
    });
    const enrolled = enroll();
    setDeviceCookie(res, req, enrolled.deviceSecret);
    res.status(201).json({ success: true, userId: enrolled.userId, name: row.employee_name, mac: macResult.mac, deviceBinding: 'httpOnly_cookie', warning: 'Cookie binding and MAC are supplementary signals, not strong identity proof. Use HTTPS outside an isolated demo.' });
  } catch (error) {
    if (String(error.code).includes('SQLITE_CONSTRAINT')) return res.status(409).json({ success: false, error: 'This phone MAC is already registered.' });
    return res.status(409).json({ success: false, error: error.message });
  }
});
app.get('/api/users', requireAdmin, rateLimit(), (req, res) => {
  const users = db.prepare('SELECT id, name, mac, employee_ref, created_at, CASE WHEN pin_hash IS NULL THEN 0 ELSE 1 END AS has_pin FROM users ORDER BY name').all();
  res.json({ total: users.length, users });
});
app.delete('/api/users/:id', requireAdmin, rateLimit(20), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ success: false, error: 'Invalid employee.' });
  const user = db.prepare('SELECT id, name, mac, employee_ref FROM users WHERE id = ?').get(id);
  if (!user) return res.status(404).json({ success: false, error: 'Employee not found.' });
  // Removes the employee and everything the QR application holds about them. The HR Back-End keeps its own records.
  db.transaction(() => {
    for (const table of ['attendance', 'hr_outbox', 'devices', 'daily_presence', 'device_sightings']) {
      db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id);
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    audit(ADMIN_USER, 'USER_REMOVED', { userId: id, name: user.name, mac: user.mac, employeeRef: user.employee_ref });
  }).immediate();
  res.json({ success: true });
});
app.post('/api/users/:id/pin', requireAdmin, rateLimit(30), (req, res) => {
  const id = Number(req.params.id);
  const pin = String(req.body?.pin || '');
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ success: false, error: 'Invalid employee.' });
  if (!validPinFormat(pin)) return res.status(400).json({ success: false, error: 'The PIN must be 6 to 12 digits.' });
  const info = db.prepare('UPDATE users SET pin_hash = ?, pin_failed = 0, pin_locked_until = NULL WHERE id = ?').run(hashPin(pin), id);
  if (!info.changes) return res.status(404).json({ success: false, error: 'Employee not found.' });
  audit(ADMIN_USER, 'PIN_SET', { userId: id });
  res.json({ success: true });
});
app.post('/api/users/:id/employee-ref', requireAdmin, rateLimit(30), (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId < 1) return res.status(400).json({ success: false, error: 'Invalid user ID.' });
  const employeeRef = String(req.body?.employeeRef ?? '').trim();
  if (employeeRef.length > 100) return res.status(400).json({ success: false, error: 'HR Machine ID must be at most 100 characters.' });
  const result = db.prepare('UPDATE users SET employee_ref = ? WHERE id = ?').run(employeeRef || null, userId);
  if (!result.changes) return res.status(404).json({ success: false, error: 'Employee not found.' });
  audit(ADMIN_USER, 'EMPLOYEE_REF_SET', { userId, employeeRef: employeeRef || null });
  hrSync.kick();
  res.json({ success: true, userId, employeeRef: employeeRef || null });
});
app.get('/api/hr-sync/status', requireAdmin, rateLimit(), (req, res) => res.json({ success: true, ...hrSync.status() }));
app.post('/api/hr-sync/retry', requireAdmin, rateLimit(10), (req, res) => {
  const requeued = hrSync.retryRejected();
  hrSync.kick();
  res.json({ success: true, requeued });
});
app.get('/api/users/:id/devices', requireAdmin, rateLimit(), (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId < 1) return res.status(400).json({ success: false, error: 'Invalid user ID.' });
  const user = db.prepare('SELECT id, name FROM users WHERE id = ?').get(userId);
  if (!user) return res.status(404).json({ success: false, error: 'Employee not found.' });
  const devices = db.prepare(`
    SELECT id, user_id, revoked_at, created_at,
      CASE WHEN revoked_at IS NULL THEN 'ACTIVE' ELSE 'REVOKED' END AS status,
      CASE WHEN device_cookie_hash IS NULL THEN 0 ELSE 1 END AS has_credential
    FROM devices WHERE user_id = ? ORDER BY id DESC
  `).all(userId);
  res.json({ success: true, user, total: devices.length, devices });
});
app.post('/api/devices/:id/revoke', requireAdmin, rateLimit(20), (req, res) => {
  const deviceId = Number(req.params.id);
  if (!Number.isInteger(deviceId) || deviceId < 1) return res.status(400).json({ success: false, error: 'Invalid device ID.' });
  const reason = String(req.body?.reason || '').trim().slice(0, 200) || null;
  const revoke = db.transaction(() => {
    const device = db.prepare('SELECT id, user_id, revoked_at FROM devices WHERE id = ?').get(deviceId);
    if (!device) return { status: 'NOT_FOUND' };
    if (device.revoked_at) return { status: 'ALREADY_REVOKED', device };
    const revokedAt = isoNow();
    const result = db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(revokedAt, deviceId);
    if (result.changes !== 1) return { status: 'ALREADY_REVOKED', device };
    audit(ADMIN_USER, 'DEVICE_REVOKED', { deviceId, userId: device.user_id, reason });
    return { status: 'REVOKED', deviceId, userId: device.user_id, revokedAt };
  });
  const result = revoke.immediate();
  if (result.status === 'NOT_FOUND') return res.status(404).json({ success: false, error: 'Device not found.' });
  if (result.status === 'ALREADY_REVOKED') return res.status(409).json({ success: false, error: 'Device is already revoked.', deviceId });
  return res.json({ success: true, ...result });
});
app.post('/api/start-day', requireAdmin, rateLimit(20), (req, res) => {
  const date = ensureCurrentSession();
  audit(ADMIN_USER, 'SESSION_STARTED', { date, source: 'manager_api' });
  res.json({ success: true, date });
});
app.post('/api/end-day', requireAdmin, rateLimit(20), (req, res) => {
  const date = getLocalDate();
  const result = db.prepare("UPDATE sessions SET status = 'CLOSED' WHERE date = ? AND status = 'OPEN'").run(date);
  if (!result.changes) return res.status(409).json({ success: false, error: 'There is no open session for today.', date });
  audit(ADMIN_USER, 'SESSION_ENDED', { date });
  res.json({ success: true, date });
});
app.get('/api/attendance/today', requireAdmin, rateLimit(), (req, res) => {
  const date = ensureCurrentSession();
  const session = db.prepare('SELECT id, status FROM sessions WHERE date = ?').get(date);
  const rows = db.prepare(`SELECT u.name, a.mac, a.ip, a.check_in, p.first_seen_at, p.last_seen_at FROM attendance a JOIN users u ON u.id = a.user_id LEFT JOIN daily_presence p ON p.date = a.date AND p.mac = a.mac WHERE a.date = ? ORDER BY a.check_in ASC`).all(date).map(row => ({ ...row, check_in: toCairoIso(row.check_in), first_seen_at: toCairoIso(row.first_seen_at), last_seen_at: toCairoIso(row.last_seen_at) }));
  res.json({ date, sessionStatus: session ? session.status : 'NOT_STARTED', total: db.prepare('SELECT COUNT(*) AS count FROM users').get().count, present: rows.length, attendance: rows });
});
function toCairoIso(utcValue) {
  if (!utcValue) return null;
  const date = new Date(utcValue);
  if (Number.isNaN(date.getTime())) return utcValue;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const v = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  const offsetParts = new Intl.DateTimeFormat('en-US', { timeZone: BUSINESS_TIME_ZONE, timeZoneName: 'longOffset' }).formatToParts(date);
  const offset = (offsetParts.find(part => part.type === 'timeZoneName')?.value || 'GMT+02:00').replace('GMT', '').replace('UTC', '') || '+00:00';
  return `${v.year}-${v.month}-${v.day}T${v.hour}:${v.minute}:${v.second}.${ms}${offset}`;
}
// Simple per-employee table: when each registered employee showed up on the network
// (first/last seen) and when they checked in. All times are plain Cairo HH:MM:SS.
app.get('/api/attendance-table', requireAdmin, rateLimit(), (req, res) => {
  const date = req.query.date === undefined ? getLocalDate() : String(req.query.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
  const hhmmss = iso => {
    if (!iso) return null;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : getLocalTime(d);
  };
  const rows = db.prepare(`
    SELECT u.name,
      (SELECT MIN(d.first_seen_at) FROM daily_presence d WHERE d.user_id = u.id AND d.date = ?) AS first_seen_at,
      (SELECT MAX(d.last_seen_at) FROM daily_presence d WHERE d.user_id = u.id AND d.date = ?) AS last_seen_at,
      (SELECT a.check_in FROM attendance a WHERE a.user_id = u.id AND a.date = ?) AS check_in
    FROM users u ORDER BY u.name
  `).all(date, date, date).map(row => ({
    name: row.name,
    first_seen: hhmmss(row.first_seen_at),
    last_seen: hhmmss(row.last_seen_at),
    check_in: hhmmss(row.check_in),
    state: row.check_in ? 'CHECKED_IN' : (row.first_seen_at ? 'ON_NETWORK_NOT_CHECKED_IN' : 'NOT_SEEN')
  }));
  res.json({ date, timeZone: BUSINESS_TIME_ZONE, employees: rows });
});
app.get('/api/wifi/presence', requireAdmin, rateLimit(), (req, res) => {
  const today = getLocalDate();
  const rows = db.prepare(`
    SELECT u.id AS user_id, u.name, u.mac,
      (SELECT MIN(d.first_seen_at) FROM daily_presence d WHERE d.user_id = u.id AND d.date = ?) AS first_seen_at,
      (SELECT MAX(d.last_seen_at) FROM daily_presence d WHERE d.user_id = u.id AND d.date = ?) AS last_seen_at,
      CASE WHEN EXISTS (SELECT 1 FROM device_sightings s WHERE s.user_id = u.id AND s.status = 'ONLINE') THEN 'ONLINE' ELSE 'OFFLINE' END AS status
    FROM users u
    ORDER BY u.name
  `).all(today, today);
  const registeredMacs = new Set(db.prepare('SELECT mac FROM users').all().map(row => row.mac));
  const unassignedDevices = Array.from(connectedMACs.entries())
    .filter(([mac]) => !registeredMacs.has(mac)).map(([mac, ip]) => ({ mac, ip, status: 'UNASSIGNED' }));
  const ageMs = networkLastSuccess ? Date.now() - networkLastSuccess : null;
  res.json({
    monitoredBy: 'Active local IPv4 network using Windows neighbor/ARP discovery',
    network: currentNetwork,
    scanMode: networkScanMode,
    timeZone: BUSINESS_TIME_ZONE,
    scanIntervalMs: NETWORK_SCAN_INTERVAL_MS,
    lastSuccessfulScan: networkLastSuccess ? toCairoIso(new Date(networkLastSuccess).toISOString()) : null,
    lastObservedAt: networkObservedAt ? toCairoIso(networkObservedAt) : null,
    scanStatus: lastNetworkScanError ? 'ERROR' : (ageMs !== null && ageMs <= NETWORK_SNAPSHOT_MAX_AGE_MS ? 'OK' : 'STALE'),
    lastScanError: lastNetworkScanError,
    offlineMeaning: 'The device was absent from a successful scan of the active local network.',
    devices: rows.map(row => ({
      ...row,
      first_seen_at: toCairoIso(row.first_seen_at),
      last_seen_at: toCairoIso(row.last_seen_at)
    })),
    unassignedDevices
  });
});

app.get('/api/device-sightings', requireAdmin, rateLimit(), (req, res) => {
  const rows = db.prepare(`SELECT s.mac, s.user_id, COALESCE(u.name, 'Unassigned') AS name,
    s.first_seen_at, s.last_seen_at, s.status
    FROM device_sightings s LEFT JOIN users u ON u.id = s.user_id
    ORDER BY s.last_seen_at DESC`).all();
  res.json({
    timeZone: BUSINESS_TIME_ZONE,
    total: rows.length,
    devices: rows.map(row => ({
      ...row,
      first_seen_at: toCairoIso(row.first_seen_at),
      last_seen_at: toCairoIso(row.last_seen_at)
    }))
  });
});

function presenceRows(date) {
  return db.prepare(`SELECT p.date, p.mac, p.user_id, COALESCE(u.name, 'Unassigned') AS name,
    p.first_seen_at, p.last_seen_at, p.check_in_at
    FROM daily_presence p LEFT JOIN users u ON u.id = p.user_id
    WHERE p.date = ? ORDER BY COALESCE(p.first_seen_at, p.check_in_at)`).all(date).map(row => {
    const seen = row.first_seen_at ? Date.parse(row.first_seen_at) : NaN;
    const checked = row.check_in_at ? Date.parse(row.check_in_at) : NaN;
    return {
      ...row,
      first_seen_at: toCairoIso(row.first_seen_at),
      last_seen_at: toCairoIso(row.last_seen_at),
      check_in_at: toCairoIso(row.check_in_at),
      minutes_seen_before_check_in: Number.isNaN(seen) || Number.isNaN(checked) ? null : Math.round((checked - seen) / 60000),
      state: !row.check_in_at ? (row.user_id ? 'SEEN_NOT_CHECKED_IN' : 'UNASSIGNED_DEVICE') : (row.first_seen_at ? 'CHECKED_IN' : 'CHECKED_IN_NOT_SEEN')
    };
  });
}
app.get('/api/presence/today', requireAdmin, rateLimit(), (req, res) => {
  const date = getLocalDate();
  const rows = presenceRows(date);
  res.json({ date, timeZone: BUSINESS_TIME_ZONE, total: rows.length, devices: rows });
});
app.get('/api/presence/history', requireAdmin, rateLimit(), (req, res) => {
  const date = req.query.date === undefined ? getLocalDate() : String(req.query.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ success: false, error: 'date must be YYYY-MM-DD.' });
  const rows = presenceRows(date);
  res.json({ date, timeZone: BUSINESS_TIME_ZONE, total: rows.length, devices: rows });
});

app.get('/api/users/:id/wifi-report', requireAdmin, rateLimit(), (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId < 1) return res.status(400).json({ success: false, error: 'Invalid employee ID.' });
  const user = db.prepare('SELECT id, name, mac FROM users WHERE id = ?').get(userId);
  if (!user) return res.status(404).json({ success: false, error: 'Employee not found.' });
  const devices = db.prepare(`SELECT mac, first_seen_at, last_seen_at, status
    FROM device_sightings WHERE user_id = ? ORDER BY first_seen_at`).all(userId);
  res.json({
    user,
    timeZone: BUSINESS_TIME_ZONE,
    devices: devices.map(device => ({
      ...device,
      first_seen_at: toCairoIso(device.first_seen_at),
      last_seen_at: toCairoIso(device.last_seen_at)
    }))
  });
});

app.get('/api/attendance/history', requireAdmin, rateLimit(), (req, res) => {
  const days = db.prepare(`SELECT s.date, s.status AS sessionStatus, COUNT(a.id) AS present, (SELECT COUNT(*) FROM users) AS total, COALESCE(json_group_array(CASE WHEN a.id IS NOT NULL THEN json_object('name',u.name,'mac',a.mac,'ip',a.ip,'check_in',a.check_in) END),'[]') AS attendanceJson FROM sessions s LEFT JOIN attendance a ON a.session_id=s.id LEFT JOIN users u ON u.id=a.user_id GROUP BY s.id ORDER BY s.date DESC LIMIT 30`).all();
  res.json({ history: days.map(day => ({ date: day.date, sessionStatus: day.sessionStatus, total: day.total, present: day.present, attendance: JSON.parse(day.attendanceJson).filter(Boolean).map(entry => ({ ...entry, check_in: toCairoIso(entry.check_in) })) })) });
});
app.get('/api/audit/recent', requireAdmin, rateLimit(), (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  res.json({ events: db.prepare('SELECT actor, action, details, created_at FROM audit_log ORDER BY id DESC LIMIT ?').all(limit) });
});

// Read-only QR scan history. The token itself and its fingerprint are never exposed.
app.get('/api/scan-events/recent', requireAdmin, rateLimit(), (req, res) => {
  const rawLimit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
    return res.status(400).json({ success: false, error: 'limit must be an integer between 1 and 200.' });
  }

  const conditions = [];
  const params = [];
  if (req.query.userId !== undefined) {
    const userId = Number(req.query.userId);
    if (!Number.isInteger(userId) || userId < 1) {
      return res.status(400).json({ success: false, error: 'userId must be a positive integer.' });
    }
    conditions.push('user_id = ?');
    params.push(userId);
  }
  if (req.query.eventType !== undefined) {
    const eventType = String(req.query.eventType).trim().toUpperCase();
    if (!['ATTENDANCE', 'ENROLLMENT'].includes(eventType)) {
      return res.status(400).json({ success: false, error: 'eventType must be ATTENDANCE or ENROLLMENT.' });
    }
    conditions.push('event_type = ?');
    params.push(eventType);
  }
  if (req.query.result !== undefined) {
    const result = String(req.query.result).trim().toUpperCase();
    if (!/^[A-Z0-9_]{2,64}$/.test(result)) {
      return res.status(400).json({ success: false, error: 'result contains invalid characters.' });
    }
    conditions.push('result = ?');
    params.push(result);
  }
  if (req.query.beforeId !== undefined) {
    const beforeId = Number(req.query.beforeId);
    if (!Number.isInteger(beforeId) || beforeId < 1) {
      return res.status(400).json({ success: false, error: 'beforeId must be a positive integer.' });
    }
    conditions.push('id < ?');
    params.push(beforeId);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const events = db.prepare(`SELECT id, user_id, mac, ip, event_type, result, created_at
    FROM scan_events ${where} ORDER BY id DESC LIMIT ?`).all(...params, rawLimit);
  res.json({ success: true, count: events.length, limit: rawLimit, events });
});
app.get('/health', (req, res) => res.json({ success: true, serverIP: SERVER_IP || extraNetworks[0]?.localIp || currentNetwork?.localIp || null, network: currentNetwork, port: PORT, module: 'qr-attendance', version: 3, publicUrl: PUBLIC_URL || null }));

app.use((err, req, res, next) => {
  console.error('[HTTP_ERROR]', err && err.stack ? err.stack : err);
  if (res.headersSent) return next(err);
  res.status(500).json({ success: false, error: 'An internal server error occurred.' });
});

let tokenTimer;
let networkTimer;
let server;
function scheduleNextNetworkScan() {
  if (shuttingDown) return;
  // Schedule the next scan only after the previous one finishes. This keeps
  // the configured interval as a minimum delay and prevents timer overlap.
  networkTimer = setTimeout(async () => {
    await scanNetwork();
    scheduleNextNetworkScan();
  }, NETWORK_SCAN_INTERVAL_MS);
}
function start() {
  ensureCurrentSession();
  console.log(`[SESSION] Automatic attendance day enabled (${BUSINESS_TIME_ZONE}); current date: ${getLocalDate()}`);
  generateToken();
  hrSync.start();
  scanNetwork().finally(scheduleNextNetworkScan);
  tokenTimer = setInterval(generateToken, TOKEN_LIFETIME_MS);
  const rolloverTimer = setInterval(() => {
    try {
      const date = ensureCurrentSession();
      if (!currentOpenSession(date)) console.error(`[SESSION] Failed to ensure open session for ${date}`);
    } catch (error) { console.error('[SESSION_ROLLOVER]', error); }
  }, SESSION_ROLLOVER_INTERVAL_MS);
  rolloverTimer.unref();
  ensureFirewallRule().catch(() => {});
  startTunnel();
  server = app.listen(PORT, '0.0.0.0', () => {
    console.log('QR Attendance Module v2.1 is running.');
    console.log(`Local attendance QR page: http://localhost:${PORT}/admin-qr`);
    console.log(`Local code generator page: http://localhost:${PORT}/admin-codes`);
    console.log(`Phone scan URL base: ${PUBLIC_URL || `http://${SERVER_IP || currentNetwork?.localIp || getFallbackLocalIp() || 'auto-detected-local-ip'}:${PORT}`}`);
    console.log(ALLOW_COOKIE_FALLBACK ? '[IDENTITY] MAC lookup first; falls back to enrolled-device cookie or name + PIN when the MAC cannot be resolved.' : '[IDENTITY] MAC-only mode (ALLOW_COOKIE_FALLBACK=false).');
    console.log(`Database: ${DB_PATH}`);
    console.log('Manager Basic Auth is enabled. Configure ADMIN_USER and ADMIN_PASSWORD.');
  });
}
function shutdown() {
  shuttingDown = true;
  clearInterval(tokenTimer); clearTimeout(networkTimer); hrSync.stop(); stopTunnel();
  console.log('\nShutting down QR Attendance Module...');
  if (server) server.close(() => { try { db.close(); } catch (_) {} process.exit(0); });
  else { try { db.close(); } catch (_) {} process.exit(0); }
}
if (require.main === module) start();
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { hashPin, hrSync, localDateTimeToUtcIso, toCairoIso, app, db, normalizeMac, normalizeIp, isIpInCidr, parseArpOutput, getMacFromIP, findUserByMac, recordNetworkSnapshot, scanNetwork, generateToken, isValidToken };
