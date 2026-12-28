'use strict';

/**
 * Forwards QR check-ins to the HR backend (POST /api/integrations/qr/punch) and the employees' Wi-Fi
 * presence (first/last time their phone was seen on the building Wi-Fi) to POST /api/integrations/qr/presence.
 *
 * Every confirmed scan is first saved in a local outbox table in the same SQLite
 * transaction as the attendance row, then delivered in the background. If the HR
 * backend is down or unreachable the punch simply stays PENDING and is retried
 * with a growing delay, so no attendance is lost. The HR backend ignores
 * duplicates, which makes retries safe.
 *
 * The HR employee is identified by users.employee_ref = the employee's
 * "Machine ID" in the HR system (the same ID used on the fingerprint device).
 */

const MAX_BATCH = 20;
const MAX_ROUNDS = 50;
const REQUEST_TIMEOUT_MS = 10_000;
const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 5 * 60_000;
// The HR backend answers these when the punch itself is wrong (unknown/inactive
// employee, invalid body). Retrying cannot fix it until HR data changes, so the
// row is parked as REJECTED and can be re-queued by the manager.
const REJECT_STATUSES = new Set([400, 404, 409, 422]);
const PRESENCE_BATCH = 500; // the HR backend accepts at most 500 entries per request

/** Wall-clock time in the business time zone as YYYY-MM-DDTHH:mm:ss (what the HR backend stores). */
function localDateTime(at, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(at);
  const v = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${v.year}-${v.month}-${v.day}T${v.hour}:${v.minute}:${v.second}`;
}

function errorDetail(text) {
  if (!text) return '';
  try {
    const body = JSON.parse(text);
    return String(body.message || body.error || text).slice(0, 300);
  } catch (_) {
    return String(text).slice(0, 300);
  }
}

function createHrSync({
  db,
  timeZone,
  baseUrl,
  apiKey,
  intervalMs = 10_000,
  presenceIntervalMs = 30_000,
  fetchImpl = globalThis.fetch,
  logger = console,
  clock = () => new Date()
}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS hr_outbox (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      punched_at TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'CHECK_IN',
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'REJECTED')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      last_error TEXT,
      created_at TEXT NOT NULL,
      sent_at TEXT,
      UNIQUE (user_id, punched_at, type)
    );
    CREATE INDEX IF NOT EXISTS idx_hr_outbox_due ON hr_outbox(status, next_attempt_at);
  `);

  const endpoint = baseUrl ? `${String(baseUrl).replace(/\/+$/, '')}/api/integrations/qr/punch` : '';
  const presenceEndpoint = baseUrl ? `${String(baseUrl).replace(/\/+$/, '')}/api/integrations/qr/presence` : '';
  const configured = Boolean(endpoint && apiKey && typeof fetchImpl === 'function');
  const iso = () => clock().toISOString();

  const insertStmt = db.prepare(`INSERT OR IGNORE INTO hr_outbox (user_id, punched_at, type, next_attempt_at, created_at)
    VALUES (?, ?, 'CHECK_IN', ?, ?)`);
  const dueStmt = db.prepare(`
    SELECT o.id, o.user_id, o.punched_at, o.type, o.attempts, u.employee_ref
    FROM hr_outbox o JOIN users u ON u.id = o.user_id
    WHERE o.status = 'PENDING' AND o.next_attempt_at <= ?
      AND u.employee_ref IS NOT NULL AND u.employee_ref <> ''
    ORDER BY o.id ASC LIMIT ?`);
  const sentStmt = db.prepare(`UPDATE hr_outbox SET status = 'SENT', sent_at = ?, last_error = NULL, attempts = attempts + 1 WHERE id = ?`);
  const rejectStmt = db.prepare(`UPDATE hr_outbox SET status = 'REJECTED', last_error = ?, attempts = attempts + 1 WHERE id = ?`);
  const retryStmt = db.prepare(`UPDATE hr_outbox SET attempts = attempts + 1, next_attempt_at = ?, last_error = ? WHERE id = ?`);

  let timer = null;
  let presenceTimer = null;
  let flushing = false;
  let presenceFlushing = false;
  let presenceFailing = false;
  let presenceLastPushAt = null;
  let presenceError = null;
  // What the HR backend already has for today (key -> "first|last"). Only changes are sent. It is rebuilt after a
  // restart, which is safe because the backend merges (earliest first-seen, latest last-seen).
  const sentPresence = new Map();

  /** Call inside the same transaction that inserts the attendance row. */
  function enqueue(userId, at = clock()) {
    const nowIso = iso();
    insertStmt.run(userId, localDateTime(at, timeZone), nowIso, nowIso);
  }

  function markRetry(row, message) {
    const delay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.min(row.attempts, 10));
    retryStmt.run(new Date(clock().getTime() + delay).toISOString(), message, row.id);
    logger.warn(`[HR-SYNC] will retry (${message})`);
    return 'RETRY';
  }

  async function sendOne(row) {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
        body: JSON.stringify({ machineId: row.employee_ref, timestamp: row.punched_at, type: row.type }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
    } catch (error) {
      return markRetry(row, `Cannot reach the HR backend: ${error?.cause?.code || error?.message || error}`);
    }

    if (response.ok) {
      sentStmt.run(iso(), row.id);
      let outcome = '';
      try { outcome = (await response.json()).outcome || ''; } catch (_) { /* body is informational only */ }
      logger.log(`[HR-SYNC] sent check-in for HR machine ID ${row.employee_ref} at ${row.punched_at}${outcome ? ` (${outcome})` : ''}`);
      return 'SENT';
    }

    const detail = errorDetail(await response.text().catch(() => ''));
    const message = `HTTP ${response.status}${detail ? `: ${detail}` : ''}`;
    if (REJECT_STATUSES.has(response.status)) {
      rejectStmt.run(message, row.id);
      logger.error(`[HR-SYNC] REJECTED by HR backend for machine ID ${row.employee_ref}: ${message}`);
      return 'REJECTED';
    }
    // 401/403 = wrong API key, 429/5xx = temporary: keep the punch and try again later.
    return markRetry(row, message);
  }

  /** Delivers due punches. Stops at the first temporary failure so a down backend is not hammered. */
  async function flush() {
    if (!configured) return { skipped: 'not_configured' };
    if (flushing) return { skipped: 'busy' };
    flushing = true;
    const result = { sent: 0, rejected: 0, retry: 0 };
    try {
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        const rows = dueStmt.all(iso(), MAX_BATCH);
        for (const row of rows) {
          const outcome = await sendOne(row);
          if (outcome === 'SENT') result.sent += 1;
          else if (outcome === 'REJECTED') result.rejected += 1;
          else { result.retry += 1; return result; }
        }
        if (rows.length < MAX_BATCH) break;
      }
      return result;
    } finally {
      flushing = false;
    }
  }

  /**
   * Sends today's Wi-Fi first/last seen per employee (identified by HR Machine ID) when it changed.
   * The device keeps "last seen" frozen once the phone leaves the Wi-Fi, so HR can tell online from offline by
   * how recent it is.
   */
  async function flushPresence() {
    if (!configured) return { skipped: 'not_configured' };
    if (presenceFlushing) return { skipped: 'busy' };
    presenceFlushing = true;
    try {
      const date = localDateTime(clock(), timeZone).slice(0, 10);
      for (const key of [...sentPresence.keys()]) if (!key.startsWith(`${date}|`)) sentPresence.delete(key);

      const rows = db.prepare(`
        SELECT u.employee_ref AS machine_id, MIN(d.first_seen_at) AS first_seen_at, MAX(d.last_seen_at) AS last_seen_at
        FROM daily_presence d JOIN users u ON u.id = d.user_id
        WHERE d.date = ? AND u.employee_ref IS NOT NULL AND u.employee_ref <> '' AND d.first_seen_at IS NOT NULL
        GROUP BY u.employee_ref`).all(date);

      const pending = [];
      for (const row of rows) {
        const first = localDateTime(new Date(row.first_seen_at), timeZone);
        const last = row.last_seen_at ? localDateTime(new Date(row.last_seen_at), timeZone) : first;
        const fingerprint = `${first}|${last}`;
        const key = `${date}|${row.machine_id}`;
        if (sentPresence.get(key) !== fingerprint) {
          pending.push({ key, fingerprint, entry: { machineId: row.machine_id, firstSeenAt: first, lastSeenAt: last } });
        }
      }

      let sent = 0;
      for (let i = 0; i < pending.length; i += PRESENCE_BATCH) {
        const chunk = pending.slice(i, i + PRESENCE_BATCH);
        let response;
        try {
          response = await fetchImpl(presenceEndpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
            body: JSON.stringify({ entries: chunk.map(item => item.entry) }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
          });
        } catch (error) {
          presenceError = `Cannot reach the HR backend: ${error?.cause?.code || error?.message || error}`;
          if (!presenceFailing) logger.warn(`[HR-SYNC] Wi-Fi presence not delivered (${presenceError}); will retry`);
          presenceFailing = true;
          return { sent, error: presenceError };
        }
        if (!response.ok) {
          presenceError = `HTTP ${response.status}: ${errorDetail(await response.text().catch(() => ''))}`;
          if (!presenceFailing) logger.warn(`[HR-SYNC] Wi-Fi presence rejected (${presenceError}); will retry`);
          presenceFailing = true;
          return { sent, error: presenceError };
        }
        let body = {};
        try { body = await response.json(); } catch (_) { /* informational */ }
        if (body.unknownDevices > 0) {
          logger.warn(`[HR-SYNC] ${body.unknownDevices} employee(s) have a Machine ID the HR system does not know; their Wi-Fi presence was ignored.`);
        }
        for (const item of chunk) sentPresence.set(item.key, item.fingerprint);
        sent += chunk.length;
      }
      if (presenceFailing) logger.log('[HR-SYNC] Wi-Fi presence delivery recovered');
      presenceFailing = false;
      presenceError = null;
      if (sent > 0) presenceLastPushAt = iso();
      return { sent };
    } finally {
      presenceFlushing = false;
    }
  }

  // Wi-Fi presence goes first: the HR backend judges lateness from the earlier of the first Wi-Fi sighting and the
  // punch, so the sighting must already be there when the check-in arrives.
  function kick() {
    if (!configured) return;
    setImmediate(() => {
      flushPresence()
        .catch(error => logger.error('[HR-SYNC]', error))
        .then(() => flush())
        .catch(error => logger.error('[HR-SYNC]', error));
    });
  }

  function start() {
    if (!configured) {
      logger.warn('[HR-SYNC] DISABLED: set QR_API_KEY (same value as on the HR backend) to send QR check-ins to HR.');
      return;
    }
    logger.log(`[HR-SYNC] sending QR check-ins to ${endpoint}`);
    timer = setInterval(() => { flush().catch(error => logger.error('[HR-SYNC]', error)); }, intervalMs);
    timer.unref();
    presenceTimer = setInterval(() => { flushPresence().catch(error => logger.error('[HR-SYNC]', error)); }, presenceIntervalMs);
    presenceTimer.unref();
    logger.log(`[HR-SYNC] sending Wi-Fi presence to ${presenceEndpoint}`);
    kick();
    setImmediate(() => { flushPresence().catch(error => logger.error('[HR-SYNC]', error)); });
  }

  function stop() {
    if (timer) clearInterval(timer);
    if (presenceTimer) clearInterval(presenceTimer);
    timer = null;
    presenceTimer = null;
  }

  function status() {
    const counts = { PENDING: 0, SENT: 0, REJECTED: 0 };
    for (const row of db.prepare('SELECT status, COUNT(*) AS count FROM hr_outbox GROUP BY status').all()) counts[row.status] = row.count;
    const waitingForLink = db.prepare(`SELECT COUNT(*) AS count FROM hr_outbox o JOIN users u ON u.id = o.user_id
      WHERE o.status = 'PENDING' AND (u.employee_ref IS NULL OR u.employee_ref = '')`).get().count;
    const problems = db.prepare(`SELECT o.id, u.name, u.employee_ref, o.punched_at, o.status, o.attempts, o.last_error
      FROM hr_outbox o JOIN users u ON u.id = o.user_id
      WHERE o.status <> 'SENT' ORDER BY o.id DESC LIMIT 20`).all()
      .map(row => ({
        ...row,
        last_error: row.last_error || (!row.employee_ref && row.status === 'PENDING' ? 'No HR Machine ID linked to this employee yet.' : null)
      }));
    return {
      configured, endpoint: configured ? endpoint : null,
      pending: counts.PENDING, sent: counts.SENT, rejected: counts.REJECTED, waitingForLink, problems,
      presence: { lastPushAt: presenceLastPushAt, error: presenceError, employeesTracked: sentPresence.size }
    };
  }

  /** Re-queues punches the HR backend rejected (e.g. after HR fixed the employee's Machine ID). */
  function retryRejected() {
    const result = db.prepare(`UPDATE hr_outbox SET status = 'PENDING', next_attempt_at = ?, last_error = NULL WHERE status = 'REJECTED'`).run(iso());
    return result.changes;
  }

  return { enqueue, flush, flushPresence, kick, start, stop, status, retryRejected, isConfigured: () => configured };
}

module.exports = { createHrSync, localDateTime };
