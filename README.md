# Routine Tracker

Mobile-first, multi-user daily routine tracker. See [PRD.md](PRD.md) for the full spec.

## Run
Requires Node 22.5+ (no `npm install` needed).

```bash
cd "/Users/octaves/Desktop/Routine Tracker"
node server.js
```

The terminal prints a `http://<your-ip>:3000` address — open it on your phone (same Wi-Fi), sign up, then
browser menu → **Add to Home Screen**. Change the port with `PORT=4000 node server.js`.

Data lives in `data/tracker.db` (SQLite). Back it up by copying that file.

## Reminders (push notifications)
Turn them on in **Me → Reminders**. At each tracker's reminder time (e.g. Gym 18:00) the server sends a push if that
tracker hasn't been logged that day, even when the app is closed.

Browsers only allow push on **https** (or localhost), so it will **not** work on `http://192.168.x.x` over Wi-Fi.
Host the app on https first (see below). On iPhone/iPad, add the app to the Home Screen and open it from there
(iOS 16.4+). Server keys are generated into `data/vapid.json`; keep that file so subscriptions stay valid.
Optional: set `VAPID_SUBJECT="mailto:you@yourdomain.com"` (some push services want a real contact).

## Hosting for real use
To use it away from home Wi-Fi, deploy the folder to any Node host (Render, Railway, Fly.io, a VPS) with a persistent
disk for `data/` (set `DATA_DIR`), and serve it over HTTPS.
