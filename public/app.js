'use strict';
/* Routine Tracker — vanilla JS single-page app */

// ---------- utils ----------
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseD = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return ymd(d); };
const weekStart = (s) => { const d = parseD(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); };
const diffDays = (a, b) => Math.round((parseD(b) - parseD(a)) / 864e5);
const todayS = () => ymd(new Date());
const nowMin = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const num = (n) => { n = Number(n); const v = Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 100) / 100; return v.toLocaleString(undefined, { maximumFractionDigits: 2 }); };
const sum = (a) => a.reduce((x, y) => x + y, 0);

// native append() prints "null"/"false" for empty optional children; skip them like h() does
const nativeAppend = Element.prototype.append;
Element.prototype.append = function (...kids) { return nativeAppend.apply(this, kids.filter((k) => k != null && k !== false)); };

function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else if (v === true) e.setAttribute(k, '');
    else e.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

let toastTimer;
function toast(msg, bad) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, 2200);
}

async function api(method, url, body) {
  let r;
  try { r = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw Object.assign(new Error('Can’t reach the server — check your connection'), { network: true }); } // offline is NOT a logout
  let d = {}; try { d = await r.json(); } catch { /* empty */ }
  if (!r.ok) {
    // only a real "no valid session" answer from the server ends the session on screen
    if (r.status === 401 && state.user && !url.includes('/login') && !url.includes('/password')) { state.user = null; renderAuth(); }
    throw Object.assign(new Error(d.error || 'Something went wrong'), { status: r.status });
  }
  return d;
}

// ---------- state ----------
const state = { user: null, trackers: [], date: todayS(), weekEntries: [], tab: 'today', range: 7 };
const app = document.getElementById('app');
const cur = () => state.user?.currency || '$';

function fmtVal(t, n) {
  n = num(n);
  if (t.kind === 'expense') return cur() + n;
  if (t.kind === 'workout') return `${n} sets`;
  if (t.kind === 'habit') return `${n}×`;
  return t.unit ? `${n} ${t.unit}` : n;
}
function fmtGoal(t) {
  if (t.goal == null) return '';
  const w = t.direction === 'atleast' ? '≥' : '≤';
  return `${w} ${fmtVal(t, t.goal)}${t.period === 'week' ? '/wk' : ''}`;
}
function goalState(t, total) {
  if (t.goal == null) return null;
  const pct = t.goal > 0 ? (total / t.goal) * 100 : (total > 0 ? 100 : 0);
  if (t.direction === 'atleast') return { state: total >= t.goal ? 'met' : 'prog', pct: Math.min(100, pct), label: total >= t.goal ? 'Goal met ✓' : `${Math.round(pct)}%` };
  if (total > t.goal) return { state: 'over', pct: 100, label: 'Over limit' };
  return { state: pct >= 80 ? 'warn' : 'ok', pct, label: pct >= 80 ? 'Near limit' : 'On track ✓' };
}

// ---------- sheet ----------
function openSheet(title, build) {
  const close = () => { back.remove(); if (!document.querySelector('.backdrop')) document.body.classList.remove('lock'); };
  const body = h('div', { class: 'sheet-body' });
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-label': title },
    h('div', { class: 'sheet-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, '✕')), body);
  const back = h('div', { class: 'backdrop', onclick: (e) => { if (e.target === back) close(); } }, sheet);
  document.body.append(back); document.body.classList.add('lock');
  build(body, close);
  return close;
}

function seg(options, value, onChange) {
  const box = h('div', { class: 'seg' });
  const draw = () => {
    box.replaceChildren(...options.map(([v, l]) => h('button', { type: 'button', class: v === value ? 'on' : '', onclick: () => { value = v; draw(); onChange(v); } }, l)));
  };
  draw();
  return box;
}

// chip picker with inline "+ New"
function picker(options, selected, newText, onChange, subFn, searchable) {
  let sel = selected || '', adding = false, pending = null;
  const opts = [...options];
  const box = h('div', { class: 'chips' });
  let q = '';
  const search = h('input', { type: 'search', class: 'pick-search', placeholder: 'Search…', autocomplete: 'off', 'aria-label': 'Search' });
  const wrap = h('div', {}, box);
  const draw = () => {
    box.replaceChildren();
    const useSearch = searchable && opts.length >= 6;
    if (useSearch) { search.placeholder = `Search ${opts.length} saved…`; box.classList.add('scroll'); if (!search.isConnected) wrap.insertBefore(search, box); }
    else { search.remove(); box.classList.remove('scroll'); q = ''; }
    const needle = useSearch ? q.trim().toLowerCase() : '';
    const shown = opts.filter((o) => !needle || o.toLowerCase().includes(needle) || o === sel);
    if (needle && shown.length === (sel ? 1 : 0)) box.append(h('span', { class: 'note', style: 'padding:6px 2px' }, `No other saved match for “${q.trim()}”.`));
    shown.forEach((o) => {
      const sub = subFn ? subFn(o) : null;
      box.append(h('button', { type: 'button', class: 'chip' + (o === sel ? ' on' : '') + (sub ? ' two-line' : ''), onclick: () => { sel = o; adding = false; pending = null; draw(); onChange && onChange(o); } },
        o, sub && h('small', { class: sub.cls || '' }, sub.text)));
    });
    if (!adding) {
      box.append(h('button', { type: 'button', class: 'chip add', onclick: () => { const pre = q.trim(); adding = true; draw(); const i = box.querySelector('input'); if (pre && !opts.some((o) => o.toLowerCase() === pre.toLowerCase())) i.value = pre; i.focus(); } }, newText));
    } else {
      const inp = h('input', { type: 'text', maxlength: '40', placeholder: 'Name…', style: 'flex:1;min-width:140px' });
      pending = inp;
      const commit = () => {
        const v = inp.value.trim();
        adding = false; pending = null;
        if (v) { const ex = opts.find((o) => o.toLowerCase() === v.toLowerCase()); if (!ex) opts.push(v); sel = ex || v; onChange && onChange(sel); }
        draw();
      };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
      box.append(inp, h('button', { type: 'button', class: 'btn sm', onclick: commit }, 'Add'));
    }
  };
  search.addEventListener('input', () => { q = search.value; draw(); });
  draw();
  // a name typed in the "new" box but not yet confirmed with Add still counts when the form is saved
  const get = () => { if (adding && pending && pending.value.trim()) { const v = pending.value.trim(), ex = opts.find((o) => o.toLowerCase() === v.toLowerCase()); if (!ex) opts.push(v); sel = ex || v; adding = false; pending = null; draw(); onChange && onChange(sel); } return sel; };
  return { node: wrap, get, set: (v) => { sel = v; draw(); } };
}

// ---------- auth ----------
function renderAuth() {
  document.querySelector('.nav')?.remove();
  let mode = 'login';
  const root = h('div', { class: 'shell auth-shell' });
  const draw = () => {
    const err = h('div', { class: 'err' });
    const f = {
      name: h('input', { type: 'text', autocomplete: 'name', maxlength: '40', placeholder: 'e.g. Aman' }),
      user: h('input', { type: 'text', autocomplete: 'username', autocapitalize: 'none', autocorrect: 'off', maxlength: '30', placeholder: 'username' }),
      pass: h('input', { type: 'password', autocomplete: mode === 'login' ? 'current-password' : 'new-password', placeholder: mode === 'login' ? 'password' : 'min 6 characters' }),
      cur: h('select', {}, ...['$', '₹', '€', '£', '¥', 'AED', 'Rs'].map((c) => h('option', { value: c }, c))),
    };
    const submit = async (e) => {
      e.preventDefault(); err.textContent = ''; btn.disabled = true;
      try {
        const body = { username: f.user.value, password: f.pass.value };
        if (mode === 'register') Object.assign(body, { name: f.name.value, currency: f.cur.value, today: todayS() });
        const d = await api('POST', mode === 'login' ? '/api/login' : '/api/register', body);
        state.user = d.user; state.date = todayS(); start();
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    };
    const btn = h('button', { class: 'btn block', type: 'submit' }, mode === 'login' ? 'Log in' : 'Create account');
    root.replaceChildren(
      h('div', { class: 'hero' },
        h('img', { src: '/icon.svg', alt: '' }), h('h1', {}, 'Routine Tracker'),
        h('p', {}, 'Build streaks. Hit your goals.'),
        h('div', { class: 'pills' }, ['💧 Water', '😴 Sleep', '🏋️ Gym', '💰 Money', '📚 Learning'].map((x) => h('span', {}, x)))),
      h('form', { class: 'card', onsubmit: submit },
        h('div', { style: 'margin-bottom:14px' }, seg([['login', 'Log in'], ['register', 'Sign up']], mode, (v) => { mode = v; draw(); })),
        mode === 'register' && h('label', { class: 'field' }, h('span', {}, 'Your name'), f.name),
        h('label', { class: 'field' }, h('span', {}, 'Username'), f.user),
        h('label', { class: 'field' }, h('span', {}, 'Password'), f.pass),
        mode === 'register' && h('label', { class: 'field' }, h('span', {}, 'Currency for expenses'), f.cur),
        err, btn),
      h('p', { class: 'note', style: 'text-align:center' }, 'Each person gets their own private account.'));
  };
  draw();
  app.replaceChildren(root);
}

// ---------- shell / nav ----------
const TABS = [['today', '🏠', 'Today'], ['gym', '🏋️', 'Gym'], ['money', '💰', 'Money'], ['insights', '📊', 'Insights'], ['trackers', '🧩', 'Trackers'], ['me', '👤', 'Me']];
const NAV_ICONS = {
  today: '<path d="M3.5 11 12 4l8.5 7"/><path d="M5.5 9.8V19a1 1 0 0 0 1 1H10v-5h4v5h3.5a1 1 0 0 0 1-1V9.8"/>',
  gym: '<path d="M6.5 6.5v11M17.5 6.5v11M3.5 9.5v5M20.5 9.5v5M6.5 12h11"/>',
  money: '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3"/><path d="M4 7.5V17a2 2 0 0 0 2 2h13a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1H6.5A2.5 2.5 0 0 1 4 7.5Z"/><circle cx="16.3" cy="13.5" r="1.1" fill="currentColor" stroke="none"/>',
  insights: '<path d="M5 20v-8M12 20V5M19 20v-5"/>',
  trackers: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.7"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.7"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.7"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.7"/>',
  me: '<circle cx="12" cy="8.5" r="3.6"/><path d="M5 20c.9-3.7 3.6-5.6 7-5.6s6.1 1.9 7 5.6"/>',
};
const svgIcon = (key) => { const s = document.createElement('span'); s.className = 'ni'; s.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${NAV_ICONS[key]}</svg>`; return s; };

function renderNav() {
  document.querySelector('.nav')?.remove();
  document.body.append(h('nav', { class: 'nav' }, h('div', { class: 'in' },
    TABS.map(([k, , l]) => h('button', { class: state.tab === k ? 'on' : '', 'aria-label': l, 'aria-current': state.tab === k ? 'page' : null, onclick: () => go(k) }, svgIcon(k), l)))));
}

// each tracker gets its own accent colour (known names first, otherwise derived from the name)
const TRACKER_HUES = { water: 205, cigarettes: 24, expenses: 152, sleep: 255, gym: 8, learning: 38 };
function trackerColor(t) {
  const key = t.name.toLowerCase();
  let hue = TRACKER_HUES[key];
  if (hue == null) { let n = 0; for (const c of key) n = (n * 31 + c.charCodeAt(0)) % 360; hue = n; }
  return `hsl(${hue} 78% 55%)`;
}
// circular progress ring used on tracker cards
function ring(g) {
  const C = 2 * Math.PI * 24;
  const wrap = document.createElement('div');
  wrap.className = 'pwrap';
  wrap.innerHTML = `<svg class="pring ${g.state}" viewBox="0 0 58 58"><circle class="tr" cx="29" cy="29" r="24" fill="none" stroke-width="6"/><circle class="pg" cx="29" cy="29" r="24" fill="none" stroke-width="6" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${C.toFixed(1)}"/></svg><span>${g.state === 'met' ? '✓' : Math.round(g.pct) + '%'}</span>`;
  setTimeout(() => { const pg = wrap.querySelector('.pg'); if (pg) pg.style.strokeDashoffset = (C * (1 - g.pct / 100)).toFixed(1); }, 60);
  return wrap;
}
function go(tab) { state.tab = tab; history.replaceState(null, '', '#' + tab); render(); window.scrollTo(0, 0); }
async function render() {
  renderNav();
  try {
    if (state.tab === 'today') await viewToday();
    else if (state.tab === 'gym') await viewGym();
    else if (state.tab === 'money') await viewMoney();
    else if (state.tab === 'insights') await viewInsights();
    else if (state.tab === 'trackers') await viewTrackers();
    else viewMe();
  } catch (e) { if (state.user) toast(e.message, true); }
}
async function start() {
  const t = location.hash.slice(1);
  state.tab = TABS.some((x) => x[0] === t) ? t : 'today';
  render();
}

// ---------- TODAY ----------
async function loadWeek() {
  const from = weekStart(state.date);
  const [t, e] = await Promise.all([api('GET', '/api/trackers'), api('GET', `/api/entries?from=${from}&to=${addDays(from, 6)}`)]);
  state.trackers = t.trackers; state.weekEntries = e.entries;
}
const entriesFor = (tid, date) => state.weekEntries.filter((e) => e.tracker_id === tid && (!date || e.date === date));

function greeting() {
  const hr = new Date().getHours();
  return hr < 5 ? 'Late night' : hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : hr < 21 ? 'Good evening' : 'Good night';
}

async function viewToday() {
  await loadWeek();
  await Promise.all([loadBudgets(), loadStreaks()]);
  drawToday();
}

// ---------- streaks ----------
async function loadStreaks() {
  const d = await api('GET', '/api/streaks?today=' + todayS());
  state.streaks = { map: Object.fromEntries(d.streaks.map((s) => [s.tracker_id, s])), overall: d.overall, gym: d.gym };
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// one-line streak status under a tracker's progress bar
function streakLine(t) {
  const s = state.streaks?.map[t.id];
  if (!s) return null;
  const unit = t.period === 'week' ? 'week' : 'day';
  const atleast = t.direction === 'atleast';
  if (s.current > 0) {
    return h('div', { class: 'streak on' }, h('b', {}, `🔥 ${plural(s.current, unit)} streak`), s.best > s.current ? ` · best ${s.best}` : s.best === s.current ? ' · personal best!' : '',
      s.today === 'pending' && h('div', { class: 'streak-sub' }, atleast ? `Reach your goal ${unit === 'week' ? 'this week' : 'today'} to keep it going` : `Stay within your limit ${unit === 'week' ? 'this week' : 'today'} to keep it going`));
  }
  if (s.today === 'miss') return h('div', { class: 'streak broken' }, h('b', {}, '💔 Streak broken'), s.best > 0 ? ` · best was ${plural(s.best, unit)}` : '', h('div', { class: 'streak-sub' }, 'Start a new one — it begins with the next goal you hit'));
  return h('div', { class: 'streak start' }, s.best > 0 ? `Start a new streak (best ${plural(s.best, unit)})` : 'Start your streak — ' + (atleast ? `reach your goal ${unit === 'week' ? 'this week' : 'today'}` : `stay within your limit ${unit === 'week' ? 'this week' : 'today'}`));
}

function overallStreakCard() {
  const o = state.streaks?.overall;
  if (!o) return null;
  const head = o.current > 0 ? `🔥 ${plural(o.current, 'day')} streak` : o.today === 'miss' ? '💔 Streak broken' : 'Start a streak';
  const sub = o.today === 'miss'
    ? 'A daily goal was missed, so the streak reset. Every goal met tomorrow starts a new one.'
    : o.current > 0 ? `Every daily goal was met ${o.current === 1 ? 'yesterday' : 'for ' + o.current + ' days in a row'}. Keep all ${o.goals} on track today.`
      : `Meet all ${o.goals} daily goals in a day to start your streak.`;
  return h('div', { class: 'card streak-card ' + (o.current > 0 ? 'on' : o.today === 'miss' ? 'broken' : '') },
    h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 'name', style: 'font-size:18px' }, head), h('div', { class: 'val' }, sub)),
      o.best > 0 && h('span', { class: 'badge' }, `Best ${o.best}`)));
}

// ---------- expense category budgets ----------
const monthStart = (s) => s.slice(0, 8) + '01';
const monthEnd = (s) => { const d = parseD(monthStart(s)); d.setMonth(d.getMonth() + 1); d.setDate(0); return ymd(d); };
// ---- money months: calendar months until the user closes one, then they run from salary day to salary day ----
const FAR = '9999-12-31';
state.cycleEnds = [];
function cycleOf(date) {
  const E = state.cycleEnds || [];
  const i = E.findIndex((e) => e >= date);
  if (i >= 0) {
    const start = i > 0 ? addDays(E[i - 1], 1) : monthStart(E[i]);
    if (date >= start) return { start, end: E[i] };
    return { start: monthStart(date), end: monthEnd(date) }; // before the first closed month: plain calendar months
  }
  if (!E.length) return { start: monthStart(date), end: monthEnd(date) };
  return { start: addDays(E[E.length - 1], 1), end: null }; // the open month, runs until you close it
}
const cycleHas = (c, d) => d >= c.start && d <= (c.end || FAR);
const prevCycle = (c) => cycleOf(addDays(c.start, -1));
const nextCycle = (c) => (c.end ? cycleOf(addDays(c.end, 1)) : null);
function periodRange(period, date) {
  if (period === 'day') return [date, date];
  if (period === 'week') { const w = weekStart(date); return [w, addDays(w, 6)]; }
  const c = cycleOf(date); return [c.start, c.end || FAR];
}
const PERIOD_LABEL = { day: 'day', week: 'week', month: 'month' };
const PERIOD_SHORT = { day: '/day', week: '/wk', month: '/mo' };

// loads budgets + enough spending history (for the month around state.date) for every money tracker that has budgets
async function loadBudgets(date = state.date) {
  const [g, cy] = await Promise.all([api('GET', '/api/cat-goals'), api('GET', '/api/cycles')]);
  state.catGoals = g.goals; state.cycleEnds = cy.ends;
  state.expEntries = {};
  const c = cycleOf(date), ids = [...new Set(g.goals.map((x) => x.tracker_id))];
  await Promise.all(ids.map(async (id) => {
    const r = await api('GET', `/api/entries?from=${addDays(c.start, -7)}&to=${c.end ? addDays(c.end, 7) : addDays(todayS(), 7)}&tracker=${id}`);
    state.expEntries[id] = r.entries;
  }));
}
const catGoalsFor = (tid) => (state.catGoals || []).filter((g) => g.tracker_id === tid);
function catSpent(entries, category, period, date) {
  const [a, b] = periodRange(period, date);
  return sum((entries || []).filter((e) => e.label.toLowerCase() === category.toLowerCase() && e.date >= a && e.date <= b).map((e) => e.value));
}
function catStatus(g, entries, date) {
  const spent = catSpent(entries, g.category, g.period, date);
  const left = g.amount - spent;
  return { spent, left, pct: Math.min(100, (spent / g.amount) * 100), cls: spent > g.amount ? 'over' : spent / g.amount >= 0.8 ? 'warn' : 'ok' };
}
function budgetList(t, entries, date) {
  const goals = catGoalsFor(t.id);
  if (!goals.length) return null;
  return h('div', { style: 'margin-top:10px' }, h('h3', { class: 's', style: 'margin-top:0' }, 'Category budgets'),
    goals.map((g) => {
      const s = catStatus(g, entries, date);
      return h('div', { class: 'hbar' }, h('div', { class: 'l' }, h('span', {}, g.category), h('span', { class: 'badge ' + s.cls }, s.left >= 0 ? `${cur()}${num(s.left)} left` : `${cur()}${num(-s.left)} over`)),
        h('div', { class: 'bar ' + s.cls }, h('i', { style: `width:${s.pct}%` })),
        h('div', { class: 'note' }, `${cur()}${num(s.spent)} of ${cur()}${num(g.amount)} ${PERIOD_SHORT[g.period]}`));
    }));
}

function budgetsSheet(t, onDone) {
  openSheet('🎯 Category budgets', (body, close) => {
    const origCats = [...t.options];
    const cats = [...t.options];
    const goals = new Map(catGoalsFor(t.id).map((g) => [g.category.toLowerCase(), { amount: g.amount, period: g.period }]));
    const err = h('div', { class: 'err' });
    const listBox = h('div');
    const rows = new Map();
    const addInp = h('input', { type: 'text', maxlength: '40', placeholder: 'New category name' });
    const addCat = () => {
      const v = addInp.value.trim(); if (!v) return;
      if (!cats.some((c) => c.toLowerCase() === v.toLowerCase())) cats.push(v);
      addInp.value = ''; draw();
    };
    addInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCat(); } });
    const draw = () => {
      // keep what the user typed so far
      for (const [c, r] of rows) goals.set(c, { amount: r.amt.value, period: r.per.value });
      rows.clear(); listBox.replaceChildren();
      if (!cats.length) listBox.append(h('div', { class: 'empty' }, 'No categories yet. Add your first one above — you can set its budget now or later.'));
      cats.forEach((c) => {
        const key = c.toLowerCase(), g = goals.get(key) || { amount: '', period: 'month' };
        const amt = h('input', { type: 'number', inputmode: 'decimal', min: '0', step: 'any', value: g.amount, placeholder: 'No budget' });
        const per = h('select', {}, ...['day', 'week', 'month'].map((p) => h('option', { value: p, selected: p === g.period }, 'per ' + p)));
        rows.set(key, { amt, per });
        listBox.append(h('div', { class: 'cg' }, h('div', { class: 'row' }, h('b', { class: 'grow' }, c),
          h('button', { class: 'icon-btn', 'aria-label': 'Remove ' + c, onclick: () => { if (!confirm(`Remove “${c}”? Past expenses keep this label.`)) return; cats.splice(cats.indexOf(c), 1); rows.delete(key); goals.delete(key); draw(); } }, '🗑')),
          h('div', { class: 'two' }, h('div', { class: 'row' }, h('span', { class: 'sub' }, cur()), amt), per)));
      });
    };
    draw();
    body.append(h('p', { class: 'note', style: 'margin-bottom:12px' }, 'Set how much you want to spend at most in each category. Leave the amount empty for no budget.'),
      h('div', { class: 'row', style: 'margin-bottom:12px' }, h('div', { class: 'grow' }, addInp), h('button', { class: 'btn sec', onclick: addCat }, 'Add')),
      listBox, err,
      h('button', { class: 'btn block', onclick: async (ev) => {
        ev.target.disabled = true; err.textContent = '';
        try {
          addCat(); // a name typed but not yet confirmed with Add still counts
          for (const [c, r] of rows) goals.set(c, { amount: r.amt.value, period: r.per.value });
          if (JSON.stringify(cats) !== JSON.stringify(origCats)) await api('PUT', '/api/trackers/' + t.id, { options: cats });
          const names = new Set([...origCats, ...cats].map((c) => c.toLowerCase()));
          for (const key of names) {
            const name = [...cats, ...origCats].find((c) => c.toLowerCase() === key);
            const g = cats.some((c) => c.toLowerCase() === key) ? goals.get(key) : null;
            await api('PUT', '/api/cat-goals', { tracker_id: t.id, category: name, amount: g ? g.amount : 0, period: g ? g.period : 'month' });
          }
          close(); toast('Budgets saved ✓'); onDone ? onDone() : refreshView();
        } catch (e) { err.textContent = e.message; ev.target.disabled = false; }
      } }, 'Save budgets'));
  });
}

function nowSuggestions() {
  const isToday = state.date === todayS();
  if (!isToday) return null;
  const nm = nowMin();
  const due = [], upcoming = [];
  for (const t of state.trackers) {
    if (!t.schedule_time) continue;
    if (t.kind === 'workout' && !isGymDay(state.date)) continue; // gym reminders skip rest days
    const diff = nm - toMin(t.schedule_time);
    const done = entriesFor(t.id, state.date).length > 0;
    if (diff >= -30 && diff <= 120 && !done) due.push({ t, diff });
    else if (diff < -30) upcoming.push({ t, at: toMin(t.schedule_time) });
  }
  upcoming.sort((a, b) => a.at - b.at);
  // pace nudge: behind on a daily "at least" quantity goal
  let nudge = null;
  const hr = new Date().getHours();
  if (!due.length && hr >= 11 && hr < 22) {
    const frac = Math.min(1, Math.max(0, (nm - 8 * 60) / (22 * 60 - 8 * 60)));
    for (const t of state.trackers) {
      if (t.kind !== 'numeric' || t.goal == null || t.direction !== 'atleast' || t.period !== 'day' || t.schedule_time) continue;
      const total = sum(entriesFor(t.id, state.date).map((e) => e.value));
      if (total < t.goal * frac * 0.75) { nudge = { t, total }; break; }
    }
  }
  return { due, next: upcoming[0], nudge };
}

function drawToday() {
  const isToday = state.date === todayS();
  const d = parseD(state.date);
  const gymIds = new Set(state.trackers.filter((t) => t.kind === 'workout').map((t) => t.id)); // gym has its own tab
  const dayEntries = state.weekEntries.filter((e) => e.date === state.date && !gymIds.has(e.tracker_id));
  const shell = h('div', { class: 'shell' });

  shell.append(h('div', { class: 'top' }, h('div', {}, h('h1', {}, `${greeting()}, ${state.user.name.split(' ')[0]}`), h('div', { class: 'sub' }, isToday ? 'Here’s your day' : 'Editing a past day')),
    h('button', { class: 'avatar', 'aria-label': 'Profile', onclick: () => go('me') }, (state.user.name.trim()[0] || '?').toUpperCase())));
  shell.append(h('div', { class: 'datebar' },
    h('button', { 'aria-label': 'Previous day', onclick: () => shiftDay(-1) }, '‹'),
    h('div', { class: 'd' }, isToday ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'long' }),
      h('small', {}, d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }))),
    h('button', { 'aria-label': 'Next day', disabled: isToday, onclick: () => shiftDay(1) }, '›')));

  if (isToday) shell.append(overallStreakCard(), state.trackers.some((t) => t.kind === 'workout') ? gymTodayCard() : null);

  // Right now
  const sug = nowSuggestions();
  if (sug && sug.due.length) {
    shell.append(h('div', { class: 'card now' }, h('h2', {}, '⏰ Right now'),
      sug.due.map(({ t, diff }) => h('div', { class: 'row' },
        h('div', { class: 'ico' }, t.icon),
        h('div', { class: 'grow' }, h('div', { class: 'name' }, t.name), h('div', { class: 'val' }, diff < 0 ? `Scheduled ${t.schedule_time} · starts soon` : `Scheduled ${t.schedule_time}`)),
        h('button', { class: 'btn sm', onclick: () => (t.kind === 'workout' ? go('gym') : openLog(t)) }, t.kind === 'workout' ? 'Open Gym' : t.kind === 'habit' ? 'Done' : 'Log'))),
      sug.next && h('div', { class: 'sub', style: 'margin-top:6px' }, `Next: ${sug.next.t.icon} ${sug.next.t.name} at ${sug.next.t.schedule_time}`)));
  } else if (sug) {
    if (sug.nudge) {
      const { t, total } = sug.nudge;
      shell.append(h('div', { class: 'card nudge' }, `${t.icon} Behind on ${t.name.toLowerCase()} — ${fmtVal(t, total)} of ${fmtVal(t, t.goal)} so far.`));
    }
    if (sug.next) {
      shell.append(h('div', { class: 'card', style: 'background:var(--accent-soft);box-shadow:none' },
        h('div', { class: 'row' }, h('div', { class: 'ico', style: 'background:var(--card)' }, sug.next.t.icon),
          h('div', { class: 'grow' }, h('div', { class: 'name' }, `Coming up: ${sug.next.t.name}`), h('div', { class: 'val' }, `at ${sug.next.t.schedule_time}`)),
          h('button', { class: 'btn sec sm', onclick: () => (sug.next.t.kind === 'workout' ? go('gym') : openLog(sug.next.t)) }, sug.next.t.kind === 'workout' ? 'Open Gym' : 'Log now'))));
    }
  }

  // goals summary
  const goalT = state.trackers.filter((t) => t.goal != null && t.period === 'day' && t.kind !== 'workout');
  if (goalT.length) {
    const ok = goalT.filter((t) => { const g = goalState(t, sum(entriesFor(t.id, state.date).map((e) => e.value))); return g.state === 'met' || g.state === 'ok' || g.state === 'warn'; }).length;
    shell.append(h('div', { class: 'sub', style: 'margin:2px 4px 8px' }, `${ok} of ${goalT.length} daily goals on track`));
  }

  // tracker cards
  const cards = state.trackers.filter((t) => t.kind !== 'workout');
  if (!cards.length) shell.append(h('div', { class: 'empty card' }, 'No trackers yet. Add one in the Trackers tab.'));
  for (const t of cards) shell.append(trackerCard(t, dayEntries));

  // entries
  shell.append(h('div', { class: 'card' }, h('h2', {}, isToday ? 'Logged today' : 'Logged this day'),
    dayEntries.length ? [...dayEntries].reverse().map((e) => entryRow(e)) : h('div', { class: 'empty' }, 'Nothing logged yet.')));

  app.replaceChildren(shell);
}

function shiftDay(n) {
  const nd = addDays(state.date, n);
  if (nd > todayS()) return;
  state.date = nd; refreshView();
}
const refreshView = () => (state.tab === 'gym' ? viewGym() : state.tab === 'money' ? viewMoney() : viewToday());

function trackerCard(t, dayEntries) {
  const mine = dayEntries.filter((e) => e.tracker_id === t.id);
  const dayTotal = sum(mine.map((e) => e.value));
  const total = t.period === 'week' ? sum(entriesFor(t.id).map((e) => e.value)) : dayTotal;
  const g = goalState(t, total);
  const card = h('div', { class: 'card tcard', style: `--tc:${trackerColor(t)}` });
  card.append(h('div', { class: 'trow' },
    h('div', { class: 'ico' }, t.icon),
    h('div', { class: 'grow' }, h('div', { class: 'name' }, t.name),
      h('div', { class: 'tval' }, h('b', {}, t.kind === 'habit' ? (dayTotal ? 'Done ✓' : 'Not yet') : fmtVal(t, total)), t.period === 'week' ? ' this week' : '', t.goal != null ? ` / ${fmtVal(t, t.goal)}${t.direction === 'atmost' ? ' limit' : ''}` : ''),
      g && g.state !== 'prog' && h('div', { class: 'tstate ' + g.state }, g.label)),
    g && ring(g)));
  if (g) card.append(streakLine(t));
  if (t.period === 'week' && t.kind !== 'habit') card.append(h('div', { class: 'val' }, `Today: ${fmtVal(t, dayTotal)}`));

  if (t.kind === 'habit') {
    card.append(h('div', { class: 'quick' }, h('button', { class: 'chip' + (dayTotal ? ' on' : ''), onclick: () => toggleHabit(t, mine) }, dayTotal ? '✓ Done — tap to undo' : 'Mark done')));
  } else if (t.kind === 'numeric') {
    card.append(h('div', { class: 'quick' },
      t.quick.map((q) => h('button', { class: 'chip', onclick: () => addEntry({ tracker_id: t.id, date: state.date, value: q }, `+${num(q)}${t.unit ? ' ' + t.unit : ''} ${t.name}`) }, `+${num(q)}`)),
      h('button', { class: 'chip ghost', onclick: () => openLog(t) }, t.quick.length ? '✎' : '+ Log')));
  } else if (t.kind === 'expense') {
    card.append(h('div', { class: 'quick' }, h('button', { class: 'chip', onclick: () => openLog(t) }, '+ Log expense'),
      h('button', { class: 'chip ghost', style: 'flex:0 0 auto;padding:0 12px', onclick: () => budgetsSheet(t) }, '🎯 Budgets')));
    const bl = budgetList(t, state.expEntries?.[t.id], state.date);
    if (bl) card.append(bl);
  } else {
    card.append(h('div', { class: 'quick' }, h('button', { class: 'chip', onclick: () => openLog(t) }, '+ Log learning')));
  }
  return card;
}

async function toggleHabit(t, mine) {
  try {
    if (mine.length) for (const e of mine) await api('DELETE', '/api/entries/' + e.id);
    else await api('POST', '/api/entries', { tracker_id: t.id, date: state.date, value: 1 });
    await viewToday();
  } catch (e) { toast(e.message, true); }
}

async function addEntry(body, msg) {
  try {
    const d = new Date(); body.time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    await api('POST', '/api/entries', body);
    toast(msg ? 'Added ' + msg : 'Saved ✓');
    await refreshView();
    return true;
  } catch (e) { toast(e.message, true); return false; }
}

// ---- gym sets: an entry has either a per-set list (new) or sets/reps/weight (older entries) ----
const setsOf = (e) => {
  const x = e.extra || {};
  if (Array.isArray(x.setList) && x.setList.length) return x.setList.map((s) => ({ reps: Number(s.reps) || 0, weight: Number(s.weight) || 0 }));
  return Array.from({ length: Math.max(1, Number(x.sets || e.value) || 1) }, () => ({ reps: Number(x.reps) || 0, weight: Number(x.weight) || 0 }));
};
const entryMaxW = (e) => Math.max(0, ...setsOf(e).map((s) => s.weight));
const entryVolume = (e) => sum(setsOf(e).map((s) => s.reps * s.weight));
// "3×10 @ 60 kg · 1×8 @ 70 kg": identical consecutive sets are grouped
function setSummary(e, wu) {
  const groups = [];
  for (const s of setsOf(e)) {
    const last = groups[groups.length - 1];
    if (last && last.reps === s.reps && last.weight === s.weight) last.n++; else groups.push({ ...s, n: 1 });
  }
  return groups.map((g) => (g.reps ? `${g.n}×${g.reps}` : `${g.n} set${g.n > 1 ? 's' : ''}`) + (g.weight ? ` @ ${num(g.weight)} ${wu}` : '')).join(' · ');
}

function entryText(e) {
  const t = state.trackers.find((x) => x.id === e.tracker_id);
  if (!t) return ['Entry', ''];
  const x = e.extra || {};
  const wu = state.user.weight_unit;
  let main, sub = x.note || '';
  if (t.kind === 'expense') main = `${cur()}${num(e.value)} · ${e.label}`;
  else if (t.kind === 'workout' && x.stretch) { main = e.label; sub = x.stretch === 'pre' ? 'Pre-workout' : 'Post-workout'; }
  else if (t.kind === 'workout' && x.cardio) { main = `${e.label} — ${num(x.amount)} ${x.unit === 'min' ? 'min' : x.amount === 1 ? 'time' : 'times'}`; }
  else if (t.kind === 'workout') { main = `${e.label} — ${setSummary(e, wu)}`; }
  else if (t.kind === 'learning') { main = `${e.label || 'Learning'} — ${num(e.value)} h`; sub = x.notes || ''; }
  else if (t.kind === 'habit') main = 'Done';
  else main = `+${num(e.value)}${t.unit ? ' ' + t.unit : ''}`;
  return [main, sub, t];
}
function entryRow(e) {
  const [main, sub, t] = entryText(e);
  return h('div', { class: 'entry' }, h('div', { class: 'ico', style: `width:36px;height:36px;font-size:18px;border-radius:11px;${t ? '--tc:' + trackerColor(t) : ''}` }, t ? t.icon : '•'),
    h('div', { class: 'grow' }, h('div', { class: 't' }, main), (sub || (t && e.extra?.time)) && h('div', { class: 'n' }, [t ? t.name : '', e.extra?.time ? ' · ' + e.extra.time : '', sub ? ' · ' + sub : ''].join(''))),
    h('button', { class: 'icon-btn', 'aria-label': 'Delete entry', onclick: async () => { if (!confirm('Delete this entry?')) return; try { await api('DELETE', '/api/entries/' + e.id); toast('Deleted'); refreshView(); } catch (x) { toast(x.message, true); } } }, '🗑'));
}

// ---------- LOG SHEETS ----------
function openLog(t, mode) {
  if (t.kind === 'habit') return toggleHabit(t, entriesFor(t.id, state.date));
  const cardio = t.kind === 'workout' && mode === 'cardio';
  const stretch = t.kind === 'workout' && (mode === 'pre' || mode === 'post') ? mode : null;
  const title = stretch ? (stretch === 'pre' ? '🔥 Pre-workout stretch' : '🧘 Post-workout stretch') : cardio ? '🏃 Log cardio' : `${t.icon} Log ${t.name.toLowerCase()}`;
  openSheet(title, (body, close) => {
    const err = h('div', { class: 'err' });
    let saving = false;
    const save = async (payload, msg) => { if (saving) return; saving = true; err.textContent = ''; const ok = await addEntry({ tracker_id: t.id, date: state.date, ...payload }, msg); if (ok) close(); else { saving = false; err.textContent = 'Could not save — check the values.'; } };
    const noteInp = h('input', { type: 'text', maxlength: '200', placeholder: 'Optional note' });
    const field = (label, ...c) => h('label', { class: 'field' }, h('span', {}, label), ...c);

    if (t.kind === 'numeric') {
      const amt = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0', placeholder: t.unit || 'Amount' });
      body.append(
        t.quick.length ? h('div', { class: 'chips', style: 'margin-bottom:14px' }, t.quick.map((q) => h('button', { class: 'chip', onclick: () => { amt.value = q; } }, num(q)))) : null,
        field(`Amount${t.unit ? ' (' + t.unit + ')' : ''}`, amt), field('Note', noteInp), err,
        h('button', { class: 'btn block', onclick: () => save({ value: Number(amt.value), extra: { note: noteInp.value } }) }, 'Add'));
      setTimeout(() => amt.focus(), 120);
    }

    if (t.kind === 'expense') {
      const amt = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0', placeholder: '0.00', style: 'font-size:22px;font-weight:700' });
      const dateInp = h('input', { type: 'date', value: state.tab === 'money' ? moneyLogDate() : state.date, max: todayS() });
      const goals = catGoalsFor(t.id), ents = state.expEntries?.[t.id] || [];
      const goalOf = (c) => goals.find((g) => g.category.toLowerCase() === c.toLowerCase());
      const sub = (c) => {
        const g = goalOf(c); if (!g) return { text: 'no budget' };
        const s = catStatus(g, ents, dateInp.value || state.date);
        return { text: s.left >= 0 ? `${cur()}${num(s.left)} left${PERIOD_SHORT[g.period]}` : `${cur()}${num(-s.left)} over`, cls: s.cls };
      };
      const info = h('div', { class: 'budget-info' });
      const upd = () => {
        const c = pk.get(); info.className = 'budget-info'; info.textContent = '';
        if (!c) return;
        const g = goalOf(c);
        if (!g) { info.textContent = `No budget for ${c} yet — you can set one anytime from 🎯 Budgets.`; return; }
        const s = catStatus(g, ents, dateInp.value || state.date), a = Number(amt.value) || 0, after = s.spent + a, left = g.amount - after;
        info.textContent = `${c} (${PERIOD_LABEL[g.period]}): ${cur()}${num(s.spent)} of ${cur()}${num(g.amount)} spent` +
          (a ? ` → ${cur()}${num(after)} after this · ${left >= 0 ? cur() + num(left) + ' left' : cur() + num(-left) + ' over budget'}` : '');
        info.classList.add(after > g.amount ? 'over' : after / g.amount >= 0.8 ? 'warn' : 'ok');
      };
      const pk = picker(t.options, '', '+ New category', upd, sub);
      amt.addEventListener('input', upd); dateInp.addEventListener('change', upd);
      body.append(field(`Amount (${cur()})`, amt), field('Category', pk.node),
        t.options.length ? null : h('p', { class: 'note', style: 'margin:-8px 0 12px' }, 'No categories yet — tap “+ New category” to add your first. You can set its budget later.'),
        info, field('Date', dateInp), field('Note', noteInp), err,
        h('button', { class: 'btn block', onclick: () => save({ date: dateInp.value || state.date, value: Number(amt.value), label: pk.get(), extra: { note: noteInp.value } }) }, 'Add expense'));
      setTimeout(() => amt.focus(), 120);
    }

    if (stretch) {
      const nm = h('input', { type: 'text', maxlength: '60', placeholder: 'e.g. Hamstring stretch, Arm circles', autocomplete: 'off' });
      const chipBox = h('div', { class: 'chips', style: 'margin:-4px 0 14px' });
      api('GET', `/api/entries?from=${addDays(todayS(), -90)}&to=${todayS()}&tracker=${t.id}`).then((d) => {
        const names = [...new Set([...d.entries].reverse().filter((e) => e.extra?.stretch === stretch).map((e) => e.label))].slice(0, 12);
        chipBox.replaceChildren(...names.map((n) => h('button', { type: 'button', class: 'chip', onclick: () => { nm.value = n; } }, n)));
      }).catch(() => {});
      const go_ = () => { const v = nm.value.trim(); if (!v) { err.textContent = 'Enter the name of the stretch.'; return; } save({ value: 1, label: v, extra: { stretch } }); };
      nm.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go_(); } });
      body.append(field('Stretch / method', nm), chipBox, err, h('button', { class: 'btn block', onclick: go_ }, 'Add stretch'));
      setTimeout(() => nm.focus(), 120);
    } else if (cardio) {
      const machine = h('input', { type: 'text', maxlength: '60', placeholder: 'e.g. Treadmill, Cycle, Rowing machine', list: 'machines', autocomplete: 'off' });
      const dl = h('datalist', { id: 'machines' });
      let unit = 'min', past = [];
      const amt = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0', placeholder: '20' });
      const unitBox = h('div', {});
      const drawUnit = () => unitBox.replaceChildren(seg([['min', 'Minutes'], ['count', 'Count']], unit, (v) => { unit = v; drawUnit(); }));
      drawUnit();
      api('GET', `/api/entries?from=${addDays(todayS(), -90)}&to=${todayS()}&tracker=${t.id}`).then((d) => {
        past = d.entries.filter((e) => e.extra?.cardio);
        const names = [...new Set([...past].reverse().map((e) => e.label))];
        dl.replaceChildren(...names.map((n) => h('option', { value: n })));
      }).catch(() => {});
      machine.addEventListener('change', () => { // reuse the unit you last used on this machine
        const last = [...past].reverse().find((e) => e.label.toLowerCase() === machine.value.trim().toLowerCase());
        if (last) { unit = last.extra.unit; amt.value = last.extra.amount; drawUnit(); }
      });
      body.append(field('Machine / activity', machine), dl,
        field('Measured in', unitBox), field('Amount (minutes or count)', amt), field('Note', noteInp), err,
        h('button', { class: 'btn block', onclick: () => {
          const name = machine.value.trim(), a = Number(amt.value);
          if (!name) { err.textContent = 'Enter the machine you used.'; return; }
          if (!(a > 0)) { err.textContent = 'Enter how long (or how many).'; return; }
          save({ value: 1, label: name, extra: { cardio: true, amount: a, unit, note: noteInp.value } });
        } }, 'Add cardio'));
      setTimeout(() => machine.focus(), 120);
    } else if (t.kind === 'workout') {
      const wu = state.user.weight_unit;
      // one row per set, each with its own reps and weight
      let rows = [{ reps: '', weight: '' }];
      const setBox = h('div', { class: 'setlist' });
      const drawSets = () => {
        setBox.replaceChildren(
          h('div', { class: 'setrow sethead' }, h('span', {}), h('span', {}, 'Reps'), h('span', {}, `Weight (${wu})`), h('span', {})),
          ...rows.map((r, i) => {
            const reps = h('input', { type: 'number', inputmode: 'numeric', min: '1', placeholder: '10', value: r.reps, 'aria-label': `Set ${i + 1} reps` });
            const wt = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0', placeholder: 'bodyweight', value: r.weight, 'aria-label': `Set ${i + 1} weight` });
            reps.addEventListener('input', () => { r.reps = reps.value; });
            wt.addEventListener('input', () => { r.weight = wt.value; });
            return h('div', { class: 'setrow' }, h('span', { class: 'setno' }, i + 1), reps, wt,
              h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Remove set ${i + 1}`, disabled: rows.length === 1, onclick: () => { rows.splice(i, 1); drawSets(); } }, '✕'));
          }));
      };
      drawSets();
      let recent = [];
      api('GET', `/api/entries?from=${addDays(todayS(), -90)}&to=${todayS()}&tracker=${t.id}`).then((d) => { recent = d.entries; }).catch(() => {});
      const prefill = (name) => {
        const last = [...recent].reverse().find((e) => e.label.toLowerCase() === name.toLowerCase());
        if (last) { rows = setsOf(last).map((s) => ({ reps: s.reps || '', weight: s.weight || '' })); drawSets(); }
      };
      const pk = picker(t.options, '', '+ New exercise', prefill, null, true);
      body.append(field('Exercise', pk.node),
        t.options.length ? null : h('p', { class: 'note', style: 'margin:-8px 0 12px' }, 'No exercises yet — tap “+ New exercise” and type what you did. It will be saved for next time.'),
        h('div', { class: 'field' }, h('span', {}, 'Sets'), setBox),
        h('div', { class: 'two', style: 'margin:-4px 0 10px' },
          h('button', { type: 'button', class: 'btn sec sm', onclick: () => { const l = rows[rows.length - 1]; rows.push({ reps: l.reps, weight: l.weight }); drawSets(); } }, '+ Add set (copy last)'),
          h('button', { type: 'button', class: 'btn sec sm', onclick: () => { rows.push({ reps: '', weight: '' }); drawSets(); } }, '+ Blank set')),
        h('p', { class: 'note', style: 'margin-bottom:12px' }, 'Different weight each set? Just change the weight on that row. Picking an exercise prefills your last session.'), err,
        h('button', { class: 'btn block', onclick: () => {
          const setList = rows.map((r) => ({ reps: Number(r.reps), weight: r.weight === '' ? 0 : Number(r.weight) }));
          if (!pk.get()) { err.textContent = 'Pick an exercise.'; return; }
          if (setList.some((s) => !(s.reps >= 1))) { err.textContent = 'Enter the reps for every set (or remove the empty set).'; return; }
          save({ value: setList.length, label: pk.get(), extra: { setList } });
        } }, 'Add exercise'));
    }

    if (t.kind === 'learning') {
      const hrs = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0', placeholder: 'hours, e.g. 1.5' });
      const topic = h('input', { type: 'text', maxlength: '80', placeholder: 'e.g. React hooks, Spanish verbs…', list: 'topics' });
      const notes = h('textarea', { maxlength: '500', placeholder: 'What did you learn? (optional)' });
      body.append(
        h('div', { class: 'chips', style: 'margin-bottom:14px' }, [0.5, 1, 1.5, 2, 3].map((q) => h('button', { class: 'chip', onclick: () => { hrs.value = q; } }, q + ' h'))),
        field('Hours spent', hrs),
        field('Topic — what did you study?', topic),
        h('datalist', { id: 'topics' }, t.options.map((o) => h('option', { value: o }))),
        t.options.length ? h('div', { class: 'chips', style: 'margin:-6px 0 14px' }, t.options.slice(-6).map((o) => h('button', { class: 'chip ghost', onclick: () => { topic.value = o; } }, o))) : null,
        field('Notes', notes), err,
        h('button', { class: 'btn block', onclick: () => {
          if (!topic.value.trim()) { err.textContent = 'Please add what you studied.'; return; }
          save({ value: Number(hrs.value), label: topic.value.trim(), extra: { notes: notes.value } });
        } }, 'Add learning'));
    }
  });
}

// ---------- GYM ----------
async function viewGym() {
  const [t, g] = await Promise.all([api('GET', '/api/trackers'), api('GET', '/api/gym-goals'), loadStreaks()]);
  state.trackers = t.trackers; state.gymGoals = g.goals;
  const gt = state.trackers.find((x) => x.kind === 'workout');
  if (!gt) {
    app.replaceChildren(h('div', { class: 'shell' }, h('div', { class: 'top' }, h('h1', {}, 'Gym')),
      h('div', { class: 'card empty' }, 'There’s no gym tracker on your account (it may have been deleted). Sign up with a new account or ask for it to be restored.')));
    return;
  }
  const e = await api('GET', `/api/entries?from=${addDays(todayS(), -365)}&to=${todayS()}&tracker=${gt.id}`);
  drawGym(gt, e.entries.filter((x) => !x.extra.stretch), e.entries.filter((x) => x.extra.stretch)); // stretching isn't a workout day
}

const gymGoal = (kind, ex = '') => state.gymGoals.find((g) => g.kind === kind && g.exercise === ex)?.target;

// workout days are a Mon(bit0)..Sun(bit6) bitmask; default 63 = every day except Sunday
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const gymMaskNow = () => state.streaks?.gym?.mask ?? state.gymGoals?.find((g) => g.kind === 'workout_days')?.target ?? 63;
const isGymDay = (dateStr) => ((gymMaskNow() >> ((parseD(dateStr).getDay() + 6) % 7)) & 1) === 1;
function workoutDaysText(mask) {
  const rest = DAY_NAMES.filter((_, i) => !((mask >> i) & 1));
  if (!rest.length) return 'every single day';
  if (rest.length === 7) return 'on no days';
  return rest.length <= 3 ? `every day except ${rest.join(' & ')}` : 'on ' + DAY_NAMES.filter((_, i) => (mask >> i) & 1).map((d) => d.slice(0, 3)).join(', ');
}

// compact gym status shown on Today
function gymTodayCard() {
  const gs = state.streaks?.gym;
  if (!gs) return null;
  let icon = '🏋️', title, sub, cls = '', cta = null;
  if (gs.doneToday) { icon = '✅'; title = 'Workout done today'; sub = gs.current > 0 ? `🔥 ${plural(gs.current, 'day')} streak — keep it going tomorrow` : 'Nice work!'; cls = 'done'; }
  else if (gs.todayIsRest) { icon = '😴'; title = 'Rest day'; sub = gs.current > 0 ? `Recover well — your 🔥 ${plural(gs.current, 'day')} streak is safe` : 'No workout needed today'; }
  else { title = 'No workout logged yet'; sub = gs.current > 0 ? `Log one today to keep your 🔥 ${plural(gs.current, 'day')} streak` : 'Log a workout today to start your streak'; cls = 'todo'; cta = 'Log workout'; }
  return h('div', { class: 'card gymtoday ' + cls }, h('div', { class: 'row' }, h('div', { class: 'ico', style: '--tc:hsl(8 78% 55%)' }, icon),
    h('div', { class: 'grow' }, h('div', { class: 'name' }, title), h('div', { class: 'val' }, sub)),
    cta ? h('button', { class: 'btn sm', onclick: () => go('gym') }, cta) : h('button', { class: 'btn sec sm', onclick: () => go('gym') }, 'Open')));
}

function goalRow(title, cur, target, fmt, cls) {
  const pct = target > 0 ? Math.min(100, (cur / target) * 100) : 0;
  const met = cur >= target;
  return h('div', { class: 'hbar', style: 'margin:12px 0' }, h('div', { class: 'l' }, h('b', {}, title), h('span', { class: 'badge ' + (met ? 'met' : '') }, met ? 'Done ✓' : `${fmt(cur)} / ${fmt(target)}`)),
    h('div', { class: 'bar ' + (met ? 'met' : '') }, h('i', { style: `width:${pct}%` })), cls && h('div', { class: 'note' }, cls));
}

function drawGym(gt, all, stretches = []) {
  const wu = state.user.weight_unit;
  const isToday = state.date === todayS();
  const d = parseD(state.date);
  const ws = weekStart(state.date);
  const byDate = new Map();
  for (const e of all) { if (!byDate.has(e.date)) byDate.set(e.date, []); byDate.get(e.date).push(e); }
  const weekDates = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  const weekSets = sum(weekDates.map((x) => sum((byDate.get(x) || []).filter((e) => !e.extra.cardio).map((e) => Number(e.extra.sets || e.value)))));
  const weekDays = weekDates.filter((x) => byDate.has(x)).length;
  const dayAll = byDate.get(state.date) || [];
  const dayEntries = dayAll.filter((e) => !e.extra.cardio), dayCardio = dayAll.filter((e) => e.extra.cardio);
  const shell = h('div', { class: 'shell' });
  const stretchCard = (kind, title) => {
    const es = stretches.filter((e) => e.date === state.date && e.extra.stretch === kind);
    return h('div', { class: 'card' }, h('h2', { style: 'margin:0 0 6px' }, title),
      es.length ? [...es].reverse().map((e) => entryRow(e)) : h('div', { class: 'empty' }, 'Nothing logged.'),
      h('button', { class: 'btn sec block', style: 'margin-top:10px', onclick: () => openLog(gt, kind) }, '+ Add stretch'));
  };

  shell.append(h('div', { class: 'top' }, h('div', {}, h('h1', {}, '🏋️ Gym'), h('div', { class: 'sub' }, 'Workouts, records & goals')),
    h('button', { class: 'btn sm', onclick: () => gymGoalsSheet(gt) }, '🎯 Goals')));
  shell.append(h('div', { class: 'datebar' },
    h('button', { 'aria-label': 'Previous day', onclick: () => shiftDay(-1) }, '‹'),
    h('div', { class: 'd' }, isToday ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'long' }), h('small', {}, d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }))),
    h('button', { 'aria-label': 'Next day', disabled: isToday, onclick: () => shiftDay(1) }, '›')));

  // this week
  const dayLetters = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  shell.append(h('div', { class: 'card' }, h('h2', {}, 'This week'),
    h('div', { class: 'week' }, weekDates.map((x, i) => {
      const worked = byDate.has(x), rest = !isGymDay(x), missed = !worked && !rest && x < todayS();
      return h('div', { class: 'wd' + (worked ? ' on' : '') + (missed ? ' miss' : '') + (rest && !worked ? ' rest' : '') + (x === state.date ? ' sel' : ''), onclick: () => { if (x <= todayS()) { state.date = x; viewGym(); } } },
        h('small', {}, dayLetters[i]), h('span', {}, worked ? '✓' : missed ? '✕' : rest ? '😴' : parseD(x).getDate()));
    })),
    h('div', { class: 'legend', style: 'justify-content:center' }, h('span', {}, h('i', { class: 'dot', style: 'background:var(--green)' }), 'worked out'), h('span', {}, h('i', { class: 'dot', style: 'background:var(--red)' }), 'missed'), h('span', {}, '😴 rest day')),
    h('div', { class: 'kv', style: 'grid-template-columns:1fr 1fr' },
      h('div', {}, h('small', {}, 'Workout days'), h('b', {}, weekDays)), h('div', {}, h('small', {}, 'Total sets'), h('b', {}, weekSets)))));

  // gym streak: consecutive weeks hitting the weekly goal
  const gs = state.streaks?.gym;
  if (gs) {
    const head = gs.current > 0 ? `🔥 ${plural(gs.current, 'day')} streak` : gs.today === 'miss' ? '💔 Streak broken' : 'Start a streak';
    shell.append(h('div', { class: 'card streak-card ' + (gs.current > 0 ? 'on' : '') }, h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('div', { class: 'name', style: 'font-size:18px' }, head),
        h('div', { class: 'val' }, `Work out ${workoutDaysText(gs.mask)}. A missed workout day resets the streak.`)),
      gs.best > 0 && h('span', { class: 'badge' }, `Best ${gs.best}`))));
  }

  shell.append(stretchCard('pre', '🔥 Pre-workout stretching'));
  // session for selected day
  const groups = group(dayEntries, (e) => e.label, (e) => Number(e.extra.sets || e.value));
  shell.append(h('div', { class: 'card' }, h('div', { class: 'row', style: 'margin-bottom:6px' }, h('h2', { class: 'grow', style: 'margin:0' }, isToday ? 'Today’s workout' : 'Workout'),
    dayEntries.length > 0 && h('span', { class: 'badge' }, plural(sum(groups.map((x) => x.total)), 'set'))),
    dayEntries.length ? [...dayEntries].reverse().map((e) => entryRow(e)) : h('div', { class: 'empty' }, dayCardio.length ? 'No strength exercises yet.' : isToday ? 'No workout logged yet today.' : 'Rest day.'),
    h('button', { class: 'btn block', style: 'margin-top:10px', onclick: () => openLog(gt) }, '+ Add exercise')));
  const cardioMin = sum(dayCardio.filter((e) => e.extra.unit === 'min').map((e) => Number(e.extra.amount)));
  shell.append(h('div', { class: 'card' }, h('div', { class: 'row', style: 'margin-bottom:6px' }, h('h2', { class: 'grow', style: 'margin:0' }, '🏃 Cardio'),
    cardioMin > 0 && h('span', { class: 'badge' }, `${num(cardioMin)} min`)),
    dayCardio.length ? [...dayCardio].reverse().map((e) => entryRow(e)) : h('div', { class: 'empty' }, 'No cardio logged.'),
    h('button', { class: 'btn block', style: 'margin-top:10px', onclick: () => openLog(gt, 'cardio') }, '+ Add cardio')));
  shell.append(stretchCard('post', '🧘 Post-workout stretching'));

  // goals
  const gDays = gymGoal('weekly_days'), gSets = gymGoal('weekly_sets');
  const exGoals = state.gymGoals.filter((g) => g.kind === 'exercise_weight');
  const goalCard = h('div', { class: 'card' }, h('div', { class: 'row' }, h('h2', { class: 'grow', style: 'margin:0' }, 'Gym goals'), h('button', { class: 'btn sec sm', onclick: () => gymGoalsSheet(gt) }, 'Edit')));
  goalCard.append(h('div', { class: 'entry' }, h('div', { class: 'grow' }, h('div', { class: 't' }, h('b', {}, '📅 Workout days')), h('div', { class: 'n' }, `Work out ${workoutDaysText(gymMaskNow())}`))));
  if (gDays) goalCard.append(goalRow('Workouts this week', weekDays, gDays, (n) => `${num(n)} days`));
  if (gSets) goalCard.append(goalRow('Sets this week', weekSets, gSets, (n) => num(n)));
  for (const g of exGoals) {
    const best = Math.max(0, ...all.filter((e) => e.label.toLowerCase() === g.exercise.toLowerCase()).map(entryMaxW));
    goalCard.append(goalRow(g.exercise, best, g.target, (n) => `${num(n)} ${wu}`, 'Target: lift this weight (your best so far)'));
  }
  if (!gDays && !gSets && !exGoals.length) goalCard.append(h('p', { class: 'note', style: 'margin-top:8px' }, 'Optional: also set weekly sets or a target weight for a lift with Edit.'));
  shell.append(goalCard);

  // last 8 weeks
  const weeks = Array.from({ length: 8 }, (_, i) => addDays(weekStart(todayS()), -7 * (7 - i)));
  const counts = weeks.map((w) => ({ w, n: Array.from({ length: 7 }, (_, i) => addDays(w, i)).filter((x) => byDate.has(x)).length }));
  if (counts.some((c) => c.n)) {
    const W = 320, H = 110, max = Math.max(7, 1), bw = W / counts.length;
    let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Workout days per week">`;
    counts.forEach((c, i) => {
      const hh = (c.n / max) * (H - 36), x = i * bw + 5, w = bw - 10;
      const cls = gDays ? (c.n >= gDays ? 'b-met' : 'b-miss') : 'b-none';
      s += `<rect class="${cls}" x="${x.toFixed(1)}" y="${(H - 22 - hh).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(c.n ? 2 : 0, hh).toFixed(1)}" rx="4"/>`;
      s += `<text x="${(x + w / 2).toFixed(1)}" y="${H - 22 - hh - 3}" text-anchor="middle">${c.n}</text><text x="${(x + w / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${parseD(c.w).getDate()}/${parseD(c.w).getMonth() + 1}</text>`;
    });
    if (gDays) { const gy = H - 22 - (gDays / max) * (H - 36); s += `<line class="gl" x1="0" x2="${W}" y1="${gy.toFixed(1)}" y2="${gy.toFixed(1)}"/>`; }
    const wrap = document.createElement('div'); wrap.innerHTML = s + '</svg>';
    shell.append(h('div', { class: 'card' }, h('h2', {}, 'Workout days per week'), h('div', { class: 'note' }, 'Last 8 weeks (week starting date)' + (gDays ? ` · goal ${gDays}/week` : '')), wrap.firstChild));
  }

  // exercises & PRs
  const ex = new Map();
  for (const e of all.filter((x) => !x.extra.cardio)) {
    const k = e.label; const o = ex.get(k) || { name: k, last: '', max: 0, maxReps: 0, days: new Set() };
    o.days.add(e.date); if (e.date > o.last) o.last = e.date;
    for (const s of setsOf(e)) { if (s.weight > o.max) { o.max = s.weight; o.maxReps = s.reps; } }
    ex.set(k, o);
  }
  const list = [...ex.values()].sort((a, b) => (a.last < b.last ? 1 : -1));
  const recBox = h('div', {});
  const drawRec = (needle) => {
    const n = needle.trim().toLowerCase(), rows = list.filter((o) => !n || o.name.toLowerCase().includes(n));
    recBox.replaceChildren(...(rows.length ? rows.map(recRow) : [h('div', { class: 'empty' }, list.length ? 'No exercise matches.' : 'Log your first exercise to see records here.')]));
  };
  const recRow = (o) => {
      const ago = diffDays(o.last, todayS());
      const g = gymGoal('exercise_weight', o.name);
      return h('div', { class: 'entry' }, h('div', { class: 'grow' }, h('div', { class: 't' }, h('b', {}, o.name)),
        h('div', { class: 'n' }, [o.max ? `PR ${num(o.max)} ${wu}${o.maxReps ? ' × ' + o.maxReps : ''}` : 'Bodyweight', `${o.days.size} session${o.days.size > 1 ? 's' : ''}`, ago === 0 ? 'today' : ago === 1 ? 'yesterday' : `${ago} days ago`].join(' · '))),
        !g && o.max > 0 && h('button', { class: 'btn sec sm', onclick: () => exerciseGoalQuick(o) }, '🎯 Goal'), g && h('span', { class: 'badge' }, `→ ${num(g)} ${wu}`));
  };
  const recSearch = list.length >= 6 ? h('input', { type: 'search', class: 'pick-search', placeholder: `Search ${list.length} exercises…`, autocomplete: 'off', oninput: (e) => drawRec(e.target.value) }) : null;
  drawRec('');
  shell.append(h('div', { class: 'card' }, h('h2', {}, 'Exercises & records'), recSearch, recBox));
  app.replaceChildren(shell);
}

async function exerciseGoalQuick(o) {
  const wu = state.user.weight_unit;
  const v = prompt(`Target weight for ${o.name} (${wu})?`, String(Math.ceil((o.max * 1.1) / 2.5) * 2.5));
  if (v == null) return;
  try { await api('PUT', '/api/gym-goals', { kind: 'exercise_weight', exercise: o.name, target: v }); toast('Goal saved ✓'); viewGym(); } catch (e) { toast(e.message, true); }
}

function gymGoalsSheet(gt) {
  const wu = state.user.weight_unit;
  openSheet('🎯 Gym goals', (body, close) => {
    const days = h('input', { type: 'number', inputmode: 'numeric', min: '0', max: '7', value: gymGoal('weekly_days') ?? '', placeholder: 'e.g. 4' });
    const sets = h('input', { type: 'number', inputmode: 'numeric', min: '0', value: gymGoal('weekly_sets') ?? '', placeholder: 'e.g. 60' });
    const orig = state.gymGoals.filter((g) => g.kind === 'exercise_weight');
    const targets = new Map(orig.map((g) => [g.exercise, g.target]));
    const listBox = h('div'); const err = h('div', { class: 'err' });
    const drawList = () => listBox.replaceChildren(...(targets.size ? [...targets].map(([name, t]) => h('div', { class: 'entry' },
      h('div', { class: 'grow' }, h('b', {}, name), h('div', { class: 'n' }, `Lift ${num(t)} ${wu}`)),
      h('button', { class: 'icon-btn', 'aria-label': 'Remove goal', onclick: () => { targets.delete(name); drawList(); } }, '🗑'))) : [h('p', { class: 'note' }, 'No exercise goals yet.')]));
    const pk = picker(gt.options, '', '+ New exercise');
    const tw = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0', placeholder: `Target weight (${wu})` });
    drawList();
    // which weekdays you must work out on (unticked = rest day, never breaks your streak)
    let mask = gymMaskNow();
    const dayBox = h('div', { class: 'chips' });
    const drawDays = () => dayBox.replaceChildren(...DAY_NAMES.map((n, i) => h('button', { type: 'button', class: 'chip' + ((mask >> i) & 1 ? ' on' : ''), onclick: () => {
      const next = mask ^ (1 << i);
      if (next === 0) { err.textContent = 'Keep at least one workout day.'; return; }
      err.textContent = ''; mask = next; drawDays();
    } }, n.slice(0, 3))));
    drawDays();
    body.append(
      h('h3', { class: 's', style: 'margin-top:0' }, 'Workout days'), dayBox,
      h('p', { class: 'note', style: 'margin:8px 0 4px' }, 'Highlighted days need a workout. Others are rest days — no reminders and they never break your streak.'),
      h('h3', { class: 's' }, 'Optional weekly targets'),
      h('div', { class: 'two' }, h('label', { class: 'field' }, h('span', {}, 'Workouts / week'), days), h('label', { class: 'field' }, h('span', {}, 'Total sets / week'), sets)),
      h('h3', { class: 's' }, 'Exercise goals'), listBox,
      h('div', { class: 'field', style: 'margin-top:10px' }, h('span', {}, 'Add a lift goal'), pk.node),
      h('div', { class: 'row', style: 'margin-bottom:14px' }, h('div', { class: 'grow' }, tw), h('button', { class: 'btn sec', onclick: () => {
        const name = pk.get(), v = Number(tw.value);
        if (!name) { err.textContent = 'Pick an exercise first.'; return; }
        if (!(v > 0)) { err.textContent = 'Enter a target weight.'; return; }
        err.textContent = ''; targets.set(name, v); tw.value = ''; pk.set(''); drawList();
      } }, 'Add')),
      err, h('button', { class: 'btn block', onclick: async (ev) => {
        ev.target.disabled = true; err.textContent = '';
        try {
          await api('PUT', '/api/gym-goals', { kind: 'workout_days', target: mask });
          await api('PUT', '/api/gym-goals', { kind: 'weekly_days', target: days.value });
          await api('PUT', '/api/gym-goals', { kind: 'weekly_sets', target: sets.value });
          for (const name of new Set([...orig.map((g) => g.exercise), ...targets.keys()])) await api('PUT', '/api/gym-goals', { kind: 'exercise_weight', exercise: name, target: targets.get(name) || 0 });
          close(); toast('Goals saved ✓'); viewGym();
        } catch (e) { err.textContent = e.message; ev.target.disabled = false; }
      } }, 'Save goals'));
  });
}

// ---------- MONEY ----------
const FIXED_META = { rent: ['🏠', 'Rent'], sip: ['📈', 'SIP / Investment'], emi: ['🏦', 'EMI / Loan'], insurance: ['🛡️', 'Insurance'], bill: ['🧾', 'Bill / Subscription'], other: ['📌', 'Other'] };
const ymOf = (s) => s.slice(0, 7);
const addMonths = (s, n) => { const d = parseD(monthStart(s)); d.setMonth(d.getMonth() + n); return ymd(d); };
const monthLabel = (s, short) => parseD(s).toLocaleDateString(undefined, short ? { month: 'short' } : { month: 'long', year: 'numeric' });
const daysInMonth = (m) => parseD(monthEnd(m + '-01')).getDate();
const monthsBetween = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
const fixedActive = (f, m) => f.start_month <= m && (!f.end_month || m <= f.end_month);
const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 >> 3) ^ 1 && n % 10 < 4 ? n % 10 : 0]);
state.cycDate = todayS(); // any day inside the money month being viewed
const plusMonth = (d0) => { const d = parseD(d0), day = d.getDate(); d.setMonth(d.getMonth() + 1); if (d.getDate() !== day) d.setDate(0); return ymd(d); };
const moneyCycle = () => cycleOf(state.cycDate);
const moneyLogDate = () => { const c = moneyCycle(); return cycleHas(c, todayS()) ? todayS() : (c.end || todayS()); };
function cycleLabel(c) {
  if (c.start === monthStart(c.start) && c.end === monthEnd(c.start)) return monthLabel(c.start);
  const f = (d, y) => parseD(d).toLocaleDateString(undefined, y ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
  return `${f(c.start)} – ${c.end ? f(c.end, true) : 'today'}`;
}
const cycleShort = (c) => parseD(c.start).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

// when each fixed payment falls due inside a money month (an open month is projected one month ahead)
function fixedDues(f, c) {
  const to = c.end || (() => { const e = addDays(plusMonth(c.start), -1); return e > todayS() ? e : todayS(); })();
  const out = [];
  for (let m = monthStart(c.start); m <= to; m = addMonths(m, 1)) {
    const ym = ymOf(m), due = `${ym}-${pad(Math.min(f.day, daysInMonth(ym)))}`;
    if (due >= c.start && due <= to && fixedActive(f, ym)) out.push({ date: due, paid: due <= todayS() });
  }
  return out;
}

function cycleTotals(c, income, entries, fixed) {
  const b = c.end || FAR, inR = (d) => d >= c.start && d <= b;
  const inc = sum(income.filter((i) => inR(i.date)).map((i) => i.amount));
  const variable = sum(entries.filter((e) => inR(e.date)).map((e) => e.value));
  const dues = fixed.flatMap((f) => fixedDues(f, c).map((d) => ({ f, ...d })));
  const paid = dues.filter((d) => d.paid);
  const sip = sum(paid.filter((d) => d.f.type === 'sip').map((d) => d.f.amount));
  const fixedExp = sum(paid.filter((d) => d.f.type !== 'sip').map((d) => d.f.amount));
  const upcoming = sum(dues.filter((d) => !d.paid).map((d) => d.f.amount));
  const spent = variable + fixedExp;
  return { inc, variable, fixedExp, sip, upcoming, spent, balance: inc - spent - sip, committed: sum(dues.map((d) => d.f.amount)) };
}

async function viewMoney() {
  const [t, f, cy] = await Promise.all([api('GET', '/api/trackers'), api('GET', '/api/fixed'), api('GET', '/api/cycles')]);
  state.trackers = t.trackers; state.fixed = f.fixed; state.cycleEnds = cy.ends;
  const et = state.trackers.find((x) => x.kind === 'expense');
  const c = moneyCycle();
  let first = c; for (let i = 0; i < 5; i++) first = prevCycle(first); // enough history for the trend chart
  const to = c.end || todayS(), from = first.start;
  const [inc, ent] = await Promise.all([
    api('GET', `/api/income?from=${from}&to=${to}`),
    et ? api('GET', `/api/entries?from=${from}&to=${to}&tracker=${et.id}`) : { entries: [] },
  ]);
  await loadBudgets(moneyLogDate());
  drawMoney(et, inc.income, ent.entries);
}

function drawMoney(et, income, entries) {
  const c = moneyCycle(), isCur = cycleHas(c, todayS());
  const T = cycleTotals(c, income, entries, state.fixed);
  const money = (n) => cur() + num(n);
  const shell = h('div', { class: 'shell' });

  shell.append(h('div', { class: 'top' }, h('div', {}, h('h1', {}, '💰 Money'), h('div', { class: 'sub' }, 'Income, expenses & fixed payments')),
    h('button', { class: 'btn sm', onclick: () => incomeSheet() }, '+ Income')));
  shell.append(h('div', { class: 'datebar' },
    h('button', { 'aria-label': 'Previous month', onclick: () => { state.cycDate = prevCycle(c).start; viewMoney(); } }, '‹'),
    h('div', { class: 'd' }, cycleLabel(c), h('small', {}, isCur ? 'Current month' : c.end ? `${diffDays(c.start, c.end) + 1} days` : '')),
    h('button', { 'aria-label': 'Next month', disabled: isCur || !c.end, onclick: () => { state.cycDate = nextCycle(c).start; viewMoney(); } }, '›')));

  // summary
  const outflow = T.spent + T.sip;
  const usedPct = T.inc > 0 ? Math.min(100, (outflow / T.inc) * 100) : 0;
  const barCls = T.inc <= 0 ? '' : outflow > T.inc ? 'over' : outflow / T.inc >= 0.85 ? 'warn' : 'ok';
  shell.append(h('div', { class: 'card' },
    h('div', { class: 'sub' }, isCur ? 'Left to spend this month' : 'Left at month end'),
    h('div', { class: 'big ' + (T.balance < 0 ? 'neg' : 'pos') }, (T.balance < 0 ? '−' : '') + money(Math.abs(T.balance))),
    T.inc > 0 ? [h('div', { class: 'bar ' + barCls }, h('i', { style: `width:${usedPct}%` })),
      h('div', { class: 'note' }, `${Math.round((outflow / T.inc) * 100)}% of income used${T.upcoming ? ` · ${money(T.upcoming)} of fixed payments still to come` : ''}`)]
      : h('div', { class: 'note', style: 'margin-top:6px' }, 'Add your income to see how much is left.'),
    h('div', { class: 'kv4' },
      h('div', {}, h('small', {}, 'Income'), h('b', { style: 'color:var(--green)' }, money(T.inc))),
      h('div', {}, h('small', {}, 'Expenses'), h('b', {}, money(T.spent))),
      h('div', {}, h('small', {}, 'Invested (SIP)'), h('b', {}, money(T.sip))),
      h('div', {}, h('small', {}, 'Fixed to come'), h('b', {}, money(T.upcoming))))));

  // close the month (e.g. when salary arrives) and start the next one
  if (isCur) {
    shell.append(h('div', { class: 'card closecard' }, h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('div', { class: 'name', style: 'font-size:16px' }, 'Salary received?'), h('div', { class: 'val' }, 'Close this month and start a fresh one — your budgets and totals reset.')),
      h('button', { class: 'btn sm', onclick: () => closeMonthSheet(c) }, 'Close month')),
      state.cycleEnds.length > 0 && h('button', { class: 'btn ghost sm', style: 'margin-top:8px', onclick: async () => {
        if (!confirm('Reopen the previous month? The month you closed will continue and this one merges back into it.')) return;
        try { await api('DELETE', '/api/cycles/last'); state.cycDate = todayS(); toast('Previous month reopened'); viewMoney(); } catch (x) { toast(x.message, true); }
      } }, '↩ Undo last close')));
  }

  // income
  const monthInc = income.filter((i) => cycleHas(c, i.date));
  shell.append(h('div', { class: 'card' }, h('div', { class: 'row', style: 'margin-bottom:4px' }, h('h2', { class: 'grow', style: 'margin:0' }, 'Income'), monthInc.length > 0 && h('span', { class: 'badge met' }, money(T.inc))),
    monthInc.length ? [...monthInc].reverse().map((i) => h('div', { class: 'entry' }, h('div', { class: 'ico', style: 'width:34px;height:34px;font-size:17px;border-radius:10px' }, '💵'),
      h('div', { class: 'grow' }, h('div', { class: 't' }, `${money(i.amount)}${i.source ? ' · ' + i.source : ''}`), h('div', { class: 'n' }, parseD(i.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + (i.note ? ' · ' + i.note : ''))),
      h('button', { class: 'icon-btn', 'aria-label': 'Delete income', onclick: async () => { if (!confirm('Delete this income entry?')) return; try { await api('DELETE', '/api/income/' + i.id); toast('Deleted'); viewMoney(); } catch (x) { toast(x.message, true); } } }, '🗑')))
      : h('div', { class: 'empty' }, 'No income added for this month yet.'),
    h('button', { class: 'btn block', style: 'margin-top:10px', onclick: () => incomeSheet() }, '+ Add income')));

  // fixed monthly
  const fx = state.fixed;
  shell.append(h('div', { class: 'card' }, h('div', { class: 'row', style: 'margin-bottom:4px' }, h('h2', { class: 'grow', style: 'margin:0' }, 'Fixed monthly payments'), T.committed > 0 && h('span', { class: 'badge' }, `${money(T.committed)} this month`)),
    fx.length ? fx.map((f) => {
      const [icon] = FIXED_META[f.type], dues = fixedDues(f, c), d0 = dues[0], active = dues.length > 0;
      let extra = '';
      if (f.end_month && active) { const total = monthsBetween(f.start_month, f.end_month) + 1; extra = ` · ${monthsBetween(f.start_month, ymOf(d0.date)) + 1}/${total} months`; }
      let note = `Due on the ${ordinal(f.day)}${extra}`, badge = null;
      if (active) {
        if (d0.paid) badge = h('span', { class: 'badge met' }, 'Paid ✓');
        else { const n = diffDays(todayS(), d0.date); badge = h('span', { class: 'badge' }, n === 1 ? 'Due tomorrow' : `Due in ${n} days`); }
      } else note += f.end_month && f.end_month < ymOf(c.start) ? ' · ended' : f.start_month > ymOf(c.end || todayS()) ? ' · starts ' + monthLabel(f.start_month + '-01') : ' · not due in this month';
      return h('div', { class: 'entry', style: 'cursor:pointer;' + (active ? '' : 'opacity:.5'), onclick: () => fixedSheet(f) },
        h('div', { class: 'ico', style: 'width:38px;height:38px;font-size:19px;border-radius:11px' }, icon),
        h('div', { class: 'grow' }, h('div', { class: 't' }, h('b', {}, f.name), ` · ${money(f.amount)}`), h('div', { class: 'n' }, note)), badge);
    }) : h('div', { class: 'empty' }, 'Add rent, SIP, EMIs and other payments that repeat every month. They’re counted automatically on their due date.'),
    h('button', { class: 'btn sec block', style: 'margin-top:10px', onclick: () => fixedSheet(null) }, '+ Add fixed payment')));

  // variable expenses
  const monthExp = entries.filter((e) => cycleHas(c, e.date));
  const expCard = h('div', { class: 'card' }, h('div', { class: 'row', style: 'margin-bottom:4px' }, h('h2', { class: 'grow', style: 'margin:0' }, 'Expenses'), monthExp.length > 0 && h('span', { class: 'badge' }, money(T.variable))));
  if (!et) expCard.append(h('div', { class: 'empty' }, 'No expense tracker found. Create a “Money” tracker in the Trackers tab.'));
  else {
    expCard.append(h('div', { class: 'quick', style: 'margin:6px 0 10px' }, h('button', { class: 'chip', onclick: () => openLog(et) }, '+ Add expense'),
      h('button', { class: 'chip ghost', style: 'flex:0 0 auto;padding:0 12px', onclick: () => budgetsSheet(et) }, '🎯 Budgets')));
    if (monthExp.length) {
      expCard.append(h('h3', { class: 's', style: 'margin-top:4px' }, 'By category'), ...hbars(group(monthExp, (e) => e.label, (e) => e.value), (x) => money(x.total)));
      const bl = budgetList(et, state.expEntries?.[et.id], moneyLogDate()); if (bl) expCard.append(bl);
      const rows = [...monthExp].reverse(), shown = state.moneyAll ? rows : rows.slice(0, 8);
      expCard.append(h('h3', { class: 's' }, 'Transactions'), ...shown.map((e) => entryRowDated(e)),
        rows.length > 8 && h('button', { class: 'btn sec sm block', style: 'margin-top:8px', onclick: () => { state.moneyAll = !state.moneyAll; viewMoney(); } }, state.moneyAll ? 'Show less' : `Show all ${rows.length}`));
    } else {
      expCard.append(h('div', { class: 'empty' }, 'No expenses logged this month yet.'));
      const bl = budgetList(et, state.expEntries?.[et.id], moneyLogDate()); if (bl) expCard.append(bl);
    }
  }
  shell.append(expCard);

  // last 6 money months
  const cyc = [c]; for (let i = 0; i < 5; i++) cyc.unshift(prevCycle(cyc[0]));
  const tot = cyc.map((cc) => ({ cc, ...cycleTotals(cc, income, entries, state.fixed) }));
  if (tot.some((x) => x.inc || x.spent || x.sip)) {
    const W = 320, H = 130, max = Math.max(...tot.map((x) => Math.max(x.inc, x.spent + x.sip)), 1) * 1.08, bw = W / tot.length;
    let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Income versus spending, last 6 months">`;
    tot.forEach((x, i) => {
      const bx = i * bw + bw * 0.12, w = bw * 0.36, base = H - 20;
      const hi = (x.inc / max) * (H - 36), ho = ((x.spent + x.sip) / max) * (H - 36);
      s += `<rect class="b-met" x="${bx.toFixed(1)}" y="${(base - hi).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(x.inc ? 2 : 0, hi).toFixed(1)}" rx="3"/>`;
      s += `<rect class="${x.spent + x.sip > x.inc ? 'b-miss' : 'b-pend'}" x="${(bx + w + 3).toFixed(1)}" y="${(base - ho).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(x.spent + x.sip ? 2 : 0, ho).toFixed(1)}" rx="3"/>`;
      s += `<text x="${(bx + w + 1.5).toFixed(1)}" y="${H - 6}" text-anchor="middle">${cycleShort(x.cc)}</text>`;
    });
    const wrap = document.createElement('div'); wrap.innerHTML = s + '</svg>';
    shell.append(h('div', { class: 'card' }, h('h2', {}, 'Income vs spending'), wrap.firstChild,
      h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'dot', style: 'background:var(--green)' }), 'income'), h('span', {}, h('i', { class: 'dot', style: 'background:var(--accent)' }), 'spent + invested'), h('span', {}, h('i', { class: 'dot', style: 'background:var(--red)' }), 'overspent'))));
  }
  app.replaceChildren(shell);
}

// expense row that also shows the date (month view spans many days)
function entryRowDated(e) {
  const [main, sub] = entryText(e);
  const dt = parseD(e.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return h('div', { class: 'entry' },
    h('div', { class: 'grow' }, h('div', { class: 't' }, main), h('div', { class: 'n' }, dt + (sub ? ' · ' + sub : ''))),
    h('button', { class: 'icon-btn', 'aria-label': 'Delete expense', onclick: async () => { if (!confirm('Delete this expense?')) return; try { await api('DELETE', '/api/entries/' + e.id); toast('Deleted'); viewMoney(); } catch (x) { toast(x.message, true); } } }, '🗑'));
}

function closeMonthSheet(c) {
  openSheet('✅ Close this month', (body, close) => {
    const start = h('input', { type: 'date', value: todayS(), min: addDays(c.start, 1), max: todayS() });
    const err = h('div', { class: 'err' });
    body.append(h('p', { class: 'note', style: 'margin-bottom:12px' }, `Your current month began on ${parseD(c.start).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}. Closing it locks in its totals under that period and starts a new month on the day you pick — usually the day your salary arrived. Expenses and income dated from that day on go into the new month.`),
      h('label', { class: 'field' }, h('span', {}, 'New month starts on'), start), err,
      h('button', { class: 'btn block', onclick: async (ev) => {
        ev.target.disabled = true; err.textContent = '';
        try { await api('POST', '/api/cycles/close', { start_date: start.value }); close(); state.cycDate = start.value; toast('New month started ✓'); viewMoney(); }
        catch (e) { err.textContent = e.message; ev.target.disabled = false; }
      } }, 'Close month & start new'));
  });
}

function incomeSheet() {
  openSheet('💵 Add income', (body, close) => {
    const amt = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0', placeholder: '0.00', style: 'font-size:22px;font-weight:700' });
    const date = h('input', { type: 'date', value: moneyLogDate(), max: todayS() });
    const note = h('input', { type: 'text', maxlength: '200', placeholder: 'Optional note' });
    const err = h('div', { class: 'err' });
    const known = ['Salary', 'Freelance', 'Business', 'Interest', 'Other'];
    const pk = picker(known, '', '+ New source');
    body.append(h('label', { class: 'field' }, h('span', {}, `Amount (${cur()})`), amt), h('div', { class: 'field' }, h('span', {}, 'Source'), pk.node),
      h('label', { class: 'field' }, h('span', {}, 'Date'), date), h('label', { class: 'field' }, h('span', {}, 'Note'), note), err,
      h('button', { class: 'btn block', onclick: async (ev) => {
        ev.target.disabled = true; err.textContent = '';
        try {
          await api('POST', '/api/income', { amount: Number(amt.value), source: pk.get(), date: date.value, note: note.value });
          close(); toast('Income added ✓');
          state.cycDate = date.value; viewMoney();
        } catch (e) { err.textContent = e.message; ev.target.disabled = false; }
      } }, 'Add income'));
    setTimeout(() => amt.focus(), 120);
  });
}

function fixedSheet(ex) {
  openSheet(ex ? 'Edit fixed payment' : '📌 Add fixed payment', (body, close) => {
    let type = ex?.type || 'rent';
    const name = h('input', { type: 'text', maxlength: '40', value: ex?.name || 'Rent', placeholder: 'e.g. Home loan EMI' });
    const amt = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0', value: ex?.amount ?? '', placeholder: '0.00', style: 'font-size:20px;font-weight:700' });
    const day = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '31', value: ex?.day ?? 1 });
    const start = h('input', { type: 'month', value: ex?.start_month || ymOf(todayS()) });
    const end = h('input', { type: 'month', value: ex?.end_month || '' });
    const err = h('div', { class: 'err' });
    const typeBox = h('div', { class: 'chips' });
    const auto = (k) => (k === 'sip' ? 'SIP' : k === 'emi' ? 'EMI' : FIXED_META[k][1]);
    const drawTypes = () => typeBox.replaceChildren(...Object.entries(FIXED_META).map(([k, [i, l]]) => h('button', { type: 'button', class: 'chip' + (k === type ? ' on' : ''), onclick: () => {
      if (!ex && (!name.value || name.value === auto(type))) name.value = auto(k); // keep a name the user typed
      type = k; drawTypes();
    } }, `${i} ${l}`)));
    drawTypes();
    body.append(h('div', { class: 'field' }, h('span', {}, 'Type'), typeBox),
      h('label', { class: 'field' }, h('span', {}, 'Name'), name),
      h('div', { class: 'two' }, h('label', { class: 'field' }, h('span', {}, `Amount per month (${cur()})`), amt), h('label', { class: 'field' }, h('span', {}, 'Due day of month'), day)),
      h('div', { class: 'two' }, h('label', { class: 'field' }, h('span', {}, 'Starts'), start), h('label', { class: 'field' }, h('span', {}, 'Ends (optional)'), end)),
      h('p', { class: 'note', style: 'margin:-6px 0 12px' }, 'For an EMI or loan, set the last month so it stops automatically. Leave empty for rent, SIPs and other open-ended payments.'), err,
      h('button', { class: 'btn block', onclick: async (ev) => {
        ev.target.disabled = true; err.textContent = '';
        const b = { name: name.value, type, amount: Number(amt.value), day: Number(day.value), start_month: start.value, end_month: end.value || null };
        try { await api(ex ? 'PUT' : 'POST', ex ? '/api/fixed/' + ex.id : '/api/fixed', b); close(); toast('Saved ✓'); viewMoney(); }
        catch (e) { err.textContent = e.message; ev.target.disabled = false; }
      } }, ex ? 'Save changes' : 'Add fixed payment'),
      ex && h('button', { class: 'btn danger block', style: 'margin-top:10px', onclick: async () => {
        if (!confirm(`Delete “${ex.name}”? It will disappear from every month.`)) return;
        try { await api('DELETE', '/api/fixed/' + ex.id); close(); toast('Deleted'); viewMoney(); } catch (e) { err.textContent = e.message; }
      } }, 'Delete'));
  });
}

// ---------- INSIGHTS ----------
async function viewInsights() {
  const to = todayS(), from = addDays(to, -(state.range - 1));
  const [t, e] = await Promise.all([api('GET', '/api/trackers'), api('GET', `/api/entries?from=${from}&to=${to}`)]);
  state.trackers = t.trackers;
  await Promise.all([loadBudgets(to), loadStreaks()]);
  drawInsights(e.entries, from, to);
}

function evalRes(t, total, current) {
  if (t.goal == null) return null;
  if (t.direction === 'atleast') return total >= t.goal ? 'met' : (current ? 'pend' : 'miss');
  return total <= t.goal ? 'met' : 'miss';
}

function analyze(t, entries, from, to) {
  const start = t.start_date > from ? t.start_date : from;
  const eff = start > to ? to : start;
  const mine = entries.filter((e) => e.tracker_id === t.id && e.date >= eff && !e.extra?.stretch);
  const byDay = new Map();
  for (const e of mine) byDay.set(e.date, (byDay.get(e.date) || 0) + e.value);
  const days = diffDays(eff, to) + 1;
  const total = sum(mine.map((e) => e.value));
  let best = 0, bestDate = null;
  for (const [d, v] of byDay) if (v > best) { best = v; bestDate = d; }
  // buckets
  const buckets = [];
  if (t.period === 'week') {
    for (let w = weekStart(eff); w <= to; w = addDays(w, 7)) {
      let tot = 0; for (let i = 0; i < 7; i++) tot += byDay.get(addDays(w, i)) || 0;
      const cur = to < addDays(w, 7);
      buckets.push({ key: w, label: parseD(w).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), total: tot, res: evalRes(t, tot, cur) });
    }
  } else {
    for (let i = 0; i < days; i++) {
      const d = addDays(eff, i);
      buckets.push({ key: d, label: parseD(d).toLocaleDateString(undefined, { weekday: days <= 7 ? 'short' : undefined, day: 'numeric', month: days <= 7 ? undefined : 'short' }), total: byDay.get(d) || 0, res: evalRes(t, byDay.get(d) || 0, d === to) });
    }
  }
  const met = buckets.filter((b) => b.res === 'met').length;
  const miss = buckets.filter((b) => b.res === 'miss').length;
  let streak = 0;
  for (let i = buckets.length - 1; i >= 0; i--) { const r = buckets[i].res; if (r === 'pend') continue; if (r === 'met') streak++; else break; }
  const loggedDays = byDay.size;
  return { mine, byDay, days, total, avg: total / days, best, bestDate, buckets, met, miss, streak, rate: met + miss ? met / (met + miss) : null, loggedDays, eff };
}

function chart(t, a) {
  const B = a.buckets; if (!B.length) return null;
  const W = 320, H = 130, L = 4, R = 4, T = 14, BT = 22;
  const goal = t.goal;
  const max = Math.max(...B.map((b) => b.total), goal || 0, 1) * 1.1;
  const bw = (W - L - R) / B.length;
  const gap = Math.min(4, bw * 0.2);
  const y = (v) => T + (H - T - BT) * (1 - v / max);
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${t.name} chart">`;
  B.forEach((b, i) => {
    const x = L + i * bw + gap / 2, w = Math.max(1, bw - gap), top = y(b.total), hgt = Math.max(b.total > 0 ? 2 : 0, H - BT - top);
    const cls = b.res === 'met' ? 'b-met' : b.res === 'miss' ? 'b-miss' : b.res === 'pend' ? 'b-pend' : 'b-none';
    s += `<rect class="${cls}" x="${x.toFixed(1)}" y="${(H - BT - hgt).toFixed(1)}" width="${w.toFixed(1)}" height="${hgt.toFixed(1)}" rx="${Math.min(3, w / 2).toFixed(1)}"/>`;
    const every = B.length <= 8 ? 1 : B.length <= 31 ? 5 : 15;
    const last = i === B.length - 1;
    // label every Nth bar; label the last bar only if it's not crowding the previous label
    if (i % every === 0 ? !(last === false && B.length - 1 - i < 2 && every > 1) : last && i % every >= every / 2) {
      s += `<text x="${(x + w / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${b.label}</text>`;
    }
  });
  if (goal != null) {
    const gy = y(goal).toFixed(1);
    s += `<line class="gl" x1="${L}" x2="${W - R}" y1="${gy}" y2="${gy}"/><text x="${W - R}" y="${(gy - 3)}" text-anchor="end">goal ${num(goal)}</text>`;
  }
  const wrap = document.createElement('div');
  wrap.innerHTML = s + '</svg>'; // numbers + date labels only, no user text
  return wrap.firstChild;
}

function verdict(t, a) {
  if (a.eff > todayS()) return null;
  const per = t.period === 'week' ? 'week' : 'day';
  if (t.goal == null) return { cls: '', text: a.total ? `Average ${fmtVal(t, a.avg)} per day. Set a goal to see how you compare.` : 'Nothing logged in this period yet.' };
  const unitAvg = per === 'week' ? (a.total / a.days) * 7 : a.avg;
  const pct = t.goal > 0 ? Math.round((unitAvg / t.goal) * 100) : 0;
  const n = a.met + a.miss;
  if (!n) return { cls: '', text: 'Not enough completed days yet — keep logging!' };
  if (t.direction === 'atleast') {
    return { cls: pct >= 100 ? 'met' : 'miss', text: `Averaging ${fmtVal(t, unitAvg)} per ${per} vs goal ${fmtVal(t, t.goal)} (${pct}%). Goal met ${a.met} of ${n} ${per}s.` };
  }
  return { cls: unitAvg <= t.goal ? 'met' : 'miss', text: `Averaging ${fmtVal(t, unitAvg)} per ${per} vs limit ${fmtVal(t, t.goal)}. Under the limit ${a.met} of ${n} ${per}s.` };
}

function group(entries, keyFn, valFn) {
  const m = new Map();
  for (const e of entries) { const k = keyFn(e); const o = m.get(k) || { key: k, total: 0, n: 0, days: new Set() }; o.total += valFn(e); o.n++; o.days.add(e.date); m.set(k, o); }
  return [...m.values()].sort((a, b) => b.total - a.total);
}
function hbars(list, fmt) {
  const max = Math.max(...list.map((x) => x.total), 1), tot = sum(list.map((x) => x.total)) || 1;
  return list.map((x) => h('div', { class: 'hbar' }, h('div', { class: 'l' }, h('span', {}, x.key || '—'), h('span', {}, `${fmt(x)} · ${Math.round((x.total / tot) * 100)}%`)), h('div', { class: 'bar' }, h('i', { style: `width:${(x.total / max) * 100}%` }))));
}

function insightCard(t, a) {
  const card = h('div', { class: 'card tcard', style: `--tc:${trackerColor(t)}` });
  card.append(h('div', { class: 'row' }, h('div', { class: 'ico' }, t.icon),
    h('div', { class: 'grow' }, h('div', { class: 'name' }, t.name), h('div', { class: 'val' }, t.goal != null ? `Goal ${t.direction === 'atleast' ? 'at least' : 'at most'} ${fmtVal(t, t.goal)} per ${t.period}` : 'No goal set')),
    a.rate != null && h('span', { class: 'badge ' + (a.rate >= 0.8 ? 'met' : a.rate >= 0.5 ? 'warn' : 'over') }, Math.round(a.rate * 100) + '%')));
  card.append(h('div', { class: 'kv' },
    h('div', {}, h('small', {}, 'Total'), h('b', {}, fmtVal(t, a.total))),
    h('div', {}, h('small', {}, 'Avg / day'), h('b', {}, fmtVal(t, a.avg))),
    h('div', {}, h('small', {}, t.kind === 'workout' ? 'Gym days' : 'Best day'), h('b', {}, t.kind === 'workout' ? a.loggedDays : (a.best ? fmtVal(t, a.best) : '—'))),
    t.goal != null && h('div', {}, h('small', {}, `Goal met`), h('b', {}, `${a.met}/${a.met + a.miss || 0}`)),
    t.goal != null && h('div', {}, h('small', {}, 'Streak'), h('b', {}, (() => { const s = state.streaks?.map[t.id]; const n = s ? s.current : a.streak; return `🔥 ${plural(n, t.period === 'week' ? 'wk' : 'day')}${s && s.best > n ? ` (best ${s.best})` : ''}`; })())),
    h('div', {}, h('small', {}, 'Days logged'), h('b', {}, `${a.loggedDays}/${a.days}`))));
  const v = verdict(t, a);
  if (v) card.append(h('div', { class: 'verdict ' + v.cls }, v.text));
  const c = chart(t, a); if (c) card.append(c);
  if (t.goal != null) card.append(h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'dot', style: 'background:var(--green)' }), 'met'), h('span', {}, h('i', { class: 'dot', style: 'background:var(--red)' }), 'missed'), h('span', {}, h('i', { class: 'dot', style: 'background:var(--accent)' }), 'today / in progress')));

  if (t.kind === 'expense' && a.mine.length) {
    card.append(h('h3', { class: 's' }, 'Spending by category'), ...hbars(group(a.mine, (e) => e.label, (e) => e.value), (x) => cur() + num(x.total)));
  }
  if (t.kind === 'expense') {
    const bl = budgetList(t, state.expEntries?.[t.id], todayS());
    if (bl) card.append(bl);
    else card.append(h('p', { class: 'note', style: 'margin-top:10px' }, 'Tip: set a budget per category from 🎯 Budgets on the Today tab and compare it here.'));
  }
  if (t.kind === 'workout' && a.mine.length) {
    const wu = state.user.weight_unit;
    const strength = a.mine.filter((e) => !e.extra.cardio), cardios = a.mine.filter((e) => e.extra.cardio);
    const g = group(strength, (e) => e.label, (e) => Number(e.extra.sets || e.value));
    card.append(h('h3', { class: 's' }, 'By exercise'));
    for (const x of g) {
      const es = strength.filter((e) => e.label === x.key);
      const maxW = Math.max(0, ...es.map(entryMaxW));
      const vol = sum(es.map(entryVolume));
      card.append(h('div', { class: 'hbar' }, h('div', { class: 'l' }, h('b', {}, x.key), h('span', {}, `${x.days.size} day${x.days.size > 1 ? 's' : ''} · ${x.total} sets`)),
        h('div', { class: 'note' }, [maxW ? `Max ${num(maxW)} ${wu}` : 'Bodyweight', vol ? `Volume ${num(vol)} ${wu}` : ''].filter(Boolean).join(' · '))));
    }
    if (cardios.length) {
      card.append(h('h3', { class: 's' }, 'Cardio'));
      for (const m of [...new Set(cardios.map((e) => e.label))]) {
        const es = cardios.filter((e) => e.label === m), mins = sum(es.filter((e) => e.extra.unit === 'min').map((e) => Number(e.extra.amount))), cnt = sum(es.filter((e) => e.extra.unit !== 'min').map((e) => Number(e.extra.amount)));
        card.append(h('div', { class: 'hbar' }, h('div', { class: 'l' }, h('b', {}, m), h('span', {}, `${new Set(es.map((e) => e.date)).size} days`)),
          h('div', { class: 'note' }, [mins ? `${num(mins)} min total` : '', cnt ? `${num(cnt)} count total` : ''].filter(Boolean).join(' · '))));
      }
    }
  }
  if (t.kind === 'learning' && a.mine.length) {
    card.append(h('h3', { class: 's' }, 'Time by topic'), ...hbars(group(a.mine, (e) => e.label, (e) => e.value), (x) => num(x.total) + ' h'));
    const withNotes = [...a.mine].reverse().filter((e) => e.extra.notes).slice(0, 5);
    if (withNotes.length) {
      card.append(h('h3', { class: 's' }, 'What I learnt'));
      withNotes.forEach((e) => card.append(h('div', { class: 'learn' }, h('b', {}, e.label), h('span', { class: 'note' }, ' · ' + parseD(e.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })), h('div', {}, e.extra.notes))));
    }
  }
  return card;
}

function drawInsights(entries, from, to) {
  const shell = h('div', { class: 'shell' });
  shell.append(h('div', { class: 'top' }, h('div', {}, h('h1', {}, 'Insights'), h('div', { class: 'sub' }, 'Your routine vs your goals'))));
  shell.append(h('div', { style: 'margin-bottom:12px' }, seg([[7, 'Last 7 days'], [30, '30 days'], [90, '90 days']], state.range, (v) => { state.range = v; viewInsights(); })));

  const analyses = state.trackers.map((t) => [t, analyze(t, entries, from, to)]);
  const withGoal = analyses.filter(([t]) => t.goal != null);
  const met = sum(withGoal.map(([, a]) => a.met)), miss = sum(withGoal.map(([, a]) => a.miss));
  if (withGoal.length && met + miss) {
    const pct = Math.round((met / (met + miss)) * 100);
    const col = pct >= 80 ? 'var(--green)' : pct >= 50 ? 'var(--amber)' : 'var(--red)';
    const C = 2 * Math.PI * 38;
    const svg = document.createElement('div');
    svg.innerHTML = `<svg class="ring" viewBox="0 0 92 92"><circle cx="46" cy="46" r="38" fill="none" stroke="var(--track)" stroke-width="10"/><circle cx="46" cy="46" r="38" fill="none" stroke="${col}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${(C * pct / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 46 46)"/><text x="46" y="52" text-anchor="middle" font-size="20" fill="currentColor">${pct}%</text></svg>`;
    const ranked = [...withGoal].filter(([, a]) => a.rate != null).sort((x, y) => y[1].rate - x[1].rate);
    shell.append(h('div', { class: 'card' }, h('h2', {}, 'Goal score'),
      h('div', { class: 'score' }, svg.firstChild, h('div', {},
        h('div', { class: 'name' }, pct >= 80 ? 'Crushing it 🔥' : pct >= 50 ? 'Getting there 💪' : 'Needs focus 🎯'),
        h('div', { class: 'sub' }, `${met} of ${met + miss} goal checks met`),
        ranked.length > 1 && h('div', { class: 'sub', style: 'margin-top:4px' }, `Best: ${ranked[0][0].icon} ${ranked[0][0].name} · Weakest: ${ranked[ranked.length - 1][0].icon} ${ranked[ranked.length - 1][0].name}`)))));
  } else if (!withGoal.length) {
    shell.append(h('div', { class: 'card' }, h('div', { class: 'empty' }, 'Set goals on your trackers (Trackers tab) to see how you compare.')));
  }
  analyses.forEach(([t, a]) => shell.append(insightCard(t, a)));
  app.replaceChildren(shell);
}

// ---------- TRACKERS ----------
async function viewTrackers() {
  const d = await api('GET', '/api/trackers'); state.trackers = d.trackers; drawTrackers();
}
const KIND_NAME = { numeric: 'Number', expense: 'Money + categories', workout: 'Gym log', learning: 'Learning log', habit: 'Yes / No habit' };
function drawTrackers() {
  const shell = h('div', { class: 'shell' });
  shell.append(h('div', { class: 'top' }, h('div', {}, h('h1', {}, 'Trackers'), h('div', { class: 'sub' }, 'Goals, reminders & your own routines')),
    h('button', { class: 'btn sm', onclick: () => trackerForm(null) }, '+ New')));
  shell.append(h('div', { class: 'card' }, state.trackers.map((t) => h('div', { class: 'entry', style: 'cursor:pointer', onclick: () => trackerForm(t) },
    h('div', { class: 'ico', style: `--tc:${trackerColor(t)}` }, t.icon), h('div', { class: 'grow' }, h('div', { class: 'name' }, t.name),
      h('div', { class: 'n' }, [KIND_NAME[t.kind], t.goal != null ? 'Goal ' + fmtGoal(t) : 'No goal', t.schedule_time ? '⏰ ' + t.schedule_time : ''].filter(Boolean).join(' · '))), h('span', { class: 'sub' }, '›'))),
    !state.trackers.length && h('div', { class: 'empty' }, 'No trackers.')));
  app.replaceChildren(shell);
}

function trackerForm(ex) {
  openSheet(ex ? 'Edit tracker' : 'New tracker', (body, close) => {
    let kind = ex ? ex.kind : 'numeric', dir = ex ? ex.direction : 'atleast', period = ex ? ex.period : 'day';
    const name = h('input', { type: 'text', maxlength: '40', value: ex?.name || '', placeholder: 'e.g. Meditation, Protein, Reading' });
    const icon = h('input', { type: 'text', maxlength: '4', value: ex?.icon || '📌', style: 'width:72px;text-align:center;font-size:22px' });
    const unit = h('input', { type: 'text', maxlength: '12', value: ex?.unit || '', placeholder: 'e.g. glasses, min, pages' });
    const goal = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0', value: ex?.goal ?? '', placeholder: 'none' });
    const time = h('input', { type: 'time', value: ex?.schedule_time || '' });
    const quick = h('input', { type: 'text', value: (ex?.quick || []).join(', '), placeholder: 'e.g. 250, 500' });
    const opts = h('textarea', { placeholder: 'Comma separated' }, (ex?.options || []).join(', '));
    const err = h('div', { class: 'err' });
    const dyn = h('div'); const optLabel = h('span', {});
    const drawDyn = () => {
      dyn.replaceChildren(
        (kind === 'numeric' || kind === 'learning') && h('label', { class: 'field' }, h('span', {}, 'Unit'), unit),
        kind === 'numeric' && h('label', { class: 'field' }, h('span', {}, 'One-tap quick buttons'), quick),
        ex && kind === 'expense' && h('button', { type: 'button', class: 'btn sec block', style: 'margin-bottom:14px', onclick: () => { close(); budgetsSheet(ex, viewTrackers); } }, '🎯 Categories & budgets'),
        ['expense', 'workout', 'learning'].includes(kind) && !(ex && kind === 'expense') && h('label', { class: 'field' }, (() => { optLabel.textContent = kind === 'expense' ? 'Categories (you can also add new ones while logging)' : kind === 'workout' ? 'Exercises (you can also add new ones while logging)' : 'Topics'; return optLabel; })(), opts));
    };
    const typeBox = ex ? h('p', { class: 'note', style: 'margin-bottom:14px' }, 'Type: ' + KIND_NAME[kind])
      : h('div', { class: 'field' }, h('span', {}, 'Type'), seg([['numeric', 'Number'], ['habit', 'Yes/No'], ['expense', 'Money']], kind, (v) => { kind = v; drawDyn(); }));
    const goalBox = h('div', {});
    const drawGoal = () => goalBox.replaceChildren(
      h('h3', { class: 's' }, 'Goal'),
      h('div', { class: 'field' }, h('span', {}, kind === 'habit' ? 'Target (times)' : 'Target'), goal),
      h('div', { class: 'two', style: 'margin-bottom:14px' }, seg([['atleast', 'At least'], ['atmost', 'At most']], dir, (v) => { dir = v; }), seg([['day', 'Per day'], ['week', 'Per week']], period, (v) => { period = v; })));
    body.append(h('div', { class: 'row', style: 'margin-bottom:14px;align-items:flex-end' }, h('label', { class: 'field', style: 'margin:0' }, h('span', {}, 'Icon'), icon), h('label', { class: 'field grow', style: 'margin:0' }, h('span', {}, 'Name'), name)),
      h('div', { class: 'chips', style: 'margin-bottom:14px' }, ['💧', '🚬', '💸', '😴', '🏋️', '📚', '🧘', '🏃', '🥗', '💊', '🎯', '✍️', '🎸', '💻'].map((e) => h('button', { type: 'button', class: 'chip ghost', style: 'min-height:36px;padding:0 10px', onclick: () => { icon.value = e; } }, e))),
      typeBox, dyn, goalBox,
      h('h3', { class: 's' }, 'Reminder time'),
      h('label', { class: 'field' }, h('span', {}, 'When do you usually do this? (shows in “Right now” on the home screen)'), h('div', { class: 'row' }, h('div', { class: 'grow' }, time), h('button', { type: 'button', class: 'btn sec sm', onclick: () => { time.value = ''; } }, 'Clear'))),
      err,
      h('button', { class: 'btn block', onclick: async (ev) => {
        const b = {
          name: name.value, icon: icon.value, kind, unit: unit.value, goal: goal.value, direction: dir, period,
          schedule_time: time.value, options: opts.value.split(','), quick: quick.value.split(',').map((x) => x.trim()).filter(Boolean),
          today: todayS(),
        };
        if (kind === 'habit' || kind === 'expense') b.unit = '';
        ev.target.disabled = true;
        try { await api(ex ? 'PUT' : 'POST', ex ? '/api/trackers/' + ex.id : '/api/trackers', b); close(); toast('Saved ✓'); viewTrackers(); }
        catch (e) { err.textContent = e.message; ev.target.disabled = false; }
      } }, ex ? 'Save changes' : 'Create tracker'),
      ex && h('button', { class: 'btn danger block', style: 'margin-top:10px', onclick: async () => {
        if (!confirm(`Delete “${ex.name}” and ALL its logged data? This cannot be undone.`)) return;
        try { await api('DELETE', '/api/trackers/' + ex.id); close(); toast('Deleted'); viewTrackers(); } catch (e) { err.textContent = e.message; }
      } }, 'Delete tracker'));
    drawDyn(); drawGoal();
  });
}

// ---------- PUSH REMINDERS ----------
const pushSupport = () => {
  if (!window.isSecureContext) return 'Reminders need a secure (https) connection. Host the app on https, or open it via localhost.';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return /iPhone|iPad/.test(navigator.userAgent) ? 'On iPhone/iPad, first tap Share → Add to Home Screen, then open the app from your home screen.' : 'This browser does not support push notifications.';
  }
  return '';
};
const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
async function pushSub() { const reg = await navigator.serviceWorker.ready; return reg.pushManager.getSubscription(); }
async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications are blocked. Allow them in your browser/site settings.');
  const reg = await navigator.serviceWorker.ready;
  const { key } = await api('GET', '/api/push/key');
  const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)) });
  await api('POST', '/api/push/subscribe', { endpoint: sub.endpoint, tz: tz() });
}
async function disablePush() {
  const sub = await pushSub();
  if (sub) { try { await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }); } catch { /* ignore */ } await sub.unsubscribe(); }
}
async function refreshPushTz() { // keep the server's timezone for this device current
  try { if (!pushSupport() && Notification.permission === 'granted') { const s = await pushSub(); if (s) await api('POST', '/api/push/subscribe', { endpoint: s.endpoint, tz: tz() }); } } catch { /* ignore */ }
}

function reminderCard() {
  const card = h('div', { class: 'card' }, h('h2', {}, '🔔 Reminders'));
  const msg = pushSupport();
  if (msg) { card.append(h('p', { class: 'note' }, msg)); return card; }
  const status = h('p', { class: 'note', style: 'margin-bottom:10px' }, 'Checking…');
  const row = h('div', { class: 'two' });
  card.append(status, row);
  (async () => {
    const on = !!(await pushSub()) && Notification.permission === 'granted';
    status.textContent = on ? 'On for this device. You’ll get a notification at each tracker’s reminder time if it isn’t logged yet.' : 'Get a notification at the time you set on each tracker (e.g. gym at 18:00) if you haven’t logged it.';
    row.replaceChildren(
      h('button', { class: 'btn ' + (on ? 'danger' : ''), onclick: async (e) => { e.target.disabled = true; try { on ? await disablePush() : await enablePush(); toast(on ? 'Reminders off' : 'Reminders on ✓'); } catch (x) { toast(x.message, true); } viewMe(); } }, on ? 'Turn off' : 'Turn on reminders'),
      on && h('button', { class: 'btn sec', onclick: async (e) => { e.target.disabled = true; try { await api('POST', '/api/push/test'); toast('Test sent — check your notifications'); } catch (x) { toast(x.message, true); } e.target.disabled = false; } }, 'Send test'));
  })();
  return card;
}

// ---------- ME ----------
function viewMe() {
  const u = state.user;
  const name = h('input', { type: 'text', maxlength: '40', value: u.name });
  const curSel = h('select', {}, ...['$', '₹', '€', '£', '¥', 'AED', 'Rs'].map((c) => h('option', { value: c, selected: c === u.currency }, c)));
  let wu = u.weight_unit;
  const cp = h('input', { type: 'password', autocomplete: 'current-password' }), np = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'min 6 characters' });
  const err = h('div', { class: 'err' });
  const shell = h('div', { class: 'shell' },
    h('div', { class: 'top' }, h('div', {}, h('h1', {}, 'Me'), h('div', { class: 'sub' }, '@' + u.username))),
    h('div', { class: 'card' }, h('h2', {}, 'Profile'),
      h('label', { class: 'field' }, h('span', {}, 'Name'), name),
      h('label', { class: 'field' }, h('span', {}, 'Currency'), curSel),
      h('div', { class: 'field' }, h('span', {}, 'Weight unit'), seg([['kg', 'kg'], ['lb', 'lb']], wu, (v) => { wu = v; })),
      h('button', { class: 'btn block', onclick: async () => { try { const d = await api('PUT', '/api/me', { name: name.value, currency: curSel.value, weight_unit: wu }); state.user = d.user; toast('Saved ✓'); } catch (e) { toast(e.message, true); } } }, 'Save profile')),
    reminderCard(),
    h('div', { class: 'card' }, h('h2', {}, 'Change password'),
      h('label', { class: 'field' }, h('span', {}, 'Current password'), cp), h('label', { class: 'field' }, h('span', {}, 'New password'), np), err,
      h('button', { class: 'btn sec block', onclick: async () => { err.textContent = ''; try { await api('POST', '/api/password', { current: cp.value, next: np.value }); cp.value = np.value = ''; toast('Password changed ✓'); } catch (e) { err.textContent = e.message; } } }, 'Update password')),
    h('div', { class: 'card' }, h('h2', {}, 'Tip'), h('p', { class: 'note' }, 'On your phone: open the browser menu → “Add to Home Screen” to use this like an app.')),
    h('button', { class: 'btn danger block', onclick: async () => { try { if (!pushSupport()) await disablePush(); await api('POST', '/api/logout'); } catch { /* ignore */ } state.user = null; renderAuth(); } }, 'Log out'));
  app.replaceChildren(shell);
}

// ---------- boot ----------
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.user && state.tab === 'today' && !document.body.classList.contains('lock')) {
    if (state.date !== todayS() && diffDays(state.date, todayS()) > 0 && !state._manualDate) { /* keep selected day */ }
    viewToday();
  }
});
setInterval(() => { if (state.user && state.tab === 'today' && !document.body.classList.contains('lock') && !document.hidden) drawToday(); }, 60000);

if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Logged-in devices stay logged in: only a definite 401 shows the login form. Network/server trouble shows a retry screen.
function renderOffline() {
  state.offline = true;
  document.querySelector('.nav')?.remove();
  app.replaceChildren(h('div', { class: 'shell auth-shell' }, h('div', { class: 'hero' },
    h('img', { src: '/icon.svg', alt: '' }), h('h1', {}, 'Can’t connect'),
    h('p', {}, 'You’re still logged in. Check your connection and try again.')),
    h('button', { class: 'btn block', onclick: boot }, 'Try again')));
}
async function boot() {
  try {
    const d = await api('GET', '/api/me');
    state.offline = false; state.user = d.user; start(); refreshPushTz();
  } catch (e) {
    if (e.status === 401) { state.offline = false; renderAuth(); } else renderOffline();
  }
}
window.addEventListener('online', () => { if (state.offline) boot(); });
boot();
