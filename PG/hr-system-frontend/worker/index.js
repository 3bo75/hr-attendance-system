import {
  constantTimeEqualStrings,
  hashPassword,
  signJwt,
  verifyJwt,
  verifyPassword,
} from './crypto.js';
import {
  cairoCurrentYearMonth,
  cairoNowDateTime,
  cairoToday,
  firstDayOfCurrentMonth,
  isValidDate,
  isValidYearMonth,
  minutesBetween,
  monthEnd,
  monthStart,
  normalizeDateTime,
} from './dates.js';
import {
  HttpError,
  calculateSalary,
  checkLeaveBalance,
  getCheckInCodes,
  getLeaveBalance,
  mapAttendance,
  mapAttendanceLog,
  mapLeave,
  mapPermission,
  mapPresence,
  mapSetting,
  mapTransaction,
  mapUser,
  mergeWifiPresence,
  recordByDays,
  recordPunch,
  recordTransaction,
} from './services.js';

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

function errorResponse(status, error, message, extraHeaders = {}) {
  return jsonResponse(
    {
      timestamp: new Date().toISOString(),
      status,
      error,
      message,
    },
    status,
    extraHeaders
  );
}

function corsHeadersFor(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return {};
  const allowed = (env.CORS_ORIGINS || 'http://localhost:5173,https://hr-system-frontend.asamy-net1.workers.dev')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!allowed.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-API-Key',
    Vary: 'Origin',
  };
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, 'Bad Request', 'Malformed request: invalid JSON body');
  }
}

function parsePositiveId(raw, label = 'id') {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new HttpError(400, 'Bad Request', `Invalid ${label}: ${raw}`);
  }
  return n;
}

function requireNonBlank(val, field) {
  if (typeof val !== 'string' || val.trim() === '') {
    throw new HttpError(400, 'Bad Request', `${field}: must not be blank`);
  }
  return val.trim();
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function verifyApiKey(provided, expected) {
  if (!expected || expected.trim() === '' || !provided || !constantTimeEqualStrings(provided, expected)) {
    throw new HttpError(403, 'Forbidden', 'You do not have permission to perform this action');
  }
}

async function authenticate(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    throw new HttpError(401, 'Unauthorized', 'Authentication required');
  }
  const token = authHeader.slice(7).trim();
  if (!token || !env.JWT_SECRET) {
    throw new HttpError(401, 'Unauthorized', 'Invalid or missing token');
  }
  let claims;
  try {
    claims = await verifyJwt(token, env.JWT_SECRET);
  } catch {
    claims = null;
  }
  if (!claims) {
    throw new HttpError(401, 'Unauthorized', 'Invalid or expired token');
  }
  const user = await env.DB.prepare('SELECT * FROM users WHERE LOWER(email) = ?')
    .bind(String(claims.sub).trim().toLowerCase())
    .first();
  if (!user || !user.is_active) {
    throw new HttpError(401, 'Unauthorized', 'Invalid credentials or inactive account');
  }
  return user;
}

function requireRole(user, role) {
  if (user.role !== role) {
    throw new HttpError(403, 'Forbidden', 'You do not have permission to perform this action');
  }
}

function dateRangeParams(url) {
  const fromParam = url.searchParams.get('from');
  const toParam = url.searchParams.get('to');
  const from = fromParam || firstDayOfCurrentMonth();
  const to = toParam || cairoToday();
  if (!isValidDate(from) || !isValidDate(to)) {
    throw new HttpError(400, 'Bad Request', 'from and to must be YYYY-MM-DD dates');
  }
  return { from, to };
}

function yearMonthParam(url) {
  const m = url.searchParams.get('month');
  if (!m) return cairoCurrentYearMonth();
  if (!isValidYearMonth(m)) {
    throw new HttpError(400, 'Bad Request', 'month must be in yyyy-MM format');
  }
  return m;
}

async function getAttendanceList(db, userId, from, to) {
  const user = await db.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first();
  if (!user) throw new HttpError(404, 'Not Found', `User not found: ${userId}`);
  const { results } = await db
    .prepare(
      `SELECT * FROM attendances
       WHERE user_id = ? AND punch_time >= ? AND punch_time <= ?
       ORDER BY punch_time ASC`
    )
    .bind(userId, `${from}T00:00:00`, `${to}T23:59:59`)
    .all();
  return results.map(mapAttendance);
}

async function getDailySummary(db, userId, from, to) {
  const punches = await getAttendanceList(db, userId, from, to);
  const byDay = new Map();
  for (const p of punches) {
    const day = p.timestamp.slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(p);
  }
  const summary = [];
  for (const [date, list] of [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const checkIns = list.filter((a) => a.type === 'CHECK_IN').map((a) => a.timestamp).sort();
    const checkOuts = list.filter((a) => a.type === 'CHECK_OUT').map((a) => a.timestamp).sort();
    const firstCheckIn = checkIns.length > 0 ? checkIns[0] : null;
    const lastCheckOut = checkOuts.length > 0 ? checkOuts[checkOuts.length - 1] : null;
    const workedMinutes =
      firstCheckIn && lastCheckOut && lastCheckOut > firstCheckIn
        ? minutesBetween(firstCheckIn, lastCheckOut)
        : null;
    const lateMinutes = list.reduce(
      (max, a) => (a.isLate && a.lateMinutes > max ? a.lateMinutes : max),
      0
    );
    summary.push({
      date,
      firstCheckIn,
      lastCheckOut,
      workedMinutes,
      isLate: lateMinutes > 0,
      lateMinutes,
    });
  }
  return summary;
}

async function getPresenceList(db, userId, from, to) {
  const user = await db.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first();
  if (!user) throw new HttpError(404, 'Not Found', `User not found: ${userId}`);
  const { results } = await db
    .prepare(
      `SELECT * FROM wifi_presence
       WHERE user_id = ? AND presence_date >= ? AND presence_date <= ?
       ORDER BY presence_date ASC`
    )
    .bind(userId, from, to)
    .all();
  return results.map(mapPresence);
}

function validateSettingValue(key, raw) {
  const value = requireNonBlank(raw, 'value');
  switch (key) {
    case 'WORK_START_TIME': {
      const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59 || (m[3] && Number(m[3]) > 59)) {
        throw new HttpError(400, 'Bad Request', `Invalid value for ${key}: ${value}`);
      }
      return value;
    }
    case 'LATE_DEDUCTION_DAYS':
    case 'LATE_LONG_DEDUCTION_DAYS': {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new HttpError(400, 'Bad Request', `Invalid value for ${key}: ${value}`);
      if (n < 0) throw new HttpError(400, 'Bad Request', `${key} must not be negative`);
      return value;
    }
    case 'LATE_LONG_THRESHOLD_MINUTES': {
      if (!/^-?\d+$/.test(value)) throw new HttpError(400, 'Bad Request', `Invalid value for ${key}: ${value}`);
      if (Number.parseInt(value, 10) < 0) throw new HttpError(400, 'Bad Request', `${key} must not be negative`);
      return value;
    }
    case 'ADMS_CHECK_IN_CODES': {
      const parts = value.split(',').map((s) => s.trim()).filter(Boolean);
      for (const p of parts) {
        if (!/^-?\d+$/.test(p)) throw new HttpError(400, 'Bad Request', `Invalid value for ${key}: ${value}`);
      }
      return value;
    }
    default:
      return value;
  }
}

async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const db = env.DB;

  // ---- Auth ----
  if (path === '/api/auth/login' && method === 'POST') {
    const body = await readJson(request);
    const errors = [];
    if (typeof body.email !== 'string' || body.email.trim() === '') errors.push('email: must not be blank');
    else if (!isValidEmail(body.email)) errors.push('email: must be a well-formed email address');
    if (typeof body.password !== 'string' || body.password.trim() === '') errors.push('password: must not be blank');
    if (errors.length > 0) throw new HttpError(400, 'Bad Request', errors.join('; '));

    const email = body.email.trim().toLowerCase();
    const user = await db.prepare('SELECT * FROM users WHERE LOWER(email) = ?').bind(email).first();
    if (!user || !user.is_active) {
      throw new HttpError(401, 'Unauthorized', 'Invalid credentials or inactive account');
    }

    const check = await verifyPassword(body.password, user.password);
    if (check.legacyBcrypt) {
      throw new HttpError(
        400,
        'Bad Request',
        'Account migrated from local MySQL. Please ask HR to reset your password in Edit Employee.'
      );
    }
    if (!check.ok) {
      throw new HttpError(401, 'Unauthorized', 'Invalid credentials or inactive account');
    }

    const token = await signJwt(user, env.JWT_SECRET);
    return jsonResponse({ token, tokenType: 'Bearer', user: mapUser(user) });
  }

  // ---- Server-to-server Integrations (X-API-Key) ----
  if (path === '/api/integrations/qr/punch' && method === 'POST') {
    verifyApiKey(request.headers.get('X-API-Key'), env.QR_API_KEY);
    const body = await readJson(request);
    const machineId = requireNonBlank(body.machineId, 'machineId');
    const user = await db.prepare('SELECT * FROM users WHERE machine_id = ?').bind(machineId).first();
    if (!user) throw new HttpError(404, 'Not Found', `No employee is linked to machine ID ${machineId}`);
    if (!user.is_active) throw new HttpError(400, 'Bad Request', 'Employee is inactive');

    const timestamp = body.timestamp ? normalizeDateTime(body.timestamp) : cairoNowDateTime();
    if (!timestamp) throw new HttpError(400, 'Bad Request', 'Invalid timestamp format');
    const type = body.type || 'CHECK_IN';
    if (type !== 'CHECK_IN' && type !== 'CHECK_OUT') {
      throw new HttpError(400, 'Bad Request', 'Invalid attendance type');
    }

    const outcome = await recordPunch(db, machineId, timestamp, type, 'QR');
    return jsonResponse(
      { outcome, employeeName: user.full_name, timestamp, type },
      outcome === 'RECORDED' ? 201 : 200
    );
  }

  if (path === '/api/integrations/qr/presence' && method === 'POST') {
    verifyApiKey(request.headers.get('X-API-Key'), env.QR_API_KEY);
    const body = await readJson(request);
    if (!Array.isArray(body.entries) || body.entries.length === 0 || body.entries.length > 500) {
      throw new HttpError(400, 'Bad Request', 'entries must contain between 1 and 500 items');
    }
    let updated = 0;
    let unknownDevices = 0;
    for (const e of body.entries) {
      const machineId = requireNonBlank(e.machineId, 'machineId');
      const first = normalizeDateTime(e.firstSeenAt);
      if (!first) throw new HttpError(400, 'Bad Request', 'firstSeenAt is required');
      const parsedLast = e.lastSeenAt ? normalizeDateTime(e.lastSeenAt) : first;
      const last = parsedLast && parsedLast >= first ? parsedLast : first;
      const user = await db.prepare('SELECT * FROM users WHERE machine_id = ?').bind(machineId).first();
      if (!user || !user.is_active) {
        unknownDevices++;
        continue;
      }
      await mergeWifiPresence(db, user.id, first, last);
      updated++;
    }
    return jsonResponse({ updated, unknownDevices });
  }

  if (path === '/api/integrations/device/punches' && method === 'POST') {
    verifyApiKey(request.headers.get('X-API-Key'), env.DEVICE_API_KEY);
    const body = await readJson(request);
    if (!Array.isArray(body.entries) || body.entries.length === 0 || body.entries.length > 500) {
      throw new HttpError(400, 'Bad Request', 'entries must contain between 1 and 500 items');
    }
    const checkInCodes = await getCheckInCodes(db);
    const normalized = body.entries
      .map((e) => {
        const machineId = requireNonBlank(e.machineId, 'machineId');
        const ts = normalizeDateTime(e.timestamp);
        if (!ts) throw new HttpError(400, 'Bad Request', 'Invalid punch timestamp');
        const code = e.punchCode !== null && e.punchCode !== undefined ? Number(e.punchCode) : 0;
        return { machineId, timestamp: ts, punchCode: code };
      })
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    let recorded = 0;
    let duplicates = 0;
    let rejected = 0;
    const unknown = new Set();
    for (const e of normalized) {
      const type = checkInCodes.has(e.punchCode) ? 'CHECK_IN' : 'CHECK_OUT';
      const outcome = await recordPunch(db, e.machineId, e.timestamp, type, 'DEVICE');
      if (outcome === 'RECORDED') recorded++;
      else if (outcome === 'DUPLICATE') duplicates++;
      else {
        rejected++;
        unknown.add(e.machineId);
      }
    }
    return jsonResponse({ recorded, duplicates, rejected, unknownMachineIds: [...unknown].sort() });
  }

  // ---- Authenticated routes ----
  const me = await authenticate(request, env);

  // Users
  if (path === '/api/users/me' && method === 'GET') {
    return jsonResponse(mapUser(me));
  }

  if (path === '/api/users/me/password' && method === 'PUT') {
    const body = await readJson(request);
    const currentPassword = requireNonBlank(body.currentPassword, 'currentPassword');
    const newPassword = requireNonBlank(body.newPassword, 'newPassword');
    const confirmNewPassword = requireNonBlank(body.confirmNewPassword, 'confirmNewPassword');
    if (newPassword.length < 8) {
      throw new HttpError(400, 'Bad Request', 'newPassword: must be at least 8 characters');
    }
    if (newPassword !== confirmNewPassword) {
      throw new HttpError(400, 'Bad Request', 'New password and confirmation do not match');
    }
    const check = await verifyPassword(currentPassword, me.password);
    if (!check.ok) {
      throw new HttpError(400, 'Bad Request', 'Current password is incorrect');
    }
    if (currentPassword === newPassword) {
      throw new HttpError(400, 'Bad Request', 'New password must be different from the current password');
    }
    const newHash = await hashPassword(newPassword);
    await db.prepare('UPDATE users SET password = ? WHERE id = ?').bind(newHash, me.id).run();
    return new Response(null, { status: 204 });
  }

  if (path === '/api/users' && method === 'GET') {
    requireRole(me, 'HR');
    const { results } = await db.prepare('SELECT * FROM users ORDER BY id ASC').all();
    return jsonResponse(results.map(mapUser));
  }

  if (path === '/api/users' && method === 'POST') {
    requireRole(me, 'HR');
    const body = await readJson(request);
    const fullName = requireNonBlank(body.fullName, 'fullName');
    const rawEmail = requireNonBlank(body.email, 'email');
    if (!isValidEmail(rawEmail)) throw new HttpError(400, 'Bad Request', 'email: invalid format');
    const email = rawEmail.toLowerCase();
    const password = requireNonBlank(body.password, 'password');
    if (password.length < 8) throw new HttpError(400, 'Bad Request', 'password: must be at least 8 characters');

    const baseSalary = Number(body.baseSalary);
    if (!Number.isFinite(baseSalary) || baseSalary < 0) {
      throw new HttpError(400, 'Bad Request', 'baseSalary must be >= 0');
    }
    const monthlyLeaveDays = Number(body.monthlyLeaveDays);
    if (!Number.isInteger(monthlyLeaveDays) || monthlyLeaveDays < 0 || monthlyLeaveDays > 31) {
      throw new HttpError(400, 'Bad Request', 'monthlyLeaveDays must be between 0 and 31');
    }
    const workDaysPerWeek = Number(body.workDaysPerWeek);
    if (!Number.isInteger(workDaysPerWeek) || workDaysPerWeek < 1 || workDaysPerWeek > 7) {
      throw new HttpError(400, 'Bad Request', 'workDaysPerWeek must be between 1 and 7');
    }
    if (body.role !== 'HR' && body.role !== 'EMPLOYEE') {
      throw new HttpError(400, 'Bad Request', 'role must be HR or EMPLOYEE');
    }

    const existingEmail = await db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').bind(email).first();
    if (existingEmail) throw new HttpError(400, 'Bad Request', `Email already in use: ${email}`);

    const machineId =
      typeof body.machineId === 'string' && body.machineId.trim() !== '' ? body.machineId.trim() : null;
    if (machineId) {
      const existingMachine = await db.prepare('SELECT id FROM users WHERE machine_id = ?').bind(machineId).first();
      if (existingMachine) {
        throw new HttpError(400, 'Bad Request', `Machine ID already linked to another user: ${machineId}`);
      }
    }

    const jobTitle =
      typeof body.jobTitle === 'string' && body.jobTitle.trim() !== '' ? body.jobTitle.trim() : null;
    const passwordHash = await hashPassword(password);

    const created = await db
      .prepare(
        `INSERT INTO users (machine_id, full_name, email, password, base_salary, role, job_title, work_days_per_week, monthly_leave_days, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1) RETURNING *`
      )
      .bind(machineId, fullName, email, passwordHash, baseSalary, body.role, jobTitle, workDaysPerWeek, monthlyLeaveDays)
      .first();
    return jsonResponse(mapUser(created), 201);
  }

  let match = /^\/api\/users\/(\d+)$/.exec(path);
  if (match) {
    requireRole(me, 'HR');
    const id = parsePositiveId(match[1]);
    const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    if (!user) throw new HttpError(404, 'Not Found', `User not found: ${id}`);

    if (method === 'GET') {
      return jsonResponse(mapUser(user));
    }

    if (method === 'PUT') {
      const body = await readJson(request);
      if (id === me.id && (body.isActive === false || (body.role !== undefined && body.role !== null && body.role !== 'HR'))) {
        throw new HttpError(400, 'Bad Request', 'You cannot deactivate your own account or remove your own HR role');
      }

      const fullName =
        body.fullName !== undefined && body.fullName !== null ? requireNonBlank(body.fullName, 'fullName') : user.full_name;
      const jobTitle = body.jobTitle !== undefined ? (body.jobTitle === '' ? null : body.jobTitle) : user.job_title;

      let baseSalary = Number(user.base_salary);
      if (body.baseSalary !== undefined && body.baseSalary !== null) {
        baseSalary = Number(body.baseSalary);
        if (!Number.isFinite(baseSalary) || baseSalary < 0) {
          throw new HttpError(400, 'Bad Request', 'baseSalary must be >= 0');
        }
      }

      let monthlyLeaveDays = Number(user.monthly_leave_days);
      if (body.monthlyLeaveDays !== undefined && body.monthlyLeaveDays !== null) {
        monthlyLeaveDays = Number(body.monthlyLeaveDays);
        if (!Number.isInteger(monthlyLeaveDays) || monthlyLeaveDays < 0 || monthlyLeaveDays > 31) {
          throw new HttpError(400, 'Bad Request', 'monthlyLeaveDays must be between 0 and 31');
        }
      }

      let workDaysPerWeek = Number(user.work_days_per_week);
      if (body.workDaysPerWeek !== undefined && body.workDaysPerWeek !== null) {
        workDaysPerWeek = Number(body.workDaysPerWeek);
        if (!Number.isInteger(workDaysPerWeek) || workDaysPerWeek < 1 || workDaysPerWeek > 7) {
          throw new HttpError(400, 'Bad Request', 'workDaysPerWeek must be between 1 and 7');
        }
      }

      let role = user.role;
      if (body.role !== undefined && body.role !== null) {
        if (body.role !== 'HR' && body.role !== 'EMPLOYEE') {
          throw new HttpError(400, 'Bad Request', 'role must be HR or EMPLOYEE');
        }
        role = body.role;
      }

      const isActive =
        body.isActive !== undefined && body.isActive !== null ? (body.isActive ? 1 : 0) : user.is_active;

      let machineId = user.machine_id;
      if (body.machineId !== undefined && body.machineId !== null) {
        machineId = typeof body.machineId === 'string' && body.machineId.trim() !== '' ? body.machineId.trim() : null;
        if (machineId && machineId !== user.machine_id) {
          const dup = await db.prepare('SELECT id FROM users WHERE machine_id = ?').bind(machineId).first();
          if (dup) {
            throw new HttpError(400, 'Bad Request', `Machine ID already linked to another user: ${machineId}`);
          }
        }
      }

      let passwordHash = user.password;
      if (typeof body.password === 'string' && body.password.trim() !== '') {
        if (body.password.length < 8) {
          throw new HttpError(400, 'Bad Request', 'password: must be at least 8 characters');
        }
        passwordHash = await hashPassword(body.password);
      }

      const updated = await db
        .prepare(
          `UPDATE users SET full_name = ?, job_title = ?, base_salary = ?, monthly_leave_days = ?,
           work_days_per_week = ?, role = ?, is_active = ?, machine_id = ?, password = ?
           WHERE id = ? RETURNING *`
        )
        .bind(fullName, jobTitle, baseSalary, monthlyLeaveDays, workDaysPerWeek, role, isActive, machineId, passwordHash, id)
        .first();
      return jsonResponse(mapUser(updated));
    }
  }

  // Settings
  if (path === '/api/settings' && method === 'GET') {
    requireRole(me, 'HR');
    const { results } = await db.prepare('SELECT * FROM system_settings ORDER BY id ASC').all();
    return jsonResponse(results.map(mapSetting));
  }

  match = /^\/api\/settings\/([^/]+)$/.exec(path);
  if (match && method === 'PUT') {
    requireRole(me, 'HR');
    const key = decodeURIComponent(match[1]);
    const existing = await db.prepare('SELECT * FROM system_settings WHERE setting_key = ?').bind(key).first();
    if (!existing) throw new HttpError(404, 'Not Found', `System setting not found: ${key}`);
    const body = await readJson(request);
    const val = validateSettingValue(key, body.value);
    const updated = await db
      .prepare('UPDATE system_settings SET setting_value = ? WHERE setting_key = ? RETURNING *')
      .bind(val, key)
      .first();
    return jsonResponse(mapSetting(updated));
  }

  // Attendance
  if (path === '/api/attendance' && method === 'GET') {
    requireRole(me, 'HR');
    const { from, to } = dateRangeParams(url);
    const { results } = await db
      .prepare(
        `SELECT a.*, u.machine_id, u.full_name
         FROM attendances a
         JOIN users u ON u.id = a.user_id
         WHERE a.punch_time >= ? AND a.punch_time <= ?
         ORDER BY a.punch_time DESC`
      )
      .bind(`${from}T00:00:00`, `${to}T23:59:59`)
      .all();
    return jsonResponse(results.map(mapAttendanceLog));
  }

  if (path === '/api/attendance/me' && method === 'GET') {
    const { from, to } = dateRangeParams(url);
    return jsonResponse(await getAttendanceList(db, me.id, from, to));
  }

  if (path === '/api/attendance/me/daily' && method === 'GET') {
    const { from, to } = dateRangeParams(url);
    return jsonResponse(await getDailySummary(db, me.id, from, to));
  }

  if (path === '/api/attendance/me/presence' && method === 'GET') {
    const { from, to } = dateRangeParams(url);
    return jsonResponse(await getPresenceList(db, me.id, from, to));
  }

  if (path === '/api/attendance/presence' && method === 'GET') {
    requireRole(me, 'HR');
    const date = url.searchParams.get('date') || cairoToday();
    if (!isValidDate(date)) throw new HttpError(400, 'Bad Request', 'date must be YYYY-MM-DD');

    const { results: presenceRows } = await db
      .prepare('SELECT * FROM wifi_presence WHERE presence_date = ?')
      .bind(date)
      .all();
    const presenceByUser = new Map(presenceRows.map((p) => [p.user_id, p]));

    const { results: checkIns } = await db
      .prepare(
        `SELECT user_id, MIN(punch_time) AS first_check_in
         FROM attendances
         WHERE type = 'CHECK_IN' AND punch_time >= ? AND punch_time <= ?
         GROUP BY user_id`
      )
      .bind(`${date}T00:00:00`, `${date}T23:59:59`)
      .all();
    const firstCheckInMap = new Map(checkIns.map((r) => [r.user_id, r.first_check_in]));

    const { results: users } = await db
      .prepare(
        `SELECT id, full_name, machine_id FROM users
         WHERE is_active = 1 AND machine_id IS NOT NULL AND TRIM(machine_id) != ''`
      )
      .all();
    users.sort((a, b) => a.full_name.localeCompare(b.full_name, undefined, { sensitivity: 'base' }));

    return jsonResponse(
      users.map((u) => {
        const p = presenceByUser.get(u.id);
        return {
          userId: u.id,
          employeeName: u.full_name,
          machineId: u.machine_id,
          date,
          firstSeenAt: p ? p.first_seen_at : null,
          lastSeenAt: p ? p.last_seen_at : null,
          firstCheckIn: firstCheckInMap.get(u.id) ?? null,
        };
      })
    );
  }

  match = /^\/api\/attendance\/user\/(\d+)$/.exec(path);
  if (match && method === 'GET') {
    requireRole(me, 'HR');
    const { from, to } = dateRangeParams(url);
    return jsonResponse(await getAttendanceList(db, parsePositiveId(match[1], 'userId'), from, to));
  }

  match = /^\/api\/attendance\/user\/(\d+)\/daily$/.exec(path);
  if (match && method === 'GET') {
    requireRole(me, 'HR');
    const { from, to } = dateRangeParams(url);
    return jsonResponse(await getDailySummary(db, parsePositiveId(match[1], 'userId'), from, to));
  }

  match = /^\/api\/attendance\/user\/(\d+)\/presence$/.exec(path);
  if (match && method === 'GET') {
    requireRole(me, 'HR');
    const { from, to } = dateRangeParams(url);
    return jsonResponse(await getPresenceList(db, parsePositiveId(match[1], 'userId'), from, to));
  }

  // Leaves
  if (path === '/api/leaves' && method === 'POST') {
    const body = await readJson(request);
    if (!isValidDate(body.startDate) || !isValidDate(body.endDate)) {
      throw new HttpError(400, 'Bad Request', 'startDate and endDate must be YYYY-MM-DD');
    }
    const reason = requireNonBlank(body.reason, 'reason');
    if (reason.length > 1000) throw new HttpError(400, 'Bad Request', 'reason max length is 1000');
    if (body.endDate < body.startDate) {
      throw new HttpError(400, 'Bad Request', 'End date must not be before start date');
    }

    const overlap = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM leave_requests
         WHERE user_id = ? AND status IN ('PENDING', 'APPROVED')
         AND start_date <= ? AND end_date >= ?`
      )
      .bind(me.id, body.endDate, body.startDate)
      .first();
    if (Number(overlap?.cnt || 0) > 0) {
      throw new HttpError(400, 'Bad Request', 'You already have a pending or approved leave overlapping these dates');
    }

    await checkLeaveBalance(db, me, body.startDate, body.endDate);

    const created = await db
      .prepare(
        `INSERT INTO leave_requests (user_id, start_date, end_date, reason, status)
         VALUES (?, ?, ?, ?, 'PENDING') RETURNING *`
      )
      .bind(me.id, body.startDate, body.endDate, reason)
      .first();
    return jsonResponse(mapLeave({ ...created, full_name: me.full_name }), 201);
  }

  if (path === '/api/leaves/me' && method === 'GET') {
    const { results } = await db
      .prepare(
        `SELECT l.*, u.full_name
         FROM leave_requests l
         JOIN users u ON u.id = l.user_id
         WHERE l.user_id = ?
         ORDER BY l.start_date DESC`
      )
      .bind(me.id)
      .all();
    return jsonResponse(results.map(mapLeave));
  }

  if (path === '/api/leaves/balance/me' && method === 'GET') {
    return jsonResponse(await getLeaveBalance(db, me.id, yearMonthParam(url)));
  }

  match = /^\/api\/leaves\/balance\/(\d+)$/.exec(path);
  if (match && method === 'GET') {
    requireRole(me, 'HR');
    return jsonResponse(await getLeaveBalance(db, parsePositiveId(match[1], 'userId'), yearMonthParam(url)));
  }

  if (path === '/api/leaves' && method === 'GET') {
    requireRole(me, 'HR');
    const status = url.searchParams.get('status');
    let results;
    if (!status) {
      ({ results } = await db
        .prepare(
          `SELECT l.*, u.full_name
           FROM leave_requests l
           JOIN users u ON u.id = l.user_id
           ORDER BY l.start_date DESC`
        )
        .all());
    } else {
      if (!['PENDING', 'APPROVED', 'REJECTED'].includes(status)) {
        throw new HttpError(400, 'Bad Request', 'Invalid leave status');
      }
      ({ results } = await db
        .prepare(
          `SELECT l.*, u.full_name
           FROM leave_requests l
           JOIN users u ON u.id = l.user_id
           WHERE l.status = ?
           ORDER BY l.start_date ASC`
        )
        .bind(status)
        .all());
    }
    return jsonResponse(results.map(mapLeave));
  }

  match = /^\/api\/leaves\/(\d+)\/decision$/.exec(path);
  if (match && method === 'PATCH') {
    requireRole(me, 'HR');
    const id = parsePositiveId(match[1]);
    const body = await readJson(request);
    if (body.status !== 'APPROVED' && body.status !== 'REJECTED') {
      throw new HttpError(400, 'Bad Request', 'Decision must be APPROVED or REJECTED');
    }
    const hrNotes = body.hrNotes !== undefined && body.hrNotes !== null ? String(body.hrNotes) : null;
    if (hrNotes && hrNotes.length > 1000) {
      throw new HttpError(400, 'Bad Request', 'hrNotes max length is 1000');
    }
    const existing = await db
      .prepare(
        `SELECT l.*, u.full_name
         FROM leave_requests l
         JOIN users u ON u.id = l.user_id
         WHERE l.id = ?`
      )
      .bind(id)
      .first();
    if (!existing) throw new HttpError(404, 'Not Found', `Leave request not found: ${id}`);
    if (existing.status !== 'PENDING') {
      throw new HttpError(400, 'Bad Request', `Leave request has already been ${existing.status}`);
    }
    const updated = await db
      .prepare('UPDATE leave_requests SET status = ?, hr_notes = ? WHERE id = ? RETURNING *')
      .bind(body.status, hrNotes, id)
      .first();
    return jsonResponse(mapLeave({ ...updated, full_name: existing.full_name }));
  }

  // Permissions
  if (path === '/api/permissions' && method === 'POST') {
    const body = await readJson(request);
    if (!isValidDate(body.permissionDate)) {
      throw new HttpError(400, 'Bad Request', 'permissionDate must be YYYY-MM-DD');
    }
    const reason = requireNonBlank(body.reason, 'reason');
    if (reason.length > 1000) throw new HttpError(400, 'Bad Request', 'reason max length is 1000');
    if (body.permissionDate < cairoToday()) {
      throw new HttpError(400, 'Bad Request', 'Permission date must not be in the past');
    }
    const createdAt = cairoNowDateTime();
    const created = await db
      .prepare(
        `INSERT INTO permission_requests (user_id, permission_date, reason, status, created_at)
         VALUES (?, ?, ?, 'PENDING', ?) RETURNING *`
      )
      .bind(me.id, body.permissionDate, reason, createdAt)
      .first();
    return jsonResponse(mapPermission({ ...created, full_name: me.full_name }), 201);
  }

  if (path === '/api/permissions/me' && method === 'GET') {
    const { results } = await db
      .prepare(
        `SELECT p.*, u.full_name
         FROM permission_requests p
         JOIN users u ON u.id = p.user_id
         WHERE p.user_id = ?
         ORDER BY p.created_at DESC`
      )
      .bind(me.id)
      .all();
    return jsonResponse(results.map(mapPermission));
  }

  if (path === '/api/permissions' && method === 'GET') {
    requireRole(me, 'HR');
    const status = url.searchParams.get('status');
    let results;
    if (!status) {
      ({ results } = await db
        .prepare(
          `SELECT p.*, u.full_name
           FROM permission_requests p
           JOIN users u ON u.id = p.user_id
           ORDER BY p.created_at DESC`
        )
        .all());
    } else {
      if (!['PENDING', 'APPROVED', 'REJECTED'].includes(status)) {
        throw new HttpError(400, 'Bad Request', 'Invalid permission status');
      }
      ({ results } = await db
        .prepare(
          `SELECT p.*, u.full_name
           FROM permission_requests p
           JOIN users u ON u.id = p.user_id
           WHERE p.status = ?
           ORDER BY p.created_at ASC`
        )
        .bind(status)
        .all());
    }
    return jsonResponse(results.map(mapPermission));
  }

  match = /^\/api\/permissions\/(\d+)\/decision$/.exec(path);
  if (match && method === 'PATCH') {
    requireRole(me, 'HR');
    const id = parsePositiveId(match[1]);
    const body = await readJson(request);
    if (body.status !== 'APPROVED' && body.status !== 'REJECTED') {
      throw new HttpError(400, 'Bad Request', 'Decision must be APPROVED or REJECTED');
    }
    const existing = await db
      .prepare(
        `SELECT p.*, u.full_name
         FROM permission_requests p
         JOIN users u ON u.id = p.user_id
         WHERE p.id = ?`
      )
      .bind(id)
      .first();
    if (!existing) throw new HttpError(404, 'Not Found', `Permission request not found: ${id}`);
    if (existing.status !== 'PENDING') {
      throw new HttpError(400, 'Bad Request', `Permission request has already been ${existing.status}`);
    }
    const noComment = typeof body.hrNotes !== 'string' || body.hrNotes.trim() === '';
    if (body.status === 'REJECTED' && noComment) {
      throw new HttpError(400, 'Bad Request', 'A comment is required when rejecting a request');
    }
    const notes = noComment ? null : body.hrNotes.trim();
    if (notes && notes.length > 1000) throw new HttpError(400, 'Bad Request', 'hrNotes max length is 1000');
    const updated = await db
      .prepare('UPDATE permission_requests SET status = ?, hr_notes = ? WHERE id = ? RETURNING *')
      .bind(body.status, notes, id)
      .first();
    return jsonResponse(mapPermission({ ...updated, full_name: existing.full_name }));
  }

  // Payroll
  if (path === '/api/payroll/salary/me' && method === 'GET') {
    return jsonResponse(await calculateSalary(db, me.id, yearMonthParam(url)));
  }

  match = /^\/api\/payroll\/salary\/(\d+)$/.exec(path);
  if (match && method === 'GET') {
    requireRole(me, 'HR');
    return jsonResponse(await calculateSalary(db, parsePositiveId(match[1], 'userId'), yearMonthParam(url)));
  }

  if (path === '/api/payroll/transactions/me' && method === 'GET') {
    const ym = yearMonthParam(url);
    const { results } = await db
      .prepare(
        `SELECT * FROM payroll_transactions
         WHERE user_id = ? AND transaction_date >= ? AND transaction_date <= ?
         ORDER BY transaction_date ASC`
      )
      .bind(me.id, monthStart(ym), monthEnd(ym))
      .all();
    return jsonResponse(results.map(mapTransaction));
  }

  match = /^\/api\/payroll\/transactions\/user\/(\d+)$/.exec(path);
  if (match && method === 'GET') {
    requireRole(me, 'HR');
    const userId = parsePositiveId(match[1], 'userId');
    const user = await db.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first();
    if (!user) throw new HttpError(404, 'Not Found', `User not found: ${userId}`);
    const ym = yearMonthParam(url);
    const { results } = await db
      .prepare(
        `SELECT * FROM payroll_transactions
         WHERE user_id = ? AND transaction_date >= ? AND transaction_date <= ?
         ORDER BY transaction_date ASC`
      )
      .bind(userId, monthStart(ym), monthEnd(ym))
      .all();
    return jsonResponse(results.map(mapTransaction));
  }

  if (path === '/api/payroll/transactions' && method === 'POST') {
    requireRole(me, 'HR');
    const body = await readJson(request);
    const userId = parsePositiveId(body.userId, 'userId');
    const hasAmount = body.amount !== undefined && body.amount !== null;
    const hasDays = body.days !== undefined && body.days !== null;
    if (hasAmount === hasDays) {
      throw new HttpError(
        400,
        'Bad Request',
        'Provide either amount or days (a fraction of the daily wage), not both'
      );
    }
    if (body.type !== 'BONUS' && body.type !== 'DEDUCTION') {
      throw new HttpError(400, 'Bad Request', 'type must be BONUS or DEDUCTION');
    }
    const reason = requireNonBlank(body.reason, 'reason');
    if (reason.length > 500) throw new HttpError(400, 'Bad Request', 'reason max length is 500');

    const date = body.transactionDate || cairoToday();
    if (!isValidDate(date)) throw new HttpError(400, 'Bad Request', 'transactionDate must be YYYY-MM-DD');

    const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
    if (!user) throw new HttpError(404, 'Not Found', `User not found: ${userId}`);

    let saved;
    if (hasDays) {
      const days = Number(body.days);
      if (!Number.isFinite(days) || days <= 0 || days > 31) {
        throw new HttpError(400, 'Bad Request', 'days must be > 0 and <= 31');
      }
      saved = await recordByDays(db, user, days, body.type, 'MANUAL', reason, date);
    } else {
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new HttpError(400, 'Bad Request', 'amount must be > 0');
      }
      saved = await recordTransaction(db, {
        userId: user.id,
        amount,
        daysFraction: null,
        type: body.type,
        source: 'MANUAL',
        reason,
        date,
      });
    }
    return jsonResponse(mapTransaction(saved), 201);
  }

  throw new HttpError(404, 'Not Found', 'Resource not found');
}

async function handleIclock(request, env, url) {
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const sn = url.searchParams.get('SN') || '';
  const allowedCsv = (env.ADMS_ALLOWED_SERIALS || '').trim();
  const allowed = allowedCsv
    ? new Set(allowedCsv.split(',').map((s) => s.trim()).filter(Boolean))
    : null;

  if (path === '/iclock/getrequest' && method === 'GET') {
    return new Response('OK', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  if (path === '/iclock/cdata' && method === 'GET') {
    if (allowed && !allowed.has(sn)) {
      return new Response('FORBIDDEN', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    const config = [
      `GET OPTION FROM: ${sn}`,
      'ATTLOGStamp=None',
      'OPERLOGStamp=9999',
      'ATTPHOTOStamp=None',
      'ErrorDelay=30',
      'Delay=30',
      'TransTimes=00:00;14:00',
      'TransInterval=1',
      'TransFlag=TransData AttLog',
      'Realtime=1',
      'Encrypt=0',
    ].join('\n');
    return new Response(config, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  if (path === '/iclock/cdata' && method === 'POST') {
    if (allowed && !allowed.has(sn)) {
      return new Response('FORBIDDEN', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    const table = url.searchParams.get('table');
    if (!table || table.toUpperCase() === 'ATTLOG') {
      const bodyText = await request.text();
      if (bodyText && bodyText.trim()) {
        const checkInCodes = await getCheckInCodes(env.DB);
        for (const rawLine of bodyText.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;
          const t = line.split(/\s+/);
          if (t.length < 3) continue;
          const ts = normalizeDateTime(`${t[1]}T${t[2]}`);
          if (!ts) continue;
          const status = t.length > 3 ? Number.parseInt(t[3], 10) : 0;
          if (Number.isNaN(status)) continue;
          const type = checkInCodes.has(status) ? 'CHECK_IN' : 'CHECK_OUT';
          await recordPunch(env.DB, t[0], ts, type, 'DEVICE');
        }
      }
    }
    return new Response('OK', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  return new Response('Not Found', { status: 404 });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeadersFor(request, env);

    if (url.pathname.startsWith('/api/')) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: cors });
      }
      try {
        const res = await handleApi(request, env, url);
        if (Object.keys(cors).length === 0) return res;
        const headers = new Headers(res.headers);
        for (const [k, v] of Object.entries(cors)) headers.set(k, v);
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
      } catch (err) {
        if (err instanceof HttpError) {
          return errorResponse(err.status, err.error, err.message, cors);
        }
        console.error('Unhandled API error:', err instanceof Error ? err.stack || err.message : String(err));
        return errorResponse(500, 'Internal Server Error', 'Unexpected server error', cors);
      }
    }

    if (url.pathname.startsWith('/iclock/')) {
      try {
        return await handleIclock(request, env, url);
      } catch (err) {
        console.error('ADMS error:', err instanceof Error ? err.message : String(err));
        return new Response('ERROR', { status: 500 });
      }
    }

    return env.ASSETS.fetch(request);
  },
};
