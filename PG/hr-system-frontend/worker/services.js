import {
  dailyRate,
  minutesBetween,
  monthEnd,
  monthStart,
  nextYearMonth,
  overlapDays,
  roundHalfUp2,
  workingDaysInMonth,
} from './dates.js';

export class HttpError extends Error {
  constructor(status, error, message) {
    super(message);
    this.status = status;
    this.error = error;
  }
}

export function mapUser(row) {
  return {
    id: row.id,
    machineId: row.machine_id ?? null,
    fullName: row.full_name,
    email: row.email,
    baseSalary: Number(row.base_salary),
    monthlyLeaveDays: Number(row.monthly_leave_days),
    workDaysPerWeek: Number(row.work_days_per_week),
    role: row.role,
    jobTitle: row.job_title ?? null,
    isActive: Boolean(row.is_active),
  };
}

export function mapSetting(row) {
  return {
    id: row.id,
    key: row.setting_key,
    value: row.setting_value,
    description: row.description ?? null,
  };
}

export function mapAttendance(row) {
  return {
    id: row.id,
    userId: row.user_id,
    timestamp: row.punch_time,
    type: row.type,
    isLate: Boolean(row.is_late),
    lateMinutes: Number(row.late_minutes),
    source: row.source,
  };
}

export function mapAttendanceLog(row) {
  return {
    id: row.id,
    userId: row.user_id,
    machineId: row.machine_id ?? null,
    employeeName: row.full_name,
    timestamp: row.punch_time,
    type: row.type,
    isLate: Boolean(row.is_late),
    lateMinutes: Number(row.late_minutes),
    source: row.source,
  };
}

export function mapLeave(row) {
  return {
    id: row.id,
    userId: row.user_id,
    employeeName: row.full_name,
    startDate: row.start_date,
    endDate: row.end_date,
    reason: row.reason ?? null,
    status: row.status,
    hrNotes: row.hr_notes ?? null,
  };
}

export function mapPermission(row) {
  return {
    id: row.id,
    userId: row.user_id,
    employeeName: row.full_name,
    permissionDate: row.permission_date,
    reason: row.reason,
    status: row.status,
    hrNotes: row.hr_notes ?? null,
    createdAt: row.created_at,
  };
}

export function mapTransaction(row) {
  return {
    id: row.id,
    userId: row.user_id,
    amount: Number(row.amount),
    daysFraction: row.days_fraction === null || row.days_fraction === undefined ? null : Number(row.days_fraction),
    type: row.type,
    source: row.source,
    reason: row.reason ?? null,
    transactionDate: row.transaction_date,
  };
}

export function mapPresence(row) {
  return {
    date: row.presence_date,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  };
}

export async function getSettingValue(db, key) {
  const row = await db
    .prepare('SELECT setting_value FROM system_settings WHERE setting_key = ?')
    .bind(key)
    .first();
  if (!row) {
    throw new HttpError(404, 'Not Found', `System setting not found: ${key}`);
  }
  return row.setting_value;
}

export async function getCheckInCodes(db) {
  const row = await db
    .prepare('SELECT setting_value FROM system_settings WHERE setting_key = ?')
    .bind('ADMS_CHECK_IN_CODES')
    .first();
  if (!row) return new Set([0]);
  const codes = row.setting_value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number.parseInt(s, 10))
    .filter((n) => !Number.isNaN(n));
  return new Set(codes);
}

export async function recordTransaction(db, { userId, amount, daysFraction, type, source, reason, date }) {
  if (amount === null || amount === undefined || Number(amount) <= 0) {
    throw new HttpError(400, 'Bad Request', 'Transaction amount must be greater than zero');
  }
  const res = await db
    .prepare(
      `INSERT INTO payroll_transactions (user_id, amount, days_fraction, type, source, reason, transaction_date)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`
    )
    .bind(userId, roundHalfUp2(Number(amount)), daysFraction, type, source, reason, date)
    .first();
  return res;
}

export async function recordByDays(db, user, days, type, source, reason, date) {
  const fraction = roundHalfUp2(Number(days));
  const ym = date.slice(0, 7);
  const rate = dailyRate(user.base_salary, user.work_days_per_week, ym);
  const amount = roundHalfUp2(rate * fraction);
  return recordTransaction(db, {
    userId: user.id,
    amount,
    daysFraction: fraction,
    type,
    source,
    reason,
    date,
  });
}

export async function recordPunch(db, machineId, timestamp, type, source) {
  const user = await db.prepare('SELECT * FROM users WHERE machine_id = ?').bind(machineId).first();
  if (!user) return 'UNKNOWN_USER';
  if (!user.is_active) return 'INACTIVE_USER';

  const dup = await db
    .prepare('SELECT id FROM attendances WHERE user_id = ? AND punch_time = ? AND type = ?')
    .bind(user.id, timestamp, type)
    .first();
  if (dup) return 'DUPLICATE';

  let isLate = 0;
  let lateMinutes = 0;

  if (type === 'CHECK_IN') {
    const dateStr = timestamp.slice(0, 10);
    const prior = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM attendances
         WHERE user_id = ? AND type = 'CHECK_IN' AND punch_time >= ? AND punch_time <= ?`
      )
      .bind(user.id, `${dateStr}T00:00:00`, timestamp)
      .first();
    if (Number(prior?.cnt || 0) === 0) {
      const wifi = await db
        .prepare('SELECT first_seen_at FROM wifi_presence WHERE user_id = ? AND presence_date = ?')
        .bind(user.id, dateStr)
        .first();
      const arrival =
        wifi && wifi.first_seen_at && wifi.first_seen_at < timestamp ? wifi.first_seen_at : timestamp;
      const workStart = (await getSettingValue(db, 'WORK_START_TIME')).trim();
      const workStartIso = `${arrival.slice(0, 10)}T${workStart.length === 5 ? `${workStart}:00` : workStart}`;
      if (arrival > workStartIso) {
        const mins = minutesBetween(workStartIso, arrival);
        if (mins > 0) {
          isLate = 1;
          lateMinutes = mins;
        }
      }
    }
  }

  try {
    await db
      .prepare(
        `INSERT INTO attendances (user_id, punch_time, type, is_late, late_minutes, source)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(user.id, timestamp, type, isLate, lateMinutes, source)
      .run();
  } catch (err) {
    if (String(err?.message || err).toLowerCase().includes('unique')) {
      return 'DUPLICATE';
    }
    throw err;
  }

  if (isLate === 1 && Number(user.base_salary) > 0) {
    const threshold = Number.parseInt((await getSettingValue(db, 'LATE_LONG_THRESHOLD_MINUTES')).trim(), 10);
    const key = lateMinutes > threshold ? 'LATE_LONG_DEDUCTION_DAYS' : 'LATE_DEDUCTION_DAYS';
    const days = Number((await getSettingValue(db, key)).trim());
    if (days > 0) {
      const dateStr = timestamp.slice(0, 10);
      const reason = `Late check-in on ${dateStr} by ${lateMinutes} minute(s)`;
      await recordByDays(db, user, days, 'DEDUCTION', 'AUTOMATIC', reason, dateStr);
    }
  }

  return 'RECORDED';
}

export async function calculateSalary(db, userId, ym) {
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
  if (!user) throw new HttpError(404, 'Not Found', `User not found: ${userId}`);

  const { results: rows } = await db
    .prepare(
      `SELECT * FROM payroll_transactions
       WHERE user_id = ? AND transaction_date >= ? AND transaction_date <= ?
       ORDER BY transaction_date ASC`
    )
    .bind(userId, monthStart(ym), monthEnd(ym))
    .all();

  const all = rows.map(mapTransaction);
  const bonuses = all.filter((t) => t.type === 'BONUS');
  const deductions = all.filter((t) => t.type === 'DEDUCTION');

  const totalBonuses = roundHalfUp2(bonuses.reduce((s, t) => s + t.amount, 0));
  const totalDeductions = roundHalfUp2(deductions.reduce((s, t) => s + t.amount, 0));
  const deductionDays = roundHalfUp2(
    deductions.reduce((s, t) => s + (t.daysFraction !== null ? t.daysFraction : 0), 0)
  );
  const baseSalary = Number(user.base_salary);
  const workDaysPerWeek = Number(user.work_days_per_week);
  const workingDays = workingDaysInMonth(workDaysPerWeek, ym);
  const rate = dailyRate(baseSalary, workDaysPerWeek, ym);
  const netSalary = roundHalfUp2(baseSalary + totalBonuses - totalDeductions);

  return {
    userId: user.id,
    fullName: user.full_name,
    month: ym,
    baseSalary,
    workDaysPerWeek,
    workingDaysInMonth: workingDays,
    dailyRate: rate,
    totalBonuses,
    totalDeductions,
    deductionDays,
    netSalary,
    bonuses,
    deductions,
  };
}

export async function sumLeaveDays(db, userId, statuses, ym) {
  const placeholders = statuses.map(() => '?').join(',');
  const { results } = await db
    .prepare(
      `SELECT start_date, end_date FROM leave_requests
       WHERE user_id = ? AND status IN (${placeholders}) AND start_date <= ? AND end_date >= ?`
    )
    .bind(userId, ...statuses, monthEnd(ym), monthStart(ym))
    .all();
  return results.reduce((sum, l) => sum + overlapDays(l.start_date, l.end_date, ym), 0);
}

export async function getLeaveBalance(db, userId, ym) {
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
  if (!user) throw new HttpError(404, 'Not Found', `User not found: ${userId}`);
  const takenDays = await sumLeaveDays(db, userId, ['APPROVED'], ym);
  const pendingDays = await sumLeaveDays(db, userId, ['PENDING'], ym);
  const monthlyAllowance = Number(user.monthly_leave_days);
  const remainingDays = Math.max(0, monthlyAllowance - takenDays - pendingDays);
  return {
    userId: user.id,
    month: ym,
    monthlyAllowance,
    takenDays,
    pendingDays,
    remainingDays,
  };
}

export async function checkLeaveBalance(db, user, startDate, endDate) {
  let m = startDate.slice(0, 7);
  const last = endDate.slice(0, 7);
  const allowance = Number(user.monthly_leave_days);
  while (m <= last) {
    const requested = overlapDays(startDate, endDate, m);
    const reserved = await sumLeaveDays(db, user.id, ['PENDING', 'APPROVED'], m);
    if (reserved + requested > allowance) {
      throw new HttpError(
        400,
        'Bad Request',
        `Not enough leave balance for ${m}: allowance ${allowance}, already used or pending ${reserved}, requested ${requested}`
      );
    }
    m = nextYearMonth(m);
  }
}

export async function mergeWifiPresence(db, userId, firstSeen, lastSeen) {
  const date = firstSeen.slice(0, 10);
  const existing = await db
    .prepare('SELECT * FROM wifi_presence WHERE user_id = ? AND presence_date = ?')
    .bind(userId, date)
    .first();
  if (!existing) {
    await db
      .prepare(
        `INSERT INTO wifi_presence (user_id, presence_date, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?)`
      )
      .bind(userId, date, firstSeen, lastSeen)
      .run();
    return;
  }
  const newFirst = firstSeen < existing.first_seen_at ? firstSeen : existing.first_seen_at;
  const newLast = lastSeen > existing.last_seen_at ? lastSeen : existing.last_seen_at;
  if (newFirst !== existing.first_seen_at || newLast !== existing.last_seen_at) {
    await db
      .prepare('UPDATE wifi_presence SET first_seen_at = ?, last_seen_at = ? WHERE id = ?')
      .bind(newFirst, newLast, existing.id)
      .run();
  }
}
