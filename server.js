'use strict';
// Routine Tracker server — zero dependencies (Node 22+ built-in SQLite).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC = path.join(__dirname, 'public');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'tracker.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT '$',
  weight_unit TEXT NOT NULL DEFAULT 'kg',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS trackers(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '📌',
  kind TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  goal REAL,
  direction TEXT NOT NULL DEFAULT 'atleast',
  period TEXT NOT NULL DEFAULT 'day',
  schedule_time TEXT,
  options TEXT NOT NULL DEFAULT '[]',
  quick TEXT NOT NULL DEFAULT '[]',
  step REAL NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS entries(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tracker_id INTEGER NOT NULL REFERENCES trackers(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  value REAL NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  extra TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS push_subs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT UNIQUE NOT NULL,
  tz TEXT NOT NULL DEFAULT 'UTC',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS gym_goals(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  exercise TEXT NOT NULL DEFAULT '',
  target REAL NOT NULL,
  UNIQUE(user_id, kind, exercise)
);
CREATE TABLE IF NOT EXISTS cat_goals(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tracker_id INTEGER NOT NULL REFERENCES trackers(id) ON DELETE CASCADE,
  category TEXT NOT NULL COLLATE NOCASE,
  amount REAL NOT NULL,
  period TEXT NOT NULL DEFAULT 'month',
  UNIQUE(tracker_id, category)
);
CREATE TABLE IF NOT EXISTS income(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  amount REAL NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_income_user_date ON income(user_id, date);
CREATE TABLE IF NOT EXISTS money_cycles(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  end_date TEXT NOT NULL,
  PRIMARY KEY(user_id, end_date)
);
CREATE TABLE IF NOT EXISTS fixed_expenses(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'other',
  amount REAL NOT NULL,
  day INTEGER NOT NULL DEFAULT 1,
  start_month TEXT NOT NULL,
  end_month TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_entries_user_date ON entries(user_id, date);
CREATE INDEX IF NOT EXISTS idx_entries_tracker ON entries(tracker_id, date);
`);

// one-time cleanup: remove the old preset exercises that were never used (workouts are no longer preset)
db.exec('CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)');
if (!db.prepare("SELECT 1 FROM meta WHERE key='gym_presets_removed'").get()) {
  const PRESETS = ['Bench Press', 'Squat', 'Deadlift', 'Shoulder Press', 'Pull-ups', 'Barbell Row'];
  for (const t of db.prepare("SELECT id,options FROM trackers WHERE kind='workout'").all()) {
    const used = new Set(db.prepare('SELECT DISTINCT label FROM entries WHERE tracker_id=?').all(t.id).map((r) => r.label.toLowerCase()));
    const opts = JSON.parse(t.options);
    const kept = opts.filter((o) => !PRESETS.includes(o) || used.has(o.toLowerCase()));
    if (kept.length !== opts.length) db.prepare('UPDATE trackers SET options=? WHERE id=?').run(JSON.stringify(kept), t.id);
  }
  db.prepare("INSERT INTO meta(key,value) VALUES ('gym_presets_removed','1')").run();
}

// ---------- helpers ----------
const KINDS = ['numeric', 'expense', 'workout', 'learning', 'habit'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);

const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
const todayStr = () => new Date().toISOString().slice(0, 10);
const str = (v, max, field) => {
  if (typeof v !== 'string') throw bad(`${field} must be text`);
  const s = v.trim();
  if (s.length > max) throw bad(`${field} is too long`);
  return s;
};
const jsonArr = (v, max = 50) => {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((x) => String(x).trim()).filter(Boolean).map((x) => x.slice(0, 40)))].slice(0, max);
};
const numArr = (v) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isFinite(n) && n > 0).slice(0, 8) : []);

const DEFAULTS = (today) => [
  { name: 'Water', icon: '💧', kind: 'numeric', unit: 'ml', goal: 3000, direction: 'atleast', period: 'day', schedule_time: null, options: [], quick: [250, 500, 750, 1000], step: 50, start_date: today },
  { name: 'Cigarettes', icon: '🚬', kind: 'numeric', unit: 'cigs', goal: 5, direction: 'atmost', period: 'day', schedule_time: null, options: [], quick: [1], step: 1, start_date: today },
  { name: 'Expenses', icon: '💸', kind: 'expense', unit: '', goal: null, direction: 'atmost', period: 'day', schedule_time: null, options: ['Food', 'Groceries', 'Transport', 'Bills', 'Shopping', 'Health', 'Entertainment', 'Other'], quick: [], step: 1, start_date: today },
  { name: 'Sleep', icon: '😴', kind: 'numeric', unit: 'h', goal: 8, direction: 'atleast', period: 'day', schedule_time: '07:30', options: [], quick: [6, 7, 8, 9], step: 0.25, start_date: today },
  { name: 'Gym', icon: '🏋️', kind: 'workout', unit: 'sets', goal: null, direction: 'atleast', period: 'day', schedule_time: '18:00', options: [], quick: [], step: 1, start_date: today },
  { name: 'Learning', icon: '📚', kind: 'learning', unit: 'h', goal: 2, direction: 'atleast', period: 'day', schedule_time: '20:00', options: [], quick: [0.5, 1, 2], step: 0.25, start_date: today },
];

const insertTracker = db.prepare(`INSERT INTO trackers
 (user_id,name,icon,kind,unit,goal,direction,period,schedule_time,options,quick,step,position,start_date)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

function seedTrackers(userId, today) {
  DEFAULTS(today).forEach((t, i) => insertTracker.run(userId, t.name, t.icon, t.kind, t.unit, t.goal, t.direction, t.period,
    t.schedule_time, JSON.stringify(t.options), JSON.stringify(t.quick), t.step, i, t.start_date));
}

const rowTracker = (r) => ({ ...r, options: JSON.parse(r.options), quick: JSON.parse(r.quick) });
const rowEntry = (r) => ({ ...r, extra: JSON.parse(r.extra) });

function cleanTracker(b, existing) {
  const t = {};
  t.name = str(b.name ?? existing?.name ?? '', 40, 'Name');
  if (!t.name) throw bad('Name is required');
  t.icon = str(b.icon ?? existing?.icon ?? '📌', 8, 'Icon') || '📌';
  t.kind = existing ? existing.kind : b.kind;
  if (!KINDS.includes(t.kind)) throw bad('Invalid tracker type');
  t.unit = str(b.unit ?? existing?.unit ?? '', 12, 'Unit');
  const rawGoal = 'goal' in b ? b.goal : existing?.goal;
  const g = rawGoal === '' || rawGoal == null ? null : Number(rawGoal);
  if (g !== null && (!Number.isFinite(g) || g < 0 || g > 1e7)) throw bad('Invalid goal');
  t.goal = g;
  t.direction = b.direction ?? existing?.direction ?? 'atleast';
  if (!['atleast', 'atmost'].includes(t.direction)) throw bad('Invalid goal direction');
  t.period = b.period ?? existing?.period ?? 'day';
  if (!['day', 'week'].includes(t.period)) throw bad('Invalid goal period');
  const st = b.schedule_time === '' ? null : (b.schedule_time ?? existing?.schedule_time ?? null);
  if (st !== null && !TIME_RE.test(st)) throw bad('Invalid time');
  t.schedule_time = st;
  t.options = JSON.stringify(jsonArr(b.options ?? existing?.options ?? []));
  t.quick = JSON.stringify(numArr(b.quick ?? existing?.quick ?? []));
  const step = Number(b.step ?? existing?.step ?? 1);
  t.step = Number.isFinite(step) && step > 0 ? step : 1;
  if (t.kind === 'habit') { t.unit = ''; }
  return t;
}

// ---------- tiny router ----------
const routes = [];
const route = (method, pattern, handler, { auth = true } = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, auth });
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 100_000) { reject(new HttpError(413, 'Too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(bad('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

const parseCookies = (h = '') => Object.fromEntries(h.split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));

// Sessions never expire on the server: a device stays logged in until the user taps "Log out".
// Browsers cap cookie lifetimes (~400 days), so the cookie is re-issued whenever the app is used.
try { db.exec('ALTER TABLE sessions ADD COLUMN last_seen INTEGER'); } catch { /* column already exists */ }
const COOKIE_MAX_AGE = 60 * 60 * 24 * 400;
const REFRESH_EVERY_MS = 1000 * 60 * 60 * 12;
function setSessionCookie(req, res, token) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE}${secure}`);
}

const qSession = db.prepare('SELECT u.id,u.username,u.name,u.currency,u.weight_unit,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?');
function getUser(req) {
  const tok = parseCookies(req.headers.cookie).sid;
  if (!tok) return null;
  const r = qSession.get(tok);
  if (!r) return null;
  let refresh = false;
  if (!r.last_seen || Date.now() - r.last_seen > REFRESH_EVERY_MS) {
    db.prepare('UPDATE sessions SET last_seen=? WHERE token=?').run(Date.now(), tok);
    refresh = true;
  }
  return { id: r.id, username: r.username, name: r.name, currency: r.currency, weight_unit: r.weight_unit, token: tok, refresh };
}

function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token,user_id,created_at,last_seen) VALUES (?,?,?,?)').run(token, userId, Date.now(), Date.now());
  setSessionCookie(req, res, token);
}
const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, currency: u.currency, weight_unit: u.weight_unit });

// login throttling (per IP+username)
const attempts = new Map();
function throttle(key) {
  const now = Date.now();
  const a = (attempts.get(key) || []).filter((t) => now - t < 10 * 60_000);
  if (a.length >= 10) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
  a.push(now); attempts.set(key, a);
}

// ---------- auth routes ----------
route('POST', '/api/register', (req, res, u, b) => {
  const username = str(b.username ?? '', 30, 'Username').toLowerCase();
  if (!/^[a-z0-9_.-]{3,30}$/.test(username)) throw bad('Username: 3–30 letters, numbers, . _ -');
  const password = String(b.password ?? '');
  if (password.length < 6 || password.length > 200) throw bad('Password must be at least 6 characters');
  const name = str(b.name || username, 40, 'Name') || username;
  const currency = str(b.currency || '$', 4, 'Currency') || '$';
  throttle('reg:' + req.socket.remoteAddress);
  if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) throw new HttpError(409, 'That username is taken');
  const salt = crypto.randomBytes(16).toString('hex');
  const info = db.prepare('INSERT INTO users(username,name,salt,hash,currency) VALUES (?,?,?,?,?)').run(username, name, salt, hashPw(password, salt), currency);
  const id = Number(info.lastInsertRowid);
  const today = DATE_RE.test(b.today || '') ? b.today : todayStr();
  seedTrackers(id, today);
  startSession(req, res, id);
  return { user: { id, username, name, currency, weight_unit: 'kg' } };
}, { auth: false });

route('POST', '/api/login', (req, res, u, b) => {
  const username = String(b.username ?? '').trim().toLowerCase();
  throttle(`login:${req.socket.remoteAddress}:${username}`);
  const r = db.prepare('SELECT * FROM users WHERE username=?').get(username);
  const dummy = '0'.repeat(32);
  const given = Buffer.from(hashPw(String(b.password ?? ''), r ? r.salt : dummy), 'hex');
  const real = Buffer.from(r ? r.hash : '0'.repeat(128), 'hex');
  if (!r || !crypto.timingSafeEqual(given, real)) throw new HttpError(401, 'Wrong username or password');
  startSession(req, res, r.id);
  return { user: publicUser(r) };
}, { auth: false });

route('POST', '/api/logout', (req, res, u) => {
  db.prepare('DELETE FROM sessions WHERE token=?').run(u.token);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
  return { ok: true };
});

route('GET', '/api/me', (req, res, u) => ({ user: publicUser(u) }));

route('PUT', '/api/me', (req, res, u, b) => {
  const name = str(b.name ?? u.name, 40, 'Name') || u.name;
  const currency = str(b.currency ?? u.currency, 4, 'Currency') || '$';
  const wu = ['kg', 'lb'].includes(b.weight_unit) ? b.weight_unit : u.weight_unit;
  db.prepare('UPDATE users SET name=?,currency=?,weight_unit=? WHERE id=?').run(name, currency, wu, u.id);
  return { user: { ...publicUser(u), name, currency, weight_unit: wu } };
});

route('POST', '/api/password', (req, res, u, b) => {
  const r = db.prepare('SELECT * FROM users WHERE id=?').get(u.id);
  const given = Buffer.from(hashPw(String(b.current ?? ''), r.salt), 'hex');
  if (!crypto.timingSafeEqual(given, Buffer.from(r.hash, 'hex'))) throw new HttpError(401, 'Current password is wrong');
  const np = String(b.next ?? '');
  if (np.length < 6 || np.length > 200) throw bad('New password must be at least 6 characters');
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('UPDATE users SET salt=?,hash=? WHERE id=?').run(salt, hashPw(np, salt), u.id);
  db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(u.id, u.token);
  return { ok: true };
});

// ---------- trackers ----------
const ownTracker = (id, uid) => {
  const r = db.prepare('SELECT * FROM trackers WHERE id=? AND user_id=?').get(Number(id), uid);
  if (!r) throw new HttpError(404, 'Tracker not found');
  return r;
};

route('GET', '/api/trackers', (req, res, u) =>
  ({ trackers: db.prepare('SELECT * FROM trackers WHERE user_id=? ORDER BY position,id').all(u.id).map(rowTracker) }));

route('POST', '/api/trackers', (req, res, u, b) => {
  const t = cleanTracker(b, null);
  const start = DATE_RE.test(b.today || '') ? b.today : todayStr();
  const pos = db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS p FROM trackers WHERE user_id=?').get(u.id).p;
  if (db.prepare('SELECT COUNT(*) c FROM trackers WHERE user_id=?').get(u.id).c >= 40) throw bad('Tracker limit reached');
  const info = insertTracker.run(u.id, t.name, t.icon, t.kind, t.unit, t.goal, t.direction, t.period, t.schedule_time, t.options, t.quick, t.step, pos, start);
  return { tracker: rowTracker(db.prepare('SELECT * FROM trackers WHERE id=?').get(Number(info.lastInsertRowid))) };
});

route('PUT', '/api/trackers/:id', (req, res, u, b, p) => {
  const ex = rowTracker(ownTracker(p.id, u.id));
  const t = cleanTracker(b, ex);
  db.prepare(`UPDATE trackers SET name=?,icon=?,unit=?,goal=?,direction=?,period=?,schedule_time=?,options=?,quick=?,step=? WHERE id=?`)
    .run(t.name, t.icon, t.unit, t.goal, t.direction, t.period, t.schedule_time, t.options, t.quick, t.step, ex.id);
  return { tracker: rowTracker(db.prepare('SELECT * FROM trackers WHERE id=?').get(ex.id)) };
});

route('DELETE', '/api/trackers/:id', (req, res, u, b, p) => {
  const ex = ownTracker(p.id, u.id);
  db.prepare('DELETE FROM trackers WHERE id=?').run(ex.id);
  return { ok: true };
});

route('POST', '/api/trackers/:id/options', (req, res, u, b, p) => {
  const ex = rowTracker(ownTracker(p.id, u.id));
  const opt = str(b.option ?? '', 40, 'Option');
  if (!opt) throw bad('Option is empty');
  const list = jsonArr([...ex.options, opt]);
  db.prepare('UPDATE trackers SET options=? WHERE id=?').run(JSON.stringify(list), ex.id);
  return { options: list };
});

// ---------- entries ----------
route('GET', '/api/entries', (req, res, u, b, p, q) => {
  const from = q.get('from'), to = q.get('to');
  if (!DATE_RE.test(from || '') || !DATE_RE.test(to || '')) throw bad('from/to required (YYYY-MM-DD)');
  const tid = q.get('tracker');
  const rows = tid
    ? db.prepare('SELECT * FROM entries WHERE user_id=? AND tracker_id=? AND date>=? AND date<=? ORDER BY date,id').all(u.id, Number(tid), from, to)
    : db.prepare('SELECT * FROM entries WHERE user_id=? AND date>=? AND date<=? ORDER BY date,id').all(u.id, from, to);
  return { entries: rows.map(rowEntry) };
});

// ---------- money months ("close this month, start the next") ----------
// A user closes the current money month whenever they like (e.g. when salary arrives). Each close stores the last day of
// the month that just ended; the next month starts the day after.
route('GET', '/api/cycles', (req, res, u) =>
  ({ ends: db.prepare('SELECT end_date FROM money_cycles WHERE user_id=? ORDER BY end_date').all(u.id).map((r) => r.end_date) }));

route('POST', '/api/cycles/close', (req, res, u, b) => {
  if (!DATE_RE.test(b.start_date || '')) throw bad('Pick the day the new month starts');
  const today = new Date(), p = (n) => String(n).padStart(2, '0');
  const todayS = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`;
  if (b.start_date > addD(todayS, 1)) throw bad('The new month can’t start in the future');
  const end = addD(b.start_date, -1);
  const last = db.prepare('SELECT MAX(end_date) m FROM money_cycles WHERE user_id=?').get(u.id).m;
  if (last && end <= last) throw bad('That day is inside a month you already closed');
  db.prepare('INSERT INTO money_cycles(user_id,end_date) VALUES (?,?)').run(u.id, end);
  return { ok: true, end };
});

route('DELETE', '/api/cycles/last', (req, res, u) => {
  const last = db.prepare('SELECT MAX(end_date) m FROM money_cycles WHERE user_id=?').get(u.id).m;
  if (!last) throw bad('Nothing to undo');
  db.prepare('DELETE FROM money_cycles WHERE user_id=? AND end_date=?').run(u.id, last);
  return { ok: true };
});

// ---------- income ----------
route('GET', '/api/income', (req, res, u, b, p, q) => {
  const from = q.get('from'), to = q.get('to');
  if (!DATE_RE.test(from || '') || !DATE_RE.test(to || '')) throw bad('from/to required (YYYY-MM-DD)');
  return { income: db.prepare('SELECT id,date,amount,source,note FROM income WHERE user_id=? AND date>=? AND date<=? ORDER BY date,id').all(u.id, from, to) };
});

route('POST', '/api/income', (req, res, u, b) => {
  if (!DATE_RE.test(b.date || '')) throw bad('Invalid date');
  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e10) throw bad('Enter an income amount');
  const source = str(b.source ?? '', 40, 'Source'), note = str(b.note ?? '', 200, 'Note');
  if (db.prepare('SELECT COUNT(*) c FROM income WHERE user_id=?').get(u.id).c >= 20000) throw bad('Too many entries');
  const info = db.prepare('INSERT INTO income(user_id,date,amount,source,note) VALUES (?,?,?,?,?)').run(u.id, b.date, amount, source, note);
  return { income: db.prepare('SELECT id,date,amount,source,note FROM income WHERE id=?').get(Number(info.lastInsertRowid)) };
});

route('DELETE', '/api/income/:id', (req, res, u, b, p) => {
  const r = db.prepare('DELETE FROM income WHERE id=? AND user_id=?').run(Number(p.id), u.id);
  if (!r.changes) throw new HttpError(404, 'Income entry not found');
  return { ok: true };
});

// ---------- fixed monthly expenses (rent, SIP, EMI, ...) ----------
const FIXED_TYPES = ['rent', 'sip', 'emi', 'insurance', 'bill', 'other'];
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
function cleanFixed(b) {
  const name = str(b.name ?? '', 40, 'Name');
  if (!name) throw bad('Name is required');
  if (!FIXED_TYPES.includes(b.type)) throw bad('Invalid type');
  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e10) throw bad('Enter an amount');
  const day = Math.round(Number(b.day));
  if (!Number.isFinite(day) || day < 1 || day > 31) throw bad('Due day must be 1–31');
  if (!MONTH_RE.test(b.start_month || '')) throw bad('Invalid start month');
  const end = b.end_month ? String(b.end_month) : null;
  if (end && (!MONTH_RE.test(end) || end < b.start_month)) throw bad('End month must be on or after the start month');
  return { name, type: b.type, amount, day, start_month: b.start_month, end_month: end };
}
route('GET', '/api/fixed', (req, res, u) =>
  ({ fixed: db.prepare('SELECT id,name,type,amount,day,start_month,end_month FROM fixed_expenses WHERE user_id=? ORDER BY day,id').all(u.id) }));

route('POST', '/api/fixed', (req, res, u, b) => {
  const f = cleanFixed(b);
  if (db.prepare('SELECT COUNT(*) c FROM fixed_expenses WHERE user_id=?').get(u.id).c >= 100) throw bad('Fixed expense limit reached');
  const info = db.prepare('INSERT INTO fixed_expenses(user_id,name,type,amount,day,start_month,end_month) VALUES (?,?,?,?,?,?,?)')
    .run(u.id, f.name, f.type, f.amount, f.day, f.start_month, f.end_month);
  return { fixed: { id: Number(info.lastInsertRowid), ...f } };
});

route('PUT', '/api/fixed/:id', (req, res, u, b, p) => {
  const f = cleanFixed(b);
  const r = db.prepare('UPDATE fixed_expenses SET name=?,type=?,amount=?,day=?,start_month=?,end_month=? WHERE id=? AND user_id=?')
    .run(f.name, f.type, f.amount, f.day, f.start_month, f.end_month, Number(p.id), u.id);
  if (!r.changes) throw new HttpError(404, 'Not found');
  return { fixed: { id: Number(p.id), ...f } };
});

route('DELETE', '/api/fixed/:id', (req, res, u, b, p) => {
  const r = db.prepare('DELETE FROM fixed_expenses WHERE id=? AND user_id=?').run(Number(p.id), u.id);
  if (!r.changes) throw new HttpError(404, 'Not found');
  return { ok: true };
});

// ---------- streaks ----------
// A streak = consecutive days (or weeks, for weekly goals) in which the goal was met. A miss resets it to 0.
//  - "at least" goal: today is pending until reached; yesterday not reached => broken.
//  - "at most" goal: today is pending while within the limit (a day is only achieved once it ends); over the limit => broken now.
const dayMs = 86400000;
const pd = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const fd = (ms) => new Date(ms).toISOString().slice(0, 10);
const addD = (s, n) => fd(pd(s) + n * dayMs);
const wkStart = (s) => fd(pd(s) - ((new Date(pd(s)).getUTCDay() + 6) % 7) * dayMs);

function bucketStatus(direction, goal, total, isCurrent) {
  if (direction === 'atleast') return total >= goal ? 'met' : (isCurrent ? 'pending' : 'miss');
  return total <= goal ? (isCurrent ? 'pending' : 'met') : 'miss';
}
// gym workout days: bitmask over Mon(bit0)..Sun(bit6). Default 63 = every day except Sunday.
const DEFAULT_GYM_MASK = 63;
function gymMask(userId) {
  const r = db.prepare("SELECT target FROM gym_goals WHERE user_id=? AND kind='workout_days'").get(userId);
  return r ? r.target : DEFAULT_GYM_MASK;
}
const isWorkoutDay = (mask, dateStr) => (mask >> ((new Date(pd(dateStr)).getUTCDay() + 6) % 7)) & 1;

function streakOf(all) {
  const statuses = all.filter((s) => s !== 'rest'); // rest days neither extend nor break a streak
  let run = 0, best = 0;
  for (const s of statuses) { if (s === 'met') { run++; if (run > best) best = run; } else if (s === 'miss') run = 0; }
  let i = statuses.length - 1;
  while (i >= 0 && statuses[i] === 'pending') i--;
  let current = 0;
  for (; i >= 0 && statuses[i] === 'met'; i--) current++;
  return { current, best };
}
// chronological list of {key,total} buckets from start..today for daily or weekly periods
function buckets(period, start, today, byDay) {
  const out = [];
  const from = addD(today, -730) > start ? addD(today, -730) : start;
  if (period === 'week') {
    for (let w = wkStart(from); w <= wkStart(today); w = addD(w, 7)) {
      let total = 0; for (let i = 0; i < 7; i++) total += byDay.get(addD(w, i)) || 0;
      out.push({ key: w, total, current: w === wkStart(today) });
    }
  } else {
    for (let d = from; d <= today; d = addD(d, 1)) out.push({ key: d, total: byDay.get(d) || 0, current: d === today });
  }
  return out;
}

route('GET', '/api/streaks', (req, res, u, b, p, q) => {
  const today = DATE_RE.test(q.get('today') || '') ? q.get('today') : todayStr();
  const trackers = db.prepare('SELECT * FROM trackers WHERE user_id=? ORDER BY position,id').all(u.id);
  const sumsFor = db.prepare('SELECT date, SUM(value) AS v FROM entries WHERE tracker_id=? GROUP BY date');
  const result = [];
  const dailyForOverall = []; // {start, map date->status}
  for (const t of trackers) {
    if (t.goal == null || t.kind === 'workout') continue;
    const byDay = new Map(sumsFor.all(t.id).map((r) => [r.date, r.v]));
    const bs = buckets(t.period, t.start_date, today, byDay);
    const st = bs.map((x) => bucketStatus(t.direction, t.goal, x.total, x.current));
    result.push({ tracker_id: t.id, name: t.name, icon: t.icon, period: t.period, direction: t.direction, ...streakOf(st), today: st[st.length - 1] || 'pending' });
    if (t.period === 'day') dailyForOverall.push(new Map(bs.map((x, i) => [x.key, st[i]])));
  }
  // overall: every daily goal met on the same day
  let overall = null;
  if (dailyForOverall.length) {
    const statuses = [];
    const first = addD(today, -730);
    const starts = dailyForOverall.map((m) => [...m.keys()][0]).sort();
    for (let d = starts[0] > first ? starts[0] : first; d <= today; d = addD(d, 1)) {
      const sts = dailyForOverall.map((m) => m.get(d)).filter(Boolean);
      if (!sts.length) continue;
      statuses.push(sts.includes('miss') ? 'miss' : sts.includes('pending') ? 'pending' : 'met');
    }
    overall = { ...streakOf(statuses), today: statuses[statuses.length - 1] || 'pending', goals: dailyForOverall.length };
  }
  // gym: a workout is expected on every workout day (default Mon-Sat); a missed workout day breaks the streak, rest days are skipped
  let gym = null;
  const gt = trackers.find((t) => t.kind === 'workout');
  if (gt) {
    const mask = gymMask(u.id);
    const worked = new Set(db.prepare('SELECT DISTINCT date FROM entries WHERE tracker_id=? AND json_extract(extra,\'$.stretch\') IS NULL').all(gt.id).map((r) => r.date));
    const from = addD(today, -730) > gt.start_date ? addD(today, -730) : gt.start_date;
    const st = [];
    for (let d = from; d <= today; d = addD(d, 1)) {
      if (!isWorkoutDay(mask, d)) st.push('rest');
      else if (worked.has(d)) st.push('met');
      else st.push(d === today ? 'pending' : 'miss');
    }
    gym = { ...streakOf(st), today: st[st.length - 1] || 'pending', mask, todayIsRest: !isWorkoutDay(mask, today), doneToday: worked.has(today) };
  }
  return { streaks: result, overall, gym };
});

// ---------- expense category budgets ----------
route('GET', '/api/cat-goals', (req, res, u) =>
  ({ goals: db.prepare('SELECT tracker_id,category,amount,period FROM cat_goals WHERE user_id=?').all(u.id) }));

route('PUT', '/api/cat-goals', (req, res, u, b) => {
  const t = ownTracker(b.tracker_id, u.id);
  if (t.kind !== 'expense') throw bad('Budgets are only for money trackers');
  const category = str(b.category ?? '', 40, 'Category');
  if (!category) throw bad('Category is required');
  const amount = b.amount === '' || b.amount == null ? 0 : Number(b.amount);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e9) throw bad('Invalid budget');
  const period = b.period ?? 'month';
  if (!['day', 'week', 'month'].includes(period)) throw bad('Invalid period');
  if (amount === 0) db.prepare('DELETE FROM cat_goals WHERE tracker_id=? AND category=?').run(t.id, category);
  else db.prepare(`INSERT INTO cat_goals(user_id,tracker_id,category,amount,period) VALUES (?,?,?,?,?)
    ON CONFLICT(tracker_id,category) DO UPDATE SET amount=excluded.amount, period=excluded.period`).run(u.id, t.id, category, amount, period);
  return { ok: true };
});

// ---------- gym goals ----------
const GYM_KINDS = ['weekly_days', 'weekly_sets', 'exercise_weight', 'workout_days'];
route('GET', '/api/gym-goals', (req, res, u) =>
  ({ goals: db.prepare('SELECT kind,exercise,target FROM gym_goals WHERE user_id=?').all(u.id) }));

route('PUT', '/api/gym-goals', (req, res, u, b) => {
  if (!GYM_KINDS.includes(b.kind)) throw bad('Invalid goal type');
  const exercise = b.kind === 'exercise_weight' ? str(b.exercise ?? '', 80, 'Exercise') : '';
  if (b.kind === 'exercise_weight' && !exercise) throw bad('Pick an exercise');
  const target = b.target === '' || b.target == null ? 0 : Number(b.target);
  if (!Number.isFinite(target) || target < 0 || target > 100000) throw bad('Invalid target');
  if (b.kind === 'weekly_days' && target > 7) throw bad('Workouts per week can be at most 7');
  if (b.kind === 'workout_days' && target !== 0 && (!Number.isInteger(target) || target > 127)) throw bad('Pick at least one workout day');
  if (target === 0) db.prepare('DELETE FROM gym_goals WHERE user_id=? AND kind=? AND exercise=?').run(u.id, b.kind, exercise);
  else db.prepare(`INSERT INTO gym_goals(user_id,kind,exercise,target) VALUES (?,?,?,?)
    ON CONFLICT(user_id,kind,exercise) DO UPDATE SET target=excluded.target`).run(u.id, b.kind, exercise, target);
  return { ok: true };
});

route('POST', '/api/entries', (req, res, u, b) => {
  const t = rowTracker(ownTracker(b.tracker_id, u.id));
  if (!DATE_RE.test(b.date || '')) throw bad('Invalid date');
  const value = Number(b.value);
  if (!Number.isFinite(value) || value < 0 || value > 1e7) throw bad('Invalid amount');
  if (value === 0 && t.kind !== 'habit') throw bad('Amount must be more than 0');
  const label = str(b.label ?? '', 80, 'Label');
  if (['expense', 'workout'].includes(t.kind) && !label) throw bad(t.kind === 'expense' ? 'Pick a category' : 'Pick an exercise');
  const extra = b.extra && typeof b.extra === 'object' && !Array.isArray(b.extra) ? b.extra : {};
  const clean = {};
  for (const k of ['note', 'notes']) if (typeof extra[k] === 'string') clean[k] = extra[k].trim().slice(0, 500);
  for (const k of ['sets', 'reps', 'weight']) if (extra[k] != null && extra[k] !== '' && Number.isFinite(Number(extra[k]))) clean[k] = Number(extra[k]);
  if (b.time && TIME_RE.test(b.time)) clean.time = b.time;
  let storedValue = value;
  // stretching: just a name, before ('pre') or after ('post') the workout. Doesn't count as a workout day.
  if (t.kind === 'workout' && extra.stretch) {
    if (!['pre', 'post'].includes(extra.stretch)) throw bad('Pick pre or post workout');
    clean.stretch = extra.stretch;
    storedValue = 1;
  }
  // gym cardio: machine name (label) + an amount in minutes or a count
  if (t.kind === 'workout' && extra.cardio && !clean.stretch) {
    const amount = Number(extra.amount), unit = extra.unit;
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw bad('Enter how long or how many');
    if (!['min', 'count'].includes(unit)) throw bad('Pick minutes or count');
    clean.cardio = true; clean.amount = amount; clean.unit = unit;
    storedValue = 1;
  }
  // gym: each set can have its own reps and weight
  if (t.kind === 'workout' && !clean.cardio && !clean.stretch && Array.isArray(extra.setList)) {
    const list = extra.setList.slice(0, 40).map((s) => ({ reps: Math.round(Number(s?.reps)), weight: s?.weight === '' || s?.weight == null ? 0 : Number(s.weight) }));
    if (!list.length) throw bad('Add at least one set');
    for (const s of list) {
      if (!Number.isFinite(s.reps) || s.reps < 1 || s.reps > 10000) throw bad('Each set needs reps (1 or more)');
      if (!Number.isFinite(s.weight) || s.weight < 0 || s.weight > 100000) throw bad('Invalid weight');
    }
    clean.setList = list;
    clean.sets = list.length;
    const top = list.reduce((a, s) => (s.weight > a.weight ? s : a), list[0]); // heaviest set
    clean.weight = top.weight || 0;
    clean.reps = top.reps;
    storedValue = list.length;
  }
  const info = db.prepare('INSERT INTO entries(user_id,tracker_id,date,value,label,extra) VALUES (?,?,?,?,?,?)')
    .run(u.id, t.id, b.date, storedValue, label, JSON.stringify(clean));
  // remember new option automatically
  if (label && !clean.cardio && !clean.stretch && ['expense', 'workout', 'learning'].includes(t.kind) && !t.options.some((o) => o.toLowerCase() === label.toLowerCase())) {
    db.prepare('UPDATE trackers SET options=? WHERE id=?').run(JSON.stringify(jsonArr([...t.options, label])), t.id);
  }
  return { entry: rowEntry(db.prepare('SELECT * FROM entries WHERE id=?').get(Number(info.lastInsertRowid))) };
});

route('DELETE', '/api/entries/:id', (req, res, u, b, p) => {
  const r = db.prepare('DELETE FROM entries WHERE id=? AND user_id=?').run(Number(p.id), u.id);
  if (!r.changes) throw new HttpError(404, 'Entry not found');
  return { ok: true };
});

// ---------- web push (VAPID, payload-less: the service worker asks /api/due what to show) ----------
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:routine-tracker@example.com';
const vapidFile = path.join(DATA_DIR, 'vapid.json');
if (!fs.existsSync(vapidFile)) {
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(vapidFile, JSON.stringify({ priv: kp.privateKey.export({ format: 'jwk' }), pub: kp.publicKey.export({ format: 'jwk' }) }), { mode: 0o600 });
}
const vapid = JSON.parse(fs.readFileSync(vapidFile, 'utf8'));
const vapidPrivate = crypto.createPrivateKey({ key: vapid.priv, format: 'jwk' });
const b64u = (b) => Buffer.from(b).toString('base64url');
const vapidPublic = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(vapid.pub.x, 'base64url'), Buffer.from(vapid.pub.y, 'base64url')]));

function vapidHeader(endpoint) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: VAPID_SUBJECT }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: vapidPrivate, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${vapidPublic}`;
}

// endpoints come from the client, so only call public https hosts (avoid server-side request forgery)
function safeEndpoint(ep) {
  let u; try { u = new URL(ep); } catch { return false; }
  if (process.env.PUSH_ALLOW_INSECURE === '1') return true;
  const host = u.hostname;
  return u.protocol === 'https:' && !/^(localhost|.*\.(local|internal|localhost))$/i.test(host) && !/^[\d.]+$/.test(host) && !host.includes(':') && ep.length < 1000;
}

async function sendPush(sub) {
  try {
    const r = await fetch(sub.endpoint, { method: 'POST', headers: { Authorization: vapidHeader(sub.endpoint), TTL: '3600', Urgency: 'normal', 'Content-Length': '0' }, signal: AbortSignal.timeout(10000) });
    if (r.status === 404 || r.status === 410) db.prepare('DELETE FROM push_subs WHERE id=?').run(sub.id);
    else if (!r.ok) console.warn('push failed', r.status);
    return r.ok;
  } catch (e) { console.warn('push error', e.message); return false; }
}

function localNow(tz) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const g = (t) => p.find((x) => x.type === t).value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, min: Number(g('hour')) * 60 + Number(g('minute')) };
}
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

// trackers whose scheduled time has passed (within `window` minutes) and aren't logged for that day yet
function dueTrackers(userId, date, min, window) {
  const rows = db.prepare('SELECT id,name,icon,kind,schedule_time FROM trackers WHERE user_id=? AND schedule_time IS NOT NULL').all(userId);
  const mask = gymMask(userId);
  return rows.filter((t) => {
    if (t.kind === 'workout' && !isWorkoutDay(mask, date)) return false; // no gym reminders on rest days
    const d = min - toMin(t.schedule_time);
    if (d < 0 || d >= window) return false;
    return !db.prepare("SELECT 1 FROM entries WHERE tracker_id=? AND date=? AND json_extract(extra,'$.stretch') IS NULL LIMIT 1").get(t.id, date);
  });
}

const sentPush = new Set();
function pushTick() {
  const subs = db.prepare('SELECT * FROM push_subs').all();
  for (const sub of subs) {
    let now; try { now = localNow(sub.tz); } catch { continue; }
    for (const t of dueTrackers(sub.user_id, now.date, now.min, 5)) {
      const key = `${sub.id}:${t.id}:${now.date}`;
      if (sentPush.has(key)) continue;
      sentPush.add(key);
      sendPush(sub);
    }
  }
  if (sentPush.size > 5000) sentPush.clear();
}
setInterval(pushTick, 30_000).unref();

route('GET', '/api/push/key', () => ({ key: vapidPublic }));

route('POST', '/api/push/subscribe', (req, res, u, b) => {
  const ep = String(b.endpoint || '');
  if (!safeEndpoint(ep)) throw bad('Unsupported push endpoint');
  let tz = String(b.tz || 'UTC');
  try { localNow(tz); } catch { tz = 'UTC'; }
  db.prepare(`INSERT INTO push_subs(user_id,endpoint,tz) VALUES (?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, tz=excluded.tz`).run(u.id, ep, tz);
  return { ok: true };
});

route('POST', '/api/push/unsubscribe', (req, res, u, b) => {
  db.prepare('DELETE FROM push_subs WHERE endpoint=? AND user_id=?').run(String(b.endpoint || ''), u.id);
  return { ok: true };
});

route('POST', '/api/push/test', async (req, res, u) => {
  const subs = db.prepare('SELECT * FROM push_subs WHERE user_id=?').all(u.id);
  if (!subs.length) throw bad('Reminders are not enabled on this device');
  const results = await Promise.all(subs.map(sendPush));
  return { sent: results.filter(Boolean).length };
});

// called by the service worker when a push arrives
route('GET', '/api/due', (req, res, u, b, p, q) => {
  const date = q.get('date'), time = q.get('time');
  if (!DATE_RE.test(date || '') || !TIME_RE.test(time || '')) throw bad('date/time required');
  return { items: dueTrackers(u.id, date, toMin(time), 180).map((t) => ({ name: t.name, icon: t.icon, time: t.schedule_time })) };
});

// ---------- static ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC, decodeURIComponent(rel)));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  if (!url.pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, url.pathname);
  }
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      let user = null;
      if (r.auth) {
        user = getUser(req);
        if (!user) throw new HttpError(401, 'Please log in');
        if (user.refresh) setSessionCookie(req, res, user.token); // keep the device's cookie fresh while it's in use
      }
      if (req.method !== 'GET') {
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'Bad origin');
      }
      const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req);
      return send(200, await r.handler(req, res, user, body, params, url.searchParams));
    }
    throw new HttpError(404, 'Not found');
  } catch (e) {
    if (e instanceof HttpError) return send(e.status, { error: e.message });
    console.error(e);
    send(500, { error: 'Server error' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Routine Tracker running on:\n  http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) console.log(`  http://${i.address}:${PORT}   <- open this on your phone (same Wi-Fi)`);
});
