# Product Requirements Document — Daily Routine Tracker

**Version:** 1.0  **Platform:** Mobile web (phone browser, installable as PWA)  **Status:** MVP in build

## 1. Problem & Vision
People want to improve daily habits (water, smoking, sleep, spending, gym, learning) but scatter data across notes and apps, and can't see how real behaviour compares with the goals they set. This product is a single, fast, phone-first tracker where logging takes seconds, goals are first-class, and analysis tells you plainly whether you are on target.

## 2. Target users
- Individuals tracking personal routines on their phone.
- Several people (family/friends/team) each using the same hosted site with **separate private accounts**.

## 3. Goals / Non-goals
**Goals:** log any routine in under 10 seconds; compare every day/week to a user-set goal; surface what to do *right now* based on the time of day; let users create their own trackers.
**Non-goals (v1):** social feeds, wearable sync, push notifications while the browser is closed, native apps, payments/bank sync.

## 4. Core features (functional requirements)

### 4.1 Accounts & multi-user
- FR-1 Sign up / log in with username + password (password hashed with scrypt; session cookie, HttpOnly).
- FR-2 Every record is scoped to its user; users never see each other's data.
- FR-3 Per-user settings: display name, currency symbol, weight unit.
- FR-4 New accounts are seeded with the six default trackers below (editable/removable).

### 4.2 Built-in trackers
| Tracker | Kind | What is logged | Default goal |
|---|---|---|---|
| Water | quantity | amount (ml), quick buttons 250/500/750/1000 | ≥ 3000 ml / day |
| Cigarettes | quantity | count, +1 button | ≤ 5 / day |
| Expenses | expense | amount + **category chosen from a preset list** + optional note; **"+ New category"** adds to the list | none (user sets a daily budget) |
| Sleep | quantity | hours slept (0.25 steps) | ≥ 8 h / day, reminder 07:30 |
| Gym | workout | exercise (pick or add), sets, reps, weight (optional) | none, reminder 18:00 |
| Learning | learning | hours + **topic / what was learnt** + notes | ≥ 2 h / day, reminder 20:00 |

Preset expense categories: Food, Groceries, Transport, Bills, Shopping, Health, Entertainment, Other.

### 4.3 Custom trackers
- FR-5 User can create unlimited extra trackers: name, icon, type (**number with unit**, or **yes/no habit**), optional list of options/categories, goal, schedule time.
- FR-6 User can edit, reorder-by-name, or archive/delete any tracker (built-in or custom).

### 4.4 Goals
- FR-7 Each tracker has an optional goal: value, direction (**at least** / **at most**), period (**per day** / **per week**).
- FR-8 Progress on the Today screen is shown against the goal (bar, colour: green met, amber in progress, red exceeded limit).

### 4.5 Time-aware "Right now" suggestions
- FR-9 Each tracker may have a scheduled time (e.g. Gym 18:00, Sleep 07:30).
- FR-10 On opening the app, a **Right now** card lists trackers whose schedule is within a window (30 min before → 2 h after) and not yet logged today, with one-tap logging; also shows "Coming up next".
- FR-11 If no schedule is near, a gentle time-of-day nudge is shown (e.g. water in the afternoon if behind pace).

### 4.6 Logging UX
- FR-12 Today screen with date navigation to back-fill previous days.
- FR-13 Log sheet (bottom sheet) tailored to the tracker kind, with large touch targets, chips for options, and inline "+ New".
- FR-14 Recent entries can be deleted; gym form prefills last used sets/reps/weight for the chosen exercise.

### 4.7 Analysis & comparison with goals
- FR-15 Insights screen with 7 / 30 / 90-day range.
- FR-16 Overall **Goal Score**: % of goal-periods met across all tracked goals.
- FR-17 Per tracker: total, daily average, best day, **goal vs actual**, days/weeks goal met, current streak, bar chart with goal line.
- FR-18 Extra breakdowns: expenses by category (and daily budget comparison); gym per exercise (sessions, max weight, volume); learning hours by topic, with list of what was learnt.
- FR-19 Plain-language verdicts ("Averaging 2.1 L vs 3 L goal — 70%").

## 5. Non-functional requirements
- Mobile-first: usable at 360 px width, bottom navigation, ≥44 px tap targets, no horizontal scroll, safe-area aware, dark mode.
- Fast: no framework, zero external runtime dependencies; page loads < 1 s on LAN.
- Installable: web manifest + icon (Add to Home Screen).
- Security: scrypt password hashing, random session tokens, per-user query scoping, input validation, login rate limiting.
- Data: SQLite file, simple backup by copying `data/tracker.db`.
- Dates use the user's local calendar day (client-supplied `YYYY-MM-DD`).

## 6. Data model
`users` · `sessions` · `trackers` (kind, unit, goal, direction, period, schedule_time, options JSON, quick JSON) · `entries` (tracker_id, date, value, label, extra JSON).
All trackers share one generic `entries` table, so custom trackers need no schema changes.

## 7. Screens
1. **Auth** – login / sign-up.
2. **Today** – greeting, Right-now card, tracker cards with progress and "+ Log", recent entries.
3. **Insights** – range switch, Goal Score, per-tracker analysis cards.
4. **Trackers** – list, create/edit tracker (goal, schedule, options).
5. **Me** – profile, currency, logout.

## 8. Success metrics
- Daily logging rate ≥ 5 entries/day/active user.
- ≥ 60 % of users set at least one goal in week 1.
- 7-day retention ≥ 40 %.

## 9. Roadmap (post-MVP)
Web push reminders · weekly email summary · export CSV · per-exercise progress charts · shared goals/leaderboards · offline queue.

## 10. Tech stack (as built)
Node.js 22+ (built-in `node:sqlite`), plain HTTP server, vanilla JS single-page app, hand-rolled SVG charts. Run: `node server.js`, open `http://<computer-ip>:3000` on the phone.
